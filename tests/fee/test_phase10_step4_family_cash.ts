/**
 * SHIKSHANTAR ERP — PHASE 10 STEP 4 VERIFICATION SUITE (NEW-01)
 * Server-Authoritative `POST /api/fees/payments/execute-family-cash`
 *
 * - Strictly isolated in-memory transactional Firestore harness enforcing Firestore's
 *   ALL-READS-BEFORE-WRITES transaction rule.
 * - Synthetic staging data only; zero production reads or writes.
 */
process.env.NODE_ENV = 'test';
process.env.ALLOW_TEST_INJECTION = '1';

import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';

import { createApp } from '../../server';
import {
  computeServerApprovalPayloadHash,
  generateSingleUseApprovalToken,
  hashApprovalToken
} from '../../api/_lib/feeGovernanceCrypto';
import { executeFamilyCashFeePayment } from '../../src/lib/familyBillingEngine';
import { auth } from '../../src/firebase';

function cloneVal(v: any): any {
  if (v === null || v === undefined) return v;
  if (Array.isArray(v)) return v.map(cloneVal);
  if (v instanceof Date) return new Date(v.getTime());
  if (typeof v === 'object') {
    const out: Record<string, any> = {};
    for (const [k, val] of Object.entries(v)) out[k] = cloneVal(val);
    return out;
  }
  return v;
}

function resolveFieldValues(incoming: Record<string, any>, existing: Record<string, any> = {}): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(incoming || {})) {
    if (v && typeof v === 'object' && v.constructor && v.constructor.name === 'ServerTimestampTransform') {
      out[k] = new Date().toISOString();
    } else if (v && typeof v === 'object' && typeof (v as any).operand === 'number') {
      out[k] = Math.round(Number(existing[k] || 0) + Number((v as any).operand));
    } else if (v && typeof v === 'object' && (v as any)._methodName === 'FieldValue.serverTimestamp') {
      out[k] = new Date().toISOString();
    } else {
      out[k] = cloneVal(v);
    }
  }
  return out;
}

function createStrictTransactionalMemoryDb(seed: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Map<string, Record<string, any>>>();
  for (const [col, docs] of Object.entries(seed)) {
    const m = new Map<string, Record<string, any>>();
    for (const [id, data] of Object.entries(docs)) m.set(id, cloneVal(data));
    store.set(col, m);
  }
  let autoCounter = 0;
  let txMutex: Promise<any> = Promise.resolve();

  const ensureCol = (col: string) => {
    if (!store.has(col)) store.set(col, new Map());
    return store.get(col)!;
  };

  const makeDocRef = (col: string, docId?: string): any => {
    const id = docId || `auto_${++autoCounter}_${crypto.randomBytes(2).toString('hex')}`;
    return {
      id,
      _col: col,
      path: `${col}/${id}`,
      async get() {
        return makeDocSnap(col, id, ensureCol(col).get(id));
      },
      async set(data: Record<string, any>, opts?: { merge?: boolean }) {
        const m = ensureCol(col);
        const prev = m.get(id) || {};
        const resolved = resolveFieldValues(data, prev);
        m.set(id, opts?.merge ? { ...prev, ...resolved } : resolved);
      },
      async update(data: Record<string, any>) {
        const m = ensureCol(col);
        const prev = m.get(id);
        if (!prev) throw new Error(`Document ${col}/${id} does not exist.`);
        m.set(id, { ...prev, ...resolveFieldValues(data, prev) });
      },
      async delete() {
        ensureCol(col).delete(id);
      }
    };
  };

  const makeDocSnap = (col: string, id: string, data: Record<string, any> | undefined) => ({
    id,
    ref: makeDocRef(col, id),
    exists: Boolean(data),
    data: () => (data ? cloneVal(data) : undefined)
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
      let docs = Array.from(m.entries()).map(([id, data]) => makeDocSnap(col, id, data));
      for (const f of filters) {
        docs = docs.filter((snap) => {
          const v = snap.data()?.[f.field];
          if (f.op === '==') return v === f.val;
          if (f.op === '!=') return v !== f.val;
          if (f.op === 'in' && Array.isArray(f.val)) return f.val.includes(v);
          return true;
        });
      }
      if (typeof limitN === 'number') docs = docs.slice(0, limitN);
      return {
        empty: docs.length === 0,
        size: docs.length,
        docs,
        forEach(cb: (d: any) => void) {
          docs.forEach(cb);
        }
      };
    }
  });

  return {
    _store: store,
    collection(col: string) {
      const q = makeQuery(col);
      return {
        ...q,
        doc(id?: string) {
          return makeDocRef(col, id);
        },
        async add(data: Record<string, any>) {
          const ref = makeDocRef(col);
          await ref.set(data);
          return ref;
        }
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      let release!: () => void;
      const prev = txMutex;
      txMutex = new Promise<void>((r) => {
        release = r;
      });
      await prev;
      try {
        const pendingOps: Array<() => void> = [];
        let hasWritten = false;
        const tx = {
          async get(refOrQuery: any) {
            if (hasWritten) {
              throw new Error('FIRESTORE_TX_RULE_VIOLATION: Firestore transactions require all reads to be executed before all writes.');
            }
            if (typeof refOrQuery.where === 'function') {
              return refOrQuery.get();
            }
            return makeDocSnap(refOrQuery._col, refOrQuery.id, ensureCol(refOrQuery._col).get(refOrQuery.id));
          },
          set(ref: any, data: Record<string, any>, opts?: { merge?: boolean }) {
            hasWritten = true;
            pendingOps.push(() => {
              const m = ensureCol(ref._col);
              const prevDoc = m.get(ref.id) || {};
              const resolved = resolveFieldValues(data, prevDoc);
              m.set(ref.id, opts?.merge ? { ...prevDoc, ...resolved } : resolved);
            });
          },
          update(ref: any, data: Record<string, any>) {
            hasWritten = true;
            pendingOps.push(() => {
              const m = ensureCol(ref._col);
              const prevDoc = m.get(ref.id);
              if (!prevDoc) throw new Error(`Document ${ref._col}/${ref.id} does not exist.`);
              m.set(ref.id, { ...prevDoc, ...resolveFieldValues(data, prevDoc) });
            });
          },
          delete(ref: any) {
            hasWritten = true;
            pendingOps.push(() => {
              ensureCol(ref._col).delete(ref.id);
            });
          }
        };
        const result = await fn(tx);
        for (const op of pendingOps) op();
        return result;
      } finally {
        release();
      }
    }
  };
}

