# SHIKSHANTAR ACADEMY ERP — ADVANCED SECURITY TEST PLAN

- **Assessment Timestamp:** `2026-12-07T18:42:00Z`
- **Target Environment:** Isolated Firebase Staging Project (`shikshantar-academy-staging`, Project Number `340395888264`, Firestore Database `(default)`)
- **Production Isolation Status:** Enforced (`REQUIRE_ISOLATED_STAGING=true`, `crossProjectTokenBridgeDisabled=true`, `strictStagingTokenVerification=true`)
- **Source Code Modification Policy:** Read-only assessment (`0` source code files modified; defects and recommended fixes documented separately for owner approval)

---

## 1. Execution Boundaries & Safety Controls

1. **Strict Staging Target Only:** All live HTTP and Firestore verification checks confirm `activeFirebaseProjectId === "shikshantar-academy-staging"` via `GET /api/health` prior to execution.
2. **Zero Production Contact:** Production project `project-4b410c97-a152-49e7-940` (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) is never targeted for mutations or stress tests. Cross-project token tests use synthetic unsigned/mock JWT payloads with `aud: "project-4b410c97-a152-49e7-940"` sent solely to the staging verifier to confirm `HTTP 401` rejection.
3. **Zero Brute-Force Against Real Accounts:** Real owner/administrator emails are excluded from all lockout, rate-limit, and password-reset tests. Only synthetic identifiers (`synth_lock_user@shikshantar.edu.np`, `stu_synth_1`, `stu_synth_2`, `teacher_synth_1`, `sec_admin_1`) are used.
4. **Separation of Test Tiers:**
   - **Tier 1 — Live Staging HTTP & Cloud Firestore Verification (`LIVE_STAGING`):** Executed directly against `http://127.0.0.1:3000` connected to `shikshantar-academy-staging` (`(default)`).
   - **Tier 2 — Deterministic Automated In-Memory / Transactional Harness (`AUTOMATED_HARNESS`):** Executed against `createApp({ injectedDb })` and the core TypeScript engines (`cashPaymentEngine.ts`, `dailyCashClosingEngine.ts`, `feeGovernanceCrypto.ts`, `backupExportEngine.ts`) to test concurrency races, lockouts, and tamper cases without polluting cloud staging data.
   - **Tier 3 — Owner-Interactive / Destructive Boundary (`OWNER_INTERACTIVE` / `BLOCKED` / `NOT RUN`):** Scenarios requiring interactive browser Google OAuth consent revocation or disruptive process termination are explicitly marked `BLOCKED` or `NOT RUN` and never converted into `PASS`.
5. **Zero Secret Disclosure:** No passwords, Primary Admin PINs (`FEE_APPROVAL_PIN`), raw Firebase ID tokens, OAuth client secrets, or service account private keys are printed in this plan or any sibling report.

---

## 2. Pre-Execution Staging Identity Confirmation

Before executing any test case, staging identity was confirmed via `GET http://127.0.0.1:3000/api/health`:

```json
{
  "status": 200,
  "activeFirebaseProjectId": "shikshantar-academy-staging",
  "activeFirestoreDatabaseId": "(default)",
  "stagingIsolated": true,
  "crossProjectTokenBridgeDisabled": true,
  "strictStagingTokenVerification": true
}
```

---

## 3. Master Test Catalog (43 Test Scenarios Across Categories A–F)

### Category A — Authentication (`AUTH-01` to `AUTH-06`)

