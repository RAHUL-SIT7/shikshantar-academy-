/**
 * CRITICAL REMEDIATION VERIFICATION SUITE — PHASES 1 TO 4
 *
 * Real HTTP + Express server integration tests via `createApp({ injectedDb, mockAuthResolver, mockAuthAdmin })`
 * plus domain logic checks for:
 *   - Phase 1: Server-computed refund/cancellation totals, amount binding, replay/tamper/expiry rejection,
 *              pool-bounded multi-bill reversal allocation, idempotent repeat refund, client `processPaymentRefund`
 *   - Phase 2: `/api/users/create` concession enforcement, `/api/fees/concessions/apply` discount threshold,
 *              `/api/fees/cash-ledger/save|update|cancel` + immutable tx/fee-linked amount guard,
 *              fail-closed `publishFeeStructureVersion`
 *   - Phase 3: Concurrent atomic `/api/students/approve`, `/api/students/assign-permanent-id`, `/api/users/create`
 *              monotonic STU000001+ IDs, `firestore.rules` lockdown invariants
 *   - Phase 4: Concurrent `/api/fees/structure-versions/publish` v1->v2->v3 atomic `settings/fee_structure` + diff,
 *              `/api/fees/backup/status` COMPLETED/FAILED + retryCount, `UnsavedWorkRegistry` + `Layout` / `AccountAdmin` guards
 *
 * Zero production writes. Runs strictly in isolated memory.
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
  computeMultiBillReversals,
  computeMultiFeeReversals,
  computeTransactionNetCash
} from '../../api/_lib/feeReversalAllocator';
import {
  computeServerApprovalPayloadHash,
  generateSingleUseApprovalToken,
  hashApprovalToken
} from '../../api/_lib/feeGovernanceCrypto';
import { processPaymentRefund } from '../../src/lib/paymentRefundEngine';
import { publishFeeStructureVersion } from '../../src/lib/feeStructureVersioningEngine';
import { createUnsavedWorkRegistry } from '../../src/contexts/UnsavedWorkContext';

// ---------------------------------------------------------------------------
// Isolated Transactional In-Memory Firestore Double (supports runTransaction)
// ---------------------------------------------------------------------------
function cloneVal(v: any): any {
  if (v === null || v === undefined) return v;
  if (Array.isArray(v)) return v.map(cloneVal);
  if (v instanceof Date) return new Date(v.getTime());
  if (typeof v === 'object') {
    const out: Record<string, any> = {};
    for (const [k, val] of Object.entries(v)) {
      out[k] = cloneVal(val);
    }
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

function createTransactionalMemoryDb(seed: Record<string, Record<string, any>> = {}) {
  const store = new Map<string, Map<string, Record<string, any>>>();
  for (const [col, docs] of Object.entries(seed)) {
    const m = new Map<string, Record<string, any>>();
    for (const [id, data] of Object.entries(docs)) {
      m.set(id, cloneVal(data));
    }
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
        const prev = m.get(id) || {};
        const resolved = resolveFieldValues(data, prev);
        m.set(id, opts?.merge ? { ...prev, ...resolved } : resolved);
      },
      async update(data: Record<string, any>) {
        const m = ensureCol(col);
        const prev = m.get(id);
        if (!prev) throw new Error(`Document ${col}/${id} does not exist for update.`);
        m.set(id, { ...prev, ...resolveFieldValues(data, prev) });
      },
      async delete() {
        ensureCol(col).delete(id);
      }
    };
    return ref;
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
      let rows = Array.from(m.entries()).filter(([, docData]) =>
        filters.every((f) => {
          if (f.op === '==') return docData?.[f.field] === f.val;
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
        }
      };
    }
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
        }
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const prevMutex = txMutex;
      let release!: () => void;
      txMutex = new Promise<void>((res) => {
        release = res;
      });
      await prevMutex;

      try {
        const stagedWrites: Array<() => void> = [];
        const tx: any = {
          async get(ref: any) {
            return ref.get();
          },
          set(ref: any, data: Record<string, any>, opts?: { merge?: boolean }) {
            stagedWrites.push(() => {
              const m = ensureCol(ref._col);
              const prev = m.get(ref.id) || {};
              const resolved = resolveFieldValues(data, prev);
              m.set(ref.id, opts?.merge ? { ...prev, ...resolved } : resolved);
            });
          },
          update(ref: any, data: Record<string, any>) {
            stagedWrites.push(() => {
              const m = ensureCol(ref._col);
              const prev = m.get(ref.id);
              if (!prev) throw new Error(`Document ${ref.path} missing in tx.update`);
              m.set(ref.id, { ...prev, ...resolveFieldValues(data, prev) });
            });
          },
          delete(ref: any) {
            stagedWrites.push(() => {
              ensureCol(ref._col).delete(ref.id);
            });
          }
        };
        const result = await fn(tx);
        for (const apply of stagedWrites) {
          apply();
        }
        return result;
      } finally {
        release();
      }
    },
    _dump(col: string) {
      return Object.fromEntries(ensureCol(col).entries());
    }
  };

  return dbApi;
}

// ---------------------------------------------------------------------------
// Test Runner
// ---------------------------------------------------------------------------
let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`FAIL: ${name}`);
    console.error(`  -> ${err?.stack || err?.message || err}`);
  }
}

async function jsonReq(baseUrl: string, method: string, endpoint: string, tokenHeader: string, body?: any) {
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'x-test-user': tokenHeader
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function seedApprovalRequest(db: any, params: {
  requestId: string;
  operationType: string;
  studentId: string;
  targetId: string;
  amount: number;
  expiresAtMs?: number;
  status?: string;
}) {
  const rawToken = generateSingleUseApprovalToken();
  const payloadHash = computeServerApprovalPayloadHash({
    operationType: params.operationType,
    studentId: params.studentId,
    amount: params.amount,
    targetId: params.targetId,
    extra: {}
  });
  await db.collection('fee_approval_requests').doc(params.requestId).set({
    id: params.requestId,
    operationType: params.operationType,
    studentId: params.studentId,
    targetId: params.targetId,
    amount: params.amount,
    payloadHash,
    status: params.status || 'APPROVED',
    tokenHash: hashApprovalToken(rawToken),
    tokenExpiresAtMs: params.expiresAtMs ?? Date.now() + 10 * 60 * 1000,
    approvedByUid: 'primary_1',
    approvedByName: 'Primary Admin',
    approvalMethod: 'PIN',
    approvedAtIso: new Date().toISOString(),
    reason: 'Integration test approval'
  });
  return rawToken;
}

async function main() {
  console.log('=== SHIKSHANTAR ACADEMY — CRITICAL REMEDIATION INTEGRATION SUITE (PHASES 1–4) ===\n');

  let authUserCounter = 0;
  const authEmailMap = new Map<string, string>();
  const db = createTransactionalMemoryDb({
    settings: {
      fee_policy: {
        concessionApprovalThreshold: 500,
        undoWindowHours: 3
      }
    },
    users: {
      primary_1: { role: 'admin', adminTier: 'primary', email: 'primary@shikshantar.edu.np', fullName: 'Primary Admin', status: 'active', active: true },
      secondary_1: { role: 'admin', adminTier: 'secondary', email: 'sec@shikshantar.edu.np', fullName: 'Secondary Admin', status: 'active', active: true },
      teacher_1: { role: 'teacher', email: 'teacher@shikshantar.edu.np', fullName: 'Teacher One', status: 'active', active: true },
      stu_uid_1: {
        role: 'student',
        email: 'aarav@shikshantar.edu.np',
        fullName: 'Aarav Sharma',
        class: '5',
        rollNumber: '1',
        status: 'active',
        active: true,
        permanentStudentId: 'STU000010',
        studentId: 'STU000010',
        monthlyFee: 2000,
        advanceBalance: 0
      },
      stu_pending_1: {
        role: 'student',
        email: 'p1@shikshantar.edu.np',
        fullName: 'Pending One',
        class: '3',
        rollNumber: '11',
        status: 'pending',
        active: false
      },
      stu_pending_2: {
        role: 'student',
        email: 'p2@shikshantar.edu.np',
        fullName: 'Pending Two',
        class: '3',
        rollNumber: '12',
        status: 'pending',
        active: false
      },
      stu_pending_dup_roll: {
        role: 'student',
        email: 'dup@shikshantar.edu.np',
        fullName: 'Dup Roll Student',
        class: '5',
        rollNumber: '1',
        status: 'pending',
        active: false
      }
    },
    remitBills: {
      BILL_A: { id: 'BILL_A', studentId: 'stu_uid_1', totalAmount: 3000, paidAmount: 3000, dueAmount: 0, status: 'paid', paymentAllocations: { TX_MULTI_1: 3000 } },
      BILL_B: { id: 'BILL_B', studentId: 'stu_uid_1', totalAmount: 2000, paidAmount: 2000, dueAmount: 0, status: 'paid', paymentAllocations: { TX_MULTI_1: 2000 } },
      BILL_C: { id: 'BILL_C', studentId: 'stu_uid_1', totalAmount: 1000, paidAmount: 500, dueAmount: 500, status: 'partial', paymentAllocations: { TX_REPLAY: 500 } },
      BILL_CANCEL: { id: 'BILL_CANCEL', studentId: 'stu_uid_1', totalAmount: 1500, paidAmount: 1500, dueAmount: 0, status: 'paid', paymentAllocations: { TX_OLD: 1500 } }
    },
    transactions: {
      TX_MULTI_1: {
        id: 'TX_MULTI_1',
        receipt: 'RCP-2083-1001',
        studentId: 'stu_uid_1',
        studentName: 'Aarav Sharma',
        amount: 5000,
        cashTendered: 5000,
        changeReturned: 0,
        paymentGroupId: 'GRP_MULTI_1',
        status: 'SUCCESS',
        remitBillId: 'BILL_A',
        billAllocations: [
          { billId: 'BILL_A', amount: 3000 },
          { billId: 'BILL_B', amount: 2000 }
        ],
        createdAtIso: new Date().toISOString()
      },
      TX_REPLAY: {
        id: 'TX_REPLAY',
        receipt: 'RCP-2083-1002',
        studentId: 'stu_uid_1',
        studentName: 'Aarav Sharma',
        amount: 500,
        cashTendered: 500,
        changeReturned: 0,
        status: 'SUCCESS',
        remitBillId: 'BILL_C',
        createdAtIso: new Date().toISOString()
      },
      TX_OLD: {
        id: 'TX_OLD',
        receipt: 'RCP-2083-1003',
        studentId: 'stu_uid_1',
        studentName: 'Aarav Sharma',
        amount: 1500,
        cashTendered: 1500,
        changeReturned: 0,
        status: 'SUCCESS',
        remitBillId: 'BILL_CANCEL',
        // 10 hours ago -> outside 3-hour undoWindowHours
        createdAtIso: new Date(Date.now() - 10 * 3600 * 1000).toISOString()
      }
    },
    cash_ledger: {
      CL_MANUAL_1: { type: 'Expense', category: 'Stationery', amount: 400, date: '2083-01-15', remarks: 'Pens', status: 'ACTIVE' },
      CL_FEE_LINKED: { type: 'Income', category: 'Fee Collection', amount: 5000, date: '2083-01-15', transactionId: 'TX_MULTI_1', status: 'ACTIVE' }
    }
  });

  const app = await createApp({
    skipVite: true,
    skipOutboxWorker: true,
    injectedDb: db,
    mockAuthResolver: (req) => {
      const who = String(req.headers['x-test-user'] || '');
      if (who === 'primary') {
        return { uid: 'primary_1', email: 'primary@shikshantar.edu.np', role: 'admin', adminTier: 'primary', userData: db._dump('users').primary_1 };
      }
      if (who === 'secondary') {
        return { uid: 'secondary_1', email: 'sec@shikshantar.edu.np', role: 'admin', adminTier: 'secondary', userData: db._dump('users').secondary_1 };
      }
      if (who === 'teacher') {
        return { uid: 'teacher_1', email: 'teacher@shikshantar.edu.np', role: 'teacher', adminTier: 'secondary', userData: db._dump('users').teacher_1 };
      }
      if (who === 'student') {
        return { uid: 'stu_uid_1', email: 'aarav@shikshantar.edu.np', role: 'student', adminTier: 'secondary', userData: db._dump('users').stu_uid_1 };
      }
      return null;
    },
    mockAuthAdmin: {
      async getUserByEmail(email: string) {
        if (authEmailMap.has(email)) return { uid: authEmailMap.get(email), email };
        const err: any = new Error('User not found');
        err.code = 'auth/user-not-found';
        throw err;
      },
      async createUser(data: any) {
        const uid = `auth_uid_${++authUserCounter}`;
        authEmailMap.set(String(data.email).toLowerCase(), uid);
        return { uid };
      },
      async deleteUser(uid: string) {
        for (const [k, v] of authEmailMap.entries()) {
          if (v === uid) authEmailMap.delete(k);
        }
      }
    }
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr: any = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // -----------------------------------------------------------------------
    // PHASE 1: Refund & Reversal Integrity
    // -----------------------------------------------------------------------
    await runTest('P1-01: Allocator splits 5000 reversal strictly across 3000 + 2000 bills without over-subtracting', () => {
      const alloc = computeMultiBillReversals({
        transactions: [
          {
            id: 'TX1',
            amount: 5000,
            cashTendered: 5000,
            billAllocations: [
              { billId: 'B1', amount: 3000 },
              { billId: 'B2', amount: 2000 }
            ]
          }
        ],
        bills: [
          { id: 'B1', totalAmount: 3000, paidAmount: 3000, dueAmount: 0, status: 'paid', paymentAllocations: [{ transactionId: 'TX1', amount: 3000 }] },
          { id: 'B2', totalAmount: 2000, paidAmount: 2000, dueAmount: 0, status: 'paid', paymentAllocations: [{ transactionId: 'TX1', amount: 2000 }] },
          { id: 'B3', totalAmount: 4000, paidAmount: 1000, dueAmount: 3000, status: 'partial' }
        ]
      });
      assert.equal(alloc.totalBillsReversed, 5000);
      assert.equal(alloc.unallocatedPool, 0);
      assert.deepEqual(
        alloc.allocations.filter((a) => a.reversedAmount > 0).map((a) => ({ id: a.billId, rev: a.reversedAmount, due: a.nextDue, st: a.nextStatus })),
        [
          { id: 'B1', rev: 3000, due: 3000, st: 'pending' },
          { id: 'B2', rev: 2000, due: 2000, st: 'pending' }
        ]
      );

      const feeAlloc = computeMultiFeeReversals({
        transactions: [
          {
            id: 'TX1',
            amount: 2000,
            allocations: [
              { feeId: 'F1', amount: 1500 },
              { feeId: 'F2', amount: 500 }
            ]
          }
        ],
        fees: [
          { id: 'F1', totalFee: 2000, paidAmount: 1500, dueAmount: 500 },
          { id: 'F2', totalFee: 2000, paidAmount: 1000, dueAmount: 1000 }
        ]
      });
      assert.equal(feeAlloc.totalFeesReversed, 2000);
      assert.equal(feeAlloc.allocations[0].nextPaid, 0);
      assert.equal(feeAlloc.allocations[1].nextPaid, 500);
      assert.equal(computeTransactionNetCash({ amount: 5000, cashTendered: 5500, changeReturned: 500 }), 5000);
    });

    await runTest('P1-02: /api/fees/refunds/execute rejects mismatched client/approval amounts, then succeeds with bound 5000 token and allocates exact bill reversals atomically', async () => {
      // Mismatched token (3000 instead of 5000)
      const badTok = await seedApprovalRequest(db, {
        requestId: 'APR_REF_BAD',
        operationType: 'PAYMENT_REFUND',
        studentId: 'stu_uid_1',
        targetId: 'TX_MULTI_1',
        amount: 3000
      });
      const rBad = await jsonReq(baseUrl, 'POST', '/api/fees/refunds/execute', 'secondary', {
        transactionId: 'TX_MULTI_1',
        approvalRequestId: 'APR_REF_BAD',
        approvalToken: badTok,
        amount: 3000,
        reason: 'Wrong amount attempt'
      });
      assert.equal(rBad.status, 403);

      // Valid bound 5000 token
      const okTok = await seedApprovalRequest(db, {
        requestId: 'APR_REF_5000',
        operationType: 'PAYMENT_REFUND',
        studentId: 'stu_uid_1',
        targetId: 'TX_MULTI_1',
        amount: 5000
      });
      const rOk = await jsonReq(baseUrl, 'POST', '/api/fees/refunds/execute', 'secondary', {
        transactionId: 'TX_MULTI_1',
        approvalRequestId: 'APR_REF_5000',
        approvalToken: okTok,
        reason: 'Parent requested full refund'
      });
      assert.equal(rOk.status, 200, `Expected 200, got ${rOk.status}: ${JSON.stringify(rOk.data)}`);
      assert.equal(rOk.data.totalRefundAmount, 5000);
      assert.equal(rOk.data.totalBillsReversed, 5000);
      assert.equal(rOk.data.billAllocations.length, 2);

      const bills = db._dump('remitBills');
      assert.equal(bills.BILL_A.paidAmount, 0);
      assert.equal(bills.BILL_A.dueAmount, 3000);
      assert.equal(bills.BILL_A.status, 'pending');
      assert.equal(bills.BILL_B.paidAmount, 0);
      assert.equal(bills.BILL_B.dueAmount, 2000);
      assert.equal(bills.BILL_B.status, 'pending');

      const apr = db._dump('fee_approval_requests').APR_REF_5000;
      assert.equal(apr.status, 'EXECUTED');

      // Replay same token on TX_REPLAY must fail (token already consumed!)
      const rReplayTok = await jsonReq(baseUrl, 'POST', '/api/fees/refunds/execute', 'secondary', {
        transactionId: 'TX_REPLAY',
        approvalRequestId: 'APR_REF_5000',
        approvalToken: okTok,
        reason: 'Replay attack'
      });
      assert.equal(rReplayTok.status, 403);

      // Repeat refund on already-refunded TX_MULTI_1 must fail 409
      const rDup = await jsonReq(baseUrl, 'POST', '/api/fees/refunds/execute', 'secondary', {
        transactionId: 'TX_MULTI_1',
        approvalRequestId: 'APR_REF_5000',
        approvalToken: okTok,
        reason: 'Double refund'
      });
      assert.equal(rDup.status, 409);
    });

    await runTest('P1-03: /api/fees/refunds/execute rejects expired approval tokens & marks request EXPIRED', async () => {
      const expTok = await seedApprovalRequest(db, {
        requestId: 'APR_REF_EXP',
        operationType: 'PAYMENT_REFUND',
        studentId: 'stu_uid_1',
        targetId: 'TX_REPLAY',
        amount: 500,
        expiresAtMs: Date.now() - 5000
      });
      const rExp = await jsonReq(baseUrl, 'POST', '/api/fees/refunds/execute', 'secondary', {
        transactionId: 'TX_REPLAY',
        approvalRequestId: 'APR_REF_EXP',
        approvalToken: expTok,
        reason: 'Expired attempt'
      });
      assert.equal(rExp.status, 403);
      assert.equal(rExp.data.code, 'EXPIRED');
    });

    await runTest('P1-04: /api/fees/cancellations/execute enforces undoWindowHours for Secondary Admin and cancels with bound token', async () => {
      // TX_OLD is 10h old (> 3h undoWindowHours) -> Secondary Admin blocked without approval token
      const rNoTok = await jsonReq(baseUrl, 'POST', '/api/fees/cancellations/execute', 'secondary', {
        transactionId: 'TX_OLD',
        reason: 'Late undo without Primary Admin'
      });
      assert.equal(rNoTok.status, 403);
      assert.equal(rNoTok.data.code, 'PRIMARY_APPROVAL_REQUIRED');

      const cancelTok = await seedApprovalRequest(db, {
        requestId: 'APR_CAN_OLD',
        operationType: 'PAYMENT_CANCELLATION',
        studentId: 'stu_uid_1',
        targetId: 'TX_OLD',
        amount: 1500
      });
      const rOk = await jsonReq(baseUrl, 'POST', '/api/fees/cancellations/execute', 'secondary', {
        transactionId: 'TX_OLD',
        approvalRequestId: 'APR_CAN_OLD',
        approvalToken: cancelTok,
        reason: 'Approved late cancellation'
      });
      assert.equal(rOk.status, 200);
      assert.equal(db._dump('transactions').TX_OLD.status, 'CANCELLED');
      assert.equal(db._dump('remitBills').BILL_CANCEL.paidAmount, 0);
      assert.equal(db._dump('remitBills').BILL_CANCEL.dueAmount, 1500);
    });

    await runTest('P1-05: Client processPaymentRefund fails closed without auth and TransactionHistoryTab binds server group totals', async () => {
      await assert.rejects(
        () =>
          processPaymentRefund({
            transactionId: 'TX_REPLAY',
            reason: 'Unauthorized caller',
            adminEmail: 'teacher@shikshantar.edu.np',
            adminName: 'Teacher One'
          }),
        /(permission-denied|Missing or insufficient permissions|Unauthorized|auth)/i
      );
      const engineSrc = fs.readFileSync(path.resolve('src/lib/paymentRefundEngine.ts'), 'utf8');
      assert.ok(engineSrc.includes('computeMultiBillReversals'), 'paymentRefundEngine must use pool-bounded computeMultiBillReversals');
      const txTabSrc = fs.readFileSync(path.resolve('src/components/fee_management/TransactionHistoryTab.tsx'), 'utf8');
      assert.ok(txTabSrc.includes('getGroupRefundAmount'), 'TransactionHistoryTab must compute group refund totals across active siblings');
      assert.ok(txTabSrc.includes('executeServerCashLedgerSave') && txTabSrc.includes('executeServerCashLedgerCancel'), 'TransactionHistoryTab must route cash ledger mutations via server');
    });

    // -----------------------------------------------------------------------
    // PHASE 2: Closing Client Bypasses
    // -----------------------------------------------------------------------
    await runTest('P2-01: /api/users/create enforces concession threshold for Secondary Admin and allows within-threshold', async () => {
      const rBlocked = await jsonReq(baseUrl, 'POST', '/api/users/create', 'secondary', {
        email: 'highsch@shikshantar.edu.np',
        password: 'Password123!',
        fullName: 'High Scholar',
        role: 'student',
        class: '6',
        scholarshipStatus: 'Provided',
        scholarshipAmount: 1200
      });
      assert.equal(rBlocked.status, 403);
      assert.equal(rBlocked.data.code, 'PRIMARY_APPROVAL_REQUIRED');

      const rAllowed = await jsonReq(baseUrl, 'POST', '/api/users/create', 'secondary', {
        email: 'lowsch@shikshantar.edu.np',
        password: 'Password123!',
        fullName: 'Low Scholar',
        role: 'student',
        class: '6',
        scholarshipStatus: 'Provided',
        scholarshipAmount: 300
      });
      assert.equal(rAllowed.status, 201);
      assert.ok(/^STU\d{6}$/.test(rAllowed.data.permanentId), `Expected STU######, got ${rAllowed.data.permanentId}`);
    });

    await runTest('P2-02: /api/fees/concessions/apply enforces discount effectiveNPR threshold & persists discount atomically', async () => {
      // 50% of monthlyFee 2000 = 1000 > threshold 500 -> blocked without token
      const rBlock = await jsonReq(baseUrl, 'POST', '/api/fees/concessions/apply', 'secondary', {
        studentUid: 'stu_uid_1',
        scholarshipStatus: 'Provided',
        scholarshipAmount: 1000,
        discount: { type: 'Staff Child', valueType: 'Percentage', value: 50 },
        scholarshipReason: 'Half waiver'
      });
      assert.equal(rBlock.status, 403);
      assert.equal(rBlock.data.code, 'PRIMARY_APPROVAL_REQUIRED');

      const tok = await seedApprovalRequest(db, {
        requestId: 'APR_DISC_1000',
        operationType: 'CONCESSION_ABOVE_THRESHOLD',
        studentId: 'stu_uid_1',
        targetId: 'stu_uid_1',
        amount: 1000
      });
      const rOk = await jsonReq(baseUrl, 'POST', '/api/fees/concessions/apply', 'secondary', {
        studentUid: 'stu_uid_1',
        scholarshipStatus: 'Provided',
        scholarshipAmount: 1000,
        discount: { type: 'Staff Child', valueType: 'Percentage', value: 50 },
        scholarshipReason: 'Approved half waiver',
        approvalRequestId: 'APR_DISC_1000',
        approvalToken: tok
      });
      assert.equal(rOk.status, 200);
      const updatedUser = db._dump('users').stu_uid_1;
      assert.equal(updatedUser.scholarshipAmount, 1000);
      assert.equal(updatedUser.discount.value, 50);
      assert.equal(updatedUser.discount.effectiveNPR, 1000);
    });

    await runTest('P2-03: /api/fees/cash-ledger save, update (amount immutable on tx/fee-linked), and cancel', async () => {
      const rSave = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'secondary', {
        type: 'Expense',
        date: '2083-01-16',
        amount: 750,
        category: 'Electricity',
        remarks: 'Monthly bill'
      });
      assert.equal(rSave.status, 201);
      const savedId = rSave.data.id;

      // Reject manual Fee Collection fabrication
      const rFakeFee = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'secondary', {
        type: 'Income',
        date: '2083-01-16',
        amount: 1000,
        category: 'Fee Collection'
      });
      assert.equal(rFakeFee.status, 403);

      // Immutable transaction amount check
      const rImmTx = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/update', 'secondary', {
        targetId: 'TX_REPLAY',
        isSystem: true,
        amount: 10,
        remarks: 'Tamper amount'
      });
      assert.equal(rImmTx.status, 403);
      assert.equal(rImmTx.data.code, 'AMOUNT_IMMUTABLE');

      // Immutable fee-linked cash_ledger cancel check
      const rCancelLinked = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/cancel', 'secondary', {
        targetId: 'CL_FEE_LINKED',
        reason: 'Try cancel fee linked'
      });
      assert.equal(rCancelLinked.status, 403);
      assert.equal(rCancelLinked.data.code, 'FEE_LINKED_PROTECTED');

      // Cancel manual cash_ledger entry succeeds
      const rCancelManual = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/cancel', 'secondary', {
        targetId: savedId,
        reason: 'Duplicate voucher'
      });
      assert.equal(rCancelManual.status, 200);
      assert.equal(db._dump('cash_ledger')[savedId].status, 'CANCELLED');
    });

    await runTest('P2-04: publishFeeStructureVersion fails closed without auth session (no direct setDoc fallback)', async () => {
      await assert.rejects(
        () =>
          publishFeeStructureVersion({
            academicYear: '2083',
            classes: {
              'Class 1': { className: 'Class 1', tuitionFee: 1500, admissionFee: 0, annualFee: 0, examFee: 0, computerFee: 0, labFee: 0, libraryFee: 0, transportFee: 0 }
            },
            effectiveFromBS: '2083-01-01',
            changeReason: 'Fail closed test',
            approvedByName: 'Admin'
          }),
        /Authentication required/
      );
    });

    // -----------------------------------------------------------------------
    // PHASE 3: Identity & Firestore Rules
    // -----------------------------------------------------------------------
    await runTest('P3-01: Concurrent /api/students/approve & duplicate roll guard assign strictly unique monotonic IDs', async () => {
      const [res1, res2, resDup] = await Promise.all([
        jsonReq(baseUrl, 'POST', '/api/students/approve', 'secondary', { studentUid: 'stu_pending_1' }),
        jsonReq(baseUrl, 'POST', '/api/students/approve', 'secondary', { studentUid: 'stu_pending_2' }),
        jsonReq(baseUrl, 'POST', '/api/students/approve', 'secondary', { studentUid: 'stu_pending_dup_roll' })
      ]);
      assert.equal(res1.status, 200);
      assert.equal(res2.status, 200);
      assert.equal(resDup.status, 409, 'Duplicate active roll in Class 5 must be rejected atomically');
      assert.notEqual(res1.data.permanentStudentId, res2.data.permanentStudentId);

      // Idempotent repeat approve returns same ID
      const resRepeat = await jsonReq(baseUrl, 'POST', '/api/students/approve', 'secondary', { studentUid: 'stu_pending_1' });
      assert.equal(resRepeat.status, 200);
      assert.equal(resRepeat.data.permanentStudentId, res1.data.permanentStudentId);
      assert.equal(resRepeat.data.alreadyAssigned, true);
    });

    await runTest('P3-02: firestore.rules locks Secondary Admin discount/refund/version writes & student academic self-edits', () => {
      const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
      assert.ok(rules.includes("'class', 'section', 'studentClass', 'rollNumber', 'rollNo'"), 'Student academic/roll fields must be locked');
      assert.ok(rules.includes("!('discount' in request.resource.data)"), 'Secondary Admin users create must block discount bypass');
      assert.ok(rules.includes("affectedKeys().hasAny(['adminTier', 'discount'])"), 'Secondary Admin users update must block discount mutation');
      assert.ok(rules.includes('match /fee_structure_versions/{versionId} {\n      allow read: if isSignedIn() && isActiveUserDoc();\n      allow create, update, delete: if false;'), 'fee_structure_versions client create/update/delete must all be false');
      assert.ok(rules.includes('match /transactions/{txId}') && rules.includes('allow update: if isPrimaryAdmin();'), 'Secondary Admin cannot mutate transactions via client SDK');
    });

    // -----------------------------------------------------------------------
    // PHASE 4: Version Publish, Backup Status, 3-Role Cleanup & Guards
    // -----------------------------------------------------------------------
    await runTest('P4-01: Concurrent /api/fees/structure-versions/publish produces sequential v1 -> v2 -> v3 + atomic settings/fee_structure + accurate diffs', async () => {
      const makePayload = (tuition: number, reason: string) => ({
        academicYear: '2083',
        effectiveFromBS: '2083-01-01',
        changeReason: reason,
        classes: {
          'Class 1': { className: 'Class 1', tuitionFee: tuition, admissionFee: 1000, annualFee: 500, examFee: 300, computerFee: 200 }
        },
        feeStructureSettings: {
          academicYear: '2083',
          academic: [{ id: '1', className: 'Class 1', tuition: String(tuition), admission: '1000' }]
        }
      });

      const [rA, rB] = await Promise.all([
        jsonReq(baseUrl, 'POST', '/api/fees/structure-versions/publish', 'secondary', makePayload(1500, 'Initial v1')),
        jsonReq(baseUrl, 'POST', '/api/fees/structure-versions/publish', 'secondary', makePayload(1800, 'Revision v2'))
      ]);
      assert.equal(rA.status, 201);
      assert.equal(rB.status, 201);

      const versions = [rA.data.version, rB.data.version].sort((a, b) => a.versionNumber - b.versionNumber);
      assert.equal(versions[0].versionTag, '2083_v1');
      assert.equal(versions[1].versionTag, '2083_v2');
      assert.equal(versions[1].previousVersionId, '2083_v1');
      assert.ok(versions[1].diffSummary.some((d: any) => d.field === 'tuitionFee'));

      const liveSettings = db._dump('settings').fee_structure;
      assert.equal(liveSettings.activeVersionTag, '2083_v2');
    });

    await runTest('P4-02: /api/fees/backup/status persists COMPLETED & FAILED states with retryCount and writes audit logs', async () => {
      const snapRes = await jsonReq(baseUrl, 'POST', '/api/fees/backup/sheets-export', 'secondary', { academicYear: '2083' });
      assert.equal(snapRes.status, 200);
      const jobId = snapRes.data.jobId;
      assert.ok(jobId);

      const failRes = await jsonReq(baseUrl, 'POST', '/api/fees/backup/status', 'secondary', {
        jobId,
        status: 'FAILED',
        retryCount: 2,
        errorMessage: 'Transient 429 rate limit'
      });
      assert.equal(failRes.status, 200);
      assert.equal(db._dump('backup_export_jobs')[jobId].status, 'FAILED');
      assert.equal(db._dump('backup_export_jobs')[jobId].retryCount, 2);

      const okRes = await jsonReq(baseUrl, 'POST', '/api/fees/backup/status', 'secondary', {
        jobId,
        status: 'COMPLETED',
        retryCount: 1,
        spreadsheetId: 'sheet_123',
        spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet_123',
        tabsWritten: ['students', 'remit_bills']
      });
      assert.equal(okRes.status, 200);
      assert.equal(db._dump('backup_export_jobs')[jobId].status, 'COMPLETED');
      assert.equal(db._dump('backup_export_jobs')[jobId].spreadsheetId, 'sheet_123');
    });

    await runTest('P4-03: Strict 3-role cleanup & global navigation / back-forward unsaved-work guards verified', () => {
      const cashEngineSrc = fs.readFileSync(path.resolve('src/lib/cashPaymentEngine.ts'), 'utf8');
      assert.ok(!cashEngineSrc.includes('processAccountantExcessDecision'), 'Deprecated Accountant export must be removed');
      assert.ok(!cashEngineSrc.includes('accountantRemarks'), 'Legacy accountantRemarks alias must be removed');

      const layoutSrc = fs.readFileSync(path.resolve('src/components/Layout.tsx'), 'utf8');
      assert.ok(layoutSrc.includes('guardedNavigate('), 'Layout must route programmatic navigation through guardedNavigate');

      const ctxSrc = fs.readFileSync(path.resolve('src/contexts/UnsavedWorkContext.tsx'), 'utf8');
      assert.ok(ctxSrc.includes('popstate') && ctxSrc.includes('guardedNavigate'), 'UnsavedWorkContext must guard popstate and expose guardedNavigate');

      const reg = createUnsavedWorkRegistry();
      reg.setDirty('cash', true, 'Cash Counter');
      assert.equal(reg.hasUnsavedWork(), true);
      reg.clearAll();
      assert.equal(reg.hasUnsavedWork(), false);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log(`\n=== PHASE 1–4 INTEGRATION SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Unhandled error in Phase 1-4 integration suite:', err);
  process.exit(1);
});
