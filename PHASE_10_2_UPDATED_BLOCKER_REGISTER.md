# Shikshantar Academy — Phase 10.2 Updated Production Blocker Register

- **Document ID:** `PHASE_10_2_UPDATED_BLOCKER_REGISTER`
- **Date:** 2026-12-10
- **Target Production Project:** `project-4b410c97-a152-49e7-940`
- **Target Production Firestore Database:** `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`
- **Post-Phase-10.2 Audit Counts:** **`PASS: 32` | `FAIL: 0` | `BLOCKED: 3` | `NOT VERIFIED: 2`**
- **Executive Readiness Verdict:** **`NOT READY — BLOCKERS REMAIN`**

---

## 1. Resolved Documentation / Runbook `FAIL` Findings (Closed in Phase 10.2)

All four `FAIL` findings from the initial Phase 10 Final Production Readiness Audit have been resolved in the documentation deliverables:

| Former Blocker ID | Original Finding | Resolution Summary & Updated File(s) | Post-Phase-10.2 Status |
| :--- | :--- | :--- | :---: |
| **`FAIL-01`** | Runbook Step C2 copied local Phase 10 `firestore.rules` instead of exporting live pre-cutover production rules, causing Phase G rollback to redeploy new rules. | Removed `cp firestore.rules ...phase10_candidate`; documented verified local pre-Step-8B baseline (`.backups/phase10_step8b_baseline/firestore.rules`, SHA-256 `946e7475d41a731bbd69799c58fe8f4b664e0165e62efc0d9a1d5685ba3074c1`), specified exact Firebase Rules REST API commands for `releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`, added mandatory hash guard preventing `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454` redeploy, and classified live production Ruleset export as `BLOCKED-03`. (`/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md`, `/PHASE_10_PRODUCTION_READINESS_CHECKLIST.md`) | **RESOLVED (`PASS` in docs; live export tracked as `BLOCKED-03`)** |
| **`FAIL-02`** | Checklist Gate `APR-01` & Runbook Phase F Step 3 referenced non-existent `GET /api/security/primary-approval/status` (`404`). | Replaced all references with the verified non-mutating route `GET /api/fees/primary-pin/status` (`/server.ts:12964–12990`) and its exact JSON response structure (`{ "configured": true, "locked": false, ... }`). (`/PHASE_10_PRODUCTION_READINESS_CHECKLIST.md`, `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md`) | **RESOLVED (`PASS`)** |
| **`FAIL-03`** | Runbook Phase E used unqualified `firebase deploy --only firestore:rules` against single-object `/firebase.json` and omitted composite indexes. | Verified `firebase-tools@15.38.1` (`lib/firestore/fsConfig.js`) database-scoped syntax (`--only firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:indexes` and `:rules`), verified the 11 composite indexes + 1 fieldOverride (3 single-field scopes) in `/firestore.indexes.json`, updated Phase E & Phase G commands, and documented the proposed multi-database `/firebase.json` change for Owner approval without modifying `/firebase.json`. (`/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md`, `/PHASE_10_PRODUCTION_READINESS_CHECKLIST.md`) | **RESOLVED (`PASS` in docs; `/firebase.json` approval tracked in `BLOCKED-03`)** |
| **`FAIL-04`** | `PHASE_10_FINAL_ACCEPTANCE_REPORT.md` cited outdated identifiers (`isNonFinancialAuditLog`, `isNonFinancialDocumentSequenceId`, `primary_approval_otps`, `primary_approval_sessions`, `student_advance_ledger`, `BILL_VOID_REVERSAL`, `FEE_STRUCTURE_CHANGE`). | Replaced all 7 outdated identifiers across `/PHASE_10_FINAL_ACCEPTANCE_REPORT.md` and `/PHASE_10_PRODUCTION_READINESS_CHECKLIST.md` with exact verified source identifiers from `/firestore.rules` and `/server.ts`. | **RESOLVED (`PASS`)** |

---

## 2. Active Unresolved Production Blockers & Unverified Production Gates

Production cutover to `project-4b410c97-a152-49e7-940` (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) remains **blocked** until the following **3 `BLOCKED` operational/configuration gates** and **2 `NOT VERIFIED` live production checks** are completed with Owner authorization:

| Blocker ID | Classification | Title | Category | Responsible Party | Blocks Production Deployment? |
| :--- | :---: | :--- | :--- | :--- | :---: |
| **`BLOCKED-01`** | `BLOCKED` | Production Server Admin SDK Credentials (`FIREBASE_SERVICE_ACCOUNT_KEY`) & Explicit Named Database Binding (`FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"`) | Configuration / Operational Environment | Release Operator / DevOps | **YES** |
| **`BLOCKED-02`** | `BLOCKED` | Pre-Cutover Production 15-Tab Backup Export, Restore Rehearsal & Native GCP `gcloud firestore export` on `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` | Operational Gate / Owner Sign-Off | Release Operator & Primary Admin (Owner) | **YES** |
| **`BLOCKED-03`** | `BLOCKED` | Live Pre-Cutover Production Ruleset Retrieval from `releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` & Owner Approval of Multi-Database `/firebase.json` | Operational Pre-Cutover Gate & Config Approval | Release Operator & Primary Admin (Owner) | **YES** |
| **`NOT-VERIFIED-01`** | `NOT VERIFIED` | Production Primary Admin 6-Digit Approval PIN Enrollment in `settings/primary_approval_security` (`GET /api/fees/primary-pin/status`) | Live Production Operational Check | Primary Admin (Owner) | **YES (blocks Secondary Admin approval overrides)** |
| **`NOT-VERIFIED-02`** | `NOT VERIFIED` | Production Composite Indexes (`firestore.indexes.json`) `READY` State on Named Database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` | Live Production Operational Check | Release Operator / DevOps | **YES** |

---

## 3. Detailed Specifications for Remaining `BLOCKED` and `NOT VERIFIED` Items

### `BLOCKED-01` — Production Server Admin SDK Credentials & Named Database Binding
1. **Exact Issue:** Under Step 8B `firestore.rules`, all 22 financial collections deny direct client writes (`allow create, update, delete: if false;`). Additionally, in `/server.ts:283–288`, when `FIREBASE_SERVICE_ACCOUNT_KEY` or `FIREBASE_PROJECT_ID` is set in `process.env`, `firestoreDatabaseId` defaults to `'(default)'` unless `FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` is also explicitly set.
2. **Required Evidence / Action:**
   - Configure `FIREBASE_SERVICE_ACCOUNT_KEY` (service account for `project-4b410c97-a152-49e7-940` with `roles/datastore.user` and `roles/firebaseauth.admin`), `FIREBASE_PROJECT_ID="project-4b410c97-a152-49e7-940"`, and `FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` in the production server environment before deploying Step 8B Rules.
   - Verify startup log outputs: `Firebase Admin initialized successfully. Project: project-4b410c97-a152-49e7-940 | Database: ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`.
3. **Responsible Party:** Release Operator / DevOps.
4. **Blocks Production Deployment:** **YES**.

---

### `BLOCKED-02` — Pre-Cutover Production 15-Tab Backup, Restore Rehearsal & Native GCP Firestore Export
1. **Exact Issue:** No pre-cutover backup or restore rehearsal has been executed on the production named database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`. Because `/src/lib/backupExportEngine.ts` is a one-way export (`ONE_WAY_FIRESTORE_TO_BACKUP`) of 14 fee collections and `POST /api/fees/backup/restore-rehearsal-audit` validates checksums in memory without writing to Firestore, a native GCP Firestore export is also required.
2. **Required Evidence / Action:**
   - Execute `gcloud firestore export gs://<prod-backup-bucket>/pre-phase10-cutover --database="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22" --project="project-4b410c97-a152-49e7-940"`.
   - Execute `POST /api/fees/backup/run-export` and `POST /api/fees/backup/restore-rehearsal-audit` on production (`rehearsalPassed: true`, `checksumMismatchCount: 0`).
3. **Responsible Party:** Release Operator & Primary Admin (Owner).
4. **Blocks Production Deployment:** **YES**.

---

### `BLOCKED-03` — Live Pre-Cutover Production Ruleset Export (`Step C2`) & Owner Approval of Multi-Database `/firebase.json`
1. **Exact Issue:**
   - Because this environment holds only `shikshantar-academy-staging` credentials, live retrieval of the currently active production Ruleset at `projects/project-4b410c97-a152-49e7-940/releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` cannot be executed prior to Owner authorization (Step 1 Requirement 6).
   - Per Step 3 Requirement 7, `/firebase.json` was not modified automatically during Phase 10.2 and requires Owner approval to add the `"database": "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` entry before running Firebase CLI deployment commands.
2. **Required Evidence / Action:**
   - With Owner authorization and production credentials, execute Runbook Step C2 (`GET https://firebaserules.googleapis.com/v1/projects/project-4b410c97-a152-49e7-940/releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) to archive `pre_cutover_ruleset_name.txt` and `firestore.rules.prod_live_pre_cutover`, and verify its SHA-256 does not equal `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`.
   - Obtain Owner approval to apply the multi-database `/firebase.json` array configuration documented in `/PHASE_10_2_REMEDIATION_REPORT.md` Section 4.
3. **Responsible Party:** Release Operator & Primary Admin (Owner).
4. **Blocks Production Deployment:** **YES**.

---

### `NOT-VERIFIED-01` — Production Primary Admin 6-Digit Approval PIN Enrollment (`GET /api/fees/primary-pin/status`)
1. **Exact Issue:** Live production enrollment of the Primary Admin 6-digit approval PIN in `settings/primary_approval_security` on database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` has not been verified.
2. **Required Evidence / Action:**
   - Call `GET /api/fees/primary-pin/status` with an authenticated Admin Bearer token in production and verify `HTTP 200` with `{ "configured": true, "locked": false }` (or enroll the PIN via `POST /api/fees/primary-pin/set` as Primary Admin).
3. **Responsible Party:** Primary Admin (Owner).
4. **Blocks Production Deployment:** **YES** (blocks Secondary Admin approval overrides until configured).

---

### `NOT-VERIFIED-02` — Production Composite Indexes (`firestore.indexes.json`) `READY` State on Named Database
1. **Exact Issue:** The deployment and `READY` state of the 11 composite indexes and 1 `fieldOverrides` entry (3 single-field index scopes) defined in `/firestore.indexes.json` have not been verified on the production named database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`.
2. **Required Evidence / Action:**
   - Run `npx firebase-tools firestore:indexes --database ai-studio-2507c181-4e37-4730-b71a-25b639c27e22 --project project-4b410c97-a152-49e7-940 --pretty` (and deploy via `npx firebase-tools deploy --only firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:indexes --project project-4b410c97-a152-49e7-940` after `/firebase.json` approval) and confirm all indexes are `READY`.
3. **Responsible Party:** Release Operator / DevOps.
4. **Blocks Production Deployment:** **YES**.