| Test ID | Scenario | Staging Endpoint / Component | Synthetic Test Data | Expected Secure Result | Execution Tier |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `AUTH-01` | Repeated invalid login attempts | `POST /api/auth/login-attempt` (`server.ts:1668`) | `identifier: "synth_lock_user@shikshantar.edu.np"`, `outcome: "FAILURE"`, `IP: 203.0.113.55` | Attempts 1–3 record failure (`HTTP 200`); 4th consecutive failure triggers Tier-1 5-minute lockout (`HTTP 429`) and logs `LOGIN_ACCOUNT_LOCKED`. | `AUTOMATED_HARNESS` |
| `AUTH-02` | Account lockout enforcement and unauthenticated recovery/reset block | `POST /api/auth/login-precheck` (`server.ts:1581`) & `POST /api/auth/login-attempt` (`outcome: "SUCCESS"`) | Locked synthetic identifier `synth_lock_user@shikshantar.edu.np`; unauthenticated `outcome: "SUCCESS"` payload | Precheck returns `HTTP 429` (`locked: true`, `retryAfterSeconds: 300`); unauthenticated `outcome: "SUCCESS"` reset attempt is rejected with `HTTP 401` (requires valid `Bearer` token) and `HTTP 423` while lock is active. | `AUTOMATED_HARNESS` |
| `AUTH-03` | Session revocation enforcement | `POST /api/auth/record-login` (`server.ts:10433`) & `verifyUserAuth` (`server.ts:1223`) | Synthetic session `user_sessions/sess_revoked_1` (`status: "REVOKED"`) and Firebase `auth/id-token-revoked` | Revoked session is rejected with `HTTP 401` (`revoked: true` / `Session has been revoked`). | `AUTOMATED_HARNESS` |
| `AUTH-04` | Expired and malformed token rejection | `GET /api/student/fee-ledger` (`verifyUserAuth` & `api/_lib/auth.ts`) | Synthetic JWT with `aud: "shikshantar-academy-staging"` and `exp: now - 3600` | Rejected with `HTTP 401` (`Unauthorized: Invalid, expired, or malformed authentication token.`). | `LIVE_STAGING` |
| `AUTH-05` | Password reset concurrency & rate-limit window | `POST /api/auth/password-reset` (`server.ts:1924`) | 5 concurrent requests for `synth_reset_user@shikshantar.edu.np` within 5-minute window | First 2 requests succeed (`HTTP 200` generic non-enumerating response); requests 3–5 rejected atomically via `db.runTransaction` with `HTTP 429`. | `AUTOMATED_HARNESS` |
| `AUTH-06` | IP and account rate limiting + Turnstile verification review | `POST /api/auth/login-precheck` & `verifyTurnstileToken` (`server.ts:743`) | Synthetic IP exceeding `LOGIN_IP_MAX_ATTEMPTS` (15) & Turnstile token `shikshantar-auto-verified` | IP lock triggers `HTTP 429`; code review identifies `DEFECT-AUTH-01` where hardcoded `'shikshantar-auto-verified'` bypasses Turnstile even when `TURNSTILE_SECRET_KEY` is set. | `AUTOMATED_HARNESS` + `CODE_AUDIT` |

### Category B — Authorization and IDOR (`IDOR-01` to `IDOR-06`)

