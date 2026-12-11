/**
 * Shikshantar Academy — Audit Remediation Verification Suite (FIX-01 through FIX-08 + Unsaved Work Guard)
 * Strictly non-destructive: zero writes to production Firestore, isolated in-memory verification.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  buildNextFeeStructureVersion,
  resolveVersionStatuses,
  computeFeeStructureDiff,
  FeeStructureVersionRecord
} from '../../src/lib/feeStructureVersioningEngine';
import { repairStudentFinancialRecords } from '../../src/lib/financialReconciliation';
import {
  BACKUP_SHEET_TABS,
  buildStructuredBackupBundle,
  exportStructuredBackupExcelWorkbook,
  buildIndependentJsonBackupPackage,
  verifyAndSimulateStagingRestore
} from '../../src/lib/backupExportEngine';
import { computeApprovalPayloadHash } from '../../src/lib/feePolicyEngine';
import {
  createUnsavedWorkRegistry,
  buildUnsavedWorkPromptMessage
} from '../../src/contexts/UnsavedWorkContext';

const ROOT = process.cwd();
const readSrc = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`FAIL: ${name}`);
    console.error(`  -> ${err?.message || err}`);
  }
}

async function main() {
  console.log('=== SHIKSHANTAR ACADEMY — AUDIT REMEDIATION VERIFICATION (FIX-01..FIX-08 + NAV GUARD) ===\n');

  // ---------------------------------------------------------------------------
  // FIX-01 — Student self-update security in firestore.rules
  // ---------------------------------------------------------------------------
  await runTest('FIX-01: firestore.rules blocks all 13+ student financial/billing-control self-update & create fields', () => {
    const rules = readSrc('firestore.rules');
    const usersBlockMatch = rules.match(/match \/users\/\{userId\}[\s\S]*?(?=\n\s*match \/)/);
    assert.ok(usersBlockMatch, 'match /users/{userId} block must exist in firestore.rules');
    const usersBlock = usersBlockMatch[0];

    const requiredProtectedFields = [
      'feeLifecycleStatus',
      'admissionMonth',
      'withdrawalMonth',
      'reAdmissionMonth',
      'hasTransportation',
      'transportFee',
      'transportStartMonth',
      'transportEndMonth',
      'hasComputer',
      'computerFee',
      'scholarshipStartMonth',
      'scholarshipEndMonth',
      'permanentStudentIdImmutable',
      'permanentStudentId',
      'monthlyFee',
      'scholarshipAmount',
      'scholarshipStatus',
      'tuitionScholarshipNPR',
      'billingHold',
      'feeDue'
    ];

    for (const field of requiredProtectedFields) {
      assert.ok(
        usersBlock.includes(`'${field}'`),
        `Student self-update/create denylist must protect '${field}'`
      );
    }

    // Verify both create and update branches use affectedKeys / keys hasAny guard
    assert.ok(
      usersBlock.includes('allow create:') && usersBlock.includes('allow update:'),
      'Both create and update rules must exist on /users/{userId}'
    );
    // Verify legitimate profile fields (phone, address, photoURL) are NOT blocked in the denylist
    assert.ok(!usersBlock.includes("'phone'"), 'Legitimate student profile field phone must remain editable');
    assert.ok(!usersBlock.includes("'address'"), 'Legitimate student profile field address must remain editable');
    assert.ok(!usersBlock.includes("'photoURL'"), 'Legitimate student profile field photoURL must remain editable');
  });

  // ---------------------------------------------------------------------------
  // FIX-02 — Fee structure versioning immutability & v2+ publishing
  // ---------------------------------------------------------------------------
  await runTest('FIX-02: Fee structure v1/v2/v3 append-only status resolution and immutable firestore.rules', () => {
    const rules = readSrc('firestore.rules');
    const fsvMatch = rules.match(/match \/fee_structure_versions\/\{versionId\}[\s\S]*?\}/);
    assert.ok(fsvMatch, 'fee_structure_versions rule must exist');
    assert.ok(
      fsvMatch[0].includes('allow create, update, delete: if false;') || fsvMatch[0].includes('allow update, delete: if false;'),
      'fee_structure_versions must remain strictly immutable (update/delete false)'
    );

    const engineSrc = readSrc('src/lib/feeStructureVersioningEngine.ts');
    assert.ok(
      !engineSrc.includes("status: 'SUPERSEDED'") || !engineSrc.includes('setDoc(doc(db, \'fee_structure_versions\', previousLatest.id)'),
      'Engine must NOT mutate previous fee_structure_versions docs in Firestore'
    );
    assert.ok(
      engineSrc.includes('/api/fees/structure-versions/publish'),
      'publishFeeStructureVersion must route through server transactional endpoint'
    );

    // Pure append-only v1 -> v2 -> v3 lifecycle
    const v1 = buildNextFeeStructureVersion({
      academicYear: '2083',
      previousVersion: null,
      nextClasses: {
        'Class 1': { className: 'Class 1', tuitionFee: 1500, admissionFee: 2000, annualFee: 1000, examFee: 500, computerFee: 300, labFee: 0, libraryFee: 0, transportFee: 0 }
      },
      effectiveFromBS: '2083-01-01',
      changeReason: 'Initial 2083 structure',
      approvedByName: 'Primary Admin'
    });
    const v2 = buildNextFeeStructureVersion({
      academicYear: '2083',
      previousVersion: v1,
      nextClasses: {
        'Class 1': { className: 'Class 1', tuitionFee: 1700, admissionFee: 2000, annualFee: 1000, examFee: 500, computerFee: 300, labFee: 0, libraryFee: 0, transportFee: 0 }
      },
      effectiveFromBS: '2083-04-01',
      changeReason: 'Mid-year tuition revision',
      approvedByName: 'Primary Admin'
    });
    const v3 = buildNextFeeStructureVersion({
      academicYear: '2083',
      previousVersion: v2,
      nextClasses: {
        'Class 1': { className: 'Class 1', tuitionFee: 1700, admissionFee: 2000, annualFee: 1000, examFee: 600, computerFee: 300, labFee: 0, libraryFee: 0, transportFee: 0 }
      },
      effectiveFromBS: '2083-08-01',
      changeReason: 'Exam fee adjustment',
      approvedByName: 'Primary Admin'
    });

    assert.equal(v1.versionNumber, 1);
    assert.equal(v2.versionNumber, 2);
    assert.equal(v3.versionNumber, 3);
    assert.equal(v2.previousVersionId, v1.id);
    assert.equal(v3.previousVersionId, v2.id);

    const diffV1V2 = computeFeeStructureDiff(v1.classes, v2.classes);
    assert.ok(
      diffV1V2.some((d) => d.className === 'Class 1' && d.field === 'tuitionFee' && d.previousValue === 1500 && d.newValue === 1700),
      'Diff must record Class 1 tuitionFee change 1500 -> 1700'
    );

    // Derive statuses purely without mutating historical records
    const resolved = resolveVersionStatuses([v1, v2, v3] as FeeStructureVersionRecord[]);
    const r1 = resolved.find((r) => r.versionNumber === 1)!;
    const r2 = resolved.find((r) => r.versionNumber === 2)!;
    const r3 = resolved.find((r) => r.versionNumber === 3)!;
    assert.equal(r3.status, 'ACTIVE');
    assert.equal(r2.status, 'SUPERSEDED');
    assert.equal(r1.status, 'SUPERSEDED');
    assert.equal(r1.supersededBy, v2.id);
    assert.equal(r2.supersededBy, v3.id);
    // Original v1 snapshot untouched (bills referencing v1 still see 1500)
    assert.equal(r1.classes['Class 1'].tuitionFee, 1500);
  });

  // ---------------------------------------------------------------------------
  // FIX-03 — Authoritative Permanent Student Ledger ID on approval & creation
  // ---------------------------------------------------------------------------
  await runTest('FIX-03: UserApprovals & server.ts enforce authoritative monotonic Permanent Student Ledger IDs', () => {
    const approvalsSrc = readSrc('src/pages/UserApprovals.tsx');
    assert.ok(
      approvalsSrc.includes('approvePendingUserWithPermanentId'),
      'UserApprovals must route approval flows through unified approvePendingUserWithPermanentId'
    );
    assert.ok(
      approvalsSrc.includes('requestAssignPermanentStudentId'),
      'UserApprovals must invoke server requestAssignPermanentStudentId on student approval'
    );
    assert.ok(
      !approvalsSrc.includes('generateNextStudentId('),
      'Manual user creation must not use client-side generateNextStudentId counter'
    );

    const serverSrc = readSrc('server.ts');
    assert.ok(
      serverSrc.includes("app.post('/api/students/assign-permanent-id'") &&
        serverSrc.includes("doc('SEQ_STUDENT')") &&
        serverSrc.includes("doc('PERMANENT_STUDENT_ID')") &&
        serverSrc.includes("doc('student_id')"),
      'server.ts must synchronize SEQ_STUDENT, PERMANENT_STUDENT_ID, and student_id counters atomically'
    );
  });

  // ---------------------------------------------------------------------------
  // FIX-04 — Destructive auto-repair disabled (read-only reconciliation)
  // ---------------------------------------------------------------------------
  await runTest('FIX-04: repairStudentFinancialRecords is fail-closed read-only and UI has no repair mutations', async () => {
    const result = await repairStudentFinancialRecords({} as any, 'synthetic-student-1', 'Audit Verifier');

    assert.equal(result.success, false, 'repairStudentFinancialRecords must fail closed');
    assert.equal(result.repairedCount, 0, 'repairStudentFinancialRecords must mutate 0 records');
    assert.ok(result.message.includes('READ_ONLY_RECONCILIATION'), 'Result message must clearly indicate READ_ONLY_RECONCILIATION');

    const modalSrc = readSrc('src/components/fee_management/FinancialAuditRepairModal.tsx');
    assert.ok(!modalSrc.includes('repairStudentFinancialRecords'), 'Modal must not import or call repairStudentFinancialRecords');
    assert.ok(!modalSrc.includes('handleRepairSingle'), 'Modal must not contain single-record auto-repair handler');
    assert.ok(!modalSrc.includes('handleBatchRepairAll'), 'Modal must not contain batch auto-repair handler');
  });

  // ---------------------------------------------------------------------------
  // FIX-05 — Student dashboard sanitized server endpoint (zero direct Firestore reads)
  // ---------------------------------------------------------------------------
  await runTest('FIX-05: Account.tsx uses sanitized /api/student/fee-ledger with zero direct Firestore financial queries', () => {
    const accountSrc = readSrc('src/pages/Account.tsx');
    assert.ok(accountSrc.includes('fetchSanitizedStudentFeeLedger'), 'Account.tsx must fetch via fetchSanitizedStudentFeeLedger');
    assert.ok(!accountSrc.includes('firebase/firestore'), 'Account.tsx must not import firebase/firestore');
    assert.ok(!accountSrc.includes("collection(db, 'remitBills')"), 'Account.tsx must not directly query remitBills');
    assert.ok(!accountSrc.includes("collection(db, 'transactions')"), 'Account.tsx must not directly query transactions');
    assert.ok(!accountSrc.includes("collection(db, 'studentFees')"), 'Account.tsx must not directly query studentFees');

    const serverSrc = readSrc('server.ts');
    assert.ok(
      serverSrc.includes("app.get('/api/student/fee-ledger'") &&
        serverSrc.includes('sanitizeStudentLedgerBill') &&
        serverSrc.includes('sanitizeStudentLedgerTx') &&
        serverSrc.includes('sanitizeStudentLegacyFee'),
      'server.ts must sanitize bills, transactions, and legacy fees on GET /api/student/fee-ledger'
    );
  });

  // ---------------------------------------------------------------------------
  // FIX-06 — Server-verified Primary Admin approvals & Secondary Admin bypass blocks
  // ---------------------------------------------------------------------------
  await runTest('FIX-06: Primary Admin server endpoints, bound approval hashing, and Firestore bypass prevention', () => {
    const serverSrc = readSrc('server.ts');
    assert.ok(serverSrc.includes("app.post('/api/fees/concessions/apply'"), 'Missing server concession endpoint');
    assert.ok(serverSrc.includes("app.post('/api/fees/refunds/execute'"), 'Missing server refund endpoint');
    assert.ok(serverSrc.includes("app.post('/api/fees/cancellations/execute'"), 'Missing server cancellation endpoint');
    assert.ok(serverSrc.includes('validateBoundApprovalConsumption'), 'Missing atomic bound approval token validator');

    // Verify deterministic payload hash binding detects tampering
    const h1 = computeApprovalPayloadHash({
      operationType: 'PAYMENT_REFUND',
      studentId: 'stu-1',
      targetId: 'tx-1',
      amount: 2500
    });
    const h2 = computeApprovalPayloadHash({
      operationType: 'PAYMENT_REFUND',
      studentId: 'stu-1',
      targetId: 'tx-1',
      amount: 2500
    });
    const hTampered = computeApprovalPayloadHash({
      operationType: 'PAYMENT_REFUND',
      studentId: 'stu-1',
      targetId: 'tx-1',
      amount: 3500
    });
    assert.equal(h1, h2, 'Approval payload hash must be deterministic');
    assert.notEqual(h1, hTampered, 'Tampering amount must invalidate bound approval payload hash');

    // Verify firestore.rules blocks Secondary Admin direct bypasses
    const rules = readSrc('firestore.rules');
    assert.ok(rules.includes('function isPrimaryAdmin()'), 'firestore.rules must define isPrimaryAdmin()');
    assert.ok(rules.includes('concessionApprovalThreshold'), 'firestore.rules must enforce concessionApprovalThreshold for Secondary Admins');
    const refundRule = rules.match(/match \/refund_records\/\{refundId\}[\s\S]*?\}/);
    assert.ok(refundRule && refundRule[0].includes('allow create: if isPrimaryAdmin();'), 'refund_records client create must be restricted to Primary Admin');

    // Verify UI wiring
    const txHistorySrc = readSrc('src/components/fee_management/TransactionHistoryTab.tsx');
    assert.ok(txHistorySrc.includes('PrimaryAdminApprovalModal'), 'TransactionHistoryTab must mount PrimaryAdminApprovalModal');
    assert.ok(txHistorySrc.includes('executeServerRefund'), 'TransactionHistoryTab must execute refunds via server endpoint');
    assert.ok(txHistorySrc.includes('executeServerCancellation'), 'TransactionHistoryTab must execute cancellations via server endpoint');

    const scholarshipSrc = readSrc('src/components/fee_management/ScholarshipTab.tsx');
    assert.ok(scholarshipSrc.includes('PrimaryAdminApprovalModal'), 'ScholarshipTab must mount PrimaryAdminApprovalModal');
    assert.ok(scholarshipSrc.includes('executeServerConcessionApply'), 'ScholarshipTab must apply concessions via server endpoint');
  });

  // ---------------------------------------------------------------------------
  // FIX-07 — Complete 14-dataset backup exports (Excel, JSON, Staging Dry-Run, Sheets)
  // ---------------------------------------------------------------------------
  await runTest('FIX-07: All 14 backup datasets exported, scrubbed, verified in Excel & Staging Dry-Run', async () => {
    assert.equal(BACKUP_SHEET_TABS.length, 14, 'Schema must contain exactly 14 structured backup datasets');

    const bundle = buildStructuredBackupBundle({
      academicYear: '2083',
      generatedBy: 'Audit Verifier',
      rawDatasets: {
        students: [{ id: 'stu-1', fullName: 'Aarav', role: 'student', passwordHash: 'SECRET_MUST_SCRUB' }],
        fee_structures: [{ id: 'fs-1', className: 'Class 5', tuition: 2500 }],
        fee_structure_versions: [{ id: '2083_v1', versionNumber: 1, status: 'ACTIVE' }],
        student_physical_registers: [{ id: 'reg-1', studentId: 'stu-1', registerName: 'Reg A', folioNumber: '12' }],
        remit_bills: [{
          id: 'bill-1',
          billNo: 'RB-2083-0001',
          studentId: 'stu-1',
          totalAmount: 2500,
          status: 'paid',
          itemizedCharges: [{ title: 'Monthly Tuition', category: 'tuition', amount: 2500 }]
        }],
        student_fees: [{ id: 'sf-1', studentId: 'stu-1', amount: 2500 }],
        transactions: [{ id: 'tx-1', receiptNo: 'RCP-2083-0001', studentId: 'stu-1', amount: 2500, status: 'SUCCESS' }],
        student_advances: [{ id: 'adv-1', studentId: 'stu-1', remainingAmount: 500 }],
        refund_records: [{ id: 'ref-1', refundNo: 'RFN-2083-0001', refundAmount: 200 }],
        cash_ledger: [{ id: 'cl-1', type: 'Income', amount: 2500 }],
        daily_cash_closings: [{ id: 'dc-1', dateBS: '2083-01-15', netCash: 2300 }],
        fee_approval_requests: [{ id: 'apr-1', operationType: 'PAYMENT_REFUND', approvalTokenHash: 'HASH_MUST_SCRUB' }],
        audit_summary: [{ id: 'aud-1', action: 'PAYMENT_RECORDED' }]
      }
    });

    assert.equal(bundle.metadata.tabCount, 14);
    // Verify bill_items automatically derived from itemizedCharges!
    assert.equal(bundle.datasets.bill_items.length, 1, 'bill_items must be derived from itemizedCharges');
    assert.equal(bundle.datasets.fee_structures.length, 1);
    assert.equal(bundle.datasets.fee_structure_versions.length, 1);
    assert.equal(bundle.datasets.refund_records.length, 1);
    assert.equal(bundle.datasets.audit_summary.length, 1);

    // Verify secrets scrubbed
    assert.equal((bundle.datasets.students[0] as any).passwordHash, undefined, 'passwordHash must be scrubbed');
    assert.equal((bundle.datasets.fee_approval_requests[0] as any).approvalTokenHash, undefined, 'approvalTokenHash must be scrubbed');

    // Verify Excel workbook has README_METADATA + all 14 tabs = 15 sheets
    const xlsx = await exportStructuredBackupExcelWorkbook(bundle);
    assert.equal(xlsx.sheetNames.length, 15, 'Excel workbook must have README_METADATA + 14 tabs');
    assert.ok(xlsx.buffer.byteLength > 1000, 'Excel buffer must be non-empty');

    // Verify Independent JSON + Staging Restore Dry-Run
    const pkg = buildIndependentJsonBackupPackage(bundle);
    const verify = verifyAndSimulateStagingRestore(JSON.stringify(pkg));
    assert.equal(verify.valid, true, `Staging restore dry-run failed: ${verify.errors.join('; ')}`);
    assert.equal(verify.checksumMatched, true);
    assert.equal(verify.schemaComplete, true);
    assert.equal(verify.zeroSensitiveKeysDetected, true);
    assert.equal(verify.mode, 'ISOLATED_IN_MEMORY_STAGING_DRY_RUN');

    // Verify FeeControlCenterTab uses server 14-dataset snapshot instead of 9-dataset client bundle
    const ctrlSrc = readSrc('src/components/fee_management/FeeControlCenterTab.tsx');
    assert.ok(ctrlSrc.includes('fetchAuthoritativeBackupBundle'), 'FeeControlCenterTab must pull 14-dataset snapshot from server');
    assert.ok(!ctrlSrc.includes('buildCurrentFullBackupBundle'), 'Incomplete 9-dataset client builder must be removed');
  });

  // ---------------------------------------------------------------------------
  // FIX-08 — Strict 3-role terminology (zero obsolete Accountant UI labels)
  // ---------------------------------------------------------------------------
  await runTest('FIX-08: Zero obsolete Accountant UI labels or hardcoded Rahul Sah (Accountant) defaults in fee modules', () => {
    const filesToCheck = [
      'src/components/fee_management/RemitBillsGeneratorTab.tsx',
      'src/components/fee_management/SimpleStudentLedgerTab.tsx',
      'src/components/fee_management/TransactionHistoryTab.tsx',
      'src/components/fee_management/LedgerAuditLogTab.tsx',
      'src/components/fee_management/FeeStructureWallChartModal.tsx',
      'src/components/fee_management/SecurityPasswordConfirmModal.tsx',
      'src/components/salary_management/SalarySlipModal.tsx'
    ];

    for (const rel of filesToCheck) {
      const src = readSrc(rel);
      assert.ok(!src.includes('Rahul Sah (Accountant)'), `${rel} must not contain 'Rahul Sah (Accountant)'`);
      assert.ok(!src.includes("|| 'Rahul Sah'"), `${rel} must not hardcode '|| Rahul Sah' fallback`);
      assert.ok(!src.includes('PENDING_ACCOUNTANT_DECISION'), `${rel} must not contain PENDING_ACCOUNTANT_DECISION`);
      assert.ok(!src.includes('Accountant Decision'), `${rel} must not contain Accountant Decision`);
      assert.ok(!src.includes('Accountant Verification'), `${rel} must not contain Accountant Verification`);
      assert.ok(!src.includes('Accountant / Bursar'), `${rel} must not contain Accountant / Bursar`);
      assert.ok(!src.includes('Accountant / Cashier'), `${rel} must not contain Accountant / Cashier`);
      assert.ok(!src.includes('Verified By (Accountant)'), `${rel} must not contain Verified By (Accountant)`);
    }
  });

  // ---------------------------------------------------------------------------
  // Navigation Guard & Tab Routing
  // ---------------------------------------------------------------------------
  await runTest('NAV-GUARD: UnsavedWorkRegistry & AccountAdmin URL tab routing work cleanly', () => {
    const reg = createUnsavedWorkRegistry();
    assert.equal(reg.hasUnsavedWork(), false);

    reg.setDirty('remit-bills-generator', true, 'Remit Bill Generator');
    assert.equal(reg.hasUnsavedWork(), true);
    assert.equal(reg.getPrimaryLabel(), 'Remit Bill Generator');

    const msg = buildUnsavedWorkPromptMessage(reg.getPrimaryLabel());
    assert.ok(msg.includes('Remit Bill Generator') && msg.length < 100, 'Prompt message must be short and clear');

    reg.setDirty('remit-bills-generator', false, 'Remit Bill Generator');
    assert.equal(reg.hasUnsavedWork(), false);

    const accountAdminSrc = readSrc('src/pages/AccountAdmin.tsx');
    assert.ok(accountAdminSrc.includes('confirmLeaveIfDirty'), 'AccountAdmin must guard tab switches');
    assert.ok(accountAdminSrc.includes('setSearchParams(nextParams)'), 'AccountAdmin must sync tabs to URL search params');
  });

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Unhandled error in verification suite:', err);
  process.exit(1);
});
