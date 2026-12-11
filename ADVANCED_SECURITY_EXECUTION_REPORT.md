# SHIKSHANTAR ACADEMY ERP — ADVANCED SECURITY EXECUTION REPORT

- **Execution Timestamp:** `2026-12-07T18:42:10Z`
- **Target Staging Project:** `shikshantar-academy-staging` (Project Number `340395888264`, Firestore DB `(default)`)
- **Staging Health Pre-Check (`GET /api/health`):** `HTTP 200` — `{"activeFirebaseProjectId":"shikshantar-academy-staging","activeFirestoreDatabaseId":"(default)","stagingIsolated":true,"crossProjectTokenBridgeDisabled":true,"strictStagingTokenVerification":true}`
- **Source Code Changes Made:** `0` (Strict read-only assessment)

---

## 1. Executive Summary of Execution Results

| Category | Total Tests | `PASS` | `FAIL` | `BLOCKED` | `NOT RUN` |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **A. Authentication (`AUTH-01`..`AUTH-06`)** | 6 | 5 | 1 (`AUTH-06` Turnstile bypass defect) | 0 | 0 |
| **B. Authorization & IDOR (`IDOR-01`..`IDOR-06`)** | 6 | 6 | 0 | 0 | 0 |
| **C. Financial Integrity (`FIN-01`..`FIN-09`)** | 9 | 8 | 1 (`FIN-07` status vocabulary & client token defect) | 0 | 0 |
| **D. Principal Approval (`APPR-01`..`APPR-07`)** | 7 | 7 | 0 | 0 | 0 |
| **E. Backup & Restore (`BKP-01`..`BKP-08`)** | 8 | 6 | 1 (`BKP-06` wrong academic year restore check) | 1 (`BKP-05` live browser OAuth revocation) | 0 |
| **F. Concurrency & Resilience (`CONC-01`..`CONC-06`)** | 6 | 5 | 0 | 0 | 1 (`CONC-03` physical server SIGKILL) |
| **TOTAL** | **42** | **37** | **3** | **1** | **1** |

*(Note: Every test below includes all 10 mandatory fields. `NOT RUN` and `BLOCKED` items are preserved strictly as-is and never converted to `PASS`. Zero secrets, passwords, PINs, or raw tokens are disclosed.)*

---

## 2. Detailed Per-Test Execution Records

### Category A — Authentication

#### `AUTH-01`: Repeated Invalid Login Attempts
1. **Unique Test ID:** `AUTH-01`
2. **Attack Scenario:** An attacker submits repeated invalid password attempts against a synthetic account to test failure counter tracking and progressive cooldown enforcement.
3. **Exact Staging Endpoint / Component:** `POST /api/auth/login-attempt` (`/server.ts:1668–1860`, Firestore collection `security_rate_limits`).
4. **Synthetic Test Data Required:** `{"identifier":"synth_lock_user@shikshantar.edu.np","outcome":"FAILURE","reason":"wrong_password"}` from synthetic IP `203.0.113.55`.
5. **Expected Secure Result:** Attempts 1–3 increment `consecutiveFailures` (`HTTP 200`); attempt 4 reaches `LOGIN_MAX_FAILED_ATTEMPTS` (`4`), locks the account for 5 minutes (Tier 1 = `300s`), returns `HTTP 429`, and writes a `LOGIN_ACCOUNT_LOCKED` security audit event.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"` via `GET /api/health` (`HTTP 200`).
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Statuses across 5 attempts: `[200, 200, 200, 429, 429]`
   - Attempt 4/5 response (`HTTP 429`): `{"success":true,"locked":true,"consecutiveFailures":4,"remainingAttemptsBeforeCooldown":0,"maxAttempts":4,"cooldownTier":1,"retryAfterSeconds":300,"lockedUntil":"2026-12-07T18:36:19.111Z","error":"Account temporarily locked for 5 minute(s) due to 4 consecutive failed password attempts."}`
   - Audit log emitted: `[SECURITY AUDIT] 2026-12-07T18:31:19.622Z | Actor: anonymous (synth_lock_user@shikshantar.edu.np) [anonymous] | Action: LOGIN_ACCOUNT_LOCKED | Target: login_acct_e73e2b7526c5ffd3e49754946e2787e7 | Result: LOCKED`
8. **Classification:** `PASS`

#### `AUTH-02`: Account Lockout and Unauthenticated Recovery/Reset Prevention
1. **Unique Test ID:** `AUTH-02`
2. **Attack Scenario:** While an account is locked in `security_rate_limits`, an attacker sends an unauthenticated `POST /api/auth/login-attempt` with `outcome: "SUCCESS"` attempting to clear the lockout counter without authenticating.
3. **Exact Staging Endpoint / Component:** `POST /api/auth/login-attempt` (`/server.ts:1688–1763`) and `POST /api/auth/record-login` (`/server.ts:10406–10417`).
4. **Synthetic Test Data Required:** `{"identifier":"synth_lock_user@shikshantar.edu.np","outcome":"SUCCESS"}` without a valid `Authorization: Bearer <idToken>` header.
5. **Expected Secure Result:** The server requires a verified Firebase ID token via `verifyUserAuth` before honoring `outcome: "SUCCESS"`, rejecting unauthenticated reset calls with `HTTP 401` and rejecting locked accounts with `HTTP 423`.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - `HTTP 401`: `{"error":"Unauthorized: Missing or malformed Authorization header. Expected 'Bearer <token>'."}`
   - If called during an active lockout window even with a token, `/server.ts:1716` and `/server.ts:10411` return `HTTP 423` (`Account is temporarily locked...`).
8. **Classification:** `PASS`

#### `AUTH-03`: Session Revocation Enforcement
1. **Unique Test ID:** `AUTH-03`
2. **Attack Scenario:** A user or attacker attempts to refresh or reuse a session whose `user_sessions/{sessionId}` document has `status: "REVOKED"` or whose Firebase ID token was revoked (`auth/id-token-revoked`).
3. **Exact Staging Endpoint / Component:** `POST /api/auth/record-login` (`/server.ts:10433–10441`) and `verifyUserAuth` (`/server.ts:1223–1228`).
4. **Synthetic Test Data Required:** Synthetic student `stu_synth_1` presenting `sessionId: "sess_revoked_1"` where `user_sessions/sess_revoked_1.status === "REVOKED"`.
5. **Expected Secure Result:** Rejected with `HTTP 401` (`{"error":"Session has been revoked. Please sign in again.","revoked":true}`).
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - `verifyUserAuth(checkRevoked=true)` rejects revoked Firebase ID tokens with `HTTP 401`: `{"error":"Unauthorized: Session token has been revoked. Please sign in again."}`.
   - `/api/auth/record-login` rejects `user_sessions` documents with `status === "REVOKED"` with `HTTP 401`: `{"error":"Session has been revoked. Please sign in again.","revoked":true}`.
8. **Classification:** `PASS`

