import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  hashApprovalPin,
  verifyApprovalPin,
  validateApprovalPinFormat,
  computeServerApprovalPayloadHash,
  generateSingleUseApprovalToken,
  hashApprovalToken,
  validateBoundApprovalConsumption,
  formatPermanentStudentLedgerId,
  parsePermanentStudentLedgerSequence,
} from '../../api/_lib/feeGovernanceCrypto';

import {
  DEFAULT_FEE_POLICY,
  normalizeFeePolicy,
  computeApprovalPayloadHash,
} from '../../src/lib/feePolicyEngine';

import {
  calculatePaymentBreakdown,
  isValidIntegerCashInput,
} from '../../src/lib/cashPaymentEngine';

import { checkUndoWindowEligibility } from '../../src/lib/paymentCancellationEngine';

import {
  evaluateStudentMonthApplicability,
  resolveNepaliMonthIndex,
} from '../../src/lib/feeApplicabilityEngine';

import {
  computeFeeStructureDiff,
  buildNextFeeStructureVersion,
  normalizeClassFeeSnapshot,
} from '../../src/lib/feeStructureVersioningEngine';

import {
  buildStudentYearWiseLedger,
  previewAcademicYearRollover,
} from '../../src/lib/yearWiseLedgerEngine';

import {
  runPhysicalRegisterDiagnostics,
  searchPhysicalRegisters,
  formatPhysicalRegisterRef,
} from '../../src/lib/physicalRegisterEngine';

import {
  computeDenominationTotal,
  computeDailyCashClosing,
} from '../../src/lib/dailyCashClosingEngine';

import {
  BACKUP_SHEET_TABS,
  scrubSensitiveFields,
  buildStructuredBackupBundle,
  buildAuthorizedCsvSnapshotWithMetadata,
} from '../../src/lib/backupExportEngine';

import { runFullReconciliationDiagnostics } from '../../src/lib/financialReconciliation';

import {
  canAccessFinancialReports,
  generateDailyCollectionReport,
  generateMonthlyCollectionReport,
} from '../../src/lib/reportingAnalyticsEngine';

