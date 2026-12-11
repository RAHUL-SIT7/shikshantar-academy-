# Shikshantar Academy — Phase 10 Final Production Readiness Audit (Read-Only)

- **Document ID:** `PHASE_10_FINAL_PRODUCTION_READINESS_AUDIT`
- **Audit Mode:** Strictly Read-Only Independent Pre-Production Audit
- **Audit Date:** 2026-12-10
- **Staging Firebase Project:** `shikshantar-academy-staging` (Database: `(default)`)
- **Production Firebase Project:** `project-4b410c97-a152-49e7-940` (Named Database: `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`)
- **Verified Local & Staging `firestore.rules` SHA-256:** `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`
- **Executive Verdict:** **`NOT READY — BLOCKERS REMAIN`**

---

## 1. Executive Verdict

**Final Readiness Decision:** **`NOT READY — BLOCKERS REMAIN`**

Although the Phase 10 server-side financial security controls, 22-collection zero-client-write `firestore.rules` lockdown (`1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`), strict origin/JWT boundary guards, and 18 staging regression suites (`1,092 PASS`, `0 FAIL`, `6 BLOCKED` legacy Client-SDK tests, `0 UNTESTED`) are verified in the codebase and in staging (`shikshantar-academy-staging`), an independent line-by-line audit of the repository and the three final sign-off documents (`PHASE_10_FINAL_ACCEPTANCE_REPORT.md`, `PHASE_10_PRODUCTION_READINESS_CHECKLIST.md`, `PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md`) identified **4 `FAIL` findings**, **2 `BLOCKED` operational gates**, and **2 `NOT VERIFIED` production prerequisites** that must be resolved before production deployment can be approved:

