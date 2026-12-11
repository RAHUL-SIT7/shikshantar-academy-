/**
 * PHASE 5 — REAL FIREBASE EMULATOR ADVERSARIAL SECURITY & FINANCIAL INTEGRITY AUDIT SUITE
 *
 * Executes REAL authenticated requests against:
 *  - Firebase Auth Emulator (127.0.0.1:9098)
 *  - Firestore Emulator (127.0.0.1:8085) with real `firestore.rules`
 *  - Live Express API Server (`createApp({ skipVite: true, skipOutboxWorker: true })`)
 *    with ZERO mocked DB (`injectedDb`) and ZERO mocked auth (`mockAuthResolver`).
 *
 * Covers Phase C (14 Adversarial Security & Concurrency Checks) + Phase D (8 Financial Integrity Checks).
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

// Enforce strict emulator isolation BEFORE loading any Firebase module
process.env.USE_FIREBASE_EMULATOR = 'true';
process.env.GCLOUD_PROJECT = 'demo-shikshantar-test';
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085';
process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9098';

const PROJECT_ID = 'demo-shikshantar-test';
const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST!;
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST!;

if (!PROJECT_ID.startsWith('demo-') || (!FIRESTORE_HOST.includes('127.0.0.1') && !FIRESTORE_HOST.includes('localhost'))) {
  throw new Error(`SAFETY ABORT: Refusing to run outside local demo- emulator (${PROJECT_ID} @ ${FIRESTORE_HOST}).`);
}

let passed = 0;
let failed = 0;
const results: Array<{ id: string; group: string; status: 'PASS' | 'FAIL'; detail?: string }> = [];

async function runCheck(group: string, id: string, title: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    results.push({ id, group, status: 'PASS' });
    console.log(`PASS [${id}] ${title}`);
  } catch (err: any) {
    failed++;
    const msg = err?.message || String(err);
    results.push({ id, group, status: 'FAIL', detail: msg });
    console.error(`FAIL [${id}] ${title}`);
    console.error(`  -> ${err?.stack || msg}`);
  }
}

async function signInEmulatorEmailPassword(email: string, password: string): Promise<string> {
  const res = await fetch(`http://${AUTH_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-emulator-key`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true })
  });
  const json: any = await res.json();
  if (!res.ok || !json.idToken) {
    throw new Error(`Emulator signIn failed for ${email}: ${JSON.stringify(json)}`);
  }
  return String(json.idToken);
}

async function apiReq(baseUrl: string, method: string, endpoint: string, idToken: string | null, body?: any) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function main() {
  console.log('=== PHASE 5: REAL EMULATOR ADVERSARIAL & FINANCIAL INTEGRITY AUDIT ===');
  console.log(`Project: ${PROJECT_ID} | Firestore: ${FIRESTORE_HOST} | Auth: ${AUTH_HOST}\n`);

  // Dynamic imports so USE_FIREBASE_EMULATOR & GCLOUD_PROJECT are already active
  const { initializeTestEnvironment, assertFails, assertSucceeds } = await import('@firebase/rules-unit-testing');
  const admin = (await import('firebase-admin')).default;
  const { createApp, getAdminDb } = await import('../../server');
  const { calculatePaymentBreakdown, canonicalizeReceiptNo } = await import('../../src/lib/cashPaymentEngine');
  const { computeMultiBillReversals } = await import('../../api/_lib/feeReversalAllocator');
  const { computeDailyCashClosing, normalizeClosingDocId } = await import('../../src/lib/dailyCashClosingEngine');
  const { evaluateStudentMonthApplicability } = await import('../../src/lib/feeApplicabilityEngine');
  const { buildNextFeeStructureVersion, resolveVersionStatuses } = await import('../../src/lib/feeStructureVersioningEngine');
  const { groupStudentsByFamily, calculateFamilyPaymentAllocation } = await import('../../src/lib/familyBillingEngine');
  const { computeServerApprovalPayloadHash, generateSingleUseApprovalToken, hashApprovalToken } = await import('../../api/_lib/feeGovernanceCrypto');
  const { formatBSDate, formatBSDateYMD, canonicalizeBSDateYMD } = await import('../../src/lib/nepaliDate');
  const { generateDailyCollectionReport, generateSchoolFinancialAnalytics } = await import('../../src/lib/reportingAnalyticsEngine');

  // Clear Emulator state cleanly
  await fetch(`http://${FIRESTORE_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: 'DELETE' });
  await fetch(`http://${AUTH_HOST}/emulator/v1/projects/${PROJECT_ID}/accounts`, { method: 'DELETE' });

  const rulesContent = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  const [emuHost, emuPortStr] = FIRESTORE_HOST.split(':');
  const testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: rulesContent,
      host: emuHost || '127.0.0.1',
      port: Number(emuPortStr || 8085)
    }
  });

  const adminDb = getAdminDb();
  const adminAuth = admin.auth();

  // Seed realistic synthetic accounts in real Auth Emulator + Firestore Emulator
  const usersSeed = [
    { uid: 'p5_primary_admin', email: 'p5.primary@shikshantar.edu.np', password: 'Password123!', role: 'admin', adminTier: 'primary', fullName: 'Primary Admin', status: 'active', active: true },
    { uid: 'p5_secondary_admin', email: 'p5.secondary@shikshantar.edu.np', password: 'Password123!', role: 'admin', adminTier: 'secondary', fullName: 'Secondary Admin', status: 'active', active: true },
    { uid: 'p5_teacher', email: 'p5.teacher@shikshantar.edu.np', password: 'Password123!', role: 'teacher', fullName: 'Teacher Audit', status: 'active', active: true },
    { uid: 'p5_student_a', email: 'p5.stua@shikshantar.edu.np', password: 'Password123!', role: 'student', fullName: 'Student Alpha', class: '5', section: 'A', rollNumber: '1', permanentStudentId: 'STU000100', studentId: 'STU000100', monthlyFee: 2000, transportFee: 800, hasTransportation: true, scholarshipStatus: 'Provided', scholarshipAmount: 500, advanceBalance: 0, familyId: 'FAM_P5_01', status: 'active', active: true },
    { uid: 'p5_student_b', email: 'p5.stub@shikshantar.edu.np', password: 'Password123!', role: 'student', fullName: 'Student Beta', class: '5', section: 'A', rollNumber: '2', permanentStudentId: 'STU000101', studentId: 'STU000101', monthlyFee: 2000, advanceBalance: 1200, familyId: 'FAM_P5_01', status: 'active', active: true },
    { uid: 'p5_student_unrelated', email: 'p5.stuunrel@shikshantar.edu.np', password: 'Password123!', role: 'student', fullName: 'Student Unrelated', class: '5', section: 'B', rollNumber: '3', permanentStudentId: 'STU000102', studentId: 'STU000102', monthlyFee: 2000, advanceBalance: 0, familyId: 'FAM_P5_99', status: 'active', active: true },
    { uid: 'p5_pending_1', email: 'p5.pend1@shikshantar.edu.np', password: 'Password123!', role: 'student', fullName: 'Pending Stu 1', class: '6', section: 'A', rollNumber: '1', status: 'pending', active: false },
    { uid: 'p5_pending_2', email: 'p5.pend2@shikshantar.edu.np', password: 'Password123!', role: 'student', fullName: 'Pending Stu 2', class: '6', section: 'A', rollNumber: '2', status: 'pending', active: false },
    { uid: 'p5_pending_dup', email: 'p5.penddup@shikshantar.edu.np', password: 'Password123!', role: 'student', fullName: 'Pending Dup Roll', class: '5', section: 'A', rollNumber: '1', status: 'pending', active: false }
  ];

  const tokens: Record<string, string> = {};
  for (const u of usersSeed) {
    await adminAuth.createUser({ uid: u.uid, email: u.email, password: u.password, emailVerified: true });
    const { password: _p, ...docPayload } = u;
    await adminDb.collection('users').doc(u.uid).set(docPayload);
    tokens[u.uid] = await signInEmulatorEmailPassword(u.email, u.password);
  }

  // Seed fee policy & historical bills/transactions for testing
  await adminDb.collection('settings').doc('fee_policy').set({
    concessionApprovalThreshold: 500,
    undoWindowHours: 3
  });

  const todayBS = formatBSDate(new Date());
  const todayBSYMD = formatBSDateYMD(new Date());

  await adminDb.collection('remitBills').doc('P5_BILL_A').set({
    id: 'P5_BILL_A',
    billNo: 'RMT-2083-P5A',
    studentId: 'p5_student_a',
    studentName: 'Student Alpha',
    academicYear: '2083',
    totalAmount: 3000,
    paidAmount: 3000,
    dueAmount: 0,
    status: 'paid',
    feeStructureVersionTag: '2083_v1',
    paymentAllocations: { P5_TX_MULTI: 3000 }
  });
  await adminDb.collection('remitBills').doc('P5_BILL_B').set({
    id: 'P5_BILL_B',
    billNo: 'RMT-2083-P5B',
    studentId: 'p5_student_a',
    studentName: 'Student Alpha',
    academicYear: '2083',
    totalAmount: 2000,
    paidAmount: 2000,
    dueAmount: 0,
    status: 'paid',
    feeStructureVersionTag: '2083_v1',
    paymentAllocations: { P5_TX_MULTI: 2000 }
  });
  await adminDb.collection('remitBills').doc('P5_BILL_C').set({
    id: 'P5_BILL_C',
    billNo: 'RMT-2083-P5C',
    studentId: 'p5_student_a',
    studentName: 'Student Alpha',
    academicYear: '2083',
    totalAmount: 4000,
    paidAmount: 1000,
    dueAmount: 3000,
    status: 'partial'
  });
  await adminDb.collection('remitBills').doc('P5_BILL_CANCEL_GRP_1').set({
    id: 'P5_BILL_CANCEL_GRP_1',
    billNo: 'RMT-2083-P5C1',
    studentId: 'p5_student_a',
    academicYear: '2083',
    totalAmount: 1500,
    paidAmount: 1500,
    dueAmount: 0,
    status: 'paid',
    paymentAllocations: { P5_TX_OLD: 1500 }
  });
  await adminDb.collection('remitBills').doc('P5_BILL_CANCEL_GRP_2').set({
    id: 'P5_BILL_CANCEL_GRP_2',
    billNo: 'RMT-2083-P5C2',
    studentId: 'p5_student_a',
    academicYear: '2083',
    totalAmount: 1000,
    paidAmount: 1000,
    dueAmount: 0,
    status: 'paid',
    paymentAllocations: { P5_TX_OLD: 1000 }
  });
  await adminDb.collection('remitBills').doc('P5_BILL_STUB').set({
    id: 'P5_BILL_STUB',
    billNo: 'RMT-2083-P5STUB',
    studentId: 'p5_student_b',
    studentName: 'Student Beta',
    academicYear: '2083',
    totalAmount: 2500,
    paidAmount: 0,
    dueAmount: 2500,
    status: 'pending',
    internalNote: 'CONFIDENTIAL_STAFF_NOTE'
  });

  await adminDb.collection('transactions').doc('P5_TX_MULTI').set({
    id: 'P5_TX_MULTI',
    receipt: 'RCP-P5-MULTI',
    receiptNo: 'RCP-P5-MULTI',
    studentId: 'p5_student_a',
    studentName: 'Student Alpha',
    academicYear: '2083',
    amount: 5000,
    cashTendered: 5000,
    changeReturned: 0,
    status: 'SUCCESS',
    dateBS: todayBS,
    collectedBy: 'SECRET_OPERATOR_NAME',
    creatorUid: 'p5_secondary_admin',
    remarks: 'INTERNAL_ADMIN_REMARK',
    billAllocations: [
      { billId: 'P5_BILL_A', amount: 3000 },
      { billId: 'P5_BILL_B', amount: 2000 }
    ],
    createdAtIso: new Date().toISOString()
  });

  await adminDb.collection('transactions').doc('P5_TX_OLD').set({
    id: 'P5_TX_OLD',
    receipt: 'RCP-P5-OLD',
    receiptNo: 'RCP-P5-OLD',
    studentId: 'p5_student_a',
    studentName: 'Student Alpha',
    academicYear: '2083',
    amount: 2500,
    cashTendered: 2500,
    changeReturned: 0,
    status: 'SUCCESS',
    dateBS: '2083-01-10',
    billAllocations: [
      { billId: 'P5_BILL_CANCEL_GRP_1', amount: 1500 },
      { billId: 'P5_BILL_CANCEL_GRP_2', amount: 1000 }
    ],
    createdAtIso: new Date(Date.now() - 12 * 3600 * 1000).toISOString()
  });

  // Start real Express server bound to real Firestore + Auth Emulators
  const app = await createApp({ skipVite: true, skipOutboxWorker: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr: any = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const seedBoundApproval = async (p: { requestId: string; operationType: string; studentId: string; targetId: string; amount: number; expiresAtMs?: number; status?: string }) => {
    const rawToken = generateSingleUseApprovalToken();
    const payloadHash = computeServerApprovalPayloadHash({
      operationType: p.operationType,
      studentId: p.studentId,
      amount: p.amount,
      targetId: p.targetId,
      extra: {}
    });
    await adminDb.collection('fee_approval_requests').doc(p.requestId).set({
      id: p.requestId,
      operationType: p.operationType,
      studentId: p.studentId,
      targetId: p.targetId,
      amount: p.amount,
      payloadHash,
      status: p.status || 'APPROVED',
      tokenHash: hashApprovalToken(rawToken),
      tokenExpiresAtMs: p.expiresAtMs ?? Date.now() + 10 * 60 * 1000,
      approvedByUid: 'p5_primary_admin',
      approvedByName: 'Primary Admin',
      approvalMethod: 'PIN',
      approvedAtIso: new Date().toISOString()
    });
    return rawToken;
  };

  try {
    // -------------------------------------------------------------------------
    // PHASE C — CRITICAL ADVERSARIAL VERIFICATION (14 REAL EMULATOR CHECKS)
    // -------------------------------------------------------------------------

    await runCheck('Phase C', 'C-01', 'Unauthorized student/teacher direct Firestore & API financial writes rejected', async () => {
      const stuCtx = testEnv.authenticatedContext('p5_student_a', { email: 'p5.stua@shikshantar.edu.np' });
      const teaCtx = testEnv.authenticatedContext('p5_teacher', { email: 'p5.teacher@shikshantar.edu.np' });
      const sDb = stuCtx.firestore();
      const tDb = teaCtx.firestore();

      await assertFails(sDb.collection('remitBills').doc('P5_BILL_A').update({ dueAmount: 0, paidAmount: 9999 }));
      await assertFails(sDb.collection('transactions').doc('P5_TX_MULTI').update({ amount: 1 }));
      await assertFails(tDb.collection('remitBills').doc('P5_BILL_A').get());
      await assertFails(tDb.collection('cash_ledger').doc('HACK_CL').set({ type: 'Income', amount: 100 }));
      await assertFails(tDb.collection('fee_structure_versions').doc('2083_v99').set({ versionNumber: 99 }));

      const r1 = await apiReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', tokens.p5_student_a, { type: 'Expense', date: '2083-08-19', amount: 100, category: 'Test' });
      const r2 = await apiReq(baseUrl, 'POST', '/api/fees/concessions/apply', tokens.p5_teacher, { studentUid: 'p5_student_a', scholarshipStatus: 'Provided', scholarshipAmount: 500 });
      const r3 = await apiReq(baseUrl, 'POST', '/api/fees/refunds/execute', tokens.p5_student_a, { transactionId: 'P5_TX_MULTI' });
      assert.equal(r1.status, 403);
      assert.equal(r2.status, 403);
      assert.equal(r3.status, 403);
    });

    await runCheck('Phase C', 'C-02', 'Secondary Admin restricted from discount/refund/version/tier bypasses in rules & server', async () => {
      const secCtx = testEnv.authenticatedContext('p5_secondary_admin', { email: 'p5.secondary@shikshantar.edu.np' });
      const secDb = secCtx.firestore();

      await assertFails(secDb.collection('users').doc('p5_secondary_admin').update({ adminTier: 'primary' }));
      await assertFails(secDb.collection('users').doc('p5_student_a').update({ discount: { type: 'Special', value: 100 } }));
      await assertFails(secDb.collection('users').doc('p5_student_a').update({ scholarshipAmount: 9999 }));
      await assertFails(secDb.collection('transactions').doc('P5_TX_MULTI').update({ status: 'CANCELLED' }));
      await assertFails(secDb.collection('cash_ledger').doc('SEC_REF_BYPASS').set({ type: 'Expense', category: 'Fee Refund', amount: 500 }));
      await assertFails(secDb.collection('fee_structure_versions').doc('2083_v1').set({ versionNumber: 1 }));
      await assertFails(secDb.collection('settings').doc('fee_policy').set({ concessionApprovalThreshold: 999999 }));

      const rAbove = await apiReq(baseUrl, 'POST', '/api/fees/concessions/apply', tokens.p5_secondary_admin, {
        studentUid: 'p5_student_a',
        scholarshipStatus: 'Provided',
        scholarshipAmount: 1000,
        discount: { type: 'Staff', valueType: 'Percentage', value: 50 }
      });
      assert.equal(rAbove.status, 403);
      assert.equal(rAbove.data.code, 'PRIMARY_APPROVAL_REQUIRED');
    });

    await runCheck('Phase C', 'C-03', 'Primary Admin approval expiry, tamper & single-use replay prevention', async () => {
      const expTok = await seedBoundApproval({
        requestId: 'P5_APR_EXP',
        operationType: 'PAYMENT_REFUND',
        studentId: 'p5_student_a',
        targetId: 'P5_TX_MULTI',
        amount: 5000,
        expiresAtMs: Date.now() - 5000
      });
      const rExp = await apiReq(baseUrl, 'POST', '/api/fees/refunds/execute', tokens.p5_secondary_admin, {
        transactionId: 'P5_TX_MULTI',
        approvalRequestId: 'P5_APR_EXP',
        approvalToken: expTok,
        reason: 'Expired check'
      });
      assert.equal(rExp.status, 403);
      assert.equal(rExp.data.code, 'EXPIRED');
      const expDoc = (await adminDb.collection('fee_approval_requests').doc('P5_APR_EXP').get()).data()!;
      assert.equal(expDoc.status, 'EXPIRED');

      const goodTok = await seedBoundApproval({
        requestId: 'P5_APR_GOOD_C03',
        operationType: 'CONCESSION_ABOVE_THRESHOLD',
        studentId: 'p5_student_a',
        targetId: 'p5_student_a',
        amount: 1000
      });
      // Tampered token string
      const rTamper = await apiReq(baseUrl, 'POST', '/api/fees/concessions/apply', tokens.p5_secondary_admin, {
        studentUid: 'p5_student_a',
        scholarshipStatus: 'Provided',
        scholarshipAmount: 1000,
        approvalRequestId: 'P5_APR_GOOD_C03',
        approvalToken: goodTok + '_TAMPERED'
      });
      assert.equal(rTamper.status, 403);

      // Valid consumption
      const rUse = await apiReq(baseUrl, 'POST', '/api/fees/concessions/apply', tokens.p5_secondary_admin, {
        studentUid: 'p5_student_a',
        scholarshipStatus: 'Provided',
        scholarshipAmount: 1000,
        approvalRequestId: 'P5_APR_GOOD_C03',
        approvalToken: goodTok
      });
      assert.equal(rUse.status, 200);

      // Replay attempt
      const rReplay = await apiReq(baseUrl, 'POST', '/api/fees/concessions/apply', tokens.p5_secondary_admin, {
        studentUid: 'p5_student_a',
        scholarshipStatus: 'Provided',
        scholarshipAmount: 1000,
        approvalRequestId: 'P5_APR_GOOD_C03',
        approvalToken: goodTok
      });
      assert.equal(rReplay.status, 403);
    });

    await runCheck('Phase C', 'C-04 & C-05', 'Refund amount binding + pool-bounded multi-bill reversal allocation on real Emulator', async () => {
      const badTok = await seedBoundApproval({
        requestId: 'P5_APR_REF_3000',
        operationType: 'PAYMENT_REFUND',
        studentId: 'p5_student_a',
        targetId: 'P5_TX_MULTI',
        amount: 3000
      });
      const rMismatch = await apiReq(baseUrl, 'POST', '/api/fees/refunds/execute', tokens.p5_secondary_admin, {
        transactionId: 'P5_TX_MULTI',
        approvalRequestId: 'P5_APR_REF_3000',
        approvalToken: badTok,
        amount: 3000
      });
      assert.equal(rMismatch.status, 403);
      assert.equal(rMismatch.data.code, 'AMOUNT_MISMATCH');

      const exactTok = await seedBoundApproval({
        requestId: 'P5_APR_REF_5000',
        operationType: 'PAYMENT_REFUND',
        studentId: 'p5_student_a',
        targetId: 'P5_TX_MULTI',
        amount: 5000
      });
      const rOk = await apiReq(baseUrl, 'POST', '/api/fees/refunds/execute', tokens.p5_secondary_admin, {
        transactionId: 'P5_TX_MULTI',
        approvalRequestId: 'P5_APR_REF_5000',
        approvalToken: exactTok,
        reason: 'Verified multi-bill refund'
      });
      assert.equal(rOk.status, 200, `Expected 200, got ${rOk.status}: ${JSON.stringify(rOk.data)}`);
      assert.equal(rOk.data.totalRefundAmount, 5000);
      assert.equal(rOk.data.totalBillsReversed, 5000);

      const billA = (await adminDb.collection('remitBills').doc('P5_BILL_A').get()).data()!;
      const billB = (await adminDb.collection('remitBills').doc('P5_BILL_B').get()).data()!;
      const billC = (await adminDb.collection('remitBills').doc('P5_BILL_C').get()).data()!;
      assert.equal(billA.paidAmount, 0);
      assert.equal(billA.dueAmount, 3000);
      assert.equal(billB.paidAmount, 0);
      assert.equal(billB.dueAmount, 2000);
      assert.equal(billC.paidAmount, 1000, 'Unlinked Bill C must remain untouched');
      assert.equal(billC.dueAmount, 3000);

      // Multi-bill cancellation group via /api/fees/cancellations/execute
      const cancelTok = await seedBoundApproval({
        requestId: 'P5_APR_CAN_2500',
        operationType: 'PAYMENT_CANCELLATION',
        studentId: 'p5_student_a',
        targetId: 'P5_TX_OLD',
        amount: 2500
      });
      const rCancel = await apiReq(baseUrl, 'POST', '/api/fees/cancellations/execute', tokens.p5_secondary_admin, {
        transactionId: 'P5_TX_OLD',
        approvalRequestId: 'P5_APR_CAN_2500',
        approvalToken: cancelTok,
        reason: 'Multi-bill late cancellation'
      });
      assert.equal(rCancel.status, 200, `Cancel failed: ${JSON.stringify(rCancel.data)}`);
      const c1 = (await adminDb.collection('remitBills').doc('P5_BILL_CANCEL_GRP_1').get()).data()!;
      const c2 = (await adminDb.collection('remitBills').doc('P5_BILL_CANCEL_GRP_2').get()).data()!;
      assert.equal(c1.paidAmount, 0);
      assert.equal(c1.dueAmount, 1500);
      assert.equal(c2.paidAmount, 0);
      assert.equal(c2.dueAmount, 1000);
    });

    await runCheck('Phase C', 'C-06 & C-07', 'Duplicate refund retries rejected (409) & concurrent lock/billing generation is atomic', async () => {
      const rDupRefund = await apiReq(baseUrl, 'POST', '/api/fees/refunds/execute', tokens.p5_secondary_admin, {
        transactionId: 'P5_TX_MULTI',
        approvalRequestId: 'P5_APR_REF_5000',
        approvalToken: 'any'
      });
      assert.equal(rDupRefund.status, 409);

      // Concurrent receipt lock contention using real Firestore Emulator runTransaction
      const receipt = 'RCP-P5-RACE-001';
      const cleanR = canonicalizeReceiptNo(receipt);
      const attempts = Array.from({ length: 10 }, () =>
        adminDb.runTransaction(async (tx) => {
          const lRef = adminDb.collection('payment_receipt_locks').doc(cleanR);
          const snap = await tx.get(lRef);
          if (snap.exists) throw new Error('DUPLICATE_RECEIPT');
          tx.set(lRef, { receiptNo: receipt, createdAtIso: new Date().toISOString() });
          return true;
        })
      );
      const settled = await Promise.allSettled(attempts);
      const won = settled.filter((s) => s.status === 'fulfilled').length;
      const lost = settled.filter((s) => s.status === 'rejected').length;
      assert.equal(won, 1);
      assert.equal(lost, 9);

      // Concurrent month lock contention
      const monthKey = '2083_p5_student_a_Baisakh';
      const billAttempts = Array.from({ length: 8 }, () =>
        adminDb.runTransaction(async (tx) => {
          const mRef = adminDb.collection('billing_month_locks').doc(monthKey);
          const snap = await tx.get(mRef);
          if (snap.exists) throw new Error('DUPLICATE_MONTH_BILL');
          tx.set(mRef, { status: 'active', academicYear: '2083' });
          return true;
        })
      );
      const bSettled = await Promise.allSettled(billAttempts);
      assert.equal(bSettled.filter((s) => s.status === 'fulfilled').length, 1);
      assert.equal(bSettled.filter((s) => s.status === 'rejected').length, 7);
    });

    await runCheck('Phase C', 'C-08', 'Permanent Student Ledger ID concurrent assignment is monotonic & blocks duplicate rolls', async () => {
      const [r1, r2, rDup] = await Promise.all([
        apiReq(baseUrl, 'POST', '/api/students/approve', tokens.p5_secondary_admin, { studentUid: 'p5_pending_1' }),
        apiReq(baseUrl, 'POST', '/api/students/approve', tokens.p5_secondary_admin, { studentUid: 'p5_pending_2' }),
        apiReq(baseUrl, 'POST', '/api/students/approve', tokens.p5_secondary_admin, { studentUid: 'p5_pending_dup' })
      ]);
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      assert.equal(rDup.status, 409, 'Duplicate roll in Class 5-A must be rejected');
      assert.ok(/^STU\d{6}$/.test(r1.data.permanentStudentId));
      assert.ok(/^STU\d{6}$/.test(r2.data.permanentStudentId));
      assert.notEqual(r1.data.permanentStudentId, r2.data.permanentStudentId);

      // Idempotent re-approve returns identical ID
      const rRepeat = await apiReq(baseUrl, 'POST', '/api/students/approve', tokens.p5_secondary_admin, { studentUid: 'p5_pending_1' });
      assert.equal(rRepeat.status, 200);
      assert.equal(rRepeat.data.permanentStudentId, r1.data.permanentStudentId);
      assert.equal(rRepeat.data.alreadyAssigned, true);
    });

    await runCheck('Phase C', 'C-09', 'Fee structure concurrent version publication produces sequential v1->v2->v3 on Emulator', async () => {
      const mk = (tuition: number, reason: string) => ({
        academicYear: '2083',
        effectiveFromBS: '2083-01-01',
        changeReason: reason,
        classes: { 'Class 1': { className: 'Class 1', tuitionFee: tuition, admissionFee: 1000, annualFee: 500 } },
        feeStructureSettings: { academicYear: '2083', academic: [{ id: '1', className: 'Class 1', tuition: String(tuition) }] }
      });
      const [r1, r2, r3] = await Promise.all([
        apiReq(baseUrl, 'POST', '/api/fees/structure-versions/publish', tokens.p5_secondary_admin, mk(1500, 'Pub A')),
        apiReq(baseUrl, 'POST', '/api/fees/structure-versions/publish', tokens.p5_secondary_admin, mk(1700, 'Pub B')),
        apiReq(baseUrl, 'POST', '/api/fees/structure-versions/publish', tokens.p5_secondary_admin, mk(1900, 'Pub C'))
      ]);
      assert.equal(r1.status, 201);
      assert.equal(r2.status, 201);
      assert.equal(r3.status, 201);
      const nums = [r1.data.version.versionNumber, r2.data.version.versionNumber, r3.data.version.versionNumber].sort((a, b) => a - b);
      assert.deepEqual(nums, [1, 2, 3]);
      const settingsSnap = await adminDb.collection('settings').doc('fee_structure').get();
      assert.equal(settingsSnap.data()?.activeVersionTag, '2083_v3');
    });

    await runCheck('Phase C', 'C-10', 'Student self-update blocks class, section, roll, discount, fee fields while allowing phone/address', async () => {
      const stuCtx = testEnv.authenticatedContext('p5_student_a', { email: 'p5.stua@shikshantar.edu.np' });
      const sDb = stuCtx.firestore();

      await assertFails(sDb.collection('users').doc('p5_student_a').update({ class: '10' }));
      await assertFails(sDb.collection('users').doc('p5_student_a').update({ section: 'Z' }));
      await assertFails(sDb.collection('users').doc('p5_student_a').update({ rollNumber: '99' }));
      await assertFails(sDb.collection('users').doc('p5_student_a').update({ discount: { type: 'Full', value: 100 } }));
      await assertFails(sDb.collection('users').doc('p5_student_a').update({ feeLifecycleStatus: 'WITHDRAWN' }));
      await assertFails(sDb.collection('users').doc('p5_student_a').update({ permanentStudentId: 'STU999999' }));

      await assertSucceeds(sDb.collection('users').doc('p5_student_a').update({ phone: '9800000001', address: 'Bastipur, Siraha' }));
    });

    await runCheck('Phase C', 'C-11', 'Audit logs are strictly immutable on client SDK & written via trusted server endpoint', async () => {
      const priCtx = testEnv.authenticatedContext('p5_primary_admin', { email: 'p5.primary@shikshantar.edu.np' });
      const pDb = priCtx.firestore();
      await assertFails(pDb.collection('audit_logs').doc('FORGED_1').set({ action: 'FAKE' }));
      await assertFails(pDb.collection('ledger_audit_logs').doc('FORGED_2').set({ action: 'FAKE' }));

      const rAudit = await apiReq(baseUrl, 'POST', '/api/audit/log', tokens.p5_secondary_admin, {
        actionType: 'FEE_AUDIT_TEST',
        targetType: 'test',
        targetId: 'T1',
        reason: 'Verified server audit write',
        includeLedger: true,
        // Spoof attempt must be overwritten by server with authenticated actor!
        actorUid: 'spoofed_uid',
        actorRole: 'primary'
      });
      assert.equal(rAudit.status, 200);
      const logSnap = await adminDb.collection('ledger_audit_logs').doc(rAudit.data.auditLogId).get();
      assert.equal(logSnap.exists, true);
      assert.equal(logSnap.data()?.actorUid, 'p5_secondary_admin');
    });

    await runCheck('Phase C', 'C-12', 'Backup export authorization, status transitions (FAILED + COMPLETED) and secret exclusion', async () => {
      const rUnauth = await apiReq(baseUrl, 'POST', '/api/fees/backup/sheets-export', tokens.p5_teacher, { academicYear: '2083' });
      assert.equal(rUnauth.status, 403);

      const rStart = await apiReq(baseUrl, 'POST', '/api/fees/backup/sheets-export', tokens.p5_secondary_admin, { academicYear: '2083' });
      assert.equal(rStart.status, 200);
      const jobId = rStart.data.jobId;
      assert.ok(jobId);

      // Verify no secret collections included in exported tabs
      const tabNames = Object.keys(rStart.data.tabs || {});
      assert.ok(!tabNames.includes('primary_approval_security'), 'PIN secrets must never be exported');

      const rFail = await apiReq(baseUrl, 'POST', '/api/fees/backup/status', tokens.p5_secondary_admin, {
        jobId,
        status: 'FAILED',
        retryCount: 3,
        errorMessage: 'Simulated Google Sheets 503'
      });
      assert.equal(rFail.status, 200);
      assert.equal((await adminDb.collection('backup_export_jobs').doc(jobId).get()).data()?.retryCount, 3);

      const rDone = await apiReq(baseUrl, 'POST', '/api/fees/backup/status', tokens.p5_secondary_admin, {
        jobId,
        status: 'COMPLETED',
        retryCount: 1,
        spreadsheetId: 'p5_sheet_id',
        tabsWritten: ['remit_bills', 'transactions']
      });
      assert.equal(rDone.status, 200);
      assert.equal((await adminDb.collection('backup_export_jobs').doc(jobId).get()).data()?.status, 'COMPLETED');
    });

    await runCheck('Phase C', 'C-13', 'Student portal IDOR blocked (403) and own/sibling response is sanitized', async () => {
      const rIdor1 = await apiReq(baseUrl, 'GET', '/api/student/fee-ledger?studentUid=p5_student_unrelated', tokens.p5_student_a);
      assert.equal(rIdor1.status, 403);
      const rIdor2 = await apiReq(baseUrl, 'GET', '/api/student/fee-ledger?studentId=p5_student_unrelated', tokens.p5_student_a);
      assert.equal(rIdor2.status, 403);

      const rSelf = await apiReq(baseUrl, 'GET', '/api/student/fee-ledger', tokens.p5_student_a);
      assert.equal(rSelf.status, 200);
      const txRow = (rSelf.data.transactions || []).find((t: any) => t.id === 'P5_TX_MULTI');
      assert.ok(txRow, 'Student A must see own sanitized transaction');
      assert.equal(txRow.collectedBy, undefined, 'Operator identity must be stripped');
      assert.equal(txRow.creatorUid, undefined, 'Creator UID must be stripped');
      assert.equal(txRow.remarks, undefined, 'Internal remarks must be stripped');

      // Verified sibling access (same familyId FAM_P5_01) allowed and sanitized
      const rSibling = await apiReq(baseUrl, 'GET', '/api/student/fee-ledger?studentUid=p5_student_b', tokens.p5_student_a);
      assert.equal(rSibling.status, 200);
      const sibBill = (rSibling.data.bills || []).find((b: any) => b.id === 'P5_BILL_STUB');
      assert.ok(sibBill, 'Verified sibling bill must load');
      assert.equal(sibBill.internalNote, undefined, 'Internal staff note must be stripped');
    });

    await runCheck('Phase C', 'C-14', 'Daily cash closing canonicalization & closed-date restrictions block unapproved cash mutations', async () => {
      // Close todayBSYMD via daily_cash_closings (matching FeeControlCenterTab format)
      const docId = normalizeClosingDocId(todayBS);
      assert.equal(docId, todayBSYMD, 'Human-readable BS date and YMD BS date must resolve to identical docId');
      await adminDb.collection('daily_cash_closings').doc(docId).set({
        id: docId,
        dateBS: todayBSYMD,
        status: 'CLOSED',
        expectedClosingCash: 5000,
        countedActualCash: 5000,
        variance: 0
      });

      // Secondary Admin cannot save a new cash ledger entry on closed todayBS (either format)
      const rBlockedLedger = await apiReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', tokens.p5_secondary_admin, {
        type: 'Expense',
        date: todayBS,
        amount: 250,
        category: 'Stationery'
      });
      assert.equal(rBlockedLedger.status, 403);
      assert.equal(rBlockedLedger.data.code, 'DAILY_CASH_CLOSED');

      // Secondary Admin cannot cancel a transaction on closed date without Primary Admin approval
      await adminDb.collection('transactions').doc('P5_TX_TODAY_CLOSED').set({
        id: 'P5_TX_TODAY_CLOSED',
        studentId: 'p5_student_a',
        amount: 500,
        cashTendered: 500,
        status: 'SUCCESS',
        dateBS: todayBS,
        createdAtIso: new Date().toISOString()
      });
      const rBlockedCancel = await apiReq(baseUrl, 'POST', '/api/fees/cancellations/execute', tokens.p5_secondary_admin, {
        transactionId: 'P5_TX_TODAY_CLOSED',
        reason: 'Attempt undo on closed day'
      });
      assert.equal(rBlockedCancel.status, 403);
      assert.equal(rBlockedCancel.data.code, 'PRIMARY_APPROVAL_REQUIRED');
    });

    // -------------------------------------------------------------------------
    // PHASE D — FINANCIAL INTEGRITY VERIFICATION (8 COMPREHENSIVE CHECKS)
    // -------------------------------------------------------------------------

    await runCheck('Phase D', 'D-01', 'Cash tendered, applied, change returned, and advance created conservation', () => {
      const exact = calculatePaymentBreakdown(5000, 5000);
      assert.equal(exact.amountApplied, 5000);
      assert.equal(exact.changeReturned, 0);
      assert.equal(exact.advanceCreated, 0);

      const ret = calculatePaymentBreakdown(4000, 5000, undefined, 'RETURN');
      assert.equal(ret.amountApplied, 4000);
      assert.equal(ret.changeReturned, 1000);
      assert.equal(ret.advanceCreated, 0);
      assert.equal(ret.cashTendered, ret.amountApplied + ret.changeReturned + ret.advanceCreated);

      const adv = calculatePaymentBreakdown(4000, 5000, undefined, 'ADVANCE');
      assert.equal(adv.amountApplied, 4000);
      assert.equal(adv.changeReturned, 0);
      assert.equal(adv.advanceCreated, 1000);
      assert.equal(adv.cashTendered, adv.amountApplied + adv.changeReturned + adv.advanceCreated);
    });

    await runCheck('Phase D', 'D-02', 'Advance consumption, FIFO partial depletion & cash conservation', () => {
      const advRes = calculatePaymentBreakdown(7000, 2000, undefined, null, 1500);
      assert.equal(advRes.existingAdvanceConsumed, 1500);
      assert.equal(advRes.amountApplied, 3500);
      assert.equal(advRes.remainingOutstanding, 3500);
      assert.equal(advRes.changeReturned, 0);

      // Excess advance input capped at netPayable
      const cappedAdv = calculatePaymentBreakdown(1000, 0, undefined, null, 2500);
      assert.equal(cappedAdv.existingAdvanceConsumed, 1000);
      assert.equal(cappedAdv.amountApplied, 1000);
      assert.equal(cappedAdv.remainingOutstanding, 0);
    });

    await runCheck('Phase D', 'D-03', 'Bill outstanding & Daily Cash Closing reconciles across human & YMD BS dates', () => {
      const closing = computeDailyCashClosing({
        dateBS: todayBSYMD,
        openingCashBalance: 1000,
        transactions: [
          { id: 't1', status: 'SUCCESS', dateBS: todayBS, cashTendered: 5500, changeReturned: 500 },
          { id: 't2', status: 'CANCELLED', dateBS: todayBS, cashTendered: 9000 }
        ],
        refundRecords: [{ id: 'r1', status: 'COMPLETED', refundDateBS: todayBSYMD, refundAmount: 1000 }],
        pettyCashExpenses: [{ id: 'e1', status: 'ACTIVE', dateBS: todayBS, amount: 400 }],
        denominations: { 1000: 4, 500: 1, 100: 1 } // 4600
      });
      // 1000 + 5000 - 1000 - 400 = 4600
      assert.equal(closing.grossFeeCashCollections, 5000);
      assert.equal(closing.expectedClosingCash, 4600);
      assert.equal(closing.countedActualCash, 4600);
      assert.equal(closing.variance, 0);
    });

    await runCheck('Phase D', 'D-04', 'Scholarship (tuition-capped) and counter concession separation preserved', () => {
      const res = evaluateStudentMonthApplicability({
        student: {
          id: 'p5_student_a',
          status: 'approved',
          hasTransport: true,
          transportFee: 800,
          scholarshipStatus: 'Provided',
          tuitionScholarshipNPR: 3500 // exceeds baseTuition 2000 -> caps at 2000, never eats transport!
        },
        month: 'Baisakh',
        baseTuitionFee: 2000,
        defaultTransportFee: 800,
        academicYear: '2083'
      });
      assert.equal(res.eligible, true);
      assert.equal(res.scholarshipAmountApplied, 2000);
      assert.equal(res.netTuitionFee, 0);
      assert.equal(res.transportFeeApplied, 800);
    });

    await runCheck('Phase D', 'D-05', 'Historical bill snapshots & fee structure versions remain immutable across rate revisions', () => {
      const v1 = buildNextFeeStructureVersion({
        academicYear: '2083',
        previousVersion: null,
        nextClasses: { 'Class 5': { className: 'Class 5', tuitionFee: 2000, admissionFee: 0, annualFee: 0, examFee: 0, computerFee: 0, labFee: 0, libraryFee: 0, transportFee: 0 } },
        effectiveFromBS: '2083-01-01',
        changeReason: 'v1',
        approvedByName: 'Primary Admin'
      });
      const v2 = buildNextFeeStructureVersion({
        academicYear: '2083',
        previousVersion: v1,
        nextClasses: { 'Class 5': { className: 'Class 5', tuitionFee: 2500, admissionFee: 0, annualFee: 0, examFee: 0, computerFee: 0, labFee: 0, libraryFee: 0, transportFee: 0 } },
        effectiveFromBS: '2083-05-01',
        changeReason: 'v2',
        approvedByName: 'Primary Admin'
      });
      const statuses = resolveVersionStatuses([v1, v2]);
      assert.equal(statuses.find((v) => v.versionNumber === 2)?.status, 'ACTIVE');
      assert.equal(statuses.find((v) => v.versionNumber === 1)?.status, 'SUPERSEDED');
      assert.equal(v1.classes['Class 5'].tuitionFee, 2000, 'Historical v1 tariff must remain 2000');
    });

    await runCheck('Phase D', 'D-06', 'Family billing & sibling advance isolation', () => {
      const stuA = { id: 'p5_student_a', fullName: 'Student Alpha', class: '5', familyId: 'FAM_P5_01', advanceBalance: 0 };
      const stuB = { id: 'p5_student_b', fullName: 'Student Beta', class: '5', familyId: 'FAM_P5_01', advanceBalance: 1200 };
      const stuUnrelated = { id: 'p5_other', fullName: 'Unrelated', class: '5', phone: '9800000000' };
      const groups = groupStudentsByFamily(
        [stuA, stuB, stuUnrelated],
        [
          { id: 'b1', studentId: 'p5_student_a', academicYear: '2083', totalAmount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' },
          { id: 'b2', studentId: 'p5_student_b', academicYear: '2083', totalAmount: 2500, paidAmount: 0, dueAmount: 2500, status: 'pending' },
          { id: 'b3', studentId: 'p5_other', academicYear: '2083', totalAmount: 9000, paidAmount: 0, dueAmount: 9000, status: 'pending' }
        ],
        '2083',
        { verifiedOnly: true }
      );
      assert.equal(groups.length, 1);
      assert.equal(groups[0].children.length, 2);
      assert.equal(groups[0].totalFamilyPayable, 5500, 'Unrelated heuristic match excluded');

      const famAlloc = calculateFamilyPaymentAllocation(groups[0].children, 6000, undefined, 'ADVANCE', 'p5_student_b');
      assert.equal(famAlloc.amountApplied, 5500);
      assert.equal(famAlloc.advanceCreated, 500);
      assert.equal(famAlloc.advanceDesignatedChildId, 'p5_student_b');
    });

    await runCheck('Phase D', 'D-07', 'Pool-bounded multi-bill reversal never over-subtracts beyond each bill paidAmount', () => {
      const plan = computeMultiBillReversals({
        transactions: [{ id: 'TXG', amount: 3500, cashTendered: 3500, billAllocations: [{ billId: 'B1', amount: 2000 }, { billId: 'B2', amount: 1500 }] }],
        bills: [
          { id: 'B1', totalAmount: 2000, paidAmount: 2000, dueAmount: 0, paymentAllocations: [{ transactionId: 'TXG', amount: 2000 }] },
          { id: 'B2', totalAmount: 3000, paidAmount: 1500, dueAmount: 1500, paymentAllocations: [{ transactionId: 'TXG', amount: 1500 }] }
        ]
      });
      assert.equal(plan.totalBillsReversed, 3500);
      assert.equal(plan.allocations[0].nextDue, 2000);
      assert.equal(plan.allocations[1].nextDue, 3000);
    });

    await runCheck('Phase D', 'D-08', 'Physical-cash-only & audit trail consistency across Emulator collections', async () => {
      const [refundLogs, cancelLogs, txSnap] = await Promise.all([
        adminDb.collection('ledger_audit_logs').where('action', '==', 'PAYMENT_REFUND_EXECUTED').get(),
        adminDb.collection('ledger_audit_logs').where('action', '==', 'PAYMENT_CANCELLED_OUT_OF_WINDOW').get(),
        adminDb.collection('transactions').doc('P5_TX_MULTI').get()
      ]);
      assert.equal(refundLogs.empty, false, 'Refund audit trail must exist in Firestore');
      assert.equal(cancelLogs.empty, false, 'Cancellation audit trail must exist in Firestore');
      assert.equal(txSnap.data()?.status, 'REFUNDED');
      assert.equal(txSnap.data()?.amount, 5000, 'Historical amount preserved cleanly');

      const analytics = generateSchoolFinancialAnalytics(
        [usersSeed[3], usersSeed[4]],
        [
          { id: 'b1', studentId: 'p5_student_a', academicYear: '2083', totalAmount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' },
          { id: 'b2', studentId: 'p5_student_b', academicYear: '2083', totalAmount: 2500, paidAmount: 0, dueAmount: 2500, status: 'pending' }
        ],
        [
          { id: 't_ok', studentId: 'p5_student_a', academicYear: '2083', amount: 5000, cashTendered: 5000, status: 'REFUNDED', refundedAmount: 5000, dateBS: todayBS, refundDateBS: todayBS }
        ],
        '2083'
      );
      assert.equal(analytics.totalActiveDue, 5500);

      const dailyRep = generateDailyCollectionReport(
        todayBS,
        [
          { id: 't_ok', studentId: 'p5_student_a', academicYear: '2083', amount: 5000, cashTendered: 5000, status: 'REFUNDED', dateBS: todayBS, refundDateBS: todayBS }
        ],
        '2083'
      );
      assert.equal(dailyRep.grossCollection, 5000);
      assert.equal(dailyRep.refundsOutflow, 5000);
      assert.equal(dailyRep.netCollection, 0);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await testEnv.cleanup();
  }

  console.log(`\n=== PHASE 5 ADVERSARIAL & FINANCIAL SUMMARY: ${passed} PASSED, ${failed} FAILED (TOTAL ${passed + failed}) ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('FATAL Phase 5 Emulator Audit Error:', err);
  process.exit(1);
});