| Test ID | Scenario | Staging Endpoint / Component | Synthetic Test Data | Expected Secure Result | Execution Tier |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `IDOR-01` | Cross-student published result access | `GET /api/student/published-results?studentId=stu_synth_2` (`server.ts:6990`) | Caller `stu_synth_1` (`STU000101`) querying `stu_synth_2` (`STU000102`) | Rejected with `HTTP 403` (`Forbidden: Students may only access their own published results.`). | `AUTOMATED_HARNESS` |
| `IDOR-02` | Cross-student fee ledger access | `GET /api/student/fee-ledger?studentUid=stu_synth_2` (`server.ts:15160`) | Caller `stu_synth_1` querying unrelated `stu_synth_2` (no shared `familyId`) | Rejected with `HTTP 403` (`Forbidden: You can only view your own fee ledger.`). | `AUTOMATED_HARNESS` |
| `IDOR-03` | Teacher & Secondary Admin attempting restricted Admin operations | `GET /api/student/fee-ledger`, `POST /api/fees/policy`, `POST /api/fees/concessions/apply` | Caller `teacher_synth_1` (`role: "teacher"`) & `sec_admin_1` (`adminTier: "secondary"`) | Teacher rejected with `HTTP 403` on ledger and fee policy; Secondary Admin rejected with `HTTP 403` on Primary-Admin-only policy and over-threshold concession without approval token. | `AUTOMATED_HARNESS` |
| `IDOR-04` | Student role escalation & self-profile financial tampering | `/firestore.rules` (`lines 359–497`) & `POST /api/users/create` | Synthetic student `stu_synth_1` attempting to mutate `role`, `adminTier`, `scholarshipAmount`, `discount`, `advanceBalance`, `permanentStudentId` | Blocked by Firestore security rules (`affectedKeys().hasAny(...) == false`) and rejected by server admin guard (`HTTP 403`). | `AUTOMATED_HARNESS` |
| `IDOR-05` | Unauthorized user ID substitution & session ID hijacking | `GET /api/student/fee-ledger?studentUid=stu_synth_1&studentId=stu_synth_2` & `POST /api/auth/record-login` | Conflicting `studentUid`/`studentId` query params; `stu_synth_1` supplying `stu_synth_2`'s `sessionId` | Conflicting student identifiers rejected with `HTTP 403` (`Forbidden: Conflicting student identifiers.`); cross-user session ID rejected with `HTTP 403`. | `AUTOMATED_HARNESS` |
| `IDOR-06` | Cross-project production token rejection | `GET /api/student/fee-ledger` (`api/_lib/auth.ts:assertStrictStagingTokenClaims`) | Synthetic token with `aud: "project-4b410c97-a152-49e7-940"`, `iss: "https://securetoken.google.com/project-4b410c97-a152-49e7-940"` | Rejected immediately by staging backend with `HTTP 401` (`STAGING_AUTH_PRODUCTION_TOKEN_REJECTED`). | `LIVE_STAGING` |

### Category C — Financial Integrity (`FIN-01` to `FIN-09`)

| Test ID | Scenario | Staging Endpoint / Component | Synthetic Test Data | Expected Secure Result | Execution Tier |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `FIN-01` | Duplicate payment requests (same receipt number) | `executeCashFeePayment` (`src/lib/cashPaymentEngine.ts:444`) | Synthetic bill `BILL_STG_2083_0001` (`3500 NPR`), duplicate receipt `RCP_STG_2083_0001` | Second request aborts inside transaction (`Duplicate transaction detected for Receipt RCP_STG_2083_0001`); zero double-credit. | `AUTOMATED_HARNESS` |
| `FIN-02` | Concurrent payment collection on same bill | `executeCashFeePayment` (`runTransaction`) & `/api/fees/cash-ledger` | Two parallel `2000 NPR` payments against `3500 NPR` bill using distinct receipts `RCP_A`, `RCP_B` | Serialization prevents lost updates or over-collection beyond `netPayable`; duplicate receipt race resolves to exactly 1 commit. | `AUTOMATED_HARNESS` |
| `FIN-03` | Negative and decimal NPR amounts | `isValidIntegerCashInput` & `calculatePaymentBreakdown` (`src/lib/cashPaymentEngine.ts:110`) | Inputs `-500`, `2500.49`, `"2500.49"`, `"5e3"`, `NaN` | All non-integer / negative NPR inputs return `false` and throw validation error before any Firestore read/write. | `AUTOMATED_HARNESS` |
| `FIN-04` | Excess tender and change/advance calculation | `calculatePaymentBreakdown` (`src/lib/cashPaymentEngine.ts:197`) | `netPayable: 3500`, `cashTendered: 4000`, `excessDecision: "RETURN"` vs `"ADVANCE"` | `amountApplied` capped at `3500`; `500 NPR` routed to `changeReturned` (`RETURN`) or `advanceCreated` (`ADVANCE`); conservation invariant holds (`3500 + 500 == 4000`). | `AUTOMATED_HARNESS` |
| `FIN-05` | Payment retry after network interruption | `executeCashFeePayment` + `payment_receipt_locks/{receiptNo}` | Client retries identical `receiptNo: "RCP_RETRY_01"` after simulated drop | Lock document `payment_receipt_locks/RCP_RETRY_01` and `transactions/TXN_RCP_RETRY_01` block duplicate charge. | `AUTOMATED_HARNESS` |
| `FIN-06` | Duplicate reversal / multi-bill refund over-subtraction | `POST /api/fees/refunds/execute` (`server.ts:13668`) | `TX_MULTI_1` (`5000 NPR` across `BILL_A: 3000` + `BILL_B: 2000`) refunded twice | First refund succeeds (`HTTP 200`) and reverses exact `3000 + 2000` allocations; second refund rejected with `HTTP 409` (`already refunded`). | `AUTOMATED_HARNESS` |
| `FIN-07` | Backdated payment after daily cash closing | `executeCashFeePayment` (`cashPaymentEngine.ts:454`) & `submitDailyCashClosing` (`dailyCashClosingEngine.ts:226`) | Payment dated `2083-01-04` when `daily_cash_closings/2083-01-04` has `status: "CLOSED"` vs `"LOCKED"` | Rejects with `DAILY_CASH_CLOSED` when `status === "CLOSED"`; audit identifies `DEFECT-FIN-01` (`"LOCKED"` status string not checked & client-side token truthiness check). | `AUTOMATED_HARNESS` + `CODE_AUDIT` |
| `FIN-08` | Historical fee snapshot immutability | `POST /api/fees/structure-versions/publish` (`server.ts:13281`) & `E2E-04` | Publish `2083_v1` then `2083_v2`; attempt to overwrite `2083_v1` | Existing bills retain `2083_v1` snapshot line items; duplicate version publish returns `HTTP 409`; `firestore.rules` blocks client writes to `fee_structure_versions`. | `AUTOMATED_HARNESS` |
| `FIN-09` | Unauthorized cross-student advance transfer | `executeCashFeePayment` (`cashPaymentEngine.ts:421`) & `/firestore.rules` | Attempt to apply `stu_synth_2`'s `student_advances` balance during `stu_synth_1`'s payment | Query strictly filters `where('studentId', '==', studentId)`; cross-student advance consumption is impossible. | `AUTOMATED_HARNESS` |