const TOKEN_USERS: Record<string, any> = {
  'tok-primary': {
    uid: 'uid-primary',
    email: 'primary@shikshantar.edu.np',
    role: 'admin',
    adminTier: 'primary',
    userData: { fullName: 'Primary Principal', email: 'primary@shikshantar.edu.np', role: 'admin', adminTier: 'primary' }
  },
  'tok-secondary': {
    uid: 'uid-secondary',
    email: 'cashier@shikshantar.edu.np',
    role: 'admin',
    adminTier: 'secondary',
    userData: { fullName: 'Desk Cashier', email: 'cashier@shikshantar.edu.np', role: 'admin', adminTier: 'secondary' }
  },
  'tok-teacher': {
    uid: 'uid-teacher',
    email: 'teacher@shikshantar.edu.np',
    role: 'teacher',
    userData: { fullName: 'Math Teacher', email: 'teacher@shikshantar.edu.np', role: 'teacher' }
  },
  'tok-student': {
    uid: 'uid-student',
    email: 'student@shikshantar.edu.np',
    role: 'student',
    userData: { fullName: 'Test Student', email: 'student@shikshantar.edu.np', role: 'student' }
  }
};

function baseUsersSeed() {
  return {
    'uid-primary': {
      fullName: 'Primary Principal',
      email: 'primary@shikshantar.edu.np',
      role: 'admin',
      adminTier: 'primary_admin',
      status: 'active'
    },
    'uid-secondary': {
      fullName: 'Desk Cashier',
      email: 'cashier@shikshantar.edu.np',
      role: 'admin',
      adminTier: 'secondary_admin',
      status: 'active'
    },
    'uid-teacher': {
      fullName: 'Math Teacher',
      email: 'teacher@shikshantar.edu.np',
      role: 'teacher',
      status: 'active'
    },
    'uid-student': {
      fullName: 'Test Student',
      email: 'student@shikshantar.edu.np',
      role: 'student',
      status: 'active'
    },
    'stu-a': {
      fullName: 'Aarav Sharma',
      email: 'aarav@student.shikshantar.edu.np',
      role: 'student',
      class: '8',
      permanentStudentId: 'STU000101',
      guardianName: 'Ramesh Sharma',
      guardianPhone: '9841000001',
      advanceBalance: 0,
      status: 'active'
    },
    'stu-b': {
      fullName: 'Ananya Sharma',
      email: 'ananya@student.shikshantar.edu.np',
      role: 'student',
      class: '5',
      permanentStudentId: 'STU000102',
      guardianName: 'Ramesh Sharma',
      guardianPhone: '9841000001',
      advanceBalance: 0,
      status: 'active'
    },
    'stu-c': {
      fullName: 'Prakash Thapa',
      email: 'prakash@student.shikshantar.edu.np',
      role: 'student',
      class: '9',
      permanentStudentId: 'STU000103',
      guardianName: 'Bikash Thapa',
      guardianPhone: '9841000002',
      advanceBalance: 0,
      status: 'active'
    }
  };
}

async function startHarness(seed: Record<string, Record<string, any>>) {
  const memDb = createStrictTransactionalMemoryDb({
    users: baseUsersSeed(),
    ...seed,
    ...(seed.users ? { users: { ...baseUsersSeed(), ...seed.users } } : {})
  });
  const app = await createApp({
    skipVite: true,
    skipOutboxWorker: true,
    injectedDb: memDb,
    mockAuthResolver: (req: any) => {
      const token = String(req?.headers?.authorization || '').replace(/^Bearer\s+/i, '').trim();
      return TOKEN_USERS[token] || null;
    }
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const post = (path: string, body: any, token?: string): Promise<{ status: number; body: any }> => {
    const payload = JSON.stringify(body ?? {});
    const headers: Record<string, string | number> = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload),
      Connection: 'close'
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: address.port,
          path,
          method: 'POST',
          headers
        },
        (res) => {
          let raw = '';
          res.on('data', (chunk) => {
            raw += chunk;
          });
          res.on('end', () => {
            let parsed: any = {};
            try {
              parsed = raw ? JSON.parse(raw) : {};
            } catch {}
            resolve({ status: res.statusCode || 0, body: parsed });
          });
        }
      );
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
  };

  return {
    memDb,
    baseUrl,
    post,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      })
  };
}

function seedBoundApproval(
  memDb: ReturnType<typeof createStrictTransactionalMemoryDb>,
  opts: {
    requestId: string;
    operationType: string;
    studentId: string;
    targetId: string;
    amount: number;
    extra?: Record<string, any>;
    expiresOffsetMs?: number;
    status?: string;
  }
) {
  const rawToken = generateSingleUseApprovalToken();
  const tokenHash = hashApprovalToken(rawToken);
  const payloadHash = computeServerApprovalPayloadHash({
    operationType: opts.operationType,
    studentId: opts.studentId,
    amount: opts.amount,
    targetId: opts.targetId,
    extra: opts.extra || {}
  });
  const nowMs = Date.now();
  const expiresAtMs = nowMs + (opts.expiresOffsetMs ?? 15 * 60 * 1000);
  memDb._store.get('fee_approval_requests')?.set(opts.requestId, {
    id: opts.requestId,
    operationType: opts.operationType,
    studentId: opts.studentId,
    targetId: opts.targetId,
    amount: opts.amount,
    extra: opts.extra || {},
    status: opts.status || 'APPROVED',
    tokenHash,
    payloadHash,
    tokenExpiresAtMs: expiresAtMs,
    approvedByUid: 'uid-primary',
    approvedByName: 'Primary Principal',
    createdAtMs: nowMs
  });
  return rawToken;
}

const results: Array<{ id: string; name: string; pass: boolean; detail?: string }> = [];

async function runTest(id: string, name: string, fn: () => Promise<void>) {
  try {
    await fn();
    results.push({ id, name, pass: true });
    console.log(`✅ [${id}] ${name}`);
  } catch (err: any) {
    results.push({ id, name, pass: false, detail: err?.message || String(err) });
    console.error(`❌ [${id}] ${name}: ${err?.message || err}`);
  }
}

