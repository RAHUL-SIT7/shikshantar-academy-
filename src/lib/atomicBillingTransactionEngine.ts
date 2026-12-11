import {
  Firestore,
  doc,
  collection,
  getDoc,
  runTransaction,
  serverTimestamp
} from 'firebase/firestore';
import { auth } from '../firebase';
import { sanitizeForFirestore, validateRemitBillPayload } from './firestoreSanitize';
import { formatBSDate } from './nepaliDate';
import { getAuthoritativeActor, recordLedgerAuditLog } from './auditLogger';
import { getNepaliMonthIndex } from './nepaliBillingCoverage';
import { scanHighestExistingSequence } from './documentNumberingEngine';

export interface AtomicBillingStudentRequest {
  student: {
    id: string;
    name?: string;
    fullName?: string;
    rollNumber?: string | number;
    studentId?: string;
    class?: string;
    guardianName?: string;
    admissionEventId?: string;
    admissionNumber?: string;
    admissionNo?: string;
    permanentStudentId?: string;
    physicalRegisterNo?: string;
    physicalFolioPageNo?: string;
  };
  unbilledForStudent: string[];
  mappedNepaliMonthIds: Array<{ monthName: string; monthId: string; fullKey: string }>;
  itemizedCharges: Array<{
    name: string;
    rate: number;
    multiplier?: number;
    discount?: number;
    total: number;
    month?: string;
    frequency?: string;
  }>;
  totalAmount: number;
}

export interface AtomicBillingExecutionOptions {
  db: Firestore;
  customDb?: Firestore;
  academicYear: string;
  creatorName: string;
  reissueContext?: { fromBillNo?: string };
  feeStructureVersion?: string;
  feeStructureSnapshotId?: string;
  idempotencyKey?: string;
}

export interface AtomicBillingResult {
  success: boolean;
  skipped: boolean;
  billId?: string;
  billNo?: string;
  studentId: string;
  studentName: string;
  totalAmount: number;
  itemizedCharges: any[];
  coveredMonths: string[];
  reissuedFromBillNo?: string;
  message?: string;
}

/**
 * Atomically generates a remit bill for a student within a Firestore transaction.
 * Enforces mutual exclusion on:
 * 1. Annual Fee (once per academic year per student via annual_fee_locks/{year}_{studentId})
 * 2. Admission Fee (once per admission event via admission_fee_locks/{admissionEventId})
 * 3. Monthly charges (via billing_month_locks/{year}_{studentId}_{monthId})
 * 4. Sequential collision-free document numbering (via document_sequences/RMT_{year})
 */