import { groupStudentsByFamily } from '../../src/lib/familyBillingEngine';
import { formatBSDate } from '../../src/lib/nepaliDate';

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err?.message || err}`);
  }
}

console.log('\n=== Shikshantar Academy Fee Management Master Upgrade Verification Suite ===\n');

// 1. Primary Admin Approval PIN crypto, weak PIN rejection, lockout, and payload-bound single-use tokens
test('Governance Crypto: salted scrypt PIN hashing, constant-time verify & 5-attempt lockout', () => {
  assert.equal(validateApprovalPinFormat('123456').valid, false, 'Weak PIN 123456 must be rejected');
  assert.equal(validateApprovalPinFormat('111111').valid, false, 'Repeated digit PIN must be rejected');
  assert.equal(validateApprovalPinFormat('948271').valid, true, 'Strong 6-digit PIN must be accepted');

  const rec = hashApprovalPin('948271', { setByUid: 'uid-primary', setByEmail: 'primary@school.edu' });
  assert.equal(rec.algorithm, 'scrypt-v1');
  assert.notEqual(rec.hashHex, '948271');
  assert.ok(rec.saltHex.length >= 32);

  const ok = verifyApprovalPin('948271', rec);
  assert.equal(ok.valid, true);
  assert.equal(ok.locked, false);

  // Simulate 5 sequential failures -> must lock
  let cur = { ...rec };
  const now = 1_700_000_000_000;
  for (let i = 1; i <= 5; i++) {
    const res = verifyApprovalPin('000001', cur, now);
    assert.equal(res.valid, false);
    assert.equal(res.nextFailedAttempts, i);
    cur.failedAttempts = res.nextFailedAttempts;
    cur.lockedUntilMs = res.nextLockedUntilMs;
    if (i < 5) assert.equal(res.locked, false);
    if (i === 5) assert.equal(res.locked, true);
  }

  // Even the correct PIN must be rejected while locked
  const lockedCheck = verifyApprovalPin('948271', cur, now + 60_000);
  assert.equal(lockedCheck.valid, false);
  assert.equal(lockedCheck.locked, true);
});

test('Governance Tokens: client & server payload SHA-256 match identically; replay/tamper/expiry blocked', () => {
  const payload = {
    operationType: 'BILL_VOID',
    studentId: 'stu_01',
    amount: 2500,
    targetId: 'bill_99',
    extra: { b: 2, a: 1 },
  };
  const clientHash = computeApprovalPayloadHash(payload);
  const serverHash = computeServerApprovalPayloadHash({
    ...payload,
    extra: { a: 1, b: 2 },
  });
  assert.equal(clientHash, serverHash, 'Client pure SHA-256 and server Node SHA-256 must match');

  const rawToken = generateSingleUseApprovalToken();
  const baseRec = {
    status: 'APPROVED' as const,
    operationType: 'BILL_VOID',
    studentId: 'stu_01',
    amount: 2500,
    targetId: 'bill_99',
    payloadHash: serverHash,
    tokenHash: hashApprovalToken(rawToken),
    tokenExpiresAtMs: 2_000_000_000_000,
  };

  assert.equal(
    validateBoundApprovalConsumption({
      record: baseRec,
      rawToken,
      operationType: 'BILL_VOID',
      studentId: 'stu_01',
      amount: 2500,
      targetId: 'bill_99',
      payloadHash: serverHash,
      nowMs: 1_900_000_000_000,
    }).valid,
    true
  );

  // Tampered amount rejected
  assert.equal(
    validateBoundApprovalConsumption({
      record: baseRec,
      rawToken,
      operationType: 'BILL_VOID',
      studentId: 'stu_01',
      amount: 9999,
      targetId: 'bill_99',
      payloadHash: serverHash,
      nowMs: 1_900_000_000_000,
    }).code,
    'AMOUNT_MISMATCH'
  );

  // Expired rejected
  assert.equal(
    validateBoundApprovalConsumption({
      record: baseRec,
      rawToken,
      operationType: 'BILL_VOID',
      studentId: 'stu_01',
      amount: 2500,
      targetId: 'bill_99',
      payloadHash: serverHash,
      nowMs: 2_000_000_001_000,
    }).code,
    'EXPIRED'
  );

  // Replay after consumption rejected
  assert.equal(
    validateBoundApprovalConsumption({
      record: { ...baseRec, status: 'EXECUTED', consumedAtMs: 1_900_000_000_500 },
      rawToken,
      operationType: 'BILL_VOID',
      studentId: 'stu_01',
      amount: 2500,
      targetId: 'bill_99',
      payloadHash: serverHash,
      nowMs: 1_900_000_001_000,
    }).code,
    'ALREADY_CONSUMED'
  );
});

// 2. Permanent Student Ledger ID formatting & parsing
test('Permanent Student Ledger ID: sequential formatting & parsing (STU000001)', () => {
  assert.equal(formatPermanentStudentLedgerId(1), 'STU000001');
  assert.equal(formatPermanentStudentLedgerId(42), 'STU000042');
  assert.equal(parsePermanentStudentLedgerSequence('STU000042'), 42);
  assert.equal(parsePermanentStudentLedgerSequence('SA1001'), 0);
});

// 3. Policy normalization
test('Fee Policy Engine: configurable defaults and boundary clamping', () => {
  assert.equal(DEFAULT_FEE_POLICY.concessionApprovalThreshold, 500);
  assert.equal(DEFAULT_FEE_POLICY.pettyCashReviewThreshold, 5000);
  assert.equal(DEFAULT_FEE_POLICY.undoWindowHours, 3);
  const clamped = normalizeFeePolicy({ undoWindowHours: 0, concessionApprovalThreshold: -10 });
  assert.equal(clamped.undoWindowHours, 1);
  assert.equal(clamped.concessionApprovalThreshold, 0);
  assert.equal(clamped.cashOnlyMode, true);
});

// 4. Physical Cash Only integer NPR + 5-arg breakdown with existing advance consumption (BUG-FEE-007)
test('Cash Payment Engine: strict integer NPR + existingAdvanceConsumed + change/advance split', () => {
  assert.equal(isValidIntegerCashInput('2500'), true);
  assert.equal(isValidIntegerCashInput('2500.50'), false);
  assert.equal(isValidIntegerCashInput('-100'), false);

  const b1 = calculatePaymentBreakdown(3000, 2500, undefined, 'ADVANCE', 1000);
  assert.equal(b1.existingAdvanceConsumed, 1000);
  assert.equal(b1.amountApplied, 3000); // 1000 advance + 2000 cash applied
  assert.equal(b1.excessAmount, 500);
  assert.equal(b1.advanceCreated, 500);
  assert.equal(b1.changeReturned, 0);
  assert.equal(b1.remainingOutstanding, 0);

  const b2 = calculatePaymentBreakdown(3000, 2500, undefined, 'RETURN', 1000);
  assert.equal(b2.changeReturned, 500);
  assert.equal(b2.advanceCreated, 0);
});

// 5. Undo 3-hour same-day eligibility window (BUG-FEE-005)
test('Payment Cancellation Engine: enforces 3-hour same-day undo window', () => {
  const now = new Date('2026-05-15T12:00:00Z');
  const todayBS = formatBSDate(now);
  const recent = checkUndoWindowEligibility(
    { dateBS: todayBS, createdAtIso: new Date(now.getTime() - 45 * 60 * 1000).toISOString() },
    now,
    3
  );
  assert.equal(recent.allowed, true);

  const expiredTime = checkUndoWindowEligibility(
    { dateBS: todayBS, createdAtIso: new Date(now.getTime() - 4 * 60 * 60 * 1000).toISOString() },
    now,
    3
  );
  assert.equal(expiredTime.allowed, false);

  const priorDay = checkUndoWindowEligibility(
    { dateBS: '2082-01-01', createdAtIso: new Date(now.getTime() - 30 * 60 * 1000).toISOString() },
    now,
    3
  );
  assert.equal(priorDay.allowed, false);
});

// 6. Role enforcement (strictly 3 roles: admin, teacher, student — zero accountant) (BUG-FEE-004)
test('Reporting Access Control: strictly 3 roles only (rejects accountant & teacher)', () => {
  assert.equal(canAccessFinancialReports('admin').allowed, true);
  assert.equal(canAccessFinancialReports('accountant').allowed, false);
  assert.equal(canAccessFinancialReports('teacher').allowed, false);
  assert.equal(
    canAccessFinancialReports('student', { requestingUserId: 'stu1', targetStudentId: 'stu1' }).allowed,
    true
  );
  assert.equal(
    canAccessFinancialReports('student', { requestingUserId: 'stu1', targetStudentId: 'stu2' }).allowed,
    false
  );
});

// 7. Refund reporting preserves collection date inflow & tracks refund date outflow (BUG-FEE-011)
test('Reporting Analytics: separates grossCollection, refundsOutflow, and netCollection by date', () => {
  const txs = [
    { id: 't1', receiptNo: 'R-1', studentId: 's1', dateBS: '2083-01-10', amount: 3000, status: 'SUCCESS' },
  ];
  const refunds = [
    { id: 'r1', entryKind: 'REFUND_OUTFLOW', refundDateBS: '2083-01-12', amount: 1000 },
  ];

  const day10 = generateDailyCollectionReport('2083-01-10', txs, '2083', refunds);
  assert.equal(day10.grossCollection, 3000);
  assert.equal(day10.refundsOutflow, 0);
  assert.equal(day10.netCollection, 3000);

  const day12 = generateDailyCollectionReport('2083-01-12', txs, '2083', refunds);
  assert.equal(day12.grossCollection, 0);
  assert.equal(day12.refundsOutflow, 1000);
  assert.equal(day12.netCollection, -1000);

  const baisakh = generateMonthlyCollectionReport('Baisakh', txs, '2083', refunds);
  assert.equal(baisakh.grossCollection, 3000);
  assert.equal(baisakh.refundsOutflow, 1000);
  assert.equal(baisakh.netCollection, 2000);
});

// 8. Fee Applicability Engine (BUG-FEE-009)
test('Fee Applicability Engine: lifecycle cutoffs, mid-year admission/withdrawal, transport bounds & capped tuition scholarship', () => {
  assert.equal(resolveNepaliMonthIndex('Baisakh'), 1);
  assert.equal(resolveNepaliMonthIndex('Chaitra'), 12);

  // Pending student blocked
  const pendingRes = evaluateStudentMonthApplicability({
    student: { status: 'pending', feeLifecycleStatus: 'ACTIVE' },
    month: 'Baisakh',
    baseTuitionFee: 2000,
  });
  assert.equal(pendingRes.eligible, false);
  assert.equal(pendingRes.exclusionCode, 'PENDING_APPROVAL');

  // Mid-year admission (Shrawan = month 4) -> Jestha (2) blocked, Bhadra (5) eligible
  const midYearStudent = {
    status: 'approved',
    feeLifecycleStatus: 'ACTIVE',
    admissionMonth: 'Shrawan',
    hasTransport: true,
    transportFee: 800,
    transportStartMonth: 'Bhadra',
    transportEndMonth: 'Magh',
    scholarshipAmount: 5000, // Exceeds 2000 tuition -> MUST cap at 2000!
    scholarshipStartMonth: 'Bhadra',
    scholarshipEndMonth: 'Ashwin',
  };
  const beforeAdm = evaluateStudentMonthApplicability({
    student: midYearStudent,
    month: 'Jestha',
    baseTuitionFee: 2000,
  });
  assert.equal(beforeAdm.eligible, false);
  assert.equal(beforeAdm.exclusionCode, 'BEFORE_ADMISSION');

  const inWindow = evaluateStudentMonthApplicability({
    student: midYearStudent,
    month: 'Bhadra',
    baseTuitionFee: 2000,
  });
  assert.equal(inWindow.eligible, true);
  assert.equal(inWindow.transportApplicable, true);
  assert.equal(inWindow.transportFeeApplied, 800);
  assert.equal(inWindow.scholarshipAmountApplied, 2000, 'Scholarship must be strictly capped at tuition fee');
  assert.equal(inWindow.netTuitionFee, 0);

  const afterSchol = evaluateStudentMonthApplicability({
    student: midYearStudent,
    month: 'Falgun',
    baseTuitionFee: 2000,
  });
  assert.equal(afterSchol.eligible, true);
  assert.equal(afterSchol.transportApplicable, false);
  assert.equal(afterSchol.scholarshipApplicable, false);
  assert.equal(afterSchol.netTuitionFee, 2000);
});

// 9. Versioned Fee Structure Snapshots & Diffs
test('Fee Structure Versioning: immutable v1 -> v2 snapshots and deterministic diff', () => {
  const v1Classes = {
    'Class 5': normalizeClassFeeSnapshot('Class 5', { tuitionFee: 1800, computerFee: 300 }),
  };
  const v2Classes = {
    'Class 5': normalizeClassFeeSnapshot('Class 5', { tuitionFee: 2000, computerFee: 300 }),
  };
  const v1 = buildNextFeeStructureVersion({
    academicYear: '2083',
    previousVersion: null,
    nextClasses: v1Classes,
    effectiveFromBS: '2083-01-01',
    changeReason: 'Initial 2083 schedule',
    approvedByName: 'Primary Admin',
  });
  assert.equal(v1.versionTag, '2083_v1');

  const v2 = buildNextFeeStructureVersion({
    academicYear: '2083',
    previousVersion: v1,
    nextClasses: v2Classes,
    effectiveFromBS: '2083-04-01',
    changeReason: 'Tuition revision',
    approvedByName: 'Primary Admin',
  });
  assert.equal(v2.versionTag, '2083_v2');
  const diffs = computeFeeStructureDiff(v1Classes, v2Classes);
  assert.equal(diffs.length, 1);
  assert.equal(diffs[0].field, 'tuitionFee');
  assert.equal(diffs[0].previousValue, 1800);
  assert.equal(diffs[0].newValue, 2000);
});

// 10. Year-Wise Student Ledger & Safe Rollover (zero duplicate revenue)
test('Year-Wise Ledger & Rollover: carries unpaid opening liability without duplicate revenue', () => {
  const bills = [
    { id: 'b82_1', billNo: 'INV-82-001', studentId: 's1', academicYear: '2082', totalAmount: 3000, paidAmount: 1000, dueAmount: 2000, status: 'partial' },
    { id: 'b83_1', billNo: 'INV-83-001', studentId: 's1', academicYear: '2083', totalAmount: 2500, paidAmount: 0, dueAmount: 2500, status: 'unpaid' },
  ];
  const advances = [
    { id: 'a82_1', studentId: 's1', academicYear: '2082', originalAmount: 500, remainingAmount: 500, status: 'ACTIVE' },
  ];

  const ledger = buildStudentYearWiseLedger({
    studentId: 's1',
    currentAcademicYear: '2083',
    bills,
    transactions: [],
    advances,
  });

  assert.equal(ledger.currentYearSummary.openingDueBalance, 2000);
  assert.equal(ledger.currentYearSummary.currentYearBilled, 2500);
  assert.equal(ledger.currentYearSummary.totalPayableIncludingOpening, 4500);
  assert.equal(ledger.grandTotalUnpaidDue, 4500, 'Must never double-count carried-forward due');
  assert.equal(ledger.currentYearSummary.carriedForwardBillRefs.length, 1);

  const rollover = previewAcademicYearRollover({
    fromYear: '2082',
    toYear: '2083',
    students: [{ id: 's1', fullName: 'Aarav', permanentStudentId: 'STU000001' }],
    bills,
    advances,
  });
  assert.equal(rollover.totalOpeningDueLiability, 2000);
  assert.equal(rollover.totalOpeningAdvanceCredit, 500);
  assert.equal(rollover.studentPreviews[0].duplicateRevenueCreated, 0);
});

// 11. Physical Register Diagnostics & Search
test('Physical Register Engine: detects duplicate pages, missing mappings & missing permanent IDs', () => {
  assert.equal(formatPhysicalRegisterRef('04', '112'), 'Reg 04 / Page 112');
  const diag = runPhysicalRegisterDiagnostics({
    academicYear: '2083',
    students: [
      { id: 's1', fullName: 'Aarav', class: '5', permanentStudentId: 'STU000001', status: 'approved' },
      { id: 's2', fullName: 'Bina', class: '5', permanentStudentId: '', status: 'approved' },
      { id: 's3', fullName: 'Chetan', class: '5', permanentStudentId: 'STU000003', status: 'approved' },
    ],
    registerRecords: [
      {
        id: 's1_2083',
        studentId: 's1',
        permanentStudentId: 'STU000001',
        studentName: 'Aarav',
        className: '5',
        academicYear: '2083',
        registerNo: '01',
        folioPageNo: '15',
        physicalRegisterRef: 'Reg 01 / Page 15',
        editHistory: [],
        updatedAtIso: new Date().toISOString(),
      },
      {
        id: 's2_2083',
        studentId: 's2',
        permanentStudentId: '',
        studentName: 'Bina',
        className: '5',
        academicYear: '2083',
        registerNo: '01',
        folioPageNo: '15',
        physicalRegisterRef: 'Reg 01 / Page 15',
        editHistory: [],
        updatedAtIso: new Date().toISOString(),
      },
    ],
  });

  assert.equal(diag.duplicatePages.length, 1);
  assert.equal(diag.missingStudents.length, 1);
  assert.equal(diag.missingPermanentIdStudents.length, 1);
  assert.equal(searchPhysicalRegisters([{ ...diag.duplicatePages[0], id: 'x', studentId: 's1', permanentStudentId: 'STU000001', studentName: 'Aarav', className: '5', academicYear: '2083', physicalRegisterRef: 'Reg 01 / Page 15', editHistory: [], updatedAtIso: '' }], 'STU000001').length, 1);
});

// 12. Daily Cash Closing Engine
test('Daily Cash Closing Engine: NPR denomination counting & non-zero variance approval trigger', () => {
  assert.equal(computeDenominationTotal({ 1000: 3, 500: 2, 100: 4, coins: 25 }), 4425);

  const exact = computeDailyCashClosing({
    dateBS: '2083-01-10',
    openingCashBalance: 1000,
    transactions: [{ dateBS: '2083-01-10', cashTendered: 4000, changeReturned: 500, status: 'SUCCESS' }],
    refundRecords: [{ refundDateBS: '2083-01-10', refundAmount: 500, status: 'COMPLETED' }],
    pettyCashExpenses: [{ dateBS: '2083-01-10', amount: 200, status: 'APPROVED' }],
    denominations: { 1000: 3, 500: 1, 100: 3 }, // 3800
  });
  assert.equal(exact.expectedClosingCash, 3800);
  assert.equal(exact.countedActualCash, 3800);
  assert.equal(exact.variance, 0);
  assert.equal(exact.requiresPrimaryVarianceApproval, false);

  const shortDrawer = computeDailyCashClosing({
    dateBS: '2083-01-10',
    openingCashBalance: 1000,
    transactions: [{ dateBS: '2083-01-10', cashTendered: 2000, changeReturned: 0, status: 'SUCCESS' }],
    denominations: { 1000: 2, 500: 1 }, // 2500 vs 3000 expected
  });
  assert.equal(shortDrawer.variance, -500);
  assert.equal(shortDrawer.requiresPrimaryVarianceApproval, true);
});

// 13. One-Way Backup Engine: 14 tabs, secret scrubbing, CSV formula-injection defense
test('Backup Export Engine: 14-tab schema, secret scrubbing & CSV formula-injection neutralization', () => {
  assert.equal(BACKUP_SHEET_TABS.length, 14);
  const scrubbed = scrubSensitiveFields({
    id: 'u1',
    fullName: 'Admin',
    passwordHash: 'SECRET_HASH',
    approvalPinHash: 'SECRET_PIN',
    saltHex: 'SECRET_SALT',
    sessionToken: 'SECRET_TOKEN',
  }) as any;
  assert.equal(scrubbed.fullName, 'Admin');
  assert.equal(scrubbed.passwordHash, undefined);
  assert.equal(scrubbed.approvalPinHash, undefined);
  assert.equal(scrubbed.saltHex, undefined);
  assert.equal(scrubbed.sessionToken, undefined);

  const bundle = buildStructuredBackupBundle({
    academicYear: '2083',
    generatedBy: 'Primary Admin',
    rawDatasets: {
      remit_bills: [
        {
          id: 'b1',
          billNo: 'INV-1',
          studentId: 's1',
          items: [{ title: 'Tuition', amount: 2000 }],
        },
      ],
    },
  });
  assert.equal(bundle.metadata.tabCount, 14);
  assert.equal(bundle.datasets.bill_items.length, 1);

  const csv = buildAuthorizedCsvSnapshotWithMetadata({
    title: 'Test Snapshot',
    academicYear: '2083',
    generatedBy: 'Primary Admin',
    rows: [{ studentName: '=HYPERLINK("http://evil")', amount: 1000 }],
  });
  assert.ok(csv.includes("'="), 'CSV formula injection prefix must be neutralized');
  assert.ok(csv.includes('# Institution,Shikshantar Academy'));
});

// 14. Strictly Read-Only Reconciliation Diagnostics
test('Reconciliation Diagnostics: strictly read-only (mutatedRecords === 0) & detects anomalies', () => {
  const report = runFullReconciliationDiagnostics({
    students: [{ id: 's1', fullName: 'Aarav', class: '5', permanentStudentId: '' }],
    remitBills: [{ id: 'b1', billNo: 'INV-1', studentId: 's1', totalAmount: 3000, paidAmount: 1000, dueAmount: 999 }],
    studentFees: [{ id: 's1_Baisakh', studentId: 's1', month: 'Baisakh' }],
    transactions: [{ id: 't1', receiptNo: 'REC-1', studentId: 's1', cashTendered: 1000, status: 'SUCCESS' }],
    cashLedger: [],
    advances: [{ id: 'a1', studentId: 's1', originalAmount: 500, remainingAmount: 800 }],
    physicalRegisters: [],
  });
  assert.equal(report.readOnly, true);
  assert.equal(report.mutatedRecords, 0);
  const codes = new Set(report.findings.map((f) => f.code));
  assert.ok(codes.has('MISSING_PERMANENT_STUDENT_ID'));
  assert.ok(codes.has('BILL_DUE_FORMULA_MISMATCH'));
  assert.ok(codes.has('CROSS_YEAR_DOC_ID_COLLISION'));
  assert.ok(codes.has('ADVANCE_NEGATIVE_OR_EXCEEDS_ORIGINAL'));
  assert.ok(codes.has('CASH_LEDGER_VS_TX_MISMATCH'));
});

// 15. Family Grouping verifiedOnly guard (BUG-FEE-011)
test('Family Billing Engine: verifiedOnly excludes heuristic phone-only matches', () => {
  const groups = groupStudentsByFamily(
    [
      { id: 's1', name: 'A', familyId: 'FAM-1', guardianPhone: '9800000001' },
      { id: 's2', name: 'B', familyId: 'FAM-1', guardianPhone: '9800000001' },
      { id: 's3', name: 'C', guardianPhone: '9800000002' },
      { id: 's4', name: 'D', guardianPhone: '9800000002' },
    ],
    [],
    '2083',
    { verifiedOnly: true }
  );
  assert.equal(groups.length, 1);
  assert.equal(groups[0].familyId, 'FAM-1');
});

// 16. Static Security Rules Assertions on local firestore.rules
test('Firestore Rules Security Assertions: immutable financial ledgers, server-only PIN store & audit logs', () => {
  const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');
  assert.ok(rulesText.includes('docId != "primary_approval_security"'), 'primary_approval_security must be server-only');
  assert.ok(!rulesText.includes("'accountant'"), 'Zero residual accountant role in firestore.rules');
  for (const col of [
    'remitBills',
    'transactions',
    'cash_ledger',
    'student_advances',
    'refund_records',
    'daily_cash_closings',
    'student_physical_registers',
    'fee_structure_versions',
    'fee_approval_requests',
    'backup_export_jobs',
    'ledger_audit_logs',
    'audit_logs',
  ]) {
    const matchRe = new RegExp(`match /${col}/\\{[^}]+\\}\\s*\\{[\\s\\S]*?allow delete:\\s*if false;`, 'm');
    assert.ok(matchRe.test(rulesText), `Collection ${col} must forbid client delete`);
  }
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.\n`);
if (failed > 0) {
  process.exit(1);
}