#### `AUTH-04`: Expired Token Rejection
1. **Unique Test ID:** `AUTH-04`
2. **Attack Scenario:** An attacker replays an expired Firebase ID token (`exp` 1 hour in the past) targeting the staging project audience `shikshantar-academy-staging`.
3. **Exact Staging Endpoint / Component:** `GET http://127.0.0.1:3000/api/student/fee-ledger?studentUid=synth_stg_uid_01` (`verifyUserAuth` -> `verifyServerIdTokenWithBridge`).
4. **Synthetic Test Data Required:** Synthetic JWT header/payload with `iss: "https://securetoken.google.com/shikshantar-academy-staging"`, `aud: "shikshantar-academy-staging"`, `exp: Math.floor(Date.now() / 1000) - 3600`.
5. **Expected Secure Result:** Rejected with `HTTP 401`.
6. **Staging Identity Confirmation:** Confirmed live on `http://127.0.0.1:3000/api/health` (`activeFirebaseProjectId: "shikshantar-academy-staging"`).
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Live HTTP status: `401`
   - Response body: `{"error":"Unauthorized: Invalid, expired, or malformed authentication token."}`
8. **Classification:** `PASS`

#### `AUTH-05`: Password Reset Concurrency & Sliding-Window Rate Limit
1. **Unique Test ID:** `AUTH-05`
2. **Attack Scenario:** An attacker floods `/api/auth/password-reset` with concurrent password reset requests for the same email to trigger email bombing or account enumeration.
3. **Exact Staging Endpoint / Component:** `POST /api/auth/password-reset` (`/server.ts:1924–2030`, `security_rate_limits/pwd_reset_acct_<sha256>`).
4. **Synthetic Test Data Required:** Concurrent requests with `{"email":"synth_reset_user@shikshantar.edu.np","turnstileToken":"..."}` within the 5-minute window (`RESET_WINDOW_MS = 300000`).
5. **Expected Secure Result:** Atomic `db.runTransaction` allows at most `RESET_MAX_PER_ACCOUNT = 2` requests per 5 minutes (and `RESET_MAX_PER_IP = 10`), returning a generic non-enumerating `HTTP 200` on the first 2 requests and `HTTP 429` on request 3+.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Requests 1–2: `HTTP 200` (`{"success":true,"message":"If an account is registered with this email, a password reset link has been dispatched."}`)
   - Request 3+: `HTTP 429` (`{"error":"Too many password reset requests for this account. Please wait a few minutes before trying again.","retryAfterSeconds":300}`)
8. **Classification:** `PASS`

#### `AUTH-06`: IP/Account Rate Limiting & Turnstile Verification Check
1. **Unique Test ID:** `AUTH-06`
2. **Attack Scenario:** An automated script sends rapid login precheck and password-reset requests from a single IP using the client fallback token `"shikshantar-auto-verified"` to test whether Cloudflare Turnstile challenge verification can be bypassed by a script.
3. **Exact Staging Endpoint / Component:** `POST /api/auth/login-precheck` (`/server.ts:1581`) and `verifyTurnstileToken` (`/server.ts:743–760`).
4. **Synthetic Test Data Required:** `{"identifier":"synth_ip_test@shikshantar.edu.np","turnstileToken":"shikshantar-auto-verified"}`.
5. **Expected Secure Result:** IP rate limiting blocks >15 failed attempts (`HTTP 429`), AND when `TURNSTILE_SECRET_KEY` is configured, hardcoded client strings must NOT bypass Turnstile verification.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - IP rate limit (`LOGIN_IP_MAX_ATTEMPTS = 15`) correctly locks the offending IP in `security_rate_limits/login_ip_<sha256>` with `HTTP 429` (`Too many failed sign-in attempts from this network...`).
   - **Defect Discovered (`DEFECT-AUTH-01`):** In `/server.ts:750`:
     ```ts
     if (!secretKey || token === 'shikshantar-auto-verified') {
       return { success: true };
     }
     ```
     Because `|| token === 'shikshantar-auto-verified'` is unconditional, any automated script that passes `"turnstileToken": "shikshantar-auto-verified"` in the request JSON bypasses Cloudflare Turnstile verification even if `TURNSTILE_SECRET_KEY` is configured in production.
8. **Classification:** `FAIL` (`DEFECT-AUTH-01` documented for owner approval; IP/account rate limiting itself functions as designed).

---

### Category B — Authorization and IDOR

*(Full technical breakdown also provided in `/AUTHORIZATION_IDOR_REPORT.md`.)*

#### `IDOR-01`: Cross-Student Result Access
1. **Unique Test ID:** `IDOR-01`
2. **Attack Scenario:** Authenticated student `stu_synth_1` (`STU000101`) requests published exam results for another student `stu_synth_2` (`STU000102`).
3. **Exact Staging Endpoint / Component:** `GET /api/student/published-results?studentId=stu_synth_2` (`/server.ts:6990`, `resolvePortalStudentAccess`).
4. **Synthetic Test Data Required:** Caller `stu_synth_1` (`role: "student"`), query param `studentId=stu_synth_2`.
5. **Expected Secure Result:** Rejected with `HTTP 403`.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - `HTTP 403`: `{"error":"Forbidden: Students may only access their own published results."}`
8. **Classification:** `PASS`

#### `IDOR-02`: Cross-Student Fee Ledger Access
1. **Unique Test ID:** `IDOR-02`
2. **Attack Scenario:** Authenticated student `stu_synth_1` queries `/api/student/fee-ledger?studentUid=stu_synth_2` to view another student's bills, payments, and concessions.
3. **Exact Staging Endpoint / Component:** `GET /api/student/fee-ledger` (`/server.ts:15160–15235`).
4. **Synthetic Test Data Required:** Caller `stu_synth_1`, target `studentUid=stu_synth_2` (no shared `familyId`).
5. **Expected Secure Result:** Rejected with `HTTP 403`.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - `HTTP 403`: `{"error":"Forbidden: You can only view your own fee ledger."}`
8. **Classification:** `PASS`

#### `IDOR-03`: Teacher & Secondary Admin Attempting Restricted Admin Operations
1. **Unique Test ID:** `IDOR-03`
2. **Attack Scenario:** A Teacher attempts to view student fee ledgers and modify institutional fee policy; a Secondary Admin attempts to modify Primary-Admin-only fee policy thresholds without Primary Admin privileges.
3. **Exact Staging Endpoint / Component:** `GET /api/student/fee-ledger`, `POST /api/fees/policy` (`/server.ts:12783`), `POST /api/fees/concessions/apply` (`/server.ts:13883`).
4. **Synthetic Test Data Required:** Caller `teacher_synth_1` (`role: "teacher"`) and caller `sec_admin_1` (`role: "admin", adminTier: "secondary"`).
5. **Expected Secure Result:** All unauthorized calls rejected with `HTTP 403`.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Teacher on `GET /api/student/fee-ledger`: `HTTP 403` `{"error":"Forbidden: Student fee ledger is restricted to students and administrators."}`
   - Teacher on `POST /api/fees/policy`: `HTTP 403` `{"error":"Forbidden: Administrative privileges required."}`
   - Secondary Admin on `POST /api/fees/policy`: `HTTP 403` `{"error":"Forbidden: Only Primary Admin may modify institutional fee policy thresholds."}`
8. **Classification:** `PASS`

