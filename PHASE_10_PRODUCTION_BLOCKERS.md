# Shikshantar Academy — Phase 10 Production Blockers Register

- **Document ID:** `PHASE_10_PRODUCTION_BLOCKERS`
- **Audit Date:** 2026-12-10
- **Audit Mode:** Strictly Read-Only Pre-Production Audit
- **Target Production Project:** `project-4b410c97-a152-49e7-940`
- **Target Production Firestore Database:** `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`
- **Current Readiness Verdict:** **`NOT READY — BLOCKERS REMAIN`**

---

## 1. Summary of Unresolved Production Blockers

This register lists **only genuine unresolved blockers and unverified production prerequisites** identified during the independent read-only audit of the codebase, configuration, and final Phase 10 sign-off documents (`PHASE_10_FINAL_ACCEPTANCE_REPORT.md`, `PHASE_10_PRODUCTION_READINESS_CHECKLIST.md`, `PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md`).

| Blocker ID | Classification | Title | Category | Responsible Party | Blocks Production Deployment? |
| :--- | :---: | :--- | :--- | :--- | :---: |
| **`FAIL-01`** | `FAIL` | Runbook Step C2 copies local Phase 10 `firestore.rules` instead of exporting live pre-cutover production rules, rendering Phase G rollback ineffective | Documentation / Operational Runbook | Engineering / Release Operator | **YES** |
| **`FAIL-02`** | `FAIL` | Checklist Gate `APR-01` & Runbook Phase F Step 3 reference non-existent endpoint `GET /api/security/primary-approval/status` (`404`) instead of `GET /api/fees/primary-pin/status` | Documentation / Smoke-Test Runbook | Engineering | **YES** |
| **`FAIL-03`** | `FAIL` | `/firebase.json` lacks `"database": "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` for CLI commands in Runbook Phase E and omits `firestore:indexes` deployment | Configuration / Deployment Runbook | Engineering / Release Operator | **YES** |
| **`FAIL-04`** | `FAIL` | `PHASE_10_FINAL_ACCEPTANCE_REPORT.md` Section 2 & Section 6.4 cite outdated collection/helper names (`primary_approval_otps`, `primary_approval_sessions`, `student_advance_ledger`, `isNonFinancialAuditLog`) that differ from `/firestore.rules` | Documentation / Monitoring Alignment | Engineering | **YES (for sign-off & monitoring accuracy)** |
| **`BLOCKED-01`** | `BLOCKED` | Production server `FIREBASE_SERVICE_ACCOUNT_KEY` and explicit `FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` binding not yet verified in live production environment | Configuration / Operational Environment | Release Operator / DevOps | **YES** |
| **`BLOCKED-02`** | `BLOCKED` | Pre-cutover production 15-tab backup export, restore rehearsal, and native GCP `gcloud firestore export` on `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` not yet executed | Operational Gate / Owner Sign-Off | Release Operator & Primary Admin | **YES** |
| **`NOT-VERIFIED-01`** | `NOT VERIFIED` | Production Primary Admin 6-digit approval PIN enrollment in `settings/primary_approval_security` on `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` | Operational Prerequisite | Primary Admin (Owner) | **YES (blocks Secondary Admin approval overrides)** |
| **`NOT-VERIFIED-02`** | `NOT VERIFIED` | Production composite indexes (`firestore.indexes.json`) `READY` state on named database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` | Operational Prerequisite | Release Operator / DevOps | **YES** |

---

## 2. Detailed Blocker Specifications & Required Resolution Actions

### Blocker 1 — `FAIL-01`: Ineffective Pre-Cutover Rules Archival & Rollback Command in Runbook
- **Exact Location:** `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md`, Phase C Step C2 (`lines 122–129`) and Phase G Procedure 1 (`lines 214–216`).
- **Exact Issue:** Step C2 instructs the operator to archive the current production ruleset before cutover by copying the local workspace `firestore.rules` (`cp firestore.rules .backups/production_pre_phase10_cutover/firestore.rules.phase10_candidate`). However, the workspace `firestore.rules` is *already* the new Phase 10 Step 8B hardened ruleset (`SHA-256: 1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`). Phase G then instructs the operator to roll back by redeploying the file saved in Step C2, which would redeploy the new Phase 10 rules instead of rolling back.
- **Required Action / Evidence:**
  1. Update Step C2 in `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` to query and save the currently active production release (`GET https://firebaserules.googleapis.com/v1/projects/project-4b410c97-a152-49e7-940/releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) and its active `rulesetName` before deploying Phase 10 Rules, and verify that `/.backups/phase10_step8b_baseline/firestore.rules` (`SHA-256: 946e7475d41a731bbd69799c58fe8f4b664e0165e62efc0d9a1d5685ba3074c1`) is preserved as the local pre-Step-8B baseline file.
  2. Update Phase G Procedure 1 in `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` to roll back by restoring the recorded pre-cutover `rulesetName` on `projects/project-4b410c97-a152-49e7-940/releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` (or deploying `/.backups/phase10_step8b_baseline/firestore.rules`).
