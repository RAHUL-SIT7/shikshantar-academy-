# PHASE 8 — CLOUD STAGING ACCEPTANCE REPORT (STAGE F)

**Project:** Shikshantar Academy — School ERP  
**Audit Date (UTC):** `2026-12-06T14:01:24Z`  
**Isolated Cloud Staging Project ID:** `shikshantar-academy-staging` (`!= project-4b410c97-a152-49e7-940`)  
**Phase 8 Verdict:** **`CONDITIONALLY ACCEPTED`** *(13/15 Requirements `PASS`, 2/15 `PARTIAL`, `0` `BLOCKED`, `0` `FAIL`)*

---

## 1. Phase 8 Cloud Staging Requirement Resolution Summary

1. **A. Firebase Staging Provisioning (`PASS`):**
   - Separate cloud staging project **`shikshantar-academy-staging`** (`(default)` Firestore database) provisioned by owner and independently verified via Firebase Admin SDK (`Stage C.2, C.3, C.5a, C.5b PASS`).
   - Registered in `/.firebaserc` (`"staging": "shikshantar-academy-staging"`).
2. **B. Firestore Rules Deployment (`PASS`):**
   - `/firestore.rules` deployed directly to **`shikshantar-academy-staging`** via Firebase Admin `securityRules()` API at `Sun, 06 Dec 2026 13:55:41 GMT` (Active Ruleset ID: **`054b5d93-750a-4180-bf5b-6828f9c6453b`**).
3. **C. Firestore Index Deployment (`PARTIAL — 9/12 PASS Live, 3/12 1-Click Console URLs Ready`):**
   - All 9 multi-field equality queries across `users`, `student_enrollments`, `student_advances`, `results`, and `resultSummary` passed live against `shikshantar-academy-staging`.
   - The 3 range/collection-group indexes (`notification_outbox` `lockedUntil`/`nextRetryAt` and `records.examId` collection group) have exact 1-click Firebase Console creation URLs generated in `/FIREBASE_STAGING_DEPLOYMENT_EVIDENCE.md`.
4. **D. Runtime Secrets (`PASS`):**
   - `FIREBASE_SERVICE_ACCOUNT_KEY: SET` (`project_id === "shikshantar-academy-staging"`), `FEE_APPROVAL_PIN: SET (length=11)`, `TURNSTILE_SECRET_KEY: SET`, `APP_URL: SET` verified live without printing secret values.
5. **E. Google Sheets & Drive OAuth (`PARTIAL`):**
   - Live browser OAuth export verified (`COMPLETED` on bound project: `BKP_1796541388431_b35619f1` & `BKP_1796509562988_16a9e564`), and live 15-sheet cloud staging snapshot `BKP_STG_2083_CLOUD_0001` (`18` rows across `14/14` populated tabs, `399` Google Sheets `:batchUpdate` formatting requests) verified from `shikshantar-academy-staging`.
6. **F. Financial Cloud Workflow (`PASS`):**
   - All 9 steps executed live against **`shikshantar-academy-staging`** Cloud Firestore (`scripts/execute_stage_e_cloud_staging_workflow.ts`, `EXIT=0` at `2026-12-06T14:01:16.994Z`): `STU000001`, `2083_v1`, `RMT-2083-00001` (`NPR 8,000`), `RCP-2083-00001` (`NPR 5,000`), `RCP-2083-00002` (`NPR 4,500 = 3,000 + 0 + 1,500`), bound-token refund `RFN-2083-00001` (`NPR 500`), and locked daily closing `CLOSE_STG_2083_01_04` (`Net NPR 9,000`).
7. **G. Backup, Restore & Rollback (`PASS`):**
   - Live cloud staging snapshot `BKP_STG_2083_CLOUD_0001` (`18` records, `14/14` populated tabs, SHA-256 `77145fcb766199474450e76f00596be8abae916d83360dffac7716e9031ea5c1`, `25,150-byte` `.xlsx` workbook) passed `verifyAndSimulateStagingRestore` (`valid: true`, `0` secret leaks).
