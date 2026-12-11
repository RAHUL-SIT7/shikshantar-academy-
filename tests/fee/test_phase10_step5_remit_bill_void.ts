/**
 * SHIKSHANTAR ERP — PHASE 10 STEP 5 VERIFICATION SUITE (NEW-02)
 * Server-Authoritative `POST /api/fees/remit-bills/void`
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
import fs from 'node:fs';
import path from 'node:path';

import { createApp } from '../../server';
import {
  computeServerApprovalPayloadHash,
  generateSingleUseApprovalToken,
  hashApprovalToken
} from '../../api/_lib/feeGovernanceCrypto';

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
    'stu-1': {
      fullName: 'Aarav Sharma',
      role: 'student',
      class: '8',
      permanentStudentId: 'STU000201',
      advanceBalance: 1500,
      status: 'active'
    },
    'stu-2': {
      fullName: 'Sita Gurung',
      role: 'student',
      class: '6',
      permanentStudentId: 'STU000202',
      advanceBalance: 500,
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

  const post = (urlPath: string, body: any, token?: string): Promise<{ status: number; body: any }> => {
    const payload = JSON.stringify(body ?? {});
    const headers: Record<string, string | number> = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload),
      Connection: 'close'
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    return new Promise((resolve, reject) => {
      const req = http.request(
        { hostname: '127.0.0.1', port: address.port, path: urlPath, method: 'POST', headers },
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
  if (!memDb._store.has('fee_approval_requests')) memDb._store.set('fee_approval_requests', new Map());
  memDb._store.get('fee_approval_requests')!.set(opts.requestId, {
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
  console.log('\n=== PHASE 10 STEP 5 VERIFICATION SUITE: POST /api/fees/remit-bills/void ===\n');

  // S5-01: RBAC
  await runTest('S5-01', 'RBAC: Rejects unauthenticated (401), teacher (403), and student (403)', async () => {
    const h = await startHarness({
      remitBills: {
        b1: { billNo: 'RMB-2083-001', studentId: 'stu-1', studentName: 'Aarav Sharma', class: '8', academicYear: '2083', totalAmount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' }
      }
    });
    try {
      const payload = { billIds: ['b1'], reason: 'Wrong fee structure applied' };
      assert.equal((await h.post('/api/fees/remit-bills/void', payload)).status, 401);
      assert.equal((await h.post('/api/fees/remit-bills/void', payload, 'tok-teacher')).status, 403);
      assert.equal((await h.post('/api/fees/remit-bills/void', payload, 'tok-student')).status, 403);
      assert.equal(h.memDb._store.get('remitBills')?.get('b1')?.status, 'pending');
    } finally {
      await h.close();
    }
  });

  // S5-02: Input validation
  await runTest('S5-02', 'Validation: Rejects empty/dup/invalid billIds, short reason, invalid/future BS dates, and missing bill (404)', async () => {
    const h = await startHarness({
      remitBills: {
        b1: { billNo: 'RMB-2083-001', studentId: 'stu-1', studentName: 'Aarav Sharma', class: '8', academicYear: '2083', totalAmount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' }
      }
    });
    try {
      assert.equal((await h.post('/api/fees/remit-bills/void', { billIds: [], reason: 'Valid reason' }, 'tok-primary')).body.code, 'INVALID_BILL_IDS');
      assert.equal((await h.post('/api/fees/remit-bills/void', { billIds: ['b1', 'b1'], reason: 'Valid reason' }, 'tok-primary')).body.code, 'DUPLICATE_BILL_ID');
      assert.equal((await h.post('/api/fees/remit-bills/void', { billIds: ['bad/id'], reason: 'Valid reason' }, 'tok-primary')).body.code, 'INVALID_BILL_ID');
      assert.equal((await h.post('/api/fees/remit-bills/void', { billIds: ['b1'], reason: 'no' }, 'tok-primary')).body.code, 'VOID_REASON_REQUIRED');
      assert.equal((await h.post('/api/fees/remit-bills/void', { billIds: ['b1'], reason: 'Valid reason', businessDateBS: 'bad-date' }, 'tok-primary')).body.code, 'INVALID_BS_DATE');
      assert.equal((await h.post('/api/fees/remit-bills/void', { billIds: ['b1'], reason: 'Valid reason', businessDateBS: '2099-01-01' }, 'tok-primary')).body.code, 'FUTURE_DATE_NOT_ALLOWED');
      const r404 = await h.post('/api/fees/remit-bills/void', { billIds: ['missing-bill'], reason: 'Valid reason' }, 'tok-primary');
      assert.equal(r404.status, 404);
      assert.equal(r404.body.code, 'BILL_NOT_FOUND');
    } finally {
      await h.close();
    }
  });

  // S5-03: Secondary Admin without token rejected
  await runTest('S5-03', 'Authorization: Secondary Admin without bound BILL_VOID token is rejected (403 PRIMARY_APPROVAL_REQUIRED)', async () => {
    const h = await startHarness({
      remitBills: {
        b1: { billNo: 'RMB-2083-001', studentId: 'stu-1', studentName: 'Aarav Sharma', class: '8', academicYear: '2083', totalAmount: 4500, paidAmount: 0, dueAmount: 4500, status: 'pending' }
      }
    });
    try {
      const r = await h.post(
        '/api/fees/remit-bills/void',
        { billIds: ['b1'], reason: 'Duplicate bill generated in error', businessDateBS: '2083-01-16' },
        'tok-secondary'
      );
      assert.equal(r.status, 403);
      assert.equal(r.body.code, 'PRIMARY_APPROVAL_REQUIRED');
      assert.equal(r.body.suggestedTargetId, 'b1');
      assert.equal(r.body.totalAmount, 4500);
      assert.equal(r.body.studentId, 'stu-1');
      assert.equal(h.memDb._store.get('remitBills')?.get('b1')?.status, 'pending');
    } finally {
      await h.close();
    }
  });

  // S5-04: Primary Admin open-day unpaid single bill void + reissue audit + lock release + advance preservation
  await runTest('S5-04', 'Unpaid bill void (Primary Admin): Soft-voids bill, studentFees, billItems & matching locks; preserves advanceBalance & writes immutable audit', async () => {
    const h = await startHarness({
      remitBills: {
        b1: {
          billNo: 'RMB-2083-010',
          studentId: 'stu-1',
          studentName: 'Aarav Sharma',
          class: '8',
          academicYear: '2083',
          coveredMonths: ['Baisakh', 'Jestha'],
          itemizedCharges: [{ name: 'Annual Fee', total: 2000 }, { name: 'Tuition Fee', total: 4000 }],
          totalAmount: 6000,
          paidAmount: 0,
          dueAmount: 6000,
          status: 'pending'
        }
      },
      studentFees: {
        sf1: { studentId: 'stu-1', remitBillId: 'b1', month: 'Baisakh', amount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' },
        sf2: { studentId: 'stu-1', remitBillId: 'b1', month: 'Jestha', amount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' }
      },
      billItems: {
        bi1: { remitBillId: 'b1', studentId: 'stu-1', month: 'Baisakh', amount: 3000, status: 'active' }
      },
      billing_month_locks: {
        '2083_stu-1_01_Baisakh': { billId: 'b1', status: 'active' },
        '2083_stu-1_02_Jestha': { billId: 'b1', status: 'active' }
      },
      annual_fee_locks: {
        '2083_stu-1': { billId: 'b1', status: 'active' }
      }
    });
    try {
      const r = await h.post(
        '/api/fees/remit-bills/void',
        { billIds: ['b1'], reason: 'Incorrect scholarship deduction', shouldReissue: true, businessDateBS: '2083-01-16' },
        'tok-primary'
      );
      assert.equal(r.status, 200);
      assert.equal(r.body.success, true);
      assert.equal(r.body.voidedCount, 1);
      assert.equal(r.body.studentFeesVoided, 2);
      assert.equal(r.body.billItemsVoided, 1);
      assert.equal(r.body.locksReleased, 3);

      // Soft-void (preserved, NOT deleted!)
      const bDoc = h.memDb._store.get('remitBills')?.get('b1');
      assert.ok(bDoc);
      assert.equal(bDoc.status, 'void');
      assert.equal(bDoc.physicalPostingStatus, 'Correction Required');
      assert.equal(bDoc.voidedAtBS, '2083-01-16');

      assert.equal(h.memDb._store.get('studentFees')?.get('sf1')?.status, 'void');
      assert.equal(h.memDb._store.get('studentFees')?.get('sf2')?.status, 'void');
      assert.equal(h.memDb._store.get('billItems')?.get('bi1')?.status, 'void');
      assert.equal(h.memDb._store.get('billing_month_locks')?.get('2083_stu-1_01_Baisakh')?.status, 'void');
      assert.equal(h.memDb._store.get('billing_month_locks')?.get('2083_stu-1_02_Jestha')?.status, 'void');
      assert.equal(h.memDb._store.get('annual_fee_locks')?.get('2083_stu-1')?.status, 'void');

      // Advance balance untouched!
      assert.equal(h.memDb._store.get('users')?.get('stu-1')?.advanceBalance, 1500);

      // Immutable audit logs written
      assert.equal(h.memDb._store.get('audit_logs')?.size, 1);
      assert.equal(h.memDb._store.get('ledger_audit_logs')?.size, 1);
      const auditEntry = Array.from(h.memDb._store.get('audit_logs')?.values() || [])[0];
      assert.equal(auditEntry?.action, 'BILL_VOIDED_FOR_REISSUE');
    } finally {
      await h.close();
    }
  });

  // S5-05: Paid & partially paid bill protection
  await runTest('S5-05', 'Paid-bill guard: Rejects paid, partial, paidAmount>0, active transactionId, active linked tx, and paid linked studentFees (409 BILL_HAS_PAYMENTS)', async () => {
    const h = await startHarness({
      remitBills: {
        'b-paid': { billNo: 'RMB-P1', studentId: 'stu-1', academicYear: '2083', totalAmount: 3000, paidAmount: 3000, dueAmount: 0, status: 'paid' },
        'b-partial': { billNo: 'RMB-P2', studentId: 'stu-1', academicYear: '2083', totalAmount: 3000, paidAmount: 1000, dueAmount: 2000, status: 'partial' },
        'b-paidamt-only': { billNo: 'RMB-P3', studentId: 'stu-1', academicYear: '2083', totalAmount: 3000, paidAmount: 500, dueAmount: 2500, status: 'pending' },
        'b-txid': { billNo: 'RMB-P4', studentId: 'stu-1', academicYear: '2083', totalAmount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending', transactionId: 'TX_ACTIVE_1' },
        'b-linkedtx': { billNo: 'RMB-P5', studentId: 'stu-1', academicYear: '2083', totalAmount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' },
        'b-paidfee': { billNo: 'RMB-P6', studentId: 'stu-1', academicYear: '2083', totalAmount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' }
      },
      transactions: {
        TX_ACTIVE_1: { id: 'TX_ACTIVE_1', status: 'SUCCESS', amount: 3000 },
        TX_LINKED_5: { id: 'TX_LINKED_5', remitBillId: 'b-linkedtx', status: 'SUCCESS', amount: 3000 }
      },
      studentFees: {
        sf6: { studentId: 'stu-1', remitBillId: 'b-paidfee', amount: 3000, paidAmount: 1000, dueAmount: 2000, status: 'partial' }
      }
    });
    try {
      for (const bid of ['b-paid', 'b-partial', 'b-paidamt-only', 'b-txid', 'b-linkedtx', 'b-paidfee']) {
        const r = await h.post(
          '/api/fees/remit-bills/void',
          { billIds: [bid], reason: 'Attempting to void paid bill', businessDateBS: '2083-01-16' },
          'tok-primary'
        );
        assert.equal(r.status, 409, `Expected 409 for ${bid}, got ${r.status}`);
        assert.equal(r.body.code, 'BILL_HAS_PAYMENTS');
        assert.notEqual(h.memDb._store.get('remitBills')?.get(bid)?.status, 'void');
      }
    } finally {
      await h.close();
    }
  });

  // S5-06: Bill whose payment was previously cancelled via audited cancellation workflow CAN be voided while preserving historical cancelled tx
  await runTest('S5-06', 'Post-cancellation workflow: Bill with CANCELLED historical transaction and paidAmount=0 can be voided while preserving historical tx', async () => {
    const h = await startHarness({
      remitBills: {
        'b-rev': { billNo: 'RMB-REV-1', studentId: 'stu-1', academicYear: '2083', totalAmount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending', transactionId: 'TX_CANCELLED_1' }
      },
      transactions: {
        TX_CANCELLED_1: { id: 'TX_CANCELLED_1', remitBillId: 'b-rev', status: 'CANCELLED', amount: 3000 }
      },
      studentFees: {
        'sf-rev': { studentId: 'stu-1', remitBillId: 'b-rev', amount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' }
      }
    });
    try {
      const r = await h.post(
        '/api/fees/remit-bills/void',
        { billIds: ['b-rev'], reason: 'Voiding bill after audited payment cancellation', businessDateBS: '2083-01-16' },
        'tok-primary'
      );
      assert.equal(r.status, 200);
      assert.equal(h.memDb._store.get('remitBills')?.get('b-rev')?.status, 'void');
      assert.equal(h.memDb._store.get('studentFees')?.get('sf-rev')?.status, 'void');
      // Historical cancelled transaction preserved untouched!
      assert.equal(h.memDb._store.get('transactions')?.get('TX_CANCELLED_1')?.status, 'CANCELLED');
    } finally {
      await h.close();
    }
  });

  // S5-07: Bulk void atomicity (1 unpaid + 1 paid -> ENTIRE batch rejected, zero partial writes)
  await runTest('S5-07', 'Bulk atomicity: Mixing 1 unpaid + 1 paid bill rejects entire batch (409) with zero partial mutations', async () => {
    const h = await startHarness({
      remitBills: {
        'b-unpaid': { billNo: 'RMB-U1', studentId: 'stu-1', academicYear: '2083', coveredMonths: ['Baisakh'], totalAmount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' },
        'b-paid': { billNo: 'RMB-P1', studentId: 'stu-2', academicYear: '2083', coveredMonths: ['Baisakh'], totalAmount: 3000, paidAmount: 3000, dueAmount: 0, status: 'paid' }
      },
      studentFees: {
        'sf-u1': { studentId: 'stu-1', remitBillId: 'b-unpaid', amount: 3000, paidAmount: 0, dueAmount: 3000, status: 'pending' }
      },
      billing_month_locks: {
        '2083_stu-1_Baisakh': { billId: 'b-unpaid', status: 'active' }
      }
    });
    try {
      const r = await h.post(
        '/api/fees/remit-bills/void',
        { billIds: ['b-unpaid', 'b-paid'], reason: 'Bulk void mixed batch', businessDateBS: '2083-01-16' },
        'tok-primary'
      );
      assert.equal(r.status, 409);
      assert.equal(r.body.code, 'BILL_HAS_PAYMENTS');
      // Unpaid bill, its studentFee, and its lock MUST remain untouched!
      assert.equal(h.memDb._store.get('remitBills')?.get('b-unpaid')?.status, 'pending');
      assert.equal(h.memDb._store.get('studentFees')?.get('sf-u1')?.status, 'pending');
      assert.equal(h.memDb._store.get('billing_month_locks')?.get('2083_stu-1_Baisakh')?.status, 'active');
    } finally {
      await h.close();
    }
  });

  // S5-08: Bulk unpaid void by Primary Admin
  await runTest('S5-08', 'Bulk unpaid void (Primary Admin): Soft-voids all bills/fees/locks and records per-bill + BULK_BILLS_VOIDED audits', async () => {
    const h = await startHarness({
      remitBills: {
        b1: { billNo: 'RMB-1', studentId: 'stu-1', studentName: 'Aarav', academicYear: '2083', coveredMonths: ['Baisakh'], totalAmount: 3000, paidAmount: 0, status: 'pending' },
        b2: { billNo: 'RMB-2', studentId: 'stu-2', studentName: 'Sita', academicYear: '2083', coveredMonths: ['Baisakh'], totalAmount: 2500, paidAmount: 0, status: 'pending' }
      },
      studentFees: {
        sf1: { studentId: 'stu-1', remitBillId: 'b1', amount: 3000, paidAmount: 0, status: 'pending' },
        sf2: { studentId: 'stu-2', remitBillId: 'b2', amount: 2500, paidAmount: 0, status: 'pending' }
      },
      billing_month_locks: {
        '2083_stu-1_Baisakh': { billId: 'b1', status: 'active' },
        '2083_stu-2_Baisakh': { billId: 'b2', status: 'active' }
      }
    });
    try {
      const r = await h.post(
        '/api/fees/remit-bills/void',
        { billIds: ['b1', 'b2'], reason: 'Bulk void draft bills before rate fix', businessDateBS: '2083-01-16' },
        'tok-primary'
      );
      assert.equal(r.status, 200);
      assert.equal(r.body.voidedCount, 2);
      assert.equal(r.body.totalAmountVoided, 5500);
      assert.equal(r.body.locksReleased, 2);
      assert.equal(h.memDb._store.get('remitBills')?.get('b1')?.status, 'void');
      assert.equal(h.memDb._store.get('remitBills')?.get('b2')?.status, 'void');
      // 2 per-bill + 1 bulk summary = 3 audit records
      assert.equal(h.memDb._store.get('audit_logs')?.size, 3);
      assert.equal(h.memDb._store.get('ledger_audit_logs')?.size, 3);
    } finally {
      await h.close();
    }
  });

  // S5-09: Secondary Admin with valid bound BILL_VOID approval token (single + bulk)
  await runTest('S5-09', 'Secondary Admin with valid bound BILL_VOID token succeeds for both single & bulk void and atomically consumes token', async () => {
    const h = await startHarness({
      remitBills: {
        'b-s': { billNo: 'RMB-S1', studentId: 'stu-1', studentName: 'Aarav', academicYear: '2083', totalAmount: 3000, paidAmount: 0, status: 'pending' },
        'b-k1': { billNo: 'RMB-K1', studentId: 'stu-1', studentName: 'Aarav', academicYear: '2083', totalAmount: 1000, paidAmount: 0, status: 'pending' },
        'b-k2': { billNo: 'RMB-K2', studentId: 'stu-2', studentName: 'Sita', academicYear: '2083', totalAmount: 2000, paidAmount: 0, status: 'pending' }
      }
    });
    try {
      // Single bill with VoidRemitBillModal-style extra payload
      const tokSingle = seedBoundApproval(h.memDb, {
        requestId: 'req-single',
        operationType: 'BILL_VOID',
        studentId: 'stu-1',
        targetId: 'b-s',
        amount: 3000,
        extra: { billNo: 'RMB-S1', shouldReissue: true }
      });
      const r1 = await h.post(
        '/api/fees/remit-bills/void',
        { billIds: ['b-s'], reason: 'Reissue with scholarship', shouldReissue: true, businessDateBS: '2083-01-16', approvalRequestId: 'req-single', approvalToken: tokSingle },
        'tok-secondary'
      );
      assert.equal(r1.status, 200);
      assert.equal(h.memDb._store.get('fee_approval_requests')?.get('req-single')?.status, 'CONSUMED');
      assert.equal(h.memDb._store.get('remitBills')?.get('b-s')?.approvalRequestId, 'req-single');

      // Bulk: first probe to get server suggestedTargetId & totalAmount
      const rProbe = await h.post(
        '/api/fees/remit-bills/void',
        { billIds: ['b-k1', 'b-k2'], reason: 'Bulk void test', businessDateBS: '2083-01-16' },
        'tok-secondary'
      );
      assert.equal(rProbe.status, 403);
      assert.equal(rProbe.body.code, 'PRIMARY_APPROVAL_REQUIRED');
      assert.equal(rProbe.body.totalAmount, 3000);

      const tokBulk = seedBoundApproval(h.memDb, {
        requestId: 'req-bulk',
        operationType: 'BILL_VOID',
        studentId: '',
        targetId: rProbe.body.suggestedTargetId,
        amount: rProbe.body.totalAmount
      });
      const r2 = await h.post(
        '/api/fees/remit-bills/void',
        { billIds: ['b-k1', 'b-k2'], reason: 'Bulk void approved', businessDateBS: '2083-01-16', approvalRequestId: 'req-bulk', approvalToken: tokBulk },
        'tok-secondary'
      );
      assert.equal(r2.status, 200);
      assert.equal(r2.body.voidedCount, 2);
      assert.equal(h.memDb._store.get('fee_approval_requests')?.get('req-bulk')?.status, 'CONSUMED');
    } finally {
      await h.close();
    }
  });

  // S5-10: Bound BILL_VOID token negative checks
  await runTest('S5-10', 'Token security: Rejects wrong op, target, studentId, forged amount, tampered token, and expired token (transitions to EXPIRED)', async () => {
    const h = await startHarness({
      remitBills: {
        b1: { billNo: 'RMB-1', studentId: 'stu-1', academicYear: '2083', totalAmount: 4000, paidAmount: 0, status: 'pending' }
      }
    });
    try {
      const tokWrongOp = seedBoundApproval(h.memDb, { requestId: 'r-op', operationType: 'FEE_REFUND', studentId: 'stu-1', targetId: 'b1', amount: 4000 });
      assert.equal((await h.post('/api/fees/remit-bills/void', { billIds: ['b1'], reason: 'Valid reason', approvalRequestId: 'r-op', approvalToken: tokWrongOp }, 'tok-secondary')).body.code, 'OPERATION_MISMATCH');

      const tokWrongTgt = seedBoundApproval(h.memDb, { requestId: 'r-tgt', operationType: 'BILL_VOID', studentId: 'stu-1', targetId: 'b-other', amount: 4000 });
      assert.equal((await h.post('/api/fees/remit-bills/void', { billIds: ['b1'], reason: 'Valid reason', approvalRequestId: 'r-tgt', approvalToken: tokWrongTgt }, 'tok-secondary')).body.code, 'TARGET_MISMATCH');

      const tokWrongStu = seedBoundApproval(h.memDb, { requestId: 'r-stu', operationType: 'BILL_VOID', studentId: 'stu-2', targetId: 'b1', amount: 4000 });
      assert.equal((await h.post('/api/fees/remit-bills/void', { billIds: ['b1'], reason: 'Valid reason', approvalRequestId: 'r-stu', approvalToken: tokWrongStu }, 'tok-secondary')).body.code, 'STUDENT_MISMATCH');

      const tokWrongAmt = seedBoundApproval(h.memDb, { requestId: 'r-amt', operationType: 'BILL_VOID', studentId: 'stu-1', targetId: 'b1', amount: 1000 });
      assert.equal((await h.post('/api/fees/remit-bills/void', { billIds: ['b1'], reason: 'Valid reason', approvalRequestId: 'r-amt', approvalToken: tokWrongAmt }, 'tok-secondary')).status, 403);

      const tokValid = seedBoundApproval(h.memDb, { requestId: 'r-tamper', operationType: 'BILL_VOID', studentId: 'stu-1', targetId: 'b1', amount: 4000 });
      assert.equal((await h.post('/api/fees/remit-bills/void', { billIds: ['b1'], reason: 'Valid reason', approvalRequestId: 'r-tamper', approvalToken: `${tokValid}Z` }, 'tok-secondary')).status, 403);

      const tokExp = seedBoundApproval(h.memDb, { requestId: 'r-exp', operationType: 'BILL_VOID', studentId: 'stu-1', targetId: 'b1', amount: 4000, expiresOffsetMs: -60_000 });
      const rExp = await h.post('/api/fees/remit-bills/void', { billIds: ['b1'], reason: 'Valid reason', approvalRequestId: 'r-exp', approvalToken: tokExp }, 'tok-secondary');
      assert.equal(rExp.status, 403);
      assert.equal(rExp.body.code, 'EXPIRED');
      assert.equal(h.memDb._store.get('fee_approval_requests')?.get('r-exp')?.status, 'EXPIRED');

      // Bill remains untouched
      assert.equal(h.memDb._store.get('remitBills')?.get('b1')?.status, 'pending');
    } finally {
      await h.close();
    }
  });

  // S5-11: Duplicate & already-voided prevention
  await runTest('S5-11', 'Duplicate prevention: Blocks re-voiding an already voided bill (409 BILL_ALREADY_VOIDED) and reused idempotencyKey (409 DUPLICATE_BILL_VOID)', async () => {
    const h = await startHarness({
      remitBills: {
        b1: { billNo: 'RMB-1', studentId: 'stu-1', academicYear: '2083', totalAmount: 2000, paidAmount: 0, status: 'pending' },
        b2: { billNo: 'RMB-2', studentId: 'stu-2', academicYear: '2083', totalAmount: 2000, paidAmount: 0, status: 'pending' }
      }
    });
    try {
      const r1 = await h.post(
        '/api/fees/remit-bills/void',
        { billIds: ['b1'], reason: 'First void attempt', idempotencyKey: 'VOID_IDEM_KEY_1', businessDateBS: '2083-01-16' },
        'tok-primary'
      );
      assert.equal(r1.status, 200);

      // Re-voiding b1 with new key -> BILL_ALREADY_VOIDED
      const r2 = await h.post(
        '/api/fees/remit-bills/void',
        { billIds: ['b1'], reason: 'Second void attempt', idempotencyKey: 'VOID_IDEM_KEY_2', businessDateBS: '2083-01-16' },
        'tok-primary'
      );
      assert.equal(r2.status, 409);
      assert.equal(r2.body.code, 'BILL_ALREADY_VOIDED');

      // Reusing VOID_IDEM_KEY_1 on b2 -> DUPLICATE_BILL_VOID
      const r3 = await h.post(
        '/api/fees/remit-bills/void',
        { billIds: ['b2'], reason: 'Reused idempotency key', idempotencyKey: 'VOID_IDEM_KEY_1', businessDateBS: '2083-01-16' },
        'tok-primary'
      );
      assert.equal(r3.status, 409);
      assert.equal(r3.body.code, 'DUPLICATE_BILL_VOID');
      assert.equal(h.memDb._store.get('remitBills')?.get('b2')?.status, 'pending');
    } finally {
      await h.close();
    }
  });

  // S5-12: Concurrency race on same unpaid bill (5 parallel requests)
  await runTest('S5-12', 'Concurrency: 5 parallel void requests on same unpaid bill yield strictly 1 success (200) and 4 conflicts (409)', async () => {
    const h = await startHarness({
      remitBills: {
        b1: { billNo: 'RMB-RACE', studentId: 'stu-1', academicYear: '2083', totalAmount: 2000, paidAmount: 0, status: 'pending' }
      }
    });
    try {
      const replies = await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          h.post(
            '/api/fees/remit-bills/void',
            { billIds: ['b1'], reason: `Concurrent void ${i}`, businessDateBS: '2083-01-16' },
            'tok-primary'
          )
        )
      );
      assert.equal(replies.filter((r) => r.status === 200).length, 1);
      assert.equal(replies.filter((r) => r.status === 409 && r.body.code === 'BILL_ALREADY_VOIDED').length, 4);
      assert.equal(h.memDb._store.get('audit_logs')?.size, 1);
    } finally {
      await h.close();
    }
  });

  // S5-13: Concurrent approval token replay (5 parallel Secondary Admin requests sharing 1 token)
  await runTest('S5-13', 'Token replay concurrency: 5 parallel requests sharing 1 BILL_VOID token yield strictly 1 success (200) and 4 rejections', async () => {
    const h = await startHarness({
      remitBills: {
        b1: { billNo: 'RMB-1', studentId: 'stu-1', academicYear: '2083', totalAmount: 2000, paidAmount: 0, status: 'pending' }
      }
    });
    try {
      const tok = seedBoundApproval(h.memDb, {
        requestId: 'req-race-tok',
        operationType: 'BILL_VOID',
        studentId: 'stu-1',
        targetId: 'b1',
        amount: 2000
      });
      const replies = await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          h.post(
            '/api/fees/remit-bills/void',
            { billIds: ['b1'], reason: `Token replay ${i}`, approvalRequestId: 'req-race-tok', approvalToken: tok, businessDateBS: '2083-01-16' },
            'tok-secondary'
          )
        )
      );
      assert.equal(replies.filter((r) => r.status === 200).length, 1);
      assert.equal(replies.filter((r) => r.status === 409 || r.status === 403).length, 4);
      assert.equal(h.memDb._store.get('fee_approval_requests')?.get('req-race-tok')?.status, 'CONSUMED');
    } finally {
      await h.close();
    }
  });

  // S5-14: Closed-day restriction (even Primary Admin without token rejected)
  await runTest('S5-14', 'Closed-day guard: Rejects unapproved bill void on CLOSED/LOCKED BS date (403 DAILY_CASH_CLOSED) even for Primary Admin', async () => {
    const h = await startHarness({
      daily_cash_closings: {
        '2083-01-16': { dateBS: '2083-01-16', status: 'CLOSED', isLocked: true }
      },
      remitBills: {
        b1: { billNo: 'RMB-C1', studentId: 'stu-1', academicYear: '2083', totalAmount: 3000, paidAmount: 0, status: 'pending' }
      }
    });
    try {
      const rPrimary = await h.post(
        '/api/fees/remit-bills/void',
        { billIds: ['b1'], reason: 'Trying to void on closed day', businessDateBS: '2083-01-16' },
        'tok-primary'
      );
      assert.equal(rPrimary.status, 403);
      assert.equal(rPrimary.body.code, 'DAILY_CASH_CLOSED');
      assert.equal(rPrimary.body.dateBS, '2083-01-16');
      assert.equal(rPrimary.body.suggestedTargetId, 'b1');
      assert.equal(h.memDb._store.get('remitBills')?.get('b1')?.status, 'pending');
    } finally {
      await h.close();
    }
  });

  // S5-15: Closed-day bound approval + extra.dateBS mismatch check
  await runTest('S5-15', 'Closed-day bound approval: Rejects wrong extra.dateBS (403); succeeds with valid bound token and consumes token atomically', async () => {
    const h = await startHarness({
      daily_cash_closings: {
        '2083-01-16': { dateBS: '2083-01-16', status: 'CLOSED', isLocked: true }
      },
      remitBills: {
        b1: { billNo: 'RMB-C1', studentId: 'stu-1', academicYear: '2083', totalAmount: 3000, paidAmount: 0, status: 'pending' }
      }
    });
    try {
      const tokWrongDate = seedBoundApproval(h.memDb, {
        requestId: 'req-bad-date',
        operationType: 'BILL_VOID',
        studentId: 'stu-1',
        targetId: 'b1',
        amount: 3000,
        extra: { dateBS: '2083-01-15' }
      });
      const rBad = await h.post(
        '/api/fees/remit-bills/void',
        { billIds: ['b1'], reason: 'Closed day void wrong date', businessDateBS: '2083-01-16', approvalRequestId: 'req-bad-date', approvalToken: tokWrongDate },
        'tok-secondary'
      );
      assert.equal(rBad.status, 403);
      assert.equal(rBad.body.code, 'TARGET_MISMATCH');

      const tokGood = seedBoundApproval(h.memDb, {
        requestId: 'req-closed-good',
        operationType: 'BILL_VOID',
        studentId: 'stu-1',
        targetId: 'b1',
        amount: 3000,
        extra: { dateBS: '2083-01-16' }
      });
      const rOk = await h.post(
        '/api/fees/remit-bills/void',
        { billIds: ['b1'], reason: 'Authorized closed-day bill void', businessDateBS: '2083-01-16', approvalRequestId: 'req-closed-good', approvalToken: tokGood },
        'tok-secondary'
      );
      assert.equal(rOk.status, 200);
      assert.equal(h.memDb._store.get('remitBills')?.get('b1')?.status, 'void');
      assert.equal(h.memDb._store.get('fee_approval_requests')?.get('req-closed-good')?.status, 'CONSUMED');
    } finally {
      await h.close();
    }
  });

  // S5-16: Strict lock ownership isolation & zero legacy Client-SDK void paths in UI
  await runTest('S5-16', 'Lock isolation & UI migration check: Voiding Bill A never touches Bill B or Student 2 locks; UI callers have zero Client-SDK bill void writes', async () => {
    const h = await startHarness({
      remitBills: {
        'bill-a': {
          billNo: 'RMB-A',
          studentId: 'stu-1',
          academicYear: '2083',
          coveredMonths: ['Baisakh', 'Jestha'],
          totalAmount: 4000,
          paidAmount: 0,
          status: 'pending'
        },
        'bill-b': {
          billNo: 'RMB-B',
          studentId: 'stu-1',
          academicYear: '2083',
          coveredMonths: ['Ashadh'],
          totalAmount: 2000,
          paidAmount: 0,
          status: 'pending'
        }
      },
      billing_month_locks: {
        '2083_stu-1_01_Baisakh': { billId: 'bill-a', status: 'active' },
        '2083_stu-1_02_Jestha': { billId: 'bill-a', status: 'active' },
        // Even if a lock key collides on month name but belongs to bill-b, it MUST NOT be voided!
        '2083_stu-1_03_Ashadh': { billId: 'bill-b', status: 'active' },
        '2083_stu-2_01_Baisakh': { billId: 'other-stu-bill', status: 'active' }
      },
      annual_fee_locks: {
        '2083_stu-1': { billId: 'bill-b', status: 'active' } // Owned by bill-b, NOT bill-a!
      }
    });
    try {
      const r = await h.post(
        '/api/fees/remit-bills/void',
        { billIds: ['bill-a'], reason: 'Voiding only Bill A', businessDateBS: '2083-01-16' },
        'tok-primary'
      );
      assert.equal(r.status, 200);
      assert.equal(r.body.locksReleased, 2);

      assert.equal(h.memDb._store.get('billing_month_locks')?.get('2083_stu-1_01_Baisakh')?.status, 'void');
      assert.equal(h.memDb._store.get('billing_month_locks')?.get('2083_stu-1_02_Jestha')?.status, 'void');
      // Bill B's month lock, Bill B's annual lock, and Student 2's lock MUST remain strictly active!
      assert.equal(h.memDb._store.get('billing_month_locks')?.get('2083_stu-1_03_Ashadh')?.status, 'active');
      assert.equal(h.memDb._store.get('annual_fee_locks')?.get('2083_stu-1')?.status, 'active');
      assert.equal(h.memDb._store.get('billing_month_locks')?.get('2083_stu-2_01_Baisakh')?.status, 'active');

      // Source inspection guard: verify VoidRemitBillModal.tsx has zero Client-SDK writes or consumeFeeApprovalToken
      const modalSrc = fs.readFileSync(path.resolve('src/components/fee_management/VoidRemitBillModal.tsx'), 'utf8');
      assert.equal(modalSrc.includes('writeBatch'), false);
      assert.equal(modalSrc.includes('consumeFeeApprovalToken'), false);
      assert.equal(modalSrc.includes('releaseBillUniquenessLocks'), false);
      assert.equal(modalSrc.includes('executeServerVoidRemitBills'), true);

      const genSrc = fs.readFileSync(path.resolve('src/components/fee_management/RemitBillsGeneratorTab.tsx'), 'utf8');
      assert.equal(genSrc.includes('releaseBillUniquenessLocks'), false);
      assert.equal(genSrc.includes('executeServerVoidRemitBills'), true);
    } finally {
      await h.close();
    }
  });

  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n=== STEP 5 SUMMARY: ${passed}/${results.length} PASSED, ${failed} FAILED ===\n`);
  if (failed > 0) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('Fatal error in Step 5 suite:', err);
  process.exit(1);
});
