# Shikshantar Academy — Phase 10.2 Production Readiness Audit Remediation Report

- **Document ID:** `PHASE_10_2_REMEDIATION_REPORT`
- **Remediation Date:** 2026-12-10
- **Remediation Scope:** Documentation-Only Resolution of `FAIL-01`, `FAIL-02`, `FAIL-03`, and `FAIL-04` from `PHASE_10_FINAL_PRODUCTION_READINESS_AUDIT.md`
- **Target Production Project:** `project-4b410c97-a152-49e7-940`
- **Target Production Firestore Database:** `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`
- **Staging Firebase Project / Database:** `shikshantar-academy-staging` / `(default)`
- **Verified `firestore.rules` SHA-256 (Unchanged):** `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`
- **Updated Audit Counts:** **`PASS: 32` | `FAIL: 0` | `BLOCKED: 3` | `NOT VERIFIED: 2`**
- **Updated Executive Verdict:** **`NOT READY — BLOCKERS REMAIN`** *(All 4 documentation/runbook `FAIL` defects are resolved; 3 `BLOCKED` pre-cutover operational/configuration gates and 2 `NOT VERIFIED` live production checks remain prior to Owner cutover approval).*

---

## 1. Executive Summary & Post-Remediation Audit Status

During Phase 10.2, all four `FAIL` findings (`FAIL-01`, `FAIL-02`, `FAIL-03`, `FAIL-04`) identified in the independent pre-production audit (`/PHASE_10_FINAL_PRODUCTION_READINESS_AUDIT.md`) were investigated against actual source files (`/server.ts`, `/firestore.rules`, `/firestore.indexes.json`, `/firebase.json`, and installed `firebase-tools@15.38.1` source modules under `/usr/local/lib/node_modules/firebase-tools/lib/`) and remediated in the three final sign-off documents (`PHASE_10_FINAL_ACCEPTANCE_REPORT.md`, `PHASE_10_PRODUCTION_READINESS_CHECKLIST.md`, `PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md`) after preserving byte-for-byte backups of the original documents in `.backups/phase10_2_pre_doc_remediation/`.

### Post-Remediation Audit Counts Comparison

| Classification | Pre-Remediation Count (Phase 10 Audit) | Post-Remediation Count (Phase 10.2) | Explanation of Change |
| :--- | :---: | :---: | :--- |
| **`PASS`** | 28 | **32** | `FAIL-01` (documentation command defect), `FAIL-02` (`GET /api/fees/primary-pin/status`), `FAIL-03` (named-DB CLI selector & index plan), and `FAIL-04` (Acceptance Report identifiers) are now verified and resolved in documentation. |
| **`FAIL`** | 4 | **0** | All 4 documentation and runbook command defects have been eliminated. |
| **`BLOCKED`** | 2 | **3** | `BLOCKED-01` (Production server `FIREBASE_SERVICE_ACCOUNT_KEY` + `FIREBASE_DATABASE_ID` binding), `BLOCKED-02` (Pre-cutover production 15-tab backup + restore rehearsal + native `gcloud firestore export`), plus **`BLOCKED-03`** (Live pre-cutover production Ruleset export from `releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` & Owner approval of the proposed multi-database `/firebase.json` change, per Step 1 Req 6 and Step 3 Req 7). |
| **`NOT VERIFIED`** | 2 | **2** | `NOT-VERIFIED-01` (Production Primary Admin 6-digit PIN enrollment in `settings/primary_approval_security`) and `NOT-VERIFIED-02` (Production composite indexes `READY` status on `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`). |

### Distinction Between Staging Test Evidence and Documentation Verification
- **Staging Regression Test Evidence (Unchanged):** The 18 executed test suites from Phase 10 Step 9 remain unchanged at **`1,092 PASS`, `0 FAIL`, `6 BLOCKED` legacy Client-SDK tests, `0 UNTESTED`**, with `518/518` Firestore Emulator assertions and `365/365` live staging probes passing against `shikshantar-academy-staging` (`(default)` database, Ruleset ID `0c414f00-7bf1-4c07-ba14-29107794b5e2`).
- **Phase 10.2 Documentation & CLI Syntax Verification:** Phase 10.2 verified and corrected the documentation, runbook commands, endpoint paths, and collection/rule identifiers without executing any production deployment or modifying application code, `firestore.rules`, or `firebase.json`.

