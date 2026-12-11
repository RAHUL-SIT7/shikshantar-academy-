# SHIKSHANTAR ACADEMY ERP — PHASE 10 PRODUCTION DEPLOYMENT RUNBOOK

**Document Date:** `2026-12-09T22:02:00-08:00`  
**Status:** **PREPARED FOR OWNER REVIEW — DO NOT EXECUTE WITHOUT EXPLICIT OWNER AUTHORIZATION**  
**Verified Repository Configuration Files Inspected:**
- `/.firebaserc` (`staging`: `shikshantar-academy-staging`; `production_readonly_do_not_deploy`: `project-4b410c97-a152-49e7-940`)
- `/firebase.json` (`firestore.rules`, `firestore.indexes.json`)
- `/firebase-applet-config.json` (Production `projectId`: `project-4b410c97-a152-49e7-940`, named `firestoreDatabaseId`: `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`)
- `/firebase-applet-config.staging.json` (Staging `projectId`: `shikshantar-academy-staging`, `firestoreDatabaseId`: `(default)`)
- `/firestore.rules` (Verified SHA-256: `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`)
- `/package.json`, `/server.ts`, `/src/firebase.ts`, `/.env.example`, `/vercel.json`

---

## 0. Mandatory Authorization Boundary

Every step in this runbook that interacts with the production Firebase project (`project-4b410c97-a152-49e7-940`), the production named Firestore database (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`), or the production hosting environment is explicitly marked:

> **`[REQUIRES EXPLICIT OWNER AUTHORIZATION — PRODUCTION ACTION]`**

No command marked with this tag may be executed unless the Academy Owner issues written authorization for production cutover.

---

## Phase A — Local Pre-Flight & Artifact Integrity Verification (Read-Only, Safe to Run Anytime)

### Step A1: Verify Local `firestore.rules` SHA-256 Hash
Verify that `/firestore.rules` matches the exact Step 8B staging-verified SHA-256 hash (`1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`):

```bash
sha256sum firestore.rules
```

**Expected Output:**
```text
1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454  firestore.rules
```
*If the hash differs by even 1 character, STOP immediately.*

### Step A2: Verify TypeScript Type-Checking & Production Bundle Build
Verify `package.json` scripts (`lint` and `build`) succeed cleanly:

```bash
npm run lint
npm run build
```

**Expected Output:**
- `npm run lint` (`tsc --noEmit`): exits `0` with zero errors.
- `npm run build` (`vite build`): exits `0` and produces `dist/`.

### Step A3: Run Final Consolidated Phase 10 Security Regression Suite
```bash
npx tsx tests/fee/test_phase10_security_remediation.ts
```

**Expected Output:**
```text
PHASE 10 CONSOLIDATED SECURITY REMEDIATION SUITE SUMMARY: 16/16 PASSED
```

---

## Phase B — Production Environment Variable & IAM Pre-Cutover Verification

> **`[REQUIRES EXPLICIT OWNER AUTHORIZATION — PRODUCTION ACTION]`**

### Critical Repository Configuration Fact (`server.ts:251–302` & `src/firebase.ts:38–93`)
In `firebase-applet-config.json`, production uses a **named Firestore database**:
- Production Project ID: `project-4b410c97-a152-49e7-940`
- Production Firestore Database ID: `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`

In `server.ts:283–288` (`loadServerFirebaseConfig()`), if `FIREBASE_SERVICE_ACCOUNT_KEY` or `FIREBASE_PROJECT_ID` is set in `process.env`, the server resolves `firestoreDatabaseId` as:
```ts
firestoreDatabaseId: explicitEnvDatabaseId || '(default)'
```
where `explicitEnvDatabaseId` reads `process.env.FIREBASE_DATABASE_ID`. Therefore, in production you **MUST** explicitly set `FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` so `server.ts` connects to the named database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` rather than `(default)`.

### Step B1: Required Production Environment Variables
Verify the following environment variables are configured in the production runtime before cutover:

```dotenv
NODE_ENV="production"
REQUIRE_ISOLATED_STAGING="false"
ALLOW_CROSS_PROJECT_TOKEN_BRIDGE="false"

# Explicit Production Firebase Project & Named Database Binding
FIREBASE_PROJECT_ID="project-4b410c97-a152-49e7-940"
FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"
VITE_FIREBASE_PROJECT_ID="project-4b410c97-a152-49e7-940"
VITE_FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"

# Production Server Admin SDK & Security Secrets
FIREBASE_SERVICE_ACCOUNT_KEY="<production-service-account-json-for-project-4b410c97-a152-49e7-940>"
CAPTCHA_HMAC_SECRET="<strong-32+-byte-random-secret>"
DEVICE_SECURITY_SECRET="<strong-32+-byte-random-secret>"
TURNSTILE_SECRET_KEY="<cloudflare-turnstile-production-secret-key>"
VITE_TURNSTILE_SITE_KEY="<cloudflare-turnstile-production-site-key>"
RESEND_API_KEY="<production-resend-api-key>"
SMTP_FROM="securityalerts@shikshantaracademy.edu.np"
SMTP_FROM_RESULTS="results@shikshantaracademy.edu.np"
CRON_SECRET="<strong-random-cron-secret>"

# Production Google Sheets 15-Tab Backup Configuration
GOOGLE_SHEETS_SERVICE_ACCOUNT_KEY="<google-sheets-backup-service-account-json>"
GOOGLE_BACKUP_SPREADSHEET_ID="<production-backup-spreadsheet-id>"
GOOGLE_BACKUP_DRIVE_FOLDER_ID="<production-backup-drive-folder-id>"
```

---

## Phase C — Pre-Cutover Production Backup & Rules Baseline Snapshot

> **`[REQUIRES EXPLICIT OWNER AUTHORIZATION — PRODUCTION ACTION]`**

### Step C1: Export Pre-Cutover 15-Tab Production Backup & Verify Restore Rehearsal
1. Log in to the current production portal as Primary Admin (`rahulsah4534@gmail.com`).
2. Trigger a full 15-tab Google Sheets + JSON snapshot backup from the Backup & Restore Control Center.
3. Record the `backupJobId`, `spreadsheetId`, and canonical `sha256Checksum`.
4. Run the non-destructive Restore Rehearsal check on the exported JSON bundle and confirm `checksumVerified: true` and `academicYearConsistent: true`.

### Step C2: Retrieve & Archive Live Pre-Cutover Production Firestore Ruleset (`[BLOCKED UNTIL PRODUCTION CREDENTIALS & OWNER AUTHORIZATION PROVIDED]`)

> **CRITICAL SAFETY RULE (`FAIL-01` Remediation):** Do **NOT** copy the workspace `firestore.rules` as the rollback baseline—the workspace `firestore.rules` (`SHA-256: 1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`) is already the *new* Phase 10 Step 8B hardened ruleset.

1. **Verified Local Repository Pre-Step-8B Baseline:**
   The repository preserves the pre-Step-8B baseline ruleset at `.backups/phase10_step8b_baseline/firestore.rules` (and `.backups/phase10_step6_baseline/firestore.rules`):
   - **Pre-Step-8B Baseline SHA-256:** `946e7475d41a731bbd69799c58fe8f4b664e0165e62efc0d9a1d5685ba3074c1`
   - **Staging Pre-Deploy Live Snapshot (`.backups/phase10_step8b_baseline/firestore.rules.live_staging_pre_deploy`) SHA-256:** `6c116b5472190cc81b476116086bc59a698820a1e840f467def3734e4844b7b1`
2. **Live Pre-Cutover Production Ruleset Retrieval Status:** **`BLOCKED` (`BLOCKED-03`)**
   Because the development/staging environment holds only `shikshantar-academy-staging` credentials and production (`project-4b410c97-a152-49e7-940`) is strictly isolated, live retrieval of the active production Ruleset on named database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` cannot be executed prior to Owner authorization.
3. **Mandatory Pre-Cutover Retrieval Procedure (Execute with Production Credentials Before Phase E):**
   In `firebase-tools@15.38.1` (`lib/gcp/rules.js`), named database releases are bound at resource path:
   `projects/project-4b410c97-a152-49e7-940/releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`
   *(Note: `admin.securityRules().getFirestoreRuleset()` without a release path queries `(default)` and must NOT be used for the named production database).*
   Before deploying Phase 10 Rules, export the live production release and ruleset source from `project-4b410c97-a152-49e7-940` / `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`:
   ```bash
   mkdir -p .backups/production_pre_phase10_cutover

   # 1. Verify the local pre-Step-8B baseline file exists and matches its known hash:
   sha256sum .backups/phase10_step8b_baseline/firestore.rules
   # Expected: 946e7475d41a731bbd69799c58fe8f4b664e0165e62efc0d9a1d5685ba3074c1

   # 2. Using an authorized production access token for project-4b410c97-a152-49e7-940,
   #    fetch the active release for named database ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:
   curl -fsS -H "Authorization: Bearer ${PROD_GCP_ACCESS_TOKEN}" \
     "https://firebaserules.googleapis.com/v1/projects/project-4b410c97-a152-49e7-940/releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22" \
     -o .backups/production_pre_phase10_cutover/active_release.json

   # 3. Extract the active rulesetName (e.g. projects/project-4b410c97-a152-49e7-940/rulesets/<RULESET_UUID>)
   #    and export its exactfirestore.rules source:
   PROD_PRE_CUTOVER_RULESET_NAME="$(node -e 'const r=JSON.parse(require("fs").readFileSync(".backups/production_pre_phase10_cutover/active_release.json","utf8")); if(!r.rulesetName) process.exit(1); console.log(r.rulesetName);')"
   echo "${PROD_PRE_CUTOVER_RULESET_NAME}" > .backups/production_pre_phase10_cutover/pre_cutover_ruleset_name.txt

   curl -fsS -H "Authorization: Bearer ${PROD_GCP_ACCESS_TOKEN}" \
     "https://firebaserules.googleapis.com/v1/${PROD_PRE_CUTOVER_RULESET_NAME}" \
     -o .backups/production_pre_phase10_cutover/active_ruleset.json

   node -e '
     const fs = require("fs");
     const rs = JSON.parse(fs.readFileSync(".backups/production_pre_phase10_cutover/active_ruleset.json", "utf8"));
     const content = rs?.source?.files?.[0]?.content;
     if (!content) { console.error("ERROR: Missing ruleset source content"); process.exit(1); }
     fs.writeFileSync(".backups/production_pre_phase10_cutover/firestore.rules.prod_live_pre_cutover", content, "utf8");
   '

   # 4. Mandatory Hash Guard: Verify exported pre-cutover rules file is non-empty and is NOT the new Phase 10 Step 8B ruleset:
   EXPORTED_PROD_HASH="$(sha256sum .backups/production_pre_phase10_cutover/firestore.rules.prod_live_pre_cutover | awk '{print $1}')"
   echo "Exported pre-cutover production rules SHA-256: ${EXPORTED_PROD_HASH}"
   if [ "${EXPORTED_PROD_HASH}" = "1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454" ]; then
     echo "FATAL: Exported ruleset hash equals the new Phase 10 Step 8B hash. Do NOT overwrite rollback baseline!"
     exit 1
   fi
   ```
   *If Step C2 live Ruleset retrieval fails or cannot be verified against `project-4b410c97-a152-49e7-940` / `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`, STOP — do not proceed to Phase E.*

---

## Phase D — Production Application Code & Server Endpoint Deployment

> **`[REQUIRES EXPLICIT OWNER AUTHORIZATION — PRODUCTION ACTION]`**

**Deployment Order Rule:** Always deploy the Phase 10 server application (`server.ts` and frontend bundle) and verify server Admin SDK database connectivity **BEFORE** deploying the Step 8B Zero-Client-Write `firestore.rules`. This guarantees that the new `/api/fees/*` endpoints are live before direct Client-SDK writes are turned off.

### Step D1: Deploy Application Code to Production Runtime
1. Build and verify the production bundle:
   ```bash
   npm run lint && npm run build
   ```
2. Deploy the full-stack Node/Express application (`server.ts` + `dist/`) to the production hosting environment (AI Studio Publish / Cloud Run running `"start": "node server.ts"`).
   *(Note: Do not use the legacy `/vercel.json` -> `/api/index.ts` stub for `/api/fees/*` routes; production must run `server.ts`).*
3. Verify the production server is healthy and bound to `project-4b410c97-a152-49e7-940` and named database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`:
   ```bash
   curl -fsS https://<PRODUCTION_APP_DOMAIN>/api/health
   ```
   Confirm server startup logs show:
   `Firebase Admin initialized successfully. Project: project-4b410c97-a152-49e7-940 | Database: ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`

---

## Phase E — Production Firestore Rules & Composite Indexes Cutover

> **`[REQUIRES EXPLICIT OWNER AUTHORIZATION — PRODUCTION ACTION]`**

### Important Note on Named Database Rules & Indexes Deployment (`firebase.json` & `firebase-tools@15.38.1`)
Currently, `/firebase.json` contains a single-database object without a `"database"` property:
```json
{
  "firestore": {
    "rules": "firestore.rules",
    "indexes": "firestore.indexes.json"
  }
}
```
Per `/usr/local/lib/node_modules/firebase-tools/lib/firestore/fsConfig.js` (verified in installed `firebase-tools@15.38.1`), when `"database"` is omitted in `/firebase.json`, `firebase-tools` defaults `databaseId` to `"(default)"`. Running an unqualified `firebase deploy --only firestore:rules` or `firebase deploy --only firestore:indexes` against the current `/firebase.json` would deploy to `(default)` instead of the production named database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`.

#### Required `firebase.json` Change Before Running Firebase CLI Against Production (Requires Owner Approval)
Before running any Firebase CLI deployment targeting `project-4b410c97-a152-49e7-940`, update `/firebase.json` to the multi-database array format supported by `firebase-tools@15.38.1` (`lib/deploy/firestore/index.js` & `lib/firestore/fsConfig.js`):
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
With this configuration, `firebase-tools@15.38.1` supports the database-scoped target syntax:
- `--only firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:rules` (deploys Rules **only** to `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`)
- `--only firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:indexes` (deploys `firestore.indexes.json` **only** to `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`)
- If `/firebase.json` has *not* been updated, passing `--only firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:rules` fails closed with `Could not find configurations in firebase.json for the following database targets: ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` (`exit: 1`) rather than deploying to `(default)`.

### Step E1: Re-Verify `firestore.rules` SHA-256 and `firestore.indexes.json` Integrity Prior to Cutover
1. Verify `firestore.rules` SHA-256:
   ```bash
   sha256sum firestore.rules
   # MUST EQUAL: 1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454
   ```
2. Verify `/firestore.indexes.json` contains all **11 composite index definitions** (`users` x4, `student_enrollments` x1, `student_advances` x1, `results` x2, `resultSummary` x1, `notification_outbox` x2) and **1 `fieldOverrides` entry** (`records.examId` with **3 single-field index scopes**, totaling 14 index specification entries across 12 top-level definitions):
   ```bash
   node -e 'const idx=JSON.parse(require("fs").readFileSync("firestore.indexes.json","utf8")); console.log("composite indexes:", idx.indexes.length, "fieldOverrides:", idx.fieldOverrides.length); if(idx.indexes.length!==11 || idx.fieldOverrides.length!==1) process.exit(1);'
   ```

### Step E2: Deploy Composite Indexes (`firestore.indexes.json`) to Named Database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`
After applying the approved multi-database `/firebase.json` configuration above, deploy composite indexes strictly to `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`:
```bash
npx firebase-tools deploy --only firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:indexes --project project-4b410c97-a152-49e7-940
```
Verify index deployment on the named database using the verified `--database` flag of `firebase firestore:indexes`:
```bash
npx firebase-tools firestore:indexes --database ai-studio-2507c181-4e37-4730-b71a-25b639c27e22 --project project-4b410c97-a152-49e7-940 --pretty
```

### Step E3: Deploy `firestore.rules` to Named Database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`
- **Option 1 (Via Firebase CLI with Database-Scoped Selector — Never Use Unqualified `firestore:rules`):**
  ```bash
  npx firebase-tools deploy --only firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:rules --project project-4b410c97-a152-49e7-940
  ```
- **Option 2 (Inside AI Studio Workspace):** Use the AI Studio `deploy_firebase` tool (which reads `/firebase-applet-config.json` and targets `projectId: "project-4b410c97-a152-49e7-940"`, `firestoreDatabaseId: "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"`), then verify via the Firebase Rules REST API (`GET https://firebaserules.googleapis.com/v1/projects/project-4b410c97-a152-49e7-940/releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) that the active ruleset on `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` has SHA-256 `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`.

---

## Phase F — Non-Mutating Production Post-Deployment Smoke Verification

> **`[REQUIRES EXPLICIT OWNER AUTHORIZATION — PRODUCTION ACTION]`**

Do **not** create synthetic financial transactions, synthetic bills, or synthetic cash closings in production. Verify production enforcement using strictly non-mutating boundary checks:

1. **Health & Security Headers Check:**
   ```bash
   curl -I https://<PRODUCTION_APP_DOMAIN>/api/health
   ```
   Verify `HTTP 200`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`.
2. **Unauthenticated Financial Endpoint Rejection (`HTTP 401`):**
   ```bash
   curl -i -X POST https://<PRODUCTION_APP_DOMAIN>/api/fees/daily-closing/submit \
     -H "Content-Type: application/json" \
     -d '{"dateBS":"2083-01-01","physicalCashCount":0}'
   ```
   Verify response is `HTTP 401` (`UNAUTHENTICATED`).
3. **Primary Admin Approval PIN Status Check (`HTTP 200`, Non-Mutating `GET /api/fees/primary-pin/status`):**
   Using an authenticated Admin Bearer token (`requireAdminAuth` in `/server.ts:12964–12990`), call:
   ```bash
   curl -fsS https://<PRODUCTION_APP_DOMAIN>/api/fees/primary-pin/status \
     -H "Authorization: Bearer ${PRIMARY_ADMIN_ID_TOKEN}"
   ```
   Verify response is `HTTP 200 OK` with JSON fields `{ "configured": true, "locked": false, "remainingLockMs": 0, "failedAttempts": 0, "maxPinFailures": 5 }` (confirming `settings/primary_approval_security` has an enrolled scrypt PIN without mutating any state or exposing `hashHex`/`saltHex`).
4. **Client-SDK Direct Financial Write Denial (`PERMISSION_DENIED`):**
   Verify that attempting a direct Client-SDK write to `transactions` or `studentFees` on database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` is rejected by Firestore Rules with `PERMISSION_DENIED` while server `/api/fees/*` reads and authorized workflows function normally.

---

## Phase G — Emergency Rollback Procedure (`[BLOCKED UNTIL STEP C2 PRE-CUTOVER RULESET EXPORT IS COMPLETED]`)

> **`[REQUIRES EXPLICIT OWNER AUTHORIZATION — PRODUCTION ACTION]`**

If any post-deployment smoke test fails or if `server.ts` encounters an Admin SDK IAM permission error on `project-4b410c97-a152-49e7-940`:

1. **Immediate Firestore Rules Rollback on Named Database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`:**
   - **Method A (Instant Release Pointer Rollback to Pre-Cutover Ruleset ID Recorded in Step C2):**
     Re-bind the named database release `projects/project-4b410c97-a152-49e7-940/releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` back to the pre-cutover `rulesetName` saved in `.backups/production_pre_phase10_cutover/pre_cutover_ruleset_name.txt`:
     ```bash
     PROD_PRE_CUTOVER_RULESET_NAME="$(cat .backups/production_pre_phase10_cutover/pre_cutover_ruleset_name.txt)"
     test -n "${PROD_PRE_CUTOVER_RULESET_NAME}"
     curl -fsS -X PATCH \
       -H "Authorization: Bearer ${PROD_GCP_ACCESS_TOKEN}" \
       -H "Content-Type: application/json" \
       "https://firebaserules.googleapis.com/v1/projects/project-4b410c97-a152-49e7-940/releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22" \
       -d "{\"release\":{\"name\":\"projects/project-4b410c97-a152-49e7-940/releases/cloud.firestore/ai-studio-2507c181-4e37-4730-b71a-25b639c27e22\",\"rulesetName\":\"${PROD_PRE_CUTOVER_RULESET_NAME}\"}}"
     ```
   - **Method B (Redeploy Exported Pre-Cutover Rules File or Pre-Step-8B Baseline File with Mandatory Hash Guard):**
     If redeploying via Firebase CLI, restore `.backups/production_pre_phase10_cutover/firestore.rules.prod_live_pre_cutover` (or the verified local pre-Step-8B baseline `.backups/phase10_step8b_baseline/firestore.rules` with SHA-256 `946e7475d41a731bbd69799c58fe8f4b664e0165e62efc0d9a1d5685ba3074c1`), enforce the hash guard proving it is **NOT** `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`, and deploy specifically to `firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:rules`:
     ```bash
     ROLLBACK_SOURCE=".backups/production_pre_phase10_cutover/firestore.rules.prod_live_pre_cutover"
     if [ ! -f "${ROLLBACK_SOURCE}" ]; then
       ROLLBACK_SOURCE=".backups/phase10_step8b_baseline/firestore.rules"
     fi
     ROLLBACK_HASH="$(sha256sum "${ROLLBACK_SOURCE}" | awk '{print $1}')"
     if [ "${ROLLBACK_HASH}" = "1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454" ]; then
       echo "FATAL ABORT: Rollback file hash matches Phase 10 Step 8B ruleset! Refusing to redeploy new rules during rollback."
       exit 1
     fi
     cp "${ROLLBACK_SOURCE}" firestore.rules
     npx firebase-tools deploy --only firestore:ai-studio-2507c181-4e37-4730-b71a-25b639c27e22:rules --project project-4b410c97-a152-49e7-940
     ```
2. **Application Rollback:**
   Revert the hosting deployment to the previous production release tag.
3. **Post-Rollback Verification:**
   Re-verify `/api/health` and confirm zero financial records were corrupted against the Step C1 pre-cutover 15-tab backup checksum.
