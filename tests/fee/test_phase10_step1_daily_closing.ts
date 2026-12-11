/**
 * SHIKSHANTAR ERP — PHASE 10 STEP 1 VERIFICATION SUITE (P1-FIN-02)
 * Server-Authoritative Daily Cash Closing, Variance Binding, Lock Persistence & Audit Integrity
 *
 * Strictly isolated in-memory Express/Firestore harness using synthetic staging data only.
 * Zero production reads, zero production writes.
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
import {
  computeDailyCashClosing,
  submitDailyCashClosing,
  isDailyClosingRecordLocked
} from '../../src/lib/dailyCashClosingEngine';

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

function createTransactionalMemoryDb(seed: Record<string, Record<string, any>> = {}) {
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
        const tx = {
          async get(refOrQuery: any) {
            return await refOrQuery.get();
          },
          set(ref: any, data: Record<string, any>, opts?: { merge?: boolean }) {
            pendingOps.push(() => {
              const m = ensureCol(ref._col);
              const prevDoc = m.get(ref.id) || {};
              const resolved = resolveFieldValues(data, prevDoc);
              m.set(ref.id, opts?.merge ? { ...prevDoc, ...resolved } : resolved);
            });
          },
          update(ref: any, data: Record<string, any>) {
            pendingOps.push(() => {
              const m = ensureCol(ref._col);
              const prevDoc = m.get(ref.id);
              if (!prevDoc) throw new Error(`Doc ${ref.path} not found`);
              m.set(ref.id, { ...prevDoc, ...resolveFieldValues(data, prevDoc) });
            });
          },
          delete(ref: any) {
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

  // Seed synthetic staging ledger for 2083-01-10:
  // Opening = 1000
  // tx1: tendered=4000, changeReturned=500 -> net retained = 3500
  // tx2: CANCELLED (2000) -> ignored
  // refund1: EXCESS_CASH_RETURN / RETURNED_TO_GUARDIAN (500) -> excluded (already via changeReturned)
  // refund2: COMPLETED Fee Refund (400) -> refundsOutflow = 400
  // cash_ledger1: Expense category 'Fee Refund' / REFUND_OUTFLOW (400) -> excluded from pettyCashOutflow
  // cash_ledger2: Expense category 'Stationery' (300) -> pettyCashOutflow = 300
  // Authoritative expectedClosingCash = 1000 + 3500 - 400 - 300 = 3800
  const memDb = createTransactionalMemoryDb({
    users: {
      'stu-step1-01': {
        id: 'stu-step1-01',
        role: 'student',
        fullName: 'Synthetic Student One',
        class: '8',
        status: 'ACTIVE'
      }
    },
    transactions: {
      'TX_STEP1_01': {
        id: 'TX_STEP1_01',
        studentId: 'stu-step1-01',
        dateBS: '2083-01-10',
        status: 'SUCCESS',
        cashTendered: 4000,
        changeReturned: 500,
        amount: 3500
      },
      'TX_STEP1_02_CANCELLED': {
        id: 'TX_STEP1_02_CANCELLED',
        studentId: 'stu-step1-01',
        dateBS: '2083-01-10',
        status: 'CANCELLED',
        cashTendered: 2000,
        changeReturned: 0,
        amount: 2000
      }
    },
    refund_records: {
      'REF_EXCESS_CHANGE': {
        id: 'REF_EXCESS_CHANGE',
        type: 'EXCESS_CASH_RETURN',
        status: 'RETURNED_TO_GUARDIAN',
        dateBS: '2083-01-10',
        amount: 500
      },
      'REF_GENUINE_01': {
        id: 'REF_GENUINE_01',
        type: 'FEE_REFUND',
        status: 'COMPLETED',
        refundDateBS: '2083-01-10',
        refundAmount: 400
      }
    },
    cash_ledger: {
      'CL_REFUND_MIRROR': {
        id: 'CL_REFUND_MIRROR',
        type: 'Expense',
        category: 'Fee Refund',
        entryKind: 'REFUND_OUTFLOW',
        status: 'ACTIVE',
        dateBS: '2083-01-10',
        amount: 400
      },
      'CL_PETTY_01': {
        id: 'CL_PETTY_01',
        type: 'Expense',
        category: 'Stationery',
        status: 'ACTIVE',
        dateBS: '2083-01-10',
        amount: 300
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
          uid: 'uid-primary-staging',
          email: 'primary.staging@shikshantar.test',
          role: 'admin',
          adminTier: 'primary',
          userData: { fullName: 'Primary Admin Staging', role: 'admin', adminTier: 'primary' }
        };
      }
      if (token === 'TOK_SECONDARY') {
        return {
          uid: 'uid-secondary-staging',
          email: 'secondary.staging@shikshantar.test',
          role: 'admin',
          adminTier: 'secondary',
          userData: { fullName: 'Secondary Admin Staging', role: 'admin', adminTier: 'secondary' }
        };
      }
      if (token === 'TOK_TEACHER') {
        return {
          uid: 'uid-teacher-staging',
          email: 'teacher.staging@shikshantar.test',
          role: 'teacher',
          userData: { fullName: 'Teacher Staging', role: 'teacher' }
        };
      }
      if (token === 'TOK_STUDENT') {
        return {
          uid: 'uid-student-staging',
          email: 'student.staging@shikshantar.test',
          role: 'student',
          userData: { fullName: 'Student Staging', role: 'student' }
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
    targetId: string;
    amount: number;
    extra?: Record<string, unknown>;
    expiresInMs?: number;
  }) {
    const rawToken = generateSingleUseApprovalToken();
    const tokenHash = hashApprovalToken(rawToken);
    const payloadHash = computeServerApprovalPayloadHash({
      operationType: opts.operationType,
      studentId: '',
      amount: opts.amount,
      targetId: opts.targetId,
      extra: opts.extra || {}
    });
    const now = Date.now();
    await memDb.collection('fee_approval_requests').doc(opts.id).set({
      id: opts.id,
      operationType: opts.operationType,
      studentId: '',
      amount: opts.amount,
      targetId: opts.targetId,
      extra: opts.extra || {},
      payloadHash,
      tokenHash,
      status: 'APPROVED',
      approvedByName: 'Primary Admin Staging',
      approvedAtMs: now,
      tokenExpiresAtMs: now + (opts.expiresInMs ?? 15 * 60 * 1000)
    });
    return { requestId: opts.id, approvalToken: rawToken };
  }

  try {
    await runCase('S1-01', 'Unauthenticated request rejected (401)', async () => {
      const r = await httpJson(baseUrl, 'POST', '/api/fees/daily-closing/submit', {
        dateBS: '2083-01-10',
        openingCashBalance: 1000,
        countedActualCash: 3800
      });
      assert.equal(r.status, 401);
      return `HTTP ${r.status}`;
    });

    await runCase('S1-02', 'Teacher & Student roles rejected (403)', async () => {
      const rt = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/daily-closing/submit',
        { dateBS: '2083-01-10', openingCashBalance: 1000, countedActualCash: 3800 },
        'TOK_TEACHER'
      );
      const rs = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/daily-closing/submit',
        { dateBS: '2083-01-10', openingCashBalance: 1000, countedActualCash: 3800 },
        'TOK_STUDENT'
      );
      assert.equal(rt.status, 403);
      assert.equal(rs.status, 403);
      return `teacher=${rt.status}, student=${rs.status}`;
    });

    await runCase('S1-03', 'Strict whole-integer NPR & denomination validation', async () => {
      const rDec = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/daily-closing/submit',
        { dateBS: '2083-01-10', openingCashBalance: 100.5, countedActualCash: 3800 },
        'TOK_SECONDARY'
      );
      assert.equal(rDec.status, 400);
      assert.equal(rDec.data.code, 'INVALID_WHOLE_NPR_INTEGER');

      const rNeg = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/daily-closing/submit',
        { dateBS: '2083-01-10', openingCashBalance: 1000, denominations: { 1000: -1, 500: 10 } },
        'TOK_SECONDARY'
      );
      assert.equal(rNeg.status, 400);
      assert.equal(rNeg.data.code, 'INVALID_WHOLE_NPR_INTEGER');

      const rMismatch = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/daily-closing/submit',
        { dateBS: '2083-01-10', openingCashBalance: 1000, denominations: { 1000: 3 }, countedActualCash: 3800 },
        'TOK_SECONDARY'
      );
      assert.equal(rMismatch.status, 400);
      assert.equal(rMismatch.data.code, 'DENOMINATION_MISMATCH');
      return 'Decimal, negative denomination, and denomination-total mismatch all rejected with 400';
    });

    await runCase('S1-04', 'Future BS date & invalid date rejected (400)', async () => {
      const rFuture = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/daily-closing/submit',
        { dateBS: '2099-01-01', openingCashBalance: 0, countedActualCash: 0 },
        'TOK_PRIMARY'
      );
      assert.equal(rFuture.status, 400);
      assert.equal(rFuture.data.code, 'FUTURE_DATE_NOT_ALLOWED');

      const rBad = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/daily-closing/submit',
        { dateBS: 'not-a-date', openingCashBalance: 0, countedActualCash: 0 },
        'TOK_PRIMARY'
      );
      assert.equal(rBad.status, 400);
      assert.equal(rBad.data.code, 'INVALID_BS_DATE');
      return `future=${rFuture.data.code}, badDate=${rBad.data.code}`;
    });

    await runCase('S1-05', 'Secondary Admin forged variance:0 rejected via server recomputation', async () => {
      const r = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/daily-closing/submit',
        {
          dateBS: '2083-01-10',
          openingCashBalance: 1000,
          countedActualCash: 3500,
          expectedClosingCash: 3500,
          variance: 0,
          varianceExplanation: 'Trying to hide 300 shortage'
        },
        'TOK_SECONDARY'
      );
      assert.equal(r.status, 403);
      assert.equal(r.data.code, 'PRIMARY_APPROVAL_REQUIRED');
      assert.equal(r.data.expectedClosingCash, 3800);
      assert.equal(r.data.variance, -300);
      return `Rejected 403 PRIMARY_APPROVAL_REQUIRED (server expected=3800, variance=-300)`;
    });

    await runCase('S1-06', 'Tampered, wrong-op, wrong-amount, wrong-date, signed-variance-mismatch & expired tokens rejected', async () => {
      const badOp = await seedApprovalToken({ id: 'REQ_BAD_OP', operationType: 'PAYMENT_REFUND', targetId: '2083-01-10', amount: 300 });
      const rOp = await httpJson(
        baseUrl, 'POST', '/api/fees/daily-closing/submit',
        { dateBS: '2083-01-10', openingCashBalance: 1000, countedActualCash: 3500, varianceExplanation: 'Shortage', approvalRequestId: badOp.requestId, approvalToken: badOp.approvalToken },
        'TOK_SECONDARY'
      );
      assert.equal(rOp.status, 403);
      assert.equal(rOp.data.code, 'OPERATION_MISMATCH');

      const badAmt = await seedApprovalToken({ id: 'REQ_BAD_AMT', operationType: 'DAILY_CLOSING_VARIANCE', targetId: '2083-01-10', amount: 100 });
      const rAmt = await httpJson(
        baseUrl, 'POST', '/api/fees/daily-closing/submit',
        { dateBS: '2083-01-10', openingCashBalance: 1000, countedActualCash: 3500, varianceExplanation: 'Shortage', approvalRequestId: badAmt.requestId, approvalToken: badAmt.approvalToken },
        'TOK_SECONDARY'
      );
      assert.equal(rAmt.status, 403);
      assert.equal(rAmt.data.code, 'AMOUNT_MISMATCH');

      const badDate = await seedApprovalToken({ id: 'REQ_BAD_DATE', operationType: 'DAILY_CLOSING_VARIANCE', targetId: '2083-01-11', amount: 300 });
      const rDate = await httpJson(
        baseUrl, 'POST', '/api/fees/daily-closing/submit',
        { dateBS: '2083-01-10', openingCashBalance: 1000, countedActualCash: 3500, varianceExplanation: 'Shortage', approvalRequestId: badDate.requestId, approvalToken: badDate.approvalToken },
        'TOK_SECONDARY'
      );
      assert.equal(rDate.status, 403);
      assert.equal(rDate.data.code, 'TARGET_MISMATCH');

      // Approved +300 excess, attacker tries to close -300 shortage
      const badSign = await seedApprovalToken({
        id: 'REQ_BAD_SIGN',
        operationType: 'DAILY_CLOSING_VARIANCE',
        targetId: '2083-01-10',
        amount: 300,
        extra: { dateBS: '2083-01-10', expectedClosingCash: 3800, countedActualCash: 4100, variance: 300 }
      });
      const rSign = await httpJson(
        baseUrl, 'POST', '/api/fees/daily-closing/submit',
        { dateBS: '2083-01-10', openingCashBalance: 1000, countedActualCash: 3500, varianceExplanation: 'Shortage', approvalRequestId: badSign.requestId, approvalToken: badSign.approvalToken },
        'TOK_SECONDARY'
      );
      assert.equal(rSign.status, 403);
      assert.equal(rSign.data.code, 'VARIANCE_SIGN_MISMATCH');

      const tampered = await seedApprovalToken({
        id: 'REQ_TAMPERED_TOK',
        operationType: 'DAILY_CLOSING_VARIANCE',
        targetId: '2083-01-10',
        amount: 300,
        extra: { dateBS: '2083-01-10', expectedClosingCash: 3800, countedActualCash: 3500, variance: -300 }
      });
      const rTamp = await httpJson(
        baseUrl, 'POST', '/api/fees/daily-closing/submit',
        { dateBS: '2083-01-10', openingCashBalance: 1000, countedActualCash: 3500, varianceExplanation: 'Shortage', approvalRequestId: tampered.requestId, approvalToken: `${tampered.approvalToken}_TAMPERED` },
        'TOK_SECONDARY'
      );
      assert.equal(rTamp.status, 403);
      assert.equal(rTamp.data.code, 'TOKEN_MISMATCH');

      const expired = await seedApprovalToken({
        id: 'REQ_EXPIRED',
        operationType: 'DAILY_CLOSING_VARIANCE',
        targetId: '2083-01-10',
        amount: 300,
        expiresInMs: -5000
      });
      const rExp = await httpJson(
        baseUrl, 'POST', '/api/fees/daily-closing/submit',
        { dateBS: '2083-01-10', openingCashBalance: 1000, countedActualCash: 3500, varianceExplanation: 'Shortage', approvalRequestId: expired.requestId, approvalToken: expired.approvalToken },
        'TOK_SECONDARY'
      );
      assert.equal(rExp.status, 403);
      assert.equal(rExp.data.code, 'EXPIRED');
      const expDoc = (await memDb.collection('fee_approval_requests').doc('REQ_EXPIRED').get()).data();
      assert.equal(expDoc?.status, 'EXPIRED');

      return 'All 6 tampered/mismatched/expired token scenarios rejected with exact codes';
    });

    const validVarianceTok = await seedApprovalToken({
      id: 'REQ_VALID_VAR_01',
      operationType: 'DAILY_CLOSING_VARIANCE',
      targetId: '2083-01-10',
      amount: 300,
      extra: { dateBS: '2083-01-10', expectedClosingCash: 3800, countedActualCash: 3500, variance: -300 }
    });

    await runCase('S1-07', 'Valid bound DAILY_CLOSING_VARIANCE token closes & locks 2083-01-10 with audit logs', async () => {
      const r = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/daily-closing/submit',
        {
          dateBS: '2083-01-10',
          openingCashBalance: 1000,
          denominations: { 1000: 3, 500: 1 },
          countedActualCash: 3500,
          varianceExplanation: 'Verified shortage of NPR 300',
          handedOverTo: 'Principal Office',
          approvalRequestId: validVarianceTok.requestId,
          approvalToken: validVarianceTok.approvalToken
        },
        'TOK_SECONDARY'
      );
      assert.equal(r.status, 201, `Unexpected response: ${JSON.stringify(r.data)}`);
      assert.equal(r.data.closing.expectedClosingCash, 3800);
      assert.equal(r.data.closing.countedActualCash, 3500);
      assert.equal(r.data.closing.variance, -300);
      assert.equal(r.data.closing.status, 'CLOSED');
      assert.equal(r.data.closing.isLocked, true);

      const persisted = (await memDb.collection('daily_cash_closings').doc('2083-01-10').get()).data();
      assert.equal(persisted?.status, 'CLOSED');
      assert.equal(persisted?.isLocked, true);
      assert.equal(isDailyClosingRecordLocked(persisted), true);

      const consumedReq = (await memDb.collection('fee_approval_requests').doc('REQ_VALID_VAR_01').get()).data();
      assert.equal(consumedReq?.status, 'CONSUMED');

      const audits = await memDb.collection('audit_logs').where('targetId', '==', '2083-01-10').get();
      const ledgerAudits = await memDb.collection('ledger_audit_logs').where('targetId', '==', '2083-01-10').get();
      assert.equal(audits.size, 1);
      assert.equal(ledgerAudits.size, 1);
      assert.equal(audits.docs[0].data()?.afterState?.isLocked, true);
      return 'Closed 2083-01-10 (isLocked=true), consumed token atomically, wrote audit_logs + ledger_audit_logs';
    });

    await runCase('S1-08', 'Replayed consumed variance token rejected (403 ALREADY_CONSUMED)', async () => {
      // Seed another request pointing to same consumed doc with 2083-01-11? Or replay exact consumed token on 2083-01-11 after matching targetId
      const replayTok = await seedApprovalToken({
        id: 'REQ_REPLAY_TEST',
        operationType: 'DAILY_CLOSING_VARIANCE',
        targetId: '2083-01-11',
        amount: 200
      });
      await memDb.collection('fee_approval_requests').doc('REQ_REPLAY_TEST').set({ status: 'CONSUMED' }, { merge: true });
      const r = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/daily-closing/submit',
        {
          dateBS: '2083-01-11',
          openingCashBalance: 500,
          countedActualCash: 300,
          varianceExplanation: 'Replay attempt',
          approvalRequestId: replayTok.requestId,
          approvalToken: replayTok.approvalToken
        },
        'TOK_SECONDARY'
      );
      assert.equal(r.status, 403);
      assert.equal(r.data.code, 'ALREADY_CONSUMED');
      return `HTTP ${r.status} ${r.data.code}`;
    });

    await runCase('S1-09', 'Duplicate closing & non-canonical date alias rejected (409 DAILY_CASH_ALREADY_CLOSED)', async () => {
      const rDup = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/daily-closing/submit',
        { dateBS: '2083-01-10', openingCashBalance: 1000, countedActualCash: 3800 },
        'TOK_PRIMARY'
      );
      assert.equal(rDup.status, 409);
      assert.equal(rDup.data.code, 'DAILY_CASH_ALREADY_CLOSED');

      const rAlias = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/daily-closing/submit',
        { dateBS: '2083-1-10', openingCashBalance: 1000, countedActualCash: 3800 },
        'TOK_PRIMARY'
      );
      assert.equal(rAlias.status, 409);
      assert.equal(rAlias.data.code, 'DAILY_CASH_ALREADY_CLOSED');
      return 'Both canonical 2083-01-10 and alias 2083-1-10 rejected with 409';
    });

    await runCase('S1-10', 'Authorized zero-variance closing succeeds without approval token (201)', async () => {
      const r = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/daily-closing/submit',
        {
          dateBS: '2083-01-12',
          openingCashBalance: 1500,
          denominations: { 1000: 1, 500: 1 },
          handoverNote: 'Clean drawer handover'
        },
        'TOK_SECONDARY'
      );
      assert.equal(r.status, 201);
      assert.equal(r.data.closing.expectedClosingCash, 1500);
      assert.equal(r.data.closing.countedActualCash, 1500);
      assert.equal(r.data.closing.variance, 0);
      assert.equal(r.data.closing.status, 'CLOSED');
      assert.equal(r.data.closing.isLocked, true);
      return 'Closed 2083-01-12 with variance=0 and isLocked=true';
    });

    await runCase('S1-11', 'Concurrent duplicate closing submissions (5 parallel -> strictly 1 succeeds, 4 rejected 409)', async () => {
      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          httpJson(
            baseUrl,
            'POST',
            '/api/fees/daily-closing/submit',
            { dateBS: '2083-01-13', openingCashBalance: 2000, denominations: { 1000: 2 } },
            'TOK_SECONDARY'
          )
        )
      );
      const okCount = responses.filter((r) => r.status === 201).length;
      const conflictCount = responses.filter((r) => r.status === 409 && r.data.code === 'DAILY_CASH_ALREADY_CLOSED').length;
      assert.equal(okCount, 1);
      assert.equal(conflictCount, 4);
      const audits = await memDb.collection('audit_logs').where('targetId', '==', '2083-01-13').get();
      assert.equal(audits.size, 1);
      return `1x 201, 4x 409, strictly 1 closing doc & 1 audit log`;
    });

    await runCase('S1-12', 'Downstream closed-day & backdated mutations blocked on locked 2083-01-10', async () => {
      const rLedger = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/cash-ledger/save',
        {
          type: 'Expense',
          category: 'Tea',
          amount: 200,
          date: '2083-01-10',
          academicYear: '2083',
          remarks: 'Backdated expense attempt'
        },
        'TOK_SECONDARY'
      );
      assert.equal(rLedger.status, 403);
      assert.equal(rLedger.data.code, 'DAILY_CASH_CLOSED');

      const rPay = await httpJson(
        baseUrl,
        'POST',
        '/api/fees/payments/execute-cash',
        {
          receiptNo: 'RCP-2083-99001',
          student: { id: 'stu-step1-01', fullName: 'Synthetic Student One', class: '8' },
          cashTendered: 1000,
          netPayable: 1000,
          dateBS: '2083-01-10',
          academicYear: '2083'
        },
        'TOK_SECONDARY'
      );
      assert.equal(rPay.status, 403);
      assert.equal(rPay.data.code, 'DAILY_CASH_CLOSED');
      return `cash-ledger/save=${rLedger.data.code}, execute-cash=${rPay.data.code}`;
    });

    await runCase('S1-13', 'Client computeDailyCashClosing matches server math (no double subtraction of EXCESS_CASH_RETURN)', async () => {
      const comp = computeDailyCashClosing({
        dateBS: '2083-01-10',
        openingCashBalance: 1000,
        transactions: [
          { dateBS: '2083-01-10', status: 'SUCCESS', cashTendered: 4000, changeReturned: 500 },
          { dateBS: '2083-01-10', status: 'CANCELLED', cashTendered: 2000, changeReturned: 0 }
        ],
        refundRecords: [
          { dateBS: '2083-01-10', type: 'EXCESS_CASH_RETURN', status: 'RETURNED_TO_GUARDIAN', amount: 500 },
          { refundDateBS: '2083-01-10', type: 'FEE_REFUND', status: 'COMPLETED', refundAmount: 400 }
        ],
        pettyCashExpenses: [{ dateBS: '2083-01-10', status: 'ACTIVE', amount: 300 }],
        denominations: { 1000: 3, 500: 1, 100: 3 }
      });
      assert.equal(comp.grossFeeCashCollections, 3500);
      assert.equal(comp.refundsOutflow, 400);
      assert.equal(comp.pettyCashOutflow, 300);
      assert.equal(comp.expectedClosingCash, 3800);
      assert.equal(comp.countedActualCash, 3800);
      assert.equal(comp.variance, 0);
      return 'Client computation matches server authoritative expectedClosingCash=3800';
    });

    await runCase('S1-14', 'Browser submitDailyCashClosing fails closed without authenticated user (no Client-SDK setDoc fallback)', async () => {
      const prevWindow = (globalThis as any).window;
      try {
        (globalThis as any).window = {};
        let threwMsg = '';
        try {
          await submitDailyCashClosing({
            computation: {
              dateBS: '2083-01-15',
              openingCashBalance: 0,
              grossFeeCashCollections: 0,
              refundsOutflow: 0,
              pettyCashOutflow: 0,
              expectedClosingCash: 0,
              countedActualCash: 0,
              variance: 0,
              requiresPrimaryVarianceApproval: false,
              collectionCount: 0,
              refundCount: 0,
              pettyCashCount: 0
            },
            denominations: { 1000: 0, 500: 0, 100: 0, 50: 0, 20: 0, 10: 0, 5: 0, 2: 0, 1: 0 },
            actorUid: 'u1',
            actorName: 'Admin'
          });
        } catch (err: any) {
          threwMsg = String(err?.message || err);
        }
        assert.ok(threwMsg.includes('AUTH_REQUIRED'), `Expected AUTH_REQUIRED, got: ${threwMsg}`);
        return `Threw ${threwMsg.slice(0, 60)}`;
      } finally {
        if (prevWindow === undefined) delete (globalThis as any).window;
        else (globalThis as any).window = prevWindow;
      }
    });
  } finally {
    server.close();
  }

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\n=== PHASE 10 STEP 1 SUMMARY: ${passed}/${results.length} PASSED, ${failed} FAILED ===`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal Step 1 test runner error:', err);
  process.exit(1);
});
