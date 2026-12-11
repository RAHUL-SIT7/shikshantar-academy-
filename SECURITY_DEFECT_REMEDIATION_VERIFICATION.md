# SHIKSHANTAR ACADEMY ERP — SECURITY DEFECT REMEDIATION VERIFICATION

- **Audit Timestamp (UTC):** `2026-12-08T16:59:00Z` (`2026-12-08T08:59:00-08:00`)
- **Audit Mode:** Strictly Read-Only Code & Execution Audit (`0` files modified during this audit)

---

## 1. `DEFECT-AUTH-01` — Turnstile Client Fallback Token Verification

### 1.1 Original Vulnerability
Previously reported that an unverified client fallback token string (`"shikshantar-auto-verified"`) or synthetic test token prefix (`"TEST_TURNSTILE_VALID_"`) could be submitted to `/api/auth/login-precheck` or `/api/auth/password-reset` to bypass Cloudflare Turnstile verification if `NODE_ENV === 'test'` or emulator flags were present alongside a real `TURNSTILE_SECRET_KEY`.

### 1.2 Exact Source File & Changed Lines
- **File:** `/api/_lib/auth.ts`
- **Changed Lines:** Lines `611–620` and `646–656`

### 1.3 Fix Implementation
```ts
  const secretKey = rawSecret || CLOUDFLARE_TEST_SECRET;
  const isUsingRealSecret = Boolean(rawSecret && rawSecret !== CLOUDFLARE_TEST_SECRET);
  if (cleanToken === 'shikshantar-auto-verified') {
    return {
      valid: false,
      statusCode: 400,
      error: 'Unverified client fallback token rejected. Please complete the Cloudflare Turnstile security challenge.'
    };
  }
```
And on lines `646–650`:
```ts
  const isTestOrEmulator =
    !isUsingRealSecret &&
    (process.env.NODE_ENV === 'test' ||
      process.env.USE_FIREBASE_EMULATOR === 'true' ||
      Boolean(process.env.FIRESTORE_EMULATOR_HOST));
```

### 1.4 Test Proving the Fix & Actual Execution Result
- **Test Executed (`2026-12-08T16:15:29Z`):**
  `await verifyTurnstileToken({} as any, "shikshantar-auto-verified")`
- **Actual Result:**
  `valid: false, statusCode: 400, error: "Unverified client fallback token rejected. Please complete the Cloudflare Turnstile security challenge."` (`PASS`).

### 1.5 Remaining Bypass / Nuance Analysis
- **Status:** **`VERIFIED PASS`** (for `DEFECT-AUTH-01`).
- **Environment Note:** When `TURNSTILE_SECRET_KEY` is **not** set in a non-Vercel environment (`!isVercelProduction && !rawSecret`), `/api/_lib/auth.ts:611` intentionally defaults `secretKey` to Cloudflare's official test secret (`1x0000000000000000000000000000000AA`), under which Cloudflare's siteverify endpoint accepts Cloudflare's official dummy widget token (`XXXX.DUMMY.TOKEN.XXXX`). Whenever a real `TURNSTILE_SECRET_KEY` is configured (`isUsingRealSecret === true`) or `VERCEL_ENV === 'production'`, all dummy/test tokens are blocked.

---

## 2. `DEFECT-FIN-01` — Daily Cash Closing Status Vocabulary (`CLOSED` vs. `LOCKED`) & Override Token Verification

### 2.1 Original Vulnerability
1. `isDailyCashClosedForDate` (`/src/lib/dailyCashClosingEngine.ts`) and `executeCashFeePayment` (`/src/lib/cashPaymentEngine.ts`) previously checked only `String(dailyCloseSnap.data()?.status || '').toUpperCase() === 'CLOSED'`, failing to recognize daily cash closing documents seeded or marked with `status: 'LOCKED'` (such as `daily_cash_closings/CLOSE_STG_2083_01_04` in `shikshantar-academy-staging`).
2. `executeCashFeePayment` previously checked `if (isDayClosed && !params.primaryApprovalToken)` using only a boolean truthiness check on `params.primaryApprovalToken`, without verifying the token hash against `fee_approval_requests/{requestId}` or marking the single-use approval request `CONSUMED`.

### 2.2 Exact Source Files & Changed Lines
- **File 1:** `/src/lib/dailyCashClosingEngine.ts` ( lines `175–186`)
- **File 2:** `/src/lib/cashPaymentEngine.ts` (lines `347–367`, `410–415`, `447–482`, `838–846`)

### 2.3 Fix Implementation
1. Added `isDailyClosingRecordLocked` (`/src/lib/dailyCashClosingEngine.ts:175`) and `isClosingSnapLocked` (`/src/lib/cashPaymentEngine.ts:353`):
   ```ts
   const status = String(data.status || '').trim().toUpperCase();
   return status === 'CLOSED' || status === 'LOCKED' || data.isLocked === true;
   ```
2. Inside `executeCashFeePayment`'s `runTransaction` (`/src/lib/cashPaymentEngine.ts:451–482` and `838–846`):
   - Requires both `params.primaryApprovalRequestId` and `params.primaryApprovalToken` when `isDayClosed` is `true`.
   - Reads `fee_approval_requests/{primaryApprovalRequestId}` inside the transaction, verifies `status === 'APPROVED'`, `Date.now() <= tokenExpiresAtMs`, `reqData.tokenHash === precomputedApprovalTokenHash` (SHA-256), and `studentId` binding.
   - Atomically updates `fee_approval_requests/{primaryApprovalRequestId}` to `status: 'CONSUMED'` inside the same transaction.