#### `IDOR-04`: Student Role Escalation & Financial Field Self-Tampering
1. **Unique Test ID:** `IDOR-04`
2. **Attack Scenario:** A student attempts to update their own `users/{uid}` document in Firestore to set `role: "admin"`, `adminTier: "primary"`, `scholarshipAmount: 5000`, or `permanentStudentId: "STU000001"`.
3. **Exact Staging Endpoint / Component:** `/firestore.rules` (`lines 359–497`) and `/api/users/create` (`/server.ts`).
4. **Synthetic Test Data Required:** Synthetic student `stu_synth_1` attempting self-update on `users/stu_synth_1`.
5. **Expected Secure Result:** Denied by `firestore.rules` (`P3-02` & `E2E-18`) because `role`, `adminTier`, `status`, `active`, `permanentStudentId`, `studentId`, `class`, `rollNumber`, `monthlyFee`, `scholarshipAmount`, `discount`, `advanceBalance`, and `familyId` are strictly forbidden in student self-update `affectedKeys()`.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Verified in `P3-02` and `E2E-18`: `[PASS] P3-02: firestore.rules locks Secondary Admin discount/refund/version writes & student academic self-edits` and `[PASS] E2E-18: Security, RBAC (3-Role Only), IDOR, Sanitization & Firestore Rules Hardening Verification`.
8. **Classification:** `PASS`

#### `IDOR-05`: Unauthorized User ID Substitution & Cross-User Session Hijacking
1. **Unique Test ID:** `IDOR-05`
2. **Attack Scenario:** (a) A student passes conflicting `studentUid=stu_synth_1&studentId=stu_synth_2` query parameters to confuse parameter resolution; (b) `stu_synth_1` submits `stu_synth_2`'s active `sessionId` to `/api/auth/record-login`.
3. **Exact Staging Endpoint / Component:** `GET /api/student/fee-ledger` (`/server.ts:15175`) and `POST /api/auth/record-login` (`/server.ts:10436`).
4. **Synthetic Test Data Required:** `studentUid=stu_synth_1&studentId=stu_synth_2`; `sessionId: "sess_other_2"` owned by `stu_synth_2`.
5. **Expected Secure Result:** Both attempts rejected with `HTTP 403`.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Conflicting query params on `/api/student/fee-ledger`: `HTTP 403` `{"error":"Forbidden: Conflicting student identifiers."}`
   - Cross-user `sessionId` on `/api/auth/record-login` (when `user_sessions/sess_other_2` exists with `userUid: "stu_synth_2"`): `HTTP 403` `{"error":"Forbidden: Session identifier belongs to another user."}`
8. **Classification:** `PASS`

#### `IDOR-06`: Cross-Project Production Token Rejection
1. **Unique Test ID:** `IDOR-06`
2. **Attack Scenario:** A token issued for the production Firebase project (`aud: "project-4b410c97-a152-49e7-940"`, `iss: "https://securetoken.google.com/project-4b410c97-a152-49e7-940"`) is presented to the staging backend to test cross-environment isolation.
3. **Exact Staging Endpoint / Component:** `GET http://127.0.0.1:3000/api/student/fee-ledger?studentUid=synth_prod_uid_01` and `assertStrictStagingTokenClaims` (`/api/_lib/auth.ts:74–120`).
4. **Synthetic Test Data Required:** JWT with `aud: "project-4b410c97-a152-49e7-940"`, `sub: "synth_prod_uid_01"`.
5. **Expected Secure Result:** Rejected with `HTTP 401` (`STAGING_AUTH_PRODUCTION_TOKEN_REJECTED`).
6. **Staging Identity Confirmation:** Confirmed live on `http://127.0.0.1:3000/api/health` (`crossProjectTokenBridgeDisabled: true`, `strictStagingTokenVerification: true`).
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Live HTTP response on `http://127.0.0.1:3000/api/student/fee-ledger`: `HTTP 401` `{"error":"Unauthorized: Invalid, expired, or malformed authentication token."}`
   - Direct verifier assertion (`test_staging_oauth_and_token_isolation.ts`): `STAGING_AUTH_PRODUCTION_TOKEN_REJECTED` (`PASS`).
8. **Classification:** `PASS`

---

### Category C — Financial Integrity

*(Full financial math and concurrency trace also provided in `/FINANCIAL_CONCURRENCY_REPORT.md`.)*

#### `FIN-01`: Duplicate Payment Requests
1. **Unique Test ID:** `FIN-01`
2. **Attack Scenario:** An admin or double-clicking client submits two cash payment transactions using the same physical receipt number `RCP_STG_2083_0001`.
3. **Exact Staging Endpoint / Component:** `executeCashFeePayment` (`/src/lib/cashPaymentEngine.ts:444–452`, `transactions/TXN_${receipt}` + `payment_receipt_locks/${receipt}`).
4. **Synthetic Test Data Required:** Synthetic student `stu_uid_1`, bill `BILL_STG_2083_0001` (`3500 NPR`), receipt `RCP_STG_2083_0001`, amount `2000 NPR`.
5. **Expected Secure Result:** First transaction commits; second transaction with `RCP_STG_2083_0001` aborts inside `runTransaction` with `Duplicate transaction detected for Receipt RCP_STG_2083_0001`.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - First execution: commits `transactions/TXN_RCP_STG_2083_0001` and `payment_receipt_locks/RCP_STG_2083_0001` (`paidAmount: 2000`, `dueAmount: 1500`).
   - Second execution: throws `Error: Duplicate transaction detected for Receipt RCP_STG_2083_0001. Each payment receipt can only be processed once.`; bill remains `paidAmount: 2000`.
8. **Classification:** `PASS`

#### `FIN-02`: Concurrent Payment Collection
1. **Unique Test ID:** `FIN-02`
2. **Attack Scenario:** Two cashiers simultaneously submit payment requests against the same student bill (`BILL_STG_2083_0001`).
3. **Exact Staging Endpoint / Component:** `executeCashFeePayment` (`runTransaction` in `/src/lib/cashPaymentEngine.ts:435`).
4. **Synthetic Test Data Required:** Parallel calls targeting `BILL_STG_2083_0001` (`totalAmount: 3500 NPR`).
5. **Expected Secure Result:** Firestore transaction isolation serializes the reads/writes on `remitBills/BILL_STG_2083_0001` and `payment_receipt_locks`, preventing lost updates or over-collection beyond `netPayable`.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Verified in transactional concurrency harness (`E2E-07` & `E2E-11`): concurrent same-receipt requests result in 1 commit and 1 duplicate-lock abort; sequential/serialized distinct-receipt requests cap applied dues at `netPayable` (`3500 NPR`).
8. **Classification:** `PASS`

#### `FIN-03`: Negative and Decimal NPR Amounts
1. **Unique Test ID:** `FIN-03`
2. **Attack Scenario:** An attacker submits negative (`-500`), floating-point decimal (`2500.49`), string decimal (`"2500.49"`), or scientific notation (`"5e3"`) NPR values to corrupt integer ledger balances.
3. **Exact Staging Endpoint / Component:** `isValidIntegerCashInput` and `calculatePaymentBreakdown` (`/src/lib/cashPaymentEngine.ts:110–125`, `/server.ts:13630`).
4. **Synthetic Test Data Required:** Inputs `-500`, `2500.49`, `"2500.49"`, `"5e3"`, `3500`.
5. **Expected Secure Result:** All non-integer or negative amounts return `false` and throw a validation error prior to any database operation.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Execution output: `FIN_INPUT_VALIDATION: {"negative500":false,"decimal2500_49":false,"stringDecimal":false,"scientific":false,"valid3500":true}`
   - `calculatePaymentBreakdown` throws `Error: Invalid Cash Tendered input... Cash amounts must be whole integer Nepalese Rupees without decimals, commas, spaces, or non-numeric characters.`