---

## 2. Preservation of Original Documents & SHA-256 Hash Inventory

Before any edits were applied, the three original documents were copied into `.backups/phase10_2_pre_doc_remediation/`:

| File Path | Pre-Remediation SHA-256 (Preserved in `.backups/phase10_2_pre_doc_remediation/`) | Post-Remediation SHA-256 | Modified in Phase 10.2? |
| :--- | :--- | :--- | :---: |
| `/PHASE_10_FINAL_ACCEPTANCE_REPORT.md` | `ad8d15a8e62b3197f924ef3a278a4da089ca858a882054c67484f554480850b8` | `3fa3372873b7dd3f81eed13540b3c063d71a10f83f867dfa2c98ea7b2f0a015a` | **YES (`FAIL-04`)** |
| `/PHASE_10_PRODUCTION_READINESS_CHECKLIST.md` | `31c450eb87700400832aaef43eba4aca84fb6f346d23469448305bf1c22e8858` | `7911585ce0a3eda6df75d23d4efc6d9bda9b13cdd41badf44841962df76703d8` | **YES (`FAIL-01`–`04`)** |
| `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` | `206dca3ad92dd1a0d175217e512d1ebeffa92798869aa026a19723f5d25156df` | `635d3cba8bb844437d7be2fd5b2e7538985fd963281ecb78cdff451d7436b017` | **YES (`FAIL-01`–`03`)** |
| `/firestore.rules` | `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454` | `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454` | **NO (Untouched)** |
| `/.backups/phase10_step8b_baseline/firestore.rules` | `946e7475d41a731bbd69799c58fe8f4b664e0165e62efc0d9a1d5685ba3074c1` | `946e7475d41a731bbd69799c58fe8f4b664e0165e62efc0d9a1d5685ba3074c1` | **NO (Untouched)** |
| `/firebase.json` | `10cf7a03081ec204f6b408f8e8291e8d213a0c102afac7a91a9285f61a23ad6d` | `10cf7a03081ec204f6b408f8e8291e8d213a0c102afac7a91a9285f61a23ad6d` | **NO (Untouched)** |
| `/.firebaserc` | `a5c5078d4d8a43cbaaecae64db815ddc7cadcf683319f347f1e8a4b7de535e11` | `a5c5078d4d8a43cbaaecae64db815ddc7cadcf683319f347f1e8a4b7de535e11` | **NO (Untouched)** |
| `/firebase-applet-config.json` | `e825873402f9702cdf5a53c6a038d9d0ebf1d7b2610501f66f4572a7fd227fba` | `e825873402f9702cdf5a53c6a038d9d0ebf1d7b2610501f66f4572a7fd227fba` | **NO (Untouched)** |
| `/firebase-applet-config.staging.json` | `a94410e71bf323bc64b8cadaafd87b7c88d94dabf4d8c4bf0fe1b569e3333ae4` | `a94410e71bf323bc64b8cadaafd87b7c88d94dabf4d8c4bf0fe1b569e3333ae4` | **NO (Untouched)** |
| `/firestore.indexes.json` | `463d6123aba494d1594216d6a07b81eced6e9955d5d2d80479e323ff9329b4ab` | `463d6123aba494d1594216d6a07b81eced6e9955d5d2d80479e323ff9329b4ab` | **NO (Untouched)** |
| `/server.ts` | `660ab12505f40d1555dd1933a9dec53db9dcde42d78071ef4089855ee657dee3` | `660ab12505f40d1555dd1933a9dec53db9dcde42d78071ef4089855ee657dee3` | **NO (Untouched)** |
| `/api/_lib/auth.ts` | `9ba896a5cd9c8692ce99c5b3607d8798136256dd033b4be3d4d7e3ea8b08619a` | `9ba896a5cd9c8692ce99c5b3607d8798136256dd033b4be3d4d7e3ea8b08619a` | **NO (Untouched)** |

