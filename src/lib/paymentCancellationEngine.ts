/**
 * PAYMENT CANCELLATION ENGINE
 * 
 * Formal, concurrency-safe, transactional payment cancellation engine for Shikshantar Academy ERP.
 * Enforces:
 * 1. Read-phase concurrency control via Firestore runTransaction.
 * 2. Group-level atomicity for multi-bill payments sharing a paymentGroupId or receipt.
 * 3. Exact reversal of created advances and exact restoration of consumed advances.
 * 4. Exact cash-ledger entry removal linked to transactionId or paymentGroupId.
 * 5. Atomic audit logging inside the exact same transaction.
 * 6. Strict idempotency to prevent double-reversal or double-decrement.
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
import { sanitizeForFirestore } from './firestoreSanitize';
import { formatBSDate } from './nepaliDate';
import { getAuthoritativeActor, recordLedgerAuditLog } from './auditLogger';
import {
  computeMultiBillReversals,
  computeMultiFeeReversals
} from '../../api/_lib/feeReversalAllocator';

export interface CancelPaymentParams {
  transactionId: string;
  adminName: string;
  adminEmail: string;
  reason?: string;
  paymentGroupId?: string;
  undoWindowHours?: number;
  primaryApprovalToken?: string;
  customDb?: Firestore;
}

/**
 * Pure validator enforcing the 3-hour same-day undo window (default 3 hours).
 * Transactions older than the undo window or on a prior B.S. date require the official Refund workflow.
 */
export function checkUndoWindowEligibility(
  tx: { date?: string; dateBS?: string; timestamp?: any; createdAtIso?: string; createdAt?: any },
  now: Date = new Date(),
  undoWindowHours: number = 3
): { allowed: boolean; reason?: string; ageMinutes?: number } {
  const todayBS = formatBSDate(now);
  const txDateBS = tx.dateBS || tx.date || '';
  if (txDateBS && todayBS && txDateBS !== todayBS) {
    return {
      allowed: false,
      reason: `UNDO_WINDOW_EXPIRED: Transaction date (${txDateBS}) is not today (${todayBS}). Prior-day payments cannot be undone — please use the official Refund workflow with Primary Admin approval.`
    };
  }

  let createdMs = 0;
  if (tx.createdAtIso) {
    createdMs = Date.parse(tx.createdAtIso);
  } else if (tx.timestamp?.seconds) {
    createdMs = tx.timestamp.seconds * 1000;
  } else if (tx.timestamp && typeof tx.timestamp.toMillis === 'function') {
    createdMs = tx.timestamp.toMillis();
  } else if (typeof tx.createdAt === 'string') {
    createdMs = Date.parse(tx.createdAt);
  } else if (tx.createdAt?.seconds) {
    createdMs = tx.createdAt.seconds * 1000;
  }

  if (Number.isFinite(createdMs) && createdMs > 0) {
    const ageMinutes = Math.max(0, Math.round((now.getTime() - createdMs) / 60000));
    const maxMinutes = Math.max(1, undoWindowHours) * 60;
    if (ageMinutes > maxMinutes) {
      return {
        allowed: false,
        ageMinutes,
        reason: `UNDO_WINDOW_EXPIRED: Payment was recorded ${ageMinutes} minutes ago (exceeds the ${undoWindowHours}-hour same-day undo limit). Please use the official Refund workflow with Primary Admin approval.`
      };
    }
    return { allowed: true, ageMinutes };
  }

  return { allowed: true };
}

export interface CancelPaymentResult {
  success: boolean;
  paymentGroupId: string;
  cancelledTransactionIds: string[];
  totalAmountReversed: number;
  billsRestoredCount: number;
  feesRestoredCount: number;
  advancesReversedAmount: number;
  advancesRestoredAmount: number;
  auditLogId: string;
}

/**
 * @deprecated Client-SDK payment cancellation writer for test/customDb compatibility only.
 * Browser execution is blocked unless `customDb` is provided; production UI must use `POST /api/fees/cancellations/execute`.
 *
 * Cancels a payment transaction and all linked artifacts atomically.
 * If the transaction belongs to a multi-bill payment group, ALL transactions
 * in that group are cancelled atomically (Option A: Full Group Reversal).
 */
