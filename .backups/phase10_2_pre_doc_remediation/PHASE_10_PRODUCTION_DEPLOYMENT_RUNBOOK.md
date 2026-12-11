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

### Step C2: Archive Current Production Firestore Ruleset & Rules File
Before deploying any Rules to `project-4b410c97-a152-49e7-940`, query and save the active production Ruleset ID on database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` so you can roll back instantaneously if needed:

```bash
mkdir -p .backups/production_pre_phase10_cutover
cp firestore.rules .backups/production_pre_phase10_cutover/firestore.rules.phase10_candidate
sha256sum .backups/production_pre_phase10_cutover/firestore.rules.phase10_candidate
```

---

## Phase D — Production Application Code & Server Endpoint Deployment

> **`[REQUIRES EXPLICIT OWNER AUTHORIZATION — PRODUCTION ACTION]`**

**Deployment Order Rule:** Always deploy the Phase 10 server application (`server.ts` and frontend bundle) and verify server Admin SDK database connectivity **BEFORE** deploying the Step 8B Zero-Client-Write `firestore.rules`. This guarantees that the new `/api/fees/*` endpoints are live before direct Client-SDK writes are turned off.

### Step D1: Deploy Application Code to Production Runtime
1. Build and verify the production bundle:
   ```bash
   npm run lint && npm run build
   ```
2. Deploy the application (`server.ts` + `dist/`) to the production hosting environment (AI Studio Publish / Cloud Run / Vercel).
3. Verify the production server is healthy and bound to `project-4b410c97-a152-49e7-940`:
   ```bash
   curl -fsS https://<PRODUCTION_APP_DOMAIN>/api/health
   ```

---

## Phase E — Production Firestore Rules & Indexes Cutover

> **`[REQUIRES EXPLICIT OWNER AUTHORIZATION — PRODUCTION ACTION]`**

### Important Note on Named Database Rules Deployment (`firebase.json`)
Currently, `/firebase.json` contains:
```json
{
  "firestore": {
    "rules": "firestore.rules",
    "indexes": "firestore.indexes.json"
  }
}
```
This configuration targets `(default)` (used by `shikshantar-academy-staging`). Because production (`project-4b410c97-a152-49e7-940`) uses the named database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` (defined in `firebase-applet-config.json`), deploying Rules to production must target `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`:

### Step E1: Re-Verify `firestore.rules` SHA-256 Immediately Prior to Deployment
```bash
sha256sum firestore.rules
# MUST EQUAL: 1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454
```

### Step E2: Deploy `firestore.rules` to Production Named Database (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`)
- **Option 1 (Inside AI Studio Workspace):** Use the AI Studio `deploy_firebase` tool (which reads `firebase-applet-config.json` and deploys `firestore.rules` directly to `projectId: "project-4b410c97-a152-49e7-940"`, `firestoreDatabaseId: "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"`).
- **Option 2 (Via Firebase CLI):** When using the Firebase CLI outside AI Studio, specify `"database": "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` in `firebase.json` under `"firestore"` and run:
  ```bash
  firebase deploy --only firestore:rules --project project-4b410c97-a152-49e7-940
  ```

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
3. **Primary Admin Approval Status Check (`HTTP 200`):**
   Log in as Primary Admin and verify `GET /api/security/primary-approval/status` returns `200 OK` with `configured: true`.
4. **Client-SDK Direct Financial Write Denial (`PERMISSION_DENIED`):**
   Verify that attempting a direct Client-SDK write to `transactions` or `studentFees` is rejected by Firestore Rules with `PERMISSION_DENIED` while server `/api/fees/*` reads and authorized workflows function normally.

---

## Phase G — Emergency Rollback Procedure

> **`[REQUIRES EXPLICIT OWNER AUTHORIZATION — PRODUCTION ACTION]`**

If any post-deployment smoke test fails or if `server.ts` encounters an Admin SDK IAM permission error on `project-4b410c97-a152-49e7-940`:

1. **Immediate Firestore Rules Rollback:**
   Restore the pre-cutover production `firestore.rules` snapshot saved in Step C2 (`.backups/production_pre_phase10_cutover/`) and redeploy Rules to `project-4b410c97-a152-49e7-940` (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`).
2. **Application Rollback:**
   Revert the hosting deployment to the previous production release tag.
3. **Post-Rollback Verification:**
   Re-verify `/api/health` and confirm zero financial records were corrupted against the Step C1 pre-cutover 15-tab backup checksum.