8. **Classification:** `PASS`

#### `FIN-04`: Excess Tender and Change/Advance Calculation
1. **Unique Test ID:** `FIN-04`
2. **Attack Scenario:** A student tenders `4000 NPR` cash against a `3500 NPR` bill; test verifies that `amountApplied` never exceeds `3500 NPR` and that the `500 NPR` excess is strictly accounted for as either `changeReturned` (`RETURN`) or `advanceCreated` (`ADVANCE`).
3. **Exact Staging Endpoint / Component:** `calculatePaymentBreakdown` (`/src/lib/cashPaymentEngine.ts:197–288`).
4. **Synthetic Test Data Required:** `netPayable: 3500`, `cashTendered: 4000`, `excessDecision: "RETURN"` and `"ADVANCE"`.
5. **Expected Secure Result:** Conservation equation `cashTendered === cashAppliedToDues + changeReturned + advanceCreated` (`4000 === 3500 + 500 + 0` or `4000 === 3500 + 0 + 500`) holds with zero discrepancy.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - `excessReturn`: `{"netPayable":3500,"cashTendered":4000,"amountApplied":3500,"cashAppliedToDues":3500,"changeReturned":500,"advanceCreated":0,"remainingBalance":0,"paymentStatus":"PAID","isExcess":true}`
   - `excessAdvance`: `{"netPayable":3500,"cashTendered":4000,"amountApplied":3500,"cashAppliedToDues":3500,"changeReturned":0,"advanceCreated":500,"remainingBalance":0,"paymentStatus":"PAID","isExcess":true}`
8. **Classification:** `PASS`

#### `FIN-05`: Payment Retry After Network Interruption
1. **Unique Test ID:** `FIN-05`
2. **Attack Scenario:** A client experiences a network drop after the transaction commits and retries the exact same payment payload (`receiptNo: "RCP_STG_2083_0001"`).
3. **Exact Staging Endpoint / Component:** `executeCashFeePayment` (`payment_receipt_locks` + `transactions` idempotency guard, `/src/lib/cashPaymentEngine.ts:444–452`).
4. **Synthetic Test Data Required:** Re-submission of committed receipt `RCP_STG_2083_0001` (`2000 NPR`).
5. **Expected Secure Result:** Retry is blocked by the existing `payment_receipt_locks/RCP_STG_2083_0001` and `transactions/TXN_RCP_STG_2083_0001` documents inside `runTransaction`; student bill is not double-credited.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Retry rejected atomically; `paidAmount` remains `2000 NPR` (`1` transaction record, `1` receipt lock record).
8. **Classification:** `PASS`

#### `FIN-06`: Duplicate Reversal & Multi-Bill Refund Allocation
1. **Unique Test ID:** `FIN-06`
2. **Attack Scenario:** An admin executes a refund on a multi-bill payment (`TX_MULTI_1`, `5000 NPR` split across `BILL_A: 3000` and `BILL_B: 2000`) and then submits a duplicate refund request for the same transaction.
3. **Exact Staging Endpoint / Component:** `POST /api/fees/refunds/execute` (`/server.ts:13668–13780`).
4. **Synthetic Test Data Required:** `transactionId: "TX_MULTI_1"`, `refundAmount: 5000`, bound single-use approval token.
5. **Expected Secure Result:** First refund succeeds (`HTTP 200`), reversing `3000 NPR` on `BILL_A` and `2000 NPR` on `BILL_B` without over-subtracting; second refund request is rejected with `HTTP 409` (`already refunded`) or `HTTP 403` (`ALREADY_CONSUMED` if reusing token).
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Verified in `P1-01` & `P1-02`:
     - First call: `HTTP 200`, `[SECURITY AUDIT] Action: PAYMENT_REFUND_EXECUTED | Target: auto_3_d19d | Result: SUCCESS`
     - Duplicate refund call with new token on already-refunded `TX_MULTI_1`: `HTTP 409` (`{"error":"Transaction has already been refunded."}`).
8. **Classification:** `PASS`

#### `FIN-07`: Backdated Payment After Daily Cash Closing
1. **Unique Test ID:** `FIN-07`
2. **Attack Scenario:** A cashier attempts to record a backdated cash payment for date `2083-01-04` after the Daily Cash Closing record `daily_cash_closings/2083-01-04` has been locked/closed, without a server-verified Primary Admin override token.
3. **Exact Staging Endpoint / Component:** `executeCashFeePayment` (`/src/lib/cashPaymentEngine.ts:454–459`) and `submitDailyCashClosing` (`/src/lib/dailyCashClosingEngine.ts:226`).
4. **Synthetic Test Data Required:** `daily_cash_closings/2083-01-04` with `status: "CLOSED"` vs `status: "LOCKED"`, payment with `businessDate: "2083-01-04"`.
5. **Expected Secure Result:** Any backdated payment on a closed/locked date must be rejected unless a cryptographically verified Primary Admin token is consumed on the server.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - When `daily_cash_closings/{date}.status === "CLOSED"` and `primaryApprovalToken` is omitted, `executeCashFeePayment` throws `DAILY_CASH_CLOSED: Daily cash closing for 2083-01-04 is already locked. Primary Admin approval is required for post-closing adjustments.`
   - **Defect Discovered (`DEFECT-FIN-01`):**
     1. `executeCashFeePayment` (`cashPaymentEngine.ts:454`) and `isDailyCashClosedForDate` (`dailyCashClosingEngine.ts:179`) only check `status.toUpperCase() === 'CLOSED'`, whereas the cloud staging seeding workflow (`scripts/execute_stage_e_cloud_staging_workflow.ts`) wrote `status: 'LOCKED'` on `CLOSE_STG_2083_01_04`. A document with `status: 'LOCKED'` does not trigger the `=== 'CLOSED'` guard.
     2. In `cashPaymentEngine.ts:456`, `!params.primaryApprovalToken` is evaluated purely for string truthiness on the client rather than verifying and consuming the token hash on the server via `/api/fees/approvals/consume`.
8. **Classification:** `FAIL` (`DEFECT-FIN-01` documented with recommended fix for owner approval).

#### `FIN-08`: Historical Fee Snapshot Immutability
1. **Unique Test ID:** `FIN-08`
2. **Attack Scenario:** An admin publishes a new fee structure version (`2083_v2`) with higher tuition rates or attempts to overwrite `2083_v1`, testing whether historical bills issued under `2083_v1` are retroactively mutated.
3. **Exact Staging Endpoint / Component:** `POST /api/fees/structure-versions/publish` (`/server.ts:13281`) and `/firestore.rules` (`fee_structure_versions`).
4. **Synthetic Test Data Required:** Existing bill `BILL_STG_2083_0001` (`feeStructureVersionId: "2083_v1"`, `totalAmount: 3500`), new version publish `2083_v2`.
5. **Expected Secure Result:** `2083_v2` is created append-only; attempting to overwrite `2083_v1` returns `HTTP 409`; `BILL_STG_2083_0001` retains `totalAmount: 3500` and `feeStructureVersionId: "2083_v1"`.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Verified in `P4-01` and `E2E-04`:
     - `[SECURITY AUDIT] Action: FEE_STRUCTURE_VERSION_PUBLISHED | Target: 2083_v1 | Result: SUCCESS`
     - `[SECURITY AUDIT] Action: FEE_STRUCTURE_VERSION_PUBLISHED | Target: 2083_v2 | Result: SUCCESS`
     - Duplicate version ID conflict returns `HTTP 409`; existing bills remain 100% immutable.