- **Responsible Party:** Engineering / Release Operator.
- **Blocks Production Deployment:** **YES** (a verified, working rollback procedure is mandatory before production cutover).

---

### Blocker 2 — `FAIL-02`: Non-Existent Smoke-Test Endpoint Path `GET /api/security/primary-approval/status`
- **Exact Location:** `/PHASE_10_PRODUCTION_READINESS_CHECKLIST.md` (Gate `APR-01`, `line 43`) and `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` (Phase F Step 3, `line 202`).
- **Exact Issue:** Both documents instruct the operator to call `GET /api/security/primary-approval/status` to verify Primary Admin approval configuration. No route `/api/security/primary-approval/*` exists in `/server.ts`; the actual implemented endpoint at `/server.ts:12964` is **`GET /api/fees/primary-pin/status`**.
- **Required Action / Evidence:**
  1. Update `/PHASE_10_PRODUCTION_READINESS_CHECKLIST.md` (`line 43`) and `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` (`line 202`) to reference `GET /api/fees/primary-pin/status` (expecting HTTP `200` with `{ "configured": true, "isLocked": false }`).
- **Responsible Party:** Engineering.
- **Blocks Production Deployment:** **YES** (executing the current smoke test verbatim returns HTTP `404 Not Found`, causing Phase F verification to fail).

---

### Blocker 3 — `FAIL-03`: `/firebase.json` Named Database Omission Risk for CLI Rules & Indexes Deployment
- **Exact Location:** `/firebase.json` (`lines 1–6`) and `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` Phase E (`lines 157–179`).
- **Exact Issue:** `/firebase.json` does not include `"database": "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"`. If an operator runs the CLI command shown in Phase E (`npx firebase-tools deploy --only firestore:rules --project project-4b410c97-a152-49e7-940`) without first binding `"database": "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"`, Rules will deploy to `(default)` instead of the active named production database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`. Furthermore, Phase E omits deploying `firestore.indexes.json` (`firestore:indexes`).
- **Required Action / Evidence:**
  1. Update Phase E of `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` to include the exact multi-database `firebase.json` configuration (or explicit REST API release patch command targeting `projects/project-4b410c97-a152-49e7-940/releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) and explicit index deployment/verification for `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`.
- **Responsible Party:** Engineering / Release Operator.
- **Blocks Production Deployment:** **YES** (prevents deploying hardened rules to the wrong database on `project-4b410c97-a152-49e7-940`).

---

### Blocker 4 — `FAIL-04`: Acceptance Report Collection & Rule Helper Identifier Mismatch vs. `/firestore.rules`
- **Exact Location:** `/PHASE_10_FINAL_ACCEPTANCE_REPORT.md`, Section 2 (`lines 38–50`) and Section 6.4 (`line 134`).
- **Exact Issue:** The Acceptance Report references `isNonFinancialAuditLog`, `isNonFinancialDocumentSequenceId`, `primary_approval_otps`, `primary_approval_sessions`, `student_advance_ledger`, `BILL_VOID_REVERSAL`, and `FEE_STRUCTURE_CHANGE`, whereas the actual verified `/firestore.rules` (`1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`, `lines 826–948`) and `/server.ts` enforce `audit_logs` (`allow create, update, delete: if false;`), `document_sequences` (`['SEQ_STUDENT', 'SEQ_TEACHER', 'SEQ_ADMIN']`, `^SEQ_ENR_[0-9]{4}$`, `^RCP_[0-9]{4}$`), `settings/primary_approval_security`, `fee_approval_requests`, `student_advances`, `advance_ledger_events`, `BILL_VOID`, and `FEE_STRUCTURE_UPDATE`.
- **Required Action / Evidence:**
  1. Reconcile Section 2 and Section 6.4 of `/PHASE_10_FINAL_ACCEPTANCE_REPORT.md` so all collection names, rule expressions, and operation types match `/firestore.rules` and `/server.ts` verbatim.
- **Responsible Party:** Engineering.
- **Blocks Production Deployment:** **YES** (required for accurate audit sign-off and post-deployment security monitoring queries).

---