---

## 3. Step-by-Step Evidence & Before/After Remediation Details

### 3.1 STEP 1 — `FAIL-01`: Fix Rollback Procedure

#### Evidence Inspected
1. **Repository Historical Rules Baselines (`.backups/`):**
   - `/.backups/phase10_step8b_baseline/firestore.rules` (and `/.backups/phase10_step6_baseline/firestore.rules`): `46,436` bytes, SHA-256 `946e7475d41a731bbd69799c58fe8f4b664e0165e62efc0d9a1d5685ba3074c1` (local repository pre-Step-8B baseline).
   - `/.backups/phase10_step8b_baseline/firestore.rules.live_staging_pre_deploy`: `44,551` bytes, SHA-256 `6c116b5472190cc81b476116086bc59a698820a1e840f467def3734e4844b7b1` (live `shikshantar-academy-staging` `(default)` database ruleset prior to Step 8B).
   - `/firestore.rules` (and `/.backups/phase10_step8b_baseline/firestore.rules.hardened_step8b`): `42,944` bytes, SHA-256 `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454` (hardened Phase 10 Step 8B ruleset).
2. **Firebase CLI Rules Release Architecture (`/usr/local/lib/node_modules/firebase-tools/lib/gcp/rules.js` & `lib/rulesDeploy.js`):**
   - In `firebase-tools@15.38.1`, named Firestore databases bind their active Ruleset to release resource path:
     `projects/<projectId>/releases/cloud.firestore/<databaseId>`
     For production, the exact release resource name is:
     `projects/project-4b410c97-a152-49e7-940/releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`
   - Important finding: `admin.securityRules().getFirestoreRuleset()` in `firebase-admin` queries only `releases/cloud.firestore` (the `(default)` database) and cannot retrieve the release for a named database. Named-database release retrieval requires `GET https://firebaserules.googleapis.com/v1/projects/project-4b410c97-a152-49e7-940/releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` followed by `GET https://firebaserules.googleapis.com/v1/${rulesetName}`.
3. **Live Production Ruleset Accessibility in This Environment:**
   - Inspection of the container environment confirmed that the active `FIREBASE_SERVICE_ACCOUNT_KEY` belongs exclusively to `shikshantar-academy-staging` (`firebase-adminsdk-fbsvc@shikshantar-academy-staging.iam.gserviceaccount.com`). No production credentials for `project-4b410c97-a152-49e7-940` are loaded in the workspace.
   - Therefore, in strict compliance with **Step 1 Requirement 6** (*"If historical Ruleset retrieval cannot be verified, mark the rollback procedure BLOCKED. Do not invent a command"*), live pre-cutover production Ruleset retrieval and rollback readiness are explicitly marked **`BLOCKED` (`BLOCKED-03`)** until production credentials and Owner authorization are provided at cutover time.

#### Before vs. After References (`PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` & `PHASE_10_PRODUCTION_READINESS_CHECKLIST.md`)
- **Before (`PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md:122–129, 214–216`):**
  - Step C2 ran `cp firestore.rules .backups/production_pre_phase10_cutover/firestore.rules.phase10_candidate` (copying the new Phase 10 Step 8B ruleset `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`).
  - Phase G (`L214–215`) instructed the operator to restore the file saved in Step C2 and redeploy it.
- **After (`PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md:122–176, 300–337` & `PHASE_10_PRODUCTION_READINESS_CHECKLIST.md:15, 76`):**
  - Removed `cp firestore.rules .backups/production_pre_phase10_cutover/firestore.rules.phase10_candidate`.
  - Documented the verified local pre-Step-8B baseline file (`.backups/phase10_step8b_baseline/firestore.rules`, SHA-256 `946e7475d41a731bbd69799c58fe8f4b664e0165e62efc0d9a1d5685ba3074c1`).
  - Specified the exact Firebase Rules REST API commands (`GET .../releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` and `GET .../${PROD_PRE_CUTOVER_RULESET_NAME}`) to export the live production ruleset to `.backups/production_pre_phase10_cutover/firestore.rules.prod_live_pre_cutover` and `pre_cutover_ruleset_name.txt`.
  - Added a mandatory **fail-closed hash guard** in both Step C2 and Phase G (`if [ "${ROLLBACK_HASH}" = "1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454" ]; then exit 1; fi`) that aborts immediately if the rollback file hash matches the new Phase 10 Step 8B ruleset.
  - Marked Step C2, Phase G, and Checklist gates `BKP-03` / `ROL-01` as **`BLOCKED` (`BLOCKED-03`)** until executed with authorized production credentials.