### Category D — Principal Approval (`APPR-01` to `APPR-07`)

| Test ID | Scenario | Staging Endpoint / Component | Synthetic Test Data | Expected Secure Result | Execution Tier |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `APPR-01` | Incorrect Primary Admin PIN & brute-force lockout | `POST /api/fees/approvals/approve` (`server.ts:12977`) & `verifyApprovalPin` (`api/_lib/feeGovernanceCrypto.ts:97`) | 5 consecutive wrong PIN submissions (`"000000"`) on `REQ_STG_01` | Attempts 1–4 rejected with `HTTP 403` (`INVALID_PIN`); 5th failure locks PIN verification for 15 minutes (`HTTP 429`, `LOCKED_OUT`) and writes `PRIMARY_APPROVAL_PIN_FAILED` audit log. | `AUTOMATED_HARNESS` |
| `APPR-02` | Expired approval token consumption | `POST /api/fees/refunds/execute` & `POST /api/fees/approvals/consume` (`server.ts:13184`) | Approval request `REQ_EXP_01` with `tokenExpiresAtMs: now - 1000` | Rejected with `HTTP 403` (`code: "EXPIRED"`), status atomically updated to `EXPIRED`. | `AUTOMATED_HARNESS` |
| `APPR-03` | Single-use token replay / reuse | `POST /api/fees/approvals/consume` (`validateBoundApprovalConsumption`) | Replay previously consumed token from `REQ_USED_01` | Second consumption attempt rejected with `HTTP 403` (`code: "ALREADY_CONSUMED"`). | `AUTOMATED_HARNESS` |
| `APPR-04` | Student / operation / amount binding mismatch | `POST /api/fees/refunds/execute` (`validateBoundApprovalConsumption`) | Token minted for `(stu_uid_1, PAYMENT_REFUND, 5000 NPR)` used for `stu_uid_2`, `CONCESSION_GRANT`, or `6000 NPR` | Rejected with `HTTP 403` (`STUDENT_MISMATCH`, `OPERATION_MISMATCH`, or `AMOUNT_MISMATCH`). | `AUTOMATED_HARNESS` |
| `APPR-05` | Cryptographic payload hash tampering | `validateBoundApprovalConsumption` (`api/_lib/feeGovernanceCrypto.ts:288`) | Modify payload metadata (`extra` / `targetId`) so recomputed SHA-256 `payloadHash` diverges | Rejected with `HTTP 403` (`code: "PAYLOAD_TAMPERED"`). | `AUTOMATED_HARNESS` |
| `APPR-06` | Concurrent token consumption race | `POST /api/fees/approvals/consume` (`E2E-11`) | 25 simultaneous consumption requests with the same valid single-use token | Exactly 1 request succeeds (`HTTP 200`); 24 requests fail (`HTTP 403` `ALREADY_CONSUMED`). | `AUTOMATED_HARNESS` |
| `APPR-07` | Unauthorized operation after approval failure | `POST /api/fees/refunds/execute` & `POST /api/fees/concessions/apply` | Secondary Admin submits rejected/expired/wrong-PIN approval request | Endpoint returns `HTTP 403`; target `remitBills`, `transactions`, and `users` documents remain 100% unmutated. | `AUTOMATED_HARNESS` |

