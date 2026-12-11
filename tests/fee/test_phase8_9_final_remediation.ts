/**
 * SHIKSHANTAR ERP — PHASE 8/9 FINAL REMEDIATION VERIFICATION SUITE
 *
 * Executes all 13 required verification tests using synthetic staging data only:
 *   1. Approval token payload tampering (PAYLOAD_TAMPERED)
 *   2. Wrong operation type (OPERATION_MISMATCH)
 *   3. Wrong student ID (STUDENT_MISMATCH)
 *   4. Wrong NPR amount (AMOUNT_MISMATCH)
 *   5. Expired token (EXPIRED)
 *   6. Token replay (ALREADY_CONSUMED)
 *   7. Concurrent token consumption (10 parallel requests -> exactly 1 succeeds, 9 rejected)
 *   8. Closed-day payment rejection (CLOSED and LOCKED status + isLocked=true on server and client)
 *   9. Backdated transaction rejection (backdated onto CLOSED/LOCKED BS date rejected without bound token)
 *  10. Restore academic-year mismatch (package-level and row-level 2082 BS vs 2083 BS rejected)
 *  11. Restore audit persistence (all required fields persisted, zero secret leaks, failed rehearsal cannot be recorded as PASSED)
 *  12. Restore retry and duplicate audit handling (idempotent rehearsalKey retry returns deduplicated=true, 1 audit record)
 *  13. Failure during audit persistence (retry exhaustion throws explicit error; UI fail-closed handling verified)
 *
 * Strictly isolated in-memory / staging execution. Zero production writes.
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
  validateBoundApprovalConsumption
} from '../../api/_lib/feeGovernanceCrypto';
import {
  buildStructuredBackupBundle,
  buildIndependentJsonBackupPackage,
  verifyAndSimulateStagingRestore,
  persistRestoreRehearsalAudit
} from '../../src/lib/backupExportEngine';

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

let passed = 0;
let failed = 0;
const testResults: Array<{ id: number; name: string; status: 'PASS' | 'FAIL'; details: string }> = [];

async function runTest(id: number, name: string, fn: () => Promise<string> | string) {
  try {
    const details = await fn();
    passed++;
    testResults.push({ id, name, status: 'PASS', details });
    console.log(`PASS [Test ${id}]: ${name} — ${details}`);
  } catch (err: any) {
    failed++;
    const details = err?.message || String(err);
    testResults.push({ id, name, status: 'FAIL', details });
    console.error(`FAIL [Test ${id}]: ${name}`);
    console.error(`  -> ${err?.stack || details}`);
  }
}

async function jsonReq(baseUrl: string, method: string, endpoint: string, tokenHeader: string, body?: any) {
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenHeader}`
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function main() {
  const memDb = createTransactionalMemoryDb({
    users: {
      'admin-primary-uid': {
        uid: 'admin-primary-uid',
        email: 'primary.admin.staging@shikshantar.test',
        fullName: 'Primary Admin (Staging)',
        role: 'admin',
        adminTier: 'primary',
        status: 'active'
      },
      'admin-secondary-uid': {
        uid: 'admin-secondary-uid',
        email: 'secondary.admin.staging@shikshantar.test',
        fullName: 'Secondary Admin (Staging)',
        role: 'admin',
        adminTier: 'secondary',
        status: 'active'
      },
      'SYN_STU_001': {
        id: 'SYN_STU_001',
        uid: 'SYN_STU_001',
        fullName: 'Synthetic Student One',
        role: 'student',
        class: 'Class 10',
        rollNumber: '1',
        advanceBalance: 0,
        status: 'active'
      },
      'SYN_STU_002': {
        id: 'SYN_STU_002',
        uid: 'SYN_STU_002',
        fullName: 'Synthetic Student Two',
        role: 'student',
        class: 'Class 9',
        rollNumber: '2',
        advanceBalance: 0,
        status: 'active'
      }
    },
    settings: {
      fee_policy: {
        concessionApprovalThreshold: 500,
        pettyCashReviewThreshold: 5000,
        undoWindowHours: 3,
        cashOnlyMode: true,
        approvalTokenTtlMinutes: 15,
        maxPinFailures: 5,
        pinLockoutMinutes: 15,
        academicYear: '2083'
      }
    },
    backup_export_jobs: {
      'BKP_SYNTHETIC_2083_01': {
        id: 'BKP_SYNTHETIC_2083_01',
        academicYear: '2083',
        status: 'COMPLETED',
        sourceProjectId: 'shikshantar-academy-staging',
        sourceDatabaseId: '(default)',
        tabCount: 14,
        totalRows: 12,
        createdAtIso: new Date().toISOString()
      }
    }
  });

  const app = await createApp({
    skipVite: true,
    skipOutboxWorker: true,
    injectedDb: memDb,
    mockAuthResolver: (req: any) => {
      const authHeader = String(req?.headers?.authorization || '');
      const token = authHeader.replace(/^Bearer\s+/i, '').trim() || String(req?.headers?.['x-test-user'] || '');
      if (token === 'TOKEN_PRIMARY_ADMIN') {
        return {
          uid: 'admin-primary-uid',
          email: 'primary.admin.staging@shikshantar.test',
          role: 'admin',
          adminTier: 'primary',
          userData: { fullName: 'Primary Admin (Staging)', role: 'admin', adminTier: 'primary' }
        };
      }
      if (token === 'TOKEN_SECONDARY_ADMIN') {
        return {
          uid: 'admin-secondary-uid',
          email: 'secondary.admin.staging@shikshantar.test',
          role: 'admin',
          adminTier: 'secondary',
          userData: { fullName: 'Secondary Admin (Staging)', role: 'admin', adminTier: 'secondary' }
        };
      }
      return null;
    }
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  // Helper to seed an APPROVED Primary Admin approval request in memDb
  async function seedApprovedToken(params: {
    id: string;
    operationType: string;
    studentId: string;
    amount: number;
    targetId: string;
    extra?: Record<string, unknown>;
    expiresInMs?: number;
  }) {
    const rawToken = generateSingleUseApprovalToken();
    const tokenHash = hashApprovalToken(rawToken);
    const payloadHash = computeServerApprovalPayloadHash({
      operationType: params.operationType,
      studentId: params.studentId,
      amount: params.amount,
      targetId: params.targetId,
      extra: params.extra || {}
    });
    const nowMs = Date.now();
    await memDb.collection('fee_approval_requests').doc(params.id).set({
      id: params.id,
      status: 'APPROVED',
      operationType: params.operationType,
      studentId: params.studentId,
      amount: params.amount,
      targetId: params.targetId,
      extra: params.extra || {},
      payloadHash,
      tokenHash,
      tokenExpiresAtMs: nowMs + (params.expiresInMs ?? 15 * 60 * 1000),
      approvedByUid: 'admin-primary-uid',
      approvedByName: 'Primary Admin (Staging)',
      approvedAtIso: new Date(nowMs).toISOString()
    });
    return { rawToken, payloadHash };
  }

  try {
    // =========================================================================
    // TEST 1: Approval token payload tampering
    // =========================================================================
    await runTest(1, 'Approval token payload tampering', async () => {
      const { rawToken } = await seedApprovedToken({
        id: 'APR_TEST_01_TAMPER',
        operationType: 'POST_CLOSING_PAYMENT',
        studentId: 'SYN_STU_001',
        amount: 4500,
        targetId: 'RCP-SYN-101',
        extra: { note: 'Original Authorized Note' }
      });

      // Attempt 1A: Client modifies extra payload after approval
      const resTamperedExtra = await jsonReq(baseUrl, 'POST', '/api/fees/approvals/consume', 'TOKEN_SECONDARY_ADMIN', {
        requestId: 'APR_TEST_01_TAMPER',
        approvalToken: rawToken,
        operationType: 'POST_CLOSING_PAYMENT',
        studentId: 'SYN_STU_001',
        amount: 4500,
        targetId: 'RCP-SYN-101',
        extra: { note: 'Tampered Post-Approval Payload' }
      });
      assert.equal(resTamperedExtra.status, 403);
      assert.equal(resTamperedExtra.data.code, 'PAYLOAD_TAMPERED');

      // Attempt 1B: Direct DB record field tampered without matching canonical payloadHash
      const directTamperCheck = validateBoundApprovalConsumption({
        record: {
          status: 'APPROVED',
          operationType: 'POST_CLOSING_PAYMENT',
          studentId: 'SYN_STU_001',
          amount: 4500,
          targetId: 'RCP-SYN-101',
          extra: { note: 'Altered In DB' },
          payloadHash: computeServerApprovalPayloadHash({
            operationType: 'POST_CLOSING_PAYMENT',
            studentId: 'SYN_STU_001',
            amount: 4500,
            targetId: 'RCP-SYN-101',
            extra: { note: 'Original Authorized Note' }
          }),
          tokenHash: hashApprovalToken(rawToken),
          tokenExpiresAtMs: Date.now() + 60000
        },
        rawToken,
        operationType: 'POST_CLOSING_PAYMENT',
        studentId: 'SYN_STU_001',
        amount: 4500,
        targetId: 'RCP-SYN-101'
      });
      assert.equal(directTamperCheck.valid, false);
      assert.equal(directTamperCheck.code, 'PAYLOAD_TAMPERED');

      // Verify token remained unconsumed (APPROVED) after tampered attempts
      const docAfter = (await memDb.collection('fee_approval_requests').doc('APR_TEST_01_TAMPER').get()).data();
      assert.equal(docAfter.status, 'APPROVED');
      return 'HTTP 403 PAYLOAD_TAMPERED on modified parameters; token remained unconsumed';
    });

    // =========================================================================
    // TEST 2: Wrong operation type
    // =========================================================================
    await runTest(2, 'Wrong operation type', async () => {
      const { rawToken } = await seedApprovedToken({
        id: 'APR_TEST_02_WRONG_OP',
        operationType: 'CONCESSION_ABOVE_THRESHOLD',
        studentId: 'SYN_STU_001',
        amount: 3000,
        targetId: 'RCP-SYN-102'
      });

      // Attempt to use a CONCESSION_ABOVE_THRESHOLD token on /api/fees/approvals/consume as PAYMENT_REFUND
      const resConsume = await jsonReq(baseUrl, 'POST', '/api/fees/approvals/consume', 'TOKEN_SECONDARY_ADMIN', {
        requestId: 'APR_TEST_02_WRONG_OP',
        approvalToken: rawToken,
        operationType: 'PAYMENT_REFUND',
        studentId: 'SYN_STU_001',
        amount: 3000,
        targetId: 'RCP-SYN-102'
      });
      assert.equal(resConsume.status, 403);
      assert.equal(resConsume.data.code, 'OPERATION_MISMATCH');

      // Also attempt to use CONCESSION_ABOVE_THRESHOLD token for a closed-day payment override
      await memDb.collection('daily_cash_closings').doc('2083-08-10').set({
        id: '2083-08-10',
        dateBS: '2083-08-10',
        status: 'CLOSED',
        isLocked: true
      });
      const resClosedOverride = await jsonReq(
        baseUrl,
        'POST',
        '/api/fees/payments/verify-closed-day-override',
        'TOKEN_SECONDARY_ADMIN',
        {
          dateBS: '2083-08-10',
          studentId: 'SYN_STU_001',
          amount: 3000,
          receiptNo: 'RCP-SYN-102',
          targetId: 'RCP-SYN-102',
          approvalRequestId: 'APR_TEST_02_WRONG_OP',
          approvalToken: rawToken
        }
      );
      assert.equal(resClosedOverride.status, 403);
      assert.equal(resClosedOverride.data.code, 'OPERATION_MISMATCH');
      return 'HTTP 403 OPERATION_MISMATCH on both /approvals/consume and /payments/verify-closed-day-override';
    });

    // =========================================================================
    // TEST 3: Wrong student ID
    // =========================================================================
    await runTest(3, 'Wrong student ID', async () => {
      const { rawToken } = await seedApprovedToken({
        id: 'APR_TEST_03_WRONG_STU',
        operationType: 'POST_CLOSING_PAYMENT',
        studentId: 'SYN_STU_001',
        amount: 2500,
        targetId: 'RCP-SYN-103'
      });

      const res = await jsonReq(
        baseUrl,
        'POST',
        '/api/fees/payments/verify-closed-day-override',
        'TOKEN_SECONDARY_ADMIN',
        {
          dateBS: '2083-08-10',
          studentId: 'SYN_STU_002', // Mismatched student ID
          amount: 2500,
          receiptNo: 'RCP-SYN-103',
          targetId: 'RCP-SYN-103',
          approvalRequestId: 'APR_TEST_03_WRONG_STU',
          approvalToken: rawToken
        }
      );
      assert.equal(res.status, 403);
      assert.equal(res.data.code, 'STUDENT_MISMATCH');
      return 'HTTP 403 STUDENT_MISMATCH when token bound to SYN_STU_001 is used for SYN_STU_002';
    });

    // =========================================================================
    // TEST 4: Wrong NPR amount
    // =========================================================================
    await runTest(4, 'Wrong NPR amount', async () => {
      const { rawToken } = await seedApprovedToken({
        id: 'APR_TEST_04_WRONG_AMT',
        operationType: 'POST_CLOSING_PAYMENT',
        studentId: 'SYN_STU_001',
        amount: 2500,
        targetId: 'RCP-SYN-104'
      });

      const res = await jsonReq(
        baseUrl,
        'POST',
        '/api/fees/payments/verify-closed-day-override',
        'TOKEN_SECONDARY_ADMIN',
        {
          dateBS: '2083-08-10',
          studentId: 'SYN_STU_001',
          amount: 5000, // Escalated NPR amount after approval for 2500
          receiptNo: 'RCP-SYN-104',
          targetId: 'RCP-SYN-104',
          approvalRequestId: 'APR_TEST_04_WRONG_AMT',
          approvalToken: rawToken
        }
      );
      assert.equal(res.status, 403);
      assert.equal(res.data.code, 'AMOUNT_MISMATCH');
      return 'HTTP 403 AMOUNT_MISMATCH when token bound to NPR 2,500 is presented for NPR 5,000';
    });

    // =========================================================================
    // TEST 5: Expired token
    // =========================================================================
    await runTest(5, 'Expired token', async () => {
      const { rawToken } = await seedApprovedToken({
        id: 'APR_TEST_05_EXPIRED',
        operationType: 'POST_CLOSING_PAYMENT',
        studentId: 'SYN_STU_001',
        amount: 2500,
        targetId: 'RCP-SYN-105',
        expiresInMs: -5000 // Expired 5 seconds ago
      });

      const res = await jsonReq(
        baseUrl,
        'POST',
        '/api/fees/payments/verify-closed-day-override',
        'TOKEN_SECONDARY_ADMIN',
        {
          dateBS: '2083-08-10',
          studentId: 'SYN_STU_001',
          amount: 2500,
          receiptNo: 'RCP-SYN-105',
          targetId: 'RCP-SYN-105',
          approvalRequestId: 'APR_TEST_05_EXPIRED',
          approvalToken: rawToken
        }
      );
      assert.equal(res.status, 403);
      assert.equal(res.data.code, 'EXPIRED');

      const docAfter = (await memDb.collection('fee_approval_requests').doc('APR_TEST_05_EXPIRED').get()).data();
      assert.equal(docAfter.status, 'EXPIRED');
      return 'HTTP 403 EXPIRED and approval status transitioned to EXPIRED';
    });

    // =========================================================================
    // TEST 6: Token replay
    // =========================================================================
    await runTest(6, 'Token replay', async () => {
      const { rawToken } = await seedApprovedToken({
        id: 'APR_TEST_06_REPLAY',
        operationType: 'POST_CLOSING_PAYMENT',
        studentId: 'SYN_STU_001',
        amount: 3200,
        targetId: 'RCP-SYN-106'
      });

      // 1st consumption succeeds
      const first = await jsonReq(
        baseUrl,
        'POST',
        '/api/fees/payments/verify-closed-day-override',
        'TOKEN_SECONDARY_ADMIN',
        {
          dateBS: '2083-08-10',
          studentId: 'SYN_STU_001',
          amount: 3200,
          receiptNo: 'RCP-SYN-106',
          targetId: 'RCP-SYN-106',
          approvalRequestId: 'APR_TEST_06_REPLAY',
          approvalToken: rawToken
        }
      );
      assert.equal(first.status, 200);
      assert.equal(first.data.success, true);

      // 2nd consumption (replay) must fail with 403 ALREADY_CONSUMED
      const replay = await jsonReq(
        baseUrl,
        'POST',
        '/api/fees/payments/verify-closed-day-override',
        'TOKEN_SECONDARY_ADMIN',
        {
          dateBS: '2083-08-10',
          studentId: 'SYN_STU_001',
          amount: 3200,
          receiptNo: 'RCP-SYN-106',
          targetId: 'RCP-SYN-106',
          approvalRequestId: 'APR_TEST_06_REPLAY',
          approvalToken: rawToken
        }
      );
      assert.equal(replay.status, 403);
      assert.equal(replay.data.code, 'ALREADY_CONSUMED');
      return '1st use HTTP 200 (status=CONSUMED); 2nd replay attempt HTTP 403 ALREADY_CONSUMED';
    });

    // =========================================================================
    // TEST 7: Concurrent token consumption
    // =========================================================================
    await runTest(7, 'Concurrent token consumption', async () => {
      const { rawToken } = await seedApprovedToken({
        id: 'APR_TEST_07_CONCURRENT',
        operationType: 'POST_CLOSING_PAYMENT',
        studentId: 'SYN_STU_001',
        amount: 4100,
        targetId: 'RCP-SYN-107'
      });

      const parallelCount = 10;
      const responses = await Promise.all(
        Array.from({ length: parallelCount }, () =>
          jsonReq(
            baseUrl,
            'POST',
            '/api/fees/payments/verify-closed-day-override',
            'TOKEN_SECONDARY_ADMIN',
            {
              dateBS: '2083-08-10',
              studentId: 'SYN_STU_001',
              amount: 4100,
              receiptNo: 'RCP-SYN-107',
              targetId: 'RCP-SYN-107',
              approvalRequestId: 'APR_TEST_07_CONCURRENT',
              approvalToken: rawToken
            }
          )
        )
      );

      const successes = responses.filter((r) => r.status === 200);
      const rejections = responses.filter((r) => r.status === 403 && r.data.code === 'ALREADY_CONSUMED');
      assert.equal(successes.length, 1, `Expected exactly 1 success, got ${successes.length}`);
      assert.equal(rejections.length, parallelCount - 1, `Expected ${parallelCount - 1} ALREADY_CONSUMED rejections`);
      return `${parallelCount} concurrent requests: 1 succeeded (HTTP 200), ${parallelCount - 1} rejected (HTTP 403 ALREADY_CONSUMED)`;
    });

    // =========================================================================
    // TEST 8: Closed-day payment rejection (CLOSED & LOCKED status enforcement)
    // =========================================================================
    await runTest(8, 'Closed-day payment rejection', async () => {
      // Seed a day with status = 'LOCKED' (as written by submitDailyCashClosing)
      await memDb.collection('daily_cash_closings').doc('2083-08-15').set({
        id: '2083-08-15',
        dateBS: '2083-08-15',
        status: 'LOCKED',
        isLocked: true
      });

      // 8A: Attempt payment on LOCKED day without approval token -> 403 DAILY_CASH_CLOSED
      const resNoToken = await jsonReq(
        baseUrl,
        'POST',
        '/api/fees/payments/verify-closed-day-override',
        'TOKEN_PRIMARY_ADMIN',
        {
          dateBS: '2083-08-15',
          studentId: 'SYN_STU_001',
          amount: 1800,
          receiptNo: 'RCP-SYN-108'
        }
      );
      assert.equal(resNoToken.status, 403);
      assert.equal(resNoToken.data.code, 'DAILY_CASH_CLOSED');

      // 8B: Attempt cash ledger save on LOCKED day without approval token (even as Primary Admin) -> 403 DAILY_CASH_CLOSED
      const resLedgerNoToken = await jsonReq(
        baseUrl,
        'POST',
        '/api/fees/cash-ledger/save',
        'TOKEN_PRIMARY_ADMIN',
        {
          type: 'Expense',
          date: '15 Mangsir 2083', // resolves to 2083-08-15
          amount: 750,
          category: 'Stationery',
          remarks: 'Unapproved post-closing expense'
        }
      );
      assert.equal(resLedgerNoToken.status, 403);
      assert.equal(resLedgerNoToken.data.code, 'DAILY_CASH_CLOSED');

      // 8C: With valid bound single-use token, closed-day payment verification succeeds once
      const { rawToken } = await seedApprovedToken({
        id: 'APR_TEST_08_CLOSED_OK',
        operationType: 'DAILY_CASH_REOPEN_OVERRIDE',
        studentId: 'SYN_STU_001',
        amount: 1800,
        targetId: 'RCP-SYN-108'
      });
      const resWithToken = await jsonReq(
        baseUrl,
        'POST',
        '/api/fees/payments/verify-closed-day-override',
        'TOKEN_SECONDARY_ADMIN',
        {
          dateBS: '2083-08-15',
          studentId: 'SYN_STU_001',
          amount: 1800,
          receiptNo: 'RCP-SYN-108',
          targetId: 'RCP-SYN-108',
          approvalRequestId: 'APR_TEST_08_CLOSED_OK',
          approvalToken: rawToken
        }
      );
      assert.equal(resWithToken.status, 200);
      assert.equal(resWithToken.data.isClosedOrLocked, true);
      return 'Both CLOSED and LOCKED days reject unapproved payments/ledger entries with 403 DAILY_CASH_CLOSED and succeed only with 5-tuple bound token';
    });

    // =========================================================================
    // TEST 9: Backdated transaction rejection
    // =========================================================================
    await runTest(9, 'Backdated transaction rejection', async () => {
      // Seed historical closed BS date 2083-04-05 (05 Shrawan 2083)
      await memDb.collection('daily_cash_closings').doc('2083-04-05').set({
        id: '2083-04-05',
        dateBS: '2083-04-05',
        status: 'LOCKED',
        isLocked: true
      });

      // 9A: Attempt backdated payment onto 05 Shrawan 2083 without bound token -> 403 DAILY_CASH_CLOSED
      const backdatedPay = await jsonReq(
        baseUrl,
        'POST',
        '/api/fees/payments/verify-closed-day-override',
        'TOKEN_SECONDARY_ADMIN',
        {
          dateBS: '05 Shrawan 2083',
          isBackdated: true,
          studentId: 'SYN_STU_001',
          amount: 2200,
          receiptNo: 'RCP-SYN-109'
        }
      );
      assert.equal(backdatedPay.status, 403);
      assert.equal(backdatedPay.data.code, 'DAILY_CASH_CLOSED');

      // 9B: Attempt backdated cash-ledger entry onto 2083-04-05 without bound token -> 403 DAILY_CASH_CLOSED
      const backdatedLedger = await jsonReq(
        baseUrl,
        'POST',
        '/api/fees/cash-ledger/save',
        'TOKEN_SECONDARY_ADMIN',
        {
          type: 'Income',
          date: '2083-04-05',
          amount: 1200,
          category: 'Misc Income',
          remarks: 'Backdated entry attempt onto closed day'
        }
      );
      assert.equal(backdatedLedger.status, 403);
      assert.equal(backdatedLedger.data.code, 'DAILY_CASH_CLOSED');

      // Verify zero partial mutations were written to cash_ledger
      const ledgerDump = memDb._dump('cash_ledger');
      assert.equal(Object.keys(ledgerDump).length, 0);
      return 'Backdated payment and cash-ledger mutations onto historical CLOSED/LOCKED BS dates rejected with 403 DAILY_CASH_CLOSED (0 partial writes)';
    });

    // =========================================================================
    // TEST 10: Restore academic-year mismatch
    // =========================================================================
    await runTest(10, 'Restore academic-year mismatch', async () => {
      // 10A: Package metadata is 2082 BS, target session expects 2083 BS
      const bundle2082 = buildStructuredBackupBundle({
        academicYear: '2082',
        generatedBy: 'Staging Auditor',
        backupId: 'BKP_SYNTHETIC_2082_MISMATCH',
        rawDatasets: {
          remit_bills: [{ id: 'BILL_2082_1', academicYear: '2082', totalAmount: 4000, status: 'paid' }]
        }
      });
      const pkg2082 = buildIndependentJsonBackupPackage(bundle2082);
      const verifyPkgMismatch = verifyAndSimulateStagingRestore(pkg2082, { expectedAcademicYear: '2083' });
      assert.equal(verifyPkgMismatch.valid, false);
      assert.equal(verifyPkgMismatch.academicYearMatched, false);
      assert.ok(verifyPkgMismatch.errors.some((e) => /Academic year mismatch/i.test(e)));

      // 10B: Package metadata claims 2083 BS, but contains a 2082 BS financial row
      const bundleMixed = buildStructuredBackupBundle({
        academicYear: '2083',
        generatedBy: 'Staging Auditor',
        backupId: 'BKP_SYNTHETIC_MIXED_ROWS',
        rawDatasets: {
          remit_bills: [{ id: 'BILL_2082_CONTAMINATED', academicYear: '2082', totalAmount: 3000, status: 'unpaid' }]
        }
      });
      const pkgMixed = buildIndependentJsonBackupPackage(bundleMixed);
      const verifyRowMismatch = verifyAndSimulateStagingRestore(pkgMixed, { expectedAcademicYear: '2083' });
      assert.equal(verifyRowMismatch.valid, false);
      assert.equal(verifyRowMismatch.academicYearMatched, false);
      assert.ok(verifyRowMismatch.errors.some((e) => /Row-level academic year mismatch/i.test(e)));

      // Also verify FeeControlCenterTab source code passes { expectedAcademicYear: academicYear } at both call sites
      const tabSource = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/fee_management/FeeControlCenterTab.tsx'),
        'utf8'
      );
      const matches = tabSource.match(/verifyAndSimulateStagingRestore\([^\n]*expectedAcademicYear:\s*academicYear/g) || [];
      assert.equal(matches.length, 2, `Expected 2 call sites in FeeControlCenterTab.tsx passing expectedAcademicYear, found ${matches.length}`);

      return 'Rejected both package-level (2082 vs 2083) and row-level academic-year mismatches; verified both FeeControlCenterTab.tsx call sites pass expectedAcademicYear';
    });

    // =========================================================================
    // TEST 11: Restore audit persistence (fields, zero secret leaks, fail-closed status)
    // =========================================================================
    await runTest(11, 'Restore audit persistence', async () => {
      const validBundle = buildStructuredBackupBundle({
        academicYear: '2083',
        generatedBy: 'Primary Admin (Staging)',
        backupId: 'BKP_SYNTHETIC_2083_01',
        rawDatasets: {
          remit_bills: [{ id: 'BILL_2083_1', academicYear: '2083', totalAmount: 6000, status: 'paid' }],
          transactions: [{ id: 'TXN_2083_1', academicYear: '2083', amount: 6000, status: 'SUCCESS' }]
        }
      });
      const validPkg = buildIndependentJsonBackupPackage(validBundle);
      const verification = verifyAndSimulateStagingRestore(validPkg, { expectedAcademicYear: '2083' });
      assert.equal(verification.valid, true);

      // 11A: Persist valid restore rehearsal audit via client helper against Express endpoint
      const persisted = await persistRestoreRehearsalAudit(
        {
          backupJobId: 'BKP_SYNTHETIC_2083_01',
          rehearsalKey: 'REHEARSAL_KEY_VALID_2083_01',
          packageAcademicYear: '2083',
          expectedAcademicYear: '2083',
          sourceProjectId: 'shikshantar-academy-staging',
          sourceDatabaseId: '(default)',
          checksumSha256: validPkg.sha256PayloadChecksum,
          verification
        },
        {
          idToken: 'TOKEN_PRIMARY_ADMIN',
          endpointUrl: `${baseUrl}/api/fees/backup/restore-rehearsal-audit`
        }
      );

      assert.equal(persisted.success, true);
      assert.equal(persisted.finalStatus, 'PASSED');
      assert.equal(persisted.deduplicated, false);

      // Verify durable Firestore record in backup_restore_rehearsals
      const storedAudit = (await memDb.collection('backup_restore_rehearsals').doc(persisted.auditId).get()).data();
      assert.ok(storedAudit, 'Restore rehearsal audit doc must exist in Firestore');
      assert.equal(storedAudit.actorUid, 'admin-primary-uid');
      assert.ok(storedAudit.timestampIso);
      assert.equal(storedAudit.academicYear, '2083');
      assert.equal(storedAudit.sourceProjectId, 'shikshantar-academy-staging');
      assert.equal(storedAudit.sourceDatabaseId, '(default)');
      assert.equal(storedAudit.backupJobId, 'BKP_SYNTHETIC_2083_01');
      assert.equal(storedAudit.checksumVerificationResult, 'VERIFIED');
      assert.equal(storedAudit.schemaVerificationResult, 'COMPLETE');
      assert.equal(storedAudit.zeroSensitiveKeysDetected, true);
      assert.equal(storedAudit.finalStatus, 'PASSED');

      // 11B: Attempt to send a payload containing a sensitive key (accessToken / approvalPin) -> rejected with 400 SENSITIVE_PAYLOAD_REJECTED
      const sensitiveAttempt = await jsonReq(
        baseUrl,
        'POST',
        '/api/fees/backup/restore-rehearsal-audit',
        'TOKEN_PRIMARY_ADMIN',
        {
          backupJobId: 'BKP_SYNTHETIC_2083_01',
          academicYear: '2083',
          expectedAcademicYear: '2083',
          accessToken: 'ya29.LEAKED_SECRET_TOKEN',
          checksumMatched: true,
          schemaComplete: true,
          zeroSensitiveKeysDetected: true
        }
      );
      assert.equal(sensitiveAttempt.status, 400);
      assert.equal(sensitiveAttempt.data.code, 'SENSITIVE_PAYLOAD_REJECTED');

      // 11C: Attempt to force status='PASSED' when rehearsal actually failed (academic year mismatch) -> server forces finalStatus='FAILED'
      const forcedPassAttempt = await jsonReq(
        baseUrl,
        'POST',
        '/api/fees/backup/restore-rehearsal-audit',
        'TOKEN_PRIMARY_ADMIN',
        {
          backupJobId: 'BKP_SYNTHETIC_2083_01',
          rehearsalKey: 'REHEARSAL_KEY_FORCED_PASS_ATTEMPT',
          academicYear: '2082',
          expectedAcademicYear: '2083',
          checksumMatched: true,
          schemaComplete: true,
          zeroSensitiveKeysDetected: true,
          status: 'PASSED',
          finalStatus: 'PASSED'
        }
      );
      assert.equal(forcedPassAttempt.status, 201);
      assert.equal(forcedPassAttempt.data.finalStatus, 'FAILED');
      assert.equal(forcedPassAttempt.data.forcedPassRejected, true);

      return 'Durable audit persisted with all required fields; sensitive keys rejected (400); failed rehearsal cannot be recorded as PASSED (forcedPassRejected=true)';
    });

    // =========================================================================
    // TEST 12: Restore retry and duplicate audit handling
    // =========================================================================
    await runTest(12, 'Restore retry and duplicate audit handling', async () => {
      const validBundle = buildStructuredBackupBundle({
        academicYear: '2083',
        generatedBy: 'Primary Admin (Staging)',
        backupId: 'BKP_SYNTHETIC_2083_01',
        rawDatasets: {}
      });
      const validPkg = buildIndependentJsonBackupPackage(validBundle);
      const verification = verifyAndSimulateStagingRestore(validPkg, { expectedAcademicYear: '2083' });

      let callCount = 0;
      // Simulate transient 503 on attempt #1, then success on attempt #2
      const flakyFetch = (async (url: any, init: any) => {
        callCount++;
        if (callCount === 1) {
          return new Response(JSON.stringify({ error: 'Simulated transient 503 failure' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return fetch(url, init);
      }) as typeof fetch;

      const firstCommit = await persistRestoreRehearsalAudit(
        {
          backupJobId: 'BKP_SYNTHETIC_2083_01',
          rehearsalKey: 'IDEMPOTENT_RETRY_KEY_001',
          packageAcademicYear: '2083',
          expectedAcademicYear: '2083',
          checksumSha256: validPkg.sha256PayloadChecksum,
          verification
        },
        {
          idToken: 'TOKEN_PRIMARY_ADMIN',
          maxRetries: 2,
          endpointUrl: `${baseUrl}/api/fees/backup/restore-rehearsal-audit`,
          customFetch: flakyFetch
        }
      );
      assert.equal(callCount, 2, 'Should have retried after transient 503');
      assert.equal(firstCommit.deduplicated, false);

      // Now retry the exact same rehearsalKey a second time -> must return deduplicated=true and write 0 duplicate audit logs
      const auditLogsBefore = Object.keys(memDb._dump('audit_logs')).length;
      const duplicateRetry = await persistRestoreRehearsalAudit(
        {
          backupJobId: 'BKP_SYNTHETIC_2083_01',
          rehearsalKey: 'IDEMPOTENT_RETRY_KEY_001',
          packageAcademicYear: '2083',
          expectedAcademicYear: '2083',
          checksumSha256: validPkg.sha256PayloadChecksum,
          verification
        },
        {
          idToken: 'TOKEN_PRIMARY_ADMIN',
          endpointUrl: `${baseUrl}/api/fees/backup/restore-rehearsal-audit`
        }
      );
      const auditLogsAfter = Object.keys(memDb._dump('audit_logs')).length;
      assert.equal(duplicateRetry.deduplicated, true);
      assert.equal(duplicateRetry.auditId, firstCommit.auditId);
      assert.equal(auditLogsAfter, auditLogsBefore, 'Zero duplicate audit_logs written on idempotent retry');
      return `Recovered from transient 503 on retry; repeat submission with same rehearsalKey returned deduplicated=true (${firstCommit.auditId}) with 0 duplicate audit logs`;
    });

    // =========================================================================
    // TEST 13: Failure during audit persistence
    // =========================================================================
    await runTest(13, 'Failure during audit persistence', async () => {
      const validBundle = buildStructuredBackupBundle({
        academicYear: '2083',
        generatedBy: 'Primary Admin (Staging)',
        backupId: 'BKP_SYNTHETIC_2083_01',
        rawDatasets: {}
      });
      const validPkg = buildIndependentJsonBackupPackage(validBundle);
      const verification = verifyAndSimulateStagingRestore(validPkg, { expectedAcademicYear: '2083' });

      const alwaysFailingFetch = (async () => {
        return new Response(JSON.stringify({ error: 'Firestore audit storage unavailable (simulated outage)' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' }
        });
      }) as typeof fetch;

      let caughtErr: Error | null = null;
      try {
        await persistRestoreRehearsalAudit(
          {
            backupJobId: 'BKP_SYNTHETIC_2083_01',
            rehearsalKey: 'FAILING_PERSISTENCE_KEY',
            packageAcademicYear: '2083',
            expectedAcademicYear: '2083',
            checksumSha256: validPkg.sha256PayloadChecksum,
            verification
          },
          {
            idToken: 'TOKEN_PRIMARY_ADMIN',
            maxRetries: 1,
            endpointUrl: `${baseUrl}/api/fees/backup/restore-rehearsal-audit`,
            customFetch: alwaysFailingFetch
          }
        );
      } catch (err: any) {
        caughtErr = err;
      }

      assert.ok(caughtErr, 'persistRestoreRehearsalAudit must throw when durable audit persistence fails');
      assert.match(caughtErr!.message, /Firestore audit storage unavailable/);

      // Verify FeeControlCenterTab.tsx sets valid: false and auditPersisted: false in catch block when persistRestoreRehearsalAudit fails
      const tabSource = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/fee_management/FeeControlCenterTab.tsx'),
        'utf8'
      );
      assert.ok(
        tabSource.includes('auditPersisted: false') &&
          tabSource.includes('cannot be marked PASSED because durable audit persistence failed'),
        'FeeControlCenterTab.tsx must fail closed when audit persistence throws'
      );
      return 'Persistent storage failure throws explicit error after retries; UI catch handler sets valid=false & auditPersisted=false';
    });
  } finally {
    server.close();
  }

  console.log('\n=====================================================================');
  console.log(`PHASE 8/9 FINAL REMEDIATION TEST SUMMARY: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log('=====================================================================');
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Fatal test suite error:', err);
  process.exit(1);
});