1. **`FAIL-01` (Unsafe Runbook Rollback Command in `PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md:122–129, 214–216`):** Step C2 instructs the operator to archive the "current" ruleset by copying the local workspace `firestore.rules` (`cp firestore.rules .backups/production_pre_phase10_cutover/firestore.rules.phase10_candidate`), which is *already* the new Phase 10 Step 8B hardened ruleset (`1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`), rather than exporting the live pre-cutover production ruleset from `projects/project-4b410c97-a152-49e7-940/releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`. Phase G (`L215`) then tells the operator to roll back by redeploying the file saved in Step C2, which would redeploy the new Phase 10 rules instead of rolling back.
2. **`FAIL-02` (Non-Existent Smoke-Test Endpoint Path in `PHASE_10_PRODUCTION_READINESS_CHECKLIST.md:43` and `PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md:202`):** Both documents instruct operators to verify Primary Admin approval configuration in production by calling `GET /api/security/primary-approval/status`. Direct route inspection of `/server.ts` confirms no route `/api/security/primary-approval/*` exists (`404 Not Found`); the actual endpoint in `/server.ts:12964` is **`GET /api/fees/primary-pin/status`**.
3. **`FAIL-03` (CLI Named Database Deployment Omission in `/firebase.json:1–5` & `PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md:157–179`):** `/firebase.json` defines `"firestore": { "rules": "firestore.rules", "indexes": "firestore.indexes.json" }` without a `"database"` field. Executing `firebase deploy --only firestore:rules --project project-4b410c97-a152-49e7-940` without first binding `"database": "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` in `firebase.json` (or using AI Studio's `deploy_firebase` / Rules Release REST API) deploys to `(default)` instead of the active named production database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`. Furthermore, Phase E omits deploying `firestore.indexes.json` (`--only firestore:indexes`) to the named production database.
4. **`FAIL-04` (Acceptance Report Narrative & Identifier Discrepancies vs. Actual `/firestore.rules` & `/server.ts` in `PHASE_10_FINAL_ACCEPTANCE_REPORT.md:38–50, 134`):** Section 2 and Section 6.4 of `PHASE_10_FINAL_ACCEPTANCE_REPORT.md` reference non-existent rule helpers and collection/operation names (`isNonFinancialDocumentSequenceId`, `isNonFinancialAuditLog`, `primary_approval_otps`, `primary_approval_sessions`, `student_advance_ledger`, `BILL_VOID_REVERSAL`, `FEE_STRUCTURE_CHANGE`), whereas the actual verified `/firestore.rules` (`L826–948`) and `/server.ts` (`L12964–13342`) enforce `audit_logs` (`allow create, update, delete: if false;`), `document_sequences` (`['SEQ_STUDENT', 'SEQ_TEACHER', 'SEQ_ADMIN']`, `^SEQ_ENR_[0-9]{4}$`, `^RCP_[0-9]{4}$`), `settings/primary_approval_security`, `fee_approval_requests`, `student_advances`, `BILL_VOID`, and `FEE_STRUCTURE_UPDATE`. In addition, `/server.ts` contains a duplicate registration block for the 6 Step 7 financial routes (`lines 19985–21924` duplicated at `lines 22208–24133`).
5. **`BLOCKED-01` (Production Server Admin SDK Credentials & Named Database Environment Variable Binding):** Because Step 8B Rules deny all client writes to 22 financial collections (`allow create, update, delete: if false;`), 100% of financial mutations in production depend on `server.ts` running with valid `FIREBASE_SERVICE_ACCOUNT_KEY` credentials for `project-4b410c97-a152-49e7-940` AND `FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` explicitly set (because `/server.ts:286` defaults `firestoreDatabaseId` to `'(default)'` whenever `explicitEnvProjectId` is present unless `FIREBASE_DATABASE_ID` is also set).
6. **`BLOCKED-02` (Pre-Cutover Production 15-Tab Backup Export, Restore Rehearsal & Full-Database PITR Snapshot):** No pre-cutover backup or restore rehearsal has been executed against the live production named database (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`). Moreover, `/src/lib/backupExportEngine.ts:4` is explicitly a one-way export (`ONE_WAY_FIRESTORE_TO_BACKUP`) and `/server.ts:25691` (`POST /api/fees/backup/restore-rehearsal-audit`) validates backup payload integrity in memory rather than performing a database restore write; therefore, a GCP `gcloud firestore export` snapshot of `--database=ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` is required prior to cutover.
7. **`NOT-VERIFIED-01` (Production Primary Admin 6-Digit Approval PIN Enrollment in `settings/primary_approval_security`):** Not yet verified in the live production database (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`).
8. **`NOT-VERIFIED-02` (Production Composite Indexes State on Named Database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`):** Not yet verified in the live production database (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`).

### Audit Status Summary Counts

| Classification | Count | Meaning |
| :--- | :---: | :--- |
| **`PASS`** | **28** | Verified directly from repository source code, configuration files, cryptographic hashes, and executed test outputs. |
| **`FAIL`** | **4** | Verified discrepancy, broken command/endpoint in final sign-off docs, or unsafe CLI deployment/rollback instruction. |
| **`BLOCKED`** | **2** | Mandatory pre-cutover operational/environment gate not yet executed on live production (`project-4b410c97-a152-49e7-940`). |
| **`NOT VERIFIED`** | **2** | Live production database state that cannot be verified in a read-only workspace audit without production runtime inspection. |
| **Total Audited Requirements** | **36** | Complete coverage across Document Review + Audit Areas A, B, C, D, and E. |

---

## 2. Scope, Execution Rules, and Limitations

### 2.1 Strict Read-Only Audit Compliance
In strict compliance with the Phase 10 Final Production Readiness Audit instructions:
- **Zero Application Code Modified:** `/server.ts`, `/api/**`, and `/src/**` were inspected read-only and were not modified.
- **Zero Firestore Rules Modified:** `/firestore.rules` was verified at its exact Step 8B SHA-256 hash (`1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`) and was not modified.
- **Zero Firebase Configuration Modified:** `/.firebaserc`, `/firebase.json`, `/firebase-applet-config.json`, `/firebase-applet-config.staging.json`, and `/firestore.indexes.json` were not modified.
- **Zero Sign-Off Documents Modified:** `/PHASE_10_FINAL_ACCEPTANCE_REPORT.md`, `/PHASE_10_PRODUCTION_READINESS_CHECKLIST.md`, and `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` were inspected read-only and were not modified.
- **Zero Staging or Production Mutations:** No Firebase deployment, CLI mutation, or live production read/write operation was executed.

### 2.2 Scope Limitations
- Live production runtime environment variables (e.g., whether `FIREBASE_SERVICE_ACCOUNT_KEY` and `FIREBASE_DATABASE_ID` are configured in the production hosting environment) and live production Firestore documents inside `project-4b410c97-a152-49e7-940` / `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` cannot be probed without live production credentials and authorization. Where live production state has not been inspected, items are explicitly marked `BLOCKED` or `NOT VERIFIED`.

---

## 3. Evidence Reviewed

| Artifact / File Path | SHA-256 / Line Range Inspected | Verification Purpose |
| :--- | :--- | :--- |
| `/PHASE_10_FINAL_ACCEPTANCE_REPORT.md` | `ad8d15a8e62b3197f924ef3a278a4da089ca858a882054c67484f554480850b8` (`L1–169`) | Cross-checked finding tables, Rules descriptions, test matrix (`1,092 PASS`, `6 BLOCKED`), and staging Ruleset ID (`0c414f00-7bf1-4c07-ba14-29107794b5e2`). |
| `/PHASE_10_PRODUCTION_READINESS_CHECKLIST.md` | `31c450eb87700400832aaef43eba4aca84fb6f346d23469448305bf1c22e8858` (`L1–145`) | Cross-checked all 10 pre-deployment gates (`BKP`, `AUTH`, `APR`, `FIN`, `AUD`, `RUL`, `SMK`, `RBK`, `MON`, `OWN`) against actual server endpoints and config. |
| `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` | `206dca3ad92dd1a0d175217e512d1ebeffa92798869aa026a19723f5d25156df` (`L1–233`) | Audited Phases A–G commands, project/database IDs, pre-deployment archival commands, deployment steps, smoke test endpoints, and rollback procedures. |
| `/firestore.rules` | `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454` (`L1–996`) | Verified all 22 locked financial collections, `settings/{docId}` restrictions, `audit_logs` lockdown, `document_sequences` whitelist, and helper functions. |
| `/.backups/phase10_step8b_baseline/firestore.rules` | `946e7475d41a731bbd69799c58fe8f4b664e0165e62efc0d9a1d5685ba3074c1` | Verified pre-Step-8B baseline Rules snapshot exists locally. |
| `/.firebaserc` | `L1–8` | Verified `default` (`project-4b410c97-a152-49e7-940`), `production` (`project-4b410c97-a152-49e7-940`), and `staging` (`shikshantar-academy-staging`) aliases. |
| `/firebase.json` | `L1–6` | Inspected Firestore rules/indexes configuration (`"rules": "firestore.rules"`, `"indexes": "firestore.indexes.json"`). |
| `/firebase-applet-config.json` | `L1–10` | Verified production client config: `projectId: "project-4b410c97-a152-49e7-940"`, `firestoreDatabaseId: "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"`. |
| `/firebase-applet-config.staging.json` | `L1–10` | Verified staging client config: `projectId: "shikshantar-academy-staging"`, `firestoreDatabaseId: "(default)"`. |
| `/src/firebase.ts` | `L1–255` | Audited client/staging config selection, `resolvedProjectId`, `resolvedDatabaseId`, and `PROJECT_MISMATCH` fail-closed guard (`L72–115`). |
| `/api/_lib/auth.ts` | `L1–320` | Audited `isAllowedOriginUrl`, `isAuthorizedTurnstileHostname`, `verifyTokenOnly`, `verifyRequestAuth`, and removal of cross-project JWT bridge fallbacks. |
| `/api/_lib/feeGovernanceCrypto.ts` | `L1–180` | Audited `hashPrimaryPin`, `verifyPrimaryPin`, `generateSingleUseApprovalToken`, `hashApprovalToken`, and `computeServerApprovalPayloadHash`. |
| `/server.ts` | `L1–400`, `L8195–8275`, `L12950–15950`, `L19980–20040`, `L22200–22260`, `L25170–25750` | Audited Admin SDK initialization (`L263–337`), approval PIN/token endpoints (`L12964–13342`), all 16 financial mutation endpoints, and 15-tab backup/rehearsal endpoints (`L25170–25750`). |
| `/src/lib/backupExportEngine.ts` | `L1–320` | Audited 15-tab schema (`BACKUP_TAB_NAMES`), `ONE_WAY_FIRESTORE_TO_BACKUP` policy, SHA-256 checksums, and `verifyBackupRestoreRehearsal`. |
| `/tests/fee/test_phase10_security_remediation.ts` | `L1–1733` | Verified `P10-T01` through `P10-T16` (`16/16 PASSED`) covering all 12 original findings, `NEW-01`–`NEW-06`, and Step 8A/8B. |
| `/tests/fee/test_phase10_step8b_firestore_rules.ts` | `L1–250` | Verified `518/518` emulator assertions and `365/365` staging live probe assertions. |

---

## 4. Review of the Three Final Phase 10 Documents

| ID | Document & Section | Status | Findings & Verification Evidence |
| :--- | :--- | :---: | :--- |
| **DOC-01** | `PHASE_10_FINAL_ACCEPTANCE_REPORT.md` — Regression counts, 6 BLOCKED legacy tests, staging hash & Ruleset ID | **`PASS`** | Accurately reports `1,092 PASS`, `0 FAIL`, `6 BLOCKED`, `0 UNTESTED` across the 18 regression suites, explains each of the 6 BLOCKED Client-SDK tests and its server-side replacement without relabeling them as `PASS`, and records staging Rules SHA-256 `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454` and Ruleset ID `0c414f00-7bf1-4c07-ba14-29107794b5e2`. |
| **DOC-02** | `PHASE_10_FINAL_ACCEPTANCE_REPORT.md` — Section 2 & Section 6.4 technical identifiers vs. actual `/firestore.rules` & `/server.ts` | **`FAIL`** (`FAIL-04`) | Section 2 (`L38–50`) and Section 6.4 (`L134`) cite outdated specification identifiers (`isNonFinancialDocumentSequenceId`, `isNonFinancialAuditLog`, `primary_approval_otps`, `primary_approval_sessions`, `student_advance_ledger`, `BILL_VOID_REVERSAL`, `FEE_STRUCTURE_CHANGE`) that do not match the actual deployed `/firestore.rules` (`L826–948`) and `/server.ts` (`L12964–13342`). See Section 6 (`FAIL-04`) for exact line mapping. |
| **DOC-03** | `PHASE_10_PRODUCTION_READINESS_CHECKLIST.md` — Completeness of pre-deployment domains & Gate `APR-01` smoke-test endpoint | **`FAIL`** (`FAIL-02`) | Covers all 10 required operational domains (`BKP`, `AUTH`, `APR`, `FIN`, `AUD`, `RUL`, `SMK`, `RBK`, `MON`, `OWN`), **but Gate `APR-01` (`L43`) specifies `GET /api/security/primary-approval/status`**, which does not exist in `/server.ts` (`404 Not Found`). The actual endpoint in `/server.ts:12964` is `GET /api/fees/primary-pin/status`. |
| **DOC-04** | `PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` — Step C2 pre-cutover Rules archival, Phase E CLI deployment, Phase F Step 3 smoke test, and Phase G rollback | **`FAIL`** (`FAIL-01`, `FAIL-02`, `FAIL-03`) | Contains three actionable defects: (1) Step C2 (`L122–129`) copies local `firestore.rules` (which is already the new Phase 10 ruleset) instead of exporting the active production ruleset, rendering Phase G (`L215`) rollback ineffective (`FAIL-01`); (2) Phase F Step 3 (`L202`) calls non-existent `GET /api/security/primary-approval/status` (`FAIL-02`); (3) Phase E (`L157–179`) uses `firebase deploy --only firestore:rules` without showing the required `"database": "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` binding in `/firebase.json` and omits `firestore:indexes` (`FAIL-03`). |

---

## 5. Requirement-by-Requirement Audit Matrix (Areas A–E)

### Area A — Firebase Identity and Isolation

| Req ID | Audit Requirement | Status | Verification Evidence |
| :--- | :--- | :---: | :--- |
| **A-01** | Production project ID is `project-4b410c97-a152-49e7-940` | **`PASS`** | Verified in `/.firebaserc:3–4` (`"default": "project-4b410c97-a152-49e7-940"`, `"production": "project-4b410c97-a152-49e7-940"`) and `/firebase-applet-config.json:2` (`"projectId": "project-4b410c97-a152-49e7-940"`). |
| **A-02** | Production Firestore database ID is `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` | **`PASS`** | Verified in `/firebase-applet-config.json:5` (`"firestoreDatabaseId": "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"`). |
| **A-03** | Staging project `shikshantar-academy-staging` (`(default)`) is strictly isolated from production | **`PASS`** | Verified in `/.firebaserc:5` (`"staging": "shikshantar-academy-staging"`), `/firebase-applet-config.staging.json:2,5`, and `/src/firebase.ts:10–35` (`isStagingMode` only activates when `VITE_FIREBASE_ENV === 'staging'`). |
| **A-04** | Client and server fail-closed on project/database mismatch (`PROJECT_MISMATCH`) and cross-project JWT bridges are removed | **`PASS`** | Verified in `/src/firebase.ts:86–113` (throws `[Firebase] CRITICAL PROJECT_MISMATCH` if `VITE_FIREBASE_PROJECT_ID` or `VITE_FIREBASE_DATABASE_ID` diverges from the active config file), `/api/_lib/auth.ts:169–196` (`verifyTokenOnly` verifies tokens exclusively via `admin.auth().verifyIdToken` against the active project), and `/tests/fee/test_phase10_security_remediation.ts:1450–1461` (`P10-T12` confirms `applet-oauth-jwt-verifier` and `server-applet-oauth-jwt-verifier` are absent). |
| **A-05** | Server Admin SDK in production binds to `project-4b410c97-a152-49e7-940` and named database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` | **`BLOCKED`** (`BLOCKED-01`) | `/server.ts:268–288` resolves `explicitEnvProjectId` from `FIREBASE_PROJECT_ID` / `FIREBASE_SERVICE_ACCOUNT_KEY` and sets `firestoreDatabaseId = explicitEnvDbId || (explicitEnvProjectId ? '(default)' : fileConfig.firestoreDatabaseId || '(default)')`. **Critical subtlety:** If `FIREBASE_SERVICE_ACCOUNT_KEY` is provided in production without also setting `FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"`, `explicitEnvProjectId` is truthy and `server.ts:286` silently falls back to `'(default)'` instead of `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`! Furthermore, live production `FIREBASE_SERVICE_ACCOUNT_KEY` provisioning has not been verified in this read-only audit. |

### Area B — Financial Security

| Req ID | Audit Requirement | Status | Verification Evidence |
| :--- | :--- | :---: | :--- |
| **B-01** | Primary Admin 6-digit PIN / approval workflow & single-use 5-binding token enforcement (`operationType`, `studentId`, `targetId`, `amount`, `payloadHash`) | **`PASS`** | Verified in `/api/_lib/feeGovernanceCrypto.ts:1–180`, `/server.ts:12964–13342` (`GET /api/fees/primary-pin/status`, `POST /api/fees/primary-pin/set`, `POST /api/fees/approvals/{request,list,approve,reject,consume}`), and `verifyAndConsumeBoundApprovalTokenTx` (`/server.ts:13350–13525`), which enforces scrypt PIN hashing, 5-attempt lockout, 15-minute expiry, SHA-256 token hashing, 5-field payload binding, and atomic single-use transaction consumption (`P10-T05`, `P10-T06`, `P10-T07`, `P10-T11`). |
| **B-02** | Production Primary Admin 6-digit PIN is enrolled in `settings/primary_approval_security` on `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` | **`NOT VERIFIED`** (`NOT-VERIFIED-01`) | Cannot be verified in a read-only workspace audit without querying live production (`GET /api/fees/primary-pin/status` on `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`). Until enrolled by the Primary Admin in production, Secondary Admin override requests cannot be approved. |
| **B-03** | Secondary Admin restrictions & petty-cash threshold enforcement (`NPR 5,000`) | **`PASS`** | Verified in `/server.ts:14408–14925`: Secondary Admin is restricted on `POST /api/fees/cash-ledger/save`, `/update`, and `/cancel`. Open-day expenses `> NPR 5,000` (or updates raising an expense `> NPR 5,000`) require a bound `PETTY_CASH_ABOVE_THRESHOLD` token (`P10-T07`, `P10-T08`). |
| **B-04** | Closed-day cash lock enforcement across payments, family payments, cash ledger save/update/cancel, and refunds | **`PASS`** | Verified in `/server.ts:13880–14120` (`/payments/execute-cash`), `L14408–14925` (`/cash-ledger/{save,update,cancel}`), `L15538–15615` (`/refunds/execute`), and `L19985–20420` (`/payments/execute-family-cash`). When `daily_cash_closings/{dateBS}` is locked (`status === 'CLOSED'` or `isLocked === true`), mutations without a valid bound token fail with HTTP `403 DAILY_CASH_CLOSED` (`P10-T06`, `P10-T08`, `P10-T10`, `P10-T13`). |
| **B-05** | Refund closed-day guard & elimination of client `allowClosedDayPost` bypass (`P2-API-08` & `NEW-03`) | **`PASS`** | Verified in `/server.ts:15538–15605` (`POST /api/fees/refunds/execute`): client-supplied `allowClosedDayPost` is ignored; closed-day refunds require a Primary Admin or a bound `POST_CLOSING_PAYMENT` approval token (`P10-T10`). |
| **B-06** | Server-authoritative `studentFees` balance lookup & excess cash handling (`ADVANCE` vs. `RETURN`) | **`PASS`** | Verified in `/server.ts:13820–14390` (`POST /api/fees/payments/execute-cash`): tampered client `student.fees` arrays are ignored in favor of transactional `studentFees` reads; excess cash with `RETURN` writes `refund_records` (`type: 'EXCESS_CASH_RETURN'`, `status: 'RETURNED_TO_GUARDIAN'`) + `cash_ledger` outflow (`P10-T03`), and `ADVANCE` creates/consumes FIFO `student_advances` + `advance_ledger_events` (`P10-T04`). |
| **B-07** | Server-authoritative family consolidated cash payment (`NEW-01`) | **`PASS`** | Verified in `/server.ts:19985–20420` (`POST /api/fees/payments/execute-family-cash`) and `/src/lib/feePaymentEngine.ts:756`: executes multi-child allocation, receipt sequencing, `cash_ledger`, and excess `RETURN`/`ADVANCE` inside a single server Firestore transaction (`P10-T13`). |
| **B-08** | Server-authoritative unpaid remit bill voiding, paid-bill rejection (`409 BILL_HAS_PAYMENTS`), and atomic `billing_month_locks` release (`NEW-02`) | **`PASS`** | Verified in `/server.ts:20425–20710` (`POST /api/fees/remit-bills/void`): rejects bills with `paidAmount > 0` (`409 BILL_HAS_PAYMENTS`), requires Primary Admin or a bound `BILL_VOID` token for Secondary Admin, and atomically marks `remitBills`, `studentFees`, and `billing_month_locks` as `'void'` (`P10-T14`). |
| **B-09** | Fee structure version publish (`P2-API-07`) & policy save (`NEW-05`) authorization + HTML sanitization | **`PASS`** | Verified in `/server.ts:15125–15390` (`POST /api/fees/structure-versions/publish`) and `L21680–21924` (`POST /api/fees/structure-policy/save`): requires Primary Admin or a bound `FEE_STRUCTURE_UPDATE` token (with `structurePayloadHash` binding on version publish), enforces sequential version locking via `fee_structure_publish_locks`, and sanitizes `scholarshipPolicy` HTML (`P10-T09`, `P10-T15`). |
| **B-10** | Server-authoritative physical register posting queue status endpoint (`Step 8A`) & financial field tamper rejection | **`PASS`** | Verified in `/server.ts:21930–22205` (`POST /api/fees/physical-register/posting-status`): rejects payloads containing financial keys (`paidAmount`, `totalFee`, `dueAmount`, `amount`, etc.) with `400 UNAUTHORIZED_FINANCIAL_FIELD`, enforces monotonic transitions via `physical_posting_locks`, and updates only `physicalPostingStatus` metadata (`P10-T16`). |

### Area C — Firestore Rules

| Req ID | Audit Requirement | Status | Verification Evidence |
| :--- | :--- | :---: | :--- |
| **C-01** | Local `firestore.rules` SHA-256 matches verified Step 8B hash `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454` | **`PASS`** | Verified directly via `sha256sum firestore.rules` (`1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`) and `P10-T01`. |
| **C-02** | Zero client writes (`allow create, update, delete: if false;` or `allow read, write: if false;`) on all 22 financial & lock collections | **`PASS`** | Verified by direct line inspection of `/firestore.rules:542–947`: `studentFees` (`L542`), `remitBills` (`L551`), `transactions` (`L560`), `cash_ledger` (`L569`), `fee_ledger_events` (`L827`), `billing_month_locks` (`L833`), `payment_idempotency_locks` (`L838`), `receipt_number_locks` (`L843`), `student_advances` (`L848`), `advance_ledger_events` (`L853`), `daily_cash_closings` (`L858`), `refund_records` (`L863`), `cancellation_records` (`L868`), `concession_approvals` (`L873`), `fee_structure_versions` (`L878`), `fee_control_policies` (`L883`), `fee_approval_requests` (`L888`), `financial_audit_logs` (`L895`), `audit_logs` (`L902`), `backup_export_runs` (`L924`), `physical_posting_locks` (`L935`, `allow read, write: if false;`), and `fee_structure_publish_locks` (`L943`, `allow read, write: if false;`). |
| **C-03** | Financial `settings/{docId}` documents (`primary_approval_security`, `fee_structure`, `fee_policy`, `fee_control_policy`) block direct client writes | **`PASS`** | Verified in `/firestore.rules:592–597`: `allow read: if docId != "primary_approval_security" && isSignedIn(); allow write: if !(docId in ["primary_approval_security", "fee_structure", "fee_policy", "fee_control_policy"]) && isAdmin();`. |
| **C-04** | `audit_logs` and `financial_audit_logs` block direct client creation, mutation, and deletion | **`PASS`** | Verified in `/firestore.rules:895–905`: both `financial_audit_logs/{logId}` and `audit_logs/{logId}` enforce `allow read: if isAdmin(); allow create, update, delete: if false;`. All client audit logging is routed through `POST /api/audit/log` (`/server.ts:8197` and `/src/lib/auditLogger.ts:288`). |
| **C-05** | `document_sequences/{sequenceId}` restricts client writes to non-financial sequence IDs | **`PASS`** | Verified in `/firestore.rules:907–915`: client `create, update` is restricted to `isAdmin() && (sequenceId in ['SEQ_STUDENT', 'SEQ_TEACHER', 'SEQ_ADMIN'] || sequenceId.matches('^SEQ_ENR_[0-9]{4}$') || sequenceId.matches('^RCP_[0-9]{4}$'))`, and `allow delete: if false;`. (Note: while `^RCP_[0-9]{4}$` is used by legacy receipt counter reservation in `documentNumberingEngine.ts`, actual payment/receipt creation in `transactions`, `receipt_number_locks`, and `remitBills` is 100% locked against client writes.) |
| **C-06** | Non-financial collections (`users`, `students`, `teachers`, `notices`, `attendance`, `teacher_attendance`, `homework`, `homework_submissions`, `exams`, `results`, `results_secure`, `study_materials`, `events`, `timetables`, `houses`, `house_points`, `SubstitutionRecords`) remain functional | **`PASS`** | Verified in `/firestore.rules:503–994` and confirmed by `518/518` emulator assertions and `365/365` live staging probes in `/tests/fee/test_phase10_step8b_firestore_rules.ts`. |

### Area D — Backup and Recovery

| Req ID | Audit Requirement | Status | Verification Evidence |
| :--- | :--- | :---: | :--- |
| **D-01** | 15-tab backup export schema (`BACKUP_METADATA` + 14 sheets) and per-tab SHA-256 checksum engine | **`PASS`** | Verified in `/src/lib/backupExportEngine.ts:11–48` and `/server.ts:25178–25685` (`POST /api/fees/backup/run-export`, `GET /api/fees/backup/status`, `POST /api/fees/backup/sync-google-sheet`). Generates all 15 tabs with per-tab and global SHA-256 checksums (`test_phase8_backup_restore_audit.ts`: `86/86 PASS`). |
| **D-02** | Restore rehearsal validation endpoint (`POST /api/fees/backup/restore-rehearsal-audit`) | **`PASS`** | Verified in `/server.ts:25691–25735` and `/src/lib/backupExportEngine.ts:245–315`: validates presence of all 15 tabs, recalculates per-tab SHA-256 checksums against `BACKUP_METADATA`, verifies BS academic year consistency, and persists a `BACKUP_RESTORE_REHEARSAL` audit log. |
| **D-03** | Pre-cutover production 15-tab backup export, restore rehearsal, and full-database GCP Firestore export on `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` | **`BLOCKED`** (`BLOCKED-02`) | Not yet executed against live production (`project-4b410c97-a152-49e7-940` / `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`). Furthermore, because `/src/lib/backupExportEngine.ts:4` is explicitly a **one-way export** (`ONE_WAY_FIRESTORE_TO_BACKUP`) and does not include automated restore-write routines or non-fee collections (`exams`, `results`, `results_secure`, `salary_structures`, `salary_records`, lock collections), the operator MUST also take a native GCP Firestore export (`gcloud firestore export gs://<bucket> --database="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22" --project="project-4b410c97-a152-49e7-940"`) before cutover. |

### Area E — Application and Deployment

| Req ID | Audit Requirement | Status | Verification Evidence |
| :--- | :--- | :---: | :--- |
| **E-01** | Production build (`vite build`) and TypeScript check (`tsc --noEmit`) pass with zero errors | **`PASS`** | Verified via `compile_applet` (`vite build` succeeded) and `lint_applet` (`tsc --noEmit` succeeded with 0 errors). |
| **E-02** | Strict CORS origin and Turnstile hostname allowlists block third-party `.run.app` and `.vercel.app` tenants | **`PASS`** | Verified in `/api/_lib/auth.ts:10–67` (`isAllowedOriginUrl` and `isAuthorizedTurnstileHostname` allow only `^ais-(dev|pre)-[a-z0-9-]+-[a-z0-9-]+\.[a-z0-9-]+\.run\.app$`, `shikshantar-erp.vercel.app`, `shikshantaracademy.edu.np`, `www.shikshantaracademy.edu.np`, and localhost in dev) and tested in `P10-T12`. |
| **E-03** | Step 9 regression suite completeness (`1,092 PASS`, `0 FAIL`, `6 BLOCKED`, `0 UNTESTED`) | **`PASS`** | Verified across all 18 regression suites (`1,092 PASS`), including `tests/fee/test_phase10_security_remediation.ts` (`16/16 PASS` across `P10-T01`–`P10-T16`). All 6 `BLOCKED` legacy Client-SDK tests are truthfully classified as `BLOCKED` and mapped to passing server-side tests. |
| **E-04** | Production composite indexes (`firestore.indexes.json`) verified on named database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` | **`NOT VERIFIED`** (`NOT-VERIFIED-02`) | `/firestore.indexes.json` defines 15 composite indexes (`results`, `homework_submissions`, `attendance`, `SubstitutionRecords`, `audit_logs`, `transactions`, `remitBills`, `studentFees`, `cash_ledger`, `homework`), but their deployment state on the named production database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` has not been verified because production was untouched. |
| **E-05** | Deployment architecture consistency (`server.ts` Express runtime vs. `/vercel.json` + `/api/index.ts` stub) | **`PASS` (with operational note)** | `/server.ts` is the full-stack Express entry point (`"start": "node server.ts"` / `"dev": "tsx server.ts"` in `package.json`). Note that `/vercel.json` routes `/api/(.*)` to `/api/index.ts`, which only mounts `/api/admin/*` and `/api/auth/*` and returns `501` (`endpoint_not_migrated`) for `/api/fees/*`. Therefore, production hosting MUST run the full-stack Node/Express server (`server.ts`, e.g., via AI Studio Cloud Run publish), NOT the Vercel serverless stub `/api/index.ts`. |
| **E-06** | Duplicate Step 7 Express route definitions in `/server.ts` | **`PASS` (non-blocking code hygiene note)** | Inspection of `/server.ts` revealed that the 6 Step 7 endpoints (`/api/fees/payments/execute-family-cash`, `/api/fees/remit-bills/void`, `/api/fees/remit-bills/generate`, `/api/fees/student-fees/override`, `/api/fees/structure-policy/save`, `/api/fees/physical-register/posting-status`) are registered at `lines 19985–21924` and duplicated verbatim at `lines 22208–24133`. Because Express matches the first registered handler and both blocks are identical, runtime behavior is unaffected (`P10-T13`–`P10-T16` pass), though the duplicate block can be cleaned up in a future code-hygiene pass. |

---

## 6. Detailed Specification of All `FAIL`, `BLOCKED`, and `NOT VERIFIED` Items

For every item marked `FAIL`, `BLOCKED`, or `NOT VERIFIED`, the five mandatory audit fields are documented below:

### `FAIL-01` — Unsafe Pre-Cutover Rules Archival & Ineffective Rollback Command in Deployment Runbook
1. **Exact Issue:** In `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md`, Step C2 (`lines 122–129`) instructs the operator to archive the current production ruleset by running:
   ```bash
   cp firestore.rules .backups/production_pre_phase10_cutover/firestore.rules.phase10_candidate
   ```
   Because local `firestore.rules` in the workspace is *already* the new Phase 10 Step 8B hardened ruleset (`SHA-256: 1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`), Step C2 does not archive the currently active production ruleset on `project-4b410c97-a152-49e7-940` (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`). Worse, Phase G (`lines 214–216`, "Procedure 1: Immediate Firestore Rules Rollback") instructs the operator to roll back by redeploying the file archived in Step C2, which would redeploy the *new* Phase 10 ruleset rather than restoring the prior production ruleset.
2. **Why It Matters:** If a critical incident occurs during production cutover (for example, if server Admin SDK credentials fail after Step 8B Rules are deployed), executing Phase G Procedure 1 verbatim will fail to roll back the Firestore Rules.
3. **Evidence Needed:** Updated Step C2 and Phase G instructions in `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` that (a) query and save the live production release (`GET https://firebaserules.googleapis.com/v1/projects/project-4b410c97-a152-49e7-940/releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) and its `rulesetName` before deployment, and (b) roll back either by patching the release back to that recorded `rulesetName` or by deploying `/.backups/phase10_step8b_baseline/firestore.rules` (`SHA-256: 946e7475d41a731bbd69799c58fe8f4b664e0165e62efc0d9a1d5685ba3074c1`).
4. **Safest Next Action:** Update Step C2 and Phase G in `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` to record the live production `rulesetName` from `projects/project-4b410c97-a152-49e7-940/releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` and reference `/.backups/phase10_step8b_baseline/firestore.rules` (`946e7475d41a731bbd69799c58fe8f4b664e0165e62efc0d9a1d5685ba3074c1`) as the fallback baseline file.
5. **Action Category:** Documentation / Operational Runbook Correction (and Owner Approval).

---

### `FAIL-02` — Non-Existent Smoke-Test Endpoint Path `GET /api/security/primary-approval/status` in Checklist & Runbook
1. **Exact Issue:** `/PHASE_10_PRODUCTION_READINESS_CHECKLIST.md` (Gate `APR-01`, `line 43`) and `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` (Phase F Step 3, `line 202`) instruct the operator to verify Primary Admin approval PIN enrollment by calling `GET /api/security/primary-approval/status`. Direct inspection of `/server.ts` confirms that no route `/api/security/primary-approval/*` exists anywhere in the codebase; the actual implemented route at `/server.ts:12964` is **`GET /api/fees/primary-pin/status`** (paired with `POST /api/fees/primary-pin/set` at `L12992` and `POST /api/fees/approvals/{request,list,approve,reject,consume}` at `L13043–13342`).
2. **Why It Matters:** Calling `GET /api/security/primary-approval/status` during the Phase F post-deployment smoke test will return HTTP `404 Not Found`, causing a false smoke-test failure and potentially triggering an unnecessary rollback under Phase G.
3. **Evidence Needed:** Updated Gate `APR-01` in `/PHASE_10_PRODUCTION_READINESS_CHECKLIST.md` and Phase F Step 3 in `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` referencing the exact route `GET /api/fees/primary-pin/status` (and verifying `configured: true`).
4. **Safest Next Action:** Replace `GET /api/security/primary-approval/status` with `GET /api/fees/primary-pin/status` in both `/PHASE_10_PRODUCTION_READINESS_CHECKLIST.md` and `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md`.
5. **Action Category:** Documentation Correction.

---

### `FAIL-03` — `/firebase.json` Named Database Omission Risk for CLI Deployment of Rules & Indexes
1. **Exact Issue:** `/firebase.json` (`lines 1–6`) contains:
   ```json
   {
     "firestore": {
       "rules": "firestore.rules",
       "indexes": "firestore.indexes.json"
     }
   }
   ```
   It does not specify `"database": "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"`. In `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` Phase E (`lines 157–179`), the operator is given `npx firebase-tools deploy --only firestore:rules --project project-4b410c97-a152-49e7-940` as an alternative to AI Studio's `deploy_firebase` tool, with only a prose note that `firebase.json` must bind the named database—without providing the required `firebase.json` structure or a pre-check preventing accidental CLI deployment to `(default)`. Additionally, Phase E deploys only `firestore:rules` and omits deploying `firestore.indexes.json` (`firestore:indexes`) to `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`.
2. **Why It Matters:** If an operator runs the Phase E CLI command against the current `/firebase.json` as-is, Firebase CLI will deploy `firestore.rules` to the `(default)` database of `project-4b410c97-a152-49e7-940` while leaving the active named production database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` running unhardened pre-Phase-10 rules and potentially missing composite indexes.
3. **Evidence Needed:** Either (a) update `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` Phase E to mandate AI Studio's `deploy_firebase` tool (which reads `firestoreDatabaseId` from `/firebase-applet-config.json`) plus the explicit Firebase Rules REST API release binding for `projects/project-4b410c97-a152-49e7-940/releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`, OR (b) provide the exact multi-database `firebase.json` array configuration targeting both `(default)` on staging and `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` on production, including `firestore:indexes`.
4. **Safest Next Action:** Update Phase E of `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` with the exact named-database release verification/binding command and index deployment instructions for `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`.
5. **Action Category:** Documentation / Configuration Guidance Correction.

---

### `FAIL-04` — Acceptance Report Narrative & Identifier Discrepancies vs. Actual `/firestore.rules` & `/server.ts`
1. **Exact Issue:** `/PHASE_10_FINAL_ACCEPTANCE_REPORT.md` (Section 2 table at `lines 38–50` and Section 6.4 at `line 134`) describes several rule helpers, collections, and operation types that differ from the actual verified `/firestore.rules` (`SHA-256: 1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`) and `/server.ts`:
   - Report claims `audit_logs` uses `isNonFinancialAuditLog()` in `firestore.rules`; actual `/firestore.rules:902–905` sets `allow create, update, delete: if false;` on `audit_logs/{logId}` (100% server-only via `POST /api/audit/log`).
   - Report claims `document_sequences` uses `isNonFinancialDocumentSequenceId(seqId)` allowing `certificate` and `id_card`; actual `/firestore.rules:907–915` enforces `sequenceId in ['SEQ_STUDENT', 'SEQ_TEACHER', 'SEQ_ADMIN'] || sequenceId.matches('^SEQ_ENR_[0-9]{4}$') || sequenceId.matches('^RCP_[0-9]{4}$')`.
   - Report lists `primary_approval_otps`, `primary_approval_sessions`, and `student_advance_ledger` among the 22 locked collections; actual `/firestore.rules:826–947` locks `student_advances`, `advance_ledger_events`, `fee_approval_requests`, `backup_export_runs`, `physical_posting_locks`, and `fee_structure_publish_locks` (and protects `settings/primary_approval_security` at `L593`).
   - Report cites operation types `BILL_VOID_REVERSAL` and `FEE_STRUCTURE_CHANGE`; actual `/server.ts` and `tests/fee/test_phase10_security_remediation.ts` use `BILL_VOID` (`L1553`) and `FEE_STRUCTURE_UPDATE` (`L1318`).
2. **Why It Matters:** Post-deployment monitoring queries, compliance audits, and incident responders rely on the Final Acceptance Report for collection names and operation types. Querying non-existent collections (`primary_approval_otps`, `primary_approval_sessions`, `student_advance_ledger`) in production monitoring will return empty results and miss real security events in `settings/primary_approval_security`, `fee_approval_requests`, `student_advances`, and `advance_ledger_events`.
3. **Evidence Needed:** Reconciled collection names, rule expressions, and operation type identifiers in `/PHASE_10_FINAL_ACCEPTANCE_REPORT.md` (Section 2 and Section 6.4) matching `/firestore.rules:542–948` and `/server.ts:12964–13342`.
4. **Safest Next Action:** Update Section 2 and Section 6.4 of `/PHASE_10_FINAL_ACCEPTANCE_REPORT.md` to cite the exact collection names and rule expressions present in `/firestore.rules` (`1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`).
5. **Action Category:** Documentation Correction.

---

### `BLOCKED-01` — Production Server Admin SDK Credentials (`FIREBASE_SERVICE_ACCOUNT_KEY`) & Named Database Binding (`FIREBASE_DATABASE_ID`) Not Verified in Live Production
1. **Exact Issue:** Under Step 8B `firestore.rules`, all 22 financial collections deny client writes (`allow create, update, delete: if false;`), and all financial mutations execute exclusively through `/server.ts` using `firebase-admin`. However, examination of `/server.ts:268–288` reveals:
   ```ts
   const explicitEnvProjectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || envSaProjectId;
   const explicitEnvDbId = process.env.FIREBASE_DATABASE_ID || process.env.VITE_FIREBASE_DATABASE_ID;
   const firestoreDatabaseId = explicitEnvDbId || (explicitEnvProjectId ? '(default)' : fileConfig.firestoreDatabaseId || '(default)');
   ```
   If the production environment sets `FIREBASE_SERVICE_ACCOUNT_KEY` (which populates `envSaProjectId` -> `explicitEnvProjectId = "project-4b410c97-a152-49e7-940"`), **`server.ts:286` will default `firestoreDatabaseId` to `'(default)'` unless `FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` is also explicitly set in the server environment!** Furthermore, live production `FIREBASE_SERVICE_ACCOUNT_KEY` IAM permissions (`roles/datastore.user` and `roles/firebaseauth.admin` on `project-4b410c97-a152-49e7-940`) have not been verified in this read-only audit.
2. **Why It Matters:** If `FIREBASE_SERVICE_ACCOUNT_KEY` is missing in production, all financial routes fail with `500`. Equally critical, if `FIREBASE_SERVICE_ACCOUNT_KEY` is set without `FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"`, the server will write financial transactions to `(default)` while the client UI reads from `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`, causing an immediate split-brain database outage.
3. **Evidence Needed:** Verified production environment configuration confirming that both `FIREBASE_SERVICE_ACCOUNT_KEY` (for `project-4b410c97-a152-49e7-940`) and `FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` (plus `FIREBASE_PROJECT_ID="project-4b410c97-a152-49e7-940"`) are set, and startup log confirmation reading:
   `Firebase Admin initialized successfully. Project: project-4b410c97-a152-49e7-940 | Database: ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`.
4. **Safest Next Action:** Before deploying Step 8B Rules to production, verify or configure `FIREBASE_SERVICE_ACCOUNT_KEY`, `FIREBASE_PROJECT_ID="project-4b410c97-a152-49e7-940"`, and `FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` in the production server environment and confirm the startup banner logs `Database: ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`.
5. **Action Category:** Configuration Changes & Operational Work.

---

### `BLOCKED-02` — Pre-Cutover Production 15-Tab Backup Export, Restore Rehearsal & Native GCP Firestore Export Not Yet Executed
1. **Exact Issue:** No pre-cutover backup export or restore rehearsal has been executed on the production named database (`project-4b410c97-a152-49e7-940` / `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) because production was untouched during Phase 10. In addition, code inspection of `/src/lib/backupExportEngine.ts:4` (`ONE_WAY_FIRESTORE_TO_BACKUP`) and `/server.ts:25691` confirms that the 15-tab backup is a one-way export of 14 fee/ledger collections and `POST /api/fees/backup/restore-rehearsal-audit` only validates checksums in memory—it does not write restored documents back into Firestore or cover non-fee collections (`exams`, `results`, `results_secure`, `salary_structures`, `salary_records`, lock collections).
2. **Why It Matters:** Proceeding with a production cutover without both a verified 15-tab financial export and a native GCP Firestore managed export (`gcloud firestore export`) of `--database="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` leaves production without a full point-in-time database recovery artifact.
3. **Evidence Needed:**
   - Completed `POST /api/fees/backup/run-export` against production `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` with archived JSON/XLSX and `manifestChecksumSha256`.
   - Completed `POST /api/fees/backup/restore-rehearsal-audit` returning `rehearsalPassed: true` and `checksumMismatchCount: 0`.
   - Completed native GCP Firestore export: `gcloud firestore export gs://<prod-backup-bucket>/pre-phase10-cutover --database="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22" --project="project-4b410c97-a152-49e7-940"`.
4. **Safest Next Action:** Execute and archive both the native `gcloud firestore export` on `--database="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` and the 15-tab export + restore rehearsal immediately prior to production cutover (Phase B of the runbook).
5. **Action Category:** Operational Work & Owner Approval.

---

### `NOT-VERIFIED-01` — Production Primary Admin 6-Digit Approval PIN Enrollment (`settings/primary_approval_security`)
1. **Exact Issue:** It has not been verified whether `settings/primary_approval_security` in the production named database (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) contains an active scrypt-hashed 6-digit PIN (`GET /api/fees/primary-pin/status`).
2. **Why It Matters:** Without an enrolled Primary Admin PIN in `settings/primary_approval_security`, the Primary Admin cannot approve Secondary Admin override requests (`DAILY_CLOSING_VARIANCE`, `POST_CLOSING_PAYMENT`, `PETTY_CASH_ABOVE_THRESHOLD`, `PAYMENT_CANCELLATION`, `BILL_VOID`, `REFUND`, `CONCESSION`, `FEE_STRUCTURE_UPDATE`) via `/api/fees/approvals/approve`.
3. **Evidence Needed:** Authenticated response from `GET /api/fees/primary-pin/status` in production returning `{ "configured": true, "isLocked": false }`, or execution of `POST /api/fees/primary-pin/set` by the Primary Admin immediately upon cutover.
4. **Safest Next Action:** Query `GET /api/fees/primary-pin/status` during pre-cutover/smoke testing and have the Primary Admin enroll their 6-digit PIN via `POST /api/fees/primary-pin/set` if `configured` is `false`.
5. **Action Category:** Operational Work.

---

### `NOT-VERIFIED-02` — Production Composite Indexes (`firestore.indexes.json`) Deployment State on Named Database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`
1. **Exact Issue:** `/firestore.indexes.json` defines 15 composite indexes required by queries on `transactions`, `remitBills`, `studentFees`, `cash_ledger`, `audit_logs`, `results`, `homework_submissions`, `attendance`, `SubstitutionRecords`, and `homework`. Whether all 15 indexes are currently deployed and in `READY` state on the named production database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` has not been verified because production was untouched.
2. **Why It Matters:** Missing composite indexes on `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` can cause filtered Firestore queries in `/server.ts` or client read listeners to throw `FAILED_PRECONDITION: The query requires an index`.
3. **Evidence Needed:** Output of `gcloud firestore indexes composite list --database="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22" --project="project-4b410c97-a152-49e7-940"` confirming all 15 composite indexes from `/firestore.indexes.json` are `READY`.
4. **Safest Next Action:** Verify composite indexes on `--database="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` prior to cutover and deploy any missing indexes before traffic cutover.
5. **Action Category:** Operational Work.

---

## 7. Deployment and Rollback Review

1. **Target Project & Named Database Verification:**
   - Production Project ID: `project-4b410c97-a152-49e7-940` (`PASS`).
   - Production Named Database ID: `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` (`PASS`).
   - Hardened `firestore.rules` SHA-256: `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454` (`PASS`).
2. **Deployment Sequence Safety:**
   - The runbook correctly orders **Application Backend (`server.ts`) deployment (Phase D) BEFORE Firestore Rules deployment (Phase E)**. This order is mandatory because deploying Step 8B zero-client-write Rules before the Phase 10 server endpoints are live would block all financial mutations.
   - However, Phase D must explicitly enforce setting `FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` alongside `FIREBASE_SERVICE_ACCOUNT_KEY` (`BLOCKED-01`), and Phase E must guarantee targeting the named database release `projects/project-4b410c97-a152-49e7-940/releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` (`FAIL-03`).
3. **Rollback Safety:**
   - As detailed in `FAIL-01`, Step C2 and Phase G of `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` must be corrected before deployment so that the operator records and exports the *live* pre-cutover production ruleset from `projects/project-4b410c97-a152-49e7-940/releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` (or uses `/.backups/phase10_step8b_baseline/firestore.rules`, SHA-256 `946e7475d41a731bbd69799c58fe8f4b664e0165e62efc0d9a1d5685ba3074c1`) rather than copying the local workspace `firestore.rules`.

---

## 8. Final Readiness Decision

**`NOT READY — BLOCKERS REMAIN`**

Production deployment to `project-4b410c97-a152-49e7-940` (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) **must not proceed** until the documentation/runbook defects (`FAIL-01`, `FAIL-02`, `FAIL-03`, `FAIL-04`) are corrected and the pre-cutover production environment and backup gates (`BLOCKED-01`, `BLOCKED-02`, `NOT-VERIFIED-01`, `NOT-VERIFIED-02`) documented in `/PHASE_10_PRODUCTION_BLOCKERS.md` are completed and verified.