---

### 3.2 STEP 2 — `FAIL-02`: Correct Primary Admin Status Endpoint

#### Evidence Inspected (`/server.ts:12964–12990`)
- **Actual Route:** `app.get('/api/fees/primary-pin/status', rateLimiter(60, 60000), async (req: Request, res: Response) => { ... })` at `/server.ts:12964`.
- **Authentication Requirements:** Calls `const adminUser = await requireAdminAuth(req, res);` (`/server.ts:12966`), requiring a valid Firebase ID token in `Authorization: Bearer <token>` for an authenticated Admin user (`HTTP 401` if unauthenticated; `HTTP 403` if non-admin).
- **Non-Mutating Verification:** Performs only two Firestore reads (`db.collection('settings').doc('primary_approval_security').get()` and `db.collection('settings').doc('fee_policy').get()` at `/server.ts:12969–12972`). Performs zero writes and never exposes `hashHex` or `saltHex`.
- **Response Structure (`/server.ts:12977–12985`):**
  ```json
  {
    "configured": true,
    "locked": false,
    "remainingLockMs": 0,
    "failedAttempts": 0,
    "maxPinFailures": 5,
    "setAtIso": "2026-12-09T...",
    "setByEmail": "rahulsah4534@gmail.com"
  }
  ```

#### Before vs. After References (`PHASE_10_PRODUCTION_READINESS_CHECKLIST.md` & `PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md`)
- **Before:**
  - `PHASE_10_PRODUCTION_READINESS_CHECKLIST.md:43` (`APR-01`): `Primary Admin status check (GET /api/security/primary-approval/status) returns configured: true in production.`
  - `PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md:202` (Phase F Step 3): `Log in as Primary Admin and verify GET /api/security/primary-approval/status returns 200 OK with configured: true.`
- **After:**
  - `PHASE_10_PRODUCTION_READINESS_CHECKLIST.md:40` (`APR-01`) & `L69` (`SMK-01`): `Authenticated Admin status check (GET /api/fees/primary-pin/status, /server.ts:12964) returns HTTP 200 with { "configured": true, "locked": false } in production.`
  - `PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md:288–295` (Phase F Step 3): Updated to `GET /api/fees/primary-pin/status` with `Authorization: Bearer ${PRIMARY_ADMIN_ID_TOKEN}` and documented the exact response fields (`configured: true`, `locked: false`, `remainingLockMs: 0`, `failedAttempts: 0`, `maxPinFailures: 5`).

---

### 3.3 STEP 3 — `FAIL-03`: Named Firestore Database and Index Deployment