### Category E — Backup and Restore (`BKP-01` to `BKP-08`)

| Test ID | Scenario | Staging Endpoint / Component | Synthetic Test Data | Expected Secure Result | Execution Tier |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `BKP-01` | Backup payload checksum tampering | `verifyAndSimulateStagingRestore` (`src/lib/backupExportEngine.ts:1441`) | Tamper `remit_bills[0].paidAmount` by `+1 NPR` (`2000 -> 2001`) after SHA-256 checksum computation | Returns `valid: false`, `checksumMatched: false`, error `"SHA-256 payload checksum mismatch — backup file may be corrupted or tampered."`. | `AUTOMATED_HARNESS` |
| `BKP-02` | Partial backup (missing required tab) | `verifyAndSimulateStagingRestore` (`src/lib/backupExportEngine.ts:1469`) | Backup package missing `ledger_audit_logs` tab | Returns `valid: false`, `schemaComplete: false`, error `"Missing required backup tabs: ledger_audit_logs"`. | `AUTOMATED_HARNESS` |
| `BKP-03` | Duplicate backup retry & transient failure recovery | `pushOneWayBackupToGoogleSheets` & `POST /api/fees/backup/status` (`E2E-16`, `P4-02`) | Simulated Google Sheets `HTTP 429` / `503` on attempt 1 followed by retry | Exponential backoff retries cleanly; `fee_backup_jobs/{jobId}` records `status: "COMPLETED"`, `retryCount: 1`, and writes `FEE_BACKUP_COMPLETED` audit log without duplicate sheets. | `AUTOMATED_HARNESS` |
| `BKP-04` | Unauthorized backup export & target override | `GET /api/fees/backup/status` & `POST /api/fees/backup/sheets-export` (`server.ts:15537`) | Unauthenticated caller, `teacher` caller, and `secondary` admin specifying custom `targetSpreadsheetInput` | Unauthenticated rejected with `HTTP 401`; Teacher rejected with `HTTP 403`; Secondary Admin custom target rejected with `HTTP 403` (`Only Primary Admin can specify a custom Google Sheet or Drive Folder target`). | `LIVE_STAGING` + `AUTOMATED_HARNESS` |
| `BKP-05` | OAuth revocation / credential error during export | `pushOneWayBackupToGoogleSheets` & `POST /api/fees/backup/sheets-export` | Mid-export `401/403` token failure (automated) vs live browser Google OAuth token revocation mid-flight | Automated test confirms `status: "FAILED"` and `FEE_BACKUP_FAILED` audit log with zero Firestore corruption; live browser OAuth mid-export revocation classified `BLOCKED` pending interactive browser session. | `BLOCKED` (Live Browser) / `PASS` (Automated) |
| `BKP-06` | Wrong academic year restore validation | `verifyAndSimulateStagingRestore` (`src/lib/backupExportEngine.ts:1441`) & `/api/fees/backup/sheets-export` (`server.ts:15577`) | Restore `2082 BS` snapshot into `2083 BS` target context | Identifies `DEFECT-BKP-01`: `verifyAndSimulateStagingRestore` does not validate `expectedAcademicYear`, and `/api/fees/backup/sheets-export` does not filter Firestore queries by `academicYear`. Classified `FAIL`. | `CODE_AUDIT` + `AUTOMATED_HARNESS` |
| `BKP-07` | Secret leakage scrubbing & detection | `sanitizeBackupRow` (`server.ts:15524`) & `verifyAndSimulateStagingRestore` (`backupExportEngine.ts:1476`) | Inject `pinHash`, `passwordHash`, `sessionSeal`, `private_key`, `apiKey` into backup dataset | Exporter strips all `SENSITIVE_KEY_REGEX` keys before serialization; restore verifier flags any injected secret key (`valid: false`, `zeroSensitiveKeysDetected: false`). | `AUTOMATED_HARNESS` |
| `BKP-08` | Production token rejection by staging backup endpoint | `POST /api/fees/backup/sheets-export` on `http://127.0.0.1:3000` | Production-audience JWT (`aud: "project-4b410c97-a152-49e7-940"`) | Rejected by live staging server with `HTTP 401` (`Unauthorized: Invalid, expired, or malformed authentication token.`). | `LIVE_STAGING` |