export async function generateSingleStudentBillTransactionally(
  options: AtomicBillingExecutionOptions,
  req: AtomicBillingStudentRequest
): Promise<AtomicBillingResult> {
  const { academicYear, creatorName, reissueContext } = options;
  const db = options.customDb || options.db;
  const { student, unbilledForStudent, mappedNepaliMonthIds, itemizedCharges } = req;

  const studentId = student.id;
  const studentName = student.name || student.fullName || 'Student';
  const cleanYear = (academicYear || '').replace(/\D/g, '') || '2083';

  // Phase 10 Step 7 (NEW-05): In browser context, route ALL remit bill generation through
  // the trusted server-authoritative endpoint POST /api/fees/remit-bills/generate.
  // The Client-SDK Firestore path below is strictly retained for Node/Firestore-Emulator harnesses
  // (when typeof window === 'undefined' or explicit options.customDb is injected).
  if (typeof window !== 'undefined' && !options.customDb) {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      throw new Error('AUTH_REQUIRED: Active admin authentication is required to generate remit bills.');
    }
    const idToken = await currentUser.getIdToken();
    const { fees: _ignoreFees, ...safeStudentMeta } = student as any;

    const response = await fetch('/api/fees/remit-bills/generate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({
        studentId,
        student: safeStudentMeta,
        academicYear: cleanYear,
        unbilledForStudent,
        itemizedCharges: itemizedCharges.map((it: any) => ({
          name: it.name,
          rate: Math.round(Number(it.rate || 0)),
          multiplier: Math.round(Number(it.multiplier ?? it.months ?? 1)),
          discount: Math.round(Number(it.discount || 0)),
          total: Math.round(Number(it.total || 0)),
          month: it.month,
          frequency: it.frequency
        })),
        reissueContext,
        feeStructureVersion: options.feeStructureVersion,
        feeStructureSnapshotId: options.feeStructureSnapshotId,
        idempotencyKey: options.idempotencyKey
      })
    });

    const data = await response.json().catch(() => ({}));
    if (response.status === 409 && data?.skipped === true) {
      return {
        success: true,
        skipped: true,
        studentId,
        studentName,
        totalAmount: 0,
        itemizedCharges: [],
        coveredMonths: [],
        message: data?.error || `Student ${studentName} was skipped because all requested charges/months are already claimed.`
      };
    }

    if (!response.ok) {
      throw new Error(data?.error || data?.code || `Failed to generate remit bill (HTTP ${response.status}).`);
    }

    return {
      success: true,
      skipped: Boolean(data?.skipped),
      billId: data?.billId,
      billNo: data?.billNo,
      studentId: data?.studentId || studentId,
      studentName: data?.studentName || studentName,
      totalAmount: Math.round(Number(data?.totalAmount || 0)),
      itemizedCharges: Array.isArray(data?.itemizedCharges) ? data.itemizedCharges : [],
      coveredMonths: Array.isArray(data?.coveredMonths) ? data.coveredMonths : [],
      reissuedFromBillNo: data?.reissuedFromBillNo,
      message: data?.message
    };
  }

  // Determine explicit admission event identity:
  // Defaults to student.admissionEventId -> student.admissionNumber -> student.admissionNo -> student.id
  const admissionEventId =
    student.admissionEventId ||
    student.admissionNumber ||
    student.admissionNo ||
    student.id;

  // Security & Authority: Fail closed if authoritative actor cannot be resolved from Firestore
  const authoritativeActor = await getAuthoritativeActor();

  // BUG-FEE-008 FIX: Pre-scan highest existing sequence if document_sequences/RMT_{year} is missing
  let scannedSequenceBaseline = 0;
  try {
    const preSeqSnap = await getDoc(doc(db, 'document_sequences', `RMT_${cleanYear}`));
    if (!preSeqSnap.exists()) {
      scannedSequenceBaseline = await scanHighestExistingSequence('RMT', Number(cleanYear) || 2083);
    }
  } catch {
    scannedSequenceBaseline = 0;
  }

  let postCommitAuditPayload: Parameters<typeof recordLedgerAuditLog>[0] | null = null;

  const txResult = await runTransaction(db, async (transaction) => {
    // ----------------------------------------------------------------------
    // PHASE 1: READ ALL LOCKS & SEQUENCES INSIDE THE TRANSACTION
    // ----------------------------------------------------------------------

    // A. Annual Fee Lock
    const hasAnnualCharge = itemizedCharges.some(it => it.name.includes('Annual'));
    const annualLockRef = doc(db, 'annual_fee_locks', `${cleanYear}_${studentId}`);
    let annualLockDoc: any = null;
    if (hasAnnualCharge) {
      annualLockDoc = await transaction.get(annualLockRef);
    }

    // B. Admission Fee Lock
    const hasAdmissionCharge = itemizedCharges.some(it => it.name.includes('Admission'));
    const admissionLockRef = doc(db, 'admission_fee_locks', `${admissionEventId}`);
    let admissionLockDoc: any = null;
    if (hasAdmissionCharge) {
      admissionLockDoc = await transaction.get(admissionLockRef);
    }

    // C. Monthly Coverage Locks
    const monthLockRefs = unbilledForStudent.map(mName => {
      const mapping = mappedNepaliMonthIds.find(m => m.monthName === mName);
      const mId = mapping?.monthId || mName;
      return {
        monthName: mName,
        monthId: mId,
        ref: doc(db, 'billing_month_locks', `${cleanYear}_${studentId}_${mId}`)
      };
    });

    const monthLockDocs: Array<{ monthName: string; monthId: string; ref: any; snap: any }> = [];
    for (const item of monthLockRefs) {
      const snap = await transaction.get(item.ref);
      monthLockDocs.push({ ...item, snap });
    }

    // D. Document Number Sequence
    const seqDocRef = doc(db, 'document_sequences', `RMT_${cleanYear}`);
    const seqSnap = await transaction.get(seqDocRef);

    // ----------------------------------------------------------------------
    // PHASE 2: ATOMIC CONFLICT FILTERING & ELIGIBILITY EVALUATION
    // ----------------------------------------------------------------------

    const effectiveCharges: typeof itemizedCharges = [];
    const effectiveMonths: string[] = [];

    // Filter Monthly charges against claimed month locks
    unbilledForStudent.forEach(mName => {
      const lock = monthLockDocs.find(l => l.monthName === mName);
      if (lock?.snap?.exists() && lock.snap.data()?.status === 'active') {
        // Month already claimed by a concurrent active bill! Skip this month.
        return;
      }
      effectiveMonths.push(mName);
    });

    // Filter itemized charges
    itemizedCharges.forEach(item => {
      const iName = item.name || '';

      // Annual Fee Check
      if (iName.includes('Annual')) {
        if (annualLockDoc?.exists() && annualLockDoc.data()?.status === 'active') {
          // Annual Fee has ALREADY been claimed by another active bill! Omit from this bill.
          return;
        }
      }

      // Admission Fee Check
      if (iName.includes('Admission')) {
        if (admissionLockDoc?.exists() && admissionLockDoc.data()?.status === 'active') {
          // Admission Fee has ALREADY been claimed for this admission event! Omit from this bill.
          return;
        }
      }

      // Monthly Recurring Items Check (Tuition, Transport, Computer, Academy, etc.)
      const isRecurringMonthly =
        iName.includes('Tuition') ||
        iName.includes('Transport') ||
        iName.includes('Computer') ||
        iName.includes('Academy') ||
        iName.includes('Sports');

      if (isRecurringMonthly) {
        if (effectiveMonths.length === 0) {
          // No unbilled months remain for this student
          return;
        }
        // Scale rate accurately to effective unbilled months
        const unitRate = item.rate || (item.total / Math.max(1, unbilledForStudent.length));
        const newTotal = unitRate * effectiveMonths.length;
        const discount = (item.discount || 0) * (effectiveMonths.length / Math.max(1, unbilledForStudent.length));
        effectiveCharges.push({
          ...item,
          multiplier: effectiveMonths.length,
          rate: unitRate,
          discount,
          total: Math.max(0, newTotal - discount)
        });
        return;
      }

      // Other custom / exam charges
      effectiveCharges.push(item);
    });

    // If zero effective charges or zero effective months remain, abort bill creation cleanly
    const effectiveTotalAmount = effectiveCharges.reduce((sum, it) => sum + (Number(it.total) || 0), 0);
    if (effectiveCharges.length === 0 || effectiveTotalAmount <= 0) {
      return {
        success: true,
        skipped: true,
        studentId,
        studentName,
        totalAmount: 0,
        itemizedCharges: [],
        coveredMonths: [],
        message: `Student ${studentName} was skipped because all requested charges/months are already claimed.`
      };
    }

    // ----------------------------------------------------------------------
    // PHASE 3: ALLOCATE ATOMIC SEQUENTIAL DOCUMENT NUMBER (BUG-FEE-008 FIXED)
    // ----------------------------------------------------------------------
    let currentLastNum = scannedSequenceBaseline;
    if (seqSnap.exists()) {
      const seqData = seqSnap.data() || {};
      currentLastNum = Math.max(
        scannedSequenceBaseline,
        Number(seqData.lastNumber || 0),
        Number(seqData.lastIssuedSequence || 0)
      );
    }
    const nextNum = currentLastNum + 1;
    const docSerial = `RMT-${cleanYear}-${String(nextNum).padStart(6, '0')}`;

    // ----------------------------------------------------------------------
    // PHASE 4: ATOMIC TRANSACTIONAL WRITES
    // ----------------------------------------------------------------------

    // A. Update Sequence Counter (synchronize BOTH lastNumber and lastIssuedSequence)
    transaction.set(
      seqDocRef,
      {
        lastNumber: nextNum,
        lastIssuedSequence: nextNum,
        docType: 'RMT',
        bsYear: Number(cleanYear) || 2083,
        academicYear: cleanYear,
        updatedAt: serverTimestamp()
      },
      { merge: true }
    );

    // B. Create Remit Bill Document (preserving immutable fee structure snapshot & permanent identity)
    const billRef = doc(collection(db, 'remitBills'));
    const currentBS = formatBSDate(new Date());
    const periodLabel = effectiveMonths.length === 1
      ? `${effectiveMonths[0]} (1 Month)`
      : `${effectiveMonths[0]} to ${effectiveMonths[effectiveMonths.length - 1]} (${effectiveMonths.length} Months)`;

    const permanentStudentId = student.permanentStudentId || student.studentId || '';
    const physicalRegisterRef =
      student.physicalRegisterNo || student.physicalFolioPageNo
        ? `${student.physicalRegisterNo || 'REG'} / Page ${student.physicalFolioPageNo || '-'}`
        : '';

    const billPayload: Record<string, any> = {
      id: billRef.id,
      billNo: docSerial,
      studentId: student.id,
      studentUid: student.id,
      permanentStudentId: permanentStudentId || null,
      studentName: studentName,
      class: student.class || '',
      billingPeriod: periodLabel,
      periodMonths: effectiveMonths.length,
      coveredMonths: effectiveMonths,
      academicYear: cleanYear,
      itemizedCharges: effectiveCharges,
      feeStructureVersion: options.feeStructureVersion || `v1_${cleanYear}`,
      feeStructureSnapshotId: options.feeStructureSnapshotId || null,
      chargeSnapshotImmutable: true,
      physicalRegisterNo: student.physicalRegisterNo || null,
      physicalFolioPageNo: student.physicalFolioPageNo || null,
      physicalRegisterRef: physicalRegisterRef || null,
      physicalPostingStatus: 'Pending',
      totalAmount: Math.round(effectiveTotalAmount),
      paidAmount: 0,
      dueAmount: Math.round(effectiveTotalAmount),
      status: 'pending',
      createdAt: currentBS,
      createdBy: creatorName
    };

    const rollVal = student.rollNumber || student.studentId;
    if (rollVal && String(rollVal).trim() !== '') {
      billPayload.studentRoll = String(rollVal).trim();
    }
    if (student.guardianName && String(student.guardianName).trim() !== '') {
      billPayload.guardianName = String(student.guardianName).trim();
    }
    if (reissueContext && typeof reissueContext.fromBillNo === 'string' && reissueContext.fromBillNo.trim() !== '') {
      billPayload.reissuedFromBillNo = reissueContext.fromBillNo.trim();
    }

    const validation = validateRemitBillPayload(billPayload);
    if (!validation.isValid) {
      throw new Error(`Validation failed for student ${studentName}: ${validation.errors.join(', ')}`);
    }

    transaction.set(billRef, sanitizeForFirestore(billPayload));

    // C. Write Uniqueness Locks
    // 1. Annual Fee Lock
    if (effectiveCharges.some(it => it.name.includes('Annual'))) {
      transaction.set(annualLockRef, {
        claimed: true,
        status: 'active',
        studentId,
        academicYear: cleanYear,
        billId: billRef.id,
        billNo: docSerial,
        amount: effectiveCharges.find(it => it.name.includes('Annual'))?.total || 3500,
        claimedAt: new Date().toISOString()
      });
    }

    // 2. Admission Fee Lock
    if (effectiveCharges.some(it => it.name.includes('Admission'))) {
      transaction.set(admissionLockRef, {
        claimed: true,
        status: 'active',
        studentId,
        admissionEventId,
        billId: billRef.id,
        billNo: docSerial,
        amount: effectiveCharges.find(it => it.name.includes('Admission'))?.total || 2500,
        claimedAt: new Date().toISOString()
      });
    }

    // 3. Monthly Locks
    effectiveMonths.forEach(mName => {
      const lock = monthLockRefs.find(l => l.monthName === mName);
      if (lock) {
        transaction.set(lock.ref, {
          claimed: true,
          status: 'active',
          studentId,
          academicYear: cleanYear,
          monthName: mName,
          monthId: lock.monthId,
          billId: billRef.id,
          billNo: docSerial,
          claimedAt: new Date().toISOString()
        });
      }
    });

    // D. Write Deterministic Child Documents
    // 1. billItems
    effectiveCharges.forEach(item => {
      const chargeSlug = (item.name || 'charge').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      effectiveMonths.forEach(mName => {
        const mapping = mappedNepaliMonthIds.find(m => m.monthName === mName);
        const mId = mapping?.monthId || mName;
        const billItemDocId = `${studentId}_${cleanYear}_${mId}_${chargeSlug}`;
        const billItemRef = doc(db, 'billItems', billItemDocId);

        transaction.set(
          billItemRef,
          sanitizeForFirestore({
            id: billItemDocId,
            billId: billRef.id,
            billNo: docSerial,
            studentId,
            academicYear: cleanYear,
            month: mName,
            monthId: mId,
            chargeName: item.name,
            chargeSlug,
            unitRate: item.rate,
            amount: item.rate,
            total: item.total,
            status: 'active',
            createdAt: new Date().toISOString()
          }),
          { merge: true }
        );
      });
    });

    // 2. studentFees
    effectiveCharges.forEach(item => {
      if (item.name.includes('Arrears') || item.name.includes('Outstanding') || item.rate < 0) return;

      let fType = 'Other Fee';
      if (item.name.includes('Tuition')) fType = 'Tuition Fee';
      else if (item.name.includes('Computer')) fType = 'Computer Fee';
      else if (item.name.includes('Transport')) fType = 'Transportation Fee';
      else if (item.name.includes('Academy') || item.name.includes('Sports')) fType = 'Academy Fee';
      else if (item.name.includes('Annual')) fType = 'Annual Fee';
      else if (item.name.includes('Admission')) fType = 'Admission Fee';
      else if (item.name.includes('Exam')) fType = 'Terminal Exam Fee';
      else fType = item.name;

      if (fType === 'Annual Fee' || fType === 'Admission Fee') {
        const feeId = `${studentId}_${cleanYear}_${fType.replace(/\s+/g, '')}`;
        const feeRef = doc(db, 'studentFees', feeId);
        transaction.set(
          feeRef,
          sanitizeForFirestore({
            studentId,
            month: effectiveMonths[0] || 'Baisakh',
            academicYear: cleanYear,
            type: fType,
            totalFee: item.rate || item.total,
            paidAmount: 0,
            dueAmount: item.rate || item.total,
            status: 'due',
            remitBillId: billRef.id,
            createdAt: new Date().toISOString()
          }),
          { merge: true }
        );
      } else {
        effectiveMonths.forEach(monthName => {
          // BUG-FEE-002 FIX: Always include cleanYear in monthly studentFees doc ID to prevent cross-year collisions
          const feeId = `${studentId}_${cleanYear}_${monthName.replace(/\s+/g, '')}_${fType.replace(/\s+/g, '')}`;
          const feeRef = doc(db, 'studentFees', feeId);
          const monthlyRate = Math.round(item.rate || (item.total / effectiveMonths.length));

          transaction.set(
            feeRef,
            sanitizeForFirestore({
              studentId,
              permanentStudentId: permanentStudentId || null,
              month: monthName,
              academicYear: cleanYear,
              type: fType,
              totalFee: monthlyRate,
              paidAmount: 0,
              dueAmount: monthlyRate,
              status: 'due',
              remitBillId: billRef.id,
              billNo: docSerial,
              feeStructureVersion: options.feeStructureVersion || `v1_${cleanYear}`,
              createdAt: new Date().toISOString()
            }),
            { merge: true }
          );
        });
      }
    });

    // E. Prepare Immutable Audit Log (BUG-FEE-001 FIX: routed post-commit via trusted /api/audit/log)
    const opId = `OP_BILL_${docSerial}`;
    postCommitAuditPayload = {
      operationId: opId,
      category: 'financial',
      action: 'BILL_GENERATED',
      actionType: 'BILL_GENERATED',
      targetType: 'remit_bill',
      targetId: billRef.id,
      receipt: docSerial,
      studentId: studentId,
      studentName: studentName,
      studentClass: student.class || '-',
      beforeState: {
        status: 'unbilled',
        requestedMonths: unbilledForStudent
      },
      afterState: {
        billId: billRef.id,
        billNo: docSerial,
        academicYear: cleanYear,
        totalAmount: Math.round(effectiveTotalAmount),
        coveredMonths: effectiveMonths,
        itemCount: effectiveCharges.length,
        feeStructureVersion: options.feeStructureVersion || `v1_${cleanYear}`,
        status: 'pending'
      },
      previousValue: `Unbilled months requested: ${unbilledForStudent.join(', ')}`,
      newValue: `Generated Bill #${docSerial} | Total: NRs. ${Math.round(effectiveTotalAmount).toLocaleString()} | Months: ${effectiveMonths.join(', ')}`,
      reason: `Authorized bill generation by ${creatorName}`,
      adminName: authoritativeActor.adminName || creatorName
    };

    return {
      success: true,
      skipped: false,
      billId: billRef.id,
      billNo: docSerial,
      studentId,
      studentName,
      totalAmount: Math.round(effectiveTotalAmount),
      itemizedCharges: effectiveCharges,
      coveredMonths: effectiveMonths
    };
  });

  if (postCommitAuditPayload) {
    await recordLedgerAuditLog(postCommitAuditPayload).catch((err) => {
      console.warn('[AtomicBilling] Server audit log warning:', err);
    });
  }

  return txResult;
}

