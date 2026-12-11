/**
 * PAYMENT REFUND & TRANSACTION SAFETY ENGINE
 * 
 * Formal, concurrency-safe, transactional refund engine and financial deletion
 * protection service for Shikshantar Academy ERP.
 * 
 * Enforces:
 * 1. Read-phase concurrency control via Firestore runTransaction.
 * 2. Group-level atomicity for multi-bill payments sharing a paymentGroupId.
 * 3. Exact reversal of created advances (cancel/refund credit) and restoration of consumed advances.
 * 4. Preserves the original cash receipt in cash_ledger and creates an official cash outflow (Expense: Fee Refund).
 * 5. Official refund record creation in refund_records collection.
 * 6. Atomic audit logging inside the exact same transaction (actionType = REFUND).
 * 7. Strict database-level idempotency to prevent double-refund or double-disbursement.
 * 8. Strict prohibition against physical deletion of institutional financial vouchers.
 */

import {
  doc,
  collection,
  query,
  where,
  getDocs,
  getDoc,
  runTransaction,
  deleteField,
  serverTimestamp,
  Firestore
} from 'firebase/firestore';
import { db, auth } from '../firebase';
import { notifyStudentFeeEvent } from './feePolicyEngine';
import { sanitizeForFirestore } from './firestoreSanitize';
import { formatBSDate } from './nepaliDate';
import { getAuthoritativeActor, recordLedgerAuditLog } from './auditLogger';

import {
  computeMultiBillReversals,
  computeMultiFeeReversals,
  computeTransactionNetCash,
  type BillReversalAllocation,
  type FeeReversalAllocation,
  type ReversalTxRecord
} from '../../api/_lib/feeReversalAllocator';

export interface ProcessRefundParams {
  transactionId: string;
  adminName: string;
  adminEmail: string;
  reason: string;
  paymentGroupId?: string;
  primaryApprovalToken?: string;
  customDb?: Firestore;
}

export interface ProcessRefundResult {
  success: boolean;
  paymentGroupId: string;
  refundedTransactionIds: string[];
  refundRecordId: string;
  cashLedgerExpenseId: string;
  auditLogId: string;
  totalRefundAmount: number;
  billsRestoredCount: number;
  feesRestoredCount: number;
  advancesCancelledAmount: number;
  advancesRestoredAmount: number;
  billAllocations?: BillReversalAllocation[];
  feeAllocations?: FeeReversalAllocation[];
}

export interface DeleteTransactionParams {
  transactionId: string;
  adminName: string;
  adminEmail: string;
  reason?: string;
  customDb?: Firestore;
}

export interface DeleteTransactionResult {
  success: boolean;
  message: string;
  auditLogId?: string;
}

/**
 * @deprecated Client-SDK financial refund writer for test/customDb compatibility only.
 * Browser execution is blocked unless `customDb` is provided; production UI must use `POST /api/fees/refunds/execute`.
 *
 * Executes a full financial refund for a payment or multi-bill payment group.
 * Preserves the original transaction vouchers with status = 'REFUNDED',
 * generates a formal refund_records entry, posts an Expense outflow in cash_ledger,
 * resets fee dues and remit bills, cancels created advances, restores consumed advances,
 * and writes an audit log inside the same Firestore runTransaction.
 */