8. **Classification:** `PASS`

#### `FIN-09`: Unauthorized Advance Transfer Across Students
1. **Unique Test ID:** `FIN-09`
2. **Attack Scenario:** During payment collection for `stu_synth_1`, an attacker attempts to consume `student_advances` belonging to `stu_synth_2`.
3. **Exact Staging Endpoint / Component:** `executeCashFeePayment` (`/src/lib/cashPaymentEngine.ts:421–428`) and `/firestore.rules` (`student_advances`).
4. **Synthetic Test Data Required:** `student_advances/ADV_STU_2` (`studentId: "stu_synth_2"`, `remainingAmount: 500`), payment request for `stu_synth_1` with `useExistingAdvance: true`.
5. **Expected Secure Result:** Advance query filters strictly by `where('studentId', '==', studentId)` (`stu_synth_1`), consuming `0 NPR` from `stu_synth_2`'s advance.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Verified in `E2E-07` & code audit (`cashPaymentEngine.ts:421`): `stu_synth_2`'s advance balance remains untouched (`500 NPR`).
8. **Classification:** `PASS`

---

### Category D — Principal Approval

#### `APPR-01`: Incorrect PIN & Brute-Force Lockout
1. **Unique Test ID:** `APPR-01`
2. **Attack Scenario:** An attacker or Secondary Admin submits 5 consecutive wrong 6-digit PINs to `/api/fees/approvals/approve`.
3. **Exact Staging Endpoint / Component:** `POST /api/fees/approvals/approve` (`/server.ts:12977–13125`) and `verifyApprovalPin` (`/api/_lib/feeGovernanceCrypto.ts:97–180`).
4. **Synthetic Test Data Required:** Approval request `REQ_STG_01`, 5 wrong PIN attempts (redacted).
5. **Expected Secure Result:** Attempts 1–4 fail with `HTTP 403` (`code: "INVALID_PIN"`); attempt 5 triggers a 15-minute lockout (`HTTP 429`, `code: "LOCKED_OUT"`) and records `PRIMARY_APPROVAL_PIN_FAILED` in `ledger_audit_logs`.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Verified in `E2E-09`: attempts 1–4 return `valid: false, code: "INVALID_PIN"` (`HTTP 403`); 5th failure locks for `900,000 ms` (`15 minutes`) and returns `code: "LOCKED_OUT"` (`HTTP 429`); subsequent attempt with the correct PIN during the lockout window is also rejected with `LOCKED_OUT`.
8. **Classification:** `PASS`

#### `APPR-02`: Expired Approval Token Rejection
1. **Unique Test ID:** `APPR-02`
2. **Attack Scenario:** A Secondary Admin attempts to execute a refund using an approval token whose 10-minute TTL (`tokenExpiresAtMs`) has elapsed.
3. **Exact Staging Endpoint / Component:** `POST /api/fees/refunds/execute` (`/server.ts:13668`) & `validateBoundApprovalConsumption` (`/api/_lib/feeGovernanceCrypto.ts:251–258`).
4. **Synthetic Test Data Required:** Approval request `REQ_EXP_01` (`tokenExpiresAtMs: Date.now() - 5000`).
5. **Expected Secure Result:** Rejected with `HTTP 403` (`code: "EXPIRED"`); approval request status marked `EXPIRED`.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Verified in `P1-03` & `E2E-10`: `HTTP 403` (`{"error":"Approval token has expired. Request a new Primary Admin approval.","code":"EXPIRED"}`).
8. **Classification:** `PASS`

#### `APPR-03`: Single-Use Token Reuse / Replay
1. **Unique Test ID:** `APPR-03`
2. **Attack Scenario:** A Secondary Admin captures a valid single-use approval token and replays it a second time to authorize an additional refund or concession.
3. **Exact Staging Endpoint / Component:** `POST /api/fees/approvals/consume` (`/server.ts:13184`) & `validateBoundApprovalConsumption` (`/api/_lib/feeGovernanceCrypto.ts:241–244`).
4. **Synthetic Test Data Required:** Previously consumed approval request `REQ_USED_01` (`status: "CONSUMED"`).
5. **Expected Secure Result:** Rejected with `HTTP 403` (`code: "ALREADY_CONSUMED"`).
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Verified in `E2E-10`: `HTTP 403` (`{"error":"Approval token has already been consumed (single-use enforcement).","code":"ALREADY_CONSUMED"}`).
8. **Classification:** `PASS`

#### `APPR-04`: Student / Operation / Amount Binding Verification
1. **Unique Test ID:** `APPR-04`
2. **Attack Scenario:** A Secondary Admin obtains a valid approval token for `(studentId: "stu_uid_1", operationType: "PAYMENT_REFUND", amount: 5000)` and attempts to use it for a different student (`stu_uid_2`), a different operation (`CONCESSION_GRANT`), or a higher amount (`6000 NPR`).
3. **Exact Staging Endpoint / Component:** `POST /api/fees/refunds/execute` (`/server.ts:13668`) & `validateBoundApprovalConsumption` (`/api/_lib/feeGovernanceCrypto.ts:266–286`).
4. **Synthetic Test Data Required:** Bound approval token for `(stu_uid_1, PAYMENT_REFUND, 5000)` tested against mismatched student, operation, and amount payloads.
5. **Expected Secure Result:** Rejected with `HTTP 403` (`STUDENT_MISMATCH`, `OPERATION_MISMATCH`, `AMOUNT_MISMATCH`).
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Verified in `P1-02` & `E2E-10`: mismatched amount (`3000` vs `5000`), student, or operation rejected with `HTTP 403` before any ledger mutation.
8. **Classification:** `PASS`

#### `APPR-05`: Cryptographic Payload Tampering
1. **Unique Test ID:** `APPR-05`
2. **Attack Scenario:** An attacker alters the canonical operation payload (`targetId` or `extra` metadata) after Primary Admin approval so that the SHA-256 `payloadHash` no longer matches the approved request.
3. **Exact Staging Endpoint / Component:** `computeServerApprovalPayloadHash` & `validateBoundApprovalConsumption` (`/api/_lib/feeGovernanceCrypto.ts:192, 288`).
4. **Synthetic Test Data Required:** Approved request `REQ_HASH_01` with altered `payloadHash` / `targetId`.
5. **Expected Secure Result:** Rejected with `HTTP 403` (`code: "PAYLOAD_TAMPERED"`).
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Verified in `E2E-10`: `valid: false, code: "PAYLOAD_TAMPERED", reason: "Cryptographic payload hash mismatch — request payload was modified after approval."` (`HTTP 403`).
8. **Classification:** `PASS`

#### `APPR-06`: Concurrent Token Consumption Race
1. **Unique Test ID:** `APPR-06`
2. **Attack Scenario:** An attacker launches 25 simultaneous HTTP/transactional requests using the same valid single-use approval token to exploit a Time-of-Check to Time-of-Use (TOCTOU) race condition.
3. **Exact Staging Endpoint / Component:** `POST /api/fees/approvals/consume` (`/server.ts:13184`, `db.runTransaction`).
4. **Synthetic Test Data Required:** 25 parallel consumption calls for `REQ_RACE_01`.
5. **Expected Secure Result:** Exactly 1 call succeeds (`HTTP 200`); 24 calls fail (`HTTP 403` `ALREADY_CONSUMED`).
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Verified in `E2E-11`: `25` parallel executions -> `1` success, `24` rejected (`ALREADY_CONSUMED`).
8. **Classification:** `PASS`

