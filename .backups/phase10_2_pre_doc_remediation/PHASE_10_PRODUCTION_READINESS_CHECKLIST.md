# SHIKSHANTAR ACADEMY ERP — PHASE 10 PRODUCTION READINESS CHECKLIST

**Document Date:** `2026-12-09T22:02:00-08:00`  
**Current Environment Status:** Staging (`shikshantar-academy-staging`) Verified | Production (`project-4b410c97-a152-49e7-940` / `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) **NOT YET DEPLOYED**  
**Important Notice:** Passing staging verification does **not** automatically qualify production as ready. Every production gate below marked **`[PENDING PRODUCTION VERIFICATION — REQUIRES OWNER AUTHORIZATION]`** must be completed and signed off by the Academy Owner before production cutover.

---

## 1. Pre-Cutover Backups & Export Integrity

| Gate ID | Checklist Item | Staging Status | Production Status | Required Verification Evidence |
|---|---|---|---|---|
| **BKP-01** | Execute full 15-tab Google Sheets + JSON snapshot backup of the active database prior to any Rules or code deployment | **VERIFIED IN STAGING** | **`[PENDING PRODUCTION VERIFICATION — REQUIRES OWNER AUTHORIZATION]`** | Verified 15-tab Google Sheets snapshot (`Summary_Metadata` + 14 data tabs) and downloadable JSON bundle with canonical SHA-256 checksum. |
| **BKP-02** | Verify backup secret-leak guard (`scanObjectForSecrets` / `containsSensitiveKeysDeep`) confirms zero private keys, PIN hashes, or raw tokens in backup payload | **VERIFIED IN STAGING** (`SIM-11` in `test_phase8_9_final_remediation.ts`) | **`[PENDING PRODUCTION VERIFICATION]`** | `secretScanPassed: true` in `backup_export_jobs` record. |
| **BKP-03** | Capture pre-deployment snapshot of current production `firestore.rules` and active production Ruleset ID on `project-4b410c97-a152-49e7-940` (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) | **VERIFIED IN STAGING** (Baseline `946e7475d41a731bbd69799c58fe8f4b664e0165e62efc0d9a1d5685ba3074c1` saved) | **`[PENDING PRODUCTION VERIFICATION — REQUIRES OWNER AUTHORIZATION]`** | Saved production baseline rules file and recorded Ruleset UUID for instant rollback. |

---

## 2. Restore Rehearsal & Data Conservation

| Gate ID | Checklist Item | Staging Status | Production Status | Required Verification Evidence |
|---|---|---|---|---|
| **RST-01** | Execute non-destructive Restore Rehearsal (`POST /api/fees/backup/restore-rehearsal-audit`) against the pre-cutover production backup bundle inside an isolated rehearsal context | **VERIFIED IN STAGING** (`SIM-8`–`SIM-11` in `test_phase8_9_final_remediation.ts`) | **`[PENDING PRODUCTION VERIFICATION — REQUIRES OWNER AUTHORIZATION]`** | `backup_restore_rehearsals` document with `status: 'PASSED'`, `checksumVerified: true`, and `academicYearConsistent: true`. |
| **RST-02** | Verify cross-year contamination block (`2082` BS backup rejected when target academic year is `2083` BS) and 1-byte tamper SHA-256 rejection | **VERIFIED IN STAGING** | **VERIFIED BY CODE (`server.ts` / `backupExportEngine.ts`)** | Automated test proof (`SIM-9`, `SIM-10`, `SIM-11`). |

---

## 3. Authentication, Environment Isolation & Server Admin SDK IAM

| Gate ID | Checklist Item | Staging Status | Production Status | Required Verification Evidence |
|---|---|---|---|---|
| **AUTH-01** | Verify production environment variables explicitly target `FIREBASE_PROJECT_ID="project-4b410c97-a152-49e7-940"` and the named database `FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` (plus `VITE_FIREBASE_PROJECT_ID` and `VITE_FIREBASE_DATABASE_ID`), with `REQUIRE_ISOLATED_STAGING` unset/`false` | **VERIFIED FOR STAGING** (`shikshantar-academy-staging` / `(default)`) | **`[PENDING PRODUCTION VERIFICATION — REQUIRES OWNER AUTHORIZATION]`** | Check `/api/health` and server startup log confirming project and database binding. |
| **AUTH-02** | Verify production `FIREBASE_SERVICE_ACCOUNT_KEY` belongs to `project-4b410c97-a152-49e7-940` and has IAM permissions (`roles/datastore.user`, `roles/firebaseauth.admin`) to read/write `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` via `firebase-admin` **before** locking down Client-SDK writes | **VERIFIED IN STAGING** | **`[CRITICAL BLOCKER UNTIL VERIFIED IN PRODUCTION — REQUIRES OWNER AUTHORIZATION]`** | Server-side Admin SDK health probe must succeed against `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` prior to deploying Step 8B `firestore.rules`. |
| **AUTH-03** | Verify cross-project OAuth token bridge (`ALLOW_CROSS_PROJECT_TOKEN_BRIDGE`) is unset/`false` and rejected in `NODE_ENV=production` | **VERIFIED IN STAGING** (`P10-T13`, `test_staging_oauth_and_token_isolation.ts` `7/7 PASS`) | **VERIFIED BY CODE (`api/_lib/auth.ts`)** | Staging token rejected against production project and vice versa. |
| **AUTH-04** | Verify CORS (`isAllowedOriginUrl`), Turnstile hostname (`isAuthorizedTurnstileHostname`), and payment return origin (`sanitizeReturnOrigin`) allow only official production domains (`https://shikshantaracademy.edu.np`, `https://www.shikshantaracademy.edu.np`) and authorized app URLs | **VERIFIED IN STAGING** (`P10-T12`, `S8A-08`) | **`[PENDING PRODUCTION DOMAIN SMOKE CHECK]`** | Live `OPTIONS`/`POST` check from production domain. |

---

## 4. Primary Admin Approval-Token & OTP Security

| Gate ID | Checklist Item | Staging Status | Production Status | Required Verification Evidence |
|---|---|---|---|---|
| **APR-01** | Verify Primary Admin 6-digit approval PIN is enrolled in `settings/primary_approval_security` (hashed via `scryptSync` with 16-byte salt) and unreadable/unwritable by all Client SDKs | **VERIFIED IN STAGING** (`P10-T01`, `test_phase10_step8b_live_staging_probes.ts`) | **`[PENDING PRODUCTION VERIFICATION — REQUIRES OWNER AUTHORIZATION]`** | Primary Admin status check (`GET /api/security/primary-approval/status`) returns `configured: true` in production. |
| **APR-02** | Verify email OTP delivery (`RESEND_API_KEY` / `SMTP_FROM="securityalerts@shikshantaracademy.edu.np"`) delivers 6-digit OTPs exclusively to the Primary Admin email (`BOOTSTRAP_OWNER_EMAIL`) | **VERIFIED IN STAGING** | **`[PENDING PRODUCTION LIVE EMAIL DELIVERY CHECK]`** | End-to-end OTP email receipt test in production. |
| **APR-03** | Verify single-use 5-binding token consumption (`operationType`, `studentId`, `targetId`, `amount`, `payloadHash`) across all sensitive financial endpoints (`DAILY_CLOSING_VARIANCE`, `POST_CLOSING_PAYMENT`, `DISCOUNT_OVERRIDE`, `PETTY_CASH_ABOVE_THRESHOLD`, `BILL_VOID_REVERSAL`, `REFUND_EXECUTION`, `FEE_STRUCTURE_CHANGE`, `FEE_ITEM_EDIT`, `EXCESS_REQUEST_DECISION`) | **VERIFIED IN STAGING** (`16/16` in `test_phase10_security_remediation.ts`, `112/112` in Steps 1–8A) | **`[PENDING PRODUCTION SMOKE CHECK]`** | Token replay returns `403 ALREADY_CONSUMED`. |

---

## 5. Cash-Only Workflows & Financial Invariants

| Gate ID | Checklist Item | Staging Status | Production Status | Required Verification Evidence |
|---|---|---|---|---|
| **FIN-01** | Whole-integer NPR validation enforced across all endpoints (rejecting negative, zero, decimal/fractional amounts with `400 INVALID_WHOLE_NPR_INTEGER`) | **VERIFIED IN STAGING** (`Sim #4, #5, #6`) | **VERIFIED BY CODE (`server.ts`)** | Automated and smoke test confirmation. |
| **FIN-02** | Single-student (`POST /api/fees/payments/execute-cash`) and family consolidated (`POST /api/fees/payments/execute-family-cash`) cash settlements enforce `payment_intents` idempotency, `payment_receipt_locks`, live `studentFees` lookup, and `student_advances` balance caps | **VERIFIED IN STAGING** (`13/13` Step 2, `17/17` Step 4, `P10-T05`, `P10-T06`) | **`[PENDING PRODUCTION SMOKE CHECK]`** | Post-deployment verification without leaving synthetic records in production. |
| **FIN-03** | Cash ledger endpoints (`/api/fees/cash-ledger/save`, `/update`, `/cancel`) enforce closed-day locks (`409 DAY_ALREADY_CLOSED`), open-day `pettyCashReviewThreshold` (`403 PETTY_CASH_APPROVAL_REQUIRED`), system-entry immutability (`403 SYSTEM_ENTRY_IMMUTABLE`), and non-negative live cash balance (`400 INSUFFICIENT_CASH_BALANCE`) | **VERIFIED IN STAGING** (`15/15` Step 3, `P10-T07`, `P10-T08`) | **`[PENDING PRODUCTION SMOKE CHECK]`** | Read-only / dry-run boundary checks in production. |
| **FIN-04** | Daily cash closing (`POST /api/fees/daily-closing/submit`) derives expected closing cash and variance exclusively on the server and locks closed BS days (`status: 'CLOSED'`, `isLocked: true`) | **VERIFIED IN STAGING** (`15/15` Step 1, `P10-T02`–`P10-T04`) | **`[PENDING PRODUCTION SMOKE CHECK]`** | Verified on first production daily cash closing. |
| **FIN-05** | Remit bill voiding (`POST /api/fees/remit-bills/void`) and refund execution (`POST /api/fees/refunds/execute`) enforce closed-day locks, refund ceiling recomputation (`transactions` + `student_advances` - `refund_records`), and atomic `cash_ledger` reversal | **VERIFIED IN STAGING** (`16/16` Step 5, `16/16` Step 6, `P10-T09`, `P10-T10`) | **`[PENDING PRODUCTION SMOKE CHECK]`** | Verified via server endpoint guards. |

---

## 6. Access Controls, Firestore Rules Lockdown & Audit Integrity

| Gate ID | Checklist Item | Staging Status | Production Status | Required Verification Evidence |
|---|---|---|---|---|
| **ACL-01** | Deploy exact verified `firestore.rules` (`SHA-256: 1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`) to production database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` on `project-4b410c97-a152-49e7-940` | **DEPLOYED & VERIFIED IN STAGING** (Ruleset `0c414f00-7bf1-4c07-ba14-29107794b5e2`, `518/518` emulator + `365/365` live probes) | **`[NOT DEPLOYED — REQUIRES EXPLICIT OWNER AUTHORIZATION]`** | Active production Ruleset SHA-256 matches `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`. |
| **ACL-02** | Verify composite indexes in `firestore.indexes.json` are deployed and in `READY` state on production database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` | **VERIFIED IN STAGING** | **`[PENDING PRODUCTION VERIFICATION — REQUIRES OWNER AUTHORIZATION]`** | `firebase firestore:indexes` shows all required indexes built. |
| **ACL-03** | Verify financial `audit_logs`, `ledger_audit_logs`, and `primary_approval_audit_logs` are append-only via Server Admin SDK and reject forged financial Client-SDK writes (`isNonFinancialAuditLog`) | **VERIFIED IN STAGING** (`P10-T01`, Group 6 in `test_phase10_step8b_firestore_rules.ts`) | **`[PENDING PRODUCTION RULES DEPLOYMENT]`** | Client-SDK financial audit log create returns `PERMISSION_DENIED`. |

---

## 7. Production Smoke Tests, Rollback Readiness & Post-Deployment Monitoring

| Gate ID | Checklist Item | Staging Status | Production Status | Required Verification Evidence |
|---|---|---|---|---|
| **SMK-01** | Execute non-mutating production smoke tests after deployment: (1) `/api/health`, (2) unauthenticated `/api/fees/*` rejection (`401`), (3) Teacher/Student RBAC rejection (`403`), (4) Secondary Admin unapproved structure publish rejection (`403 PRIMARY_APPROVAL_REQUIRED`), (5) Client-SDK direct write rejection (`PERMISSION_DENIED`) | **VERIFIED IN STAGING** | **`[PENDING PRODUCTION CUTOVER]`** | All 5 non-mutating production smoke checks pass with `0` synthetic financial documents created in production. |
| **ROL-01** | Maintain tested 1-command Firestore Rules rollback (`firebase deploy --only firestore:rules` from pre-cutover production rules snapshot) and application deployment rollback | **VERIFIED IN STAGING** | **`[PENDING PRODUCTION BASELINE CAPTURE]`** | Pre-cutover production Ruleset ID and baseline `firestore.rules` archived. |
| **MON-01** | Monitor first 48 hours post-cutover: (1) unexpected `500` or `PERMISSION_DENIED` errors on `/api/fees/*`, (2) `primary_approval_audit_logs` lockout/rejection spikes, (3) end-of-day `daily_cash_closings` zero-variance reconciliation, and (4) scheduled 15-tab Google Sheets backup completion | **N/A (Post-Cutover)** | **`[PENDING POST-DEPLOYMENT MONITORING]`** | Daily sign-off log for first 2 business days after production launch. |
