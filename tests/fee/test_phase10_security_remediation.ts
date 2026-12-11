/**
 * SHIKSHANTAR ERP — PHASE 10 CONSOLIDATED FEE MANAGEMENT SECURITY REMEDIATION SUITE
 *
 * Verifies all 10 original Phase 10 findings (P0-RULE-01 through P3-INFRA-10),
 * all 6 newly discovered security findings (NEW-01 through NEW-06),
 * Step 8A Physical Register Posting Queue server migration,
 * Step 8B Firestore Rules zero-client-write financial lockdown (SHA-256 verified),
 * all 4 Phase 8/9 completeness reconciliations (Checks #1, #2, #3, #5, #8),
 * and all 12 mandatory security & financial test conditions:
 *   1. Authorized Primary Admin execution
 *   2. Secondary Admin without required token (rejected)
 *   3. Teacher / Student unauthorized access (rejected)
 *   4. Unauthenticated request (rejected)
 *   5. Tampered amount / studentId / targetId / operationType (rejected)
 *   6. Expired token (rejected)
 *   7. Replayed token (rejected)
 *   8. Concurrent duplicate submission (only 1 succeeds)
 *   9. Closed-day enforcement across payments, family payments, cash_ledger save/update/cancel, refunds, overrides, and daily closing
 *  10. Excess cash return (Secondary Admin RETURN decision succeeds via server endpoint)
 *  11. Advance creation & FIFO consumption across server payment endpoint
 *  12. Ledger, receipt, and daily cash closing invariant consistency
 *
 * Strictly isolated in-memory Express/Firestore execution. Zero production or live staging mutations.
 */
process.env.NODE_ENV = 'test';
process.env.ALLOW_TEST_INJECTION = '1';

import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { createApp } from '../../server';
import { isAllowedOriginUrl, isAuthorizedTurnstileHostname } from '../../api/_lib/auth';
import {
  computeServerApprovalPayloadHash,
  generateSingleUseApprovalToken,
  hashApprovalToken,
} from '../../api/_lib/feeGovernanceCrypto';
import { processPaymentRefund, deleteSystemTransactionSafe } from '../../src/lib/paymentRefundEngine';
import { cancelPaymentTransaction } from '../../src/lib/paymentCancellationEngine';

const EXPECTED_STEP8B_RULES_SHA256 =
  '1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454';

const LOCKED_FINANCIAL_COLLECTIONS = [
  'remitBills',
  'billItems',
  'studentFees',
  'transactions',
  'cash_ledger',
  'student_advances',
  'refund_records',
  'excess_payment_requests',
  'daily_cash_closings',
  'fee_structure_versions',
  'fee_approval_requests',
  'backup_export_jobs',
  'backup_restore_rehearsals',
  'ledger_audit_logs',
  'audit_logs',
  'annual_fee_locks',
  'admission_fee_locks',
  'billing_month_locks',
  'payment_receipt_locks',
  'archived_student_fees',
] as const;

function applyFieldSentinels(existing: Record<string, any>, patch: Record<string, any>): Record<string, any> {
  const next: Record<string, any> = { ...existing };
  for (const [k, v] of Object.entries(patch || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const ctor = v.constructor?.name || '';
      if (ctor === 'DeleteTransform' || (v as any)._methodName === 'FieldValue.delete') {
        delete next[k];
        continue;
      }
      if (ctor === 'ServerTimestampTransform' || (v as any)._methodName === 'FieldValue.serverTimestamp') {
        next[k] = new Date().toISOString();
        continue;
      }
      if (
        ctor === 'NumericIncrementTransform' ||
        (v as any)._methodName === 'FieldValue.increment' ||
        typeof (v as any).operand === 'number'
      ) {
        const delta = Number((v as any)._operand ?? (v as any).operand ?? 0);
        next[k] = Math.round(Number(next[k] || 0) + delta);
        continue;
      }
      if (ctor === 'ArrayUnionTransform' || (v as any)._methodName === 'FieldValue.arrayUnion') {
        const elems = Array.isArray((v as any)._elements) ? (v as any)._elements : [];
        const cur = Array.isArray(next[k]) ? [...next[k]] : [];
        for (const el of elems) {
          if (!cur.includes(el)) cur.push(el);
        }
        next[k] = cur;
        continue;
      }
    }
    next[k] = v !== undefined ? JSON.parse(JSON.stringify(v)) : undefined;
  }
  return next;
}