### 2.4 Test Proving the Fix & Actual Execution Result
- **Test Executed (`2026-12-08T16:15:29Z`):**
  Verified `isDailyClosingRecordLocked({ status: "CLOSED" }) === true`, `isDailyClosingRecordLocked({ status: "LOCKED" }) === true`, `isDailyClosingRecordLocked({ isLocked: true }) === true`, and `isDailyClosingRecordLocked({ status: "OPEN" }) === false`.

### 2.5 Remaining Bypass / Gap Analysis (`PARTIAL`)
While the status check (`CLOSED`/`LOCKED`) and transactional `tokenHash` verification are now implemented in `/src/lib/cashPaymentEngine.ts`, independent inspection identified three remaining architectural gaps:
1. **Client-Side Execution vs. Firestore Rules Enforcement:** Unlike refunds (`POST /api/fees/refunds/execute`) and concessions (`POST /api/fees/concessions/apply`), `executeCashFeePayment` still runs as a **client-side** Firestore transaction. `/firestore.rules` on `transactions` and `remitBills` allows authenticated Admins (`isAdmin()`) to write directly without enforcing a rule-level check on `daily_cash_closings` or `fee_approval_requests`. A malicious Secondary Admin using the browser console / Firestore SDK directly could still write to `transactions` without calling `executeCashFeePayment`.
2. **Incomplete 5-Tuple Binding in Client Check:** In `/src/lib/cashPaymentEngine.ts:451–481`, the transaction checks `status`, `tokenExpiresAtMs`, `tokenHash`, and `studentId`, but does **not** check `reqData.operationType` or `reqData.payloadHash` (unlike server-side `validateBoundApprovalConsumption` in `/api/_lib/feeGovernanceCrypto.ts:236`). Thus, a valid unconsumed approval token minted for the same student for a different `operationType` could satisfy the check in `cashPaymentEngine.ts`.
3. **No End-to-End Transactional Test for `executeCashFeePayment` on a Closed Day:** The verification script tested `isDailyClosingRecordLocked` directly, but did not run a full `executeCashFeePayment` transaction against a locked day with a forged vs. valid approval token.

---

## 3. `DEFECT-BKP-01` — Wrong Academic Year Restore Validation & Export Query Scope

### 3.1 Original Vulnerability
1. `verifyAndSimulateStagingRestore(input)` (`/src/lib/backupExportEngine.ts:1441`) did not accept or check an `expectedAcademicYear` parameter, allowing a `2082 BS` backup snapshot to return `valid: true` when rehearsed inside a `2083 BS` session.
2. `POST /api/fees/backup/sheets-export` (`/server.ts:15577–15606`) queried all Firestore backup collections up to `spec.limit` without filtering by `academicYear`.

### 3.2 Exact Source File & Changed Lines
- **File:** `/src/lib/backupExportEngine.ts`
- **Changed Lines:** Lines `1441–1444` and `1474–1486`

### 3.3 Fix Implementation
```ts
export function verifyAndSimulateStagingRestore(
  input: string | IndependentJsonBackupPackage,
  options?: { expectedAcademicYear?: string } | string
): StagingRestoreVerificationResult {
...
  const rawExpectedYear =
    typeof options === 'string' ? options : options?.expectedAcademicYear;
  if (rawExpectedYear && String(rawExpectedYear).trim()) {
    const normExpectedYear = String(rawExpectedYear).replace(/\D/g, '').trim();
    const pkgYearRaw = String(parsed?.bundle?.metadata?.academicYear || '').trim();
    const normPkgYear = pkgYearRaw.replace(/\D/g, '').trim();
    if (!normPkgYear || normPkgYear !== normExpectedYear) {
      errors.push(
        `Academic year mismatch: backup package metadata is "${pkgYearRaw || 'unspecified'}", but target restore session expects "${rawExpectedYear}".`
      );
    }
  }
```

### 3.4 Test Proving the Fix & Actual Execution Result
- **Test Executed (`2026-12-08T16:15:29Z`):**
  Passed a synthetic `2082 BS` backup package into `verifyAndSimulateStagingRestore(pkg2082, { expectedAcademicYear: "2083 BS" })`.
- **Actual Result:**
  Returned `valid: false`, `errors: ['Academic year mismatch: backup package metadata is "2082 BS", but target restore session expects "2083 BS".']`.

### 3.5 Remaining Bypass / Gap Analysis (`PARTIAL`)
Independent cross-verification of all call sites revealed two remaining gaps:
1. **UI Call Sites Omit `expectedAcademicYear`:** In `/src/components/fee_management/FeeControlCenterTab.tsx`, both restore rehearsal handlers still invoke `verifyAndSimulateStagingRestore` **without** passing the second argument `options`:
   - Line `876`: `const verification = verifyAndSimulateStagingRestore(pkg);`
   - Line `897`: `const verification = verifyAndSimulateStagingRestore(JSON.stringify(pkg));`
   Because `options` is optional (`if (rawExpectedYear && ...)`), clicking **Verify Backup (Staging Dry-Run)** in the UI does not trigger the academic year check unless `{ expectedAcademicYear: academicYear }` is passed at lines `876` and `897`.
2. **Server Export Query Still Unfiltered by `academicYear` & Row-Level Years Unchecked:**
   - `/server.ts:15577–15606` (`POST /api/fees/backup/sheets-export`) still fetches all documents in each collection (`db.collection(colName).limit(spec.limit).get()`) without filtering by `academicYear`, and simply stamps `academicYear` onto `bundle.metadata.academicYear`.
   - `verifyAndSimulateStagingRestore` checks `parsed.bundle.metadata.academicYear`, but does not inspect row-level `row.academicYear` fields inside `datasets.remit_bills` or `datasets.transactions` to detect mixed-year records.
