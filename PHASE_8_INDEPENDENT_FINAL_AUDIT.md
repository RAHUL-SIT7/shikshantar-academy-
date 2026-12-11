# PHASE 8 — INDEPENDENT FORENSIC VERIFICATION & FINAL ACCEPTANCE AUDIT

**Project:** Shikshantar Academy — School ERP  
**Audit Timestamp (UTC):** `2026-12-06T08:23:00Z` – `2026-12-06T08:27:13Z`  
**Audit Type:** Independent Forensic Verification (Read-Only)  
**Production Reference Identity:** Project `project-4b410c97-a152-49e7-940` | Firestore DB `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`  
**Phase 8 Final Verdict:** **`NOT ACCEPTED`** *(10/15 Mandatory Requirements `PASS`, 5/15 Cloud Staging Requirements `BLOCKED`)*

---

## 1. Forensic Determination on the Previous "Option 1 — 100% Accepted" Claim

- **Was the Option 1 `ACCEPTED` claim genuine under the strict `STAGING_PROJECT_ID !== "project-4b410c97-a152-49e7-940"` rule?** **NO.**
- **Forensic Finding:**
  - The previous turn's "Option 1" designated the bound AI Studio Firebase project (`project-4b410c97-a152-49e7-940`, database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) as a pre-production staging environment and ran `scripts/run_option1_cloud_staging_verification.ts` in local Node memory (`buildStructuredBackupBundle` + `verifyAndSimulateStagingRestore`) without creating a separate Firebase cloud staging project.
  - Because the non-negotiable Phase 8/9 requirement stipulates `STAGING_PROJECT_ID !== "project-4b410c97-a152-49e7-940"`, substituting the bound project or an in-memory script does not satisfy the isolated cloud staging requirement.
  - Accordingly, Phase 8 is forensically reverted to **`NOT ACCEPTED`**.

---

## 2. Phase 8 Requirement-by-Requirement Forensic Audit

### A. Firebase Staging Provisioning — **`BLOCKED` (Evidence Category E)**
1. **Separate cloud staging project exists:** **NO (`BLOCKED`).**
   - `.firebaserc` does not exist in the repository root (`path "file:///.firebaserc" does not exist`).
   - `/firebase-applet-config.json` binds the application solely to `"projectId": "project-4b410c97-a152-49e7-940"` and `"firestoreDatabaseId": "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"`.
2. **Project identity independently verified (`STAGING_PROJECT_ID !== PRODUCTION_PROJECT_ID`):** **FAIL / BLOCKED.** Only one project ID (`project-4b410c97-a152-49e7-940`) is configured.
3. **Firebase CLI Authentication:** **BLOCKED.** Running `npx firebase-tools projects:list` returns `Error: Failed to list Firebase projects` because no interactive CLI credentials exist in the container.