#### Evidence Inspected
1. **Installed Firebase CLI Version & Implementation:**
   - Installed version verified via `npx firebase-tools --version`: **`15.38.1`**.
   - Inspected `/usr/local/lib/node_modules/firebase-tools/lib/deploy/firestore/index.js`, `prepare.js`, `deploy.js`, `release.js`, and `/usr/local/lib/node_modules/firebase-tools/lib/firestore/fsConfig.js`.
   - In `fsConfig.js`:
     - `parseFirestoreSelection(only)` supports exact database-scoped deploy targets:
       `"firestore"`, `"firestore:<databaseId|target>"`, `"firestore:<databaseId|target>:rules"`, `"firestore:<databaseId|target>:indexes"`, `"firestore:rules"`, or `"firestore:indexes"`.
     - If `/firebase.json` `"firestore"` is a single object without `"database"`, `fsConfig.js` defaults `databaseId` to `"(default)"`.
     - If `/firebase.json` `"firestore"` is an array of database objects:
       ```json
       {
         "firestore": [
           {
             "database": "(default)",
             "rules": "firestore.rules",
             "indexes": "firestore.indexes.json"
           },
           {
             "database": "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22",
             "rules": "firestore.rules",
             "indexes": "firestore.indexes.json"
           }
         ]
       }
       ```
       then:
       - `npx firebase-tools deploy --only firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:indexes --project project-4b410c97-a152-49e7-940` deploys **only** `firestore.indexes.json` to `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`.
       - `npx firebase-tools deploy --only firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:rules --project project-4b410c97-a152-49e7-940` deploys **only** `firestore.rules` to `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`.
       - Crucially, if someone runs `--only firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:rules` before `/firebase.json` is updated, `fsConfig.getFirestoreConfig()` throws `FirebaseError: Could not find configurations in firebase.json for the following database targets: ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` (`exit: 1`), **failing closed** instead of deploying to `(default)`.
   - Inspected `npx firebase-tools firestore:indexes --help`: verified that `--database <databaseId>` is supported (`npx firebase-tools firestore:indexes --database ai-studio-2507c181-4e37-4730-b71a-25b639c27e22 --project project-4b410c97-a152-49e7-940 --pretty`).
2. **Exact Index Count Verification in `/firestore.indexes.json` (`L1–104`):**
   - Direct inspection of `/firestore.indexes.json` (104 lines, SHA-256 `463d6123aba494d1594216d6a07b81eced6e9955d5d2d80479e323ff9329b4ab`) proved that the file contains:
     - **`11` composite index definitions** in `"indexes"` (`users` x4, `student_enrollments` x1, `student_advances` x1, `results` x2, `resultSummary` x1, `notification_outbox` x2), plus
     - **`1` `fieldOverrides` definition** on `records.examId` containing **`3` single-field index entries** (`ASCENDING COLLECTION`, `ASCENDING COLLECTION_GROUP`, `DESCENDING COLLECTION_GROUP`) — totaling **12 top-level entries / 14 index definitions** (correcting the earlier unverified estimate of 15).
3. **Separate Proposed Configuration Change (`/firebase.json` Kept Untouched):**
   - In accordance with **Step 3 Requirement 7** (*"Do not modify `firebase.json` automatically during this documentation-only remediation. If configuration changes are required, document the exact proposed change separately and wait for approval"*), `/firebase.json` was **not** modified (`SHA-256: 10cf7a03081ec204f6b408f8e8291e8d213a0c102afac7a91a9285f61a23ad6d`). The exact proposed multi-database `/firebase.json` change is documented in Section 4 below and in Phase E of `/PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` awaiting Owner approval.

#### Before vs. After References (`PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` & `PHASE_10_PRODUCTION_READINESS_CHECKLIST.md`)
- **Before (`PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md:174–179` & `PHASE_10_PRODUCTION_READINESS_CHECKLIST.md:66, 76`):**
  - Runbook Phase E used unqualified `firebase deploy --only firestore:rules --project project-4b410c97-a152-49e7-940` and omitted composite index deployment (`firestore:indexes`).
  - Checklist `ACL-02` used unqualified `firebase firestore:indexes` without `--database ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`.
- **After (`PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md:204–268, 331` & `PHASE_10_PRODUCTION_READINESS_CHECKLIST.md:60–61, 70`):**
  - Documented the exact multi-database `/firebase.json` array structure required by `firebase-tools@15.38.1`.
  - Replaced all unqualified `firestore:rules` commands with database-scoped targets:
    - Index deployment (Step E2): `npx firebase-tools deploy --only firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:indexes --project project-4b410c97-a152-49e7-940`
    - Index verification (Step E2 & `ACL-02`): `npx firebase-tools firestore:indexes --database ai-studio-2507c181-4e37-4730-b71a-25b639c27e22 --project project-4b410c97-a152-49e7-940 --pretty`
    - Rules deployment (Step E3 & `ACL-01`): `npx firebase-tools deploy --only firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:rules --project project-4b410c97-a152-49e7-940`

---

### 3.4 STEP 4 — `FAIL-04`: Correct Acceptance Report Identifiers