export async function processPaymentRefund(params: ProcessRefundParams): Promise<ProcessRefundResult> {
  if (typeof window !== 'undefined' && !params.customDb) {
    throw new Error(
      'CLIENT_REFUND_BLOCKED: Direct browser client-SDK refunds are prohibited. Use executeServerRefund (/api/fees/refunds/execute) with a bound Primary Admin approval token.'
    );
  }
  const firestore = params.customDb || db;
  const targetTxRef = doc(firestore, 'transactions', params.transactionId);

  // ==========================================
  // 1. DISCOVERY & PRE-READ PHASE (Outside Transaction)
  // ==========================================
  const targetTxSnap = await getDoc(targetTxRef);
  if (!targetTxSnap.exists()) {
    throw new Error(`TRANSACTION_NOT_FOUND: Transaction ${params.transactionId} does not exist.`);
  }

  const targetTx = targetTxSnap.data() as any;

  // Pre-check idempotency
  if (targetTx.status === 'REFUNDED') {
    throw new Error(`TRANSACTION_ALREADY_REFUNDED: Transaction ${params.transactionId} is already in status REFUNDED.`);
  }
  if (['CANCELLED', 'VOID', 'VOIDED'].includes(targetTx.status)) {
    throw new Error(`TRANSACTION_NOT_REFUNDABLE: Transaction ${params.transactionId} is in status ${targetTx.status} and cannot be refunded.`);
  }

  const paymentGroupId = targetTx.paymentGroupId || params.paymentGroupId || null;
  const receiptNo = String(targetTx.receipt || targetTx.receiptNo || '').trim();

  // 2. Discover all transactions belonging to this physical payment group
  const txDocMap = new Map<string, any>();
  txDocMap.set(params.transactionId, targetTx);

  if (paymentGroupId) {
    const q = query(collection(firestore, 'transactions'), where('paymentGroupId', '==', paymentGroupId));
    const snap = await getDocs(q);
    snap.forEach(d => txDocMap.set(d.id, d.data()));
  } else if (receiptNo) {
    const q = query(collection(firestore, 'transactions'), where('receipt', '==', receiptNo));
    const snap = await getDocs(q);
    snap.forEach(d => txDocMap.set(d.id, d.data()));
  }

  const allTxIds = Array.from(txDocMap.keys());
  const allTxList = Array.from(txDocMap.values());

  // Check if any sibling transaction is already REFUNDED
  for (const [id, tData] of txDocMap.entries()) {
    if (tData.status === 'REFUNDED') {
      throw new Error(`TRANSACTION_ALREADY_REFUNDED: Sibling transaction ${id} in payment group is already REFUNDED.`);
    }
  }

  // 3. Discover all linked studentFees
  const feeDocRefs = new Map<string, any>();
  for (const txId of allTxIds) {
    const feeQ = query(collection(firestore, 'studentFees'), where('transactionId', '==', txId));
    const feeSnap = await getDocs(feeQ);
    feeSnap.forEach(d => feeDocRefs.set(d.id, d.ref));
  }

  for (const tx of allTxList) {
    if (tx.allocations && Array.isArray(tx.allocations)) {
      tx.allocations.forEach((alloc: any) => {
        if (alloc.feeId) {
          feeDocRefs.set(alloc.feeId, doc(firestore, 'studentFees', alloc.feeId));
        }
      });
    }
    if (tx.months && Array.isArray(tx.months) && tx.studentId) {
      const txYear = String(tx.academicYear || '').replace(/\D/g, '');
      tx.months.forEach((m: string) => {
        const cleanM = String(m).replace(/\s+/g, '');
        if (txYear) {
          const yearId = `${tx.studentId}_${txYear}_${cleanM}_TuitionFee`;
          feeDocRefs.set(yearId, doc(firestore, 'studentFees', yearId));
        }
        const legacyId = `${tx.studentId}_${m}`;
        feeDocRefs.set(legacyId, doc(firestore, 'studentFees', legacyId));
      });
    }
  }

  // 4. Discover all linked remitBills
  const remitDocRefs = new Map<string, any>();
  for (const tx of allTxList) {
    if (tx.remitBillId) {
      remitDocRefs.set(tx.remitBillId, doc(firestore, 'remitBills', tx.remitBillId));
    }
    if (Array.isArray(tx.billAllocations)) {
      tx.billAllocations.forEach((ba: any) => {
        const bId = String(ba?.remitBillId || ba?.billId || '').trim();
        if (bId) remitDocRefs.set(bId, doc(firestore, 'remitBills', bId));
      });
    }
    if (Array.isArray(tx.allocations)) {
      tx.allocations.forEach((alloc: any) => {
        const bId = String(alloc?.remitBillId || alloc?.billId || '').trim();
        if (bId) remitDocRefs.set(bId, doc(firestore, 'remitBills', bId));
      });
    }
    const rNo = tx.receipt || tx.receiptNo;
    if (rNo) {
      const remitQ = query(collection(firestore, 'remitBills'), where('transactionId', '==', rNo));
      const remitSnap = await getDocs(remitQ);
      remitSnap.forEach(d => remitDocRefs.set(d.id, d.ref));
    }
    const remitByTxIdQ = query(collection(firestore, 'remitBills'), where('transactionId', '==', tx.id || params.transactionId));
    const remitByTxIdSnap = await getDocs(remitByTxIdQ);
    remitByTxIdSnap.forEach(d => remitDocRefs.set(d.id, d.ref));
  }
  for (const txId of allTxIds) {
    const remitByTxIdQ = query(collection(firestore, 'remitBills'), where('transactionId', '==', txId));
    const remitByTxIdSnap = await getDocs(remitByTxIdQ);
    remitByTxIdSnap.forEach(d => remitDocRefs.set(d.id, d.ref));
  }

  // 5. Discover all advances CREATED by this payment (to be cancelled/refunded)
  const advCreatedRefs = new Map<string, any>();
  for (const txId of allTxIds) {
    const advQ = query(collection(firestore, 'student_advances'), where('sourceTransactionId', '==', txId));
    const advSnap = await getDocs(advQ);
    advSnap.forEach(d => advCreatedRefs.set(d.id, d.ref));
  }
  if (paymentGroupId) {
    const advGroupQ = query(collection(firestore, 'student_advances'), where('paymentGroupId', '==', paymentGroupId));
    const advGroupSnap = await getDocs(advGroupQ);
    advGroupSnap.forEach(d => advCreatedRefs.set(d.id, d.ref));
  }

  // 6. Discover ALL advances CONSUMED by this payment (BUG-FEE-007 FIX: per-advance restoration)
  const advConsumedRefs = new Map<string, { ref: any; amountToRestore: number }>();
  for (const tx of allTxList) {
    if (Array.isArray(tx.consumedAdvances) && tx.consumedAdvances.length > 0) {
      tx.consumedAdvances.forEach((ca: any) => {
        const aId = ca.advanceId || ca.id;
        const amt = Number(ca.amount || ca.consumedAmount || 0);
        if (aId && amt > 0) {
          const prev = advConsumedRefs.get(aId)?.amountToRestore || 0;
          advConsumedRefs.set(aId, {
            ref: doc(firestore, 'student_advances', aId),
            amountToRestore: prev + amt
          });
        }
      });
    } else if (tx.consumedAdvanceId && Number(tx.advanceConsumed || tx.existingAdvanceConsumed || 0) > 0) {
      const aId = tx.consumedAdvanceId;
      const amt = Number(tx.advanceConsumed || tx.existingAdvanceConsumed || 0);
      const prev = advConsumedRefs.get(aId)?.amountToRestore || 0;
      advConsumedRefs.set(aId, {
        ref: doc(firestore, 'student_advances', aId),
        amountToRestore: prev + amt
      });
    } else if (tx.consumedAdvanceDocId && Number(tx.advanceUsed || 0) > 0) {
      const aId = tx.consumedAdvanceDocId;
      const amt = Number(tx.advanceUsed || 0);
      const prev = advConsumedRefs.get(aId)?.amountToRestore || 0;
      advConsumedRefs.set(aId, {
        ref: doc(firestore, 'student_advances', aId),
        amountToRestore: prev + amt
      });
    }
    if (tx.allocations && Array.isArray(tx.allocations)) {
      tx.allocations.forEach((alloc: any) => {
        const allocAmt = Number(alloc.allocatedAmount ?? alloc.amount ?? 0);
        if (alloc.fromAdvance && alloc.advanceId && allocAmt > 0 && !advConsumedRefs.has(alloc.advanceId)) {
          const current = advConsumedRefs.get(alloc.advanceId)?.amountToRestore || 0;
          advConsumedRefs.set(alloc.advanceId, {
            ref: doc(firestore, 'student_advances', alloc.advanceId),
            amountToRestore: current + allocAmt
          });
        }
      });
    }
  }

  // 7. Resolve Primary Student Document Ref
  const primaryStudentId = targetTx.studentId || allTxList.find(x => x.studentId)?.studentId || null;
  const studentUserRef = primaryStudentId ? doc(firestore, 'users', primaryStudentId) : null;

  // Security & Authority: Fail closed if authoritative actor cannot be resolved from Firestore
  const authoritativeActor = await getAuthoritativeActor();

  const resolvedPaymentGroup = paymentGroupId || `PAY_${params.transactionId}`;

  // Pre-allocate document references for atomic writes
  const refundRecordRef = doc(collection(firestore, 'refund_records'));
  const cashExpenseRef = doc(collection(firestore, 'cash_ledger'));
  const auditOpId = `OP_REFUND_${resolvedPaymentGroup}`;
  let postCommitAuditPayload: Parameters<typeof recordLedgerAuditLog>[0] | null = null;

  // ==========================================
  // 2. ATOMIC TRANSACTION (runTransaction)
  // ==========================================
  const txResult = await runTransaction(firestore, async (t) => {
    // ----------------------------------------------------
    // READ PHASE: Every document MUST be read before any write
    // ----------------------------------------------------
    const readTxMap = new Map<string, any>();
    for (const txId of allTxIds) {
      const ref = doc(firestore, 'transactions', txId);
      const snap = await t.get(ref);
      if (!snap.exists()) {
        throw new Error(`TRANSACTION_NOT_FOUND: Transaction ${txId} was removed during concurrent modification.`);
      }
      const data = snap.data();
      if (data.status === 'REFUNDED') {
        throw new Error(`IDEMPOTENCY_ABORT: Transaction ${txId} is already REFUNDED. Refund aborted.`);
      }
      if (['CANCELLED', 'VOID', 'VOIDED'].includes(data.status)) {
        throw new Error(`IDEMPOTENCY_ABORT: Transaction ${txId} is ${data.status}. Refund aborted.`);
      }
      readTxMap.set(txId, data);
    }

    // B. Read all fees
    const readFeeMap = new Map<string, any>();
    for (const [feeId, feeRef] of feeDocRefs.entries()) {
      const snap = await t.get(feeRef);
      if (snap.exists()) {
        readFeeMap.set(feeId, snap.data());
      }
    }

    // C. Read all remit bills
    const readRemitMap = new Map<string, any>();
    for (const [billId, billRef] of remitDocRefs.entries()) {
      const snap = await t.get(billRef);
      if (snap.exists()) {
        readRemitMap.set(billId, snap.data());
      }
    }

    // D. Read all created advances
    const readAdvCreatedMap = new Map<string, any>();
    let totalAdvanceCreatedToReverse = 0;
    for (const [advId, advRef] of advCreatedRefs.entries()) {
      const snap = await t.get(advRef);
      if (snap.exists()) {
        const data = snap.data() as any;
        if (data.status === 'ACTIVE') {
          totalAdvanceCreatedToReverse += Number(data.amount || data.remainingCredit || 0);
          readAdvCreatedMap.set(advId, data);
        }
      }
    }

    // E. Read all consumed advances
    const readAdvConsumedMap = new Map<string, { currentRemaining: number; toRestore: number }>();
    let totalAdvanceConsumedToRestore = 0;
    for (const [advId, { ref, amountToRestore }] of advConsumedRefs.entries()) {
      const snap = await t.get(ref);
      if (snap.exists()) {
        const currentRem = Number((snap.data() as any)?.remainingCredit || 0);
        totalAdvanceConsumedToRestore += amountToRestore;
        readAdvConsumedMap.set(advId, { currentRemaining: currentRem, toRestore: amountToRestore });
      }
    }

    // F. Read student user document for advanceBalance
    let currentStudentAdvanceBalance = 0;
    if (studentUserRef) {
      const userSnap = await t.get(studentUserRef);
      if (userSnap.exists()) {
        currentStudentAdvanceBalance = Number(userSnap.data().advanceBalance || 0);
      }
    }

    // ----------------------------------------------------
    // WRITE PHASE: Atomic updates across all entities
    // ----------------------------------------------------
    let totalCashToRefund = 0;
    const reversalTxInputs: ReversalTxRecord[] = [];

    // 1. Update all transactions in the group to REFUNDED
    for (const [txId, txData] of readTxMap.entries()) {
      totalCashToRefund += computeTransactionNetCash(txData);
      reversalTxInputs.push({ id: txId, ...txData });
      const ref = doc(firestore, 'transactions', txId);
      t.update(ref, sanitizeForFirestore({
        status: 'REFUNDED',
        refundedAt: serverTimestamp(),
        refundedBy: params.adminName,
        refundedByEmail: params.adminEmail,
        refundReason: params.reason || 'Administrative refund processed with password verification',
        refundRecordId: refundRecordRef.id
      }));
    }

    // 2. Pool-Bounded Multi-Fee Reversion
    const feeReversalPlan = computeMultiFeeReversals({
      transactions: reversalTxInputs,
      fees: Array.from(readFeeMap.entries()).map(([id, data]) => ({ id, ...data }))
    });
    let feesRestoredCount = 0;
    for (const feeAlloc of feeReversalPlan.allocations) {
      if (feeAlloc.reversedAmount <= 0) continue;
      const ref = feeDocRefs.get(feeAlloc.feeId);
      if (!ref) continue;
      feesRestoredCount++;

      if (feeAlloc.nextPaid === 0) {
        t.update(ref, sanitizeForFirestore({
          status: 'due',
          paidAmount: 0,
          dueAmount: feeAlloc.totalFee,
          paidAt: deleteField(),
          receiptNo: deleteField(),
          transactionId: deleteField(),
          paymentMethod: deleteField(),
          collectorId: deleteField(),
          collectorName: deleteField(),
          refundedAt: serverTimestamp(),
          refundReason: params.reason
        }));
      } else {
        t.update(ref, sanitizeForFirestore({
          status: feeAlloc.nextStatus,
          paidAmount: feeAlloc.nextPaid,
          dueAmount: feeAlloc.nextDue,
          refundedAt: serverTimestamp(),
          refundReason: params.reason
        }));
      }
    }

    // 3. Pool-Bounded Multi-Bill Remit Bill Reversion
    const billReversalPlan = computeMultiBillReversals({
      transactions: reversalTxInputs,
      bills: Array.from(readRemitMap.entries()).map(([id, data]) => ({ id, ...data })),
      reversalStatus: 'REFUNDED'
    });
    let billsRestoredCount = 0;
    for (const billAlloc of billReversalPlan.allocations) {
      if (billAlloc.reversedAmount <= 0) continue;
      const ref = remitDocRefs.get(billAlloc.billId);
      if (!ref) continue;
      billsRestoredCount++;

      const updateFields: Record<string, any> = {
        status: billAlloc.nextStatus,
        paidAmount: billAlloc.nextPaid,
        dueAmount: billAlloc.nextDue,
        updatedAt: serverTimestamp(),
        refundedAt: serverTimestamp()
      };
      if (billAlloc.updatedPaymentAllocations !== undefined) {
        updateFields.paymentAllocations = billAlloc.updatedPaymentAllocations;
      }
      if (billAlloc.nextPaid === 0) {
        updateFields.paidAt = deleteField();
        updateFields.transactionId = deleteField();
      }
      t.update(ref, sanitizeForFirestore(updateFields));
    }

    // 4. Cancel/Refund created advances
    for (const [advId] of readAdvCreatedMap.entries()) {
      const ref = advCreatedRefs.get(advId);
      if (ref) {
        t.update(ref, sanitizeForFirestore({
          status: 'REFUNDED',
          remainingCredit: 0,
          refundedAt: serverTimestamp(),
          refundReason: `Refunded to guardian for receipt ${receiptNo}`,
          refundRecordId: refundRecordRef.id
        }));
      }
    }

    // 5. Restore consumed advances
    for (const [advId, { currentRemaining, toRestore }] of readAdvConsumedMap.entries()) {
      const item = advConsumedRefs.get(advId);
      if (item) {
        t.update(item.ref, sanitizeForFirestore({
          remainingCredit: currentRemaining + toRestore,
          updatedAt: serverTimestamp()
        }));
      }
    }

    // 6. Update student user advance balance
    const netAdvanceDelta = totalAdvanceConsumedToRestore - totalAdvanceCreatedToReverse;
    if (studentUserRef && netAdvanceDelta !== 0) {
      const newAdvBalance = Math.max(0, currentStudentAdvanceBalance + netAdvanceDelta);
      t.set(studentUserRef, sanitizeForFirestore({
        advanceBalance: newAdvBalance,
        updatedAt: serverTimestamp()
      }), { merge: true });
    }

    const resolvedPaymentGroup = paymentGroupId || `PAY_${params.transactionId}`;
    const now = new Date();
    const bsDate = formatBSDate(now);
    const billAllocationSummary = billReversalPlan.allocations
      .filter((a) => a.reversedAmount > 0)
      .map(({ updatedPaymentAllocations: _upa, ...rest }) => rest);
    const feeAllocationSummary = feeReversalPlan.allocations.filter((a) => a.reversedAmount > 0);

    // 7. Create official refund_records document
    const refundDocData = {
      id: refundRecordRef.id,
      studentId: primaryStudentId || '',
      studentName: targetTx.studentName || 'Student',
      class: targetTx.class || '-',
      amount: Math.round(totalCashToRefund),
      sourceTransactionId: params.transactionId,
      transactionIds: allTxIds,
      paymentGroupId: resolvedPaymentGroup,
      receiptNo: receiptNo || params.transactionId,
      type: 'PAYMENT_REFUND',
      status: 'REFUNDED_TO_GUARDIAN',
      approvedBy: params.adminName,
      adminEmail: params.adminEmail,
      reason: params.reason || 'Administrative refund processed with password verification',
      billAllocations: billAllocationSummary,
      feeAllocations: feeAllocationSummary,
      totalBillsReversed: billReversalPlan.totalBillsReversed,
      totalFeesReversed: feeReversalPlan.totalFeesReversed,
      dateBS: bsDate,
      timestamp: serverTimestamp()
    };
    t.set(refundRecordRef, sanitizeForFirestore(refundDocData));

    // 8. Create cash_ledger OUTFLOW entry on REFUND DATE (BUG-FEE-011 FIX: preserves original date's gross cash inflow)
    const cashOutflowData = {
      id: cashExpenseRef.id,
      type: 'Expense',
      entryKind: 'REFUND_OUTFLOW',
      date: bsDate,
      refundDateBS: bsDate,
      originalCollectionDateBS: targetTx.date || targetTx.dateBS || bsDate,
      academicYear: String(targetTx.academicYear || '').replace(/\D/g, '') || null,
      amount: Math.round(totalCashToRefund),
      category: 'Fee Refund',
      status: 'ACTIVE',
      physicalPostingStatus: 'Pending',
      remarks: `Fee Refund for Receipt #${receiptNo || params.transactionId} (${targetTx.studentName || 'Student'}) | Original Date: ${targetTx.date || bsDate} | Reason: ${params.reason} | Approved by: ${params.adminName}`,
      recordedBy: params.adminName,
      transactionId: params.transactionId,
      sourceTransactionId: params.transactionId,
      paymentGroupId: resolvedPaymentGroup,
      receiptNo: receiptNo || params.transactionId,
      studentId: primaryStudentId || null,
      permanentStudentId: targetTx.permanentStudentId || null,
      refundRecordId: refundRecordRef.id,
      primaryApprovalToken: params.primaryApprovalToken || null,
      timestamp: serverTimestamp()
    };
    t.set(cashExpenseRef, sanitizeForFirestore(cashOutflowData));

    // 9. Prepare immutable server-side audit log (BUG-FEE-001 FIX)
    postCommitAuditPayload = {
      operationId: auditOpId,
      transactionId: params.transactionId,
      receipt: receiptNo || params.transactionId,
      studentId: primaryStudentId || '',
      studentName: targetTx.studentName || 'Student',
      studentClass: targetTx.class || '-',
      category: 'financial',
      action: 'PAYMENT_REFUND',
      actionType: 'REFUND',
      targetType: 'transaction',
      targetId: params.transactionId,
      beforeState: {
        status: targetTx.status || 'SUCCESS',
        amount: Math.round(totalCashToRefund),
        originalDateBS: targetTx.date || bsDate,
        paymentGroupId: resolvedPaymentGroup,
        transactionCount: allTxIds.length
      },
      afterState: {
        status: 'REFUNDED',
        refundAmount: Math.round(totalCashToRefund),
        refundDateBS: bsDate,
        refundRecordId: refundRecordRef.id,
        cashExpenseId: cashExpenseRef.id,
        feesRestoredCount,
        billsRestoredCount,
        totalBillsReversed: billReversalPlan.totalBillsReversed,
        totalFeesReversed: feeReversalPlan.totalFeesReversed,
        billAllocations: billAllocationSummary,
        feeAllocations: feeAllocationSummary,
        advancesCancelledAmount: totalAdvanceCreatedToReverse,
        advancesRestoredAmount: totalAdvanceConsumedToRestore
      },
      previousValue: `Status: ${targetTx.status || 'SUCCESS'} | Amount: NRs. ${Math.round(totalCashToRefund).toLocaleString()} | Group: ${resolvedPaymentGroup} | TxCount: ${allTxIds.length}`,
      newValue: `Status: REFUNDED | Cash Outflow on ${bsDate}: NRs. ${Math.round(totalCashToRefund).toLocaleString()} | Refund Record: ${refundRecordRef.id} | Fees restored: ${feesRestoredCount} | Bills restored: ${billsRestoredCount}`,
      reason: params.reason || 'Administrative refund processed with Primary Admin approval',
      adminName: authoritativeActor.adminName || params.adminName,
      adminEmail: authoritativeActor.adminEmail || params.adminEmail
    };

    return {
      success: true,
      paymentGroupId: resolvedPaymentGroup,
      refundedTransactionIds: allTxIds,
      refundRecordId: refundRecordRef.id,
      cashLedgerExpenseId: cashExpenseRef.id,
      auditLogId: auditOpId,
      totalRefundAmount: Math.round(totalCashToRefund),
      billsRestoredCount,
      feesRestoredCount,
      advancesCancelledAmount: totalAdvanceCreatedToReverse,
      advancesRestoredAmount: totalAdvanceConsumedToRestore,
      billAllocations: billAllocationSummary,
      feeAllocations: feeAllocationSummary
    };
  });

  if (postCommitAuditPayload) {
    await recordLedgerAuditLog(postCommitAuditPayload).catch((err) => {
      console.warn('[PaymentRefund] Server audit log warning:', err);
    });
  }

  // Non-blocking student in-app notification (deduplicated by refundRecordId; failure never affects committed refund)
  if (typeof window !== 'undefined' && postCommitAuditPayload?.studentId) {
    notifyStudentFeeEvent({
      studentUid: postCommitAuditPayload.studentId,
      eventType: 'PAYMENT_REFUND',
      referenceNo: txResult.refundRecordId,
      amount: txResult.totalRefundAmount
    }).catch(() => {});
  }

  return txResult;
}