### Blocker 5 — `BLOCKED-01`: Production Server Admin SDK Credentials (`FIREBASE_SERVICE_ACCOUNT_KEY`) & Named Database Environment Variable (`FIREBASE_DATABASE_ID`)
- **Exact Location:** `/server.ts:268–288` and Production Hosting Runtime Environment.
- **Exact Issue:** Because `/server.ts:286` evaluates:
  ```ts
  const firestoreDatabaseId = explicitEnvDbId || (explicitEnvProjectId ? '(default)' : fileConfig.firestoreDatabaseId || '(default)');
  ```
  setting `FIREBASE_SERVICE_ACCOUNT_KEY` in production makes `explicitEnvProjectId` truthy (`"project-4b410c97-a152-49e7-940"`), which causes `server.ts` to default `firestoreDatabaseId` to `'(default)'` unless `FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` is also explicitly set in the environment (or `server.ts:286` is updated to prefer `fileConfig.firestoreDatabaseId` when `explicitEnvProjectId === fileConfig.projectId`).
- **Required Action / Evidence:**
  1. Provision `FIREBASE_SERVICE_ACCOUNT_KEY` (for `project-4b410c97-a152-49e7-940` with `roles/datastore.user` and `roles/firebaseauth.admin`), `FIREBASE_PROJECT_ID="project-4b410c97-a152-49e7-940"`, and **`FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"`** in the production server runtime environment.
  2. Capture server startup log evidence confirming:
     `Firebase Admin initialized successfully. Project: project-4b410c97-a152-49e7-940 | Database: ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`.
- **Responsible Party:** Release Operator / DevOps.
- **Blocks Production Deployment:** **YES** (critical: deploying Step 8B Rules without verified server Admin SDK credentials bound to `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` will cause a total financial write outage or split-brain writes to `(default)`).

---

### Blocker 6 — `BLOCKED-02`: Pre-Cutover Production 15-Tab Backup Export, Restore Rehearsal & Native GCP Firestore Export
- **Exact Location:** `/PHASE_10_PRODUCTION_READINESS_CHECKLIST.md` (`BKP-01`–`BKP-04`) and `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` (Phase B).
- **Exact Issue:** Because production was strictly untouched during Phase 10, no pre-cutover backup or restore rehearsal has been run against `project-4b410c97-a152-49e7-940` / `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`. Furthermore, because `/src/lib/backupExportEngine.ts` is a one-way 15-tab export (`ONE_WAY_FIRESTORE_TO_BACKUP`) and `/server.ts:25691` validates checksums in memory without performing a database restore write, a native GCP Firestore managed export (`gcloud firestore export`) of `--database="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` is also required for full point-in-time recovery.
- **Required Action / Evidence:**
  1. Execute native GCP Firestore export:
     `gcloud firestore export gs://<prod-backup-bucket>/pre-phase10-cutover --database="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22" --project="project-4b410c97-a152-49e7-940"`.
  2. Execute `POST /api/fees/backup/run-export` against production and archive the 15-tab artifact and `manifestChecksumSha256`.
  3. Execute `POST /api/fees/backup/restore-rehearsal-audit` and record `rehearsalPassed: true` and `checksumMismatchCount: 0`.
- **Responsible Party:** Release Operator & Primary Admin (Owner).
- **Blocks Production Deployment:** **YES**.

---

### Blocker 7 — `NOT-VERIFIED-01`: Production Primary Admin 6-Digit Approval PIN Enrollment (`settings/primary_approval_security`)
- **Exact Location:** Production Firestore database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` (`settings/primary_approval_security`) and `/server.ts:12964–13040`.
- **Exact Issue:** It has not been verified whether the Primary Admin has enrolled a 6-digit approval PIN in `settings/primary_approval_security` on the production named database.
- **Required Action / Evidence:**
  1. Call `GET /api/fees/primary-pin/status` as Primary Admin on production (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`).
  2. If `configured: false`, the Primary Admin must enroll a strong 6-digit PIN via `POST /api/fees/primary-pin/set` and confirm `GET /api/fees/primary-pin/status` returns `{ "configured": true, "isLocked": false }`.
- **Responsible Party:** Primary Admin (Owner).
- **Blocks Production Deployment:** **YES** (blocks all Secondary Admin approval token workflows until enrolled).

---

### Blocker 8 — `NOT-VERIFIED-02`: Production Composite Indexes (`firestore.indexes.json`) Verification on Named Database
- **Exact Location:** `/firestore.indexes.json` and production named database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`.
- **Exact Issue:** Deployment and `READY` status of the 15 composite indexes in `/firestore.indexes.json` on the named production database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` have not been verified.
- **Required Action / Evidence:**
  1. Run `gcloud firestore indexes composite list --database="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22" --project="project-4b410c97-a152-49e7-940"` and confirm all 15 composite indexes in `/firestore.indexes.json` exist and are `READY` (deploying any missing indexes to `--database="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` before traffic cutover).
- **Responsible Party:** Release Operator / DevOps.
- **Blocks Production Deployment:** **YES**.