#### Evidence Inspected (`/firestore.rules` & `/server.ts`)
Each of the 7 outdated identifiers was verified against `/firestore.rules` (`SHA-256: 1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`) and `/server.ts`:

| Outdated Identifier in Pre-Remediation Docs | Actual Verified Source Identifier & Location | Before Reference -> After Reference |
| :--- | :--- | :--- |
| `isNonFinancialAuditLog` | `/firestore.rules:902–905` (`match /audit_logs/{logId} { allow read: if isAdmin(); allow create, update, delete: if false; }`) & `L897–900` (`ledger_audit_logs/{logId}`: `allow create, update, delete: if false;`); server endpoint `POST /api/audit/log` (`/server.ts:8197`). | `PHASE_10_FINAL_ACCEPTANCE_REPORT.md:38` & `PHASE_10_PRODUCTION_READINESS_CHECKLIST.md:67` (`ACL-03`) updated to cite `audit_logs` and `ledger_audit_logs` `allow create, update, delete: if false;`. |
| `isNonFinancialDocumentSequenceId` | `/firestore.rules:907–915` (`match /document_sequences/{sequenceId}`: `allow create, update: if isAdmin() && (sequenceId in ['SEQ_STUDENT', 'SEQ_TEACHER', 'SEQ_ADMIN'] \|\| sequenceId.matches('^SEQ_ENR_[0-9]{4}$') \|\| sequenceId.matches('^RCP_[0-9]{4}$')); allow delete: if false;`). | `PHASE_10_FINAL_ACCEPTANCE_REPORT.md:48` (Item 11) updated to cite the exact `document_sequences/{sequenceId}` whitelist expression at `L907–915`. |
| `primary_approval_otps` & `primary_approval_sessions` (and `primary_approval_audit_logs`) | `/firestore.rules:592–597` (`settings/primary_approval_security`), `/firestore.rules:882–885` (`fee_approval_requests/{reqId}`), and `/firestore.rules:897–905` (`ledger_audit_logs`, `audit_logs`); `/server.ts:12964–13350`. | `PHASE_10_FINAL_ACCEPTANCE_REPORT.md:134` (Section 6.4) & `PHASE_10_PRODUCTION_READINESS_CHECKLIST.md:67, 77` updated to cite `settings/primary_approval_security`, `fee_approval_requests`, `audit_logs`, and `ledger_audit_logs`. |
| `student_advance_ledger` | `/firestore.rules:851–854` (`student_advances/{advanceId}`); and for `POST /api/fees/physical-register/posting-status` at `/server.ts:25980, 25997`, `ALLOWED_COLLECTIONS = new Set(['remitBills', 'transactions', 'refund_records', 'cash_ledger'])` with statuses `'Pending'`, `'Posted'`, `'Correction Required'`. | `PHASE_10_FINAL_ACCEPTANCE_REPORT.md:50` (Step 8A row) & `L136` (Section 6.5) updated to cite `remitBills`, `transactions`, `refund_records`, `cash_ledger` and statuses `'Pending'`, `'Posted'`, `'Correction Required'`. |
| `BILL_VOID_REVERSAL` | `/server.ts:12538, 19595, 19619–19620` (`VALID_FEE_APPROVAL_OPS` and `POST /api/fees/remit-bills/void` enforce `BILL_VOID`, plus `POST_CLOSING_PAYMENT`, `DAILY_CASH_REOPEN_OVERRIDE`, `BACKDATED_MUTATION` on closed days). | `PHASE_10_FINAL_ACCEPTANCE_REPORT.md:44` (Item 7) & `PHASE_10_PRODUCTION_READINESS_CHECKLIST.md:45` (`APR-03`) updated to `BILL_VOID`. |
| `FEE_STRUCTURE_CHANGE` | `/server.ts:12548, 13874, 21679, 22062` (`VALID_FEE_APPROVAL_OPS`, `/structure-versions/publish`, `/student-fees/levy`, and `/structure-policy/save` enforce `FEE_STRUCTURE_UPDATE`). | `PHASE_10_FINAL_ACCEPTANCE_REPORT.md:47, 117` (Item 10 & Section 5 Row 2) & `PHASE_10_PRODUCTION_READINESS_CHECKLIST.md:45` (`APR-03`) updated to `FEE_STRUCTURE_UPDATE`. |

