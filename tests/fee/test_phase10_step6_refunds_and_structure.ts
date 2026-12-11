/**
 * SHIKSHANTAR ERP — PHASE 10 STEP 6 VERIFICATION SUITE
 *   - Step 6A (NEW-03 / P2-API-08): POST /api/fees/refunds/execute closed-day enforcement & bypass removal
 *   - Step 6B (P2-API-07 / NEW-04 Defect C): POST /api/fees/structure-versions/publish mandatory Primary Admin /
 *     bound single-use FEE_STRUCTURE_UPDATE token enforcement + FeeStructure.tsx UI wiring
 *
 * Strictly isolated in-memory transactional Firestore harness enforcing Firestore's
 * ALL-READS-BEFORE-WRITES transaction rule. Synthetic staging data only; zero production writes.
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
  hashApprovalToken,
  stableCanonicalStringify
} from '../../api/_lib/feeGovernanceCrypto';
import { formatBSDateYMD } from '../../src/lib/nepaliDate';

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

const DELETE_SENTINEL = Symbol('DELETE_FIELD');

function resolveFieldValues(incoming: Record<string, any>, existing: Record<string, any> = {}): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(incoming || {})) {
    const ctorName = v && typeof v === 'object' && v.constructor ? v.constructor.name : '';
    if (ctorName === 'DeleteTransform' || (v && typeof v === 'object' && (v as any)._methodName === 'FieldValue.delete')) {
      out[k] = DELETE_SENTINEL;
    } else if (ctorName === 'ServerTimestampTransform' || (v && typeof v === 'object' && (v as any)._methodName === 'FieldValue.serverTimestamp')) {
      out[k] = new Date().toISOString();
    } else if (v && typeof v === 'object' && typeof (v as any).operand === 'number') {
      out[k] = Math.round(Number(existing[k] || 0) + Number((v as any).operand));
    } else {
      out[k] = cloneVal(v);
    }
  }
  return out;
}

function applyResolved(prev: Record<string, any>, resolved: Record<string, any>, merge: boolean): Record<string, any> {
  const base = merge ? cloneVal(prev) : {};
  for (const [k, v] of Object.entries(resolved)) {
    if (v === DELETE_SENTINEL) {
      delete base[k];
    } else {
      base[k] = v;
    }
  }
  return base;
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
        m.set(id, applyResolved(prev, resolved, Boolean(opts?.merge)));
      },
      async update(data: Record<string, any>) {
        const m = ensureCol(col);
        const prev = m.get(id);
        if (!prev) throw new Error(`Document ${col}/${id} does not exist.`);
        m.set(id, applyResolved(prev, resolveFieldValues(data, prev), true));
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
    _dump(col: string): Record<string, any> {
      const m = ensureCol(col);
      const out: Record<string, any> = {};
      for (const [k, v] of m.entries()) out[k] = cloneVal(v);
      return out;
    },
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
              throw new Error('FIRESTORE_TX_RULE_VIOLATION: All reads must be executed before any writes in a Firestore transaction.');
            }
            return refOrQuery.get();
          },
          set(ref: any, data: Record<string, any>, opts?: { merge?: boolean }) {
            hasWritten = true;
            pendingOps.push(() => {
              const m = ensureCol(ref._col);
              const existing = m.get(ref.id) || {};
              const resolved = resolveFieldValues(data, existing);
              m.set(ref.id, applyResolved(existing, resolved, Boolean(opts?.merge)));
            });
          },
          update(ref: any, data: Record<string, any>) {
            hasWritten = true;
            pendingOps.push(() => {
              const m = ensureCol(ref._col);
              const existing = m.get(ref.id);
              if (!existing) throw new Error(`Document ${ref.path} does not exist.`);
              m.set(ref.id, applyResolved(existing, resolveFieldValues(data, existing), true));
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

async function httpJson(
  baseUrl: string,
  method: string,
  urlPath: string,
  body?: any,
  token?: string
): Promise<{ status: number; data: any }> {
  const payload = body !== undefined ? JSON.stringify(body) : '';
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlPath, baseUrl);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          Connection: 'close',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let data: any = raw;
          try {
            data = raw ? JSON.parse(raw) : {};
          } catch {
            // non-JSON body
          }
          resolve({ status: res.statusCode || 0, data });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function seedApprovalRequest(
  db: any,
  params: {
    requestId: string;
    operationType: string;
    studentId?: string;
    targetId: string;
    amount: number;
    extra?: Record<string, unknown>;
    status?: string;
    expiresAtMs?: number;
    rawTokenOverride?: string;
  }
): Promise<string> {
  const rawToken = params.rawTokenOverride || generateSingleUseApprovalToken();
  const extra = params.extra || {};
  const payloadHash = computeServerApprovalPayloadHash({
    operationType: params.operationType,
    studentId: params.studentId || '',
    amount: Math.round(Number(params.amount || 0)),
    targetId: params.targetId,
    extra
  });
  await db.collection('fee_approval_requests').doc(params.requestId).set({
    id: params.requestId,
    operationType: params.operationType,
    studentId: params.studentId || '',
    targetId: params.targetId,
    amount: Math.round(Number(params.amount || 0)),
    reason: 'Primary Admin verified test approval',
    extra,
    payloadHash,
    status: params.status || 'APPROVED',
    approvedByUid: 'uid_primary',
    approvedByName: 'Primary Principal',
    approvedByEmail: 'primary@shikshantar.edu.np',
    tokenHash: hashApprovalToken(rawToken),
    tokenExpiresAtMs: params.expiresAtMs ?? Date.now() + 15 * 60 * 1000,
    requestedAtIso: new Date().toISOString()
  });
  return rawToken;
}

function computeClientStructureHash(input: {
  academicYear: string;
  effectiveFromBS: string;
  classes: Record<string, Record<string, any>>;
  feeStructureSettings?: Record<string, any> | null;
}): string {
  return crypto
    .createHash('sha256')
    .update(
      stableCanonicalStringify({
        academicYear: String(input.academicYear).trim(),
        effectiveFromBS: String(input.effectiveFromBS).trim(),
        classes: input.classes,
        feeStructureSettings: input.feeStructureSettings ?? null
      })
    )
    .digest('hex');
}

function makeNormalizedClass(className: string, tuitionFee: number, admissionFee = 2000, annualFee = 1000) {
  return {
    className,
    tuitionFee,
    admissionFee,
    annualFee,
    examFee: 300,
    computerFee: 200,
    labFee: 0,
    libraryFee: 0,
    transportFee: 0,
    otherFees: {}
  };
}

async function main() {
  const todayBS = formatBSDateYMD(new Date());
  const closedPastDateBS = '2083-01-10';
  const openPastDateBS = '2083-01-12';

  const db = createStrictTransactionalMemoryDb({
    users: {
      uid_primary: { uid: 'uid_primary', email: 'primary@shikshantar.edu.np', role: 'admin', adminTier: 'primary', fullName: 'Primary Principal' },
      uid_secondary: { uid: 'uid_secondary', email: 'secondary@shikshantar.edu.np', role: 'admin', adminTier: 'secondary', fullName: 'Secondary Accountant' },
      uid_teacher: { uid: 'uid_teacher', email: 'teacher@shikshantar.edu.np', role: 'teacher', fullName: 'Teacher One' },
      uid_student: { uid: 'uid_student', email: 'student@shikshantar.edu.np', role: 'student', fullName: 'Student One' },
      STU_S6_01: { uid: 'STU_S6_01', email: 'stu1@shikshantar.edu.np', role: 'student', fullName: 'Aarav Sharma', advanceBalance: 0 }
    },
    daily_cash_closings: {
      [closedPastDateBS]: {
        dateBS: closedPastDateBS,
        status: 'CLOSED',
        isLocked: true
      }
    },
    // Transactions & linked records for Step 6A refund tests
    remitBills: {
      BILL_S6_1: { id: 'BILL_S6_1', billNo: 'BILL-2083-601', studentId: 'STU_S6_01', totalAmount: 3000, paidAmount: 3000, dueAmount: 0, status: 'paid', transactionId: 'TX_S6_CLOSED_ORIG' },
      BILL_S6_2: { id: 'BILL_S6_2', billNo: 'BILL-2083-602', studentId: 'STU_S6_01', totalAmount: 2500, paidAmount: 2500, dueAmount: 0, status: 'paid', transactionId: 'TX_S6_OPEN_ORIG' },
      BILL_S6_3: { id: 'BILL_S6_3', billNo: 'BILL-2083-603', studentId: 'STU_S6_01', totalAmount: 1800, paidAmount: 1800, dueAmount: 0, status: 'paid', transactionId: 'TX_S6_CONCURRENT' },
      BILL_S6_4: { id: 'BILL_S6_4', billNo: 'BILL-2083-604', studentId: 'STU_S6_01', totalAmount: 1200, paidAmount: 1200, dueAmount: 0, status: 'paid', transactionId: 'TX_S6_REPLAY_TARGET' }
    },
    studentFees: {
      FEE_S6_1: { id: 'FEE_S6_1', studentId: 'STU_S6_01', remitBillId: 'BILL_S6_1', amount: 3000, paidAmount: 3000, dueAmount: 0, status: 'paid', transactionId: 'TX_S6_CLOSED_ORIG' },
      FEE_S6_2: { id: 'FEE_S6_2', studentId: 'STU_S6_01', remitBillId: 'BILL_S6_2', amount: 2500, paidAmount: 2500, dueAmount: 0, status: 'paid', transactionId: 'TX_S6_OPEN_ORIG' },
      FEE_S6_3: { id: 'FEE_S6_3', studentId: 'STU_S6_01', remitBillId: 'BILL_S6_3', amount: 1800, paidAmount: 1800, dueAmount: 0, status: 'paid', transactionId: 'TX_S6_CONCURRENT' },
      FEE_S6_4: { id: 'FEE_S6_4', studentId: 'STU_S6_01', remitBillId: 'BILL_S6_4', amount: 1200, paidAmount: 1200, dueAmount: 0, status: 'paid', transactionId: 'TX_S6_REPLAY_TARGET' }
    },
    transactions: {
      TX_S6_CLOSED_ORIG: {
        id: 'TX_S6_CLOSED_ORIG',
        studentId: 'STU_S6_01',
        studentName: 'Aarav Sharma',
        academicYear: '2083',
        receipt: 'RCP-2083-0601',
        receiptNo: 'RCP-2083-0601',
        amount: 3000,
        cashTendered: 3000,
        changeReturned: 0,
        status: 'SUCCESS',
        dateBS: closedPastDateBS,
        remitBillId: 'BILL_S6_1'
      },
      TX_S6_OPEN_ORIG: {
        id: 'TX_S6_OPEN_ORIG',
        studentId: 'STU_S6_01',
        studentName: 'Aarav Sharma',
        academicYear: '2083',
        receipt: 'RCP-2083-0602',
        receiptNo: 'RCP-2083-0602',
        amount: 2500,
        cashTendered: 2500,
        changeReturned: 0,
        status: 'SUCCESS',
        dateBS: openPastDateBS,
        remitBillId: 'BILL_S6_2'
      },
      TX_S6_CONCURRENT: {
        id: 'TX_S6_CONCURRENT',
        studentId: 'STU_S6_01',
        studentName: 'Aarav Sharma',
        academicYear: '2083',
        receipt: 'RCP-2083-0603',
        receiptNo: 'RCP-2083-0603',
        amount: 1800,
        cashTendered: 1800,
        changeReturned: 0,
        status: 'SUCCESS',
        dateBS: openPastDateBS,
        remitBillId: 'BILL_S6_3'
      },
      TX_S6_REPLAY_TARGET: {
        id: 'TX_S6_REPLAY_TARGET',
        studentId: 'STU_S6_01',
        studentName: 'Aarav Sharma',
        academicYear: '2083',
        receipt: 'RCP-2083-0604',
        receiptNo: 'RCP-2083-0604',
        amount: 1200,
        cashTendered: 1200,
        changeReturned: 0,
        status: 'SUCCESS',
        dateBS: openPastDateBS,
        remitBillId: 'BILL_S6_4'
      }
    }
  });

  const mockAuthResolver = (req: any) => {
    const authHeader = String(req.headers?.authorization || '');
    const tok = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!tok) return null;
    if (tok === 'tok_primary') {
      return { uid: 'uid_primary', email: 'primary@shikshantar.edu.np', role: 'admin', adminTier: 'primary' as const, userData: { fullName: 'Primary Principal', role: 'admin', adminTier: 'primary' } };
    }
    if (tok === 'tok_secondary') {
      return { uid: 'uid_secondary', email: 'secondary@shikshantar.edu.np', role: 'admin', adminTier: 'secondary' as const, userData: { fullName: 'Secondary Accountant', role: 'admin', adminTier: 'secondary' } };
    }
    if (tok === 'tok_teacher') {
      return { uid: 'uid_teacher', email: 'teacher@shikshantar.edu.np', role: 'teacher', adminTier: 'none' as const, userData: { fullName: 'Teacher One', role: 'teacher' } };
    }
    if (tok === 'tok_student') {
      return { uid: 'uid_student', email: 'student@shikshantar.edu.np', role: 'student', adminTier: 'none' as const, userData: { fullName: 'Student One', role: 'student' } };
    }
    return null;
  };

  const app = await createApp({
    skipVite: true,
    skipOutboxWorker: true,
    injectedDb: db as any,
    mockAuthResolver
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const results: Array<{ id: string; name: string; pass: boolean; err?: string }> = [];
  async function runTest(id: string, name: string, fn: () => Promise<void>) {
    try {
      await fn();
      results.push({ id, name, pass: true });
      console.log(`PASS [${id}] ${name}`);
    } catch (err: any) {
      results.push({ id, name, pass: false, err: err?.message || String(err) });
      console.error(`FAIL [${id}] ${name}: ${err?.message || err}`);
    }
  }

  try {
    // =========================================================================
    // STEP 6A: POST /api/fees/refunds/execute
    // =========================================================================
    await runTest('S6A-01', 'Refund RBAC: rejects unauthenticated (401), teacher (403), and student (403)', async () => {
      const rUnauth = await httpJson(baseUrl, 'POST', '/api/fees/refunds/execute', { transactionId: 'TX_S6_OPEN_ORIG' });
      assert.equal(rUnauth.status, 401);
      const rTeacher = await httpJson(baseUrl, 'POST', '/api/fees/refunds/execute', { transactionId: 'TX_S6_OPEN_ORIG' }, 'tok_teacher');
      assert.equal(rTeacher.status, 403);
      const rStudent = await httpJson(baseUrl, 'POST', '/api/fees/refunds/execute', { transactionId: 'TX_S6_OPEN_ORIG' }, 'tok_student');
      assert.equal(rStudent.status, 403);
    });

    const closedOrigTok = await seedApprovalRequest(db, {
      requestId: 'APR_S6A_CLOSED_ORIG',
      operationType: 'PAYMENT_REFUND',
      studentId: 'STU_S6_01',
      targetId: 'TX_S6_CLOSED_ORIG',
      amount: 3000
    });

    await runTest('S6A-02', 'NEW-03: rejects allowClosedDayPost=true bypass on closed BS date (403 DAILY_CASH_CLOSED) without consuming approval token', async () => {
      const rBypass = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/refunds/execute',
        {
          transactionId: 'TX_S6_CLOSED_ORIG',
          amount: 3000,
          dateBS: closedPastDateBS,
          allowClosedDayPost: true,
          reason: 'Attacker attempting allowClosedDayPost bypass',
          approvalRequestId: 'APR_S6A_CLOSED_ORIG',
          approvalToken: closedOrigTok
        },
        'tok_primary'
      );
      assert.equal(rBypass.status, 403, `Expected 403, got ${rBypass.status}: ${JSON.stringify(rBypass.data)}`);
      assert.equal(rBypass.data.code, 'DAILY_CASH_CLOSED');

      // Approval token MUST remain APPROVED and NOT consumed
      assert.equal(db._dump('fee_approval_requests').APR_S6A_CLOSED_ORIG.status, 'APPROVED');
      assert.equal(db._dump('transactions').TX_S6_CLOSED_ORIG.status, 'SUCCESS');
      assert.equal(Object.keys(db._dump('refund_records')).length, 0);
      assert.equal(Object.keys(db._dump('cash_ledger')).length, 0);
    });

    await runTest('S6A-03', 'P2-API-08: rejects explicit closed BS date (without bypass flag) with 403 DAILY_CASH_CLOSED and leaves token untouched', async () => {
      const rClosed = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/refunds/execute',
        {
          transactionId: 'TX_S6_CLOSED_ORIG',
          amount: 3000,
          dateBS: closedPastDateBS,
          reason: 'Backdated closed day refund',
          approvalRequestId: 'APR_S6A_CLOSED_ORIG',
          approvalToken: closedOrigTok
        },
        'tok_secondary'
      );
      assert.equal(rClosed.status, 403);
      assert.equal(rClosed.data.code, 'DAILY_CASH_CLOSED');
      assert.equal(db._dump('fee_approval_requests').APR_S6A_CLOSED_ORIG.status, 'APPROVED');
    });

    await runTest('S6A-04', 'Omitted dateBS when BOTH original tx date AND today BS date are closed -> rejected 403 DAILY_CASH_CLOSED without consuming token', async () => {
      // Temporarily close today's BS date
      await db.collection('daily_cash_closings').doc(todayBS).set({
        dateBS: todayBS,
        status: 'CLOSED',
        isLocked: true
      });
      try {
        const rBothClosed = await httpJson(
          baseUrl,
          'POST',
          '/api/fees/refunds/execute',
          {
            transactionId: 'TX_S6_CLOSED_ORIG',
            amount: 3000,
            allowClosedDayPost: true,
            reason: 'Omitted date when today is also closed',
            approvalRequestId: 'APR_S6A_CLOSED_ORIG',
            approvalToken: closedOrigTok
          },
          'tok_secondary'
        );
        assert.equal(rBothClosed.status, 403);
        assert.equal(rBothClosed.data.code, 'DAILY_CASH_CLOSED');
        assert.equal(db._dump('fee_approval_requests').APR_S6A_CLOSED_ORIG.status, 'APPROVED');
        assert.equal(Object.keys(db._dump('refund_records')).length, 0);
      } finally {
        await db.collection('daily_cash_closings').doc(todayBS).delete();
      }
    });

    await runTest('S6A-05', 'Omitted dateBS when original tx date is closed and today is open -> succeeds on today open BS date, consumes token, writes consistent ledger & audits', async () => {
      const rFallbackToday = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/refunds/execute',
        {
          transactionId: 'TX_S6_CLOSED_ORIG',
          amount: 3000,
          reason: 'Approved refund posted on open today BS date',
          approvalRequestId: 'APR_S6A_CLOSED_ORIG',
          approvalToken: closedOrigTok
        },
        'tok_secondary'
      );
      assert.equal(rFallbackToday.status, 200, `Expected 200, got ${rFallbackToday.status}: ${JSON.stringify(rFallbackToday.data)}`);
      assert.equal(rFallbackToday.data.dateBS, todayBS);
      assert.equal(rFallbackToday.data.totalRefundAmount, 3000);

      const refundRec = db._dump('refund_records')[rFallbackToday.data.refundRecordId];
      assert.equal(refundRec.dateBS, todayBS);
      assert.equal(refundRec.refundAmount, 3000);
      assert.equal(refundRec.paymentMethod, 'Cash');

      const cashOutflow = db._dump('cash_ledger')[rFallbackToday.data.cashLedgerExpenseId];
      assert.equal(cashOutflow.dateBS, todayBS);
      assert.equal(cashOutflow.amount, 3000);
      assert.equal(cashOutflow.category, 'Fee Refund');
      assert.equal(cashOutflow.entryKind, 'REFUND_OUTFLOW');
      assert.equal(cashOutflow.paymentMethod, 'Cash');

      assert.equal(db._dump('fee_approval_requests').APR_S6A_CLOSED_ORIG.status, 'EXECUTED');
      assert.equal(db._dump('transactions').TX_S6_CLOSED_ORIG.status, 'REFUNDED');
      assert.equal(db._dump('remitBills').BILL_S6_1.paidAmount, 0);
      assert.equal(db._dump('remitBills').BILL_S6_1.dueAmount, 3000);
      assert.equal(db._dump('studentFees').FEE_S6_1.paidAmount, 0);

      const auditEntries = Object.values(db._dump('audit_logs'));
      const ledgerAuditEntries = Object.values(db._dump('ledger_audit_logs'));
      assert.ok(auditEntries.some((a: any) => a.action === 'PAYMENT_REFUND_EXECUTED' && a.targetId === rFallbackToday.data.refundRecordId));
      assert.ok(ledgerAuditEntries.some((a: any) => a.action === 'PAYMENT_REFUND_EXECUTED' && a.targetId === rFallbackToday.data.refundRecordId));
    });

    await runTest('S6A-06', 'Refund validation: rejects invalid BS date, future BS date, non-integer NPR, non-cash method, wrong student, missing tx, and expired token', async () => {
      const openTok = await seedApprovalRequest(db, {
        requestId: 'APR_S6A_OPEN',
        operationType: 'PAYMENT_REFUND',
        studentId: 'STU_S6_01',
        targetId: 'TX_S6_OPEN_ORIG',
        amount: 2500
      });

      const rBadDate = await httpJson(baseUrl, 'POST', '/api/fees/refunds/execute', {
        transactionId: 'TX_S6_OPEN_ORIG', amount: 2500, dateBS: 'not-a-date', approvalRequestId: 'APR_S6A_OPEN', approvalToken: openTok
      }, 'tok_secondary');
      assert.equal(rBadDate.status, 400);
      assert.equal(rBadDate.data.code, 'INVALID_BS_DATE');

      const rFutureDate = await httpJson(baseUrl, 'POST', '/api/fees/refunds/execute', {
        transactionId: 'TX_S6_OPEN_ORIG', amount: 2500, dateBS: '2099-12-30', approvalRequestId: 'APR_S6A_OPEN', approvalToken: openTok
      }, 'tok_secondary');
      assert.equal(rFutureDate.status, 400);
      assert.equal(rFutureDate.data.code, 'FUTURE_DATE_NOT_ALLOWED');

      const rDecimal = await httpJson(baseUrl, 'POST', '/api/fees/refunds/execute', {
        transactionId: 'TX_S6_OPEN_ORIG', amount: 2500.5, dateBS: openPastDateBS, approvalRequestId: 'APR_S6A_OPEN', approvalToken: openTok
      }, 'tok_secondary');
      assert.equal(rDecimal.status, 400);
      assert.equal(rDecimal.data.code, 'INVALID_WHOLE_NPR_INTEGER');

      const rNonCash = await httpJson(baseUrl, 'POST', '/api/fees/refunds/execute', {
        transactionId: 'TX_S6_OPEN_ORIG', amount: 2500, paymentMethod: 'eSewa', dateBS: openPastDateBS, approvalRequestId: 'APR_S6A_OPEN', approvalToken: openTok
      }, 'tok_secondary');
      assert.equal(rNonCash.status, 400);
      assert.equal(rNonCash.data.code, 'CASH_ONLY_POLICY_VIOLATION');

      const rMissingTx = await httpJson(baseUrl, 'POST', '/api/fees/refunds/execute', {
        transactionId: 'TX_DOES_NOT_EXIST', amount: 2500, dateBS: openPastDateBS, approvalRequestId: 'APR_S6A_OPEN', approvalToken: openTok
      }, 'tok_secondary');
      assert.equal(rMissingTx.status, 404);

      const rWrongStudent = await httpJson(baseUrl, 'POST', '/api/fees/refunds/execute', {
        transactionId: 'TX_S6_OPEN_ORIG', studentId: 'OTHER_STUDENT', amount: 2500, dateBS: openPastDateBS, approvalRequestId: 'APR_S6A_OPEN', approvalToken: openTok
      }, 'tok_secondary');
      assert.equal(rWrongStudent.status, 403);
      assert.equal(rWrongStudent.data.code, 'STUDENT_MISMATCH');

      // Expired token transitions request to EXPIRED
      const expTok = await seedApprovalRequest(db, {
        requestId: 'APR_S6A_EXPIRED',
        operationType: 'PAYMENT_REFUND',
        studentId: 'STU_S6_01',
        targetId: 'TX_S6_OPEN_ORIG',
        amount: 2500,
        expiresAtMs: Date.now() - 10_000
      });
      const rExp = await httpJson(baseUrl, 'POST', '/api/fees/refunds/execute', {
        transactionId: 'TX_S6_OPEN_ORIG', amount: 2500, dateBS: openPastDateBS, approvalRequestId: 'APR_S6A_EXPIRED', approvalToken: expTok
      }, 'tok_secondary');
      assert.equal(rExp.status, 403);
      assert.equal(rExp.data.code, 'EXPIRED');
      assert.equal(db._dump('fee_approval_requests').APR_S6A_EXPIRED.status, 'EXPIRED');

      // Valid open-day refund still succeeds cleanly
      const rValidOpen = await httpJson(baseUrl, 'POST', '/api/fees/refunds/execute', {
        transactionId: 'TX_S6_OPEN_ORIG',
        amount: 2500,
        dateBS: openPastDateBS,
        idempotencyKey: 'REF_IDEM_OPEN_01',
        reason: 'Valid open-day cash refund',
        approvalRequestId: 'APR_S6A_OPEN',
        approvalToken: openTok
      }, 'tok_secondary');
      assert.equal(rValidOpen.status, 200);
      assert.equal(rValidOpen.data.dateBS, openPastDateBS);
      assert.equal(db._dump('remitBills').BILL_S6_2.paidAmount, 0);
      assert.equal(db._dump('studentFees').FEE_S6_2.paidAmount, 0);
    });

    await runTest('S6A-07', 'Concurrency & replay: 5 parallel refund requests -> strictly 1 succeeds, 4 rejected; replayed token rejected on another tx', async () => {
      const concTok = await seedApprovalRequest(db, {
        requestId: 'APR_S6A_CONC',
        operationType: 'PAYMENT_REFUND',
        studentId: 'STU_S6_01',
        targetId: 'TX_S6_CONCURRENT',
        amount: 1800
      });

      const refundCountBefore = Object.keys(db._dump('refund_records')).length;
      const ledgerCountBefore = Object.keys(db._dump('cash_ledger')).length;

      const responses = await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          httpJson(
            baseUrl,
            'POST',
            '/api/fees/refunds/execute',
            {
              transactionId: 'TX_S6_CONCURRENT',
              amount: 1800,
              dateBS: openPastDateBS,
              reason: `Concurrent refund attempt #${i + 1}`,
              approvalRequestId: 'APR_S6A_CONC',
              approvalToken: concTok
            },
            'tok_secondary'
          )
        )
      );

      const okCount = responses.filter((r) => r.status === 200).length;
      const failCount = responses.filter((r) => r.status === 409 || r.status === 403).length;
      assert.equal(okCount, 1, `Expected strictly 1 success, got ${okCount}`);
      assert.equal(failCount, 4, `Expected 4 rejections, got ${failCount}`);
      assert.equal(Object.keys(db._dump('refund_records')).length, refundCountBefore + 1);
      assert.equal(Object.keys(db._dump('cash_ledger')).length, ledgerCountBefore + 1);

      // Replay consumed token on TX_S6_REPLAY_TARGET -> rejected 403
      const rReplay = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/refunds/execute',
        {
          transactionId: 'TX_S6_REPLAY_TARGET',
          amount: 1200,
          dateBS: openPastDateBS,
          approvalRequestId: 'APR_S6A_CONC',
          approvalToken: concTok
        },
        'tok_secondary'
      );
      assert.equal(rReplay.status, 403);
      assert.equal(db._dump('transactions').TX_S6_REPLAY_TARGET.status, 'SUCCESS');
    });

    // =========================================================================
    // STEP 6B: POST /api/fees/structure-versions/publish
    // =========================================================================
    const v1Classes = {
      'Class 1': makeNormalizedClass('Class 1', 1500),
      'Class 2': makeNormalizedClass('Class 2', 1700)
    };
    const v1EffectiveBS = '2083-01-01';
    const v1Hash = computeClientStructureHash({
      academicYear: '2083',
      effectiveFromBS: v1EffectiveBS,
      classes: v1Classes
    });

    await runTest('S6B-01', 'Structure publish RBAC: rejects unauthenticated (401), teacher (403), and student (403)', async () => {
      const payload = { academicYear: '2083', effectiveFromBS: v1EffectiveBS, classes: v1Classes, changeReason: 'RBAC check' };
      const rUnauth = await httpJson(baseUrl, 'POST', '/api/fees/structure-versions/publish', payload);
      assert.equal(rUnauth.status, 401);
      const rTeacher = await httpJson(baseUrl, 'POST', '/api/fees/structure-versions/publish', payload, 'tok_teacher');
      assert.equal(rTeacher.status, 403);
      const rStudent = await httpJson(baseUrl, 'POST', '/api/fees/structure-versions/publish', payload, 'tok_student');
      assert.equal(rStudent.status, 403);
    });

    const v1Settings = { academicYear: '2083', academic: [{ id: '1', className: 'Class 1', tuition: '1500' }] };
    const v1SettingsHash = computeClientStructureHash({
      academicYear: '2083',
      effectiveFromBS: v1EffectiveBS,
      classes: v1Classes,
      feeStructureSettings: v1Settings
    });

    await runTest('S6B-02', 'P2-API-07: Secondary Admin without token unconditionally rejected (403 PRIMARY_APPROVAL_REQUIRED) even with unconfigured PIN & NODE_ENV=test', async () => {
      const rNoTok = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/structure-versions/publish',
        {
          academicYear: '2083',
          effectiveFromBS: v1EffectiveBS,
          classes: v1Classes,
          changeReason: 'Unauthorized secondary publish attempt',
          feeStructureSettings: v1Settings
        },
        'tok_secondary'
      );
      assert.equal(rNoTok.status, 403, `Expected 403, got ${rNoTok.status}: ${JSON.stringify(rNoTok.data)}`);
      assert.equal(rNoTok.data.code, 'PRIMARY_APPROVAL_REQUIRED');
      assert.equal(rNoTok.data.suggestedTargetId, '2083_v1');
      assert.equal(rNoTok.data.versionTag, '2083_v1');
      assert.equal(rNoTok.data.structurePayloadHash, v1SettingsHash);
      // Zero partial writes
      assert.equal(Object.keys(db._dump('fee_structure_versions')).length, 0);
      assert.equal(db._dump('settings').fee_structure, undefined);
    });

    await runTest('S6B-03', 'Exact FEE_STRUCTURE_UPDATE operationType enforcement: rejects FEE_STRUCTURE_CHANGE and BILL_VOID tokens (403 OPERATION_MISMATCH)', async () => {
      const wrongOp1 = await seedApprovalRequest(db, {
        requestId: 'APR_S6B_WRONG_OP1',
        operationType: 'FEE_STRUCTURE_CHANGE',
        targetId: '2083_v1',
        amount: 0,
        extra: { academicYear: '2083', versionTag: '2083_v1', effectiveFromBS: v1EffectiveBS, structurePayloadHash: v1Hash }
      });
      const r1 = await httpJson(baseUrl, 'POST', '/api/fees/structure-versions/publish', {
        academicYear: '2083', effectiveFromBS: v1EffectiveBS, classes: v1Classes, approvalRequestId: 'APR_S6B_WRONG_OP1', approvalToken: wrongOp1
      }, 'tok_secondary');
      assert.equal(r1.status, 403);
      assert.equal(r1.data.code, 'OPERATION_MISMATCH');

      const wrongOp2 = await seedApprovalRequest(db, {
        requestId: 'APR_S6B_WRONG_OP2',
        operationType: 'BILL_VOID',
        targetId: '2083_v1',
        amount: 0,
        extra: { academicYear: '2083', versionTag: '2083_v1', effectiveFromBS: v1EffectiveBS, structurePayloadHash: v1Hash }
      });
      const r2 = await httpJson(baseUrl, 'POST', '/api/fees/structure-versions/publish', {
        academicYear: '2083', effectiveFromBS: v1EffectiveBS, classes: v1Classes, approvalRequestId: 'APR_S6B_WRONG_OP2', approvalToken: wrongOp2
      }, 'tok_secondary');
      assert.equal(r2.status, 403);
      assert.equal(r2.data.code, 'OPERATION_MISMATCH');
      assert.equal(Object.keys(db._dump('fee_structure_versions')).length, 0);
    });

    await runTest('S6B-04', 'Token binding & tamper resistance: rejects wrong token, wrong target/version, tampered fee rates, tampered effective date, and expired token (auto-EXPIRED)', async () => {
      const validV1Tok = await seedApprovalRequest(db, {
        requestId: 'APR_S6B_V1_BIND',
        operationType: 'FEE_STRUCTURE_UPDATE',
        targetId: '2083_v1',
        amount: 0,
        extra: { academicYear: '2083', versionTag: '2083_v1', effectiveFromBS: v1EffectiveBS, structurePayloadHash: v1Hash }
      });

      // Invalid token string
      const rBadRaw = await httpJson(baseUrl, 'POST', '/api/fees/structure-versions/publish', {
        academicYear: '2083', effectiveFromBS: v1EffectiveBS, classes: v1Classes, approvalRequestId: 'APR_S6B_V1_BIND', approvalToken: 'APR_FORGED_TOKEN_1234'
      }, 'tok_secondary');
      assert.equal(rBadRaw.status, 403);
      assert.equal(rBadRaw.data.code, 'TOKEN_MISMATCH');

      // Tampered tuition rate after approval (1500 -> 9999)
      const tamperedClasses = {
        'Class 1': makeNormalizedClass('Class 1', 9999),
        'Class 2': makeNormalizedClass('Class 2', 1700)
      };
      const rTamperedRate = await httpJson(baseUrl, 'POST', '/api/fees/structure-versions/publish', {
        academicYear: '2083', effectiveFromBS: v1EffectiveBS, classes: tamperedClasses, approvalRequestId: 'APR_S6B_V1_BIND', approvalToken: validV1Tok
      }, 'tok_secondary');
      assert.equal(rTamperedRate.status, 403);
      assert.equal(rTamperedRate.data.code, 'PAYLOAD_TAMPERED');

      // Tampered effectiveFromBS after approval
      const rTamperedDate = await httpJson(baseUrl, 'POST', '/api/fees/structure-versions/publish', {
        academicYear: '2083', effectiveFromBS: '2083-06-01', classes: v1Classes, approvalRequestId: 'APR_S6B_V1_BIND', approvalToken: validV1Tok
      }, 'tok_secondary');
      assert.equal(rTamperedDate.status, 403);
      assert.equal(rTamperedDate.data.code, 'PAYLOAD_TAMPERED');

      // Tampered feeStructureSettings after approval (e.g., sneaking unapproved catalog fields)
      const rTamperedSettings = await httpJson(baseUrl, 'POST', '/api/fees/structure-versions/publish', {
        academicYear: '2083',
        effectiveFromBS: v1EffectiveBS,
        classes: v1Classes,
        feeStructureSettings: { academicYear: '2083', academic: [{ id: '1', className: 'Class 1', tuition: '9999' }] },
        approvalRequestId: 'APR_S6B_V1_BIND',
        approvalToken: validV1Tok
      }, 'tok_secondary');
      assert.equal(rTamperedSettings.status, 403);
      assert.equal(rTamperedSettings.data.code, 'PAYLOAD_TAMPERED');

      // Wrong target/version token (approved for 2083_v2 instead of 2083_v1)
      const wrongTargetTok = await seedApprovalRequest(db, {
        requestId: 'APR_S6B_WRONG_VER',
        operationType: 'FEE_STRUCTURE_UPDATE',
        targetId: '2083_v2',
        amount: 0,
        extra: { academicYear: '2083', versionTag: '2083_v2', effectiveFromBS: v1EffectiveBS, structurePayloadHash: v1Hash }
      });
      const rWrongTarget = await httpJson(baseUrl, 'POST', '/api/fees/structure-versions/publish', {
        academicYear: '2083', effectiveFromBS: v1EffectiveBS, classes: v1Classes, approvalRequestId: 'APR_S6B_WRONG_VER', approvalToken: wrongTargetTok
      }, 'tok_secondary');
      assert.equal(rWrongTarget.status, 403);
      assert.equal(rWrongTarget.data.code, 'TARGET_MISMATCH');

      // Expired token -> 403 EXPIRED + status updated to EXPIRED + zero writes to versions/settings
      const expSettings = { academicYear: '2083', marker: 'SHOULD_NOT_WRITE' };
      const expSettingsHash = computeClientStructureHash({
        academicYear: '2083',
        effectiveFromBS: v1EffectiveBS,
        classes: v1Classes,
        feeStructureSettings: expSettings
      });
      const expStructTok = await seedApprovalRequest(db, {
        requestId: 'APR_S6B_EXPIRED',
        operationType: 'FEE_STRUCTURE_UPDATE',
        targetId: '2083_v1',
        amount: 0,
        extra: { academicYear: '2083', versionTag: '2083_v1', effectiveFromBS: v1EffectiveBS, structurePayloadHash: expSettingsHash },
        expiresAtMs: Date.now() - 5000
      });
      const rExp = await httpJson(baseUrl, 'POST', '/api/fees/structure-versions/publish', {
        academicYear: '2083',
        effectiveFromBS: v1EffectiveBS,
        classes: v1Classes,
        feeStructureSettings: expSettings,
        approvalRequestId: 'APR_S6B_EXPIRED',
        approvalToken: expStructTok
      }, 'tok_secondary');
      assert.equal(rExp.status, 403);
      assert.equal(rExp.data.code, 'EXPIRED');
      assert.equal(db._dump('fee_approval_requests').APR_S6B_EXPIRED.status, 'EXPIRED');
      assert.equal(Object.keys(db._dump('fee_structure_versions')).length, 0);
      assert.equal(db._dump('settings').fee_structure, undefined);
    });

    await runTest('S6B-05', 'Input validation: rejects invalid academicYear, invalid effectiveFromBS, decimal/negative NPR fee rates, and empty classes', async () => {
      const rYear = await httpJson(baseUrl, 'POST', '/api/fees/structure-versions/publish', {
        academicYear: 'INVALID', effectiveFromBS: v1EffectiveBS, classes: v1Classes
      }, 'tok_primary');
      assert.equal(rYear.status, 400);
      assert.equal(rYear.data.code, 'INVALID_ACADEMIC_YEAR');

      const rDate = await httpJson(baseUrl, 'POST', '/api/fees/structure-versions/publish', {
        academicYear: '2083', effectiveFromBS: '9999-99-99', classes: v1Classes
      }, 'tok_primary');
      assert.equal(rDate.status, 400);
      assert.equal(rDate.data.code, 'INVALID_BS_DATE');

      const rDec = await httpJson(baseUrl, 'POST', '/api/fees/structure-versions/publish', {
        academicYear: '2083', effectiveFromBS: v1EffectiveBS, classes: { 'Class 1': { tuitionFee: 1500.75 } }
      }, 'tok_primary');
      assert.equal(rDec.status, 400);
      assert.equal(rDec.data.code, 'INVALID_WHOLE_NPR_INTEGER');

      const rNeg = await httpJson(baseUrl, 'POST', '/api/fees/structure-versions/publish', {
        academicYear: '2083', effectiveFromBS: v1EffectiveBS, classes: { 'Class 1': { tuitionFee: -500 } }
      }, 'tok_primary');
      assert.equal(rNeg.status, 400);
      assert.equal(rNeg.data.code, 'INVALID_WHOLE_NPR_INTEGER');

      const rEmpty = await httpJson(baseUrl, 'POST', '/api/fees/structure-versions/publish', {
        academicYear: '2083', effectiveFromBS: v1EffectiveBS, classes: {}
      }, 'tok_primary');
      assert.equal(rEmpty.status, 400);
      assert.equal(rEmpty.data.code, 'INVALID_CLASSES');
    });

    let consumedV1Token = '';
    await runTest('S6B-06', 'Valid bound FEE_STRUCTURE_UPDATE token publishes 2083_v1 atomically, marks token CONSUMED, syncs settings/fee_structure, and writes audit logs', async () => {
      consumedV1Token = await seedApprovalRequest(db, {
        requestId: 'APR_S6B_V1_VALID',
        operationType: 'FEE_STRUCTURE_UPDATE',
        targetId: '2083_v1',
        amount: 0,
        extra: { academicYear: '2083', versionTag: '2083_v1', effectiveFromBS: v1EffectiveBS, structurePayloadHash: v1SettingsHash }
      });

      const rPub = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/structure-versions/publish',
        {
          academicYear: '2083',
          effectiveFromBS: v1EffectiveBS,
          classes: v1Classes,
          changeReason: 'Approved 2083 session initial fee structure',
          feeStructureSettings: v1Settings,
          approvalRequestId: 'APR_S6B_V1_VALID',
          approvalToken: consumedV1Token,
          targetId: '2083_v1',
          idempotencyKey: 'FS_PUB_2083_V1'
        },
        'tok_secondary'
      );
      assert.equal(rPub.status, 201, `Expected 201, got ${rPub.status}: ${JSON.stringify(rPub.data)}`);
      assert.equal(rPub.data.version.versionTag, '2083_v1');
      assert.equal(rPub.data.version.versionNumber, 1);
      assert.equal(rPub.data.version.effectiveFromBS, v1EffectiveBS);
      assert.equal(rPub.data.version.structurePayloadHash, v1SettingsHash);

      assert.equal(db._dump('fee_approval_requests').APR_S6B_V1_VALID.status, 'CONSUMED');
      assert.equal(db._dump('fee_structure_versions')['2083_v1'].versionNumber, 1);
      assert.equal(db._dump('settings').fee_structure.activeVersionTag, '2083_v1');
      assert.equal(db._dump('settings').fee_structure.activeEffectiveFromBS, v1EffectiveBS);

      const audits = Object.values(db._dump('audit_logs'));
      const ledgerAudits = Object.values(db._dump('ledger_audit_logs'));
      assert.ok(audits.some((a: any) => a.action === 'FEE_STRUCTURE_VERSION_PUBLISHED' && a.targetId === '2083_v1'));
      assert.ok(ledgerAudits.some((a: any) => a.action === 'FEE_STRUCTURE_VERSION_PUBLISHED' && a.targetId === '2083_v1'));
    });

    await runTest('S6B-07', 'Token replay & idempotency rejected; publishing 2083_v2 preserves 2083_v1 immutably with accurate diff and effective dates', async () => {
      // Idempotency duplicate rejected 409
      const rIdemDup = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/structure-versions/publish',
        {
          academicYear: '2083',
          effectiveFromBS: v1EffectiveBS,
          classes: v1Classes,
          idempotencyKey: 'FS_PUB_2083_V1'
        },
        'tok_primary'
      );
      assert.equal(rIdemDup.status, 409);
      assert.equal(rIdemDup.data.code, 'DUPLICATE_PUBLISH');

      // Replaying consumed 2083_v1 token rejected 403
      const rReplay = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/structure-versions/publish',
        {
          academicYear: '2083',
          effectiveFromBS: v1EffectiveBS,
          classes: v1Classes,
          approvalRequestId: 'APR_S6B_V1_VALID',
          approvalToken: consumedV1Token
        },
        'tok_secondary'
      );
      assert.equal(rReplay.status, 403);

      // Snapshot v1 before v2 publish
      const v1Before = JSON.stringify(db._dump('fee_structure_versions')['2083_v1']);

      // Publish v2 as Primary Admin
      const v2Classes = {
        'Class 1': makeNormalizedClass('Class 1', 1800),
        'Class 2': makeNormalizedClass('Class 2', 1700)
      };
      const v2EffectiveBS = '2083-04-01';
      const rV2 = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/structure-versions/publish',
        {
          academicYear: '2083',
          effectiveFromBS: v2EffectiveBS,
          classes: v2Classes,
          changeReason: 'Mid-session Class 1 tuition adjustment',
          feeStructureSettings: { academicYear: '2083', academic: [{ id: '1', className: 'Class 1', tuition: '1800' }] }
        },
        'tok_primary'
      );
      assert.equal(rV2.status, 201);
      assert.equal(rV2.data.version.versionTag, '2083_v2');
      assert.equal(rV2.data.version.previousVersionId, '2083_v1');
      assert.equal(rV2.data.version.effectiveFromBS, v2EffectiveBS);
      assert.deepEqual(rV2.data.version.diffSummary, [
        { className: 'Class 1', field: 'tuitionFee', previousValue: 1500, newValue: 1800 }
      ]);

      // v1 MUST remain 100% immutable
      assert.equal(JSON.stringify(db._dump('fee_structure_versions')['2083_v1']), v1Before);
      assert.equal(db._dump('settings').fee_structure.activeVersionTag, '2083_v2');
    });

    await runTest('S6B-08', '5x concurrent publish attempts sharing 1 bound FEE_STRUCTURE_UPDATE token -> strictly 1 succeeds (2083_v3), 4 rejected, zero duplicate versions', async () => {
      const v3Classes = {
        'Class 1': makeNormalizedClass('Class 1', 1950),
        'Class 2': makeNormalizedClass('Class 2', 1850)
      };
      const v3EffectiveBS = '2083-07-01';
      const v3Settings = { academicYear: '2083', academic: [{ id: '1', className: 'Class 1', tuition: '1950' }] };
      const v3Hash = computeClientStructureHash({
        academicYear: '2083',
        effectiveFromBS: v3EffectiveBS,
        classes: v3Classes,
        feeStructureSettings: v3Settings
      });

      const v3Tok = await seedApprovalRequest(db, {
        requestId: 'APR_S6B_V3_CONC',
        operationType: 'FEE_STRUCTURE_UPDATE',
        targetId: '2083_v3',
        amount: 0,
        extra: { academicYear: '2083', versionTag: '2083_v3', effectiveFromBS: v3EffectiveBS, structurePayloadHash: v3Hash }
      });

      const versionsBefore = Object.keys(db._dump('fee_structure_versions')).length;
      const responses = await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          httpJson(
            baseUrl,
            'POST',
            '/api/fees/structure-versions/publish',
            {
              academicYear: '2083',
              effectiveFromBS: v3EffectiveBS,
              classes: v3Classes,
              changeReason: `Concurrent v3 attempt #${i + 1}`,
              approvalRequestId: 'APR_S6B_V3_CONC',
              approvalToken: v3Tok,
              targetId: '2083_v3',
              feeStructureSettings: v3Settings
            },
            'tok_secondary'
          )
        )
      );

      const okCount = responses.filter((r) => r.status === 201).length;
      const failCount = responses.filter((r) => r.status === 403 || r.status === 409).length;
      assert.equal(okCount, 1, `Expected strictly 1 publish success, got ${okCount}`);
      assert.equal(failCount, 4, `Expected 4 rejections, got ${failCount}`);
      assert.equal(Object.keys(db._dump('fee_structure_versions')).length, versionsBefore + 1);
      assert.equal(db._dump('document_sequences').FEE_STRUCT_VER_2083.lastVersionNumber, 3);
      assert.equal(db._dump('fee_approval_requests').APR_S6B_V3_CONC.status, 'CONSUMED');
    });

    await runTest('S6B-09', 'Static source integrity: allowClosedDayPost removed, exact FEE_STRUCTURE_UPDATE enforced, FeeStructure.tsx modal wired', async () => {
      const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
      assert.equal(serverSrc.includes('allowClosedDayPost'), false, 'server.ts must not contain allowClosedDayPost');

      const engineSrc = fs.readFileSync(path.resolve('src/lib/feeStructureVersioningEngine.ts'), 'utf8');
      assert.ok(engineSrc.includes('FeeStructurePublishError'));
      assert.ok(engineSrc.includes('approvalToken'));
      assert.ok(engineSrc.includes('structurePayloadHash'));

      const pageSrc = fs.readFileSync(path.resolve('src/pages/FeeStructure.tsx'), 'utf8');
      assert.ok(pageSrc.includes('operationType="FEE_STRUCTURE_UPDATE"'));
      assert.ok(pageSrc.includes('pendingStructurePublishApproval'));
      assert.ok(pageSrc.includes('PRIMARY_APPROVAL_REQUIRED'));
      assert.ok(pageSrc.includes('structurePayloadHash'));
    });
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n=== PHASE 10 STEP 6 SUMMARY: ${passed}/${results.length} PASSED, ${failed} FAILED ===`);
  if (failed > 0) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