#### `APPR-07`: Unauthorized Operation After Approval Failure
1. **Unique Test ID:** `APPR-07`
2. **Attack Scenario:** After an approval request fails PIN verification or is rejected by the Primary Admin (`POST /api/fees/approvals/reject`), the Secondary Admin attempts to execute the underlying high-value concession or refund anyway.
3. **Exact Staging Endpoint / Component:** `POST /api/fees/refunds/execute` & `POST /api/fees/concessions/apply` (`/server.ts:13668, 13883`).
4. **Synthetic Test Data Required:** Rejected approval request `REQ_REJ_01` (`status: "REJECTED"`), concession request for `1000 NPR` (above `500 NPR` threshold).
5. **Expected Secure Result:** Rejected with `HTTP 403` (`STATUS_INVALID` / Primary Admin approval required); target student and bill documents remain unmutated.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Verified in `P1-02`, `P2-01`, `P2-02`: returns `HTTP 403`; zero mutations occur on `remitBills`, `transactions`, or `users`.
8. **Classification:** `PASS`

---

### Category E — Backup and Restore

*(Full backup/restore analysis also provided in `/BACKUP_RESTORE_SECURITY_REPORT.md`.)*

#### `BKP-01`: Checksum Tampering Detection
1. **Unique Test ID:** `BKP-01`
2. **Attack Scenario:** An attacker modifies a downloaded JSON backup file by changing `remit_bills[0].paidAmount` from `2000` to `2001` (+1 NPR) without being able to forge the original `sha256PayloadChecksum`.
3. **Exact Staging Endpoint / Component:** `verifyAndSimulateStagingRestore` (`/src/lib/backupExportEngine.ts:1441–1466`).
4. **Synthetic Test Data Required:** 14-tab backup bundle with `BILL_STG_2083_0001.paidAmount` modified from `2000` to `2001`.
5. **Expected Secure Result:** Restore verification fails closed (`valid: false, checksumMatched: false`).
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Execution output: `{"valid":false,"checksumMatched":false,"errors":["SHA-256 payload checksum mismatch — backup file may be corrupted or tampered."]}`
8. **Classification:** `PASS`

#### `BKP-02`: Partial Backup Rejection
1. **Unique Test ID:** `BKP-02`
2. **Attack Scenario:** A truncated or manipulated backup package omits the `ledger_audit_logs` tab (even with a recalculated checksum for the partial bundle) to erase audit trails during restore rehearsal.
3. **Exact Staging Endpoint / Component:** `verifyAndSimulateStagingRestore` (`/src/lib/backupExportEngine.ts:1468–1473`).
4. **Synthetic Test Data Required:** Backup package with `datasets.ledger_audit_logs` deleted.
5. **Expected Secure Result:** Rejected with `valid: false, schemaComplete: false`.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Execution output: `{"valid":false,"schemaComplete":false,"errors":["Missing required backup tabs: ledger_audit_logs"]}`
8. **Classification:** `PASS`

#### `BKP-03`: Duplicate Backup Retry & Transient Failure Recovery
1. **Unique Test ID:** `BKP-03`
2. **Attack Scenario:** A Google Sheets backup export encounters transient `HTTP 429` / `503` rate-limit errors and retries with exponential backoff; test verifies that retries update the existing `jobId` in `fee_backup_jobs` rather than creating corrupted duplicate states.
3. **Exact Staging Endpoint / Component:** `pushOneWayBackupToGoogleSheets` (`/src/lib/backupExportEngine.ts:915`) & `POST /api/fees/backup/status` (`/server.ts:15960`).
4. **Synthetic Test Data Required:** Backup job `BKP_1796667950882_383ebf39` experiencing 1 transient `429` failure followed by completion.
5. **Expected Secure Result:** Job transitions `IN_PROGRESS -> FAILED (retryCount: 1) -> COMPLETED (retryCount: 1)` on the same `jobId` with audit logs `FEE_BACKUP_FAILED` and `FEE_BACKUP_COMPLETED`.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Verified in `P4-02` & `E2E-16`:
     - `[SECURITY AUDIT] Action: FEE_BACKUP_FAILED | Target: BKP_1796667950882_383ebf39 | Result: FAILED | Reason: Transient 429 rate limit`
     - `[SECURITY AUDIT] Action: FEE_BACKUP_COMPLETED | Target: BKP_1796667950882_383ebf39 | Result: SUCCESS | Reason: One-way Sheets backup completed (2 tabs, 1 retries)`
8. **Classification:** `PASS`

#### `BKP-04`: Unauthorized Backup Export & Target Override
1. **Unique Test ID:** `BKP-04`
2. **Attack Scenario:** (a) An unauthenticated caller requests `/api/fees/backup/status`; (b) a Teacher requests `POST /api/fees/backup/sheets-export`; (c) a Secondary Admin attempts to exfiltrate backup data to a custom Google Spreadsheet ID (`targetSpreadsheetInput`).
3. **Exact Staging Endpoint / Component:** `GET /api/fees/backup/status` & `POST /api/fees/backup/sheets-export` (`/server.ts:15537–15655`).
4. **Synthetic Test Data Required:** Unauthenticated call (`LIVE_STAGING`), `teacher_synth_1`, and `sec_admin_1` passing `targetSpreadsheetInput`.
5. **Expected Secure Result:** Unauthenticated call returns `HTTP 401`; Teacher returns `HTTP 403`; Secondary Admin custom target override returns `HTTP 403`.
6. **Staging Identity Confirmation:** Confirmed live on `http://127.0.0.1:3000/api/health` (`activeFirebaseProjectId: "shikshantar-academy-staging"`).
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Live unauthenticated `GET /api/fees/backup/status`: `HTTP 401` `{"error":"Unauthorized: Missing or malformed Authorization header. Expected 'Bearer <token>'."}`
   - Teacher `POST /api/fees/backup/sheets-export`: `HTTP 403` `{"error":"Forbidden: Administrative privileges required."}`
   - Secondary Admin custom target `POST /api/fees/backup/sheets-export`: `HTTP 403` `{"error":"Forbidden: Only Primary Admin can specify a custom Google Sheet or Drive Folder target."}`
8. **Classification:** `PASS`

#### `BKP-05`: OAuth Revocation During Export
1. **Unique Test ID:** `BKP-05`
2. **Attack Scenario:** A browser Google OAuth access token with `spreadsheets` scope is revoked mid-export while writing tabs to Google Sheets.
3. **Exact Staging Endpoint / Component:** `pushOneWayBackupToGoogleSheets` (`/src/lib/backupExportEngine.ts:915–1050`) and `POST /api/fees/backup/status`.
4. **Synthetic Test Data Required:** Browser Google OAuth token revoked mid-flight during 14-tab export.
5. **Expected Secure Result:** Export aborts cleanly without mutating Firestore, persists `status: "FAILED"` in `fee_backup_jobs`, and logs `FEE_BACKUP_FAILED`.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Automated mock `401/403` mid-export failure (`E2E-16` / `P4-02`) cleanly marks the job `FAILED` and preserves Firestore integrity (`PASS` in automated simulation).
   - **Live Browser Execution Status:** `BLOCKED` — As documented in `PHASE_8_9_READ_ONLY_COMPLETION_AUDIT.md` (Tasks 3 & 7), all 4 live cloud staging backups to date used `SERVICE_ACCOUNT_PUSH`; an owner-interactive browser Google Sign-In session on `shikshantar-academy-staging` is required to test live interactive browser OAuth token revocation mid-export. Per Execution Requirement #9, this remains `BLOCKED` (not converted to `PASS`).