---

## 4. Proposed `/firebase.json` Configuration Change (Awaiting Owner Approval — Not Automatically Applied)

In accordance with **Step 3 Requirement 7**, `/firebase.json` was **not** modified during this documentation-only remediation. Before executing Firebase CLI commands (`npx firebase-tools deploy --only firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:indexes` or `:rules`) against production (`project-4b410c97-a152-49e7-940`), the Owner must approve replacing `/firebase.json` with:

```json
{
  "firestore": [
    {
      "database": "(default)",
      "rules": "firestore.rules",
      "indexes": "firestore.indexes.json"
    },
    {
      "database": "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22",
      "rules": "firestore.rules",
      "indexes": "firestore.indexes.json"
    }
  ]
}
```

### Offline Validation of Commands Against Installed `firebase-tools@15.38.1`
Without executing any network or deployment call, `fsConfig.getFirestoreConfig()` in `/usr/local/lib/node_modules/firebase-tools/lib/firestore/fsConfig.js` was tested directly against both the current `/firebase.json` and the proposed multi-database configuration:
1. **Current `/firebase.json` + `--only firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:rules`:**
   Throws `Could not find configurations in firebase.json for the following database targets: ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` (`exit: 1`) — confirming the command **fails closed** if `/firebase.json` has not been updated, rather than deploying to `(default)`.
2. **Proposed multi-database `/firebase.json` + `--only firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:rules`:**
   Returns `[{"database":"ai-studio-2507c181-4e37-4730-b71a-25b639c27e22","rules":"firestore.rules"}]`.
3. **Proposed multi-database `/firebase.json` + `--only firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:indexes`:**
   Returns `[{"database":"ai-studio-2507c181-4e37-4730-b71a-25b639c27e22","indexes":"firestore.indexes.json"}]`.

---

## 5. Documentation Regression Verification Results (Step 5)

1. **Stale Endpoint & Outdated Identifier Search Across All 3 Final Documents:**
   - Executed `grep -rnIE 'primary-approval/status|isNonFinancialAuditLog|isNonFinancialDocumentSequenceId|primary_approval_otps|primary_approval_sessions|primary_approval_audit_logs|student_advance_ledger|BILL_VOID_REVERSAL|FEE_STRUCTURE_CHANGE|DISCOUNT_OVERRIDE|REFUND_EXECUTION|EXCESS_REQUEST_DECISION|firestore\.rules\.phase10_candidate' PHASE_10_FINAL_ACCEPTANCE_REPORT.md PHASE_10_PRODUCTION_READINESS_CHECKLIST.md PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md`
   - **Result:** `ZERO STALE REFERENCES FOUND`.
2. **Unqualified `firebase deploy` Command Check:**
   - Every executable `firebase deploy` command in `PHASE_10_PRODUCTION_DEPLOYMENT_RUNBOOK.md` and `PHASE_10_PRODUCTION_READINESS_CHECKLIST.md` uses the explicit database-scoped target `--only firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:indexes` or `--only firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:rules` with `--project project-4b410c97-a152-49e7-940`. No command can accidentally target `(default)` on production.
3. **Strict Non-Modification Confirmation:**
   - Application source code (`/server.ts`, `/api/**`, `/src/**`): **NOT MODIFIED**.
   - Firestore Security Rules (`/firestore.rules`, SHA-256 `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`): **NOT MODIFIED**.
   - Firebase configuration (`/firebase.json`, `/.firebaserc`, `/firebase-applet-config.json`, `/firebase-applet-config.staging.json`, `/firestore.indexes.json`): **NOT MODIFIED**.
   - Staging financial data (`shikshantar-academy-staging`): **NOT MODIFIED**.
   - Production data & resources (`project-4b410c97-a152-49e7-940` / `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`): **NOT MODIFIED (0 deployments, 0 reads, 0 writes)**.