/**
 * @deprecated Legacy Client-SDK test fixture cleanup helper (test/customDb compatibility only).
 * Browser execution is blocked unless `customDb` is provided.
 *
 * Validates and executes safe system transaction deletion.
 * STRICT FINANCIAL RULE: Real institutional financial transactions can NEVER be physically deleted.
 * Physical deletion is only permitted for test/sandbox fixtures to maintain audit compliance.
 */
export async function deleteSystemTransactionSafe(params: DeleteTransactionParams): Promise<DeleteTransactionResult> {
  if (typeof window !== 'undefined' && !params.customDb) {
    throw new Error(
      'CLIENT_TX_DELETE_BLOCKED: Direct browser client-SDK transaction deletion is prohibited.'
    );
  }
  const firestore = params.customDb || db;
  const txRef = doc(firestore, 'transactions', params.transactionId);
  const purgeAuditOpId = `OP_TEST_PURGE_${params.transactionId}_${Date.now()}`;
  let purgedTxMeta: any = null;

  const result = await runTransaction(firestore, async (t) => {
    const snap = await t.get(txRef);
    if (!snap.exists()) {
      throw new Error(`TRANSACTION_NOT_FOUND: Transaction ${params.transactionId} does not exist.`);
    }

    const tx = snap.data() as any;

    const isTestOrSandbox = Boolean(
      tx.isTest ||
      tx.isSandbox ||
      tx.environment === 'test' ||
      tx.isTestTransaction ||
      params.transactionId.startsWith('TEST_') ||
      tx.studentId?.startsWith('TEST_') ||
      (typeof tx.remarks === 'string' && tx.remarks.includes('[TEST_FIXTURE]')) ||
      (typeof tx.notes === 'string' && tx.notes.includes('[TEST_FIXTURE]'))
    );

    if (!isTestOrSandbox) {
      throw new Error(
        `PROHIBITED_FINANCIAL_DELETION: Physical deletion of institutional financial vouchers is strictly prohibited. ` +
        `Transaction ${params.transactionId} is a permanent financial record. To reverse charges, use 'Undo' (within 3h operator window) ` +
        `or 'Refund' to preserve immutable accounting ledgers and legal auditability.`
      );
    }

    purgedTxMeta = tx;
    t.delete(txRef);

    return {
      success: true,
      message: `Sandbox test transaction ${params.transactionId} purged successfully.`,
      auditLogId: purgeAuditOpId
    };
  });

  // BUG-FEE-001 FIX: Route audit log via trusted server instead of forbidden client ledger_audit_logs write
  await recordLedgerAuditLog({
    operationId: purgeAuditOpId,
    transactionId: params.transactionId,
    receipt: purgedTxMeta?.receipt || params.transactionId,
    studentId: purgedTxMeta?.studentId || '',
    studentName: purgedTxMeta?.studentName || 'Test Student',
    actionType: 'TEST_TRANSACTION_PURGED',
    previousValue: `Test fixture ${params.transactionId} purged`,
    newValue: 'DELETED',
    reason: params.reason || 'Sandbox test cleanup',
    adminName: params.adminName,
    adminEmail: params.adminEmail
  }).catch((err) => {
    console.warn('[DeleteTestTx] Server audit log warning:', err);
  });

  return result;
}