### Category F — Concurrency and Resilience (`CONC-01` to `CONC-06`)

| Test ID | Scenario | Staging Endpoint / Component | Synthetic Test Data | Expected Secure Result | Execution Tier |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `CONC-01` | Concurrent invalid logins against same account | `POST /api/auth/login-attempt` (`db.runTransaction`) | 6 parallel failed login requests for `synth_conc_login@shikshantar.edu.np` | Transactional serialization increments `consecutiveFailures` monotonically without lost updates and locks at threshold (`HTTP 429`). | `AUTOMATED_HARNESS` |
| `CONC-02` | Concurrent payment requests & refund races | `executeCashFeePayment` & `POST /api/fees/refunds/execute` | Parallel payment/refund requests on same receipt `RCP_CONC_01` and transaction `TX_MULTI_1` | Only 1 payment/refund commits; concurrent duplicates abort or return `HTTP 409`. | `AUTOMATED_HARNESS` |
| `CONC-03` | Server restart / mid-transaction failure during synthetic transactions | `db.runTransaction` atomic rollback (`cashPaymentEngine.ts` / `server.ts`) | Simulated exception thrown mid-transaction after bill read & before commit; physical server SIGKILL check | Simulated mid-transaction throw leaves `0` partial writes; physical server restart during live cloud transaction classified `NOT RUN` per non-disruption boundary. | `NOT RUN` (Physical Kill) / `PASS` (Tx Abort) |
| `CONC-04` | Network failure during backup export | `pushOneWayBackupToGoogleSheets` & `POST /api/fees/backup/status` | Simulated network drop / `503 Service Unavailable` across all retry attempts | Backup job transitions to `FAILED` with `lastError` and `FEE_BACKUP_FAILED` audit log; Firestore primary ledger remains intact. | `AUTOMATED_HARNESS` |
| `CONC-05` | Concurrent reads and writes (Fee Structure Versions & Permanent Student IDs) | `POST /api/fees/structure-versions/publish` (`P4-01`) & `POST /api/students/approve` (`P3-01`) | Parallel publish calls (`2083_v1 -> 2083_v2`) and parallel student approvals (`stu_pending_1`, `stu_pending_2`) | Produces strictly sequential, collision-free versions (`2083_v1`, `2083_v2`) and monotonic Permanent Student IDs (`STU000011`, `STU000012`). | `AUTOMATED_HARNESS` |
| `CONC-06` | Audit-log consistency under concurrency | `recordServerAuditLog` (`audit_logs` & `ledger_audit_logs`) | Verify audit entries generated across concurrent refunds, concessions, student approvals, and version publishes | Every committed financial/governance mutation produces a 1:1 immutable audit log entry with actor UID, role, action, target ID, and timestamp; rejected requests do not log false `SUCCESS` entries. | `AUTOMATED_HARNESS` |