async function main() {
  console.log('\n=== PHASE 10 STEP 4 VERIFICATION SUITE: POST /api/fees/payments/execute-family-cash ===\n');

  // S4-01: RBAC Enforcement
  await runTest('S4-01', 'RBAC: Rejects unauthenticated (401), teacher (403), and student (403)', async () => {
    const h = await startHarness({
      studentFees: {
        fee1: { studentId: 'stu-a', amount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending', month: 'Baisakh', academicYear: '2083', type: 'Tuition' }
      }
    });
    try {
      const payload = { childIds: ['stu-a'], cashTendered: 3000, businessDateBS: '2083-01-15', academicYear: '2083' };
      const rUnauth = await h.post('/api/fees/payments/execute-family-cash', payload);
      assert.equal(rUnauth.status, 401);

      const rTeacher = await h.post('/api/fees/payments/execute-family-cash', payload, 'tok-teacher');
      assert.equal(rTeacher.status, 403);

      const rStudent = await h.post('/api/fees/payments/execute-family-cash', payload, 'tok-student');
      assert.equal(rStudent.status, 403);

      assert.equal(h.memDb._store.get('transactions')?.size || 0, 0);
      assert.equal(h.memDb._store.get('studentFees')?.get('fee1')?.dueAmount, 3000);
    } finally {
      await h.close();
    }
  });

  // S4-02: Input & Policy Validation
  await runTest('S4-02', 'Validation: Rejects non-cash methods, decimals/negatives/zero, invalid/future BS dates, empty/dup childIds, non-student target', async () => {
    const h = await startHarness({
      studentFees: {
        fee1: { studentId: 'stu-a', amount: 2000, paidAmount: 0, dueAmount: 2000, status: 'pending', month: 'Baisakh', academicYear: '2083', type: 'Tuition' }
      }
    });
    try {
      for (const badMethod of ['eSewa', 'Khalti', 'QR', 'Fonepay', 'Bank', 'Cheque']) {
        const r = await h.post(
          '/api/fees/payments/execute-family-cash',
          { childIds: ['stu-a'], cashTendered: 1000, method: badMethod, businessDateBS: '2083-01-15' },
          'tok-secondary'
        );
        assert.equal(r.status, 400);
        assert.equal(r.body.code, 'CASH_ONLY_POLICY_VIOLATION');
      }

      for (const badAmt of [100.5, -500, '100.25', 'abc', null]) {
        const r = await h.post(
          '/api/fees/payments/execute-family-cash',
          { childIds: ['stu-a'], cashTendered: badAmt, businessDateBS: '2083-01-15' },
          'tok-secondary'
        );
        assert.equal(r.status, 400);
        assert.equal(r.body.code, 'INVALID_WHOLE_NPR_INTEGER');
      }

      const rZero = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a'], cashTendered: 0, businessDateBS: '2083-01-15' },
        'tok-secondary'
      );
      assert.equal(rZero.status, 400);
      assert.equal(rZero.body.code, 'NON_POSITIVE_PAYMENT');

      const rBadDate = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a'], cashTendered: 1000, businessDateBS: 'not-a-date' },
        'tok-secondary'
      );
      assert.equal(rBadDate.status, 400);
      assert.equal(rBadDate.body.code, 'INVALID_BS_DATE');

      const rFutureDate = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a'], cashTendered: 1000, businessDateBS: '2099-01-01' },
        'tok-secondary'
      );
      assert.equal(rFutureDate.status, 400);
      assert.equal(rFutureDate.body.code, 'FUTURE_DATE_NOT_ALLOWED');

      const rEmpty = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: [], cashTendered: 1000, businessDateBS: '2083-01-15' },
        'tok-secondary'
      );
      assert.equal(rEmpty.status, 400);
      assert.equal(rEmpty.body.code, 'INVALID_CHILDREN_LIST');

      const rDup = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a', 'stu-a'], cashTendered: 1000, businessDateBS: '2083-01-15' },
        'tok-secondary'
      );
      assert.equal(rDup.status, 400);
      assert.equal(rDup.body.code, 'DUPLICATE_CHILD_ID');

      const rNonStudent = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['uid-teacher'], cashTendered: 1000, businessDateBS: '2083-01-15' },
        'tok-secondary'
      );
      assert.equal(rNonStudent.status, 400);
      assert.equal(rNonStudent.body.code, 'INVALID_STUDENT_TARGET');
    } finally {
      await h.close();
    }
  });

  // S4-03: Single-student family payment (studentFees directly, auto-allocated receipt)
  await runTest('S4-03', 'Single-student family payment settles studentFees directly, auto-allocates RCP sequence, and writes full audit trail', async () => {
    const h = await startHarness({
      studentFees: {
        f1: { studentId: 'stu-c', amount: 2500, paidAmount: 0, dueAmount: 2500, status: 'pending', month: 'Baisakh', academicYear: '2083', type: 'Tuition' },
        f2: { studentId: 'stu-c', amount: 1500, paidAmount: 0, dueAmount: 1500, status: 'pending', month: 'Jestha', academicYear: '2083', type: 'Tuition' }
      }
    });
    try {
      const r = await h.post(
        '/api/fees/payments/execute-family-cash',
        {
          childIds: ['stu-c'],
          cashTendered: 4000,
          academicYear: '2083',
          businessDateBS: '2083-01-15',
          remarks: 'Single-child family cash settlement'
        },
        'tok-secondary'
      );
      assert.equal(r.status, 201);
      assert.equal(r.body.success, true);
      assert.equal(r.body.result.receiptNo, 'RCP-2083-000001');
      assert.equal(r.body.result.breakdown.amountApplied, 4000);
      assert.equal(r.body.result.breakdown.remainingFamilyOutstanding, 0);

      assert.equal(h.memDb._store.get('document_sequences')?.get('RCP_2083')?.lastIssuedSequence, 1);
      assert.equal(h.memDb._store.get('studentFees')?.get('f1')?.status, 'paid');
      assert.equal(h.memDb._store.get('studentFees')?.get('f2')?.status, 'paid');
      assert.equal(h.memDb._store.get('transactions')?.size, 1);
      assert.equal(h.memDb._store.get('cash_ledger')?.size, 1);
      assert.equal(h.memDb._store.get('payment_receipt_locks')?.size, 1);
      assert.equal(h.memDb._store.get('audit_logs')?.size, 1);
      assert.equal(h.memDb._store.get('ledger_audit_logs')?.size, 1);
    } finally {
      await h.close();
    }
  });

  // S4-04: Multi-sibling canonical waterfall (previous-year first across siblings, syncs remitBills & linked studentFees)
  await runTest('S4-04', 'Multi-sibling waterfall settles previous-year dues across all siblings before current-year dues and syncs remitBills + linked studentFees', async () => {
    const h = await startHarness({
      remitBills: {
        'bill-a-curr': { studentId: 'stu-a', billNo: 'RMB-2083-001', academicYear: '2083', totalAmount: 5000, paidAmount: 0, dueAmount: 5000, status: 'pending' },
        'bill-b-prev': { studentId: 'stu-b', billNo: 'RMB-2082-099', academicYear: '2082', totalAmount: 2000, paidAmount: 0, dueAmount: 2000, status: 'pending' },
        'bill-b-curr': { studentId: 'stu-b', billNo: 'RMB-2083-002', academicYear: '2083', totalAmount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' }
      },
      studentFees: {
        'sf-a-curr': { studentId: 'stu-a', remitBillId: 'bill-a-curr', amount: 5000, paidAmount: 0, dueAmount: 5000, status: 'pending', month: 'Baisakh', academicYear: '2083', type: 'Tuition' },
        'sf-b-prev': { studentId: 'stu-b', remitBillId: 'bill-b-prev', amount: 2000, paidAmount: 0, dueAmount: 2000, status: 'pending', month: 'Chaitra', academicYear: '2082', type: 'Arrear' },
        'sf-b-curr': { studentId: 'stu-b', remitBillId: 'bill-b-curr', amount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending', month: 'Baisakh', academicYear: '2083', type: 'Tuition' }
      }
    });
    try {
      // Pay 4500: Waterfall MUST pay stu-b's 2082 prev-year bill (2000) FIRST, then 2500 toward stu-a's 2083 current-year bill!
      const r = await h.post(
        '/api/fees/payments/execute-family-cash',
        {
          childIds: ['stu-a', 'stu-b'],
          cashTendered: 4500,
          academicYear: '2083',
          businessDateBS: '2083-01-16'
        },
        'tok-secondary'
      );
      assert.equal(r.status, 201);
      const allocA = r.body.result.breakdown.allocations.find((x: any) => x.studentDocId === 'stu-a');
      const allocB = r.body.result.breakdown.allocations.find((x: any) => x.studentDocId === 'stu-b');
      assert.equal(allocB.allocatedAmount, 2000);
      assert.equal(allocA.allocatedAmount, 2500);

      // Verify remitBills & linked studentFees stayed 100% synchronized
      assert.equal(h.memDb._store.get('remitBills')?.get('bill-b-prev')?.status, 'paid');
      assert.equal(h.memDb._store.get('studentFees')?.get('sf-b-prev')?.status, 'paid');
      assert.equal(h.memDb._store.get('remitBills')?.get('bill-b-curr')?.status, 'pending');
      assert.equal(h.memDb._store.get('studentFees')?.get('sf-b-curr')?.status, 'pending');

      assert.equal(h.memDb._store.get('remitBills')?.get('bill-a-curr')?.status, 'partial');
      assert.equal(h.memDb._store.get('remitBills')?.get('bill-a-curr')?.dueAmount, 2500);
      assert.equal(h.memDb._store.get('studentFees')?.get('sf-a-curr')?.status, 'partial');
      assert.equal(h.memDb._store.get('studentFees')?.get('sf-a-curr')?.dueAmount, 2500);
    } finally {
      await h.close();
    }
  });

  // S4-05: Forged client balances/totals/discounts are completely ignored
  await runTest('S4-05', 'Security: Forged client balances, discounts, and totals are ignored; backend enforces authoritative Firestore dues', async () => {
    const h = await startHarness({
      remitBills: {
        'bill-a': { studentId: 'stu-a', billNo: 'RMB-1', academicYear: '2083', totalAmount: 6000, paidAmount: 0, dueAmount: 6000, status: 'pending' },
        'bill-b': { studentId: 'stu-b', billNo: 'RMB-2', academicYear: '2083', totalAmount: 4000, paidAmount: 0, dueAmount: 4000, status: 'pending' }
      }
    });
    try {
      // Attacker claims total payable is only 500 and sends forged children/discount fields
      const r = await h.post(
        '/api/fees/payments/execute-family-cash',
        {
          children: [
            { id: 'stu-a', totalDue: 250, bills: [{ id: 'bill-a', dueAmount: 250 }] },
            { id: 'stu-b', totalDue: 250, bills: [{ id: 'bill-b', dueAmount: 250 }] }
          ],
          totalFamilyPayable: 500,
          discount: 9500,
          cashTendered: 500,
          academicYear: '2083',
          businessDateBS: '2083-01-16'
        },
        'tok-secondary'
      );
      assert.equal(r.status, 201);
      // Authoritative total must still be 10000, remaining 9500!
      assert.equal(r.body.result.breakdown.totalFamilyPayable, 10000);
      assert.equal(r.body.result.breakdown.amountApplied, 500);
      assert.equal(r.body.result.breakdown.remainingFamilyOutstanding, 9500);
      assert.equal(h.memDb._store.get('remitBills')?.get('bill-a')?.dueAmount, 5500);
      assert.equal(h.memDb._store.get('remitBills')?.get('bill-b')?.dueAmount, 4000);
    } finally {
      await h.close();
    }
  });

  // S4-06: Partial payment across siblings updates statuses accurately
  await runTest('S4-06', 'Partial multi-sibling payment settles first sibling fully, second partially, leaves third pending', async () => {
    const h = await startHarness({
      remitBills: {
        'b-a': { studentId: 'stu-a', billNo: 'RMB-A', academicYear: '2083', totalAmount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' },
        'b-b': { studentId: 'stu-b', billNo: 'RMB-B', academicYear: '2083', totalAmount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' },
        'b-c': { studentId: 'stu-c', billNo: 'RMB-C', academicYear: '2083', totalAmount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' }
      }
    });
    try {
      const r = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a', 'stu-b', 'stu-c'], cashTendered: 4200, academicYear: '2083', businessDateBS: '2083-01-16' },
        'tok-secondary'
      );
      assert.equal(r.status, 201);
      assert.equal(r.body.result.breakdown.isPartial, true);
      assert.equal(h.memDb._store.get('remitBills')?.get('b-a')?.status, 'paid');
      assert.equal(h.memDb._store.get('remitBills')?.get('b-b')?.status, 'partial');
      assert.equal(h.memDb._store.get('remitBills')?.get('b-b')?.paidAmount, 1200);
      assert.equal(h.memDb._store.get('remitBills')?.get('b-b')?.dueAmount, 1800);
      assert.equal(h.memDb._store.get('remitBills')?.get('b-c')?.status, 'pending');
    } finally {
      await h.close();
    }
  });

  // S4-07: Custom sibling allocation validation & execution
  await runTest('S4-07', 'Custom allocations: Accepts exact valid split; rejects exceeds-due, mismatch, and unknown child', async () => {
    const h = await startHarness({
      remitBills: {
        'b-a': { studentId: 'stu-a', billNo: 'RMB-A', academicYear: '2083', totalAmount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' },
        'b-b': { studentId: 'stu-b', billNo: 'RMB-B', academicYear: '2083', totalAmount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' }
      }
    });
    try {
      // Unknown child
      const rUnk = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a', 'stu-b'], cashTendered: 2000, customAllocations: { 'stu-x': 2000 }, businessDateBS: '2083-01-16' },
        'tok-secondary'
      );
      assert.equal(rUnk.status, 400);
      assert.equal(rUnk.body.code, 'INVALID_CUSTOM_ALLOCATION');

      // Exceeds child due
      const rExDue = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a', 'stu-b'], cashTendered: 4000, customAllocations: { 'stu-a': 3500, 'stu-b': 500 }, businessDateBS: '2083-01-16' },
        'tok-secondary'
      );
      assert.equal(rExDue.status, 400);
      assert.equal(rExDue.body.code, 'CUSTOM_ALLOCATION_EXCEEDS_DUE');

      // Sum mismatch (under-allocated cash)
      const rMis = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a', 'stu-b'], cashTendered: 2500, customAllocations: { 'stu-a': 1000, 'stu-b': 1000 }, businessDateBS: '2083-01-16' },
        'tok-secondary'
      );
      assert.equal(rMis.status, 400);
      assert.equal(rMis.body.code, 'CUSTOM_ALLOCATION_MISMATCH');

      // Valid custom split: 500 to stu-a, 2000 to stu-b (zero sequence burned on prior rejected attempts!)
      const rOk = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a', 'stu-b'], cashTendered: 2500, customAllocations: { 'stu-a': 500, 'stu-b': 2000 }, businessDateBS: '2083-01-16' },
        'tok-secondary'
      );
      assert.equal(rOk.status, 201);
      assert.equal(rOk.body.result.receiptNo, 'RCP-2083-000001');
      assert.equal(h.memDb._store.get('remitBills')?.get('b-a')?.paidAmount, 500);
      assert.equal(h.memDb._store.get('remitBills')?.get('b-b')?.paidAmount, 2000);
    } finally {
      await h.close();
    }
  });

  // S4-08: Overpayment -> ADVANCE credit strictly to designated sibling
  await runTest('S4-08', 'Overpayment ADVANCE: Requires decision & designated child; credits ONLY designated sibling with zero leakage', async () => {
    const h = await startHarness({
      remitBills: {
        'b-a': { studentId: 'stu-a', billNo: 'RMB-A', academicYear: '2083', totalAmount: 2000, paidAmount: 0, dueAmount: 2000, status: 'pending' },
        'b-b': { studentId: 'stu-b', billNo: 'RMB-B', academicYear: '2083', totalAmount: 1000, paidAmount: 0, dueAmount: 1000, status: 'pending' }
      }
    });
    try {
      const rNoDec = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a', 'stu-b'], cashTendered: 3500, businessDateBS: '2083-01-16' },
        'tok-secondary'
      );
      assert.equal(rNoDec.status, 400);
      assert.equal(rNoDec.body.code, 'EXCESS_DECISION_REQUIRED');

      const rNoChild = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a', 'stu-b'], cashTendered: 3500, excessDecision: 'ADVANCE', businessDateBS: '2083-01-16' },
        'tok-secondary'
      );
      assert.equal(rNoChild.status, 400);
      assert.equal(rNoChild.body.code, 'DESIGNATED_CHILD_REQUIRED');

      const rOk = await h.post(
        '/api/fees/payments/execute-family-cash',
        {
          childIds: ['stu-a', 'stu-b'],
          cashTendered: 3500,
          excessDecision: 'ADVANCE',
          advanceDesignatedChildId: 'stu-b',
          businessDateBS: '2083-01-16'
        },
        'tok-secondary'
      );
      assert.equal(rOk.status, 201);
      assert.equal(rOk.body.result.receiptNo, 'RCP-2083-000001');
      assert.equal(rOk.body.result.breakdown.advanceCreated, 500);
      assert.equal(rOk.body.result.breakdown.changeReturned, 0);
      assert.ok(rOk.body.result.advanceDocId);

      // Zero leakage check
      assert.equal(h.memDb._store.get('users')?.get('stu-b')?.advanceBalance, 500);
      assert.equal(h.memDb._store.get('users')?.get('stu-a')?.advanceBalance, 0);
      const advDoc = h.memDb._store.get('student_advances')?.get(rOk.body.result.advanceDocId);
      assert.equal(advDoc?.studentId, 'stu-b');
      assert.equal(advDoc?.remainingCredit, 500);
      assert.equal(advDoc?.status, 'ACTIVE');
    } finally {
      await h.close();
    }
  });

  // S4-09: Overpayment -> RETURN by Secondary Admin creates paired refund_records & cash_ledger outflow
  await runTest('S4-09', 'Overpayment RETURN (Secondary Admin): Succeeds and writes EXCESS_CASH_RETURN refund_records + REFUND_OUTFLOW cash_ledger', async () => {
    const h = await startHarness({
      remitBills: {
        'b-a': { studentId: 'stu-a', billNo: 'RMB-A', academicYear: '2083', totalAmount: 2000, paidAmount: 0, dueAmount: 2000, status: 'pending' },
        'b-b': { studentId: 'stu-b', billNo: 'RMB-B', academicYear: '2083', totalAmount: 1000, paidAmount: 0, dueAmount: 1000, status: 'pending' }
      }
    });
    try {
      const r = await h.post(
        '/api/fees/payments/execute-family-cash',
        {
          childIds: ['stu-a', 'stu-b'],
          cashTendered: 4000,
          excessDecision: 'RETURN',
          businessDateBS: '2083-01-16'
        },
        'tok-secondary'
      );
      assert.equal(r.status, 201);
      assert.equal(r.body.result.breakdown.changeReturned, 1000);
      assert.equal(r.body.result.breakdown.advanceCreated, 0);
      assert.ok(r.body.result.refundDocId);

      const refDoc = h.memDb._store.get('refund_records')?.get(r.body.result.refundDocId);
      assert.equal(refDoc?.type, 'EXCESS_CASH_RETURN');
      assert.equal(refDoc?.status, 'RETURNED_TO_GUARDIAN');
      assert.equal(refDoc?.amount, 1000);

      const ledgers = Array.from(h.memDb._store.get('cash_ledger')?.values() || []);
      const incomeEntry = ledgers.find((l) => l.type === 'Income');
      const refundEntry = ledgers.find((l) => l.entryKind === 'REFUND_OUTFLOW');
      assert.equal(incomeEntry?.amount, 4000);
      assert.equal(refundEntry?.amount, 1000);
      assert.equal(refundEntry?.category, 'Excess Return to Guardian');
    } finally {
      await h.close();
    }
  });

  // S4-10: Existing advance consumption — FIFO & strict sibling isolation (+ zero-cash advance settlement)
  await runTest('S4-10', 'Existing advance consumption: FIFO, strictly child-isolated (Sibling A advance NEVER pays Sibling B), and supports zero-cash settlement', async () => {
    const h = await startHarness({
      users: {
        'stu-a': {
          fullName: 'Aarav Sharma',
          role: 'student',
          class: '8',
          permanentStudentId: 'STU000101',
          guardianName: 'Ramesh Sharma',
          guardianPhone: '9841000001',
          advanceBalance: 5000,
          status: 'active'
        }
      },
      student_advances: {
        'adv-a-1': { studentId: 'stu-a', receiptNo: 'RCP-OLD-1', amount: 1500, remainingCredit: 1500, status: 'ACTIVE', dateBS: '2082-11-01' },
        'adv-a-2': { studentId: 'stu-a', receiptNo: 'RCP-OLD-2', amount: 3500, remainingCredit: 3500, status: 'ACTIVE', dateBS: '2082-12-01' }
      },
      remitBills: {
        'b-a': { studentId: 'stu-a', billNo: 'RMB-A', academicYear: '2083', totalAmount: 2000, paidAmount: 0, dueAmount: 2000, status: 'pending' },
        'b-b': { studentId: 'stu-b', billNo: 'RMB-B', academicYear: '2083', totalAmount: 2500, paidAmount: 0, dueAmount: 2500, status: 'pending' }
      }
    });
    try {
      // Pay 0 cash with applyExistingAdvance: true -> ONLY stu-a's 2000 due is settled from stu-a's advance!
      // stu-b's 2500 bill MUST remain completely untouched (zero cross-sibling advance leakage)!
      const r = await h.post(
        '/api/fees/payments/execute-family-cash',
        {
          childIds: ['stu-a', 'stu-b'],
          cashTendered: 0,
          applyExistingAdvance: true,
          academicYear: '2083',
          businessDateBS: '2083-01-16'
        },
        'tok-secondary'
      );
      assert.equal(r.status, 201);
      assert.equal(r.body.result.breakdown.existingAdvanceConsumed, 2000);
      assert.equal(r.body.result.breakdown.cashApplied, 0);
      assert.equal(r.body.result.breakdown.amountApplied, 2000);
      assert.equal(r.body.result.breakdown.remainingFamilyOutstanding, 2500);

      // FIFO check on stu-a's advances: adv-a-1 fully CONSUMED (1500), adv-a-2 reduced from 3500 -> 3000
      assert.equal(h.memDb._store.get('student_advances')?.get('adv-a-1')?.status, 'CONSUMED');
      assert.equal(h.memDb._store.get('student_advances')?.get('adv-a-1')?.remainingCredit, 0);
      assert.equal(h.memDb._store.get('student_advances')?.get('adv-a-2')?.status, 'ACTIVE');
      assert.equal(h.memDb._store.get('student_advances')?.get('adv-a-2')?.remainingCredit, 3000);
      assert.equal(h.memDb._store.get('users')?.get('stu-a')?.advanceBalance, 3000);

      // Sibling isolation check: stu-b still owes 2500 untouched
      assert.equal(h.memDb._store.get('remitBills')?.get('b-a')?.status, 'paid');
      assert.equal(h.memDb._store.get('remitBills')?.get('b-b')?.status, 'pending');
      assert.equal(h.memDb._store.get('remitBills')?.get('b-b')?.dueAmount, 2500);
    } finally {
      await h.close();
    }
  });

  // S4-11: Duplicate receiptNo and duplicate idempotencyKey blocked
  await runTest('S4-11', 'Duplicate prevention: Blocks duplicate receiptNo (409) and duplicate idempotencyKey (409) with zero double collection', async () => {
    const h = await startHarness({
      remitBills: {
        'b-a': { studentId: 'stu-a', billNo: 'RMB-A', academicYear: '2083', totalAmount: 5000, paidAmount: 0, dueAmount: 5000, status: 'pending' }
      }
    });
    try {
      const r1 = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a'], cashTendered: 1000, receiptNo: 'RCP-2083-777001', idempotencyKey: 'FAM_IDEM_1', businessDateBS: '2083-01-16' },
        'tok-secondary'
      );
      assert.equal(r1.status, 201);

      const rDupReceipt = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a'], cashTendered: 1000, receiptNo: 'RCP-2083-777001', idempotencyKey: 'FAM_IDEM_2', businessDateBS: '2083-01-16' },
        'tok-secondary'
      );
      assert.equal(rDupReceipt.status, 409);
      assert.equal(rDupReceipt.body.code, 'DUPLICATE_RECEIPT');

      const rDupIdem = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a'], cashTendered: 1000, idempotencyKey: 'FAM_IDEM_1', businessDateBS: '2083-01-16' },
        'tok-secondary'
      );
      assert.equal(rDupIdem.status, 409);
      assert.equal(rDupIdem.body.code, 'DUPLICATE_FAMILY_PAYMENT');

      assert.equal(h.memDb._store.get('remitBills')?.get('b-a')?.paidAmount, 1000);
      assert.equal(h.memDb._store.get('transactions')?.size, 1);
    } finally {
      await h.close();
    }
  });

  // S4-12: Concurrency race — 5 parallel requests (idempotencyKey race + explicit receiptNo race)
  await runTest('S4-12', 'Concurrency: 5 parallel requests with same idempotencyKey OR same receiptNo yield strictly 1 success (201) and 4 conflicts (409)', async () => {
    const h = await startHarness({
      remitBills: {
        'b-a': { studentId: 'stu-a', billNo: 'RMB-A', academicYear: '2083', totalAmount: 5000, paidAmount: 0, dueAmount: 5000, status: 'pending' },
        'b-b': { studentId: 'stu-b', billNo: 'RMB-B', academicYear: '2083', totalAmount: 5000, paidAmount: 0, dueAmount: 5000, status: 'pending' }
      }
    });
    try {
      // Race 1: 5 parallel with same idempotencyKey (auto-allocated receipt)
      const raceIdem = await Promise.all(
        Array.from({ length: 5 }, () =>
          h.post(
            '/api/fees/payments/execute-family-cash',
            { childIds: ['stu-a'], cashTendered: 1000, idempotencyKey: 'FAM_RACE_IDEM', businessDateBS: '2083-01-16' },
            'tok-secondary'
          )
        )
      );
      assert.equal(raceIdem.filter((x) => x.status === 201).length, 1);
      assert.equal(raceIdem.filter((x) => x.status === 409 && x.body.code === 'DUPLICATE_FAMILY_PAYMENT').length, 4);
      assert.equal(h.memDb._store.get('document_sequences')?.get('RCP_2083')?.lastIssuedSequence, 1);
      assert.equal(h.memDb._store.get('remitBills')?.get('b-a')?.paidAmount, 1000);

      // Race 2: 5 parallel with same explicit receiptNo
      const raceRcpt = await Promise.all(
        Array.from({ length: 5 }, () =>
          h.post(
            '/api/fees/payments/execute-family-cash',
            { childIds: ['stu-b'], cashTendered: 1000, receiptNo: 'RCP-2083-RACE99', businessDateBS: '2083-01-16' },
            'tok-secondary'
          )
        )
      );
      assert.equal(raceRcpt.filter((x) => x.status === 201).length, 1);
      assert.equal(raceRcpt.filter((x) => x.status === 409 && x.body.code === 'DUPLICATE_RECEIPT').length, 4);
      assert.equal(h.memDb._store.get('remitBills')?.get('b-b')?.paidAmount, 1000);
    } finally {
      await h.close();
    }
  });

  // S4-13: Closed-day rejection without burning receipt sequence
  await runTest('S4-13', 'Closed-day guard: Rejects family payment on locked BS date (403 DAILY_CASH_CLOSED) without burning document_sequences', async () => {
    const h = await startHarness({
      daily_cash_closings: {
        '2083-01-16': { dateBS: '2083-01-16', status: 'CLOSED', locked: true }
      },
      document_sequences: {
        RCP_2083: { lastIssuedSequence: 42, lastNumber: 42 }
      },
      remitBills: {
        'b-a': { studentId: 'stu-a', billNo: 'RMB-A', academicYear: '2083', totalAmount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' }
      }
    });
    try {
      const r = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a'], cashTendered: 3000, idempotencyKey: 'FAM_CLOSED_1', businessDateBS: '2083-01-16' },
        'tok-secondary'
      );
      assert.equal(r.status, 403);
      assert.equal(r.body.code, 'DAILY_CASH_CLOSED');
      assert.equal(r.body.dateBS, '2083-01-16');
      assert.equal(r.body.suggestedTargetId, 'FAM_CLOSED_1');
      // Sequence number MUST NOT be burned!
      assert.equal(h.memDb._store.get('document_sequences')?.get('RCP_2083')?.lastIssuedSequence, 42);
      assert.equal(h.memDb._store.get('transactions')?.size || 0, 0);
    } finally {
      await h.close();
    }
  });

  // S4-14: Closed-day approval token negative checks
  await runTest('S4-14', 'Closed-day approval token binding: Rejects wrong op, target, dateBS, non-sibling studentId, amount, tampered token, and expired token', async () => {
    const h = await startHarness({
      daily_cash_closings: {
        '2083-01-16': { dateBS: '2083-01-16', status: 'CLOSED', locked: true }
      },
      fee_approval_requests: {},
      remitBills: {
        'b-a': { studentId: 'stu-a', billNo: 'RMB-A', academicYear: '2083', totalAmount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' }
      }
    });
    try {
      // Wrong op
      const tokWrongOp = seedBoundApproval(h.memDb, {
        requestId: 'req-wrong-op',
        operationType: 'FEE_REFUND',
        studentId: 'stu-a',
        targetId: 'FAM_NEG_1',
        amount: 3000
      });
      const r1 = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a'], cashTendered: 3000, idempotencyKey: 'FAM_NEG_1', businessDateBS: '2083-01-16', approvalRequestId: 'req-wrong-op', approvalToken: tokWrongOp },
        'tok-secondary'
      );
      assert.equal(r1.status, 403);
      assert.equal(r1.body.code, 'OPERATION_MISMATCH');

      // Wrong target
      const tokWrongTarget = seedBoundApproval(h.memDb, {
        requestId: 'req-wrong-target',
        operationType: 'POST_CLOSING_PAYMENT',
        studentId: 'stu-a',
        targetId: 'OTHER_TARGET',
        amount: 3000
      });
      const r2 = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a'], cashTendered: 3000, idempotencyKey: 'FAM_NEG_2', businessDateBS: '2083-01-16', approvalRequestId: 'req-wrong-target', approvalToken: tokWrongTarget },
        'tok-secondary'
      );
      assert.equal(r2.status, 403);
      assert.equal(r2.body.code, 'TARGET_MISMATCH');

      // Wrong extra.dateBS
      const tokWrongDate = seedBoundApproval(h.memDb, {
        requestId: 'req-wrong-date',
        operationType: 'POST_CLOSING_PAYMENT',
        studentId: 'stu-a',
        targetId: 'FAM_NEG_3',
        amount: 3000,
        extra: { dateBS: '2083-01-15' }
      });
      const r3 = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a'], cashTendered: 3000, idempotencyKey: 'FAM_NEG_3', businessDateBS: '2083-01-16', approvalRequestId: 'req-wrong-date', approvalToken: tokWrongDate },
        'tok-secondary'
      );
      assert.equal(r3.status, 403);
      assert.equal(r3.body.code, 'TARGET_MISMATCH');

      // Wrong studentId (not a sibling in childIds)
      const tokWrongStu = seedBoundApproval(h.memDb, {
        requestId: 'req-wrong-stu',
        operationType: 'POST_CLOSING_PAYMENT',
        studentId: 'stu-c',
        targetId: 'FAM_NEG_4',
        amount: 3000
      });
      const r4 = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a'], cashTendered: 3000, idempotencyKey: 'FAM_NEG_4', businessDateBS: '2083-01-16', approvalRequestId: 'req-wrong-stu', approvalToken: tokWrongStu },
        'tok-secondary'
      );
      assert.equal(r4.status, 403);
      assert.equal(r4.body.code, 'STUDENT_MISMATCH');

      // Wrong amount
      const tokWrongAmt = seedBoundApproval(h.memDb, {
        requestId: 'req-wrong-amt',
        operationType: 'POST_CLOSING_PAYMENT',
        studentId: 'stu-a',
        targetId: 'FAM_NEG_5',
        amount: 2000
      });
      const r5 = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a'], cashTendered: 3000, idempotencyKey: 'FAM_NEG_5', businessDateBS: '2083-01-16', approvalRequestId: 'req-wrong-amt', approvalToken: tokWrongAmt },
        'tok-secondary'
      );
      assert.equal(r5.status, 403);

      // Tampered token
      const tokValid = seedBoundApproval(h.memDb, {
        requestId: 'req-tamper',
        operationType: 'POST_CLOSING_PAYMENT',
        studentId: 'stu-a',
        targetId: 'FAM_NEG_6',
        amount: 3000
      });
      const r6 = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a'], cashTendered: 3000, idempotencyKey: 'FAM_NEG_6', businessDateBS: '2083-01-16', approvalRequestId: 'req-tamper', approvalToken: `${tokValid}X` },
        'tok-secondary'
      );
      assert.equal(r6.status, 403);

      // Expired token auto-transitions to EXPIRED
      const tokExpired = seedBoundApproval(h.memDb, {
        requestId: 'req-expired',
        operationType: 'POST_CLOSING_PAYMENT',
        studentId: 'stu-a',
        targetId: 'FAM_NEG_7',
        amount: 3000,
        expiresOffsetMs: -60_000
      });
      const r7 = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a'], cashTendered: 3000, idempotencyKey: 'FAM_NEG_7', businessDateBS: '2083-01-16', approvalRequestId: 'req-expired', approvalToken: tokExpired },
        'tok-secondary'
      );
      assert.equal(r7.status, 403);
      assert.equal(r7.body.code, 'EXPIRED');
      assert.equal(h.memDb._store.get('fee_approval_requests')?.get('req-expired')?.status, 'EXPIRED');
    } finally {
      await h.close();
    }
  });

  // S4-15: Closed-day valid token execution + 5x concurrent replay protection
  await runTest('S4-15', 'Closed-day bound approval + concurrent replay: 5 parallel requests sharing 1 token -> strictly 1 succeeds (201) and 4 rejected (403)', async () => {
    const h = await startHarness({
      daily_cash_closings: {
        '2083-01-16': { dateBS: '2083-01-16', status: 'CLOSED', locked: true }
      },
      fee_approval_requests: {},
      remitBills: {
        'b-a': { studentId: 'stu-a', billNo: 'RMB-A', academicYear: '2083', totalAmount: 10000, paidAmount: 0, dueAmount: 10000, status: 'pending' }
      }
    });
    try {
      const tok = seedBoundApproval(h.memDb, {
        requestId: 'req-closed-ok',
        operationType: 'POST_CLOSING_PAYMENT',
        studentId: 'stu-a',
        targetId: '2083-01-16',
        amount: 2000,
        extra: { dateBS: '2083-01-16' }
      });

      const replies = await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          h.post(
            '/api/fees/payments/execute-family-cash',
            {
              childIds: ['stu-a'],
              cashTendered: 2000,
              idempotencyKey: `FAM_REPLAY_${idx}`,
              businessDateBS: '2083-01-16',
              approvalRequestId: 'req-closed-ok',
              approvalToken: tok
            },
            'tok-secondary'
          )
        )
      );
      assert.equal(replies.filter((x) => x.status === 201).length, 1);
      assert.equal(replies.filter((x) => x.status === 403 && x.body.code === 'ALREADY_CONSUMED').length, 4);

      assert.equal(h.memDb._store.get('fee_approval_requests')?.get('req-closed-ok')?.status, 'CONSUMED');
      assert.equal(h.memDb._store.get('remitBills')?.get('b-a')?.paidAmount, 2000);
      const txDoc = Array.from(h.memDb._store.get('transactions')?.values() || [])[0];
      assert.equal(txDoc?.closedDayApprovalRequestId, 'req-closed-ok');
    } finally {
      await h.close();
    }
  });

  // S4-16: Step 1 daily-closing/submit reconciliation parity (exact + overpayment RETURN + overpayment ADVANCE)
  await runTest('S4-16', 'Step 1 reconciliation parity: Exact + Overpayment RETURN + Overpayment ADVANCE family payments reconcile to 0 variance in daily-closing/submit', async () => {
    const h = await startHarness({
      remitBills: {
        'b-a': { studentId: 'stu-a', billNo: 'RMB-A', academicYear: '2083', totalAmount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' },
        'b-b': { studentId: 'stu-b', billNo: 'RMB-B', academicYear: '2083', totalAmount: 2000, paidAmount: 0, dueAmount: 2000, status: 'pending' },
        'b-c': { studentId: 'stu-c', billNo: 'RMB-C', academicYear: '2083', totalAmount: 1500, paidAmount: 0, dueAmount: 1500, status: 'pending' }
      }
    });
    try {
      // 1. Exact payment: 3000 cash tendered, 0 change -> net +3000
      const r1 = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-a'], cashTendered: 3000, businessDateBS: '2083-01-17', academicYear: '2083' },
        'tok-secondary'
      );
      assert.equal(r1.status, 201);

      // 2. Overpayment RETURN: 2500 cash tendered, 500 returned -> net +2000
      const r2 = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-b'], cashTendered: 2500, excessDecision: 'RETURN', businessDateBS: '2083-01-17', academicYear: '2083' },
        'tok-secondary'
      );
      assert.equal(r2.status, 201);

      // 3. Overpayment ADVANCE: 2000 cash tendered, 500 advance -> net +2000
      const r3 = await h.post(
        '/api/fees/payments/execute-family-cash',
        { childIds: ['stu-c'], cashTendered: 2000, excessDecision: 'ADVANCE', advanceDesignatedChildId: 'stu-c', businessDateBS: '2083-01-17', academicYear: '2083' },
        'tok-secondary'
      );
      assert.equal(r3.status, 201);

      // Expected total physical cash retained in drawer = 3000 + 2000 + 2000 = 7000
      const rClose = await h.post(
        '/api/fees/daily-closing/submit',
        {
          dateBS: '2083-01-17',
          openingCashBalance: 1000,
          countedActualCash: 8000,
          denominations: { '1000': 8 },
          remarks: 'Step 4 family reconciliation check'
        },
        'tok-secondary'
      );
      assert.equal(rClose.status, 201);
      assert.equal(rClose.body.closing?.grossFeeCashCollections, 7000);
      assert.equal(rClose.body.closing?.refundsOutflow, 0);
      assert.equal(rClose.body.closing?.pettyCashOutflow, 0);
      assert.equal(rClose.body.closing?.expectedClosingCash, 8000);
      assert.equal(rClose.body.closing?.variance, 0);
      assert.equal(rClose.body.closing?.status, 'CLOSED');
    } finally {
      await h.close();
    }
  });

  // S4-17: Browser fail-closed guard on executeFamilyCashFeePayment
  await runTest('S4-17', 'Browser fail-closed guard: executeFamilyCashFeePayment rejects unauthenticated browser call (AUTH_REQUIRED) and sends ONLY childIds to backend API', async () => {
    const origWindow = (globalThis as any).window;
    const origFetch = globalThis.fetch;
    const origCurrentUser = Object.getOwnPropertyDescriptor(auth, 'currentUser');
    try {
      (globalThis as any).window = {};

      // Case A: No currentUser & no idToken -> MUST fail-closed with AUTH_REQUIRED
      let caughtErr: any = null;
      try {
        await executeFamilyCashFeePayment({
          guardianName: 'Ramesh Sharma',
          guardianPhone: '9841000001',
          academicYear: '2083',
          children: [
            {
              id: 'stu-a',
              studentId: 'STU000101',
              name: 'Aarav',
              class: '8',
              previousYearDue: 0,
              currentYearDue: 1000,
              totalDue: 1000,
              bills: []
            }
          ],
          cashTendered: 1000
        });
      } catch (e) {
        caughtErr = e;
      }
      assert.ok(caughtErr);
      assert.equal(caughtErr.code, 'AUTH_REQUIRED');

      // Case B: Authenticated with idToken -> calls POST /api/fees/payments/execute-family-cash with ONLY childIds
      let capturedUrl = '';
      let capturedBody: any = null;
      let capturedAuth = '';
      (globalThis as any).fetch = async (url: string, init: any) => {
        capturedUrl = url;
        capturedAuth = init?.headers?.Authorization || '';
        capturedBody = JSON.parse(init?.body || '{}');
        return {
          ok: true,
          status: 201,
          json: async () => ({
            success: true,
            result: {
              success: true,
              txId: 'TXN_RCP2083000001',
              transactionId: 'TXN_RCP2083000001',
              receiptNo: 'RCP-2083-000001',
              breakdown: { amountApplied: 1000 }
            }
          })
        };
      };

      const res = await executeFamilyCashFeePayment({
        guardianName: 'Ramesh Sharma',
        guardianPhone: '9841000001',
        academicYear: '2083',
        children: [
          {
            id: 'stu-a',
            studentId: 'STU000101',
            name: 'Aarav',
            class: '8',
            previousYearDue: 0,
            currentYearDue: 99999,
            totalDue: 99999,
            bills: [{ id: 'fake-bill', dueAmount: 1 }]
          }
        ],
        cashTendered: 1000,
        idempotencyKey: 'FAM_BROWSER_TEST',
        idToken: 'fake-browser-jwt'
      });
      assert.equal(res.receiptNo, 'RCP-2083-000001');
      assert.equal(capturedUrl, '/api/fees/payments/execute-family-cash');
      assert.equal(capturedAuth, 'Bearer fake-browser-jwt');
      assert.deepEqual(capturedBody.childIds, ['stu-a']);
      assert.equal(capturedBody.children, undefined);
      assert.equal(capturedBody.method, 'Cash');
    } finally {
      if (origWindow === undefined) delete (globalThis as any).window;
      else (globalThis as any).window = origWindow;
      globalThis.fetch = origFetch;
      if (origCurrentUser) Object.defineProperty(auth, 'currentUser', origCurrentUser);
    }
  });

  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n=== STEP 4 SUMMARY: ${passed}/${results.length} PASSED, ${failed} FAILED ===\n`);
  if (failed > 0) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('Fatal error in Step 4 suite:', err);
  process.exit(1);
});
