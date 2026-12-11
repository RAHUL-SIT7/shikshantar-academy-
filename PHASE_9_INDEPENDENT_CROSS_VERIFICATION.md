# SHIKSHANTAR ACADEMY ERP — PHASE 9 INDEPENDENT CROSS-VERIFICATION

- **Audit Timestamp (UTC):** `2026-12-08T16:59:00Z` (`2026-12-08T08:59:00-08:00`)
- **Audit Mode:** Strictly Read-Only Independent Cross-Verification (`0` source code changes, `0` config edits, `0` Firestore/Sheets writes)
- **Target Staging Project:** `shikshantar-academy-staging` (Project Number `340395888264`, Firestore Database `(default)`)

---

## 1. Area G — Comprehensive Regression Testing Classification

Per Strict Audit Rules #7, #8, and #9, all test suites in the workspace were inspected and classified by execution tier without converting `NOT RUN`, `BLOCKED`, or `FAIL` into `VERIFIED PASS`.

### 1.1 Tier Classification of Test Suites

| Test Suite / File | Execution Tier | Last Verified Execution Timestamp | Actual Result | Audit Status & Notes |
| :--- | :--- | :--- | :--- | :---: |
| `/tests/fee/test_staging_oauth_and_token_isolation.ts` | **Live Staging API + Local Unit** | `2026-12-07T18:25:35Z` | `EXIT 0` (`ALL STAGING ISOLATION & TOKEN VERIFICATION CHECKS PASSED`) | **`VERIFIED PASS`** — Verifies `/api/health`, strict `aud`/`iss` claims, production token `HTTP 401` rejection, synthetic staging Firestore isolation, and Identity Toolkit Google IdP status (`HTTP 200`). |
| `/tests/fee/test_service_account_sheets_backup.ts` | **Live Staging API + Mock Google API** | `2026-12-07T18:25:42Z` | `EXIT 0` (`6/6 PASS`: `SA-01`..`SA-06`) | **`VERIFIED PASS`** — Verifies URL/ID validation, service account JWT signing, Mode A (`EXISTING_SHARED_SHEET`), Mode B (`NEW_SHEET_IN_SHARED_FOLDER`), structured error mapping, and live HTTP admin auth guard. |
| `/tests/fee/test_critical_remediation_phase1_to_4.ts` | **Local Automated (`createApp` In-Memory)** | `2026-12-07T18:25:51Z` | `EXIT 0` (`14/14 PASS`: `P1-01`..`P4-03`) | **`VERIFIED PASS`** — Verifies multi-bill refund allocation, bound approval token enforcement, expired token rejection, out-of-window cancellation, concession thresholds, concurrent student ID assignment, concurrent fee structure versioning, and backup status persistence. |
| `/tests/fee/test_fee_e2e_lifecycle_and_security.ts` | **Local Automated Engine & Security Suite** | `2026-12-07T18:27:22Z` | `EXIT 0` (`19/19 PASS`: `E2E-01`..`E2E-19`) | **`VERIFIED PASS`** — Verifies permanent ledger IDs, physical register folios, snapshot immutability, applicability matrix, cash breakdown conservation, daily cash closing math, scrypt PIN lockout, 25-way token race, 14-tab ExcelJS build, SHA-256 JSON restore rehearsal, and 3-role RBAC rules. |
| Inline Defect Remediation Verification (`DEFECT-AUTH-01`, `DEFECT-FIN-01`, `DEFECT-BKP-01`) | **Local Automated Unit Check** | `2026-12-08T16:15:29Z` | `EXIT 0` (`3/3 PASS`) | **`PARTIAL`** — Unit checks pass on `verifyTurnstileToken`, `isDailyClosingRecordLocked`, and `verifyAndSimulateStagingRestore(..., { expectedAcademicYear })`, **but** UI call sites in `FeeControlCenterTab.tsx:876, 897` do not pass `expectedAcademicYear` (see `/SECURITY_DEFECT_REMEDIATION_VERIFICATION.md`). |
| `/tests/fee/test_phase8_adversarial_security_audit.ts` | **Firebase Emulator Test** | Pre-compaction attempt (`2026-12-07`) | Timed out (`120s`) waiting for local Firebase Emulator (`127.0.0.1:8080`) | **`BLOCKED`** — Requires an active local Firebase Firestore Emulator instance, which is not running in the container. |
| `/test_login_security.ts` | **Local Automated Script** | Pre-compaction attempt (`2026-12-07`) | Exited code `1` (`AssertionError: Checkpoint directory must exist`) | **`FAIL`** — Stale checkpoint directory assertion failure; not remediated during read-only audit. |
| Automated Playwright Browser E2E Suite (Post-Service-Account Refactor) | **Browser / Playwright Automated** | Historical pre-refactor logs only (`final_verification.log`) | Not executed post-refactor against `shikshantar-academy-staging` | **`NOT RUN`** — Historical Playwright logs predate the `SERVER_SERVICE_ACCOUNT` backup refactor; recent staging verification on `2026-12-07` and `2026-12-08` was performed via **Manual Owner-Interactive Verification** in Chrome. |
| Manual Owner-Interactive Browser Verification (`Screenshot_2026-12-07_at_11.05.00_PM_3d0487c0.png` & `image_e54639c5.png`) | **Manual Owner-Interactive Verification** | `2026-12-08T16:31:06Z` – `16:33:38Z` | Live Chrome session (`TheWOGxd3lXljFI42XghDlQGkWx1` / `rahulsah4534@gmail.com`) completed `BKP_1796747587720_b9ad391c` dry-run & `BKP_1796747610619_85ec3ab3` Sheets push | **`VERIFIED PASS` (for `SERVER_SERVICE_ACCOUNT` & UI dry-run)** / **`NOT RUN` (for `CLIENT_OAUTH` browser Sheets export)**. |

