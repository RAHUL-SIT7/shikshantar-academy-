/**
 * SHIKSHANTAR ERP — PHASE 10 STEP 3 VERIFICATION SUITE (P1-API-05, P1-API-06, NEW-04)
 * Server-Enforced Cash Ledger & Transaction Remarks Routes:
 *   - POST /api/fees/cash-ledger/save
 *   - POST /api/fees/cash-ledger/update
 *   - POST /api/fees/cash-ledger/cancel
 *
 * - Strictly isolated in-memory transactional Firestore harness enforcing Firestore's
 *   ALL-READS-BEFORE-WRITES transaction rule and transactional serialization.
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
            return refOrQuery.get();
          },
          set(ref: any, data: Record<string, any>, opts?: { merge?: boolean }) {
            hasWritten = true;
            pendingOps.push(() => {
              const m = ensureCol(ref._col);
              const prevDoc = m.get(ref.id) || {};
              const resolved = resolveFieldValues(data, prevDoc);
              m.set(ref.id, opts?.merge ? { ...prevDoc, ...resolved } : resolved);
            });
            return tx;
          },
          update(ref: any, data: Record<string, any>) {
            hasWritten = true;
            pendingOps.push(() => {
              const m = ensureCol(ref._col);
              const prevDoc = m.get(ref.id);
              if (!prevDoc) throw new Error(`Document ${ref._col}/${ref.id} does not exist.`);
              m.set(ref.id, { ...prevDoc, ...resolveFieldValues(data, prevDoc) });
            });
            return tx;
          },
          delete(ref: any) {
            hasWritten = true;
            pendingOps.push(() => {
              ensureCol(ref._col).delete(ref.id);
            });
            return tx;
          }
        };
        const result = await fn(tx);
        for (const op of pendingOps) op();
        return result;
      } finally {
        release();
      }
    },
    _dump(col: string): Record<string, any> {
      const m = ensureCol(col);
      const out: Record<string, any> = {};
      for (const [k, v] of m.entries()) out[k] = cloneVal(v);
      return out;
    }
  };
}

function buildMockAuthResolver() {
  const userMap: Record<string, any> = {
    TOKEN_PRIMARY_ADMIN: {
      uid: 'uid_syn_primary',
      email: 'syn.primary@shikshantar.staging.test',
      role: 'admin',
      adminTier: 'primary',
      userData: {
        uid: 'uid_syn_primary',
        role: 'admin',
        adminTier: 'primary',
        fullName: 'Synthetic Primary Admin',
        email: 'syn.primary@shikshantar.staging.test'
      }
    },
    TOKEN_SECONDARY_ADMIN: {
      uid: 'uid_syn_secondary',
      email: 'syn.secondary@shikshantar.staging.test',
      role: 'admin',
      adminTier: 'secondary',
      userData: {
        uid: 'uid_syn_secondary',
        role: 'admin',
        adminTier: 'secondary',
        fullName: 'Synthetic Secondary Admin',
        email: 'syn.secondary@shikshantar.staging.test'
      }
    },
    TOKEN_TEACHER: {
      uid: 'uid_syn_teacher',
      email: 'syn.teacher@shikshantar.staging.test',
      role: 'teacher',
      userData: {
        uid: 'uid_syn_teacher',
        role: 'teacher',
        fullName: 'Synthetic Teacher',
        email: 'syn.teacher@shikshantar.staging.test'
      }
    },
    TOKEN_STUDENT: {
      uid: 'uid_syn_student',
      email: 'syn.student@shikshantar.staging.test',
      role: 'student',
      userData: {
        uid: 'uid_syn_student',
        role: 'student',
        fullName: 'Synthetic Student',
        email: 'syn.student@shikshantar.staging.test'
      }
    }
  };
  return (req: any) => {
    const token = String(req?.headers?.authorization || '').replace(/^Bearer\s+/i, '').trim();
    return userMap[token] || null;
  };
}

function buildSeedUsers() {
  return {
    uid_syn_primary: {
      uid: 'uid_syn_primary',
      role: 'admin',
      adminTier: 'primary',
      fullName: 'Synthetic Primary Admin',
      email: 'syn.primary@shikshantar.staging.test'
    },
    uid_syn_secondary: {
      uid: 'uid_syn_secondary',
      role: 'admin',
      adminTier: 'secondary',
      fullName: 'Synthetic Secondary Admin',
      email: 'syn.secondary@shikshantar.staging.test'
    },
    uid_syn_teacher: {
      uid: 'uid_syn_teacher',
      role: 'teacher',
      fullName: 'Synthetic Teacher',
      email: 'syn.teacher@shikshantar.staging.test'
    },
    uid_syn_student: {
      uid: 'uid_syn_student',
      role: 'student',
      fullName: 'Synthetic Student',
      email: 'syn.student@shikshantar.staging.test'
    }
  };
}

async function jsonReq(
  baseUrl: string,
  method: string,
  path: string,
  token: string | null,
  body?: any
): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

async function seedApprovalToken(
  memDb: ReturnType<typeof createStrictTransactionalMemoryDb>,
  opts: {
    id: string;
    operationType: string;
    targetId: string;
    amount: number;
    studentId?: string;
    extra?: Record<string, any>;
    expiresOffsetMs?: number;
    status?: string;
  }
) {
  const rawToken = generateSingleUseApprovalToken();
  const tokenHash = hashApprovalToken(rawToken);
  const nowMs = Date.now();
  const payloadHash = computeServerApprovalPayloadHash({
    operationType: opts.operationType,
    studentId: opts.studentId || '',
    amount: opts.amount,
    targetId: opts.targetId,
    extra: opts.extra || {}
  });
  await memDb.collection('fee_approval_requests').doc(opts.id).set({
    id: opts.id,
    operationType: opts.operationType,
    status: opts.status || 'APPROVED',
    studentId: opts.studentId || '',
    targetId: opts.targetId,
    amount: opts.amount,
    extra: opts.extra || {},
    payloadHash,
    tokenHash,
    approvedByUid: 'uid_syn_primary',
    approvedByName: 'Synthetic Primary Admin',
    approvedAtMs: nowMs,
    tokenExpiresAtMs: nowMs + (opts.expiresOffsetMs ?? 10 * 60 * 1000)
  });
  return { requestId: opts.id, rawToken };
}

async function main() {
  const memDb = createStrictTransactionalMemoryDb({
    users: buildSeedUsers(),
    settings: {
      fee_policy: {
        cashOnlyMode: true,
        pettyCashReviewThreshold: 5000,
        dailyCashVarianceAlertThreshold: 0
      }
    },
    transactions: {
      TX_SYS_001: {
        id: 'TX_SYS_001',
        studentId: 'SYN_STU_001',
        studentName: 'Synthetic Student One',
        class: 'Grade 5',
        date: '2083-01-12',
        amount: 3500,
        remarks: 'Initial fee payment',
        status: 'ACTIVE',
        method: 'Cash'
      }
    },
    cash_ledger: {
      CL_FEE_COLLECTION: {
        id: 'CL_FEE_COLLECTION',
        type: 'Income',
        date: '2083-01-12',
        dateBS: '2083-01-12',
        canonicalDateYMD: '2083-01-12',
        amount: 3500,
        category: 'Fee Collection',
        transactionId: 'TX_SYS_001',
        receiptNo: 'RCP-SYN-001',
        status: 'ACTIVE'
      },
      CL_EXCESS_RETURN: {
        id: 'CL_EXCESS_RETURN',
        type: 'Expense',
        date: '2083-01-12',
        dateBS: '2083-01-12',
        canonicalDateYMD: '2083-01-12',
        amount: 500,
        category: 'Excess Return to Guardian',
        entryKind: 'REFUND_OUTFLOW',
        status: 'ACTIVE'
      }
    }
  });

  const app = await createApp({
    skipVite: true,
    skipOutboxWorker: true,
    injectedDb: memDb,
    mockAuthResolver: buildMockAuthResolver()
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const results: Array<{ id: string; name: string; pass: boolean; detail: string }> = [];
  async function runTest(id: string, name: string, fn: () => Promise<string>) {
    try {
      const detail = await fn();
      results.push({ id, name, pass: true, detail });
      console.log(`  [PASS] ${id}: ${name} -> ${detail}`);
    } catch (err: any) {
      results.push({ id, name, pass: false, detail: err?.message || String(err) });
      console.error(`  [FAIL] ${id}: ${name} -> ${err?.message || err}`);
    }
  }

  console.log('\n=== PHASE 10 STEP 3 CASH-LEDGER VERIFICATION SUITE ===');

  let openExpenseId = '';
  let movedEntryId = '';
  let closedEntryId = '';

  // S3-01: RBAC Enforcement (Unauthenticated 401, Teacher 403, Student 403) across save, update, cancel
  await runTest('S3-01', 'RBAC: Reject unauthenticated, teacher, and student callers across save/update/cancel', async () => {
    const routes = [
      { path: '/api/fees/cash-ledger/save', body: { type: 'Expense', date: '2083-01-12', amount: 500, category: 'Stationery' } },
      { path: '/api/fees/cash-ledger/update', body: { targetId: 'CL_FEE_COLLECTION', remarks: 'hack' } },
      { path: '/api/fees/cash-ledger/cancel', body: { targetId: 'CL_FEE_COLLECTION', reason: 'hack' } }
    ];
    for (const r of routes) {
      const rUnauth = await jsonReq(baseUrl, 'POST', r.path, null, r.body);
      assert.equal(rUnauth.status, 401, `${r.path} unauth expected 401`);
      const rTeacher = await jsonReq(baseUrl, 'POST', r.path, 'TOKEN_TEACHER', r.body);
      assert.equal(rTeacher.status, 403, `${r.path} teacher expected 403`);
      const rStudent = await jsonReq(baseUrl, 'POST', r.path, 'TOKEN_STUDENT', r.body);
      assert.equal(rStudent.status, 403, `${r.path} student expected 403`);
    }
    return 'All 3 routes rejected unauth (401), teacher (403), and student (403)';
  });

  // S3-02: Strict whole-integer NPR, cash-only policy, and BS date/future-date validation on /save
  await runTest('S3-02', 'Input validation: Reject decimals, zero/negative NPR, non-cash methods, invalid & future BS dates', async () => {
    const rFloat = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_SECONDARY_ADMIN', {
      type: 'Expense', date: '2083-01-12', amount: 125.5, category: 'Stationery'
    });
    assert.equal(rFloat.status, 400);
    assert.equal(rFloat.data.code, 'INVALID_WHOLE_NPR_INTEGER');

    const rFloatStr = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_SECONDARY_ADMIN', {
      type: 'Expense', date: '2083-01-12', amount: '125.50', category: 'Stationery'
    });
    assert.equal(rFloatStr.status, 400);
    assert.equal(rFloatStr.data.code, 'INVALID_WHOLE_NPR_INTEGER');

    const rZero = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_SECONDARY_ADMIN', {
      type: 'Expense', date: '2083-01-12', amount: 0, category: 'Stationery'
    });
    assert.equal(rZero.status, 400);
    assert.equal(rZero.data.code, 'INVALID_WHOLE_NPR_INTEGER');

    const rNeg = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_SECONDARY_ADMIN', {
      type: 'Expense', date: '2083-01-12', amount: -500, category: 'Stationery'
    });
    assert.equal(rNeg.status, 400);
    assert.equal(rNeg.data.code, 'INVALID_WHOLE_NPR_INTEGER');

    const rEsewa = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_SECONDARY_ADMIN', {
      type: 'Expense', date: '2083-01-12', amount: 500, category: 'Stationery', method: 'eSewa'
    });
    assert.equal(rEsewa.status, 400);
    assert.equal(rEsewa.data.code, 'CASH_ONLY_POLICY_VIOLATION');

    const rBadDate = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_SECONDARY_ADMIN', {
      type: 'Expense', date: '2083-99-99', amount: 500, category: 'Stationery'
    });
    assert.equal(rBadDate.status, 400);
    assert.equal(rBadDate.data.code, 'INVALID_BS_DATE');

    const rFutureDate = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_SECONDARY_ADMIN', {
      type: 'Expense', date: '2099-01-01', amount: 500, category: 'Stationery'
    });
    assert.equal(rFutureDate.status, 400);
    assert.equal(rFutureDate.data.code, 'FUTURE_DATE_NOT_ALLOWED');

    return 'Rejected floats, zero/negative NPR, eSewa non-cash, invalid BS date, and future BS date';
  });

  // S3-03: Protected categories blocked case-insensitively on /save
  await runTest('S3-03', 'Protected categories: Block Fee Collection, fee refund, and Excess Return to Guardian on /save', async () => {
    for (const cat of ['Fee Collection', 'fee collection', 'FEE REFUND', 'Excess Return to Guardian']) {
      const r = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_PRIMARY_ADMIN', {
        type: 'Expense', date: '2083-01-12', amount: 1000, category: cat
      });
      assert.equal(r.status, 403, `Expected 403 for category "${cat}"`);
      assert.equal(r.data.code, 'PROTECTED_CATEGORY');
    }
    return 'All protected fee categories blocked with 403 PROTECTED_CATEGORY';
  });

  // S3-04: Open-day save <= threshold succeeds + writes canonical dateBS + audit logs
  await runTest('S3-04', 'Open-day /save: Secondary Admin expense <= threshold succeeds with canonical dateBS & audit logs', async () => {
    const r = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_SECONDARY_ADMIN', {
      type: 'Expense',
      date: '12 Baisakh 2083',
      amount: 1200,
      category: 'Stationery',
      remarks: 'Chalk & whiteboard markers',
      idempotencyKey: 'SYN_IDEM_OPEN_01'
    });
    assert.equal(r.status, 201);
    assert.equal(r.data.success, true);
    openExpenseId = r.data.id;
    assert.equal(openExpenseId, 'LEDGER_MAN_SYN_IDEM_OPEN_01');
    const doc = memDb._dump('cash_ledger')[openExpenseId];
    assert.equal(doc.amount, 1200);
    assert.equal(doc.dateBS, '2083-01-12');
    assert.equal(doc.canonicalDateYMD, '2083-01-12');
    assert.equal(doc.method, 'Cash');
    assert.equal(doc.status, 'ACTIVE');
    const audits = Object.values(memDb._dump('audit_logs')).filter((a: any) => a.targetId === openExpenseId);
    const ledgerAudits = Object.values(memDb._dump('ledger_audit_logs')).filter((a: any) => a.targetId === openExpenseId);
    assert.ok(audits.length >= 1, 'Expected audit_logs record');
    assert.ok(ledgerAudits.length >= 1, 'Expected ledger_audit_logs record');
    return `Saved ${openExpenseId} (NPR 1200, dateBS=2083-01-12) with immutable audit logs`;
  });

  // S3-05: Idempotency & concurrency on /save (duplicate key -> 409 DUPLICATE_ENTRY)
  await runTest('S3-05', 'Idempotency & Concurrency: Parallel /save with same idempotencyKey creates strictly 1 entry', async () => {
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_SECONDARY_ADMIN', {
          type: 'Expense',
          date: '2083-01-12',
          amount: 800,
          category: 'Electricity',
          remarks: 'Double click test',
          idempotencyKey: 'SYN_RACE_KEY_01'
        })
      )
    );
    const created = responses.filter((r) => r.status === 201);
    const dupes = responses.filter((r) => r.status === 409 && r.data.code === 'DUPLICATE_ENTRY');
    assert.equal(created.length, 1, 'Strictly 1 parallel save must succeed');
    assert.equal(dupes.length, 4, 'Remaining 4 must fail with 409 DUPLICATE_ENTRY');
    movedEntryId = created[0].data.id;
    return '5 concurrent /save calls -> 1 created (201), 4 rejected (409 DUPLICATE_ENTRY)';
  });

  // S3-06: Petty-cash threshold enforcement + settings/fee_control_policy fallback
  await runTest('S3-06', 'Petty-cash threshold: Fallback to settings/fee_control_policy when fee_policy omits threshold', async () => {
    // Remove pettyCashReviewThreshold from settings/fee_policy and place threshold=3000 in settings/fee_control_policy
    await memDb.collection('settings').doc('fee_policy').set({ cashOnlyMode: true });
    await memDb.collection('settings').doc('fee_control_policy').set({ pettyCashReviewThreshold: 3000 });

    // Secondary Admin posting 4000 (> 3000 fallback) without token -> 403 PETTY_CASH_APPROVAL_REQUIRED
    const rBlocked = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_SECONDARY_ADMIN', {
      type: 'Expense', date: '2083-01-12', amount: 4000, category: 'Maintenance'
    });
    assert.equal(rBlocked.status, 403);
    assert.equal(rBlocked.data.code, 'PETTY_CASH_APPROVAL_REQUIRED');

    // Primary Admin posting 4000 on open day succeeds directly
    const rPrimary = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_PRIMARY_ADMIN', {
      type: 'Expense', date: '2083-01-12', amount: 4000, category: 'Maintenance', idempotencyKey: 'SYN_PRIMARY_OPEN_4000'
    });
    assert.equal(rPrimary.status, 201);

    // Restore settings/fee_policy threshold=5000 for remaining tests
    await memDb.collection('settings').doc('fee_policy').set({ cashOnlyMode: true, pettyCashReviewThreshold: 5000 });
    return 'Fallback threshold (NPR 3000) blocked Secondary Admin (403 PETTY_CASH_APPROVAL_REQUIRED) and allowed Primary Admin (201)';
  });

  // S3-07: Token negative cases on /save (wrong op, wrong amount, wrong date/target, tampered token, expired)
  await runTest('S3-07', 'Approval token binding on /save: Reject wrong op, wrong amount, cross-date target, tamper, and expiry', async () => {
    // Wrong op
    const wrongOp = await seedApprovalToken(memDb, {
      id: 'APR_S3_WRONG_OP', operationType: 'FEE_REFUND', targetId: '2083-01-12', amount: 7500
    });
    const rWrongOp = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_SECONDARY_ADMIN', {
      type: 'Expense', date: '2083-01-12', amount: 7500, category: 'Repair',
      approvalRequestId: wrongOp.requestId, approvalToken: wrongOp.rawToken
    });
    assert.equal(rWrongOp.status, 403);
    assert.equal(rWrongOp.data.code, 'OPERATION_MISMATCH');

    // Cross-date target hijack (token bound to 2083-01-10 used on 2083-01-12)
    const crossDate = await seedApprovalToken(memDb, {
      id: 'APR_S3_CROSS_DATE', operationType: 'PETTY_CASH_ABOVE_THRESHOLD', targetId: '2083-01-10', amount: 7500
    });
    const rCrossDate = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_SECONDARY_ADMIN', {
      type: 'Expense', date: '2083-01-12', amount: 7500, category: 'Repair',
      approvalRequestId: crossDate.requestId, approvalToken: crossDate.rawToken
    });
    assert.equal(rCrossDate.status, 403);
    assert.equal(rCrossDate.data.code, 'TARGET_MISMATCH');

    // Amount mismatch (token for 7500 used for 9000)
    const wrongAmt = await seedApprovalToken(memDb, {
      id: 'APR_S3_WRONG_AMT', operationType: 'PETTY_CASH_ABOVE_THRESHOLD', targetId: '2083-01-12', amount: 7500
    });
    const rWrongAmt = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_SECONDARY_ADMIN', {
      type: 'Expense', date: '2083-01-12', amount: 9000, category: 'Repair',
      approvalRequestId: wrongAmt.requestId, approvalToken: wrongAmt.rawToken
    });
    assert.equal(rWrongAmt.status, 403);
    assert.equal(rWrongAmt.data.code, 'AMOUNT_MISMATCH');

    // Tampered token string
    const rTamper = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_SECONDARY_ADMIN', {
      type: 'Expense', date: '2083-01-12', amount: 7500, category: 'Repair',
      approvalRequestId: wrongAmt.requestId, approvalToken: 'TAMPERED-TOKEN-999'
    });
    assert.equal(rTamper.status, 403);
    assert.equal(rTamper.data.code, 'TOKEN_MISMATCH');

    // Expired token -> 403 EXPIRED and status transitions to EXPIRED
    const expired = await seedApprovalToken(memDb, {
      id: 'APR_S3_EXPIRED', operationType: 'PETTY_CASH_ABOVE_THRESHOLD', targetId: '2083-01-12', amount: 7500, expiresOffsetMs: -5000
    });
    const rExpired = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_SECONDARY_ADMIN', {
      type: 'Expense', date: '2083-01-12', amount: 7500, category: 'Repair',
      approvalRequestId: expired.requestId, approvalToken: expired.rawToken
    });
    assert.equal(rExpired.status, 403);
    assert.equal(rExpired.data.code, 'EXPIRED');
    assert.equal(memDb._dump('fee_approval_requests')['APR_S3_EXPIRED'].status, 'EXPIRED');

    return 'Rejected wrong op, cross-date target, wrong amount, tampered token, and expired token (auto-marked EXPIRED)';
  });

  // S3-08: Concurrent replay of 1 valid PETTY_CASH_ABOVE_THRESHOLD token -> strictly 1 succeeds
  await runTest('S3-08', 'Concurrency & Replay on /save: 5 parallel calls sharing 1 approval token -> strictly 1 succeeds', async () => {
    const tok = await seedApprovalToken(memDb, {
      id: 'APR_S3_CONC_SAVE', operationType: 'PETTY_CASH_ABOVE_THRESHOLD', targetId: '2083-01-12', amount: 7500
    });
    const responses = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_SECONDARY_ADMIN', {
          type: 'Expense',
          date: '2083-01-12',
          targetId: '2083-01-12',
          amount: 7500,
          category: 'Generator Fuel',
          idempotencyKey: `SYN_CONC_TOK_${idx}`,
          approvalRequestId: tok.requestId,
          approvalToken: tok.rawToken
        })
      )
    );
    const ok = responses.filter((r) => r.status === 201);
    const consumed = responses.filter((r) => r.status === 403 && r.data.code === 'ALREADY_CONSUMED');
    assert.equal(ok.length, 1, 'Strictly 1 request must consume the token');
    assert.equal(consumed.length, 4, 'Remaining 4 must be rejected with ALREADY_CONSUMED');
    assert.equal(memDb._dump('fee_approval_requests')['APR_S3_CONC_SAVE'].status, 'CONSUMED');
    return '5 concurrent requests with 1 token -> 1 succeeded (201), 4 rejected (403 ALREADY_CONSUMED)';
  });

  // S3-09: /update immutability for isSystem transactions & fee-linked cash_ledger entries (including Excess Return to Guardian)
  await runTest('S3-09', '/update immutability: Block amount & date tampering on system tx, Fee Collection, and Excess Return to Guardian', async () => {
    const rSysAmt = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/update', 'TOKEN_PRIMARY_ADMIN', {
      targetId: 'TX_SYS_001', isSystem: true, amount: 100, remarks: 'Tamper amount'
    });
    assert.equal(rSysAmt.status, 403);
    assert.equal(rSysAmt.data.code, 'AMOUNT_IMMUTABLE');

    const rSysDate = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/update', 'TOKEN_PRIMARY_ADMIN', {
      targetId: 'TX_SYS_001', isSystem: true, date: '2083-01-11', remarks: 'Tamper date'
    });
    assert.equal(rSysDate.status, 403);
    assert.equal(rSysDate.data.code, 'DATE_IMMUTABLE');

    const rFeeCol = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/update', 'TOKEN_PRIMARY_ADMIN', {
      targetId: 'CL_FEE_COLLECTION', amount: 10, remarks: 'Tamper fee collection'
    });
    assert.equal(rFeeCol.status, 403);
    assert.equal(rFeeCol.data.code, 'AMOUNT_IMMUTABLE');

    const rExcess = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/update', 'TOKEN_PRIMARY_ADMIN', {
      targetId: 'CL_EXCESS_RETURN', amount: 10, remarks: 'Tamper excess return'
    });
    assert.equal(rExcess.status, 403);
    assert.equal(rExcess.data.code, 'AMOUNT_IMMUTABLE');

    // Remarks-only update on system transaction succeeds
    const rSysNote = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/update', 'TOKEN_SECONDARY_ADMIN', {
      targetId: 'TX_SYS_001', isSystem: true, remarks: 'Verified counter receipt'
    });
    assert.equal(rSysNote.status, 200);
    return 'Blocked amount/date mutation on system & fee-linked entries; permitted remarks-only audit note';
  });

  // S3-10: /update whole-integer NPR validation & Secondary Admin threshold escalation
  await runTest('S3-10', '/update threshold & NPR check: Reject decimal amount; require token when Secondary Admin escalates > 5000', async () => {
    const rFloat = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/update', 'TOKEN_SECONDARY_ADMIN', {
      targetId: openExpenseId, amount: 1250.75, remarks: 'Decimal edit'
    });
    assert.equal(rFloat.status, 400);
    assert.equal(rFloat.data.code, 'INVALID_WHOLE_NPR_INTEGER');

    const rEscalate = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/update', 'TOKEN_SECONDARY_ADMIN', {
      targetId: openExpenseId, amount: 6500, remarks: 'Escalated expense'
    });
    assert.equal(rEscalate.status, 403);
    assert.equal(rEscalate.data.code, 'PETTY_CASH_APPROVAL_REQUIRED');

    // With valid bound PETTY_CASH_ABOVE_THRESHOLD token -> succeeds
    const tok = await seedApprovalToken(memDb, {
      id: 'APR_S3_UPD_THRESH', operationType: 'PETTY_CASH_ABOVE_THRESHOLD', targetId: openExpenseId, amount: 6500
    });
    const rOk = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/update', 'TOKEN_SECONDARY_ADMIN', {
      targetId: openExpenseId,
      amount: 6500,
      remarks: 'Approved escalation',
      approvalRequestId: tok.requestId,
      approvalToken: tok.rawToken
    });
    assert.equal(rOk.status, 200);
    assert.equal(memDb._dump('cash_ledger')[openExpenseId].amount, 6500);
    assert.equal(memDb._dump('fee_approval_requests')['APR_S3_UPD_THRESH'].status, 'CONSUMED');
    return 'Rejected float & unapproved escalation; succeeded with bound token (amount=6500, token CONSUMED)';
  });

  // S3-11: Closed-day protection on moving an open-day entry onto a CLOSED date via /update
  await runTest('S3-11', '/update date-move guard: Block moving open-day entry onto CLOSED BS date without approval token', async () => {
    await memDb.collection('daily_cash_closings').doc('2083-01-10').set({
      id: '2083-01-10', dateBS: '2083-01-10', status: 'CLOSED', isLocked: true, variance: 0
    });
    const rMoveBlocked = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/update', 'TOKEN_PRIMARY_ADMIN', {
      targetId: movedEntryId, date: '2083-01-10', remarks: 'Sneak onto closed day'
    });
    assert.equal(rMoveBlocked.status, 403);
    assert.equal(rMoveBlocked.data.code, 'DAILY_CASH_CLOSED');

    // Entry must remain on 2083-01-12
    assert.equal(memDb._dump('cash_ledger')[movedEntryId].canonicalDateYMD, '2083-01-12');
    return 'Blocked moving open-day entry onto closed date 2083-01-10 with 403 DAILY_CASH_CLOSED';
  });

  // S3-12: Closed-day /save, /update, and /cancel enforcement + NEW-04 Mismatch A (POST_CLOSING_PAYMENT on /cancel!)
  await runTest('S3-12', 'Closed-day & NEW-04 Mismatch A: /cancel accepts POST_CLOSING_PAYMENT token matching TransactionHistoryTab.tsx:242', async () => {
    // Seed a manual entry on 2083-01-10 BEFORE locking or via approved save on closed day 2083-01-10
    const saveTok = await seedApprovalToken(memDb, {
      id: 'APR_S3_CLOSED_SAVE', operationType: 'POST_CLOSING_PAYMENT', targetId: '2083-01-10', amount: 1500
    });
    const rClosedSave = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_SECONDARY_ADMIN', {
      type: 'Expense',
      date: '2083-01-10',
      targetId: '2083-01-10',
      amount: 1500,
      category: 'Post-Closing Repair',
      idempotencyKey: 'SYN_CLOSED_ENTRY_01',
      approvalRequestId: saveTok.requestId,
      approvalToken: saveTok.rawToken
    });
    assert.equal(rClosedSave.status, 201);
    closedEntryId = rClosedSave.data.id;

    // Closed-day /update without token -> 403 DAILY_CASH_CLOSED
    const rClosedUpdNoTok = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/update', 'TOKEN_PRIMARY_ADMIN', {
      targetId: closedEntryId, amount: 1600, remarks: 'Unapproved closed edit'
    });
    assert.equal(rClosedUpdNoTok.status, 403);
    assert.equal(rClosedUpdNoTok.data.code, 'DAILY_CASH_CLOSED');

    // Closed-day /cancel without token -> 403 DAILY_CASH_CLOSED
    const rClosedCancelNoTok = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/cancel', 'TOKEN_PRIMARY_ADMIN', {
      targetId: closedEntryId, reason: 'Unapproved closed cancel'
    });
    assert.equal(rClosedCancelNoTok.status, 403);
    assert.equal(rClosedCancelNoTok.data.code, 'DAILY_CASH_CLOSED');

    // Closed-day /cancel WITH bound POST_CLOSING_PAYMENT token (exact operationType sent by TransactionHistoryTab.tsx:242) -> 200 OK
    const cancelTok = await seedApprovalToken(memDb, {
      id: 'APR_S3_CLOSED_CANCEL', operationType: 'POST_CLOSING_PAYMENT', targetId: closedEntryId, amount: 1500
    });
    const rClosedCancelOk = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/cancel', 'TOKEN_SECONDARY_ADMIN', {
      targetId: closedEntryId,
      reason: 'Authorized post-closing cancellation',
      approvalRequestId: cancelTok.requestId,
      approvalToken: cancelTok.rawToken
    });
    assert.equal(rClosedCancelOk.status, 200);
    assert.equal(rClosedCancelOk.data.success, true);
    assert.equal(memDb._dump('cash_ledger')[closedEntryId].status, 'CANCELLED');
    assert.equal(memDb._dump('cash_ledger')[closedEntryId].approvalRequestId, 'APR_S3_CLOSED_CANCEL');
    assert.equal(memDb._dump('fee_approval_requests')['APR_S3_CLOSED_CANCEL'].status, 'CONSUMED');

    // Replay same cancel or edit cancelled entry -> 409
    const rCancelAgain = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/cancel', 'TOKEN_SECONDARY_ADMIN', {
      targetId: closedEntryId,
      reason: 'Duplicate cancel',
      approvalRequestId: cancelTok.requestId,
      approvalToken: cancelTok.rawToken
    });
    assert.equal(rCancelAgain.status, 409);
    assert.equal(rCancelAgain.data.code, 'ALREADY_CANCELLED');

    const rEditCancelled = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/update', 'TOKEN_PRIMARY_ADMIN', {
      targetId: closedEntryId, amount: 1700, remarks: 'Edit cancelled entry'
    });
    assert.equal(rEditCancelled.status, 409);
    assert.equal(rEditCancelled.data.code, 'ENTRY_CANCELLED');

    return 'Closed-day save/cancel with POST_CLOSING_PAYMENT succeeded; token CONSUMED; cancelled entry locked from re-cancel & edit (409)';
  });

  // S3-13: /cancel blocks fee-linked & Excess Return to Guardian + strict targetId binding (empty rec.targetId rejected)
  await runTest('S3-13', '/cancel protection: Block fee-linked / Excess Return to Guardian & reject empty/mismatched token targetId', async () => {
    const rFeeCol = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/cancel', 'TOKEN_PRIMARY_ADMIN', {
      targetId: 'CL_FEE_COLLECTION', reason: 'Direct delete attempt'
    });
    assert.equal(rFeeCol.status, 403);
    assert.equal(rFeeCol.data.code, 'FEE_LINKED_PROTECTED');

    const rExcess = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/cancel', 'TOKEN_PRIMARY_ADMIN', {
      targetId: 'CL_EXCESS_RETURN', reason: 'Direct delete excess return'
    });
    assert.equal(rExcess.status, 403);
    assert.equal(rExcess.data.code, 'FEE_LINKED_PROTECTED');

    // Seed another entry on closed date 2083-01-10 and test token with empty targetId
    await memDb.collection('cash_ledger').doc('CL_CLOSED_EMPTY_TGT').set({
      id: 'CL_CLOSED_EMPTY_TGT', type: 'Expense', date: '2083-01-10', dateBS: '2083-01-10', canonicalDateYMD: '2083-01-10',
      amount: 900, category: 'Cleaning', status: 'ACTIVE'
    });
    const emptyTargetTok = await seedApprovalToken(memDb, {
      id: 'APR_S3_EMPTY_TGT', operationType: 'POST_CLOSING_PAYMENT', targetId: '', amount: 900
    });
    const rEmptyTgt = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/cancel', 'TOKEN_SECONDARY_ADMIN', {
      targetId: 'CL_CLOSED_EMPTY_TGT',
      reason: 'Attempt with empty targetId token',
      approvalRequestId: emptyTargetTok.requestId,
      approvalToken: emptyTargetTok.rawToken
    });
    assert.equal(rEmptyTgt.status, 403);
    assert.equal(rEmptyTgt.data.code, 'TARGET_MISMATCH');

    return 'Blocked fee-linked & Excess Return cancellation (403 FEE_LINKED_PROTECTED) and empty targetId token (403 TARGET_MISMATCH)';
  });

  // S3-14: Concurrent /cancel on open-day manual entry -> strictly 1 succeeds, others 409 ALREADY_CANCELLED
  await runTest('S3-14', 'Concurrency on /cancel: 5 parallel cancels on open-day entry -> strictly 1 succeeds (200), 4 fail (409)', async () => {
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/cancel', 'TOKEN_SECONDARY_ADMIN', {
          targetId: movedEntryId,
          reason: 'Concurrent cancel test'
        })
      )
    );
    const ok = responses.filter((r) => r.status === 200);
    const already = responses.filter((r) => r.status === 409 && r.data.code === 'ALREADY_CANCELLED');
    assert.equal(ok.length, 1);
    assert.equal(already.length, 4);
    assert.equal(memDb._dump('cash_ledger')[movedEntryId].status, 'CANCELLED');
    return '5 concurrent /cancel calls -> 1 cancelled (200), 4 rejected (409 ALREADY_CANCELLED)';
  });

  // S3-15: Step 1 daily-closing reconciliation parity with Step 3 cash-ledger save/update/cancel
  await runTest('S3-15', 'Reconciliation Parity: Step 3 save/update/cancel totals match Step 1 POST /api/fees/daily-closing/submit exactly', async () => {
    const reconDate = '2083-01-14';
    // Seed 1 active fee transaction of NPR 10,000 on 2083-01-14
    await memDb.collection('transactions').doc('TX_RECON_14').set({
      id: 'TX_RECON_14',
      studentId: 'SYN_STU_001',
      date: reconDate,
      dateBS: reconDate,
      amount: 10000,
      cashTendered: 10000,
      excessReturned: 0,
      status: 'ACTIVE',
      method: 'Cash'
    });

    // Save two manual petty-cash expenses via hardened Step 3 endpoint: 1500 and 2000
    const s1 = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_SECONDARY_ADMIN', {
      type: 'Expense', date: reconDate, amount: 1500, category: 'Tea & Snacks', idempotencyKey: 'RECON_EXP_1'
    });
    assert.equal(s1.status, 201);
    const s2 = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/save', 'TOKEN_SECONDARY_ADMIN', {
      type: 'Expense', date: reconDate, amount: 2000, category: 'Courier', idempotencyKey: 'RECON_EXP_2'
    });
    assert.equal(s2.status, 201);

    // Update s1 from 1500 -> 1800, and cancel s2 (2000)
    const u1 = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/update', 'TOKEN_SECONDARY_ADMIN', {
      targetId: s1.data.id, amount: 1800, remarks: 'Corrected bill amount'
    });
    assert.equal(u1.status, 200);
    const c2 = await jsonReq(baseUrl, 'POST', '/api/fees/cash-ledger/cancel', 'TOKEN_SECONDARY_ADMIN', {
      targetId: s2.data.id, reason: 'Duplicate voucher'
    });
    assert.equal(c2.status, 200);

    // Expected closing cash on 2083-01-14: opening(0) + fee(10000) - pettyCash(1800 active; 2000 cancelled excluded) = 8200
    const closingRes = await jsonReq(baseUrl, 'POST', '/api/fees/daily-closing/submit', 'TOKEN_SECONDARY_ADMIN', {
      dateBS: reconDate,
      openingCash: 0,
      denominations: { '1000': 8, '100': 2 },
      notes: 'Step 3 reconciliation parity verification'
    });
    assert.equal(closingRes.status, 201, `Expected daily closing 201, got ${closingRes.status}: ${JSON.stringify(closingRes.data)}`);
    assert.equal(closingRes.data.closing.pettyCashOutflow, 1800);
    assert.equal(closingRes.data.closing.expectedClosingCash, 8200);
    assert.equal(closingRes.data.closing.variance, 0);
    assert.equal(closingRes.data.closing.status, 'CLOSED');
    return 'Daily closing computed pettyCashOutflow=1800 (excluded cancelled 2000), expectedClosingCash=8200, variance=0 (CLOSED)';
  });

  server.close();
  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n=== SUMMARY: ${passed}/${results.length} PASSED, ${failed} FAILED ===`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Unhandled test error:', err);
  process.exit(1);
});
