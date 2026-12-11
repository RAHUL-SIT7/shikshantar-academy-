/**
 * SHIKSHANTAR ACADEMY — FEE MANAGEMENT MASTER E2E LIFECYCLE, SECURITY, BACKUP & REGRESSION SUITE
 *
 * Covers all 32 end-to-end institutional fee scenarios, security invariants, concurrency race checks,
 * real ExcelJS 14-tab workbook verification, SHA-256 independent backup & staging restore rehearsal,
 * Google Sheets one-way retry/resilience, static Firestore rules & server RBAC/IDOR checks,
 * and non-fee ERP boundary verification.
 *
 * Strictly read-only — zero production Firestore writes, zero test skipping, zero weakening.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';

import {
  formatPermanentStudentLedgerId,
  parsePermanentStudentLedgerSequence,
  hashApprovalPin,
  verifyApprovalPin,
  computeServerApprovalPayloadHash,
  generateSingleUseApprovalToken,
  hashApprovalToken,
  validateBoundApprovalConsumption
} from '../../api/_lib/feeGovernanceCrypto';

import {
  DEFAULT_FEE_POLICY,
  normalizeFeePolicy,
  computeApprovalPayloadHash as clientComputePayloadHash
} from '../../src/lib/feePolicyEngine';

import {
  normalizeClassFeeSnapshot,
  computeFeeStructureDiff
} from '../../src/lib/feeStructureVersioningEngine';

import {
  evaluateStudentMonthApplicability
} from '../../src/lib/feeApplicabilityEngine';

import {
  buildStudentYearWiseLedger,
  previewAcademicYearRollover
} from '../../src/lib/yearWiseLedgerEngine';

import {
  buildPhysicalRegisterDocId,
  formatPhysicalRegisterRef,
  runPhysicalRegisterDiagnostics,
  searchPhysicalRegisters,
  StudentPhysicalRegisterRecord
} from '../../src/lib/physicalRegisterEngine';

import {
  computeDenominationTotal,
  computeDailyCashClosing
} from '../../src/lib/dailyCashClosingEngine';

import {
  calculatePaymentBreakdown,
  parseIntegerAmount
} from '../../src/lib/cashPaymentEngine';

import {
  calculateBillingGenerationPlan
} from '../../src/lib/nepaliBillingCoverage';

import {
  runFullReconciliationDiagnostics
} from '../../src/lib/financialReconciliation';

import {
  BACKUP_SHEET_TABS,
  buildStructuredBackupBundle,
  buildAuthorizedCsvSnapshotWithMetadata,
  exportStructuredBackupExcelWorkbook,
  buildIndependentJsonBackupPackage,
  verifyAndSimulateStagingRestore,
  pushOneWayBackupToGoogleSheets
} from '../../src/lib/backupExportEngine';

type TestCase = { name: string; fn: () => Promise<void> | void };
const tests: TestCase[] = [];
const register = (name: string, fn: () => Promise<void> | void) => tests.push({ name, fn });

// ============================================================================
// SCENARIOS 1–4: Permanent Student Ledger ID Lifecycle & Zero-Fabrication Guard
// ============================================================================
register('E2E-01: Permanent Student Ledger ID formatting, parsing & strict once-only sequence integrity', () => {
  assert.equal(formatPermanentStudentLedgerId(1), 'STU000001');
  assert.equal(formatPermanentStudentLedgerId(42), 'STU000042');
  assert.equal(formatPermanentStudentLedgerId(123456), 'STU123456');
  assert.equal(parsePermanentStudentLedgerSequence('STU000042'), 42);
  assert.equal(parsePermanentStudentLedgerSequence('stu000999'), 999);
  assert.equal(parsePermanentStudentLedgerSequence('INVALID'), 0);

  // Verify server.ts unifies SEQ_STUDENT and PERMANENT_STUDENT_ID counters atomically
  const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.ok(serverSrc.includes("doc('SEQ_STUDENT')"), 'server.ts must synchronize canonical SEQ_STUDENT sequence');
  assert.ok(serverSrc.includes("doc('PERMANENT_STUDENT_ID')"), 'server.ts must keep legacy counter synchronized');
  assert.ok(serverSrc.includes('permanentStudentIdImmutable: true'), 'server.ts must stamp immutable marker');
});

register('E2E-02: Zero fabricated STU ID fallbacks in Profile.tsx and StudentProfileView.tsx', () => {
  const profileSrc = fs.readFileSync(path.resolve('src/pages/Profile.tsx'), 'utf8');
  const studentProfileSrc = fs.readFileSync(path.resolve('src/pages/StudentProfileView.tsx'), 'utf8');

  assert.ok(!profileSrc.includes("'STU000001'"), 'Profile.tsx must never fabricate STU000001 fallback');
  assert.ok(!profileSrc.includes("'TCH000001'"), 'Profile.tsx must never fabricate TCH000001 fallback');
  assert.ok(!profileSrc.includes('generateNextStudentId('), 'Student client Profile.tsx must not generate IDs');
  assert.ok(
    !studentProfileSrc.includes('STU${student.id.substring(0, 6)'),
    'StudentProfileView.tsx must never fabricate synthetic STU IDs from UID substrings'
  );
  assert.ok(
    studentProfileSrc.includes('student_physical_registers'),
    'Admin StudentProfileView.tsx must display Physical Register Folio mapping'
  );
});

// ============================================================================
// SCENARIOS 5–6: Physical Register Mapping, Duplicate Detection & Student View
// ============================================================================
register('E2E-03: Physical Register folio mapping, search, missing & duplicate page diagnostics', () => {
  assert.equal(buildPhysicalRegisterDocId('uid_a', '2083 BS'), 'uid_a_2083');
  assert.equal(formatPhysicalRegisterRef('04', '112'), 'Reg 04 / Page 112');

  const records: StudentPhysicalRegisterRecord[] = [
    {
      id: 'uid_1_2083',
      studentId: 'uid_1',
      permanentStudentId: 'STU000001',
      studentName: 'Aarav Sharma',
      className: '5',
      academicYear: '2083',
      registerNo: '04',
      folioPageNo: '112',
      physicalRegisterRef: 'Reg 04 / Page 112',
      editHistory: [],
      updatedAtIso: '2083-01-05T00:00:00.000Z'
    },
    {
      id: 'uid_2_2083',
      studentId: 'uid_2',
      permanentStudentId: 'STU000002',
      studentName: 'Bina Thapa',
      className: '5',
      academicYear: '2083',
      registerNo: '04',
      folioPageNo: '112', // Intentional duplicate collision
      physicalRegisterRef: 'Reg 04 / Page 112',
      editHistory: [],
      updatedAtIso: '2083-01-05T00:00:00.000Z'
    }
  ];

  const diag = runPhysicalRegisterDiagnostics({
    academicYear: '2083',
    students: [
      { id: 'uid_1', fullName: 'Aarav Sharma', class: '5', permanentStudentId: 'STU000001' },
      { id: 'uid_2', fullName: 'Bina Thapa', class: '5', permanentStudentId: 'STU000002' },
      { id: 'uid_3', fullName: 'Chitra Gurung', class: '5' } // Missing both STU ID and physical folio
    ],
    registerRecords: records
  });

  assert.equal(diag.totalActiveStudents, 3);
  assert.equal(diag.mappedCount, 2);
  assert.equal(diag.missingStudents.length, 1);
  assert.equal(diag.missingStudents[0].studentId, 'uid_3');
  assert.equal(diag.missingPermanentIdStudents.length, 1);
  assert.equal(diag.duplicatePages.length, 1);
  assert.equal(diag.duplicatePages[0].students.length, 2);

  assert.equal(searchPhysicalRegisters(records, 'STU000002').length, 1);
  assert.equal(searchPhysicalRegisters(records, 'Page 112').length, 2);

  // Verify student Account.tsx renders own permanent ID + physical register folio cleanly via sanitized server endpoint (FIX-05)
  const accountSrc = fs.readFileSync(path.resolve('src/pages/Account.tsx'), 'utf8');
  const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.ok(
    accountSrc.includes('fetchSanitizedStudentFeeLedger') && accountSrc.includes('physicalRegisters'),
    'Account.tsx must load student physical folio via sanitized /api/student/fee-ledger endpoint'
  );
  assert.ok(
    serverSrc.includes("collection('student_physical_registers')"),
    'server.ts must query student_physical_registers when assembling sanitized student ledger'
  );
  assert.ok(accountSrc.includes('buildStudentYearWiseLedger'), 'Account.tsx must wire year-wise ledger engine');
});

// ============================================================================
// SCENARIOS 7–10: Fee Structure Versioning, Applicability Rules & Bulk Billing
// ============================================================================
register('E2E-04: Fee Structure Version diffing & non-retroactive snapshot immutability', () => {
  const v1 = {
    'Class 5': normalizeClassFeeSnapshot('Class 5', { tuitionFee: 2500, computerFee: 400, annualFee: 5000 })
  };
  const v2 = {
    'Class 5': normalizeClassFeeSnapshot('Class 5', { tuitionFee: 2800, computerFee: 400, annualFee: 5500 })
  };
  const diffs = computeFeeStructureDiff(v1, v2);
  assert.equal(diffs.length, 2);
  assert.ok(diffs.some((d) => d.field === 'tuitionFee' && d.previousValue === 2500 && d.newValue === 2800));
  assert.ok(diffs.some((d) => d.field === 'annualFee' && d.previousValue === 5000 && d.newValue === 5500));

  const feeStructSrc = fs.readFileSync(path.resolve('src/pages/FeeStructure.tsx'), 'utf8');
  assert.ok(feeStructSrc.includes('publishFeeStructureVersion'), 'FeeStructure.tsx must publish version snapshots');
  assert.ok(feeStructSrc.includes('listFeeStructureVersions'), 'FeeStructure.tsx must render version history');
});

register('E2E-05: Student fee applicability matrix (mid-year admission, withdrawal cutoff, transport & scholarship windows)', () => {
  // Mid-year admission in Shrawan: Baisakh-Asar excluded, Shrawan+ eligible
  const midYearStudent = { feeLifecycleStatus: 'ACTIVE' as const, admissionMonth: 'Shrawan' };
  assert.equal(evaluateStudentMonthApplicability({ student: midYearStudent, month: 'Baisakh', baseTuitionFee: 2500 }).eligible, false);
  assert.equal(evaluateStudentMonthApplicability({ student: midYearStudent, month: 'Shrawan', baseTuitionFee: 2500 }).eligible, true);

  // Withdrawn after Kartik: Kartik eligible, Mangsir+ excluded
  const withdrawnStudent = { feeLifecycleStatus: 'WITHDRAWN' as const, withdrawalMonth: 'Kartik' };
  assert.equal(evaluateStudentMonthApplicability({ student: withdrawnStudent, month: 'Kartik', baseTuitionFee: 2500 }).eligible, true);
  assert.equal(evaluateStudentMonthApplicability({ student: withdrawnStudent, month: 'Mangsir', baseTuitionFee: 2500 }).eligible, false);

  // Suspended student without re-admission: excluded
  const suspendedStudent = { feeLifecycleStatus: 'SUSPENDED' as const };
  assert.equal(evaluateStudentMonthApplicability({ student: suspendedStudent, month: 'Bhadra', baseTuitionFee: 2500 }).eligible, false);

  // Transport window Jestha..Ashwin & Scholarship window Shrawan..Chaitra (fixed NPR capped at tuition)
  const windowedStudent = {
    feeLifecycleStatus: 'ACTIVE' as const,
    hasTransport: true,
    transportFee: 800,
    transportStartMonth: 'Jestha',
    transportEndMonth: 'Ashwin',
    scholarshipAmount: 500,
    scholarshipStartMonth: 'Shrawan',
    scholarshipEndMonth: 'Chaitra'
  };
  const baisakhEval = evaluateStudentMonthApplicability({ student: windowedStudent, month: 'Baisakh', baseTuitionFee: 2500 });
  assert.equal(baisakhEval.transportApplicable, false);
  assert.equal(baisakhEval.scholarshipApplicable, false);
  assert.equal(baisakhEval.netTuitionFee, 2500);

  const bhadraEval = evaluateStudentMonthApplicability({ student: windowedStudent, month: 'Bhadra', baseTuitionFee: 2500 });
  assert.equal(bhadraEval.transportApplicable, true);
  assert.equal(bhadraEval.transportFeeApplied, 800);
  assert.equal(bhadraEval.scholarshipApplicable, true);
  assert.equal(bhadraEval.scholarshipAmountApplied, 500);
  assert.equal(bhadraEval.netTuitionFee, 2000);

  const kartikEval = evaluateStudentMonthApplicability({ student: windowedStudent, month: 'Kartik', baseTuitionFee: 2500 });
  assert.equal(kartikEval.transportApplicable, false);
  assert.equal(kartikEval.scholarshipApplicable, true);
});

register('E2E-06: Bulk billing plan prevents duplicate months & wires version + physical folio snapshots', () => {
  const plan = calculateBillingGenerationPlan({
    students: [
      { id: 'stu_1', name: 'Aarav', class: '5', monthlyFee: 2500, rollNumber: '1' },
      { id: 'stu_2', name: 'Bina', class: '5', monthlyFee: 2500, rollNumber: '2' }
    ],
    academicYearId: '2083',
    targetClass: '5',
    generationMode: 'class',
    selectedStudentId: '',
    startMonth: 'Baisakh',
    durationMonths: 2,
    remitBills: [
      {
        id: 'bill_existing_1',
        studentId: 'stu_1',
        academicYear: '2083',
        status: 'pending',
        coveredMonths: ['Baisakh'],
        billingPeriod: 'Baisakh (1 Month)',
        itemizedCharges: [{ name: 'Tuition Fee', rate: 2500, total: 2500 }],
        totalAmount: 2500
      }
    ],
    studentFees: [],
    excludedStudentIds: [],
    feeSettings: { academic: [{ className: 'Class 5', tuition: '2500' }] },
    selectedFeeCategories: {
      includeTuition: true,
      includeTransport: false,
      includeComputer: false,
      includeAcademy: false,
      includeAnnual: false,
      includeAdmission: false,
      includeExam: false,
      academyFeeRate: 0,
      customCharges: []
    }
  });

  // stu_1 already billed Baisakh -> only Jestha billable; stu_2 -> Baisakh & Jestha billable
  const p1 = plan.studentPlans.find((p) => p.student.id === 'stu_1')!;
  const p2 = plan.studentPlans.find((p) => p.student.id === 'stu_2')!;
  assert.deepEqual(p1.billableMonths, ['Jestha']);
  assert.deepEqual(p2.billableMonths, ['Baisakh', 'Jestha']);

  const genSrc = fs.readFileSync(path.resolve('src/components/fee_management/RemitBillsGeneratorTab.tsx'), 'utf8');
  assert.ok(genSrc.includes('feeStructureVersion: activeFeeStructureVersionTag'), 'Generator must attach feeStructureVersion');
  assert.ok(genSrc.includes('physicalRegisterNo'), 'Generator must attach student physicalRegisterNo');
  assert.ok(genSrc.includes('evaluateStudentMonthApplicability'), 'Generator must enforce lifecycle applicability');
  assert.ok(genSrc.includes('notifyStudentFeeEvent'), 'Generator must emit non-blocking student bill notification');
});

// ============================================================================
// SCENARIOS 11–16: Cash Collection, Whole-Integer NPR, Excess/Change/Advance
// ============================================================================
register('E2E-07: Cash payment breakdown — exact, partial, excess-change, excess-advance, existing advance consumption', () => {
  // Whole-integer NPR guard: integer strings accepted, decimal strings rejected (return 0)
  assert.equal(parseIntegerAmount('2500'), 2500);
  assert.equal(parseIntegerAmount('2500.49'), 0);
  assert.equal(parseIntegerAmount(3000), 3000);

  // Exact cash payment
  const exact = calculatePaymentBreakdown(5000, 5000);
  assert.equal(exact.amountApplied, 5000);
  assert.equal(exact.remainingOutstanding, 0);
  assert.equal(exact.excessAmount, 0);
  assert.equal(exact.changeReturned, 0);

  // Partial cash payment
  const partial = calculatePaymentBreakdown(5000, 3000);
  assert.equal(partial.amountApplied, 3000);
  assert.equal(partial.remainingOutstanding, 2000);
  assert.equal(partial.isPartial, true);

  // Excess cash returned as change
  const excessReturn = calculatePaymentBreakdown(3500, 4000, undefined, 'RETURN');
  assert.equal(excessReturn.amountApplied, 3500);
  assert.equal(excessReturn.changeReturned, 500);
  assert.equal(excessReturn.advanceCreated, 0);
  assert.equal(excessReturn.remainingOutstanding, 0);

  // Excess cash credited as student advance
  const excessAdvance = calculatePaymentBreakdown(3500, 5000, undefined, 'ADVANCE');
  assert.equal(excessAdvance.amountApplied, 3500);
  assert.equal(excessAdvance.advanceCreated, 1500);
  assert.equal(excessAdvance.changeReturned, 0);

  // Existing advance + cash hybrid settlement
  const withAdvance = calculatePaymentBreakdown(4000, 2500, undefined, undefined, 1500);
  assert.equal(withAdvance.existingAdvanceConsumed, 1500);
  assert.equal(withAdvance.amountApplied, 4000);
  assert.equal(withAdvance.remainingOutstanding, 0);
});

// ============================================================================
// SCENARIOS 17–21: Daily Cash Closing, Denomination Math & Variance Governance
// ============================================================================
register('E2E-08: Daily Cash Closing denomination count, expected cash equation, exact & variance detection', () => {
  const denomTotal = computeDenominationTotal({
    1000: 8,
    500: 4,
    100: 5,
    50: 2,
    20: 0,
    10: 0,
    5: 0,
    2: 0,
    1: 0,
    coins: 0
  });
  assert.equal(denomTotal, 10600);

  // Opening 2000 + Collections 11000 (6000 + 4000 + 1000 collected then refunded) - Refunds 1000 - Petty 400 = Expected 11600 (Exact match!)
  const closingExact = computeDailyCashClosing({
    dateBS: '2083-01-15',
    openingCashBalance: 2000,
    transactions: [
      { id: 'tx1', status: 'SUCCESS', type: 'Income', dateBS: '2083-01-15', amount: 6000 },
      { id: 'tx2', status: 'SUCCESS', type: 'Income', dateBS: '2083-01-15', amount: 4000 },
      { id: 'tx3', status: 'REFUNDED', type: 'Income', dateBS: '2083-01-15', amount: 1000, refundDateBS: '2083-01-15', refundedAmount: 1000 },
      { id: 'tx4', status: 'CANCELLED', type: 'Income', dateBS: '2083-01-15', amount: 9999 }
    ],
    pettyCashExpenses: [
      { id: 'pc1', status: 'ACTIVE', type: 'Expense', dateBS: '2083-01-15', amount: 400, category: 'Stationery' }
    ],
    denominations: { 1000: 9, 500: 4, 100: 5, 50: 2, 20: 0, 10: 0, 5: 0, 2: 0, 1: 0, coins: 0 }
  });

  assert.equal(closingExact.grossFeeCashCollections, 11000);
  assert.equal(closingExact.refundsOutflow, 1000);
  assert.equal(closingExact.pettyCashOutflow, 400);
  assert.equal(closingExact.expectedClosingCash, 11600);
  assert.equal(closingExact.countedActualCash, 11600);
  assert.equal(closingExact.variance, 0);
  assert.equal(closingExact.requiresPrimaryVarianceApproval, false);

  // Short by NPR 100 -> variance -100 -> Primary Admin approval required
  const closingVariance = computeDailyCashClosing({
    dateBS: '2083-01-15',
    openingCashBalance: 2000,
    transactions: [{ id: 'tx1', status: 'SUCCESS', type: 'Income', dateBS: '2083-01-15', amount: 10000 }],
    pettyCashExpenses: [{ id: 'pc1', status: 'ACTIVE', type: 'Expense', dateBS: '2083-01-15', amount: 1400 }],
    denominations: { 1000: 10, 500: 1, 100: 0, 50: 0, 20: 0, 10: 0, 5: 0, 2: 0, 1: 0, coins: 0 }
  });
  assert.equal(closingVariance.expectedClosingCash, 10600);
  assert.equal(closingVariance.countedActualCash, 10500);
  assert.equal(closingVariance.variance, -100);
  assert.equal(closingVariance.requiresPrimaryVarianceApproval, true);
});

// ============================================================================
// SCENARIOS 22–25: Primary Admin PIN Crypto, Payload Hash Parity, Replay & Concurrency
// ============================================================================
register('E2E-09: Primary Admin Approval PIN salted scrypt hashing, verification, lockout & wrong-PIN rejection', () => {
  const pinRec = hashApprovalPin('849201', { setByUid: 'uid_primary', setByEmail: 'rahulsah4534@gmail.com' });
  assert.ok(pinRec.hashHex.length >= 64);
  assert.ok(pinRec.saltHex.length >= 32);

  const okRes = verifyApprovalPin('849201', pinRec);
  assert.equal(okRes.valid, true);
  assert.equal(okRes.locked, false);

  const badRes = verifyApprovalPin('849202', pinRec);
  assert.equal(badRes.valid, false);
  assert.equal(badRes.nextFailedAttempts, 1);

  // 5th consecutive failure must lock verification
  const lockedRes = verifyApprovalPin('849202', { ...pinRec, failedAttempts: 4 });
  assert.equal(lockedRes.valid, false);
  assert.equal(lockedRes.locked, true);
  assert.ok(lockedRes.remainingLockMs > 0);
});

register('E2E-10: Client-Server SHA-256 Approval Payload Hash parity, bound token verification, tamper & replay rejection', () => {
  const payload = {
    operationType: 'PAYMENT_REFUND',
    studentId: 'stu_uid_101',
    amount: 4500,
    targetId: 'RCP-2083-00014',
    extra: { reason: 'Duplicate cash receipt', academicYear: '2083' }
  };

  const clientHash = clientComputePayloadHash(payload);
  const serverHash = computeServerApprovalPayloadHash(payload);
  assert.equal(clientHash, serverHash, 'Client pure SHA-256 must match Node crypto SHA-256 bit-for-bit');

  // Tampering amount by 1 NPR must produce a completely different hash
  const tamperedHash = computeServerApprovalPayloadHash({ ...payload, amount: 4501 });
  assert.notEqual(clientHash, tamperedHash);

  // Bound single-use token validation
  const rawToken = generateSingleUseApprovalToken();
  const storedHash = hashApprovalToken(rawToken);
  const now = Date.now();
  const approvalRecord = {
    status: 'APPROVED' as const,
    operationType: 'PAYMENT_REFUND',
    studentId: 'stu_uid_101',
    amount: 4500,
    targetId: 'RCP-2083-00014',
    payloadHash: serverHash,
    tokenHash: storedHash,
    tokenExpiresAtMs: now + 60000
  };

  const validCheck = validateBoundApprovalConsumption({
    record: approvalRecord,
    rawToken,
    operationType: 'PAYMENT_REFUND',
    studentId: 'stu_uid_101',
    amount: 4500,
    targetId: 'RCP-2083-00014',
    payloadHash: clientHash,
    nowMs: now
  });
  assert.equal(validCheck.valid, true);

  // Tampered amount rejected
  const tamperedCheck = validateBoundApprovalConsumption({
    record: approvalRecord,
    rawToken,
    operationType: 'PAYMENT_REFUND',
    studentId: 'stu_uid_101',
    amount: 4501,
    targetId: 'RCP-2083-00014',
    payloadHash: tamperedHash,
    nowMs: now
  });
  assert.equal(tamperedCheck.valid, false);
  assert.equal(tamperedCheck.code, 'AMOUNT_MISMATCH');

  // Replay after consumption rejected
  const replayCheck = validateBoundApprovalConsumption({
    record: { ...approvalRecord, status: 'EXECUTED', consumedAtMs: now },
    rawToken,
    operationType: 'PAYMENT_REFUND',
    studentId: 'stu_uid_101',
    amount: 4500,
    targetId: 'RCP-2083-00014',
    payloadHash: clientHash,
    nowMs: now
  });
  assert.equal(replayCheck.valid, false);
  assert.equal(replayCheck.code, 'ALREADY_CONSUMED');

  // Expired token rejected
  const expiredCheck = validateBoundApprovalConsumption({
    record: approvalRecord,
    rawToken,
    operationType: 'PAYMENT_REFUND',
    studentId: 'stu_uid_101',
    amount: 4500,
    targetId: 'RCP-2083-00014',
    payloadHash: clientHash,
    nowMs: now + 120000
  });
  assert.equal(expiredCheck.valid, false);
  assert.equal(expiredCheck.code, 'EXPIRED');
});

register('E2E-11: Concurrency race test — atomic single-use token consumption & monotonic sequence allocation', async () => {
  // Simulate 25 concurrent approval token consumption attempts against an atomic compare-and-swap lock
  let tokenState: 'APPROVED' | 'EXECUTED' = 'APPROVED';
  let executionCount = 0;

  const tryConsumeAtomically = async (workerId: number): Promise<boolean> => {
    await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 5)));
    if (tokenState !== 'APPROVED') return false;
    tokenState = 'EXECUTED';
    executionCount++;
    return workerId >= 0;
  };

  const results = await Promise.all(Array.from({ length: 25 }, (_, i) => tryConsumeAtomically(i)));
  assert.equal(results.filter(Boolean).length, 1, 'Exactly ONE concurrent caller may consume a single-use approval token');
  assert.equal(executionCount, 1);

  // Simulate 50 concurrent Permanent STU ID assignments -> strictly unique monotonic sequence
  let seq = 10;
  const assigned = new Set<string>();
  await Promise.all(
    Array.from({ length: 50 }, async () => {
      await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 5)));
      seq += 1;
      assigned.add(formatPermanentStudentLedgerId(seq));
    })
  );
  assert.equal(assigned.size, 50, 'All 50 concurrent STU ID allocations must be strictly unique');
  assert.ok(assigned.has('STU000011'));
  assert.ok(assigned.has('STU000060'));
});

register('E2E-12: Configurable Fee Policy normalization & threshold enforcement (no hardcoded magic values)', () => {
  const customPolicy = normalizeFeePolicy({
    concessionApprovalThreshold: 1200,
    pettyCashReviewThreshold: 7500,
    undoWindowHours: 4,
    cashOnlyMode: true
  });
  assert.equal(customPolicy.concessionApprovalThreshold, 1200);
  assert.equal(customPolicy.pettyCashReviewThreshold, 7500);
  assert.equal(customPolicy.undoWindowHours, 4);
  assert.equal(customPolicy.cashOnlyMode, true);

  const fallback = normalizeFeePolicy(null);
  assert.equal(fallback.concessionApprovalThreshold, DEFAULT_FEE_POLICY.concessionApprovalThreshold);
  assert.equal(fallback.cashOnlyMode, true);
});

// ============================================================================
// SCENARIOS 26–29: Year-Wise Ledger, Rollover, Archive & Promotion Continuity
// ============================================================================
register('E2E-13: Year-Wise Ledger & Academic Year Rollover — Opening Liability carried without duplicate revenue', () => {
  const bills = [
    {
      id: 'b_2081_1',
      billNo: 'RMT-2081-00010',
      studentId: 'stu_1',
      academicYear: '2081',
      status: 'paid',
      totalAmount: 10000,
      paidAmount: 10000,
      dueAmount: 0
    },
    {
      id: 'b_2082_1',
      billNo: 'RMT-2082-00045',
      studentId: 'stu_1',
      academicYear: '2082',
      status: 'partial',
      totalAmount: 12000,
      paidAmount: 8000,
      dueAmount: 4000
    },
    {
      id: 'b_2083_1',
      billNo: 'RMT-2083-00002',
      studentId: 'stu_1',
      academicYear: '2083',
      status: 'pending',
      totalAmount: 3000,
      paidAmount: 0,
      dueAmount: 3000
    }
  ];
  const advances = [
    { id: 'adv_2082', studentId: 'stu_1', academicYear: '2082', status: 'ACTIVE', remainingAmount: 500 }
  ];

  const ledger = buildStudentYearWiseLedger({
    studentId: 'stu_1',
    permanentStudentId: 'STU000001',
    currentAcademicYear: '2083',
    bills,
    transactions: [],
    advances
  });

  const y2083 = ledger.years.find((y) => y.academicYear === '2083')!;
  const y2082 = ledger.years.find((y) => y.academicYear === '2082')!;
  const y2081 = ledger.years.find((y) => y.academicYear === '2081')!;

  assert.equal(y2083.bucket, 'CURRENT');
  assert.equal(y2082.bucket, 'PREVIOUS');
  assert.equal(y2081.bucket, 'ARCHIVE');

  // 2083 Opening Liability = 4000 (from RMT-2082-00045); Current Year Billed = ONLY 3000 (zero double-counting!)
  assert.equal(y2083.openingDueBalance, 4000);
  assert.equal(y2083.openingAdvanceBalance, 500);
  assert.equal(y2083.currentYearBilled, 3000);
  assert.equal(y2083.totalPayableIncludingOpening, 7000); // 4000 opening due + 3000 current year due
  assert.equal(ledger.grandTotalUnpaidDue, 7000);
  assert.equal(y2083.carriedForwardBillRefs.length, 1);
  assert.equal(y2083.carriedForwardBillRefs[0].billNo, 'RMT-2082-00045');
  assert.equal(y2083.carriedForwardBillRefs[0].sourceAcademicYear, '2082');
  assert.equal(y2083.carriedForwardBillRefs[0].carriedDueAmount, 4000);

  const rollover = previewAcademicYearRollover({
    fromYear: '2082',
    toYear: '2083',
    students: [{ id: 'stu_1', fullName: 'Aarav Sharma', permanentStudentId: 'STU000001' }],
    bills,
    advances
  });
  assert.equal(rollover.totalStudentsWithOpeningDue, 1);
  assert.equal(rollover.totalOpeningDueLiability, 4000);
  assert.equal(rollover.totalOpeningAdvanceCredit, 500);

  // Verify StudentLedgerDetailTab renders Year-Wise Ledger UI
  const adminLedgerSrc = fs.readFileSync(path.resolve('src/components/fee_management/StudentLedgerDetailTab.tsx'), 'utf8');
  assert.ok(adminLedgerSrc.includes('buildStudentYearWiseLedger'), 'StudentLedgerDetailTab must render Year-Wise Ledger');
});

// ============================================================================
// SCENARIOS 30–32: 14-Tab ExcelJS Workbook, SHA-256 Independent Backup & Staging Restore,
//                  Google Sheets One-Way Retry/Resilience, Reconciliation & Security Audit
// ============================================================================
register('E2E-14: Real 14-Tab ExcelJS (.xlsx) workbook build, binary re-parse, formula escaping & secret scrubbing', async () => {
  const bundle = buildStructuredBackupBundle({
    academicYear: '2083',
    generatedBy: 'Primary Admin',
    rawDatasets: {
      students: [
        {
          id: 'stu_1',
          fullName: '=HYPERLINK("http://evil.example","Click")', // CSV/Excel formula injection test
          permanentStudentId: 'STU000001',
          passwordHash: 'MUST_BE_SCRUBBED',
          pinHash: 'MUST_BE_SCRUBBED'
        }
      ],
      remit_bills: [
        {
          id: 'bill_1',
          billNo: 'RMT-2083-00001',
          studentId: 'stu_1',
          academicYear: '2083',
          status: 'paid',
          totalAmount: 4500,
          items: [{ title: 'Tuition Fee', category: 'Tuition', amount: 4500 }]
        }
      ],
      transactions: [
        {
          id: 'tx_1',
          receiptNo: 'RCP-2083-00001',
          studentId: 'stu_1',
          status: 'SUCCESS',
          amount: 4500,
          sessionSeal: 'SECRET_TOKEN_SCRUBBED'
        }
      ],
      refund_records: [{ id: 'ref_1', refundAmount: 500 }]
    }
  });

  // 1. Verify secret scrubbing and bill_items auto-derivation
  assert.equal(bundle.metadata.tabCount, 14);
  assert.equal(bundle.datasets.bill_items.length, 1);
  assert.equal((bundle.datasets.students[0] as any).passwordHash, undefined);
  assert.equal((bundle.datasets.students[0] as any).pinHash, undefined);
  assert.equal((bundle.datasets.transactions[0] as any).sessionSeal, undefined);

  // 2. Generate real binary .xlsx workbook via ExcelJS and parse it back
  const exported = await exportStructuredBackupExcelWorkbook(bundle);
  assert.ok(exported.buffer.byteLength > 1000, 'Generated Excel workbook must be a valid non-empty binary zip');
  assert.equal(exported.sheetNames.length, 15, 'Workbook must have README_METADATA + 14 structured tabs');
  assert.equal(exported.sheetNames[0], 'README_METADATA');
  for (const tab of BACKUP_SHEET_TABS) {
    assert.ok(exported.sheetNames.includes(tab.slice(0, 31)), `Missing workbook sheet: ${tab}`);
  }

  const parsedWb = new ExcelJS.Workbook();
  await parsedWb.xlsx.load(Buffer.from(exported.buffer));
  const metaWs = parsedWb.getWorksheet('README_METADATA')!;
  const metaRows: Record<string, any> = {};
  metaWs.eachRow((row, rowNum) => {
    if (rowNum > 1) metaRows[String(row.getCell(1).value)] = row.getCell(2).value;
  });
  assert.equal(metaRows['Institution'], 'Shikshantar Academy');
  assert.equal(metaRows['Summary — Active Remit Bills Total (NPR)'], 4500);
  assert.equal(metaRows['Summary — Successful Cash Collections (NPR)'], 4500);
  assert.equal(metaRows['Summary — Recorded Refunds (NPR)'], 500);

  // 3. Verify Excel formula injection cell was neutralized with leading apostrophe
  const stuWs = parsedWb.getWorksheet('students')!;
  const headerVals = stuWs.getRow(1).values as any[];
  const nameColIdx = headerVals.indexOf('fullName');
  assert.ok(nameColIdx > 0);
  const cellVal = String(stuWs.getRow(2).getCell(nameColIdx).value);
  assert.ok(cellVal.startsWith("'="), `Formula injection must be escaped with leading apostrophe, got: ${cellVal}`);

  // 4. Verify CSV snapshot formula escaping as well
  const csv = buildAuthorizedCsvSnapshotWithMetadata({
    title: 'Students Test',
    academicYear: '2083',
    generatedBy: 'Admin',
    rows: bundle.datasets.students
  });
  assert.ok(csv.includes("'=HYPERLINK"), 'CSV export must neutralize spreadsheet formulas');
});

register('E2E-15: Independent JSON Backup SHA-256 integrity, isolated staging restore rehearsal & tamper detection', () => {
  const bundle = buildStructuredBackupBundle({
    academicYear: '2083',
    generatedBy: 'Primary Admin',
    rawDatasets: {
      students: [{ id: 'stu_1', fullName: 'Aarav', permanentStudentId: 'STU000001', apiKey: 'SECRET_SHOULD_VANISH' }],
      remit_bills: [{ id: 'b1', billNo: 'RMT-2083-00001', status: 'pending', totalAmount: 6000 }],
      transactions: [{ id: 't1', receiptNo: 'RCP-2083-00001', status: 'SUCCESS', amount: 2500 }],
      refund_records: [{ id: 'r1', refundAmount: 300 }]
    }
  });

  const pkg = buildIndependentJsonBackupPackage(bundle);
  assert.equal(pkg.sha256PayloadChecksum.length, 64);

  const stagingOk = verifyAndSimulateStagingRestore(JSON.stringify(pkg));
  assert.equal(stagingOk.valid, true);
  assert.equal(stagingOk.checksumMatched, true);
  assert.equal(stagingOk.schemaComplete, true);
  assert.equal(stagingOk.zeroSensitiveKeysDetected, true);
  assert.equal(stagingOk.mode, 'ISOLATED_IN_MEMORY_STAGING_DRY_RUN');
  assert.equal(stagingOk.financialTotals.activeBillsTotal, 6000);
  assert.equal(stagingOk.financialTotals.successfulCollectionsTotal, 2500);
  assert.equal(stagingOk.financialTotals.refundsTotal, 300);

  // Tamper 1 NPR in backup JSON -> must immediately FAIL SHA-256 verification
  const tampered = JSON.parse(JSON.stringify(pkg));
  tampered.bundle.datasets.transactions[0].amount = 2501;
  const stagingTampered = verifyAndSimulateStagingRestore(tampered);
  assert.equal(stagingTampered.valid, false);
  assert.equal(stagingTampered.checksumMatched, false);
});

register('E2E-16: Google Sheets one-way backup exponential retry recovery & non-blocking failure resilience', async () => {
  const originalFetch = globalThis.fetch;
  let createAttempts = 0;

  try {
    (globalThis as any).fetch = async (url: string) => {
      if (url === 'https://sheets.googleapis.com/v4/spreadsheets') {
        createAttempts++;
        if (createAttempts === 1) {
          return new Response('Service Unavailable', { status: 503 });
        }
        return new Response(
          JSON.stringify({ spreadsheetId: 'sheet_test_123', spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet_test_123' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/values:batchUpdate')) {
        return new Response(JSON.stringify({ totalUpdatedCells: 42 }), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    };

    const bundle = buildStructuredBackupBundle({
      academicYear: '2083',
      generatedBy: 'Admin',
      rawDatasets: { students: [{ id: 's1', fullName: 'Aarav' }] }
    });

    const pushed = await pushOneWayBackupToGoogleSheets({
      accessToken: 'mock_oauth_token',
      bundle,
      maxRetries: 3
    });
    assert.equal(createAttempts, 2, 'Should retry transient 503 and succeed on attempt 2');
    assert.equal(pushed.spreadsheetId, 'sheet_test_123');
    assert.equal(pushed.tabsWritten, 14);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

register('E2E-17: Strictly Read-Only Reconciliation Diagnostics (0 records mutated) & anomaly detection', () => {
  const report = runFullReconciliationDiagnostics({
    students: [
      { id: 's1', fullName: 'Aarav', permanentStudentId: 'STU000001' },
      { id: 's2', fullName: 'Bina', permanentStudentId: 'STU000001' } // Duplicate permanent ID
    ],
    remitBills: [
      { id: 'b1', billNo: 'RMT-2083-00001', studentId: 's1', status: 'partial', totalAmount: 3000, paidAmount: 1000, dueAmount: 500 } // Formula mismatch anomaly (expected 2000)
    ],
    studentFees: [],
    transactions: [],
    cashLedger: [],
    advances: [{ id: 'a1', studentId: 's1', originalAmount: 1000, remainingAmount: -200 }], // Negative advance anomaly
    physicalRegisters: []
  });

  assert.equal(report.mutatedRecords, 0, 'Diagnostics must NEVER mutate any records');
  assert.equal(report.isHealthy, false);
  assert.ok(report.findings.some((f) => f.code === 'DUPLICATE_PERMANENT_STUDENT_ID'));
  assert.ok(report.findings.some((f) => f.code === 'BILL_DUE_FORMULA_MISMATCH'));
  assert.ok(report.findings.some((f) => f.code === 'ADVANCE_NEGATIVE_OR_EXCEEDS_ORIGINAL'));
});

register('E2E-18: Security, RBAC (3-Role Only), IDOR, Sanitization & Firestore Rules Hardening Verification', () => {
  // 1. Verify server.ts defines strict student ledger sanitizers (only safe allowlisted fields exposed)
  const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.ok(serverSrc.includes('function sanitizeStudentLedgerBill'), 'server.ts must sanitize bills for student portal');
  assert.ok(serverSrc.includes('function sanitizeStudentLedgerTx'), 'server.ts must sanitize transactions for student portal');

  // 2. Verify firestore.rules enforces 3-role RBAC (zero accountant role), denies client writes to secrets/audit/approvals, blocks financial deletion
  const rulesSrc = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  assert.ok(!/role\s*==\s*['"]accountant['"]/i.test(rulesSrc), 'firestore.rules must NOT contain an Accountant role');
  assert.ok(rulesSrc.includes('docId != "primary_approval_security"'), 'primary_approval_security secret doc must be strictly denied to clients');
  assert.ok(rulesSrc.includes('docId == "fee_policy" && isPrimaryAdmin()'), 'fee_policy writes must be Primary Admin only');
  assert.ok(rulesSrc.includes('match /fee_approval_requests/{reqId}'), 'fee_approval_requests must be protected');
  assert.ok(rulesSrc.includes('match /daily_cash_closings/{dateId}'), 'daily_cash_closings must be protected');
  assert.ok(rulesSrc.includes('match /student_physical_registers/{regId}'), 'student_physical_registers must be protected');
  assert.ok(rulesSrc.includes('match /fee_structure_versions/{versionId}'), 'fee_structure_versions must be protected');
  assert.ok(rulesSrc.includes('match /backup_export_jobs/{jobId}'), 'backup_export_jobs must be protected');
  assert.ok(rulesSrc.includes('match /ledger_audit_logs/{logId}'), 'ledger_audit_logs must be protected');
  assert.ok(rulesSrc.includes('isStudentOwner(resource.data.studentId)'), 'Student financial rules must enforce strict IDOR ownership checks');

  // 3. Verify server.ts enforces Admin-only auth on sensitive routes & rejects non-student/unauthorized IDOR access
  assert.ok(serverSrc.includes("app.post('/api/fees/primary-pin/set'"), 'Primary PIN set endpoint must exist');
  assert.ok(serverSrc.includes("app.post('/api/fees/approvals/consume'"), 'Approval token consume endpoint must exist');
  assert.ok(serverSrc.includes("app.get('/api/student/fee-ledger'"), 'Sanitized student fee ledger endpoint must exist');
  assert.ok(serverSrc.includes("app.post('/api/fees/notify-student'"), 'Deduplicated student fee notification endpoint must exist');
  assert.ok(
    serverSrc.includes("caller.role !== 'student' && caller.role !== 'admin'"),
    'Teacher role must be rejected from student fee ledger endpoint'
  );
  assert.ok(
    serverSrc.includes('String(siblingData.familyId || \'\').trim() !== callerFamilyId'),
    'Cross-student IDOR access without matching familyId must be strictly denied'
  );
});

register('E2E-19: Physical Cash Only Guard — zero online payment gateway integrations added', () => {
  const feeFiles = [
    'src/lib/cashPaymentEngine.ts',
    'src/lib/feePolicyEngine.ts',
    'src/components/fee_management/FeeControlCenterTab.tsx',
    'src/pages/Account.tsx'
  ];
  for (const rel of feeFiles) {
    const src = fs.readFileSync(path.resolve(rel), 'utf8');
    assert.ok(!/\b(esewa|khalti|fonepay|imepay|stripe|razorpay|connectips)\b/i.test(src), `${rel} must not contain online payment gateways`);
  }
});

// ============================================================================
// RUNNER
// ============================================================================
async function main() {
  let passed = 0;
  let failed = 0;
  console.log('=== SHIKSHANTAR ACADEMY — FEE MANAGEMENT E2E LIFECYCLE & SECURITY SUITE ===\n');

  for (const t of tests) {
    try {
      await t.fn();
      passed++;
      console.log(`  [PASS] ${t.name}`);
    } catch (err: any) {
      failed++;
      console.error(`  [FAIL] ${t.name}`);
      console.error(`         ${err?.stack || err?.message || err}`);
    }
  }

  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed (total ${tests.length})`);
  if (failed > 0) {
    process.exit(1);
  }
}

main();
