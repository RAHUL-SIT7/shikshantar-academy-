/**
 * Phase 10 — Step 7 (NEW-05) Automated Verification Suite
 *
 * Tests all 6 newly migrated server-authoritative financial endpoints +
 * atomic initial admission/Baisakh fee seeding in POST /api/students/approve +
 * browser-side client-write block in atomicBillingTransactionEngine.ts.
 *
 * Run with:
 *   NODE_ENV=test ALLOW_TEST_INJECTION=1 npx tsx tests/fee/test_phase10_step7_remaining_writers.ts
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { createApp } from '../../server';
import {
  generateSingleStudentBillTransactionally,
  releaseBillUniquenessLocks
} from '../../src/lib/atomicBillingTransactionEngine';

// ---------------------------------------------------------------------------
// In-Memory Firestore Mock (supports nested collections, tx.get/set/update/delete,
// FieldValue sentinels, query where/limit/orderBy, doc().id auto-generation)
// ---------------------------------------------------------------------------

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

  public async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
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
  }
}

// ---------------------------------------------------------------------------
// Helpers matching server.ts canonical hash + approval token rules
// ---------------------------------------------------------------------------

function hashApprovalToken(raw: string): string {
  return crypto.createHash('sha256').update(String(raw || '').trim()).digest('hex');
}

function stableStringify(value: any): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function computeCanonicalPayloadHash(payload: {
  operationType: string;
  studentId: string;
  amount: number;
  targetId: string;
  extra?: Record<string, any>;
}): string {
  const canonical = stableStringify({
    operationType: String(payload.operationType || '').trim().toUpperCase(),
    studentId: String(payload.studentId || '').trim(),
    amount: Math.round(Number(payload.amount || 0)),
    targetId: String(payload.targetId || '').trim(),
    extra: payload.extra || {}
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function httpPostJson(
  port: number,
  path: string,
  body: Record<string, any>,
  token?: string
): Promise<{ status: number; data: any }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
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

// ---------------------------------------------------------------------------
// Test Runner
// ---------------------------------------------------------------------------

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
    const tok = m[1].trim();
    return TOKENS[tok] || null;
  };

  // Seed baseline fee_structure + students
  mockDb.seed('settings', 'fee_structure', {
    academicYear: '2083',
    academic: [
      { id: 'c5', className: 'Class 5', admission: '2500', annual: '3500', tuition: '2000', exam: '400', computer: '300' },
      { id: 'c6', className: 'Class 6', admission: '3000', annual: '4000', tuition: '2200', exam: '400', computer: '350' }
    ],
    transportation: [{ id: 't1', className: 'All', route: 'Bastipur', fee: '800' }],
    lab: [{ id: 'l1', className: 'Class 9-10', subject: 'Science', fee: '600' }],
    scholarshipPolicy: '<p>Standard merit scholarship policy.</p>'
  });

  mockDb.seed('users', 'stu_1', {
    role: 'student',
    status: 'approved',
    fullName: 'Aarav Sharma',
    class: '5',
    rollNumber: '12',
    guardianName: 'Ram Sharma',
    permanentStudentId: 'SA-2083-001',
    monthlyFee: 2000,
    transportFee: 500,
    computerFee: 300,
    scholarshipStatus: 'Not Provided',
    scholarshipAmount: 0,
    advanceBalance: 0
  });

  mockDb.seed('users', 'stu_2', {
    role: 'student',
    status: 'approved',
    fullName: 'Sita Thapa',
    class: '5',
    rollNumber: '13',
    guardianName: 'Hari Thapa',
    permanentStudentId: 'SA-2083-002',
    monthlyFee: 2000,
    scholarshipStatus: 'Provided',
    scholarshipAmount: 500,
    advanceBalance: 0
  });

  mockDb.seed('users', 'stu_pending_1', {
    role: 'student',
    status: 'pending',
    fullName: 'Nabin Yadav',
    class: '6',
    email: 'nabin@shikshantar.edu.np',
    scholarshipStatus: 'Provided',
    scholarshipAmount: 200
  });

  mockDb.seed('users', 'stu_direct_create', {
    role: 'student',
    status: 'approved',
    fullName: 'Maya Gurung',
    class: '6',
    email: 'maya@shikshantar.edu.np',
    scholarshipStatus: 'Provided',
    scholarshipAmount: 400
  });

  // Closed day record for testing closed-day enforcement
  mockDb.seed('daily_cash_closings', '2083-01-02', {
    dateBS: '2083-01-02',
    status: 'LOCKED',
    locked: true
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
    console.log('\n=== Phase 10 — Step 7 (NEW-05) Verification Suite ===\n');

    // T1: POST /api/fees/student-fees/override
    await runTest('T1: /api/fees/student-fees/override enforces Primary Admin, integer NPR, balance math, cash-only, closed-day & idempotency', async () => {
      const unauth = await httpPostJson(port, '/api/fees/student-fees/override', {});
      assert.equal(unauth.status, 401);

      const secRes = await httpPostJson(
        port,
        '/api/fees/student-fees/override',
        {
          studentId: 'stu_1',
          feeId: 'stu_1_2083_Baisakh',
          month: 'Baisakh',
          type: 'Tuition Fee',
          academicYear: '2083',
          totalFee: 2000,
          paidAmount: 2000,
          dueAmount: 0,
          status: 'paid',
          reason: 'Secondary admin attempt'
        },
        'secondary-token'
      );
      assert.equal(secRes.status, 403);
      assert.equal(secRes.data.code, 'PRIMARY_ADMIN_REQUIRED');

      const fracRes = await httpPostJson(
        port,
        '/api/fees/student-fees/override',
        {
          studentId: 'stu_1',
          month: 'Baisakh',
          academicYear: '2083',
          totalFee: 2000.5,
          paidAmount: 2000.5,
          dueAmount: 0,
          status: 'paid',
          reason: 'Fractional attempt'
        },
        'primary-token'
      );
      assert.equal(fracRes.status, 400);
      assert.equal(fracRes.data.code, 'INVALID_WHOLE_NPR_INTEGER');

      const mismatchRes = await httpPostJson(
        port,
        '/api/fees/student-fees/override',
        {
          studentId: 'stu_1',
          month: 'Baisakh',
          academicYear: '2083',
          totalFee: 2000,
          paidAmount: 1000,
          dueAmount: 500,
          status: 'partial',
          reason: 'Mismatch test'
        },
        'primary-token'
      );
      assert.equal(mismatchRes.status, 400);
      assert.equal(mismatchRes.data.code, 'BALANCE_MISMATCH');

      const digitalRes = await httpPostJson(
        port,
        '/api/fees/student-fees/override',
        {
          studentId: 'stu_1',
          month: 'Baisakh',
          academicYear: '2083',
          totalFee: 2000,
          paidAmount: 2000,
          dueAmount: 0,
          status: 'paid',
          method: 'eSewa',
          reason: 'Digital method attempt'
        },
        'primary-token'
      );
      assert.equal(digitalRes.status, 400);
      assert.equal(digitalRes.data.code, 'CASH_ONLY_POLICY_VIOLATION');

      const closedRes = await httpPostJson(
        port,
        '/api/fees/student-fees/override',
        {
          studentId: 'stu_1',
          month: 'Baisakh',
          academicYear: '2083',
          dateBS: '2083-01-02',
          totalFee: 2000,
          paidAmount: 2000,
          dueAmount: 0,
          status: 'paid',
          reason: 'Closed day test'
        },
        'primary-token'
      );
      assert.equal(closedRes.status, 403);
      assert.equal(closedRes.data.code, 'DAILY_CASH_CLOSED');

      const okRes = await httpPostJson(
        port,
        '/api/fees/student-fees/override',
        {
          studentId: 'stu_1',
          feeId: 'stu_1_2083_Baisakh',
          month: 'Baisakh',
          type: 'Tuition Fee',
          academicYear: '2083',
          dateBS: '2083-01-05',
          totalFee: 2000,
          paidAmount: 1500,
          dueAmount: 500,
          status: 'partial',
          ledgerPageNo: 'LP-42',
          reason: 'Verified physical register correction',
          idempotencyKey: 'OVR_KEY_1'
        },
        'primary-token'
      );
      assert.equal(okRes.status, 200);
      assert.equal(okRes.data.success, true);
      assert.match(String(okRes.data.receiptNo), /^REV-2083-\d+$/);

      const savedFee = mockDb.getDocSync('studentFees', 'stu_1_2083_Baisakh');
      assert.ok(savedFee);
      assert.equal(savedFee.paidAmount, 1500);
      assert.equal(savedFee.dueAmount, 500);
      assert.equal(savedFee.status, 'partial');
      assert.equal(savedFee.isManualOverride, true);

      const dupRes = await httpPostJson(
        port,
        '/api/fees/student-fees/override',
        {
          studentId: 'stu_1',
          feeId: 'stu_1_2083_Baisakh',
          month: 'Baisakh',
          type: 'Tuition Fee',
          academicYear: '2083',
          dateBS: '2083-01-05',
          totalFee: 2000,
          paidAmount: 1500,
          dueAmount: 500,
          status: 'partial',
          reason: 'Duplicate replay',
          idempotencyKey: 'OVR_KEY_1'
        },
        'primary-token'
      );
      assert.equal(dupRes.status, 409);
      assert.equal(dupRes.data.code, 'DUPLICATE_OVERRIDE');
    });

    // T2: POST /api/fees/remit-bills/generate
    await runTest('T2: /api/fees/remit-bills/generate creates server-authoritative bills, locks & canonicalizes Asar->Ashadh, blocking duplicates', async () => {
      const unauth = await httpPostJson(port, '/api/fees/remit-bills/generate', {});
      assert.equal(unauth.status, 401);

      const teacherRes = await httpPostJson(
        port,
        '/api/fees/remit-bills/generate',
        {
          studentId: 'stu_1',
          academicYear: '2083',
          months: ['Asar'],
          itemizedCharges: [{ name: 'Tuition Fee', rate: 2000, quantity: 1, total: 2000 }]
        },
        'teacher-token'
      );
      assert.equal(teacherRes.status, 403);

      const okRes = await httpPostJson(
        port,
        '/api/fees/remit-bills/generate',
        {
          studentId: 'stu_1',
          academicYear: '2083',
          dateBS: '2083-03-01',
          months: ['Asar'],
          billingPeriod: 'Asar 2083',
          itemizedCharges: [
            { name: 'Tuition Fee', rate: 2000, quantity: 1, total: 2000 },
            { name: 'Annual Fee', rate: 3500, quantity: 1, total: 3500 }
          ]
        },
        'secondary-token'
      );
      assert.ok([200, 201].includes(okRes.status), `Expected 200/201, got ${okRes.status}: ${JSON.stringify(okRes.data)}`);
      assert.equal(okRes.data.success, true);
      assert.match(String(okRes.data.billNo), /^RMT-2083-\d+$/);

      // Verify month lock created under canonical Ashadh (monthId 03 or ash...)
      const monthLocks = mockDb.getAllSync('billing_month_locks');
      assert.ok(monthLocks.length >= 1, 'Expected billing_month_locks record');
      assert.equal(monthLocks[0].data.monthName, 'Ashadh');

      const annualLocks = mockDb.getAllSync('annual_fee_locks');
      assert.ok(annualLocks.length >= 1, 'Expected annual_fee_locks record');

      const billItems = mockDb.getAllSync('billItems');
      assert.ok(billItems.length >= 2, 'Expected billItems records');

      // Duplicate bill for same student + Ashadh should be rejected (409)
      const dupRes = await httpPostJson(
        port,
        '/api/fees/remit-bills/generate',
        {
          studentId: 'stu_1',
          academicYear: '2083',
          dateBS: '2083-03-02',
          months: ['Ashadh'],
          billingPeriod: 'Ashadh 2083',
          itemizedCharges: [{ name: 'Tuition Fee', rate: 2000, quantity: 1, total: 2000 }]
        },
        'secondary-token'
      );
      assert.equal(dupRes.status, 409);
    });

    // T3: Browser guard in atomicBillingTransactionEngine.ts
    await runTest('T3: atomicBillingTransactionEngine blocks direct browser releaseBillUniquenessLocks and routes browser generate to backend', async () => {
      const prevWindow = (globalThis as any).window;
      try {
        (globalThis as any).window = {};
        let blocked = false;
        try {
          await releaseBillUniquenessLocks('stu_1', '2083', ['Baisakh']);
        } catch (err: any) {
          blocked = String(err?.message || '').includes('CLIENT_WRITE_BLOCKED');
        }
        assert.equal(blocked, true, 'Expected CLIENT_WRITE_BLOCKED error in browser context');

        // Confirm browser generateSingleStudentBillTransactionally does not attempt Firestore Client SDK write when no user signed in
        let routedError = '';
        try {
          await generateSingleStudentBillTransactionally({
            student: { id: 'stu_1', name: 'Aarav Sharma', class: '5' },
            academicYear: '2083',
            targetMonths: ['Baisakh'],
            periodLabel: 'Baisakh 2083',
            charges: [{ name: 'Tuition Fee', rate: 2000, quantity: 1, total: 2000 }],
            totalAmount: 2000,
            creatorName: 'Accountant Admin'
          } as any);
        } catch (err: any) {
          routedError = String(err?.message || '');
        }
        assert.ok(routedError.length > 0, 'Expected browser auth/route error instead of direct Firestore write');
      } finally {
        if (prevWindow === undefined) {
          delete (globalThis as any).window;
        } else {
          (globalThis as any).window = prevWindow;
        }
      }
    });

    // T4: POST /api/fees/excess-requests/create
    await runTest('T4: /api/fees/excess-requests/create enforces cash-only, integer NPR, excess > 0, server receipt allocation & idempotency', async () => {
      const unauth = await httpPostJson(port, '/api/fees/excess-requests/create', {});
      assert.equal(unauth.status, 401);

      const nonCash = await httpPostJson(
        port,
        '/api/fees/excess-requests/create',
        {
          studentId: 'stu_1',
          cashCollection: 3000,
          netPayable: 2000,
          method: 'Khalti',
          academicYear: '2083'
        },
        'secondary-token'
      );
      assert.equal(nonCash.status, 400);
      assert.equal(nonCash.data.code, 'CASH_ONLY_POLICY_VIOLATION');

      const noExcess = await httpPostJson(
        port,
        '/api/fees/excess-requests/create',
        {
          studentId: 'stu_1',
          cashCollection: 2000,
          netPayable: 2000,
          method: 'Cash',
          academicYear: '2083'
        },
        'secondary-token'
      );
      assert.equal(noExcess.status, 400);
      assert.equal(noExcess.data.code, 'NO_EXCESS_AMOUNT');

      const okRes = await httpPostJson(
        port,
        '/api/fees/excess-requests/create',
        {
          studentId: 'stu_1',
          cashCollection: 3000,
          netPayable: 2000,
          baseAmount: 2000,
          method: 'Cash',
          academicYear: '2083',
          dateBS: '2083-01-05',
          selectedMonth: 'Baisakh',
          remarks: 'Parent tendered 3000 cash',
          idempotencyKey: 'EXC_REQ_1'
        },
        'secondary-token'
      );
      assert.equal(okRes.status, 201);
      assert.equal(okRes.data.success, true);
      assert.equal(okRes.data.excessAmount, 1000);
      assert.match(String(okRes.data.receiptNoDraft), /^RCP-2083-\d+$/);

      const stored = mockDb.getDocSync('excess_payment_requests', okRes.data.requestId);
      assert.ok(stored);
      assert.equal(stored.status, 'PENDING_ADMIN_DECISION');
      assert.equal(stored.excessAmount, 1000);

      const audits = mockDb.getAllSync('audit_logs');
      assert.ok(audits.some((a) => a.data.action === 'EXCESS_PAYMENT_REQUEST_CREATED'));

      const dupRes = await httpPostJson(
        port,
        '/api/fees/excess-requests/create',
        {
          studentId: 'stu_1',
          cashCollection: 3000,
          netPayable: 2000,
          method: 'Cash',
          academicYear: '2083',
          dateBS: '2083-01-05',
          idempotencyKey: 'EXC_REQ_1'
        },
        'secondary-token'
      );
      assert.equal(dupRes.status, 409);
    });

    // T5: POST /api/fees/excess-requests/decide (Primary Admin + bound token + transaction binding)
    await runTest('T5: /api/fees/excess-requests/decide enforces Primary Admin / bound token, transaction validation & blocks replay', async () => {
      // Create a second request to decide on
      const createRes = await httpPostJson(
        port,
        '/api/fees/excess-requests/create',
        {
          studentId: 'stu_1',
          cashCollection: 2500,
          netPayable: 2000,
          method: 'Cash',
          academicYear: '2083',
          dateBS: '2083-01-06',
          idempotencyKey: 'EXC_REQ_2'
        },
        'secondary-token'
      );
      assert.equal(createRes.status, 201);
      const requestId = createRes.data.requestId;

      // Seed a mismatched transaction and an invalid-state transaction
      mockDb.seed('transactions', 'tx_other_student', {
        studentId: 'stu_2',
        status: 'SUCCESS',
        amount: 2000
      });
      mockDb.seed('transactions', 'tx_cancelled', {
        studentId: 'stu_1',
        status: 'CANCELLED',
        amount: 2000
      });
      mockDb.seed('transactions', 'tx_valid_1', {
        studentId: 'stu_1',
        status: 'SUCCESS',
        amount: 2000
      });

      // Secondary admin without approval token -> 403
      const secNoTok = await httpPostJson(
        port,
        '/api/fees/excess-requests/decide',
        {
          requestId,
          decision: 'ADVANCE',
          remarks: 'Apply as advance',
          completedTransactionId: 'tx_valid_1',
          dateBS: '2083-01-06'
        },
        'secondary-token'
      );
      assert.equal(secNoTok.status, 403);
      assert.ok(['PRIMARY_ADMIN_REQUIRED', 'PRIMARY_APPROVAL_REQUIRED'].includes(secNoTok.data.code));

      // Primary admin with mismatched student completedTransactionId -> 403 STUDENT_MISMATCH
      const wrongStudentTx = await httpPostJson(
        port,
        '/api/fees/excess-requests/decide',
        {
          requestId,
          decision: 'ADVANCE',
          remarks: 'Wrong student tx',
          completedTransactionId: 'tx_other_student',
          dateBS: '2083-01-06'
        },
        'primary-token'
      );
      assert.equal(wrongStudentTx.data.code, 'STUDENT_MISMATCH');

      // Primary admin with cancelled completedTransactionId -> TRANSACTION_INVALID_STATE
      const cancelledTx = await httpPostJson(
        port,
        '/api/fees/excess-requests/decide',
        {
          requestId,
          decision: 'ADVANCE',
          remarks: 'Cancelled tx',
          completedTransactionId: 'tx_cancelled',
          dateBS: '2083-01-06'
        },
        'primary-token'
      );
      assert.equal(cancelledTx.data.code, 'TRANSACTION_INVALID_STATE');

      // Secondary admin with expired approval token -> 403 EXPIRED
      const rawExpiredTok = 'EXP_TOKEN_123';
      const expExtra = { decision: 'ADVANCE' };
      mockDb.seed('fee_approval_requests', 'apr_exc_exp', {
        operationType: 'EXCESS_PAYMENT_DECISION',
        studentId: 'stu_1',
        amount: 500,
        targetId: requestId,
        extra: expExtra,
        payloadHash: computeCanonicalPayloadHash({
          operationType: 'EXCESS_PAYMENT_DECISION',
          studentId: 'stu_1',
          amount: 500,
          targetId: requestId,
          extra: expExtra
        }),
        status: 'APPROVED',
        tokenHash: hashApprovalToken(rawExpiredTok),
        tokenExpiresAtMs: Date.now() - 10_000
      });

      const expRes = await httpPostJson(
        port,
        '/api/fees/excess-requests/decide',
        {
          requestId,
          decision: 'ADVANCE',
          remarks: 'Expired token attempt',
          completedTransactionId: 'tx_valid_1',
          dateBS: '2083-01-06',
          approvalRequestId: 'apr_exc_exp',
          approvalToken: rawExpiredTok
        },
        'secondary-token'
      );
      assert.equal(expRes.status, 403);
      assert.equal(expRes.data.code, 'EXPIRED');

      // Secondary admin with valid bound single-use approval token -> 200
      const rawValidTok = 'VALID_EXC_TOKEN_999';
      mockDb.seed('fee_approval_requests', 'apr_exc_ok', {
        operationType: 'EXCESS_PAYMENT_DECISION',
        studentId: 'stu_1',
        amount: 500,
        targetId: requestId,
        extra: expExtra,
        payloadHash: computeCanonicalPayloadHash({
          operationType: 'EXCESS_PAYMENT_DECISION',
          studentId: 'stu_1',
          amount: 500,
          targetId: requestId,
          extra: expExtra
        }),
        status: 'APPROVED',
        tokenHash: hashApprovalToken(rawValidTok),
        tokenExpiresAtMs: Date.now() + 300_000
      });

      const okRes = await httpPostJson(
        port,
        '/api/fees/excess-requests/decide',
        {
          requestId,
          decision: 'ADVANCE',
          remarks: 'Approved to credit future advance',
          completedTransactionId: 'tx_valid_1',
          dateBS: '2083-01-06',
          approvalRequestId: 'apr_exc_ok',
          approvalToken: rawValidTok
        },
        'secondary-token'
      );
      assert.equal(okRes.status, 200);
      assert.equal(okRes.data.success, true);

      const consumedApproval = mockDb.getDocSync('fee_approval_requests', 'apr_exc_ok');
      assert.equal(consumedApproval?.status, 'CONSUMED');

      const decidedReq = mockDb.getDocSync('excess_payment_requests', requestId);
      assert.equal(decidedReq?.status, 'APPROVED_AS_ADVANCE');

      // Replaying decision on already-decided request -> 409
      const replayRes = await httpPostJson(
        port,
        '/api/fees/excess-requests/decide',
        {
          requestId,
          decision: 'ADVANCE',
          remarks: 'Replay attempt',
          completedTransactionId: 'tx_valid_1',
          dateBS: '2083-01-06'
        },
        'primary-token'
      );
      assert.equal(replayRes.status, 409);
    });

    // T6: POST /api/fees/student-fees/levy (mode: bulk_levy)
    await runTest('T6: /api/fees/student-fees/levy (bulk_levy) enforces Primary Admin / bound token, whole NPR, recomputes totals & blocks replay', async () => {
      const secNoTok = await httpPostJson(
        port,
        '/api/fees/student-fees/levy',
        {
          mode: 'bulk_levy',
          levyLabel: 'Sports Day Levy',
          levyAmount: 250,
          levyClass: '5',
          levyMonth: 'Jestha',
          academicYear: '2083',
          dateBS: '2083-02-01',
          idempotencyKey: 'LEVY_SEC_TEST'
        },
        'secondary-token'
      );
      assert.equal(secNoTok.status, 403);
      assert.ok(secNoTok.data.suggestedTargetId);
      assert.ok(secNoTok.data.levyPayloadHash);

      // Tampered payload hash with approval token -> 403 PAYLOAD_TAMPERED
      const rawLevyTok = 'LEVY_APPROVAL_TOK_1';
      const boundExtra = { levyPayloadHash: secNoTok.data.levyPayloadHash };
      mockDb.seed('fee_approval_requests', 'apr_levy_1', {
        operationType: 'FEE_STRUCTURE_UPDATE',
        studentId: '',
        amount: 250,
        targetId: secNoTok.data.suggestedTargetId,
        extra: boundExtra,
        payloadHash: computeCanonicalPayloadHash({
          operationType: 'FEE_STRUCTURE_UPDATE',
          studentId: '',
          amount: 250,
          targetId: secNoTok.data.suggestedTargetId,
          extra: boundExtra
        }),
        status: 'APPROVED',
        tokenHash: hashApprovalToken(rawLevyTok),
        tokenExpiresAtMs: Date.now() + 300_000
      });

      const tamperedRes = await httpPostJson(
        port,
        '/api/fees/student-fees/levy',
        {
          mode: 'bulk_levy',
          levyLabel: 'Sports Day Levy TAMPERED',
          levyAmount: 250,
          levyClass: '5',
          levyMonth: 'Jestha',
          academicYear: '2083',
          dateBS: '2083-02-01',
          idempotencyKey: 'LEVY_SEC_TEST',
          approvalRequestId: 'apr_levy_1',
          approvalToken: rawLevyTok
        },
        'secondary-token'
      );
      assert.equal(tamperedRes.status, 403);
      assert.equal(tamperedRes.data.code, 'PAYLOAD_TAMPERED');

      // Valid bound token -> 200 and updates both Class 5 students (stu_1 & stu_2)
      const okRes = await httpPostJson(
        port,
        '/api/fees/student-fees/levy',
        {
          mode: 'bulk_levy',
          levyLabel: 'Sports Day Levy',
          levyAmount: 250,
          levyClass: '5',
          levyMonth: 'Jestha',
          academicYear: '2083',
          dateBS: '2083-02-01',
          idempotencyKey: 'LEVY_SEC_TEST',
          approvalRequestId: 'apr_levy_1',
          approvalToken: rawLevyTok
        },
        'secondary-token'
      );
      assert.equal(okRes.status, 200);
      assert.equal(okRes.data.success, true);
      assert.equal(okRes.data.appliedCount, 2);
      assert.equal(okRes.data.updatedCount, 2);
      assert.equal(okRes.data.levyMonth, 'Jestha');

      const stu1Fee = mockDb.getDocSync('studentFees', 'stu_1_2083_Jestha');
      const stu2Fee = mockDb.getDocSync('studentFees', 'stu_2_2083_Jestha');
      assert.ok(stu1Fee && stu2Fee);
      assert.equal(stu1Fee.breakdown['Sports Day Levy'], 250);
      assert.equal(stu2Fee.breakdown['Sports Day Levy'], 250);
      // stu_2 has 500 scholarship on 2000 tuition -> 1500 + 250 levy = 1750
      assert.equal(stu2Fee.totalFee, 1750);

      // Duplicate idempotencyKey -> 409
      const dupRes = await httpPostJson(
        port,
        '/api/fees/student-fees/levy',
        {
          mode: 'bulk_levy',
          levyLabel: 'Sports Day Levy',
          levyAmount: 250,
          levyClass: '5',
          levyMonth: 'Jestha',
          academicYear: '2083',
          dateBS: '2083-02-01',
          idempotencyKey: 'LEVY_SEC_TEST'
        },
        'primary-token'
      );
      assert.equal(dupRes.status, 409);
    });

    // T7: POST /api/fees/student-fees/levy (mode: initial_admission_seed)
    await runTest('T7: /api/fees/student-fees/levy (initial_admission_seed) derives Admission + Baisakh fees from trusted catalog & scholarship', async () => {
      const res = await httpPostJson(
        port,
        '/api/fees/student-fees/levy',
        {
          mode: 'initial_admission_seed',
          studentId: 'stu_direct_create',
          academicYear: '2083',
          dateBS: '2083-01-05',
          idempotencyKey: 'SEED_DIRECT_1'
        },
        'secondary-token'
      );
      assert.equal(res.status, 201);
      assert.equal(res.data.success, true);

      // Class 6 catalog: admission=3000, tuition=2200; stu_direct_create scholarship=400 -> Baisakh=1800
      const admFee = mockDb.getDocSync('studentFees', 'stu_direct_create_Admission');
      const baiFee = mockDb.getDocSync('studentFees', 'stu_direct_create_Baisakh');
      assert.ok(admFee && baiFee);
      assert.equal(admFee.totalFee, 3000);
      assert.equal(baiFee.totalFee, 1800);
    });

    // T8: POST /api/fees/structure-policy/save
    await runTest('T8: /api/fees/structure-policy/save sanitizes XSS, enforces Primary Admin / bound token, and preserves rate tables', async () => {
      const secNoTok = await httpPostJson(
        port,
        '/api/fees/structure-policy/save',
        {
          scholarshipPolicy: '<p>Updated merit clause</p><script>alert(1)</script>',
          dateBS: '2083-01-05',
          idempotencyKey: 'POL_SAVE_1'
        },
        'secondary-token'
      );
      assert.equal(secNoTok.status, 403);
      assert.equal(secNoTok.data.suggestedTargetId, 'POLICY_SAVE');
      assert.ok(secNoTok.data.policyPayloadHash);

      const rawPolTok = 'POL_TOK_1';
      const polExtra = { policyPayloadHash: secNoTok.data.policyPayloadHash };
      mockDb.seed('fee_approval_requests', 'apr_pol_1', {
        operationType: 'FEE_STRUCTURE_UPDATE',
        studentId: '',
        amount: 0,
        targetId: 'POLICY_SAVE',
        extra: polExtra,
        payloadHash: computeCanonicalPayloadHash({
          operationType: 'FEE_STRUCTURE_UPDATE',
          studentId: '',
          amount: 0,
          targetId: 'POLICY_SAVE',
          extra: polExtra
        }),
        status: 'APPROVED',
        tokenHash: hashApprovalToken(rawPolTok),
        tokenExpiresAtMs: Date.now() + 300_000
      });

      const okRes = await httpPostJson(
        port,
        '/api/fees/structure-policy/save',
        {
          scholarshipPolicy: '<p>Updated merit clause</p><script>alert(1)</script>',
          academic: [{ className: 'Class 5', tuition: '1' }], // Must be IGNORED by server
          dateBS: '2083-01-05',
          idempotencyKey: 'POL_SAVE_1',
          approvalRequestId: 'apr_pol_1',
          approvalToken: rawPolTok
        },
        'secondary-token'
      );
      assert.equal(okRes.status, 200);
      assert.equal(okRes.data.success, true);

      const fsDoc = mockDb.getDocSync('settings', 'fee_structure');
      assert.ok(fsDoc);
      assert.equal(fsDoc.scholarshipPolicy, '<p>Updated merit clause</p>');
      assert.ok(!String(fsDoc.scholarshipPolicy).includes('<script>'), 'XSS script tag must be stripped');
      // Verify academic fee rates were NOT overwritten by injected client field
      assert.equal(fsDoc.academic[0].tuition, '2000');
    });

    // T9: Atomic Initial Admission + Baisakh Fee Seeding inside POST /api/students/approve
    await runTest('T9: POST /api/students/approve atomically seeds Admission + Baisakh studentFees from trusted catalog', async () => {
      const res = await httpPostJson(
        port,
        '/api/students/approve',
        {
          studentUid: 'stu_pending_1',
          academicYear: '2083'
        },
        'secondary-token'
      );
      assert.equal(res.status, 200);
      assert.equal(res.data.success, true);

      const approvedStu = mockDb.getDocSync('users', 'stu_pending_1');
      assert.equal(approvedStu?.status, 'active');

      // Class 6: admission=3000, tuition=2200, scholarship=200 -> Baisakh=2000
      const admFee = mockDb.getDocSync('studentFees', 'stu_pending_1_Admission');
      const baiFee = mockDb.getDocSync('studentFees', 'stu_pending_1_Baisakh');
      assert.ok(admFee, 'Expected stu_pending_1_Admission seeded atomically');
      assert.ok(baiFee, 'Expected stu_pending_1_Baisakh seeded atomically');
      assert.equal(admFee.totalFee, 3000);
      assert.equal(baiFee.totalFee, 2000);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log(`\nStep 7 Summary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    process.exit(1);
  }
}

runSuite().catch((err) => {
  console.error('Fatal suite error:', err);
  process.exit(1);
});