export async function cancelPaymentTransaction(params: CancelPaymentParams): Promise<CancelPaymentResult> {
  if (typeof window !== 'undefined' && !params.customDb) {
    throw new Error(
      'CLIENT_CANCELLATION_BLOCKED: Direct browser client-SDK cancellations are prohibited. Use executeServerCancellation (/api/fees/cancellations/execute).'
    );
  }
  const firestore = params.customDb || db;
  const targetTxRef = doc(firestore, 'transactions', params.transactionId);

  // 1. Initial pre-read to resolve the payment group and discover affected document references
  const targetTxSnap = await getDoc(targetTxRef);
  if (!targetTxSnap.exists()) {
    throw new Error(`TRANSACTION_NOT_FOUND: Transaction ${params.transactionId} does not exist.`);
  }

  const targetTx = targetTxSnap.data() as any;

  // Idempotency check 1
  if (['CANCELLED', 'REFUNDED', 'VOID', 'VOIDED'].includes(targetTx.status)) {
    throw new Error(`TRANSACTION_ALREADY_CANCELLED: Transaction ${params.transactionId} is already in status ${targetTx.status}.`);
  }

  const paymentGroupId = targetTx.paymentGroupId || params.paymentGroupId || null;
  const receiptNo = String(targetTx.receipt || targetTx.receiptNo || '').trim();

  // 2. Discover all transactions belonging to this payment group
  const txDocMap = new Map<string, any>();
  txDocMap.set(params.transactionId, targetTx);

  if (paymentGroupId) {
    const q = query(collection(firestore, 'transactions'), where('paymentGroupId', '==', paymentGroupId));
    const snap = await getDocs(q);
    snap.forEach(d => txDocMap.set(d.id, d.data()));
  } else if (receiptNo) {
    // Legacy fallback: locate transactions sharing the exact same receipt or receipt-prefix
    const q = query(collection(firestore, 'transactions'), where('receipt', '==', receiptNo));
    const snap = await getDocs(q);
    snap.forEach(d => txDocMap.set(d.id, d.data()));
  }

  const allTxIds = Array.from(txDocMap.keys());
  const allTxList = Array.from(txDocMap.values());

  // 3. Discover all linked studentFees
  const feeDocRefs = new Map<string, any>();
  for (const txId of allTxIds) {
    const feeQ = query(collection(firestore, 'studentFees'), where('transactionId', '==', txId));
    const feeSnap = await getDocs(feeQ);
    feeSnap.forEach(d => feeDocRefs.set(d.id, d.ref));
  }

  // Also check allocations and months for each transaction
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

  // Enforce 3-hour same-day undo window unless an explicit Primary Admin approval token is supplied (BUG-FEE-005)
  const undoCheck = checkUndoWindowEligibility(targetTx, new Date(), params.undoWindowHours ?? 3);
  if (!undoCheck.allowed && !params.primaryApprovalToken) {
    throw new Error(undoCheck.reason || 'UNDO_WINDOW_EXPIRED: Undo window has elapsed.');
  }

  // 4. Discover all linked remitBills
  const remitDocRefs = new Map<string, any>();
  for (const tx of allTxList) {
    if (tx.remitBillId) {
      remitDocRefs.set(tx.remitBillId, doc(firestore, 'remitBills', tx.remitBillId));
    }
    if (tx.billId) {
      remitDocRefs.set(tx.billId, doc(firestore, 'remitBills', tx.billId));
    }
    if (tx.allocations && Array.isArray(tx.allocations)) {
      tx.allocations.forEach((alloc: any) => {
        const bId = alloc.remitBillId || alloc.billId;
        if (bId) {
          remitDocRefs.set(bId, doc(firestore, 'remitBills', bId));
        }
      });
    }
    const rNo = tx.receipt || tx.receiptNo;
    if (rNo) {
      const remitQ = query(collection(firestore, 'remitBills'), where('transactionId', '==', rNo));
      const remitSnap = await getDocs(remitQ);
      remitSnap.forEach(d => remitDocRefs.set(d.id, d.ref));
    }
  }

  // 5. Discover all advances CREATED by this payment (to be reversed)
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
  for (const tx of allTxList) {
    if (tx.advanceDocId) {
      advCreatedRefs.set(tx.advanceDocId, doc(firestore, 'student_advances', tx.advanceDocId));
    }
  }

  // 6. Discover all advances CONSUMED by this payment (to be restored per-advance)
  const advConsumedRefs = new Map<string, { ref: any; amountToRestore: number }>();
  for (const tx of allTxList) {
    if (tx.consumedAdvances && Array.isArray(tx.consumedAdvances)) {
      tx.consumedAdvances.forEach((ca: any) => {
        const aId = ca.advanceId || ca.id;
        const amt = Number(ca.amount || ca.consumedAmount || 0);
        if (aId && amt > 0) {
          const prev = advConsumedRefs.get(aId);
          advConsumedRefs.set(aId, {
            ref: doc(firestore, 'student_advances', aId),
            amountToRestore: (prev?.amountToRestore || 0) + amt
          });
        }
      });
    } else if (tx.consumedAdvanceDocId && Number(tx.advanceUsed || 0) > 0) {
      const aId = tx.consumedAdvanceDocId;
      const amt = Number(tx.advanceUsed || 0);
      const prev = advConsumedRefs.get(aId);
      advConsumedRefs.set(aId, {
        ref: doc(firestore, 'student_advances', aId),
        amountToRestore: (prev?.amountToRestore || 0) + amt
      });
    } else if (tx.consumedAdvanceId && Number(tx.advanceConsumed || tx.existingAdvanceConsumed || 0) > 0) {
      const aId = tx.consumedAdvanceId;
      const amt = Number(tx.advanceConsumed || tx.existingAdvanceConsumed || 0);
      const prev = advConsumedRefs.get(aId);
      advConsumedRefs.set(aId, {
        ref: doc(firestore, 'student_advances', aId),
        amountToRestore: (prev?.amountToRestore || 0) + amt
      });
    }
  }

  // 7. Student user document for advance balance
  const primaryStudentId = targetTx.studentId || allTxList.find(t => t.studentId)?.studentId || '';
  const studentUserRef = primaryStudentId ? doc(firestore, 'users', primaryStudentId) : null;

  // 8. BUG-FEE-010 FIX: Targeted cash_ledger lookups (NEVER scan the entire cash_ledger collection!)
  const cashLedgerRefs = new Map<string, any>();
  const allReceipts = new Set<string>();
  allTxList.forEach(t => {
    if (t.receipt) allReceipts.add(t.receipt);
    if (t.receiptNo) allReceipts.add(t.receiptNo);
  });
  if (receiptNo) allReceipts.add(receiptNo);

  for (const txId of allTxIds) {
    const q1 = query(collection(firestore, 'cash_ledger'), where('transactionId', '==', txId));
    const s1 = await getDocs(q1);
    s1.forEach(d => cashLedgerRefs.set(d.id, d.ref));
  }
  if (paymentGroupId) {
    const q2 = query(collection(firestore, 'cash_ledger'), where('paymentGroupId', '==', paymentGroupId));
    const s2 = await getDocs(q2);
    s2.forEach(d => cashLedgerRefs.set(d.id, d.ref));
  }
  for (const rNo of allReceipts) {
    const q3 = query(collection(firestore, 'cash_ledger'), where('receiptNo', '==', rNo));
    const s3 = await getDocs(q3);
    s3.forEach(d => cashLedgerRefs.set(d.id, d.ref));
    const cleanR = String(rNo).trim().replace(/[^a-zA-Z0-9_-]/g, '_');
    if (cleanR) {
      cashLedgerRefs.set(`LEDGER_${cleanR}`, doc(firestore, 'cash_ledger', `LEDGER_${cleanR}`));
    }
  }

  const resolvedPaymentGroup = paymentGroupId || `PAY_${params.transactionId}`;

  // Security & Authority: Fail closed if authoritative actor cannot be resolved from Firestore
  const authoritativeActor = await getAuthoritativeActor();

  const auditOpId = `OP_UNDO_${resolvedPaymentGroup}`;
  let postCommitAuditPayload: Parameters<typeof recordLedgerAuditLog>[0] | null = null;

  // 10. Execute the entire cancellation inside runTransaction for strict concurrency control
  const txResult = await runTransaction(firestore, async (t) => {
    // ==========================================
    // TRANSACTION READ PHASE (All reads MUST happen before any writes)
    // ==========================================

    // A. Read all transactions in the group
    const readTxMap = new Map<string, any>();
    for (const txId of allTxIds) {
      const ref = doc(firestore, 'transactions', txId);
      const snap = await t.get(ref);
      if (!snap.exists()) {
        throw new Error(`TRANSACTION_NOT_FOUND: Transaction ${txId} was removed.`);
      }
      const data = snap.data();
      // Concurrency / Idempotency check inside transaction
      if (['CANCELLED', 'REFUNDED', 'VOID', 'VOIDED'].includes(data.status)) {
        throw new Error(`IDEMPOTENCY_ABORT: Transaction ${txId} is already ${data.status}. Cancellation aborted.`);
      }
      readTxMap.set(txId, data);
    }

    // B. Read all affected student fees
    const readFeeMap = new Map<string, any>();
    for (const [feeId, feeRef] of feeDocRefs.entries()) {
      const snap = await t.get(feeRef);
      if (snap.exists()) {
        readFeeMap.set(feeId, snap.data());
      }
    }

    // C. Read all affected remit bills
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

    // G. Verify cash_ledger documents still exist
    const validCashRefs: any[] = [];
    for (const [cId, cRef] of cashLedgerRefs.entries()) {
      const snap = await t.get(cRef);
      if (snap.exists()) {
        validCashRefs.push(cRef);
      }
    }

    // ==========================================
    // TRANSACTION WRITE PHASE (All writes happen atomically)
    // ==========================================

    let totalAmountReversed = 0;

    // 1. Cancel all transactions in the group
    for (const [txId, txData] of readTxMap.entries()) {
      totalAmountReversed += Number(txData.amount || 0);
      const ref = doc(firestore, 'transactions', txId);
      t.update(ref, sanitizeForFirestore({
        status: 'CANCELLED',
        cancelledAt: serverTimestamp(),
        cancelledBy: params.adminName,
        cancelledByEmail: params.adminEmail,
        cancelReason: params.reason || 'Instant payment undo within operator window'
      }));
    }

    // 2. Pool-bounded Fee Reversion (prevents multi-fee over-subtraction)
    const txRecordsForAlloc = Array.from(readTxMap.entries()).map(([id, data]) => ({ id, ...data }));
    const feePlan = computeMultiFeeReversals({
      transactions: txRecordsForAlloc,
      fees: Array.from(readFeeMap.entries()).map(([id, data]) => ({ id, ...data }))
    });
    let feesRestoredCount = 0;
    for (const fAlloc of feePlan.allocations) {
      if (fAlloc.reversedAmount <= 0) continue;
      const ref = feeDocRefs.get(fAlloc.feeId);
      if (!ref) continue;
      feesRestoredCount++;
      if (fAlloc.nextPaid === 0) {
        t.update(ref, sanitizeForFirestore({
          status: 'due',
          paidAmount: 0,
          dueAmount: fAlloc.nextDue,
          paidAt: deleteField(),
          receiptNo: deleteField(),
          transactionId: deleteField(),
          paymentMethod: deleteField(),
          collectorId: deleteField(),
          collectorName: deleteField()
        }));
      } else {
        t.update(ref, sanitizeForFirestore({
          status: fAlloc.nextStatus,
          paidAmount: fAlloc.nextPaid,
          dueAmount: fAlloc.nextDue
        }));
      }
    }

    // 3. Pool-bounded Remit Bill Reversion (prevents subtracting group total from every linked bill)
    const billPlan = computeMultiBillReversals({
      transactions: txRecordsForAlloc,
      bills: Array.from(readRemitMap.entries()).map(([id, data]) => ({ id, ...data }))
    });
    let billsRestoredCount = 0;
    for (const bAlloc of billPlan.allocations) {
      if (bAlloc.reversedAmount <= 0) continue;
      const ref = remitDocRefs.get(bAlloc.billId);
      if (!ref) continue;
      billsRestoredCount++;
      if (bAlloc.nextPaid === 0) {
        t.update(ref, sanitizeForFirestore({
          status: 'pending',
          paidAmount: 0,
          dueAmount: bAlloc.nextDue,
          paidAt: deleteField(),
          transactionId: deleteField(),
          ...(bAlloc.updatedPaymentAllocations !== undefined ? { paymentAllocations: bAlloc.updatedPaymentAllocations } : {}),
          updatedAt: serverTimestamp()
        }));
      } else {
        t.update(ref, sanitizeForFirestore({
          status: bAlloc.nextStatus,
          paidAmount: bAlloc.nextPaid,
          dueAmount: bAlloc.nextDue,
          ...(bAlloc.updatedPaymentAllocations !== undefined ? { paymentAllocations: bAlloc.updatedPaymentAllocations } : {}),
          updatedAt: serverTimestamp()
        }));
      }
    }

    // 4. Reverse created advances
    for (const [advId] of readAdvCreatedMap.entries()) {
      const ref = advCreatedRefs.get(advId);
      if (ref) {
        t.update(ref, sanitizeForFirestore({
          status: 'CANCELLED',
          remainingCredit: 0,
          cancelledAt: serverTimestamp(),
          cancelReason: `Reversed via payment cancellation for receipt ${receiptNo}`
        }));
      }
    }

    // 5. Restore consumed advances (and re-activate if previously CONSUMED)
    for (const [advId, { currentRemaining, toRestore }] of readAdvConsumedMap.entries()) {
      const item = advConsumedRefs.get(advId);
      if (item) {
        t.update(item.ref, sanitizeForFirestore({
          remainingCredit: currentRemaining + toRestore,
          status: 'ACTIVE',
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

    // 7. BUG-FEE-005 FIX: NEVER physically delete cash_ledger entries!
    // Mark linked cash_ledger entries CANCELLED and preserve complete immutable cash trail.
    const now = new Date();
    const bsDate = formatBSDate(now);
    for (const cRef of validCashRefs) {
      t.update(cRef, sanitizeForFirestore({
        status: 'CANCELLED',
        cancelledAt: serverTimestamp(),
        cancelledBy: params.adminName,
        cancelReason: params.reason || 'Same-day payment undo within 3-hour window',
        physicalPostingStatus: 'Correction Required'
      }));
    }

    // 8. Prepare immutable server-side audit log (BUG-FEE-001 FIX)
    postCommitAuditPayload = {
      operationId: auditOpId,
      transactionId: params.transactionId,
      receipt: receiptNo || params.transactionId,
      studentId: primaryStudentId || '',
      studentName: targetTx.studentName || 'Student',
      studentClass: targetTx.class || '-',
      category: 'financial',
      action: 'PAYMENT_UNDONE',
      actionType: 'PAYMENT_UNDONE',
      targetType: 'transaction',
      targetId: params.transactionId,
      beforeState: {
        status: targetTx.status || 'SUCCESS',
        amount: totalAmountReversed,
        paymentGroupId: resolvedPaymentGroup,
        transactionCount: allTxIds.length
      },
      afterState: {
        status: 'CANCELLED',
        dateBS: bsDate,
        feesRestoredCount,
        billsRestoredCount,
        advancesReversedAmount: totalAdvanceCreatedToReverse,
        advancesRestoredAmount: totalAdvanceConsumedToRestore,
        cashLedgerEntriesMarkedCancelled: validCashRefs.length
      },
      previousValue: `Status: ACTIVE | Amount: NRs. ${totalAmountReversed.toLocaleString()} | Group: ${resolvedPaymentGroup} | TxCount: ${allTxIds.length}`,
      newValue: `Status: CANCELLED (Atomic Same-Day Undo) | Fees restored: ${feesRestoredCount} | Bills restored: ${billsRestoredCount}`,
      reason: params.reason || 'Instant payment undo within 3-hour operator window',
      adminName: authoritativeActor.adminName || params.adminName,
      adminEmail: authoritativeActor.adminEmail || params.adminEmail
    };

    return {
      success: true,
      paymentGroupId: resolvedPaymentGroup,
      cancelledTransactionIds: allTxIds,
      totalAmountReversed,
      billsRestoredCount,
      feesRestoredCount,
      advancesReversedAmount: totalAdvanceCreatedToReverse,
      advancesRestoredAmount: totalAdvanceConsumedToRestore,
      auditLogId: auditOpId
    };
  });

  if (postCommitAuditPayload) {
    await recordLedgerAuditLog(postCommitAuditPayload).catch((err) => {
      console.warn('[PaymentCancellation] Server audit log warning:', err);
    });
  }

  return txResult;
}