/**
 * Releases/voids all uniqueness locks associated with a remit bill upon Voiding.
 */
export async function releaseBillUniquenessLocks(
  db: Firestore,
  bill: {
    id: string;
    studentId: string;
    academicYear: string;
    coveredMonths?: string[];
    itemizedCharges?: Array<{ name: string }>;
    admissionEventId?: string;
  }
): Promise<void> {
  if (typeof window !== 'undefined') {
    throw new Error('CLIENT_WRITE_BLOCKED: releaseBillUniquenessLocks is restricted to server-side voiding via POST /api/fees/remit-bills/void.');
  }
  const cleanYear = (bill.academicYear || '').replace(/\D/g, '') || '2083';
  const studentId = bill.studentId;

  // Release Annual Fee Lock if present
  if (bill.itemizedCharges?.some(it => it.name?.includes('Annual'))) {
    const annualLockRef = doc(db, 'annual_fee_locks', `${cleanYear}_${studentId}`);
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(annualLockRef);
      if (snap.exists() && snap.data()?.billId === bill.id) {
        tx.set(annualLockRef, { status: 'void', voidedAt: new Date().toISOString() }, { merge: true });
      }
    });
  }

  // Release Admission Fee Lock if present
  if (bill.itemizedCharges?.some(it => it.name?.includes('Admission'))) {
    const admissionEventId = bill.admissionEventId || studentId;
    const admissionLockRef = doc(db, 'admission_fee_locks', `${admissionEventId}`);
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(admissionLockRef);
      if (snap.exists() && snap.data()?.billId === bill.id) {
        tx.set(admissionLockRef, { status: 'void', voidedAt: new Date().toISOString() }, { merge: true });
      }
    });
  }

  // Release Monthly Locks
  if (Array.isArray(bill.coveredMonths)) {
    for (const mName of bill.coveredMonths) {
      const idx = getNepaliMonthIndex(mName);
      const padded = idx >= 0 ? (idx + 1).toString().padStart(2, '0') : null;
      const formattedMonthId = padded ? `${padded}_${mName}` : null;

      // Lock references to release (both canonical formattedMonthId and plain monthName)
      const lockKeys = [mName];
      if (formattedMonthId && formattedMonthId !== mName) {
        lockKeys.push(formattedMonthId);
      }

      for (const key of lockKeys) {
        const mLockRef = doc(db, 'billing_month_locks', `${cleanYear}_${studentId}_${key}`);
        await runTransaction(db, async (tx) => {
          const snap = await tx.get(mLockRef);
          // BUG-FEE-006 FIX: Strictly match billId === bill.id so voiding one bill NEVER releases another active bill's lock
          if (snap.exists() && snap.data()?.billId === bill.id) {
            tx.set(mLockRef, { status: 'void', voidedAt: new Date().toISOString() }, { merge: true });
          }
        });
      }
    }
  }
}