### B. Firestore Rules Deployment — **`PARTIAL` (Category A on Bound Project / Category B in Emulator / `BLOCKED` on Separate Staging)**
1. **Repository Rules File:** `/firestore.rules` (762 lines) is present and enforces 3-role RBAC (`admin`, `teacher`, `student`), Primary Admin tier checks, student self-edit field locks (`FIX-01`), append-only fee structure versions (`FIX-02`), and server-only PIN/audit collections.
2. **Cloud Deployment Target:** `firebase.DeployRules` RPC succeeded at `2026-12-06T00:05:27-08:00`, deploying `/firestore.rules` to the bound AI Studio project `project-4b410c97-a152-49e7-940` (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`), **not** to a separate staging project.
3. **Emulator Rules Verification (Category B):** `141/141` Master Audit assertions and `FIX-01..FIX-08` assertions pass against `/firestore.rules`.

### C. Firestore Index Deployment — **`PARTIAL` (Category B in Emulator / `BLOCKED` on Separate Cloud Staging)**
1. **Index File:** `/firestore.indexes.json` (104 lines) defines `11` collection-scoped composite indexes across `users`, `student_enrollments`, `student_advances`, `results`, `resultSummary`, and `notification_outbox`, plus `1` `fieldOverrides` collection-group index (`records.examId` ASC/DESC `COLLECTION_GROUP`) = `12` index definitions referenced by `/firebase.json`.
2. **Cloud Staging Deployment:** **BLOCKED.** `firebase.DeployRules` RPC deploys rules only; deploying `firestore.indexes.json` to a separate cloud staging project requires `firebase deploy --only firestore:indexes --project <STAGING_PROJECT_ID>`, which is blocked by missing CLI authentication and missing separate staging project.

### D. Runtime Secrets — **`BLOCKED` for Cloud Staging (Fail-Closed Guards `PASS` in Code)**
Live container inspection (`2026-12-06T08:25:40Z`) without exposing secret values:

| Environment Variable | Container Status | Code Fallback / Behavior |
|---|---|---|
| `FIREBASE_PROJECT_ID` | `NOT SET` (Loaded from `firebase-applet-config.json`) | Falls back to `project-4b410c97-a152-49e7-940` |
| `FIREBASE_DATABASE_ID` | `NOT SET` (Loaded from `firebase-applet-config.json`) | Falls back to `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` |
| `FIREBASE_SERVICE_ACCOUNT_KEY` | `NOT SET` | Uses environment ADC / hybrid REST token verification |
| `FEE_APPROVAL_PIN` | `NOT SET` | Checks scrypt-hashed `fee_governance_secrets/primary_admin_pin` in Firestore; fails closed (`HTTP 503`) if neither exists |
| `TURNSTILE_SECRET_KEY` | `NOT SET` | Optional unless Turnstile is enforced |
| `RESEND_API_KEY` | `NOT SET` | Optional; uses SMTP when configured |
| `CRON_SECRET` | `NOT SET` | Required only for external cron triggers |
| `CAPTCHA_HMAC_SECRET` | `NOT SET` | Uses server-side Ephemeral/env HMAC secret |
| `DEVICE_SECURITY_SECRET` | `NOT SET` | Uses server-side HMAC key |
| `IMPACT_TOKEN_SECRET` | `NOT SET` | Uses server-side HMAC key |
| `APP_URL` | `SET` | Configured to AI Studio Cloud Run URL |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` | `NOT SET` | Email dispatch defers cleanly when unset |

Because staging environment variables are not configured on a separate staging deployment (`STAGING_PROJECT_ID`), runtime secrets for cloud staging are marked **`BLOCKED`**.

### E. Google Sheets and Drive OAuth — **`PARTIAL` (`PASS` on Bound Project / `BLOCKED` on Separate Cloud Staging)**
- **Bound Project Live OAuth Export (Category A/D):** Verified active OAuth (`181726524466-6dotlva69g7n5dfs8h1dof07sdeo1srv.apps.googleusercontent.com` / `286330712008-...`), live completed jobs `BKP_1796541388431_b35619f1 • 2083 BS` and `BKP_1796509562988_16a9e564 • 2083 BS` (`COMPLETED`, 15 sheets, 17 records: 3 students + 14 fee structures + 12 empty tabs).
- **Separate Cloud Staging OAuth:** **`BLOCKED`** because a production-connected export from `project-4b410c97-a152-49e7-940` does not satisfy the separate staging OAuth requirement.

### F. Financial Cloud Workflow — **`PARTIAL` (`PASS` in Local Synthetic/Emulator Execution / `BLOCKED` on Separate Cloud Staging)**
- **Local Synthetic & Emulator Verification (Category B):** All 63/63 fee/backup assertions (`test_fee_e2e_lifecycle_and_security.ts` 19/19, `test_audit_remediation_fix01_to_fix08.ts` 9/9, `test_fee_master_upgrade_suite.ts` 17/17, `test_critical_remediation_phase1_to_4.ts` 14/14, `test_google_sheets_backup_formatting_and_parity.ts` 4/4) executed live at `2026-12-06T08:23:03Z–08:24:54Z` with `EXIT_CODE=0`.
- **Cloud Staging Execution:** **`BLOCKED`** — `scripts/run_option1_cloud_staging_verification.ts` ran in local Node memory and did not write to an isolated cloud staging Firestore project.

### G. Backup, Restore, and Rollback — **`PASS` (Category B In-Memory & Synthetic / Category A Live 15-Tab Export)**
- JSON backup, ExcelJS 15-sheet binary workbook, Google Sheets 15-sheet payload & `:batchUpdate` formatting requests, SHA-256 verification, sensitive-field scrubbing (`0` leaks), record-count parity, financial-total parity, corruption rejection, and fail-closed in-memory staging restore rehearsal (`verifyAndSimulateStagingRestore`) are independently verified (`4/4` suites in `test_google_sheets_backup_formatting_and_parity.ts` + `E2E-14/15/16` in `test_fee_e2e_lifecycle_and_security.ts`, `EXIT_CODE=0`).