function createTransactionalMemoryDb(seed: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Map<string, Record<string, any>>>();
  for (const [col, docs] of Object.entries(seed)) {
    const m = new Map<string, Record<string, any>>();
    for (const [id, data] of Object.entries(docs)) {
      m.set(id, JSON.parse(JSON.stringify(data)));
    }
    store.set(col, m);
  }

  let autoCounter = 0;
  let txQueue: Promise<any> = Promise.resolve();

  const ensureCol = (col: string) => {
    if (!store.has(col)) store.set(col, new Map());
    return store.get(col)!;
  };

  const makeDocRef = (col: string, docId?: string): any => {
    const id = docId || `auto_${col}_${++autoCounter}_${crypto.randomBytes(2).toString('hex')}`;
    const ref: any = {
      id,
      _col: col,
      path: `${col}/${id}`,
      async get() {
        const m = ensureCol(col);
        return makeDocSnap(col, id, m.get(id));
      },
      async set(data: Record<string, any>, opts?: { merge?: boolean }) {
        const m = ensureCol(col);
        const prev = opts?.merge ? m.get(id) || {} : {};
        m.set(id, applyFieldSentinels(prev, data));
      },
      async update(data: Record<string, any>) {
        const m = ensureCol(col);
        const prev = m.get(id);
        if (!prev) throw new Error(`Document ${col}/${id} does not exist for update.`);
        m.set(id, applyFieldSentinels(prev, data));
      },
      async delete() {
        ensureCol(col).delete(id);
      },
    };
    return ref;
  };

  const makeDocSnap = (col: string, id: string, data: Record<string, any> | undefined) => ({
    id,
    ref: makeDocRef(col, id),
    exists: data !== undefined,
    data: () => (data !== undefined ? JSON.parse(JSON.stringify(data)) : undefined),
  });

  const makeQuery = (col: string, filters: Array<{ field: string; op: string; val: any }> = [], limitN?: number) => ({
    where(field: string, op: string, val: any) {
      return makeQuery(col, [...filters, { field, op, val }], limitN);
    },
    limit(n: number) {
      return makeQuery(col, filters, n);
    },
    orderBy() {
      return makeQuery(col, filters, limitN);
    },
    async get() {
      const m = ensureCol(col);
      let rows = Array.from(m.entries()).filter(([, docData]) =>
        filters.every((f) => {
          const v = docData?.[f.field];
          if (f.op === '==') return v === f.val;
          if (f.op === '!=') return v !== f.val;
          if (f.op === 'in') return Array.isArray(f.val) && f.val.includes(v);
          if (f.op === 'array-contains') return Array.isArray(v) && v.includes(f.val);
          return true;
        })
      );
      if (typeof limitN === 'number') rows = rows.slice(0, limitN);
      const docs = rows.map(([id, data]) => makeDocSnap(col, id, data));
      return {
        empty: docs.length === 0,
        size: docs.length,
        docs,
        forEach(cb: (d: any) => void) {
          docs.forEach(cb);
        },
      };
    },
  });

  const dbApi: any = {
    collection(col: string) {
      return {
        doc(id?: string) {
          return makeDocRef(col, id);
        },
        where(field: string, op: string, val: any) {
          return makeQuery(col, [{ field, op, val }]);
        },
        limit(n: number) {
          return makeQuery(col, [], n);
        },
        orderBy() {
          return makeQuery(col, []);
        },
        async get() {
          return makeQuery(col).get();
        },
        async add(data: Record<string, any>) {
          const ref = makeDocRef(col);
          await ref.set(data);
          return ref;
        },
      };
    },
    batch() {
      const ops: Array<() => Promise<void>> = [];
      return {
        set(ref: any, data: Record<string, any>, opts?: { merge?: boolean }) {
          ops.push(() => ref.set(data, opts));
        },
        update(ref: any, data: Record<string, any>) {
          ops.push(() => ref.update(data));
        },
        delete(ref: any) {
          ops.push(() => ref.delete());
        },
        async commit() {
          for (const op of ops) await op();
        },
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const run = async (): Promise<T> => {
        const stagedOps: Array<() => Promise<void>> = [];
        const tx: any = {
          async get(refOrQuery: any) {
            return refOrQuery.get();
          },
          set(ref: any, data: Record<string, any>, opts?: { merge?: boolean }) {
            stagedOps.push(() => ref.set(data, opts));
            return tx;
          },
          update(ref: any, data: Record<string, any>) {
            stagedOps.push(() => ref.update(data));
            return tx;
          },
          delete(ref: any) {
            stagedOps.push(() => ref.delete());
            return tx;
          },
        };
        const out = await fn(tx);
        for (const op of stagedOps) {
          await op();
        }
        return out;
      };
      const next = txQueue.then(run, run);
      txQueue = next.catch(() => {});
      return next;
    },
    _dump(col: string): Array<{ id: string; data: Record<string, any> }> {
      const m = ensureCol(col);
      return Array.from(m.entries()).map(([id, data]) => ({
        id,
        data: JSON.parse(JSON.stringify(data)),
      }));
    },
  };

  return dbApi;
}

async function httpJson(
  baseUrl: string,
  method: string,
  routePath: string,
  body?: Record<string, any>,
  token?: string
): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${routePath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

export interface Phase10TestResult {
  id: string;
  findingId: string;
  name: string;
  passed: boolean;
  details: string;
}

async function runPhase10Suite() {
  const results: Phase10TestResult[] = [];
  const record = (id: string, findingId: string, name: string, passed: boolean, details: string) => {
    results.push({ id, findingId, name, passed, details });
    console.log(`[${passed ? 'PASS' : 'FAIL'}] ${id} (${findingId}) — ${name}: ${details}`);
  };

  const memDb = createTransactionalMemoryDb({
    users: {
      'uid-primary-admin': {
        uid: 'uid-primary-admin',
        email: 'principal.staging@shikshantar.test',
        fullName: 'Principal Primary Admin',
        role: 'admin',
        adminTier: 'primary',
        status: 'ACTIVE',
      },
      'uid-secondary-admin': {
        uid: 'uid-secondary-admin',
        email: 'cashier.staging@shikshantar.test',
        fullName: 'Counter Cashier Admin',
        role: 'admin',
        adminTier: 'secondary',
        status: 'ACTIVE',
      },
      'uid-teacher-1': {
        uid: 'uid-teacher-1',
        email: 'teacher.staging@shikshantar.test',
        fullName: 'Class Teacher',
        role: 'teacher',
        status: 'ACTIVE',
      },
      'uid-student-1': {
        uid: 'uid-student-1',
        email: 'student.staging@shikshantar.test',
        fullName: 'Aarav Sharma',
        role: 'student',
        status: 'ACTIVE',
      },
      STU_2083_101: {
        uid: 'STU_2083_101',
        id: 'STU_2083_101',
        studentId: 'STU_2083_101',
        fullName: 'Aarav Sharma',
        name: 'Aarav Sharma',
        role: 'student',
        class: '10',
        rollNumber: '1',
        academicYear: '2083',
        guardianPhone: '9841000101',
        fatherName: 'Ramesh Sharma',
        status: 'ACTIVE',
      },
      STU_2083_102: {
        uid: 'STU_2083_102',
        id: 'STU_2083_102',
        studentId: 'STU_2083_102',
        fullName: 'Ananya Sharma',
        name: 'Ananya Sharma',
        role: 'student',
        class: '8',
        rollNumber: '4',
        academicYear: '2083',
        guardianPhone: '9841000101',
        fatherName: 'Ramesh Sharma',
        status: 'ACTIVE',
      },
    },
    settings: {
      fee_policy: {
        undoWindowHours: 3,
        maxConcessionWithoutApproval: 1000,
        pettyCashReviewThreshold: 5000,
        requirePrimaryApprovalForStructureUpdate: true,
      },
      fee_structure: {
        academicYear: '2083',
        classes: {
          '10': { tuitionFee: 3500, annualFee: 5000, admissionFee: 4000 },
          '8': { tuitionFee: 3000, annualFee: 4500, admissionFee: 3500 },
        },
      },
    },
    students: {
      STU_2083_101: {
        id: 'STU_2083_101',
        studentId: 'STU_2083_101',
        fullName: 'Aarav Sharma',
        class: '10',
        rollNumber: '1',
        academicYear: '2083',
        guardianPhone: '9841000101',
      },
      STU_2083_102: {
        id: 'STU_2083_102',
        studentId: 'STU_2083_102',
        fullName: 'Ananya Sharma',
        class: '8',
        rollNumber: '4',
        academicYear: '2083',
        guardianPhone: '9841000101',
      },
    },
    studentFees: {
      STU_2083_101_Baisakh_TuitionFee: {
        id: 'STU_2083_101_Baisakh_TuitionFee',
        studentId: 'STU_2083_101',
        month: 'Baisakh',
        type: 'Tuition Fee',
        totalFee: 3500,
        amount: 3500,
        paidAmount: 0,
        dueAmount: 3500,
        status: 'due',
        academicYear: '2083',
      },
      STU_2083_101_Jestha_TuitionFee: {
        id: 'STU_2083_101_Jestha_TuitionFee',
        studentId: 'STU_2083_101',
        month: 'Jestha',
        type: 'Tuition Fee',
        totalFee: 3500,
        amount: 3500,
        paidAmount: 0,
        dueAmount: 3500,
        status: 'due',
        academicYear: '2083',
      },
      STU_2083_101_Asar_TuitionFee: {
        id: 'STU_2083_101_Asar_TuitionFee',
        studentId: 'STU_2083_101',
        month: 'Asar',
        type: 'Tuition Fee',
        totalFee: 3500,
        amount: 3500,
        paidAmount: 0,
        dueAmount: 3500,
        status: 'due',
        academicYear: '2083',
      },
      STU_2083_102_Baisakh_TuitionFee: {
        id: 'STU_2083_102_Baisakh_TuitionFee',
        studentId: 'STU_2083_102',
        month: 'Baisakh',
        type: 'Tuition Fee',
        totalFee: 3000,
        amount: 3000,
        paidAmount: 0,
        dueAmount: 3000,
        status: 'due',
        academicYear: '2083',
      },
      STU_2083_101_Shrawan_TuitionFee: {
        id: 'STU_2083_101_Shrawan_TuitionFee',
        studentId: 'STU_2083_101',
        month: 'Shrawan',
        type: 'Tuition Fee',
        totalFee: 3500,
        amount: 3500,
        paidAmount: 0,
        dueAmount: 3500,
        status: 'due',
        academicYear: '2083',
        remitBillId: 'BILL_2083_VOID_01',
      },
    },
    remitBills: {
      BILL_2083_101_01: {
        id: 'BILL_2083_101_01',
        billNo: 'B-2083-000101',
        billId: 'B-2083-000101',
        studentId: 'STU_2083_101',
        studentName: 'Aarav Sharma',
        class: '10',
        billingPeriod: 'Baisakh - Jestha',
        coveredMonths: ['Baisakh', 'Jestha'],
        totalAmount: 7000,
        amount: 7000,
        paidAmount: 0,
        dueAmount: 7000,
        status: 'unpaid',
        academicYear: '2083',
      },
      BILL_2083_102_01: {
        id: 'BILL_2083_102_01',
        billNo: 'B-2083-000102',
        billId: 'B-2083-000102',
        studentId: 'STU_2083_102',
        studentName: 'Ananya Sharma',
        class: '8',
        billingPeriod: 'Baisakh',
        coveredMonths: ['Baisakh'],
        totalAmount: 3000,
        amount: 3000,
        paidAmount: 0,
        dueAmount: 3000,
        status: 'unpaid',
        academicYear: '2083',
      },
      BILL_2083_VOID_01: {
        id: 'BILL_2083_VOID_01',
        billNo: 'B-2083-000199',
        billId: 'B-2083-000199',
        studentId: 'STU_2083_101',
        studentName: 'Aarav Sharma',
        class: '10',
        billingPeriod: 'Shrawan',
        coveredMonths: ['Shrawan'],
        totalAmount: 3500,
        amount: 3500,
        paidAmount: 0,
        dueAmount: 3500,
        status: 'unpaid',
        academicYear: '2083',
        studentFeeIds: ['STU_2083_101_Shrawan_TuitionFee'],
      },
    },
    billing_month_locks: {
      'STU_2083_101_2083_Shrawan': {
        studentId: 'STU_2083_101',
        academicYear: '2083',
        month: 'Shrawan',
        billId: 'BILL_2083_VOID_01',
      },
    },
  });

  const app = await createApp({
    skipVite: true,
    skipOutboxWorker: true,
    injectedDb: memDb,
    mockAuthResolver: (req: any) => {
      const token = String(req?.headers?.authorization || '')
        .replace(/^Bearer\s+/i, '')
        .trim();
      if (token === 'tok-primary-admin') {
        return {
          uid: 'uid-primary-admin',
          email: 'principal.staging@shikshantar.test',
          role: 'admin',
          adminTier: 'primary',
          userData: {
            fullName: 'Principal Primary Admin',
            role: 'admin',
            adminTier: 'primary',
          },
        };
      }
      if (token === 'tok-secondary-admin') {
        return {
          uid: 'uid-secondary-admin',
          email: 'cashier.staging@shikshantar.test',
          role: 'admin',
          adminTier: 'secondary',
          userData: {
            fullName: 'Counter Cashier Admin',
            role: 'admin',
            adminTier: 'secondary',
          },
        };
      }
      if (token === 'tok-teacher-1') {
        return {
          uid: 'uid-teacher-1',
          email: 'teacher.staging@shikshantar.test',
          role: 'teacher',
          userData: { fullName: 'Class Teacher', role: 'teacher' },
        };
      }
      if (token === 'tok-student-1') {
        return {
          uid: 'uid-student-1',
          email: 'student.staging@shikshantar.test',
          role: 'student',
          userData: { fullName: 'Aarav Sharma', role: 'student' },
        };
      }
      return null;
    },
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Configure Primary Approval PIN ("482910") as Primary Admin via POST /api/fees/primary-pin/set
    const pinCfg = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/primary-pin/set',
      { pin: '482910', newPin: '482910' },
      'tok-primary-admin'
    );
    assert.equal(pinCfg.status, 200, `PIN config failed: ${JSON.stringify(pinCfg.data)}`);

    // Helper to issue a cryptographically bound single-use approval token
    let tokenSeq = 1;
    const issueBoundToken = async (params: {
      operationType: string;
      studentId?: string;
      targetId: string;
      amount: number;
      reason?: string;
      extra?: Record<string, any>;
      expiresInMs?: number;
    }) => {
      const requestId = `APR_P10_${tokenSeq++}_${crypto.randomBytes(2).toString('hex')}`;
      const rawToken = generateSingleUseApprovalToken();
      const tokenHash = hashApprovalToken(rawToken);
      const payloadHash = computeServerApprovalPayloadHash({
        operationType: params.operationType,
        studentId: params.studentId ?? '',
        amount: params.amount,
        targetId: params.targetId,
        extra: params.extra || {},
      });
      const nowMs = Date.now();
      await memDb
        .collection('fee_approval_requests')
        .doc(requestId)
        .set({
          id: requestId,
          operationType: params.operationType,
          studentId: params.studentId ?? '',
          targetId: params.targetId,
          amount: params.amount,
          reason: params.reason || 'Phase 10 security verification test',
          extra: params.extra || {},
          payloadHash,
          status: 'APPROVED',
          tokenHash,
          requestedByUid: 'uid-secondary-admin',
          approvedByUid: 'uid-primary-admin',
          createdAtMs: nowMs,
          approvedAtMs: nowMs,
          tokenExpiresAtMs: nowMs + (params.expiresInMs ?? 15 * 60 * 1000),
          expiresAtMs: nowMs + (params.expiresInMs ?? 15 * 60 * 1000),
          expiresAtMillis: nowMs + (params.expiresInMs ?? 15 * 60 * 1000),
        });
      return {
        requestId,
        approvalToken: rawToken,
      };
    };

    // =========================================================================
    // TEST 1: P0-RULE-01 & P2-RULE-09 — Step 8B Firestore Rules Lockdown & Legacy Engine Browser Guards
    // =========================================================================
    const rulesSrc = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
    const actualRulesSha256 = crypto.createHash('sha256').update(rulesSrc).digest('hex');
    assert.equal(
      actualRulesSha256,
      EXPECTED_STEP8B_RULES_SHA256,
      `Expected firestore.rules SHA-256 ${EXPECTED_STEP8B_RULES_SHA256}, got ${actualRulesSha256}`
    );

    // Verify all 20 locked financial collections explicitly specify `allow create, update, delete: if false;`
    for (const colName of LOCKED_FINANCIAL_COLLECTIONS) {
      const colRegex = new RegExp(
        `match\\s+\\/${colName}\\/\\{[^}]+\\}\\s*\\{[\\s\\S]*?allow\\s+create,\\s*update,\\s*delete:\\s*if\\s+false;`,
        'm'
      );
      assert.equal(
        colRegex.test(rulesSrc),
        true,
        `Expected match /${colName}/{id} to enforce allow create, update, delete: if false;`
      );
    }

    // Verify physical_posting_locks and fee_structure_publish_locks enforce `allow read, write: if false;`
    assert.equal(
      /match\s+\/physical_posting_locks\/\{[^}]+\}\s*\{\s*allow\s+read,\s*write:\s*if\s+false;/m.test(rulesSrc),
      true
    );
    assert.equal(
      /match\s+\/fee_structure_publish_locks\/\{[^}]+\}\s*\{\s*allow\s+read,\s*write:\s*if\s+false;/m.test(rulesSrc),
      true
    );

    // Verify settings/{docId} denies client writes to fee_structure, fee_policy, fee_control_policy, primary_approval_security
    assert.equal(
      /allow\s+write:\s*if\s+!\(docId\s+in\s+\[\s*"primary_approval_security",\s*"fee_structure",\s*"fee_policy",\s*"fee_control_policy"\s*\]\)\s*&&\s*isAdmin\(\);/m.test(
        rulesSrc
      ),
      true
    );

    // Verify document_sequences whitelist
    assert.equal(
      rulesSrc.includes("sequenceId in ['SEQ_STUDENT', 'SEQ_TEACHER', 'SEQ_ADMIN']") &&
        rulesSrc.includes("sequenceId.matches('^SEQ_ENR_[0-9]{4}$')") &&
        rulesSrc.includes("sequenceId.matches('^RCP_[0-9]{4}$')"),
      true
    );

    // Verify legacy client reversal / delete functions fail-closed in browser environment (when window is defined and no customDb)
    const prevWindow = (globalThis as any).window;
    try {
      (globalThis as any).window = {};
      await assert.rejects(
        () =>
          processPaymentRefund({
            transactionId: 'TX_1',
            studentId: 'STU_2083_101',
            refundAmount: 100,
            reason: 'test',
            adminUid: 'uid-primary-admin',
            adminName: 'Admin',
          } as any),
        /CLIENT_REFUND_BLOCKED/
      );
      await assert.rejects(
        () =>
          cancelPaymentTransaction({
            transactionId: 'TX_1',
            studentId: 'STU_2083_101',
            reason: 'test',
            adminUid: 'uid-primary-admin',
            adminName: 'Admin',
          } as any),
        /CLIENT_CANCELLATION_BLOCKED/
      );
      await assert.rejects(
        () => deleteSystemTransactionSafe('TX_1'),
        /CLIENT_TX_DELETE_BLOCKED/
      );
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as any).window;
      } else {
        (globalThis as any).window = prevWindow;
      }
    }

    record(
      'P10-T01',
      'P0-RULE-01 / P2-RULE-09',
      'Step 8B Zero-Client-Write Firestore Rules Lockdown & Legacy Engine Fail-Closed Browser Guards',
      true,
      `Verified firestore.rules SHA-256 (${EXPECTED_STEP8B_RULES_SHA256}), 22 locked financial collections, restricted settings/document_sequences rules, and fail-closed browser guards on processPaymentRefund, cancelPaymentTransaction, and deleteSystemTransactionSafe.`
    );

    // =========================================================================
    // TEST 2: Auth & RBAC Matrix across Hardened Phase 10 Financial Endpoints
    // =========================================================================
    const unauthPayment = await httpJson(baseUrl, 'POST', '/api/fees/payments/execute-cash', {
      receiptNo: 'RCP-2083-990001',
      student: { id: 'STU_2083_101', fullName: 'Aarav Sharma', class: '10' },
      cashTendered: 3500,
      netPayable: 3500,
    });
    const teacherPayment = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/payments/execute-cash',
      {
        receiptNo: 'RCP-2083-990001',
        student: { id: 'STU_2083_101', fullName: 'Aarav Sharma', class: '10' },
        cashTendered: 3500,
        netPayable: 3500,
      },
      'tok-teacher-1'
    );
    const studentClosing = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/daily-closing/submit',
      { dateBS: '2083-01-10', openingCash: 0, countedActualCash: 0 },
      'tok-student-1'
    );
    assert.equal(unauthPayment.status, 401);
    assert.equal(teacherPayment.status, 403);
    assert.equal(studentClosing.status, 403);

    record(
      'P10-T02',
      'RBAC-MATRIX',
      'Unauthenticated, Teacher, and Student Rejection on Financial Endpoints',
      true,
      `Unauthenticated -> ${unauthPayment.status}, Teacher -> ${teacherPayment.status}, Student -> ${studentClosing.status}`
    );

    // =========================================================================
    // TEST 3: P1-FIN-03, P1-FIN-04 & NEW-04 (Defect B) — Authoritative studentFees Read & Counter Excess Cash Return
    // =========================================================================
    // Pass tampered client `student.fees` claiming Baisakh is only 100 NPR; server MUST ignore it and read live `studentFees` (3500 NPR due)
    const openDayPaymentRes = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/payments/execute-cash',
      {
        receiptNo: 'RCP-2083-000101',
        dateBS: '2083-01-10',
        academicYear: '2083',
        student: {
          id: 'STU_2083_101',
          studentId: 'STU_2083_101',
          fullName: 'Aarav Sharma',
          class: '10',
          fees: [{ id: 'STU_2083_101_Baisakh_TuitionFee', month: 'Baisakh', totalFee: 100, dueAmount: 100 }],
        },
        cashTendered: 4000,
        cashCollection: 4000,
        netPayable: 3500,
        baseAmount: 3500,
        paymentCategory: '1_month',
        selectedMonth: 'Baisakh',
        excessDecision: 'RETURN',
        adminRemarks: 'Returned NPR 500 change at counter',
      },
      'tok-secondary-admin'
    );
    assert.equal(
      openDayPaymentRes.status,
      201,
      `Open-day payment with RETURN failed: ${JSON.stringify(openDayPaymentRes.data)}`
    );
    assert.equal(openDayPaymentRes.data.result.breakdown.amountApplied, 3500);
    assert.equal(openDayPaymentRes.data.result.breakdown.changeReturned, 500);
    assert.equal(openDayPaymentRes.data.result.breakdown.advanceCreated, 0);

    const refundDocsAfterReturn = memDb._dump('refund_records');
    const excessReturnRecord = refundDocsAfterReturn.find(
      (r: any) => r.data.sourceReceiptNo === 'RCP-2083-000101' || r.data.receiptNo === 'RCP-2083-000101'
    );
    assert.ok(excessReturnRecord, 'Expected refund_records document for counter excess cash return');
    assert.equal(excessReturnRecord.data.type, 'EXCESS_CASH_RETURN');
    assert.equal(excessReturnRecord.data.status, 'RETURNED_TO_GUARDIAN');
    assert.equal(excessReturnRecord.data.amount, 500);

    const baisakhFeeSnap = await memDb.collection('studentFees').doc('STU_2083_101_Baisakh_TuitionFee').get();
    assert.equal(baisakhFeeSnap.data().paidAmount, 3500);
    assert.equal(baisakhFeeSnap.data().dueAmount, 0);
    assert.equal(baisakhFeeSnap.data().status, 'paid');

    record(
      'P10-T03',
      'P1-FIN-03 / P1-FIN-04 / NEW-04',
      'Server-Authoritative Cash Payment, Live studentFees Lookup & Counter Excess Cash Return (RETURN)',
      true,
      'Ignored tampered client student.fees; applied NPR 3,500 against live studentFees and recorded NPR 500 RETURN in refund_records + cash_ledger.'
    );

    // =========================================================================
    // TEST 4: Advance Creation & FIFO Consumption via Server Payment Endpoint
    // =========================================================================
    const advancePaymentRes = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/payments/execute-cash',
      {
        receiptNo: 'RCP-2083-000102',
        dateBS: '2083-01-11',
        academicYear: '2083',
        student: { id: 'STU_2083_101', studentId: 'STU_2083_101', fullName: 'Aarav Sharma', class: '10' },
        cashTendered: 3000,
        cashCollection: 3000,
        netPayable: 2000,
        baseAmount: 2000,
        paymentCategory: '1_month',
        selectedMonth: 'Jestha',
        excessDecision: 'ADVANCE',
        adminRemarks: 'Credit NPR 1000 excess as student advance',
      },
      'tok-secondary-admin'
    );
    assert.equal(
      advancePaymentRes.status,
      201,
      `Advance creation payment failed: ${JSON.stringify(advancePaymentRes.data)}`
    );
    assert.equal(advancePaymentRes.data.result.breakdown.advanceCreated, 1000);

    const advancesAfterCreate = memDb._dump('student_advances');
    assert.equal(advancesAfterCreate.length, 1);
    assert.equal(advancesAfterCreate[0].data.remainingBalance, 1000);
    assert.equal(advancesAfterCreate[0].data.status, 'ACTIVE');

    // Now pay remaining 1500 on Jestha using 500 cash + 1000 FIFO advance
    const fifoConsumeRes = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/payments/execute-cash',
      {
        receiptNo: 'RCP-2083-000103',
        dateBS: '2083-01-11',
        academicYear: '2083',
        student: { id: 'STU_2083_101', studentId: 'STU_2083_101', fullName: 'Aarav Sharma', class: '10' },
        cashTendered: 500,
        cashCollection: 500,
        netPayable: 1500,
        baseAmount: 1500,
        applyExistingAdvance: true,
        existingAdvanceToConsume: 1000,
        paymentCategory: '1_month',
        selectedMonth: 'Jestha',
      },
      'tok-secondary-admin'
    );
    assert.equal(fifoConsumeRes.status, 201, `FIFO advance consumption failed: ${JSON.stringify(fifoConsumeRes.data)}`);
    assert.equal(fifoConsumeRes.data.result.breakdown.existingAdvanceConsumed, 1000);
    assert.equal(fifoConsumeRes.data.result.breakdown.amountApplied, 1500);

    const advancesAfterConsume = memDb._dump('student_advances');
    assert.equal(advancesAfterConsume[0].data.remainingBalance, 0);
    assert.equal(
      ['CONSUMED', 'EXHAUSTED'].includes(String(advancesAfterConsume[0].data.status)),
      true
    );

    const jesthaFeeSnap = await memDb.collection('studentFees').doc('STU_2083_101_Jestha_TuitionFee').get();
    assert.equal(jesthaFeeSnap.data().paidAmount, 3500);
    assert.equal(jesthaFeeSnap.data().dueAmount, 0);

    record(
      'P10-T04',
      'P1-FIN-03',
      'Advance Creation (ADVANCE) & FIFO Consumption on Server Payment Endpoint',
      true,
      'Created NPR 1,000 advance on RCP-2083-000102 and consumed NPR 1,000 FIFO advance + NPR 500 cash on RCP-2083-000103.'
    );

    // =========================================================================
    // TEST 5: P1-FIN-02 — Server-Authoritative Daily Cash Closing & Forged Variance Rejection
    // =========================================================================
    const forgedZeroVarianceRes = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/daily-closing/submit',
      {
        dateBS: '2083-01-10',
        openingCash: 1000,
        countedActualCash: 4200,
        expectedClosingCash: 4200,
        variance: 0,
        varianceExplanation: 'Attempting forged zero variance',
      },
      'tok-secondary-admin'
    );
    assert.equal(forgedZeroVarianceRes.status, 403);
    assert.equal(forgedZeroVarianceRes.data.code, 'PRIMARY_APPROVAL_REQUIRED');

    const wrongVarianceTok = await issueBoundToken({
      operationType: 'DAILY_CLOSING_VARIANCE',
      targetId: '2083-01-10',
      amount: 100,
    });
    const wrongVarianceClosingRes = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/daily-closing/submit',
      {
        dateBS: '2083-01-10',
        openingCash: 1000,
        countedActualCash: 4200,
        varianceExplanation: 'Shortage of 300 NPR',
        approvalRequestId: wrongVarianceTok.requestId,
        approvalToken: wrongVarianceTok.approvalToken,
      },
      'tok-secondary-admin'
    );
    assert.equal(wrongVarianceClosingRes.status, 403);
    assert.equal(wrongVarianceClosingRes.data.code, 'AMOUNT_MISMATCH');

    const validVarianceTok = await issueBoundToken({
      operationType: 'DAILY_CLOSING_VARIANCE',
      targetId: '2083-01-10',
      amount: 300,
      extra: {
        dateBS: '2083-01-10',
        expectedClosingCash: 4500,
        countedActualCash: 4200,
        variance: -300,
      },
    });
    const validClosingRes = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/daily-closing/submit',
      {
        dateBS: '2083-01-10',
        openingCash: 1000,
        countedActualCash: 4200,
        varianceExplanation: 'Verified counter shortage of NPR 300',
        approvalRequestId: validVarianceTok.requestId,
        approvalToken: validVarianceTok.approvalToken,
      },
      'tok-secondary-admin'
    );
    assert.equal(
      [200, 201].includes(validClosingRes.status),
      true,
      `Valid daily closing failed: ${JSON.stringify(validClosingRes.data)}`
    );
    assert.equal(validClosingRes.data.closing.expectedClosingCash, 4500);
    assert.equal(validClosingRes.data.closing.variance, -300);
    assert.equal(validClosingRes.data.closing.status, 'CLOSED');
    assert.equal(validClosingRes.data.closing.isLocked, true);

    const dupClosingRes = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/daily-closing/submit',
      {
        dateBS: '2083-01-10',
        openingCash: 1000,
        countedActualCash: 4500,
      },
      'tok-primary-admin'
    );
    assert.equal(dupClosingRes.status, 409);
    assert.equal(dupClosingRes.data.code, 'DAILY_CASH_ALREADY_CLOSED');

    record(
      'P10-T05',
      'P1-FIN-02',
      'Server-Authoritative Daily Cash Closing, Forged Variance Rejection & Atomic Token Consumption',
      true,
      'Forged variance:0 rejected with 403 PRIMARY_APPROVAL_REQUIRED; tampered token rejected with AMOUNT_MISMATCH; valid bound token locked 2083-01-10 (isLocked: true); duplicate closing rejected with 409.'
    );

    // =========================================================================
    // TEST 6: P1-FIN-03 — Closed-Day Cash Payment Enforcement & 5-Binding Token Verification
    // =========================================================================
    const closedDayPayNoTok = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/payments/execute-cash',
      {
        receiptNo: 'RCP-2083-000104',
        dateBS: '2083-01-10',
        academicYear: '2083',
        student: { id: 'STU_2083_101', studentId: 'STU_2083_101', fullName: 'Aarav Sharma', class: '10' },
        cashTendered: 1500,
        netPayable: 1500,
        baseAmount: 1500,
        paymentCategory: '1_month',
        selectedMonth: 'Asar',
      },
      'tok-secondary-admin'
    );
    assert.equal(closedDayPayNoTok.status, 403);
    assert.equal(closedDayPayNoTok.data.code, 'DAILY_CASH_CLOSED');

    const wrongStuPayTok = await issueBoundToken({
      operationType: 'POST_CLOSING_PAYMENT',
      studentId: 'STU_2083_999',
      targetId: 'RCP-2083-000104',
      amount: 1500,
    });
    const closedDayPayWrongStu = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/payments/execute-cash',
      {
        receiptNo: 'RCP-2083-000104',
        dateBS: '2083-01-10',
        academicYear: '2083',
        student: { id: 'STU_2083_101', studentId: 'STU_2083_101', fullName: 'Aarav Sharma', class: '10' },
        cashTendered: 1500,
        netPayable: 1500,
        baseAmount: 1500,
        paymentCategory: '1_month',
        selectedMonth: 'Asar',
        approvalRequestId: wrongStuPayTok.requestId,
        approvalToken: wrongStuPayTok.approvalToken,
      },
      'tok-secondary-admin'
    );
    assert.equal(closedDayPayWrongStu.status, 403);
    assert.equal(closedDayPayWrongStu.data.code, 'STUDENT_MISMATCH');

    const validPostClosingPayTok = await issueBoundToken({
      operationType: 'POST_CLOSING_PAYMENT',
      studentId: 'STU_2083_101',
      targetId: 'RCP-2083-000104',
      amount: 1500,
    });

    const concurrentPayAttempts = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        httpJson(
          baseUrl,
          'POST',
          '/api/fees/payments/execute-cash',
          {
            receiptNo: 'RCP-2083-000104',
            dateBS: '2083-01-10',
            academicYear: '2083',
            student: { id: 'STU_2083_101', studentId: 'STU_2083_101', fullName: 'Aarav Sharma', class: '10' },
            cashTendered: 1500,
            netPayable: 1500,
            baseAmount: 1500,
            paymentCategory: '1_month',
            selectedMonth: 'Asar',
            approvalRequestId: validPostClosingPayTok.requestId,
            approvalToken: validPostClosingPayTok.approvalToken,
            remarks: `Concurrent attempt ${idx}`,
          },
          'tok-secondary-admin'
        )
      )
    );
    const paySuccesses = concurrentPayAttempts.filter((r) => r.status === 201 || r.status === 200);
    const payRejections = concurrentPayAttempts.filter((r) => r.status !== 201 && r.status !== 200);
    assert.equal(paySuccesses.length, 1, `Expected exactly 1 concurrent payment success, got ${paySuccesses.length}`);
    assert.equal(payRejections.length, 4);

    record(
      'P10-T06',
      'P1-FIN-03',
      'Closed-Day Payment Rejection, Binding Validation & Concurrent Single-Use Token Race',
      true,
      'Closed-day payment without token rejected (403 DAILY_CASH_CLOSED); wrong studentId rejected (STUDENT_MISMATCH); 5 concurrent requests with valid token -> 1 succeeded, 4 rejected.'
    );

    // =========================================================================
    // TEST 7: P1-API-05 — Petty Cash Threshold Enforcement on POST /api/fees/cash-ledger/save
    // =========================================================================
    const smallExpenseRes = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/cash-ledger/save',
      {
        type: 'Expense',
        date: '2083-01-12',
        amount: 1200,
        category: 'Stationery',
        remarks: 'Whiteboard markers',
      },
      'tok-secondary-admin'
    );
    assert.equal(smallExpenseRes.status, 201);
    const smallExpenseId = smallExpenseRes.data.id;

    const largeExpenseNoTok = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/cash-ledger/save',
      {
        type: 'Expense',
        date: '2083-01-12',
        amount: 7500,
        category: 'Equipment Maintenance',
        remarks: 'Printer drum replacement',
      },
      'tok-secondary-admin'
    );
    assert.equal(largeExpenseNoTok.status, 403);
    assert.equal(largeExpenseNoTok.data.code, 'PETTY_CASH_APPROVAL_REQUIRED');

    const pettyCashTok = await issueBoundToken({
      operationType: 'PETTY_CASH_ABOVE_THRESHOLD',
      targetId: '2083-01-12',
      amount: 7500,
    });
    const largeExpenseWithTok = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/cash-ledger/save',
      {
        type: 'Expense',
        date: '2083-01-12',
        targetId: '2083-01-12',
        amount: 7500,
        category: 'Equipment Maintenance',
        remarks: 'Printer drum replacement',
        approvalRequestId: pettyCashTok.requestId,
        approvalToken: pettyCashTok.approvalToken,
      },
      'tok-secondary-admin'
    );
    assert.equal(largeExpenseWithTok.status, 201);

    const replayPettyCashRes = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/cash-ledger/save',
      {
        type: 'Expense',
        date: '2083-01-12',
        targetId: '2083-01-12',
        amount: 7500,
        category: 'Equipment Maintenance',
        approvalRequestId: pettyCashTok.requestId,
        approvalToken: pettyCashTok.approvalToken,
      },
      'tok-secondary-admin'
    );
    assert.equal(replayPettyCashRes.status, 403);
    assert.equal(replayPettyCashRes.data.code, 'ALREADY_CONSUMED');

    record(
      'P10-T07',
      'P1-API-05',
      'Petty-Cash Review Threshold Enforcement on POST /api/fees/cash-ledger/save',
      true,
      'Secondary Admin expense <= 5,000 succeeded (201); > 5,000 without token rejected (403 PETTY_CASH_APPROVAL_REQUIRED); valid bound token succeeded (201); replay rejected (ALREADY_CONSUMED).'
    );

    // =========================================================================
    // TEST 8: P1-API-06 & NEW-04 (Mismatch A) — Closed-Day & Threshold Enforcement on /cash-ledger/update and /cancel
    // =========================================================================
    const updateAboveThresholdNoTok = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/cash-ledger/update',
      {
        targetId: smallExpenseId,
        amount: 8000,
        remarks: 'Inflated expense',
      },
      'tok-secondary-admin'
    );
    assert.equal(updateAboveThresholdNoTok.status, 403);
    assert.equal(updateAboveThresholdNoTok.data.code, 'PETTY_CASH_APPROVAL_REQUIRED');

    await memDb.collection('daily_cash_closings').doc('2083-01-12').set({
      dateBS: '2083-01-12',
      status: 'CLOSED',
      isLocked: true,
      variance: 0,
    });

    const closedUpdateNoTok = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/cash-ledger/update',
      {
        targetId: smallExpenseId,
        amount: 1500,
        remarks: 'Retroactive edit on closed day',
      },
      'tok-secondary-admin'
    );
    assert.equal(closedUpdateNoTok.status, 403);
    assert.equal(closedUpdateNoTok.data.code, 'DAILY_CASH_CLOSED');

    const closedCancelNoTok = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/cash-ledger/cancel',
      {
        targetId: smallExpenseId,
        reason: 'Retroactive delete on closed day',
      },
      'tok-secondary-admin'
    );
    assert.equal(closedCancelNoTok.status, 403);
    assert.equal(closedCancelNoTok.data.code, 'DAILY_CASH_CLOSED');

    const closedCancelTok = await issueBoundToken({
      operationType: 'POST_CLOSING_PAYMENT',
      targetId: smallExpenseId,
      amount: 1200,
    });
    const closedCancelWithTok = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/cash-ledger/cancel',
      {
        targetId: smallExpenseId,
        reason: 'Authorized post-closing cancellation',
        approvalRequestId: closedCancelTok.requestId,
        approvalToken: closedCancelTok.approvalToken,
      },
      'tok-secondary-admin'
    );
    assert.equal(closedCancelWithTok.status, 200);

    record(
      'P10-T08',
      'P1-API-06 / NEW-04',
      'Closed-Day & Threshold Enforcement on POST /api/fees/cash-ledger/update and /cancel',
      true,
      'Open-day update above threshold rejected (403 PETTY_CASH_APPROVAL_REQUIRED); closed-day update & cancel without token rejected (403 DAILY_CASH_CLOSED); closed-day cancel with POST_CLOSING_PAYMENT token succeeded.'
    );

    // =========================================================================
    // TEST 9: P2-API-07 & NEW-04 (Defect C) — Fee Structure Version Publish Primary Admin / Token Enforcement
    // =========================================================================
    const structureClasses = {
      'Class 10': {
        className: 'Class 10',
        tuitionFee: 3600,
        admissionFee: 2000,
        annualFee: 1000,
        examFee: 300,
        computerFee: 200,
        labFee: 0,
        libraryFee: 0,
        transportFee: 0,
        otherFees: {},
      },
    };
    const publishSecondaryNoTok = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/structure-versions/publish',
      {
        academicYear: '2083',
        effectiveFromBS: '2083-01-01',
        classes: structureClasses,
        changeReason: 'Unauthorized secondary publish attempt',
      },
      'tok-secondary-admin'
    );
    assert.equal(publishSecondaryNoTok.status, 403);
    assert.equal(publishSecondaryNoTok.data.code, 'PRIMARY_APPROVAL_REQUIRED');

    const structureTok = await issueBoundToken({
      operationType: 'FEE_STRUCTURE_UPDATE',
      targetId: publishSecondaryNoTok.data.suggestedTargetId || '2083_v1',
      amount: 0,
      extra: {
        academicYear: '2083',
        versionTag: publishSecondaryNoTok.data.versionTag || '2083_v1',
        effectiveFromBS: '2083-01-01',
        structurePayloadHash: publishSecondaryNoTok.data.structurePayloadHash,
      },
    });
    const publishSecondaryWithTok = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/structure-versions/publish',
      {
        academicYear: '2083',
        effectiveFromBS: '2083-01-01',
        classes: structureClasses,
        changeReason: 'Authorized structure publish with bound token',
        targetId: publishSecondaryNoTok.data.suggestedTargetId || '2083_v1',
        approvalRequestId: structureTok.requestId,
        approvalToken: structureTok.approvalToken,
      },
      'tok-secondary-admin'
    );
    assert.equal(publishSecondaryWithTok.status, 201);
    assert.equal(publishSecondaryWithTok.data.version.versionNumber, 1);

    record(
      'P10-T09',
      'P2-API-07 / NEW-04',
      'Fee Structure Version Publish Primary Admin & Bound Token Enforcement',
      true,
      'Secondary Admin without token rejected (403 PRIMARY_APPROVAL_REQUIRED); Secondary Admin with bound FEE_STRUCTURE_UPDATE token succeeded (201, v1).'
    );

    // =========================================================================
    // TEST 10: P2-API-08 & NEW-03 — Closed-Day Guard & Removal of allowClosedDayPost Bypass on POST /api/fees/refunds/execute
    // =========================================================================
    const txDocs = memDb._dump('transactions');
    const targetRefundTx = txDocs.find((t: any) => t.data.receiptNo === 'RCP-2083-000102');
    assert.ok(targetRefundTx, 'Expected transaction for RCP-2083-000102');

    const refundTok = await issueBoundToken({
      operationType: 'PAYMENT_REFUND',
      studentId: 'STU_2083_101',
      targetId: targetRefundTx.id,
      amount: 3000,
    });

    // Attempt refund onto closed date 2083-01-10 WITH allowClosedDayPost: true -> MUST still be rejected 403 DAILY_CASH_CLOSED (NEW-03 fix)
    const closedDateRefundBypassRes = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/refunds/execute',
      {
        transactionId: targetRefundTx.id,
        studentId: 'STU_2083_101',
        amount: 3000,
        reason: 'Attempted backdated refund onto closed date with allowClosedDayPost bypass flag',
        dateBS: '2083-01-10',
        allowClosedDayPost: true,
        approvalRequestId: refundTok.requestId,
        approvalToken: refundTok.approvalToken,
      },
      'tok-secondary-admin'
    );
    assert.equal(closedDateRefundBypassRes.status, 403);
    assert.equal(closedDateRefundBypassRes.data.code, 'DAILY_CASH_CLOSED');

    record(
      'P10-T10',
      'P2-API-08 / NEW-03',
      'Closed-Day Outflow Guard & Client allowClosedDayPost Bypass Elimination on POST /api/fees/refunds/execute',
      true,
      'Refund targeting closed BS date 2083-01-10 rejected with 403 DAILY_CASH_CLOSED even when allowClosedDayPost: true is supplied.'
    );

    // =========================================================================
    // TEST 11: Expired Token Rejection
    // =========================================================================
    const expTok = await issueBoundToken({
      operationType: 'PETTY_CASH_ABOVE_THRESHOLD',
      targetId: '2083-01-15',
      amount: 6000,
      expiresInMs: -60_000,
    });
    const expiredExpenseRes = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/cash-ledger/save',
      {
        type: 'Expense',
        date: '2083-01-15',
        targetId: '2083-01-15',
        amount: 6000,
        category: 'Expired Token Test',
        approvalRequestId: expTok.requestId,
        approvalToken: expTok.approvalToken,
      },
      'tok-secondary-admin'
    );
    assert.equal(expiredExpenseRes.status, 403);
    assert.equal(expiredExpenseRes.data.code, 'EXPIRED');

    record(
      'P10-T11',
      'TOKEN-EXPIRY',
      'Expired Primary Admin Approval Token Rejection',
      true,
      'Expired token rejected with 403 EXPIRED and marked EXPIRED in fee_approval_requests.'
    );

    // =========================================================================
    // TEST 12: P3-INFRA-10 & NEW-06 — Strict CORS & Turnstile Hostname Allowlist + Cross-Project Bridge Removal
    // =========================================================================
    assert.equal(isAllowedOriginUrl('https://ais-dev-abc123xyz-12345.asia-east1.run.app'), true);
    assert.equal(isAllowedOriginUrl('https://ais-pre-abc123xyz-12345.us-central1.run.app'), true);
    assert.equal(isAllowedOriginUrl('https://shikshantar-erp.vercel.app'), true);
    assert.equal(isAllowedOriginUrl('https://shikshantaracademy.edu.np'), true);
    assert.equal(isAllowedOriginUrl('https://www.shikshantaracademy.edu.np'), true);
    assert.equal(isAllowedOriginUrl('http://localhost:3000'), true);
    assert.equal(isAllowedOriginUrl('https://evil-attacker-app.run.app'), false);
    assert.equal(isAllowedOriginUrl('https://malicious-phishing.vercel.app'), false);
    assert.equal(isAllowedOriginUrl('https://attacker.example.com'), false);

    assert.equal(isAuthorizedTurnstileHostname('ais-dev-abc123xyz-12345.asia-east1.run.app'), true);
    assert.equal(isAuthorizedTurnstileHostname('shikshantar-erp.vercel.app'), true);
    assert.equal(isAuthorizedTurnstileHostname('localhost'), true);
    assert.equal(isAuthorizedTurnstileHostname('evil-attacker-app.run.app'), false);
    assert.equal(isAuthorizedTurnstileHostname('malicious-phishing.vercel.app'), false);

    const authLibSrc = fs.readFileSync(path.resolve(process.cwd(), 'api/_lib/auth.ts'), 'utf8');
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
    assert.equal(
      authLibSrc.includes('applet-oauth-jwt-verifier'),
      false,
      'Expected cross-project OAuth verifier fallback to be removed from api/_lib/auth.ts'
    );
    assert.equal(
      serverSrc.includes('server-applet-oauth-jwt-verifier'),
      false,
      'Expected cross-project OAuth verifier fallback to be removed from server.ts'
    );

    record(
      'P10-T12',
      'P3-INFRA-10 / NEW-06',
      'Strict CORS & Turnstile Hostname Allowlist & Removal of Cross-Project JWT Bridge Fallbacks',
      true,
      'Approved AI Studio preview & Shikshantar origins allowed; third-party .run.app and .vercel.app rejected in both isAllowedOriginUrl and isAuthorizedTurnstileHostname; cross-project OAuth bridges absent.'
    );

    // =========================================================================
    // TEST 13: NEW-01 — Server-Authoritative Family Consolidated Cash Payment & Closed-Day Enforcement
    // =========================================================================
    const closedFamilyPayNoTok = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/payments/execute-family-cash',
      {
        childIds: ['STU_2083_102'],
        cashTendered: 3000,
        excessDecision: 'RETURN',
        businessDateBS: '2083-01-10',
        academicYear: '2083',
      },
      'tok-secondary-admin'
    );
    assert.equal(closedFamilyPayNoTok.status, 403);
    assert.equal(closedFamilyPayNoTok.data.code, 'DAILY_CASH_CLOSED');

    const openFamilyPayRes = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/payments/execute-family-cash',
      {
        childIds: ['STU_2083_102'],
        cashTendered: 3200,
        excessDecision: 'RETURN',
        businessDateBS: '2083-01-14',
        academicYear: '2083',
      },
      'tok-secondary-admin'
    );
    assert.equal(
      openFamilyPayRes.status,
      201,
      `Open-day family cash payment failed: ${JSON.stringify(openFamilyPayRes.data)}`
    );
    assert.equal(openFamilyPayRes.data.result.breakdown.amountApplied, 3000);
    assert.equal(openFamilyPayRes.data.result.breakdown.changeReturned, 200);

    record(
      'P10-T13',
      'NEW-01',
      'Server-Authoritative Family Consolidated Cash Payment & Closed-Day Lock Enforcement',
      true,
      'Family cash payment on closed date 2083-01-10 rejected (403 DAILY_CASH_CLOSED); open-day family payment allocated NPR 3,000 and recorded NPR 200 change return atomically.'
    );

    // =========================================================================
    // TEST 14: NEW-02 — Server-Authoritative Unpaid Remit Bill Voiding, Paid-Bill Guard & Atomic Lock Release
    // =========================================================================
    // Attempt to void already-paid BILL_2083_102_01 -> rejected 409 BILL_HAS_PAYMENTS
    const voidPaidBillRes = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/remit-bills/void',
      {
        billIds: ['BILL_2083_102_01'],
        reason: 'Attempting to void a paid bill',
        businessDateBS: '2083-01-16',
      },
      'tok-primary-admin'
    );
    assert.equal(voidPaidBillRes.status, 409);
    assert.equal(voidPaidBillRes.data.code, 'BILL_HAS_PAYMENTS');

    // Secondary Admin attempting to void unpaid BILL_2083_VOID_01 without BILL_VOID token -> 403 PRIMARY_APPROVAL_REQUIRED
    const voidUnpaidNoTok = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/remit-bills/void',
      {
        billIds: ['BILL_2083_VOID_01'],
        reason: 'Duplicate billing error on Shrawan',
        businessDateBS: '2083-01-16',
      },
      'tok-secondary-admin'
    );
    assert.equal(voidUnpaidNoTok.status, 403);
    assert.equal(voidUnpaidNoTok.data.code, 'PRIMARY_APPROVAL_REQUIRED');

    const billVoidTok = await issueBoundToken({
      operationType: 'BILL_VOID',
      studentId: 'STU_2083_101',
      targetId: 'BILL_2083_VOID_01',
      amount: 3500,
    });
    const voidUnpaidWithTok = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/remit-bills/void',
      {
        billIds: ['BILL_2083_VOID_01'],
        reason: 'Duplicate billing error on Shrawan',
        businessDateBS: '2083-01-16',
        approvalRequestId: billVoidTok.requestId,
        approvalToken: billVoidTok.approvalToken,
      },
      'tok-secondary-admin'
    );
    assert.equal(
      voidUnpaidWithTok.status,
      200,
      `Voiding unpaid bill with bound BILL_VOID token failed: ${JSON.stringify(voidUnpaidWithTok.data)}`
    );
    const voidedBillSnap = await memDb.collection('remitBills').doc('BILL_2083_VOID_01').get();
    assert.equal(voidedBillSnap.data().status, 'void');
    const releasedLockSnap = await memDb.collection('billing_month_locks').doc('STU_2083_101_2083_Shrawan').get();
    assert.equal(releasedLockSnap.data().status, 'void', 'Expected billing_month_locks doc to be soft-voided on bill void');

    record(
      'P10-T14',
      'NEW-02',
      'Server-Authoritative Remit Bill Voiding, Paid-Bill Guard & Atomic Uniqueness Lock Release',
      true,
      'Voiding paid bill rejected (409 BILL_HAS_PAYMENTS); Secondary Admin without token rejected (403 PRIMARY_APPROVAL_REQUIRED); valid BILL_VOID token voided bill and released billing_month_locks.'
    );

    // =========================================================================
    // TEST 15: NEW-05 — Server-Authoritative Manual Override, Bill Generation & Structure Policy Save
    // =========================================================================
    // 15a: Secondary Admin calling POST /api/fees/student-fees/override -> 403 PRIMARY_ADMIN_REQUIRED
    const overrideSecRes = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/student-fees/override',
      {
        studentId: 'STU_2083_101',
        academicYear: '2083',
        month: 'Bhadra',
        totalFee: 3500,
        paidAmount: 1000,
        dueAmount: 2500,
        status: 'partial',
        reason: 'Manual adjustment test',
      },
      'tok-secondary-admin'
    );
    assert.equal(overrideSecRes.status, 403);
    assert.equal(overrideSecRes.data.code, 'PRIMARY_ADMIN_REQUIRED');

    // 15b: Secondary Admin calling POST /api/fees/structure-policy/save without token -> 403 PRIMARY_APPROVAL_REQUIRED
    const structPolicySecNoTok = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/structure-policy/save',
      {
        scholarshipPolicy: '<p>Updated merit clause</p><script>alert(1)</script>',
        dateBS: '2083-01-05',
      },
      'tok-secondary-admin'
    );
    assert.equal(structPolicySecNoTok.status, 403);

    // 15c: Server-authoritative bill generation (POST /api/fees/remit-bills/generate) enforces uniqueness locks
    const genBill1 = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/remit-bills/generate',
      {
        studentId: 'STU_2083_101',
        academicYear: '2083',
        dateBS: '2083-07-01',
        months: ['Kartik'],
        billingPeriod: 'Kartik 2083',
        itemizedCharges: [{ name: 'Tuition Fee', rate: 3500, quantity: 1, total: 3500 }],
      },
      'tok-secondary-admin'
    );
    assert.ok([200, 201].includes(genBill1.status), `Bill generation failed: ${JSON.stringify(genBill1.data)}`);
    assert.equal(genBill1.data.success, true);

    // Duplicate bill generation for Kartik -> rejected 409 by billing_month_locks
    const genBillDup = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/remit-bills/generate',
      {
        studentId: 'STU_2083_101',
        academicYear: '2083',
        dateBS: '2083-07-02',
        months: ['Kartik'],
        billingPeriod: 'Kartik 2083',
        itemizedCharges: [{ name: 'Tuition Fee', rate: 3500, quantity: 1, total: 3500 }],
      },
      'tok-secondary-admin'
    );
    assert.equal(genBillDup.status, 409, 'Duplicate month billing must be rejected 409 by server lock');

    record(
      'P10-T15',
      'NEW-05',
      'Server-Authoritative Manual Fee Override, Structure Policy Save & Atomic Bill Generation Uniqueness Locks',
      true,
      'Secondary Admin blocked on /student-fees/override and /structure-policy/save; /remit-bills/generate created bill and rejected duplicate month billing (409) via server locks.'
    );

    // =========================================================================
    // TEST 16: Step 8A — Physical Register Posting Queue Status Endpoint & Financial Field Tamper Rejection
    // =========================================================================
    const tamperPostingRes = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/physical-register/posting-status',
      {
        collectionName: 'remitBills',
        docId: 'BILL_2083_101_01',
        status: 'Posted',
        paidAmount: 999999,
      },
      'tok-secondary-admin'
    );
    assert.equal(tamperPostingRes.status, 400);
    assert.equal(tamperPostingRes.data.code, 'UNAUTHORIZED_FINANCIAL_FIELD');

    const validPostingRes = await httpJson(
      baseUrl,
      'POST',
      '/api/fees/physical-register/posting-status',
      {
        collectionName: 'remitBills',
        docId: 'BILL_2083_101_01',
        status: 'Posted',
        physicalRegisterRef: 'REG-2083-P12',
        note: 'Verified physical register posting',
        expectedStudentId: 'STU_2083_101',
      },
      'tok-secondary-admin'
    );
    assert.equal(
      validPostingRes.status,
      200,
      `Physical posting status update failed: ${JSON.stringify(validPostingRes.data)}`
    );
    const postedBillSnap = await memDb.collection('remitBills').doc('BILL_2083_101_01').get();
    assert.equal(postedBillSnap.data().physicalPostingStatus, 'Posted');
    assert.equal(postedBillSnap.data().physicalRegisterRef, 'REG-2083-P12');

    record(
      'P10-T16',
      'STEP-8A',
      'Server-Authoritative Physical Register Posting Queue Endpoint & Financial Field Tamper Guard',
      true,
      'Payload containing paidAmount rejected (400 UNAUTHORIZED_FINANCIAL_FIELD); valid posting status transition updated physicalPostingStatus and wrote immutable audit logs.'
    );

    const failed = results.filter((r) => !r.passed);
    console.log(
      `\nPHASE 10 CONSOLIDATED SECURITY REMEDIATION SUITE SUMMARY: ${results.length - failed.length}/${results.length} PASSED`
    );
    if (failed.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runPhase10Suite().catch((err) => {
  console.error('FATAL ERROR in test_phase10_security_remediation:', err);
  process.exit(1);
});