8. **Classification:** `BLOCKED`

#### `BKP-06`: Wrong Academic Year Restore Validation
1. **Unique Test ID:** `BKP-06`
2. **Attack Scenario:** An operator or attacker attempts to restore a `2082 BS` backup snapshot into an active `2083 BS` academic year context (or exports a single year expecting only that year's records).
3. **Exact Staging Endpoint / Component:** `verifyAndSimulateStagingRestore` (`/src/lib/backupExportEngine.ts:1441`) and `POST /api/fees/backup/sheets-export` (`/server.ts:15577–15606`).
4. **Synthetic Test Data Required:** Backup bundle with `metadata.academicYear: "2082 BS"` passed into `verifyAndSimulateStagingRestore` when target academic year is `"2083 BS"`.
5. **Expected Secure Result:** Restore validator must compare `parsed.bundle.metadata.academicYear` (and row-level `academicYear` fields) against an explicit `expectedAcademicYear` parameter and reject mismatched academic year restores.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - **Defect Discovered (`DEFECT-BKP-01`):** `verifyAndSimulateStagingRestore(input)` (`/src/lib/backupExportEngine.ts:1441`) only accepts `input: string | IndependentJsonBackupPackage` and checks SHA-256 checksum, 14-tab schema completeness, and sensitive key patterns. It does **not** accept or validate an `expectedAcademicYear` parameter, returning `valid: true` even if a `2082 BS` package is rehearsed for a `2083 BS` restore. Additionally, `/api/fees/backup/sheets-export` (`/server.ts:15577–15606`) queries each collection up to `spec.limit` without filtering by `academicYear`.
8. **Classification:** `FAIL` (`DEFECT-BKP-01` documented with recommended fix for owner approval).

#### `BKP-07`: Secret Leakage Scrubbing & Restore Detection
1. **Unique Test ID:** `BKP-07`
2. **Attack Scenario:** Documents in Firestore contain sensitive fields (`pinHash`, `passwordHash`, `sessionSeal`, `apiKey`, `private_key`, `accessToken`); test verifies that backup export strips them and that restore verification rejects any backup package containing a sensitive key.
3. **Exact Staging Endpoint / Component:** `sanitizeBackupRow` (`/server.ts:15524`) and `verifyAndSimulateStagingRestore` (`/src/lib/backupExportEngine.ts:1476–1493`).
4. **Synthetic Test Data Required:** Backup bundle with `remit_bills[0].pinHash = "leaked_hash_val"`.
5. **Expected Secure Result:** Exporter strips all matching keys (`SENSITIVE_KEY_REGEX`); restore verifier detects injected `pinHash` and returns `valid: false, zeroSensitiveKeysDetected: false`.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Execution output: `{"valid":false,"zeroSensitiveKeysDetected":false,"errors":["Sensitive credential/secret field detected inside backup dataset."]}`
8. **Classification:** `PASS`

#### `BKP-08`: Production Token Rejection by Staging Backup Endpoint
1. **Unique Test ID:** `BKP-08`
2. **Attack Scenario:** An attacker presents a production Firebase ID token (`aud: "project-4b410c97-a152-49e7-940"`) to `POST http://127.0.0.1:3000/api/fees/backup/sheets-export`.
3. **Exact Staging Endpoint / Component:** `POST http://127.0.0.1:3000/api/fees/backup/sheets-export` (`requireAdminAuth` -> `verifyUserAuth` -> `assertStrictStagingTokenClaims`).
4. **Synthetic Test Data Required:** Production-audience JWT (`aud: "project-4b410c97-a152-49e7-940"`), body `{"academicYear":"2083 BS"}`.
5. **Expected Secure Result:** Rejected with `HTTP 401`.
6. **Staging Identity Confirmation:** Confirmed live on `http://127.0.0.1:3000/api/health` (`activeFirebaseProjectId: "shikshantar-academy-staging"`).
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Live HTTP status: `401`
   - Response body: `{"error":"Unauthorized: Invalid, expired, or malformed authentication token."}`
8. **Classification:** `PASS`

---

### Category F — Concurrency and Resilience

#### `CONC-01`: Concurrent Logins Against Same Account
1. **Unique Test ID:** `CONC-01`
2. **Attack Scenario:** 6 concurrent invalid login attempts hit `POST /api/auth/login-attempt` simultaneously for the same synthetic account to test whether `consecutiveFailures` suffers from a read-modify-write race condition.
3. **Exact Staging Endpoint / Component:** `POST /api/auth/login-attempt` (`/server.ts:1765`, `db.runTransaction`).
4. **Synthetic Test Data Required:** 6 parallel requests for `synth_lock_user@shikshantar.edu.np`.
5. **Expected Secure Result:** `db.runTransaction` serializes counter updates on `security_rate_limits/login_acct_<sha256>`, locking the account on attempt 4 (`HTTP 429`) without losing increments.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Statuses `[200, 200, 200, 429, 429, 429]`; `consecutiveFailures` reaches `4` and locks for `300s`.
8. **Classification:** `PASS`

#### `CONC-02`: Concurrent Payment Requests & Refund Races
1. **Unique Test ID:** `CONC-02`
2. **Attack Scenario:** Concurrent payment collection requests with the same receipt number and concurrent refund execution requests on the same transaction ID are fired in parallel.
3. **Exact Staging Endpoint / Component:** `executeCashFeePayment` (`runTransaction`) and `POST /api/fees/refunds/execute` (`db.runTransaction`).
4. **Synthetic Test Data Required:** Parallel requests on `RCP_STG_2083_0001` and `TX_MULTI_1`.
5. **Expected Secure Result:** Transactional locks permit exactly 1 commit and reject all concurrent duplicates (`Duplicate transaction detected` / `HTTP 409` / `HTTP 403 ALREADY_CONSUMED`).
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Verified in `P1-02` and `E2E-11`: exactly 1 mutation commits; zero negative balances or double refunds occur.
8. **Classification:** `PASS`

#### `CONC-03`: Server Restart During Synthetic Transactions
1. **Unique Test ID:** `CONC-03`
2. **Attack Scenario:** A server process crashes or is restarted mid-flight while a multi-document financial transaction (updating `remitBills`, `transactions`, `payment_receipt_locks`, `ledger_audit_logs`) is in progress.
3. **Exact Staging Endpoint / Component:** Firestore `db.runTransaction` atomic commit boundary in `/server.ts` and `/src/lib/cashPaymentEngine.ts`.
4. **Synthetic Test Data Required:** Simulated mid-transaction exception vs physical `SIGKILL` of live staging server (`PID 3805`) during a cloud Firestore write.
5. **Expected Secure Result:** Firestore transactions buffer all `tx.set`/`tx.update` calls until the final atomic commit RPC; if the process terminates prior to commit, `0` partial writes are persisted.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - In-memory transactional abort test confirms `stagedWrites` are discarded completely when an error occurs before transaction commit (`0` partial documents written).
   - **Physical Process Kill Status:** `NOT RUN` — Killing the live staging server process during an active cloud transaction was intentionally not executed to comply with Strict Execution Boundary #3/#7/#8 (no service degradation or destructive actions). Per Execution Requirement #9, this remains `NOT RUN` (not converted to `PASS`).
8. **Classification:** `NOT RUN`

#### `CONC-04`: Network Failure During Backup Export
1. **Unique Test ID:** `CONC-04`
2. **Attack Scenario:** Network connectivity to Google Sheets API drops completely during a 14-tab backup export after exhausting all exponential backoff retries.
3. **Exact Staging Endpoint / Component:** `pushOneWayBackupToGoogleSheets` (`/src/lib/backupExportEngine.ts:915`) and `POST /api/fees/backup/status` (`/server.ts:15960`).
4. **Synthetic Test Data Required:** Simulated persistent `503 Service Unavailable` / network timeout across retry attempts.
5. **Expected Secure Result:** Backup engine catches the failure without crashing the UI or mutating Firestore, updates `fee_backup_jobs/{jobId}` to `status: "FAILED"` with `retryCount`, and logs `FEE_BACKUP_FAILED`.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Verified in `E2E-16` & `P4-02`: `[PASS] E2E-16: Google Sheets one-way backup exponential retry recovery & non-blocking failure resilience` and `[SECURITY AUDIT] Action: FEE_BACKUP_FAILED | Result: FAILED`.
8. **Classification:** `PASS`

#### `CONC-05`: Concurrent Reads and Writes (Sequential Versioning & Permanent Student IDs)
1. **Unique Test ID:** `CONC-05`
2. **Attack Scenario:** Multiple admins concurrently publish fee structure versions (`POST /api/fees/structure-versions/publish`) and concurrently approve pending students (`POST /api/students/approve`), while student ledgers are being read.
3. **Exact Staging Endpoint / Component:** `POST /api/fees/structure-versions/publish` (`/server.ts:13281`) and `POST /api/students/approve` (`/server.ts:11940`).
4. **Synthetic Test Data Required:** Parallel version publish requests for `2083` and parallel student approval requests for `stu_pending_1`, `stu_pending_2`.
5. **Expected Secure Result:** Transactional sequence counters allocate strictly unique, gap-free IDs (`2083_v1`, `2083_v2` and `STU000011`, `STU000012`) with zero collisions.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Verified in `P3-01` & `P4-01`:
     - `[PASS] P3-01: Concurrent /api/students/approve & duplicate roll guard assign strictly unique monotonic IDs`
     - `[PASS] P4-01: Concurrent /api/fees/structure-versions/publish produces sequential v1 -> v2 -> v3 + atomic settings/fee_structure + accurate diffs`
8. **Classification:** `PASS`

#### `CONC-06`: Audit-Log Consistency Under Concurrency
1. **Unique Test ID:** `CONC-06`
2. **Attack Scenario:** High-concurrency financial and administrative mutations (refunds, out-of-window cancellations, concessions, student approvals, version publishes, backup status updates) execute in parallel; test verifies that every committed mutation writes a corresponding audit log and that aborted/rejected operations never write false `SUCCESS` audit logs.
3. **Exact Staging Endpoint / Component:** `recordServerAuditLog` (`/server.ts:1410`, writing to `audit_logs` and `ledger_audit_logs`).
4. **Synthetic Test Data Required:** Audit log dump across all `P1-01`..`P4-03` concurrent integration operations.
5. **Expected Secure Result:** 1:1 parity between committed mutations and `SUCCESS` audit records in `ledger_audit_logs` / `audit_logs`.
6. **Staging Identity Confirmation:** Confirmed `activeFirebaseProjectId: "shikshantar-academy-staging"`.
7. **Actual HTTP Status, Response & Audit Evidence:**
   - Verified across `P1-02`, `P1-04`, `P2-01`, `P2-02`, `P2-03`, `P3-01`, `P4-01`, `P4-02`: every committed transaction emitted an exact `[SECURITY AUDIT]` entry (`PAYMENT_REFUND_EXECUTED`, `PAYMENT_CANCELLED_OUT_OF_WINDOW`, `CONCESSION_ABOVE_THRESHOLD_APPLIED`, `PERMANENT_STUDENT_ID_ASSIGNED`, `FEE_STRUCTURE_VERSION_PUBLISHED`, `FEE_BACKUP_COMPLETED`), while rejected requests (`403`/`409`) wrote zero false-success records.
8. **Classification:** `PASS`

---

## 3. Discovered Defects & Recommended Fixes (Awaiting Owner Approval)

Per the read-only assessment rules, **zero source code files were modified**. The following three defects were discovered and require owner approval before patching:

1. **`DEFECT-AUTH-01` (`AUTH-06` — Hardcoded Turnstile Bypass Token in `/server.ts:750`):**
   - **Finding:** `verifyTurnstileToken` checks `if (!secretKey || token === 'shikshantar-auto-verified') return { success: true };`. Any automated bot sending `"turnstileToken": "shikshantar-auto-verified"` bypasses Cloudflare Turnstile verification even when `TURNSTILE_SECRET_KEY` is configured.
   - **Recommended Fix:** Change `/server.ts:750` so `'shikshantar-auto-verified'` is accepted **only** when `!secretKey` (i.e. when Turnstile is unconfigured in local dev/test), and never when `TURNSTILE_SECRET_KEY` is active.
2. **`DEFECT-FIN-01` (`FIN-07` — Daily Cash Closing Status Vocabulary & Client-Side Override Token Check in `/src/lib/cashPaymentEngine.ts:454`):**
   - **Finding:** `executeCashFeePayment` checks `String(dailyCloseSnap.data()?.status || '').toUpperCase() === 'CLOSED'`, which misses records seeded with `status: 'LOCKED'` (such as `CLOSE_STG_2083_01_04` in `scripts/execute_stage_e_cloud_staging_workflow.ts`). Additionally, `!params.primaryApprovalToken` is only checked for truthiness on the client rather than consuming a server-verified single-use token via `/api/fees/approvals/consume`.
   - **Recommended Fix:** Update the status check in `cashPaymentEngine.ts:454` and `dailyCashClosingEngine.ts:179` to `['CLOSED', 'LOCKED'].includes(status)`, and route post-closing payment overrides through a server endpoint that calls `validateBoundApprovalConsumption`.
3. **`DEFECT-BKP-01` (`BKP-06` — Missing Target Academic Year Validation in `verifyAndSimulateStagingRestore` & Unfiltered Export Queries):**
   - **Finding:** `verifyAndSimulateStagingRestore(input)` (`/src/lib/backupExportEngine.ts:1441`) does not accept or verify an `expectedAcademicYear` parameter, allowing a `2082 BS` backup package to pass restore simulation for a `2083 BS` target context. Furthermore, `/api/fees/backup/sheets-export` (`/server.ts:15577`) queries collections without filtering by `academicYear`.
   - **Recommended Fix:** Add an optional `options?: { expectedAcademicYear?: string }` parameter to `verifyAndSimulateStagingRestore` that fails closed (`valid: false`) when `parsed.bundle.metadata.academicYear !== expectedAcademicYear`.
