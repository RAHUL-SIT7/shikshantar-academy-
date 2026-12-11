/**
 * SHIKSHANTAR ERP — PHASE 10 STEP 2 VERIFICATION SUITE (P1-FIN-03 & P1-FIN-04)
 * Server-Authoritative `POST /api/fees/payments/execute-cash` Live `studentFees` Settlement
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
import { auth } from '../../src/firebase';
import { executeCashFeePayment } from '../../src/lib/cashPaymentEngine';
import { submitDailyCashClosing } from '../../src/lib/dailyCashClosingEngine';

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
      return { empty: docs.length === 0, size: docs.length, docs };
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
            return await refOrQuery.get();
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
              if (!prevDoc) throw new Error(`Doc ${ref.path} not found`);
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

async function httpJson(baseUrl: string, method: string, reqPath: string, body?: any, token?: string) {
  const payload = body !== undefined ? JSON.stringify(body) : undefined;
  return await new Promise<{ status: number; data: any }>((resolve, reject) => {
    const u = new URL(reqPath, baseUrl);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        }
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: any = text;
          try {
            parsed = JSON.parse(text);
          } catch {}
          resolve({ status: res.statusCode || 0, data: parsed });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function main() {
  const results: Array<{ id: string; name: string; status: 'PASS' | 'FAIL'; detail: string }> = [];
  const runCase = async (id: string, name: string, fn: () => Promise<string>) => {
    try {
      const detail = await fn();
      results.push({ id, name, status: 'PASS', detail });
      console.log(`[PASS] ${id}: ${name} — ${detail}`);
    } catch (err: any) {
      results.push({ id, name, status: 'FAIL', detail: err?.message || String(err) });
      console.error(`[FAIL] ${id}: ${name} — ${err?.message || err}`);
    }
  };

  const memDb = createStrictTransactionalMemoryDb({
    users: {
      'stu-s2-01': {
        id: 'stu-s2-01',
        permanentStudentId: 'STU000101',
        role: 'student',
        fullName: 'Aarav Synthetic Staging',
        class: '8',
        rollNumber: '12',
        monthlyFee: 3000,
        advanceBalance: 0,
        status: 'ACTIVE'
      },
      'stu-s2-02': {
        id: 'stu-s2-02',
        permanentStudentId: 'STU000102',
        role: 'student',
        fullName: 'Priya Synthetic Staging',
        class: '9',
        rollNumber: '04',
        monthlyFee: 4000,
        advanceBalance: 0,
        status: 'ACTIVE'
      },
      'teacher-non-student': {
        id: 'teacher-non-student',
        role: 'teacher',
        fullName: 'Teacher Target',
        status: 'ACTIVE'
      }
    },
    studentFees: {
      'sf-s2-baisakh': {
        studentId: 'stu-s2-01',
        academicYear: '2083',
        month: 'Baisakh',
        type: 'Tuition Fee',
        totalFee: 3000,
        paidAmount: 0,
        dueAmount: 3000,
        status: 'due'
      },
      'sf-s2-jestha': {
        studentId: 'stu-s2-01',
        academicYear: '2083',
        month: 'Jestha',
        type: 'Tuition Fee',
        totalFee: 3000,
        paidAmount: 0,
        dueAmount: 3000,
        status: 'due'
      },
      'sf-s2-ashadh': {
        studentId: 'stu-s2-01',
        academicYear: '2083',
        month: 'Ashadh',
        type: 'Tuition Fee',
        totalFee: 3000,
        paidAmount: 0,
        dueAmount: 3000,
        status: 'due'
      },
      'sf-s2-shrawan': {
        studentId: 'stu-s2-01',
        academicYear: '2083',
        month: 'Shrawan',
        type: 'Tuition Fee',
        totalFee: 3000,
        paidAmount: 0,
        dueAmount: 3000,
        status: 'due'
      },
      'sf-s2-bhadra': {
        studentId: 'stu-s2-01',
        academicYear: '2083',
        month: 'Bhadra',
        type: 'Tuition Fee',
        totalFee: 3000,
        paidAmount: 0,
        dueAmount: 3000,
        status: 'due'
      },
      'sf-s2-ashwin': {
        studentId: 'stu-s2-01',
        academicYear: '2083',
        month: 'Ashwin',
        type: 'Tuition Fee',
        totalFee: 3000,
        paidAmount: 0,
        dueAmount: 3000,
        status: 'due'
      },
      'sf-s2-kartik': {
        studentId: 'stu-s2-01',
        academicYear: '2083',
        month: 'Kartik',
        type: 'Tuition Fee',
        totalFee: 3000,
        paidAmount: 0,
        dueAmount: 3000,
        status: 'due'
      },
      'sf-s2-bill-m1': {
        studentId: 'stu-s2-02',
        academicYear: '2083',
        month: 'Baisakh',
        type: 'Tuition Fee',
        totalFee: 4000,
        paidAmount: 0,
        dueAmount: 4000,
        status: 'due',
        remitBillId: 'BILL_S2_01'
      },
      'sf-s2-voided': {
        studentId: 'stu-s2-01',
        academicYear: '2083',
        month: 'Baisakh',
        type: 'Computer Fee',
        totalFee: 500,
        paidAmount: 0,
        dueAmount: 500,
        status: 'void'
      }
    },
    remitBills: {
      'BILL_S2_01': {
        id: 'BILL_S2_01',
        billNo: 'RMB-2083-001',
        studentId: 'stu-s2-02',
        studentName: 'Priya Synthetic Staging',
        academicYear: '2083',
        totalAmount: 4000,
        paidAmount: 0,
        dueAmount: 4000,
        status: 'pending',
        coveredMonths: ['Baisakh']
      },
      'BILL_S2_VOID': {
        id: 'BILL_S2_VOID',
        billNo: 'RMB-2083-VOID',
        studentId: 'stu-s2-02',
        academicYear: '2083',
        totalAmount: 2000,
        paidAmount: 0,
        dueAmount: 2000,
        status: 'void'
      }
    },
    daily_cash_closings: {
      '2083-01-10': {
        id: '2083-01-10',
        dateBS: '2083-01-10',
        status: 'CLOSED',
        isLocked: true,
        expectedClosingCash: 5000,
        countedActualCash: 5000,
        variance: 0
      }
    },
    settings: {
      fee_policy: {
        pettyCashReviewThreshold: 5000,
        undoWindowHours: 3
      }
    }
  });

  const app = await createApp({
    skipVite: true,
    skipOutboxWorker: true,
    injectedDb: memDb,
    mockAuthResolver: (req: any) => {
      const token = String(req?.headers?.authorization || '').replace(/^Bearer\s+/i, '').trim();
      if (token === 'TOK_PRIMARY') {
        return {
          uid: 'uid-primary-s2',
          email: 'primary.s2@shikshantar.test',
          role: 'admin',
          adminTier: 'primary',
          userData: { fullName: 'Primary Admin S2', role: 'admin', adminTier: 'primary' }
        };
      }
      if (token === 'TOK_SECONDARY') {
        return {
          uid: 'uid-secondary-s2',
          email: 'secondary.s2@shikshantar.test',
          role: 'admin',
          adminTier: 'secondary',
          userData: { fullName: 'Secondary Admin S2', role: 'admin', adminTier: 'secondary' }
        };
      }
      if (token === 'TOK_TEACHER') {
        return {
          uid: 'uid-teacher-s2',
          email: 'teacher.s2@shikshantar.test',
          role: 'teacher',
          userData: { fullName: 'Teacher S2', role: 'teacher' }
        };
      }
      if (token === 'TOK_STUDENT') {
        return {
          uid: 'uid-student-s2',
          email: 'student.s2@shikshantar.test',
          role: 'student',
          userData: { fullName: 'Student S2', role: 'student' }
        };
      }
      return null;
    }
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;

  async function seedApprovalToken(opts: {
    id: string;
    operationType: string;
    studentId: string;
    targetId: string;
    amount: number;
    extra?: Record<string, unknown>;
    expiresInMs?: number;
  }) {
    const rawToken = generateSingleUseApprovalToken();
    const tokenHash = hashApprovalToken(rawToken);
    const payloadHash = computeServerApprovalPayloadHash({
      operationType: opts.operationType,
      studentId: opts.studentId,
      amount: opts.amount,
      targetId: opts.targetId,
      extra: opts.extra || {}
    });
    const now = Date.now();
    await memDb.collection('fee_approval_requests').doc(opts.id).set({
      id: opts.id,
      operationType: opts.operationType,
      studentId: opts.studentId,
      amount: opts.amount,
      targetId: opts.targetId,
      extra: opts.extra || {},
      payloadHash,
      tokenHash,
      status: 'APPROVED',
      approvedByName: 'Primary Admin S2',
      approvedAtMs: now,
      tokenExpiresAtMs: now + (opts.expiresInMs ?? 15 * 60 * 1000)
    });
    return { requestId: opts.id, approvalToken: rawToken };
  }

  try {
    await runCase('S2-01', 'Unauthenticated (401), Teacher (403) & Student (403) rejected', async () => {
      const payload = {
        receiptNo: 'RCP-S2-AUTH',
        student: { id: 'stu-s2-01' },
        cashTendered: 1000,
        netPayable: 1000,
        dateBS: '2083-01-15'
      };
      const r0 = await httpJson(baseUrl, 'POST', '/api/fees/payments/execute-cash', payload);
      const rt = await httpJson(baseUrl, 'POST', '/api/fees/payments/execute-cash', payload, 'TOK_TEACHER');
      const rs = await httpJson(baseUrl, 'POST', '/api/fees/payments/execute-cash', payload, 'TOK_STUDENT');
      assert.equal(r0.status, 401);
      assert.equal(rt.status, 403);
      assert.equal(rs.status, 403);
      return `unauth=${r0.status}, teacher=${rt.status}, student=${rs.status}`;
    });

    await runCase('S2-02', 'Non-cash payment methods rejected (CASH_ONLY_POLICY_VIOLATION)', async () => {
      for (const method of ['eSewa', 'Khalti', 'Fonepay', 'QR', 'Bank Transfer', 'Cheque']) {
        const r = await httpJson(
          baseUrl,
          'POST',
          '/api/fees/payments/execute-cash',
          {
            receiptNo: `RCP-S2-NC-${method.replace(/\s+/g, '')}`,
            student: { id: 'stu-s2-01' },
            cashTendered: 1000,
            netPayable: 1000,
            method,
            dateBS: '2083-01-15'
          },
          'TOK_SECONDARY'
        );
        assert.equal(r.status, 400);
        assert.equal(r.data.code, 'CASH_ONLY_POLICY_VIOLATION');
      }
      return 'All 6 non-cash methods rejected with 400 CASH_ONLY_POLICY_VIOLATION';
    });

    await runCase('S2-03', 'Strict whole-integer NPR validation rejects decimals, negatives & zero payment', async () => {
      const rDec = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-DEC', student: { id: 'stu-s2-01' }, cashTendered: 1500.5, netPayable: 3000, dateBS: '2083-01-15' },
        'TOK_SECONDARY'
      );
      assert.equal(rDec.status, 400);
      assert.equal(rDec.data.code, 'INVALID_CASH_TENDERED');

      const rNegNet = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-NEG', student: { id: 'stu-s2-01' }, cashTendered: 1000, netPayable: -500, dateBS: '2083-01-15' },
        'TOK_SECONDARY'
      );
      assert.equal(rNegNet.status, 400);
      assert.equal(rNegNet.data.code, 'INVALID_NET_PAYABLE');

      const rBadChg = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-CHG', student: { id: 'stu-s2-01' }, cashTendered: 1000, netPayable: 1000, additionalCharges: [{ purpose: 'ID', amount: 12.5 }], dateBS: '2083-01-15' },
        'TOK_SECONDARY'
      );
      assert.equal(rBadChg.status, 400);
      assert.equal(rBadChg.data.code, 'INVALID_WHOLE_NPR_INTEGER');

      const rBadDisc = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-DISC', student: { id: 'stu-s2-01' }, cashTendered: 1000, netPayable: 1000, discounts: [{ purpose: 'Sib', amount: -50 }], dateBS: '2083-01-15' },
        'TOK_SECONDARY'
      );
      assert.equal(rBadDisc.status, 400);
      assert.equal(rBadDisc.data.code, 'INVALID_WHOLE_NPR_INTEGER');

      const rZero = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-ZERO', student: { id: 'stu-s2-01' }, cashTendered: 0, netPayable: 1000, dateBS: '2083-01-15' },
        'TOK_SECONDARY'
      );
      assert.equal(rZero.status, 400);
      assert.equal(rZero.data.code, 'NON_POSITIVE_PAYMENT');

      return 'Decimal cash, negative netPayable, decimal charge, negative discount, and zero cash all rejected with 400';
    });

    await runCase('S2-04', 'Invalid BS date, future BS date, unknown student & non-student target rejected', async () => {
      const rBadDate = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-BD1', student: { id: 'stu-s2-01' }, cashTendered: 1000, netPayable: 1000, dateBS: 'invalid-date' },
        'TOK_SECONDARY'
      );
      assert.equal(rBadDate.status, 400);
      assert.equal(rBadDate.data.code, 'INVALID_BS_DATE');

      const rFutDate = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-FD1', student: { id: 'stu-s2-01' }, cashTendered: 1000, netPayable: 1000, dateBS: '2099-01-01' },
        'TOK_SECONDARY'
      );
      assert.equal(rFutDate.status, 400);
      assert.equal(rFutDate.data.code, 'FUTURE_DATE_NOT_ALLOWED');

      const rGhost = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-GH1', student: { id: 'stu-does-not-exist' }, cashTendered: 1000, netPayable: 1000, dateBS: '2083-01-15' },
        'TOK_SECONDARY'
      );
      assert.equal(rGhost.status, 404);
      assert.equal(rGhost.data.code, 'STUDENT_NOT_FOUND');

      const rNonStu = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-NS1', student: { id: 'teacher-non-student' }, cashTendered: 1000, netPayable: 1000, dateBS: '2083-01-15' },
        'TOK_SECONDARY'
      );
      assert.equal(rNonStu.status, 400);
      assert.equal(rNonStu.data.code, 'INVALID_STUDENT_TARGET');

      return 'Invalid date=400, future date=400, missing student=404, non-student=400';
    });

    await runCase('S2-05', 'Authoritative live studentFees waterfall settlement ignores forged client student.fees', async () => {
      const r = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/payments/execute-cash',
        {
          receiptNo: 'RCP-S2-001',
          student: {
            id: 'stu-s2-01',
            fullName: 'FORGED NAME',
            // Malicious client-supplied fees payload trying to spoof dues
            fees: [{ id: 'FAKE_FEE_DOC', month: 'Baisakh', type: 'Tuition Fee', totalFee: 10, dueAmount: 10, paidAmount: 0, status: 'due' }]
          },
          cashTendered: 4500,
          netPayable: 6000,
          dateBS: '2083-01-15',
          academicYear: '2083'
        },
        'TOK_SECONDARY'
      );
      assert.equal(r.status, 201, `Unexpected: ${JSON.stringify(r.data)}`);
      assert.equal(r.data.result.breakdown.amountApplied, 4500);
      assert.equal(r.data.result.breakdown.remainingOutstanding, 1500);
      assert.equal(r.data.result.allocations.length, 2);

      // Verify live Firestore studentFees docs updated accurately & forged/voided docs untouched
      const baisakh = (await memDb.collection('studentFees').doc('sf-s2-baisakh').get()).data();
      const jestha = (await memDb.collection('studentFees').doc('sf-s2-jestha').get()).data();
      const forged = await memDb.collection('studentFees').doc('FAKE_FEE_DOC').get();
      const voided = (await memDb.collection('studentFees').doc('sf-s2-voided').get()).data();
      assert.equal(baisakh?.paidAmount, 3000);
      assert.equal(baisakh?.dueAmount, 0);
      assert.equal(baisakh?.status, 'paid');
      assert.equal(jestha?.paidAmount, 1500);
      assert.equal(jestha?.dueAmount, 1500);
      assert.equal(jestha?.status, 'partial');
      assert.equal(forged.exists, false);
      assert.equal(voided?.status, 'void');

      // Verify transaction, lock, cash_ledger, audit_logs, ledger_audit_logs
      const txDoc = (await memDb.collection('transactions').doc('TXN_RCP-S2-001').get()).data();
      assert.equal(txDoc?.studentName, 'Aarav Synthetic Staging'); // authoritative from users, not FORGED NAME
      assert.equal(txDoc?.dateBS, '2083-01-15');
      const lockDoc = await memDb.collection('payment_receipt_locks').doc('RCP-S2-001').get();
      assert.equal(lockDoc.exists, true);
      const ledgerDoc = (await memDb.collection('cash_ledger').doc('LEDGER_RCP-S2-001').get()).data();
      assert.equal(ledgerDoc?.amount, 4500);
      const audits = await memDb.collection('audit_logs').where('targetId', '==', 'TXN_RCP-S2-001').get();
      const ledgerAudits = await memDb.collection('ledger_audit_logs').where('targetId', '==', 'TXN_RCP-S2-001').get();
      assert.equal(audits.size, 1);
      assert.equal(ledgerAudits.size, 1);
      return 'Live Baisakh=paid(3000/0), Jestha=partial(1500/1500), forged client fee ignored, immutable audit written';
    });

    await runCase('S2-06', 'Open-day excess cash RETURN creates normalized refund_records & cash_ledger (Secondary Admin)', async () => {
      // Missing excessDecision must fail with 400
      const rNoDec = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-002', student: { id: 'stu-s2-01' }, cashTendered: 2000, netPayable: 1500, dateBS: '2083-01-15', academicYear: '2083' },
        'TOK_SECONDARY'
      );
      assert.equal(rNoDec.status, 400);
      assert.equal(rNoDec.data.code, 'EXCESS_DECISION_REQUIRED');

      const r = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-002', student: { id: 'stu-s2-01' }, cashTendered: 2000, netPayable: 1500, excessDecision: 'RETURN', dateBS: '2083-01-15', academicYear: '2083' },
        'TOK_SECONDARY'
      );
      assert.equal(r.status, 201, `Unexpected: ${JSON.stringify(r.data)}`);
      assert.equal(r.data.result.breakdown.amountApplied, 1500);
      assert.equal(r.data.result.breakdown.changeReturned, 500);

      const jestha = (await memDb.collection('studentFees').doc('sf-s2-jestha').get()).data();
      assert.equal(jestha?.paidAmount, 3000);
      assert.equal(jestha?.dueAmount, 0);
      assert.equal(jestha?.status, 'paid');

      const refDoc = (await memDb.collection('refund_records').doc('REF_RCP-S2-002').get()).data();
      assert.equal(refDoc?.type, 'EXCESS_CASH_RETURN');
      assert.equal(refDoc?.status, 'RETURNED_TO_GUARDIAN');
      assert.equal(refDoc?.receiptNo, 'RCP-S2-002');
      assert.equal(refDoc?.sourceReceiptNo, 'RCP-S2-002');
      assert.equal(refDoc?.amount, 500);
      assert.equal(refDoc?.refundAmount, 500);
      assert.equal(refDoc?.dateBS, '2083-01-15');
      assert.equal(refDoc?.refundDateBS, '2083-01-15');

      const refLedger = (await memDb.collection('cash_ledger').doc('LEDGER_REF_RCP-S2-002').get()).data();
      assert.equal(refLedger?.entryKind, 'REFUND_OUTFLOW');
      assert.equal(refLedger?.status, 'ACTIVE');
      assert.equal(refLedger?.dateBS, '2083-01-15');
      assert.equal(refLedger?.amount, 500);
      return 'Secondary Admin RETURN settled Jestha + wrote normalized refund_records & REFUND_OUTFLOW cash_ledger';
    });

    await runCase('S2-07', 'Open-day excess cash ADVANCE creation & subsequent FIFO advance consumption', async () => {
      const rAdv = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-003', student: { id: 'stu-s2-01' }, cashTendered: 4200, netPayable: 3000, excessDecision: 'ADVANCE', dateBS: '2083-01-15', academicYear: '2083' },
        'TOK_SECONDARY'
      );
      assert.equal(rAdv.status, 201);
      assert.equal(rAdv.data.result.breakdown.advanceCreated, 1200);
      const advDoc = (await memDb.collection('student_advances').doc('ADV_RCP-S2-003').get()).data();
      assert.equal(advDoc?.remainingCredit, 1200);
      assert.equal(advDoc?.remainingBalance, 1200);
      assert.equal(advDoc?.status, 'ACTIVE');
      const stuAfterAdv = (await memDb.collection('users').doc('stu-s2-01').get()).data();
      assert.equal(stuAfterAdv?.advanceBalance, 1200);

      // Consume advance FIFO on Shrawan (3000) with cashTendered=1800
      const rConsume = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-004', student: { id: 'stu-s2-01' }, cashTendered: 1800, netPayable: 3000, applyExistingAdvance: true, existingAdvanceToConsume: 1200, dateBS: '2083-01-15', academicYear: '2083' },
        'TOK_SECONDARY'
      );
      assert.equal(rConsume.status, 201);
      assert.equal(rConsume.data.result.breakdown.existingAdvanceConsumed, 1200);
      assert.equal(rConsume.data.result.breakdown.amountApplied, 3000);
      assert.equal(rConsume.data.result.breakdown.remainingOutstanding, 0);

      const advConsumed = (await memDb.collection('student_advances').doc('ADV_RCP-S2-003').get()).data();
      assert.equal(advConsumed?.remainingCredit, 0);
      assert.equal(advConsumed?.remainingBalance, 0);
      assert.equal(advConsumed?.status, 'CONSUMED');
      const shrawan = (await memDb.collection('studentFees').doc('sf-s2-shrawan').get()).data();
      assert.equal(shrawan?.status, 'paid');
      const stuFinal = (await memDb.collection('users').doc('stu-s2-01').get()).data();
      assert.equal(stuFinal?.advanceBalance, 0);
      return 'Created 1200 advance (remainingCredit & remainingBalance) and consumed FIFO to settle Shrawan';
    });

    await runCase('S2-08', 'Authoritative Remit Bill settlement resists forged netPayable, wrong student & void/paid bills', async () => {
      // Wrong student for BILL_S2_01
      const rWrongStu = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-B1', student: { id: 'stu-s2-01' }, cashTendered: 4000, netPayable: 4000, prefilledBillData: { id: 'BILL_S2_01' }, dateBS: '2083-01-15' },
        'TOK_SECONDARY'
      );
      assert.equal(rWrongStu.status, 403);
      assert.equal(rWrongStu.data.code, 'BILL_STUDENT_MISMATCH');

      // Voided bill rejected
      const rVoid = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-B2', student: { id: 'stu-s2-02' }, cashTendered: 2000, netPayable: 2000, prefilledBillData: { id: 'BILL_S2_VOID' }, dateBS: '2083-01-15' },
        'TOK_SECONDARY'
      );
      assert.equal(rVoid.status, 409);
      assert.equal(rVoid.data.code, 'BILL_VOIDED');

      // Attacker sends forged netPayable=100 on 4000 bill with cashTendered=4000 & excessDecision=ADVANCE
      const rBill = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-B3', student: { id: 'stu-s2-02' }, cashTendered: 4000, netPayable: 100, excessDecision: 'ADVANCE', prefilledBillData: { id: 'BILL_S2_01' }, dateBS: '2083-01-15', academicYear: '2083' },
        'TOK_SECONDARY'
      );
      assert.equal(rBill.status, 201, `Unexpected: ${JSON.stringify(rBill.data)}`);
      assert.equal(rBill.data.result.breakdown.netPayable, 4000); // server overrode forged 100
      assert.equal(rBill.data.result.breakdown.amountApplied, 4000);
      assert.equal(rBill.data.result.breakdown.advanceCreated, 0); // zero forged advance

      const billAfter = (await memDb.collection('remitBills').doc('BILL_S2_01').get()).data();
      assert.equal(billAfter?.status, 'paid');
      assert.equal(billAfter?.dueAmount, 0);
      const linkedFee = (await memDb.collection('studentFees').doc('sf-s2-bill-m1').get()).data();
      assert.equal(linkedFee?.status, 'paid');
      assert.equal(linkedFee?.paidAmount, 4000);

      // Re-paying already paid bill rejected
      const rAlreadyPaid = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-B4', student: { id: 'stu-s2-02' }, cashTendered: 1000, netPayable: 1000, prefilledBillData: { id: 'BILL_S2_01' }, dateBS: '2083-01-15' },
        'TOK_SECONDARY'
      );
      assert.equal(rAlreadyPaid.status, 409);
      assert.equal(rAlreadyPaid.data.code, 'BILL_ALREADY_PAID');
      return 'Bill ownership, void check, forged netPayable override (4000), linked studentFee sync & already-paid guard verified';
    });

    await runCase('S2-09', 'Duplicate receipt prevented (409 DUPLICATE_RECEIPT)', async () => {
      const rDup = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-001', student: { id: 'stu-s2-01' }, cashTendered: 1000, netPayable: 3000, dateBS: '2083-01-15' },
        'TOK_SECONDARY'
      );
      assert.equal(rDup.status, 409);
      assert.equal(rDup.data.code, 'DUPLICATE_RECEIPT');
      return 'HTTP 409 DUPLICATE_RECEIPT';
    });

    await runCase('S2-10', 'Closed-day & non-canonical date alias rejected without approval token (403 DAILY_CASH_CLOSED)', async () => {
      const r1 = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-CL1', student: { id: 'stu-s2-01' }, cashTendered: 3000, netPayable: 3000, dateBS: '2083-01-10', academicYear: '2083' },
        'TOK_SECONDARY'
      );
      assert.equal(r1.status, 403);
      assert.equal(r1.data.code, 'DAILY_CASH_CLOSED');

      const rAlias = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        { receiptNo: 'RCP-S2-CL2', student: { id: 'stu-s2-01' }, cashTendered: 3000, netPayable: 3000, dateBS: '2083-1-10', academicYear: '2083' },
        'TOK_PRIMARY'
      );
      assert.equal(rAlias.status, 403);
      assert.equal(rAlias.data.code, 'DAILY_CASH_CLOSED');

      // Ensure zero partial writes on Bhadra
      const bhadra = (await memDb.collection('studentFees').doc('sf-s2-bhadra').get()).data();
      assert.equal(bhadra?.paidAmount, 0);
      return 'Both 2083-01-10 and alias 2083-1-10 rejected with 403 DAILY_CASH_CLOSED (0 partial writes)';
    });

    await runCase('S2-11', 'Closed-day negative token tests (op, student, amount, target, dateBS, tampered, expired)', async () => {
      const badOp = await seedApprovalToken({ id: 'TOK_S2_OP', operationType: 'PAYMENT_REFUND', studentId: 'stu-s2-01', targetId: 'RCP-S2-CL3', amount: 3000 });
      const rOp = await httpJson(baseUrl, 'POST', '/api/fees/payments/execute-cash', { receiptNo: 'RCP-S2-CL3', student: { id: 'stu-s2-01' }, cashTendered: 3000, netPayable: 3000, dateBS: '2083-01-10', primaryApprovalRequestId: badOp.requestId, primaryApprovalToken: badOp.approvalToken }, 'TOK_SECONDARY');
      assert.equal(rOp.status, 403);
      assert.equal(rOp.data.code, 'OPERATION_MISMATCH');

      const badStu = await seedApprovalToken({ id: 'TOK_S2_STU', operationType: 'POST_CLOSING_PAYMENT', studentId: 'stu-s2-02', targetId: 'RCP-S2-CL3', amount: 3000 });
      const rStu = await httpJson(baseUrl, 'POST', '/api/fees/payments/execute-cash', { receiptNo: 'RCP-S2-CL3', student: { id: 'stu-s2-01' }, cashTendered: 3000, netPayable: 3000, dateBS: '2083-01-10', primaryApprovalRequestId: badStu.requestId, primaryApprovalToken: badStu.approvalToken }, 'TOK_SECONDARY');
      assert.equal(rStu.status, 403);
      assert.equal(rStu.data.code, 'STUDENT_MISMATCH');

      const badAmt = await seedApprovalToken({ id: 'TOK_S2_AMT', operationType: 'POST_CLOSING_PAYMENT', studentId: 'stu-s2-01', targetId: 'RCP-S2-CL3', amount: 1500 });
      const rAmt = await httpJson(baseUrl, 'POST', '/api/fees/payments/execute-cash', { receiptNo: 'RCP-S2-CL3', student: { id: 'stu-s2-01' }, cashTendered: 3000, netPayable: 3000, dateBS: '2083-01-10', primaryApprovalRequestId: badAmt.requestId, primaryApprovalToken: badAmt.approvalToken }, 'TOK_SECONDARY');
      assert.equal(rAmt.status, 403);
      assert.equal(rAmt.data.code, 'AMOUNT_MISMATCH');

      const badTgt = await seedApprovalToken({ id: 'TOK_S2_TGT', operationType: 'POST_CLOSING_PAYMENT', studentId: 'stu-s2-01', targetId: 'RCP-OTHER', amount: 3000 });
      const rTgt = await httpJson(baseUrl, 'POST', '/api/fees/payments/execute-cash', { receiptNo: 'RCP-S2-CL3', student: { id: 'stu-s2-01' }, cashTendered: 3000, netPayable: 3000, dateBS: '2083-01-10', primaryApprovalRequestId: badTgt.requestId, primaryApprovalToken: badTgt.approvalToken }, 'TOK_SECONDARY');
      assert.equal(rTgt.status, 403);
      assert.equal(rTgt.data.code, 'TARGET_MISMATCH');

      const badDateExtra = await seedApprovalToken({ id: 'TOK_S2_DATE', operationType: 'POST_CLOSING_PAYMENT', studentId: 'stu-s2-01', targetId: 'RCP-S2-CL3', amount: 3000, extra: { dateBS: '2083-01-09' } });
      const rDate = await httpJson(baseUrl, 'POST', '/api/fees/payments/execute-cash', { receiptNo: 'RCP-S2-CL3', student: { id: 'stu-s2-01' }, cashTendered: 3000, netPayable: 3000, dateBS: '2083-01-10', primaryApprovalRequestId: badDateExtra.requestId, primaryApprovalToken: badDateExtra.approvalToken }, 'TOK_SECONDARY');
      assert.equal(rDate.status, 403);
      assert.equal(rDate.data.code, 'TARGET_MISMATCH');

      const tamp = await seedApprovalToken({ id: 'TOK_S2_TAMP', operationType: 'POST_CLOSING_PAYMENT', studentId: 'stu-s2-01', targetId: 'RCP-S2-CL3', amount: 3000 });
      const rTamp = await httpJson(baseUrl, 'POST', '/api/fees/payments/execute-cash', { receiptNo: 'RCP-S2-CL3', student: { id: 'stu-s2-01' }, cashTendered: 3000, netPayable: 3000, dateBS: '2083-01-10', primaryApprovalRequestId: tamp.requestId, primaryApprovalToken: `${tamp.approvalToken}_BAD` }, 'TOK_SECONDARY');
      assert.equal(rTamp.status, 403);
      assert.equal(rTamp.data.code, 'TOKEN_MISMATCH');

      const exp = await seedApprovalToken({ id: 'TOK_S2_EXP', operationType: 'POST_CLOSING_PAYMENT', studentId: 'stu-s2-01', targetId: 'RCP-S2-CL3', amount: 3000, expiresInMs: -5000 });
      const rExp = await httpJson(baseUrl, 'POST', '/api/fees/payments/execute-cash', { receiptNo: 'RCP-S2-CL3', student: { id: 'stu-s2-01' }, cashTendered: 3000, netPayable: 3000, dateBS: '2083-01-10', primaryApprovalRequestId: exp.requestId, primaryApprovalToken: exp.approvalToken }, 'TOK_SECONDARY');
      assert.equal(rExp.status, 403);
      assert.equal(rExp.data.code, 'EXPIRED');
      const expDoc = (await memDb.collection('fee_approval_requests').doc('TOK_S2_EXP').get()).data();
      assert.equal(expDoc?.status, 'EXPIRED');

      return 'All 7 negative closed-day approval token cases rejected with exact codes';
    });

    const validClosedTok = await seedApprovalToken({
      id: 'TOK_S2_VALID_01',
      operationType: 'POST_CLOSING_PAYMENT',
      studentId: 'stu-s2-01',
      targetId: 'RCP-S2-CLOSED-OK',
      amount: 3000,
      extra: { dateBS: '2083-01-10' }
    });

    await runCase('S2-12', 'Valid bound POST_CLOSING_PAYMENT token settles live studentFees & consumes token atomically', async () => {
      const r = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        {
          receiptNo: 'RCP-S2-CLOSED-OK',
          student: { id: 'stu-s2-01' },
          cashTendered: 3000,
          netPayable: 3000,
          dateBS: '2083-01-10',
          academicYear: '2083',
          primaryApprovalRequestId: validClosedTok.requestId,
          primaryApprovalToken: validClosedTok.approvalToken
        },
        'TOK_SECONDARY'
      );
      assert.equal(r.status, 201, `Unexpected: ${JSON.stringify(r.data)}`);
      const bhadra = (await memDb.collection('studentFees').doc('sf-s2-bhadra').get()).data();
      assert.equal(bhadra?.status, 'paid');
      assert.equal(bhadra?.paidAmount, 3000);
      const consumed = (await memDb.collection('fee_approval_requests').doc('TOK_S2_VALID_01').get()).data();
      assert.equal(consumed?.status, 'CONSUMED');
      assert.equal(consumed?.consumedByTransactionId, 'TXN_RCP-S2-CLOSED-OK');
      const txDoc = (await memDb.collection('transactions').doc('TXN_RCP-S2-CLOSED-OK').get()).data();
      assert.equal(txDoc?.closedDayApprovalRequestId, 'TOK_S2_VALID_01');
      return 'Settled Bhadra on closed 2083-01-10, atomically consumed token, linked closedDayApprovalRequestId';
    });

    await runCase('S2-13', 'Replayed consumed POST_CLOSING_PAYMENT token rejected (403 ALREADY_CONSUMED)', async () => {
      // Seed token pointing to 2083-01-10 and mark CONSUMED, or replay TOK_S2_VALID_01 with matching targetId (already consumed -> 403)
      const replayTok = await seedApprovalToken({
        id: 'TOK_S2_REPLAY',
        operationType: 'POST_CLOSING_PAYMENT',
        studentId: 'stu-s2-01',
        targetId: '2083-01-10',
        amount: 3000
      });
      await memDb.collection('fee_approval_requests').doc('TOK_S2_REPLAY').set({ status: 'CONSUMED' }, { merge: true });
      const r = await httpJson(
        baseUrl, 'POST', '/api/fees/payments/execute-cash',
        {
          receiptNo: 'RCP-S2-CLOSED-REPLAY',
          student: { id: 'stu-s2-01' },
          cashTendered: 3000,
          netPayable: 3000,
          dateBS: '2083-01-10',
          primaryApprovalRequestId: replayTok.requestId,
          primaryApprovalToken: replayTok.approvalToken
        },
        'TOK_SECONDARY'
      );
      assert.equal(r.status, 403);
      assert.equal(r.data.code, 'ALREADY_CONSUMED');
      return 'HTTP 403 ALREADY_CONSUMED';
    });

    await runCase('S2-14', 'Concurrency A: 5 parallel duplicate receipt submissions -> strictly 1 succeeds, 4 rejected 409', async () => {
      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          httpJson(
            baseUrl, 'POST', '/api/fees/payments/execute-cash',
            { receiptNo: 'RCP-S2-CONC-DUP', student: { id: 'stu-s2-01' }, cashTendered: 1000, netPayable: 3000, dateBS: '2083-01-15', academicYear: '2083' },
            'TOK_SECONDARY'
          )
        )
      );
      const okCount = responses.filter((r) => r.status === 201).length;
      const dupCount = responses.filter((r) => r.status === 409 && r.data.code === 'DUPLICATE_RECEIPT').length;
      assert.equal(okCount, 1);
      assert.equal(dupCount, 4);
      const ashwin = (await memDb.collection('studentFees').doc('sf-s2-ashwin').get()).data();
      assert.equal(ashwin?.paidAmount, 1000);
      assert.equal(ashwin?.dueAmount, 2000);
      return '1x 201, 4x 409 DUPLICATE_RECEIPT, Ashwin credited strictly once (1000/2000)';
    });

    await runCase('S2-15', 'Concurrency B: 5 parallel closed-day payments sharing 1 token -> strictly 1 succeeds, 4 rejected 403', async () => {
      const concTok = await seedApprovalToken({
        id: 'TOK_S2_CONC_01',
        operationType: 'POST_CLOSING_PAYMENT',
        studentId: 'stu-s2-01',
        targetId: '2083-01-10',
        amount: 2000
      });
      const responses = await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          httpJson(
            baseUrl, 'POST', '/api/fees/payments/execute-cash',
            {
              receiptNo: `RCP-S2-CONC-TOK-${idx}`,
              student: { id: 'stu-s2-01' },
              cashTendered: 2000,
              netPayable: 2000,
              dateBS: '2083-01-10',
              academicYear: '2083',
              primaryApprovalRequestId: concTok.requestId,
              primaryApprovalToken: concTok.approvalToken
            },
            'TOK_SECONDARY'
          )
        )
      );
      const okCount = responses.filter((r) => r.status === 201).length;
      const consumedCount = responses.filter((r) => r.status === 403 && r.data.code === 'ALREADY_CONSUMED').length;
      assert.equal(okCount, 1);
      assert.equal(consumedCount, 4);
      const ashwin = (await memDb.collection('studentFees').doc('sf-s2-ashwin').get()).data();
      assert.equal(ashwin?.paidAmount, 3000);
      assert.equal(ashwin?.dueAmount, 0);
      assert.equal(ashwin?.status, 'paid');
      return '1x 201, 4x 403 ALREADY_CONSUMED, Ashwin settled strictly once to paid(3000/0)';
    });

    await runCase('S2-16', 'Daily Cash Closing reconciliation parity on 2083-01-15 (no double subtraction of EXCESS_CASH_RETURN)', async () => {
      // On 2083-01-15:
      // RCP-S2-001: tendered 4500, change 0 -> net 4500
      // RCP-S2-002: tendered 2000, change 500 -> net 1500 (plus REF_RCP-S2-002 EXCESS_CASH_RETURN & LEDGER_REF_RCP-S2-002 REFUND_OUTFLOW must NOT be double subtracted!)
      // RCP-S2-003: tendered 4200, change 0 -> net 4200
      // RCP-S2-004: tendered 1800, change 0 -> net 1800
      // RCP-S2-B3:  tendered 4000, change 0 -> net 4000
      // RCP-S2-CONC-DUP: tendered 1000, change 0 -> net 1000
      // Total net cash = 4500 + 1500 + 4200 + 1800 + 4000 + 1000 = 17000
      const rClose = await httpJson(
        baseUrl, 'POST', '/api/fees/daily-closing/submit',
        { dateBS: '2083-01-15', openingCashBalance: 1000, denominations: { 1000: 18 } },
        'TOK_SECONDARY'
      );
      assert.equal(rClose.status, 201, `Unexpected: ${JSON.stringify(rClose.data)}`);
      assert.equal(rClose.data.closing.grossFeeCashCollections, 17000);
      assert.equal(rClose.data.closing.refundsOutflow, 0);
      assert.equal(rClose.data.closing.pettyCashOutflow, 0);
      assert.equal(rClose.data.closing.expectedClosingCash, 18000);
      assert.equal(rClose.data.closing.variance, 0);
      return '2083-01-15 closed with exact expected=18000, variance=0 (zero double-subtraction of counter change)';
    });

    await runCase('S2-17', 'Browser executeCashFeePayment uses backend exclusively, strips client fees & fails closed without auth', async () => {
      const prevWindow = (globalThis as any).window;
      const prevFetch = globalThis.fetch;
      let capturedUrl = '';
      let capturedBody: any = null;
      let capturedAuth = '';
      try {
        (globalThis as any).window = {};
        Object.defineProperty(auth, 'currentUser', {
          configurable: true,
          value: { uid: 'u-browser', getIdToken: async () => 'BROWSER_JWT_S2', _stopProactiveRefresh: () => {} }
        });
        (globalThis as any).fetch = async (url: any, init: any) => {
          capturedUrl = String(url);
          capturedAuth = String(init?.headers?.Authorization || '');
          capturedBody = JSON.parse(String(init?.body || '{}'));
          return {
            ok: true,
            status: 201,
            json: async () => ({
              success: true,
              result: {
                transactionId: 'TXN_RCP-BR-1',
                receiptNo: 'RCP-BR-1',
                breakdown: { netPayable: 3000, cashTendered: 3000, amountApplied: 3000, remainingOutstanding: 0, excessAmount: 0, changeReturned: 0, advanceCreated: 0, existingAdvanceConsumed: 0 },
                allocations: []
              }
            })
          };
        };
        const res = await executeCashFeePayment({
          receiptNo: 'RCP-BR-1',
          student: { id: 'stu-s2-01', name: 'Aarav', class: '8', fees: [{ id: 'SHOULD_BE_STRIPPED' }] },
          cashTendered: 3000,
          netPayable: 3000,
          baseAmount: 3000,
          additionalCharges: [],
          discounts: [],
          paymentCategory: 'monthly',
          operatorName: 'Cashier',
          operatorUid: 'u-browser'
        });
        assert.equal(capturedUrl, '/api/fees/payments/execute-cash');
        assert.equal(capturedAuth, 'Bearer BROWSER_JWT_S2');
        assert.equal('fees' in (capturedBody?.student || {}), false);
        assert.equal(res.transactionId, 'TXN_RCP-BR-1');

        // Unauthenticated browser must fail closed with AUTH_REQUIRED
        Object.defineProperty(auth, 'currentUser', { configurable: true, value: null });
        let unauthErr = '';
        try {
          await executeCashFeePayment({
            receiptNo: 'RCP-BR-2',
            student: { id: 'stu-s2-01', name: 'Aarav', class: '8' },
            cashTendered: 3000,
            netPayable: 3000,
            baseAmount: 3000,
            additionalCharges: [],
            discounts: [],
            paymentCategory: 'monthly',
            operatorName: 'Cashier',
            operatorUid: 'u-browser'
          });
        } catch (err: any) {
          unauthErr = String(err?.message || err);
        }
        assert.ok(unauthErr.includes('AUTH_REQUIRED'), `Expected AUTH_REQUIRED, got: ${unauthErr}`);
        return 'Browser path calls /api/fees/payments/execute-cash exclusively, strips student.fees, and fails closed without auth';
      } finally {
        globalThis.fetch = prevFetch;
        Object.defineProperty(auth, 'currentUser', { configurable: true, value: null });
        if (prevWindow === undefined) delete (globalThis as any).window;
        else (globalThis as any).window = prevWindow;
      }
    });

    await runCase('S2-18', 'Step 1 Prerequisite: Authenticated browser submitDailyCashClosing uses trusted backend exclusively', async () => {
      const prevWindow = (globalThis as any).window;
      const prevFetch = globalThis.fetch;
      let calls = 0;
      let capturedUrl = '';
      let capturedAuth = '';
      try {
        (globalThis as any).window = {};
        Object.defineProperty(auth, 'currentUser', {
          configurable: true,
          value: { uid: 'u-close', getIdToken: async () => 'BROWSER_JWT_CLOSE', _stopProactiveRefresh: () => {} }
        });
        (globalThis as any).fetch = async (url: any, init: any) => {
          calls++;
          capturedUrl = String(url);
          capturedAuth = String(init?.headers?.Authorization || '');
          return {
            ok: true,
            status: 201,
            json: async () => ({
              success: true,
              closing: { id: '2083-01-16', dateBS: '2083-01-16', status: 'CLOSED', isLocked: true, expectedClosingCash: 500, countedActualCash: 500, variance: 0 }
            })
          };
        };
        const out = await submitDailyCashClosing({
          computation: { dateBS: '2083-01-16', openingCashBalance: 500, grossFeeCashCollections: 0, refundsOutflow: 0, pettyCashOutflow: 0, expectedClosingCash: 500, countedActualCash: 500, variance: 0, requiresPrimaryVarianceApproval: false, collectionCount: 0, refundCount: 0, pettyCashCount: 0 },
          denominations: { 1000: 0, 500: 1, 100: 0, 50: 0, 20: 0, 10: 0, 5: 0, 2: 0, 1: 0 },
          actorUid: 'u-close',
          actorName: 'Admin'
        });
        assert.equal(calls, 1);
        assert.equal(capturedUrl, '/api/fees/daily-closing/submit');
        assert.equal(capturedAuth, 'Bearer BROWSER_JWT_CLOSE');
        assert.equal(out.isLocked, true);

        // Backend 403 rejection must throw without Client-SDK fallback
        (globalThis as any).fetch = async () => ({
          ok: false,
          status: 403,
          json: async () => ({ code: 'PRIMARY_APPROVAL_REQUIRED', error: 'Variance requires approval' })
        });
        let err403 = '';
        try {
          await submitDailyCashClosing({
            computation: { dateBS: '2083-01-17', openingCashBalance: 500, grossFeeCashCollections: 0, refundsOutflow: 0, pettyCashOutflow: 0, expectedClosingCash: 500, countedActualCash: 400, variance: -100, requiresPrimaryVarianceApproval: true, collectionCount: 0, refundCount: 0, pettyCashCount: 0 },
            denominations: { 1000: 0, 500: 0, 100: 4, 50: 0, 20: 0, 10: 0, 5: 0, 2: 0, 1: 0 },
            actorUid: 'u-close',
            actorName: 'Admin'
          });
        } catch (err: any) {
          err403 = String(err?.message || err);
        }
        assert.ok(err403.includes('PRIMARY_APPROVAL_REQUIRED'));
        return 'Authenticated browser closing hits /api/fees/daily-closing/submit exclusively with zero Client-SDK fallback';
      } finally {
        globalThis.fetch = prevFetch;
        Object.defineProperty(auth, 'currentUser', { configurable: true, value: null });
        if (prevWindow === undefined) delete (globalThis as any).window;
        else (globalThis as any).window = prevWindow;
      }
    });
  } finally {
    server.close();
  }

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\n=== PHASE 10 STEP 2 SUMMARY: ${passed}/${results.length} PASSED, ${failed} FAILED ===`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Fatal Step 2 test runner error:', err);
  process.exit(1);
});
