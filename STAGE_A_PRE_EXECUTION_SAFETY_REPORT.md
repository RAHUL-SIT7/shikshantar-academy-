# STAGE A — PRE-EXECUTION SAFETY REPORT & STAGE B OWNER PROVISIONING GUIDE

**Project:** Shikshantar Academy — School ERP  
**Audit Timestamp (UTC):** `2026-12-06T08:45:00Z`  
**Protected Production Project ID:** `project-4b410c97-a152-49e7-940`  
**Protected Production Database ID:** `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`  
**Current Execution Stage:** **Stage A Completed — Stopped at Stage B (Awaiting Owner Staging Project ID)**

---

## 1. Stage A — Complete Inspection of `scripts/run_phase9_cloud_staging.sh` and Invoked Modules

### 1.1 Line-by-Line Script Inspection (`/scripts/run_phase9_cloud_staging.sh`)
1. **Strict Shell Mode (`set -euo pipefail`):** Any command failure, unset variable, or pipeline error immediately aborts execution.
2. **Explicit Production Identity Rejection (Guard 1):**
   - Rejects `STAGING_PROJECT_ID == "project-4b410c97-a152-49e7-940"` with exit code `1`.
   - Rejects `STAGING_DATABASE_ID == "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` with exit code `1`.
   - Rejects empty `STAGING_PROJECT_ID` with exit code `1`.
3. **Fail-Closed Staging Environment Variables (Guard 2 & Code Hardening):**
   - Exports `REQUIRE_ISOLATED_STAGING="true"`, `FIREBASE_PROJECT_ID="$STAGING_PROJECT_ID"`, and `FIREBASE_DATABASE_ID="$STAGING_DATABASE_ID"`.
   - In `/server.ts` (`loadServerFirebaseConfig()`), `/api/_lib/auth.ts` (`loadFirebaseConfig()`), and `/api/_lib/firestoreRest.ts` (`loadRestFirebaseConfig()`), when `REQUIRE_ISOLATED_STAGING === 'true'`, the code **never** reads `/firebase-applet-config.json` and **never** falls back to `project-4b410c97-a152-49e7-940` or `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`; if `FIREBASE_PROJECT_ID` is missing or matches production, it throws `FATAL_STAGING_GUARD`.
4. **Firebase CLI Authentication & Project Visibility Verification (Guard 3):**
   - Runs `npx firebase-tools projects:list` and verifies both CLI authentication and that `$STAGING_PROJECT_ID` is present in the authenticated account's project list before running any deploy command.
5. **Explicit Staging Credential Requirement (Guard 4):**
   - Requires `FIREBASE_SERVICE_ACCOUNT_KEY` or `GOOGLE_APPLICATION_CREDENTIALS` to be explicitly set before running Node scripts, refusing to fall back to container default credentials (ADC).
6. **Scoped Deployment Command:**
   - Invokes `npx firebase-tools deploy --only firestore:rules,firestore:indexes --project "$STAGING_PROJECT_ID"`.
   - No `firestore:delete`, no Hosting overwrite, and no Auth user deletion commands exist in the script.
7. **Synthetic Test Data Confirmation:**
   - Invokes `npx tsx tests/fee/test_fee_e2e_lifecycle_and_security.ts` and `npx tsx tests/fee/test_google_sheets_backup_formatting_and_parity.ts`.
   - All test records use synthetic identifiers (`stu_1`, `STU000001`, `RMT-2083-00001`, `RCP-2083-00001`, `BKP_2083_TEST_0001`) with zero production student or financial records.

### 1.2 Risk & Destructive Operation Matrix

| Invoked Operation / Module | Possible Target | Destructive Potential | Safeguard Enforced |
|---|---|---|---|
| `npx firebase-tools deploy --only firestore:rules,firestore:indexes --project "$STAGING_PROJECT_ID"` | Only `$STAGING_PROJECT_ID` | Rules/Index update on target project | Guard 1 blocks `project-4b410c97-a152-49e7-940`; Guard 2 verifies `$STAGING_PROJECT_ID` exists in CLI project list. |
| `loadServerFirebaseConfig()` / `loadFirebaseConfig()` / `loadRestFirebaseConfig()` | Previously fell back to `firebase-applet-config.json` (`project-4b410c97-a152-49e7-940`) | **REMEDIATED IN STAGE A** | `REQUIRE_ISOLATED_STAGING=true` bypasses `firebase-applet-config.json` and throws `FATAL_STAGING_GUARD` if `FIREBASE_PROJECT_ID` is missing or equals production. |
| `npx tsx tests/fee/test_fee_e2e_lifecycle_and_security.ts` | Synthetic in-memory / staging target | None on production | Uses 100% synthetic test fixtures (`stu_1`, `STU000001`). |
| `npx tsx tests/fee/test_google_sheets_backup_formatting_and_parity.ts` | Synthetic in-memory / mocked fetch | None on production | Uses 100% synthetic test fixtures and mocked Google Sheets API fetch in unit tests. |

---

## 2. Stage B — Exact Owner Instructions to Provision a Separate Firebase Cloud Staging Project

Please follow these exact steps in the **Firebase Console** (https://console.firebase.google.com/):

1. **Create the Separate Staging Project:**
   - Open https://console.firebase.google.com/ and click **Add project** (or **Create a project**).
   - Enter Project Name: `Shikshantar Academy Staging` (or `shikshantar-erp-staging`).
   - Confirm the generated **Project ID** (for example, `shikshantar-erp-staging-xxxx`).
   - **Critical Safety Rule:** Ensure this Project ID is **NOT** `project-4b410c97-a152-49e7-940`.
   - Disable Google Analytics (optional, not required for staging) and click **Create project**.
2. **Enable Firebase Authentication in Staging:**
   - In your new staging project, go to **Build → Authentication** and click **Get started**.
   - Under **Sign-in method**, enable **Email/Password** and **Google**.
3. **Create a Cloud Firestore Database in Staging:**
   - Go to **Build → Firestore Database** and click **Create database**.
   - Keep the database ID as `(default)` (or a staging database ID distinct from `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`).
   - Select your region (e.g., `asia-south1` or `asia-east1`), start in **Production mode** (our `firestore.rules` will be deployed in Stage D), and click **Create**.
   - Do **not** import any production data into this staging database.
4. **Reply with Your New Staging Project ID:**
   - Once created, reply with your exact new **Staging Project ID** so we can proceed to **Stage C (Authentication and Identity Verification)**.