---

## 2. Authentication Method Distinction (`SERVER_SERVICE_ACCOUNT` vs. `CLIENT_OAUTH`)

Per Strict Audit Rules #5 and #6 (*"Distinguish SERVER_SERVICE_ACCOUNT from CLIENT_OAUTH. Do not count one backup job as proof of a different authentication method"*):

1. **What `BKP_1796747610619_85ec3ab3` Proves (`SERVER_SERVICE_ACCOUNT`):**
   - The user signed into the staging web app in Chrome via **Firebase Auth Google Sign-In** (`UID: TheWOGxd3lXljFI42XghDlQGkWx1`, `email: rahulsah4534@gmail.com`).
   - Clicking **Push One-Way Google Sheet** (`FeeControlCenterTab.tsx:951–981`) sent the user's staging Firebase ID token (`Authorization: Bearer <idToken>`) to `POST /api/fees/backup/sheets-export` with `mode: "SERVICE_ACCOUNT_PUSH"`.
   - The server verified the staging Firebase ID token, read Firestore `(default)` on `shikshantar-academy-staging`, minted a Google OAuth access token using the **Server Service Account** (`firebase-adminsdk-fbsvc@shikshantar-academy-staging.iam.gserviceaccount.com`), and wrote 15 sheets (`README_METADATA` + 14 data tabs, 38 rows) to Spreadsheet `1dKOHDGpecJkgBD-MXzyIECE6upUTvrj88CVPfYux8_k`.
   - Firestore document `backup_export_jobs/BKP_1796747610619_85ec3ab3` explicitly records:
     - `mode`: `"SERVICE_ACCOUNT_PUSH"`
     - `authMethod`: `"SERVER_SERVICE_ACCOUNT"`
2. **What Has NOT Been Executed (`CLIENT_OAUTH`):**
   - The legacy browser OAuth export function `pushOneWayBackupToGoogleSheets()` (`/src/lib/backupExportEngine.ts:915`, which requests a browser Google OAuth token with `https://www.googleapis.com/auth/spreadsheets` scope and pushes directly from the browser) is **not wired** to any button in `/src/components/fee_management/FeeControlCenterTab.tsx`.
   - Therefore, **Browser Client OAuth (`CLIENT_OAUTH`) Google Sheets export** has **NOT RUN** under `shikshantar-academy-staging` and cannot be claimed as verified by `BKP_1796747610619_85ec3ab3`.

---

## 3. Summary of Skipped, Blocked, Failed, or Stale Tests

1. **`test_phase8_adversarial_security_audit.ts` (`BLOCKED`):** Requires local Firebase Firestore Emulator (`FIRESTORE_EMULATOR_HOST=127.0.0.1:8080`).
2. **`test_login_security.ts` (`FAIL / STALE`):** Fails immediately with `AssertionError: Checkpoint directory must exist`.
3. **Post-Refactor Playwright Browser E2E Suite (`NOT RUN`):** Not re-executed after the `SERVER_SERVICE_ACCOUNT` backup architecture replaced browser OAuth in `FeeControlCenterTab.tsx`.
4. **Live Browser `CLIENT_OAUTH` Google Sheets Export & Mid-Export OAuth Revocation (`BKP-05` / Phase 8 Task 7) (`BLOCKED` / `NOT RUN`):** Superseded in the UI by `SERVER_SERVICE_ACCOUNT` (`Zero OAuth Popups`); never executed using a browser Google OAuth `spreadsheets` access token on `shikshantar-academy-staging`.
5. **Physical Server Process Kill Mid-Transaction (`CONC-03`) (`NOT RUN`):** Omitted to comply with non-disruption safety boundaries.
