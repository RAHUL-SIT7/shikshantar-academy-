/**
 * Phase 10 — Step 8A (Pre-Lockdown Blocker Remediation) Automated Verification Suite
 *
 * Tests:
 *  1. POST /api/fees/physical-register/posting-status (RBAC, transitions, ownership checks,
 *     tampered financial field rejection, idempotency, concurrency, atomic audit logs)
 *  2. updateFinancialEventPhysicalPostingStatus client migration (server endpoint call + fail-closed)
 *  3. Document sequences safety (RCP receipt allocation via execute-family-cash & SEQ student ID allocation)
 *  4. Turnstile exact hostname allowlist (isAuthorizedTurnstileHostname) & cross-project bridge removal
 *  5. Legacy engine browser fail-closed guards (processPaymentRefund, cancelPaymentTransaction,
 *     deleteSystemTransactionSafe with/without customDb) & dead-import cleanup
 *
 * Run with:
 *   NODE_ENV=test ALLOW_TEST_INJECTION=1 npx tsx tests/fee/test_phase10_step8a_prelockdown.ts
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createApp, verifyServerIdTokenWithBridge } from '../../server';
import { isAuthorizedTurnstileHostname } from '../../api/_lib/auth';
import { formatDocumentNumber } from '../../src/lib/documentNumberingEngine';
import { formatLifetimeSequenceCode } from '../../src/lib/permanentIdentityEngine';
import { updateFinancialEventPhysicalPostingStatus } from '../../src/lib/physicalRegisterEngine';
import { processPaymentRefund, deleteSystemTransactionSafe } from '../../src/lib/paymentRefundEngine';
import { cancelPaymentTransaction } from '../../src/lib/paymentCancellationEngine';

function applyFieldSentinels(existing: Record<string, any>, patch: Record<string, any>): Record<string, any> {
  const next: Record<string, any> = { ...existing };
  for (const [k, v] of Object.entries(patch)) {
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
      if (ctor === 'NumericIncrementTransform' || (v as any)._methodName === 'FieldValue.increment') {
        const delta = Number((v as any)._operand ?? (v as any).operand ?? 0);
        next[k] = Number(next[k] || 0) + delta;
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
    next[k] = v;
  }
  return next;
}

class InMemoryFirestore {
  public collections = new Map<string, Map<string, Record<string, any>>>();
  private autoIdCounter = 1;
  private txQueue: Promise<any> = Promise.resolve();

  public seed(colName: string, docId: string, data: Record<string, any>) {
    if (!this.collections.has(colName)) {
      this.collections.set(colName, new Map());
    }
    this.collections.get(colName)!.set(docId, JSON.parse(JSON.stringify(data)));
  }

  public getDocSync(colName: string, docId: string): Record<string, any> | undefined {
    const d = this.collections.get(colName)?.get(docId);
    return d ? JSON.parse(JSON.stringify(d)) : undefined;
  }

  public getAllSync(colName: string): Array<{ id: string; data: Record<string, any> }> {
    const col = this.collections.get(colName);
    if (!col) return [];
    return Array.from(col.entries()).map(([id, data]) => ({
      id,
      data: JSON.parse(JSON.stringify(data))
    }));
  }

  public collection(colName: string) {
    const self = this;
    const makeDocRef = (id: string) => ({
      id,
      path: `${colName}/${id}`,
      _col: colName,
      type: 'document',
      firestore: self,
      async get() {
        const val = self.collections.get(colName)?.get(id);
        return {
          id,
          exists: val !== undefined,
          ref: makeDocRef(id),
          data: () => (val !== undefined ? JSON.parse(JSON.stringify(val)) : undefined)
        };
      },
      async set(data: Record<string, any>, opts?: { merge?: boolean }) {
        if (!self.collections.has(colName)) self.collections.set(colName, new Map());
        const existing = opts?.merge ? self.collections.get(colName)!.get(id) || {} : {};
        const merged = applyFieldSentinels(existing, data);
        self.collections.get(colName)!.set(id, JSON.parse(JSON.stringify(merged)));
      },
      async update(data: Record<string, any>) {
        const existing = self.collections.get(colName)?.get(id);
        if (!existing) throw new Error(`Document ${colName}/${id} not found`);
        const merged = applyFieldSentinels(existing, data);
        self.collections.get(colName)!.set(id, JSON.parse(JSON.stringify(merged)));
      },
      async delete() {
        self.collections.get(colName)?.delete(id);
      }
    });

    const buildQuery = (filters: Array<{ field: string; op: string; val: any }> = [], limitN?: number) => ({
      where(field: string, op: string, val: any) {
        return buildQuery([...filters, { field, op, val }], limitN);
      },
      orderBy(_field: string, _dir?: string) {
        return buildQuery(filters, limitN);
      },
      limit(n: number) {
        return buildQuery(filters, n);
      },
      async get() {
        const col = self.collections.get(colName) || new Map();
        let entries = Array.from(col.entries()).filter(([_id, doc]) =>
          filters.every((f) => {
            const v = doc[f.field];
            if (f.op === '==') return v === f.val;
            if (f.op === '!=') return v !== f.val;
            if (f.op === 'in') return Array.isArray(f.val) && f.val.includes(v);
            if (f.op === 'array-contains') return Array.isArray(v) && v.includes(f.val);
            return true;
          })
        );
        if (typeof limitN === 'number') {
          entries = entries.slice(0, limitN);
        }
        const docs = entries.map(([id, data]) => ({
          id,
          exists: true,
          ref: makeDocRef(id),
          data: () => JSON.parse(JSON.stringify(data))
        }));
        return {
          empty: docs.length === 0,
          size: docs.length,
          docs,
          forEach: (cb: (d: any) => void) => docs.forEach(cb)
        };
      }
    });

    return {
      doc(id?: string) {
        const resolvedId = id || `auto_${colName}_${self.autoIdCounter++}`;
        return makeDocRef(resolvedId);
      },
      async add(data: Record<string, any>) {
        const resolvedId = `auto_${colName}_${self.autoIdCounter++}`;
        const ref = makeDocRef(resolvedId);
        await ref.set(data);
        return ref;
      },
      where(field: string, op: string, val: any) {
        return buildQuery([{ field, op, val }]);
      },
      orderBy(_field: string, _dir?: string) {
        return buildQuery([]);
      },
      limit(n: number) {
        return buildQuery([], n);
      },
      async get() {
        return buildQuery([]).get();
      }
    };
  }

  public batch() {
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
        for (const fn of ops) await fn();
      }
    };
  }

  // Serializable transaction queue emulating Firestore transaction isolation under concurrency
  public async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const stagedOps: Array<() => Promise<void>> = [];
      const tx = {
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
        }
      };
      const result = await fn(tx);
      for (const op of stagedOps) {
        await op();
      }
      return result;
    };

    const nextPromise = this.txQueue.then(run, run);
    this.txQueue = nextPromise.catch(() => {});
    return nextPromise;
  }
}

function httpPostJson(
  port: number,
  endpointPath: string,
  body: Record<string, any>,
  token?: string
): Promise<{ status: number; data: any }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: endpointPath,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          Connection: 'close',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        }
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
          } catch {
            parsed = { raw };
          }
          resolve({ status: res.statusCode || 0, data: parsed });
        });
      }
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

async function runSuite() {
  const mockDb = new InMemoryFirestore();

  const TOKENS: Record<string, { uid: string; email: string; role: string; adminTier?: string; userData: any }> = {
    'primary-token': {
      uid: 'admin_primary_1',
      email: 'primary@shikshantar.edu.np',
      role: 'admin',
      adminTier: 'primary',
      userData: { fullName: 'Primary Admin', role: 'admin', adminTier: 'primary' }
    },
    'secondary-token': {
      uid: 'admin_secondary_1',
      email: 'accountant@shikshantar.edu.np',
      role: 'admin',
      adminTier: 'secondary',
      userData: { fullName: 'Accountant Admin', role: 'admin', adminTier: 'secondary' }
    },
    'teacher-token': {
      uid: 'teacher_1',
      email: 'teacher@shikshantar.edu.np',
      role: 'teacher',
      userData: { fullName: 'Teacher One', role: 'teacher' }
    },
    'student-token': {
      uid: 'student_1',
      email: 'student@shikshantar.edu.np',
      role: 'student',
      userData: { fullName: 'Aarav Sharma', role: 'student' }
    }
  };

  const mockAuthResolver = (req: any) => {
    const authHeader = String(req?.headers?.authorization || '');
    const m = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!m) return null;
    return TOKENS[m[1].trim()] || null;
  };

  // Seed financial records & physical register mappings
  mockDb.seed('users', 'stu_1', {
    role: 'student',
    status: 'approved',
    fullName: 'Aarav Sharma',
    class: '5',
    permanentStudentId: 'STU000001',
    advanceBalance: 0
  });
  mockDb.seed('users', 'stu_unassigned', {
    role: 'student',
    status: 'approved',
    fullName: 'Nabin Thapa',
    class: '6',
    advanceBalance: 0
  });
  mockDb.seed('student_physical_registers', 'stu_1_2083', {
    studentId: 'stu_1',
    academicYear: '2083',
    registerNo: '04',
    folioPageNo: '112',
    physicalRegisterRef: 'Reg 04 / Page 112'
  });
  mockDb.seed('remitBills', 'bill_1', {
    id: 'bill_1',
    billNo: 'RMT-2083-000001',
    studentId: 'stu_1',
    studentName: 'Aarav Sharma',
    class: '5',
    academicYear: '2083',
    totalAmount: 2500,
    status: 'Unpaid',
    physicalPostingStatus: 'Pending'
  });
  mockDb.seed('transactions', 'tx_1', {
    id: 'tx_1',
    receiptNo: 'RCP-2083-000010',
    studentId: 'stu_1',
    studentName: 'Aarav Sharma',
    class: '5',
    academicYear: '2083',
    amount: 2500,
    status: 'SUCCESS',
    physicalPostingStatus: 'Pending'
  });
  mockDb.seed('transactions', 'tx_race', {
    id: 'tx_race',
    receiptNo: 'RCP-2083-000011',
    studentId: 'stu_1',
    studentName: 'Aarav Sharma',
    class: '5',
    academicYear: '2083',
    amount: 1500,
    status: 'SUCCESS',
    physicalPostingStatus: 'Pending'
  });
  mockDb.seed('refund_records', 'ref_1', {
    id: 'ref_1',
    refundNo: 'REF-2083-000001',
    studentId: 'stu_1',
    studentName: 'Aarav Sharma',
    academicYear: '2083',
    refundAmount: 500,
    physicalPostingStatus: 'Pending'
  });
  mockDb.seed('cash_ledger', 'cl_1', {
    id: 'cl_1',
    type: 'Income',
    category: 'Fee Collection',
    amount: 2500,
    dateBS: '2083-01-10',
    physicalPostingStatus: 'Pending'
  });
  mockDb.seed('remitBills', 'bill_invalid_shape', {
    noteOnly: 'malformed document without financial schema'
  });
  mockDb.seed('remitBills', 'bill_pay_1', {
    id: 'bill_pay_1',
    billNo: 'RMT-2083-000100',
    studentId: 'stu_1',
    studentName: 'Aarav Sharma',
    class: '5',
    academicYear: '2083',
    totalAmount: 1000,
    paidAmount: 0,
    dueAmount: 1000,
    status: 'Pending',
    dateBS: '2083-01-10'
  });
  mockDb.seed('remitBills', 'bill_pay_2', {
    id: 'bill_pay_2',
    billNo: 'RMT-2083-000101',
    studentId: 'stu_1',
    studentName: 'Aarav Sharma',
    class: '5',
    academicYear: '2083',
    totalAmount: 1200,
    paidAmount: 0,
    dueAmount: 1200,
    status: 'Pending',
    dateBS: '2083-01-10'
  });

  const app = await createApp({
    skipVite: true,
    skipOutboxWorker: true,
    injectedDb: mockDb as any,
    mockAuthResolver
  });

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as any).port;

  let passed = 0;
  let failed = 0;

  async function runTest(name: string, fn: () => Promise<void>) {
    try {
      await fn();
      console.log(`  [PASS] ${name}`);
      passed++;
    } catch (err: any) {
      console.error(`  [FAIL] ${name}: ${err?.message || err}`);
      failed++;
    }
  }

  try {
    console.log('\n=== Phase 10 — Step 8A Pre-Lockdown Blocker Remediation Verification ===\n');

    await runTest('1. RBAC: Unauthenticated, Teacher, and Student requests rejected (401/403)', async () => {
      const noAuth = await httpPostJson(port, '/api/fees/physical-register/posting-status', {
        collectionName: 'remitBills',
        docId: 'bill_1',
        status: 'Posted'
      });
      assert.equal(noAuth.status, 401);

      const teacherRes = await httpPostJson(
        port,
        '/api/fees/physical-register/posting-status',
        { collectionName: 'remitBills', docId: 'bill_1', status: 'Posted' },
        'teacher-token'
      );
      assert.equal(teacherRes.status, 403);

      const studentRes = await httpPostJson(
        port,
        '/api/fees/physical-register/posting-status',
        { collectionName: 'remitBills', docId: 'bill_1', status: 'Posted' },
        'student-token'
      );
      assert.equal(studentRes.status, 403);
    });

    await runTest('2. Valid state transitions + atomic audit logs + financial field preservation', async () => {
      const r1 = await httpPostJson(
        port,
        '/api/fees/physical-register/posting-status',
        {
          collectionName: 'remitBills',
          docId: 'bill_1',
          status: 'Posted',
          expectedStudentId: 'stu_1',
          expectedRefNo: 'RMT-2083-000001',
          note: 'Posted into physical register',
          idempotencyKey: 'idem_bill_1_posted'
        },
        'secondary-token'
      );
      assert.equal(r1.status, 200, `Expected 200, got ${r1.status}: ${JSON.stringify(r1.data)}`);
      assert.equal(r1.data.previousStatus, 'Pending');
      assert.equal(r1.data.status, 'Posted');
      assert.equal(r1.data.physicalPostedByUid, 'admin_secondary_1');
      assert.equal(r1.data.physicalRegisterRef, 'Reg 04 / Page 112');

      const billAfter = mockDb.getDocSync('remitBills', 'bill_1')!;
      assert.equal(billAfter.physicalPostingStatus, 'Posted');
      assert.equal(billAfter.totalAmount, 2500);
      assert.equal(billAfter.status, 'Unpaid');

      const auditLog = mockDb.getDocSync('audit_logs', r1.data.auditId);
      const ledgerLog = mockDb.getDocSync('ledger_audit_logs', r1.data.auditId);
      assert.ok(auditLog && ledgerLog, 'Both audit_logs and ledger_audit_logs must be written atomically');
      assert.equal(auditLog!.actionType, 'PHYSICAL_POSTING_STATUS_UPDATED');
      assert.equal(ledgerLog!.newValue, 'Posted');

      // Posted -> Correction Required
      const r2 = await httpPostJson(
        port,
        '/api/fees/physical-register/posting-status',
        {
          collectionName: 'remitBills',
          docId: 'bill_1',
          status: 'Correction Required',
          idempotencyKey: 'idem_bill_1_corr'
        },
        'primary-token'
      );
      assert.equal(r2.status, 200);
      assert.equal(r2.data.previousStatus, 'Posted');
      assert.equal(r2.data.status, 'Correction Required');

      // Correction Required -> Posted
      const r3 = await httpPostJson(
        port,
        '/api/fees/physical-register/posting-status',
        {
          collectionName: 'remitBills',
          docId: 'bill_1',
          status: 'Posted',
          idempotencyKey: 'idem_bill_1_reposted'
        },
        'primary-token'
      );
      assert.equal(r3.status, 200);
      assert.equal(r3.data.previousStatus, 'Correction Required');
      assert.equal(r3.data.status, 'Posted');
    });

    await runTest('3. Disallowed/no-op state transitions rejected (409 INVALID_STATUS_TRANSITION)', async () => {
      const sameState = await httpPostJson(
        port,
        '/api/fees/physical-register/posting-status',
        {
          collectionName: 'remitBills',
          docId: 'bill_1',
          status: 'Posted',
          idempotencyKey: 'idem_bill_1_noop'
        },
        'primary-token'
      );
      assert.equal(sameState.status, 409);
      assert.equal(sameState.data.code, 'INVALID_STATUS_TRANSITION');

      const revertToPending = await httpPostJson(
        port,
        '/api/fees/physical-register/posting-status',
        {
          collectionName: 'remitBills',
          docId: 'bill_1',
          status: 'Pending',
          idempotencyKey: 'idem_bill_1_pending'
        },
        'primary-token'
      );
      assert.equal(revertToPending.status, 409);
      assert.equal(revertToPending.data.code, 'INVALID_STATUS_TRANSITION');
    });

    await runTest('4. Invalid collection, missing doc, invalid schema, and ownership mismatch rejected', async () => {
      const badCol = await httpPostJson(
        port,
        '/api/fees/physical-register/posting-status',
        { collectionName: 'users', docId: 'stu_1', status: 'Posted' },
        'primary-token'
      );
      assert.equal(badCol.status, 400);

      const badDocId = await httpPostJson(
        port,
        '/api/fees/physical-register/posting-status',
        { collectionName: 'remitBills', docId: 'bill_1/sub', status: 'Posted' },
        'primary-token'
      );
      assert.equal(badDocId.status, 400);

      const missingDoc = await httpPostJson(
        port,
        '/api/fees/physical-register/posting-status',
        { collectionName: 'remitBills', docId: 'does_not_exist', status: 'Posted' },
        'primary-token'
      );
      assert.equal(missingDoc.status, 404);

      const badShape = await httpPostJson(
        port,
        '/api/fees/physical-register/posting-status',
        { collectionName: 'remitBills', docId: 'bill_invalid_shape', status: 'Posted' },
        'primary-token'
      );
      assert.equal(badShape.status, 400);
      assert.equal(badShape.data.code, 'INVALID_FINANCIAL_RECORD');

      const wrongStudent = await httpPostJson(
        port,
        '/api/fees/physical-register/posting-status',
        {
          collectionName: 'transactions',
          docId: 'tx_1',
          status: 'Posted',
          expectedStudentId: 'stu_OTHER'
        },
        'primary-token'
      );
      assert.equal(wrongStudent.status, 403);
      assert.equal(wrongStudent.data.code, 'RECORD_OWNERSHIP_MISMATCH');

      const wrongRef = await httpPostJson(
        port,
        '/api/fees/physical-register/posting-status',
        {
          collectionName: 'transactions',
          docId: 'tx_1',
          status: 'Posted',
          expectedRefNo: 'RCP-TAMPERED'
        },
        'primary-token'
      );
      assert.equal(wrongRef.status, 403);
      assert.equal(wrongRef.data.code, 'RECORD_OWNERSHIP_MISMATCH');
    });

    await runTest('5. Tampered financial/privilege fields rejected (400 UNAUTHORIZED_FINANCIAL_FIELD)', async () => {
      for (const field of ['amount', 'totalAmount', 'paidAmount', 'cashTendered', 'isLocked', 'adminTier', 'role']) {
        const res = await httpPostJson(
          port,
          '/api/fees/physical-register/posting-status',
          {
            collectionName: 'transactions',
            docId: 'tx_1',
            status: 'Posted',
            [field]: 999999
          },
          'primary-token'
        );
        assert.equal(res.status, 400, `Forbidden field ${field} must return 400, got ${res.status}`);
        assert.equal(res.data.code, 'UNAUTHORIZED_FINANCIAL_FIELD');
      }

      // Verify transactions/tx_1 remains untouched
      const txSnap = mockDb.getDocSync('transactions', 'tx_1')!;
      assert.equal(txSnap.amount, 2500);
      assert.equal(txSnap.physicalPostingStatus, 'Pending');
    });

    await runTest('6. Supports refund_records & cash_ledger + duplicate idempotencyKey rejected (409)', async () => {
      const refRes = await httpPostJson(
        port,
        '/api/fees/physical-register/posting-status',
        {
          collectionName: 'refund_records',
          docId: 'ref_1',
          status: 'Posted',
          idempotencyKey: 'idem_ref_1_unique'
        },
        'primary-token'
      );
      assert.equal(refRes.status, 200);
      assert.equal(mockDb.getDocSync('refund_records', 'ref_1')!.refundAmount, 500);

      // Replay with same idempotencyKey (even requesting a valid next transition) must be rejected 409
      const replayRes = await httpPostJson(
        port,
        '/api/fees/physical-register/posting-status',
        {
          collectionName: 'refund_records',
          docId: 'ref_1',
          status: 'Correction Required',
          idempotencyKey: 'idem_ref_1_unique'
        },
        'primary-token'
      );
      assert.equal(replayRes.status, 409);
      assert.equal(replayRes.data.code, 'DUPLICATE_POSTING_UPDATE');

      const cashRes = await httpPostJson(
        port,
        '/api/fees/physical-register/posting-status',
        {
          collectionName: 'cash_ledger',
          docId: 'cl_1',
          status: 'Correction Required',
          note: 'Cash ledger folio mismatch'
        },
        'secondary-token'
      );
      assert.equal(cashRes.status, 200);
      assert.equal(mockDb.getDocSync('cash_ledger', 'cl_1')!.amount, 2500);
      assert.equal(mockDb.getDocSync('cash_ledger', 'cl_1')!.physicalPostingStatus, 'Correction Required');
    });

    await runTest('7. Concurrency: 5 parallel posting updates to same Pending record -> strictly 1 succeeds, 4 fail (409)', async () => {
      const calls = [0, 1, 2, 3, 4].map((idx) =>
        httpPostJson(
          port,
          '/api/fees/physical-register/posting-status',
          {
            collectionName: 'transactions',
            docId: 'tx_race',
            status: 'Posted',
            idempotencyKey: `idem_race_${idx}`
          },
          'primary-token'
        )
      );
      const results = await Promise.all(calls);
      const successes = results.filter((r) => r.status === 200);
      const conflicts = results.filter((r) => r.status === 409);
      assert.equal(successes.length, 1, `Expected strictly 1 winner, got ${successes.length}`);
      assert.equal(conflicts.length, 4, `Expected 4 conflicts, got ${conflicts.length}`);

      const raceAudits = mockDb
        .getAllSync('ledger_audit_logs')
        .filter((d) => d.data.targetId === 'tx_race');
      assert.equal(raceAudits.length, 1, 'Expected exactly 1 immutable ledger audit log for tx_race');
    });

    await runTest('8. Client helper updateFinancialEventPhysicalPostingStatus routes through server API only', async () => {
      const physicalSource = fs.readFileSync(
        path.join(process.cwd(), 'src/lib/physicalRegisterEngine.ts'),
        'utf8'
      );
      assert.equal(
        /\bupdateDoc\b/.test(physicalSource),
        false,
        'physicalRegisterEngine.ts must not contain direct updateDoc calls'
      );

      const originalFetch = globalThis.fetch;
      let capturedUrl = '';
      globalThis.fetch = (async (input: any, init: any) => {
        capturedUrl = String(input);
        const parsedBody = JSON.parse(String(init?.body || '{}'));
        const token = String(init?.headers?.Authorization || '').replace(/^Bearer\s+/i, '');
        const resp = await httpPostJson(port, capturedUrl, parsedBody, token);
        return new Response(JSON.stringify(resp.data), {
          status: resp.status,
          headers: { 'Content-Type': 'application/json' }
        });
      }) as any;

      try {
        const res = await updateFinancialEventPhysicalPostingStatus({
          collectionName: 'transactions',
          docId: 'tx_1',
          status: 'Posted',
          expectedStudentId: 'stu_1',
          expectedRefNo: 'RCP-2083-000010',
          idToken: 'primary-token',
          idempotencyKey: 'client_helper_test_1'
        });
        assert.equal(capturedUrl, '/api/fees/physical-register/posting-status');
        assert.equal(res.status, 'Posted');
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    await runTest('9. Document sequences safety: RCP receipt & SEQ permanent student ID formats and server allocation', async () => {
      assert.equal(formatDocumentNumber('RCP', 2083, 1), 'RCP-2083-000001');
      assert.equal(formatLifetimeSequenceCode(42), '000042');

      const pay1 = await httpPostJson(
        port,
        '/api/fees/payments/execute-family-cash',
        {
          cashTendered: 1000,
          childIds: ['stu_1'],
          academicYear: '2083',
          businessDateBS: '2083-01-10'
        },
        'primary-token'
      );
      assert.ok(pay1.status === 200 || pay1.status === 201, `First family-cash payment failed: ${JSON.stringify(pay1.data)}`);
      const rcp1 = String(pay1.data?.result?.receiptNo || pay1.data?.receiptNo || '');
      assert.match(rcp1, /^RCP-\d{4}-\d{6,}$/);

      const pay2 = await httpPostJson(
        port,
        '/api/fees/payments/execute-family-cash',
        {
          cashTendered: 1200,
          childIds: ['stu_1'],
          academicYear: '2083',
          businessDateBS: '2083-01-10'
        },
        'primary-token'
      );
      assert.ok(pay2.status === 200 || pay2.status === 201, `Second family-cash payment failed: ${JSON.stringify(pay2.data)}`);
      const rcp2 = String(pay2.data?.result?.receiptNo || pay2.data?.receiptNo || '');
      assert.match(rcp2, /^RCP-\d{4}-\d{6,}$/);
      assert.notEqual(rcp1, rcp2, 'Sequential RCP receipt numbers must be distinct');

      const seqStu = await httpPostJson(
        port,
        '/api/students/assign-permanent-id',
        { studentUid: 'stu_unassigned' },
        'primary-token'
      );
      assert.equal(seqStu.status, 200, `assign-permanent-id failed: ${JSON.stringify(seqStu.data)}`);
      assert.match(String(seqStu.data?.permanentStudentId || ''), /^STU\d{6,}$/);
    });

    await runTest('10. Turnstile hostname allowlist strictly rejects untrusted .run.app / .vercel.app suffixes & bridge removed', async () => {
      // Valid hosts
      for (const okHost of [
        'shikshantaracademy.edu.np',
        'www.shikshantaracademy.edu.np',
        'ais-dev-abc123.run.app',
        'ais-pre-xyz789.us-west1.run.app',
        'shikshantar-academy-staging.vercel.app',
        'shikshantar-portal.run.app',
        'localhost',
        '127.0.0.1'
      ]) {
        assert.equal(isAuthorizedTurnstileHostname(okHost), true, `Expected authorized host ${okHost}`);
      }

      // Spoofed / arbitrary suffix hosts must be REJECTED
      for (const badHost of [
        'evil.run.app',
        'attacker.vercel.app',
        'shikshantaracademy.edu.np.evil.com',
        'my-shikshantar.run.app',
        'shikshantaracademy.edu.np/evil',
        'localhost:3000',
        'user@shikshantaracademy.edu.np',
        ''
      ]) {
        assert.equal(isAuthorizedTurnstileHostname(badHost), false, `Expected rejected host ${badHost}`);
      }

      // Residual cross-project JWT bridge string must be absent from server.ts & api/_lib/auth.ts
      const serverSource = fs.readFileSync(path.join(process.cwd(), 'server.ts'), 'utf8');
      const authSource = fs.readFileSync(path.join(process.cwd(), 'api/_lib/auth.ts'), 'utf8');
      assert.equal(serverSource.includes('applet-oauth-jwt-verifier'), false);
      assert.equal(authSource.includes('applet-oauth-jwt-verifier'), false);

      // Staging strict token check rejects production-audience JWT
      const prevReqIso = process.env.REQUIRE_ISOLATED_STAGING;
      const prevProjId = process.env.FIREBASE_PROJECT_ID;
      const prevDbId = process.env.FIREBASE_DATABASE_ID;
      process.env.REQUIRE_ISOLATED_STAGING = 'true';
      process.env.FIREBASE_PROJECT_ID = 'shikshantar-academy-staging';
      process.env.FIREBASE_DATABASE_ID = '(default)';
      try {
        const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test-kid' })).toString('base64url');
        const prodPayload = Buffer.from(
          JSON.stringify({
            aud: 'project-4b410c97-a152-49e7-940',
            iss: 'https://securetoken.google.com/project-4b410c97-a152-49e7-940',
            sub: 'u_prod'
          })
        ).toString('base64url');
        await assert.rejects(
          verifyServerIdTokenWithBridge(`${header}.${prodPayload}.sig`, false),
          /STAGING_AUTH_/
        );
      } finally {
        if (prevReqIso === undefined) delete process.env.REQUIRE_ISOLATED_STAGING;
        else process.env.REQUIRE_ISOLATED_STAGING = prevReqIso;
        if (prevProjId === undefined) delete process.env.FIREBASE_PROJECT_ID;
        else process.env.FIREBASE_PROJECT_ID = prevProjId;
        if (prevDbId === undefined) delete process.env.FIREBASE_DATABASE_ID;
        else process.env.FIREBASE_DATABASE_ID = prevDbId;
      }
    });

    await runTest('11. Legacy engine browser guards fail closed + RemitBillsGeneratorTab dead imports cleaned', async () => {
      const prevWindow = (globalThis as any).window;
      (globalThis as any).window = {};
      try {
        await assert.rejects(
          processPaymentRefund({ transactionId: 'tx_1', adminName: 'A', adminEmail: 'a@b.com', reason: 'test' }),
          /CLIENT_REFUND_BLOCKED/
        );
        await assert.rejects(
          cancelPaymentTransaction({ transactionId: 'tx_1', adminName: 'A', adminEmail: 'a@b.com', reason: 'test' }),
          /CLIENT_CANCELLATION_BLOCKED/
        );
        await assert.rejects(
          deleteSystemTransactionSafe({ transactionId: 'tx_1', adminName: 'A', adminEmail: 'a@b.com', reason: 'test' }),
          /CLIENT_TX_DELETE_BLOCKED/
        );
      } finally {
        if (prevWindow === undefined) {
          delete (globalThis as any).window;
        } else {
          (globalThis as any).window = prevWindow;
        }
      }

      // Verify @deprecated + customDb preservation & PROHIBITED_FINANCIAL_DELETION guard remain intact
      const refundSrc = fs.readFileSync(path.join(process.cwd(), 'src/lib/paymentRefundEngine.ts'), 'utf8');
      const cancelSrc = fs.readFileSync(path.join(process.cwd(), 'src/lib/paymentCancellationEngine.ts'), 'utf8');
      assert.equal(refundSrc.includes('@deprecated'), true);
      assert.equal(cancelSrc.includes('@deprecated'), true);
      assert.equal(refundSrc.includes('!params.customDb'), true);
      assert.equal(refundSrc.includes('CLIENT_TX_DELETE_BLOCKED'), true);
      assert.equal(refundSrc.includes('PROHIBITED_FINANCIAL_DELETION'), true);
      assert.equal(cancelSrc.includes('!params.customDb'), true);

      // Verify dead imports removed while allocateNextDocumentNumber preserved
      const remitSource = fs.readFileSync(
        path.join(process.cwd(), 'src/components/fee_management/RemitBillsGeneratorTab.tsx'),
        'utf8'
      );
      assert.equal(remitSource.includes('attachBillItemsToBatch'), false);
      assert.equal(remitSource.includes('allocateBatchDocumentNumbers'), false);
      assert.equal(remitSource.includes('allocateNextDocumentNumber'), true);
    });

    console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
    if (failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

runSuite().catch((err) => {
  console.error('Fatal test suite error:', err);
  process.exit(1);
});
