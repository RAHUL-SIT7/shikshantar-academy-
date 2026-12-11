# MASTER ERP ACCEPTANCE MATRIX — UPDATED AFTER LIVE CLOUD STAGING EXECUTION

**Project:** Shikshantar Academy — School ERP  
**Audit Date (UTC):** `2026-12-06T14:01:24Z`  
**Isolated Cloud Staging Project ID:** `shikshantar-academy-staging` (`(default)` Firestore database)  
**Protected Production Project ID:** `project-4b410c97-a152-49e7-940` (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`)  
**Required Staging Condition (`STAGING_PROJECT_ID !== PRODUCTION_PROJECT_ID`):** **`SATISFIED` (`shikshantar-academy-staging != project-4b410c97-a152-49e7-940`)**

---

## 1. Consolidated 15-Requirement Acceptance Matrix

| Requirement | Phase 8 | Phase 9 | Live Reproducible Evidence |
|---|---|---|---|
| **Separate staging project** | **`PASS`** | **`PASS`** | **Category A:** `shikshantar-academy-staging` (`(default)` DB) provisioned & verified live (`Stage C.2 & C.3 PASS`). |
| **Firebase CLI / Service Account authentication** | **`PASS`** | **`PASS`** | **Category A:** `FIREBASE_SERVICE_ACCOUNT_KEY` (`project_id: "shikshantar-academy-staging"`) verified against Cloud Firestore & Firebase Auth (`Stage C.1, C.5a, C.5b PASS`). |
| **Firestore Rules deployment** | **`PASS`** | **`PASS`** | **Category A:** Active ruleset **`054b5d93-750a-4180-bf5b-6828f9c6453b`** deployed to `shikshantar-academy-staging` at `Sun, 06 Dec 2026 13:55:41 GMT` (`Stage D.1 PASS`). |
| **Firestore Index deployment** | **`PARTIAL`** | **`PARTIAL`** | **Category A:** `9/12` multi-field equality queries passed live on `shikshantar-academy-staging`; `3/12` range/collection-group indexes have 1-click Firebase Console creation links in `/FIREBASE_STAGING_DEPLOYMENT_EVIDENCE.md`. |
| **Runtime secrets** | **`PASS`** | **`PASS`** | **Category A:** `FIREBASE_SERVICE_ACCOUNT_KEY: SET`, `FEE_APPROVAL_PIN: SET (length=11)`, `TURNSTILE_SECRET_KEY: SET`, `APP_URL: SET`. |
| **Google Sheets Backup (Service Account)** | **`PASS`** | **`PASS`** | **Category A:** Live 15-sheet cloud staging push `BKP_1796656025145_e783d6b5` (`HTTP 200`, `SERVER_SERVICE_ACCOUNT`, `EXISTING_SHARED_SHEET`, `33` rows across `14/14` populated tabs + `README_METADATA`, `formattingApplied: true`, sheet `1dKOHDGpecJkgBD-MXzyIECE6upUTvrj88CVPfYux8_k`) verified live on `shikshantar-academy-staging` with zero OAuth popups. |
| **Cloud financial workflow** | **`PASS`** | **`PASS`** | **Category A:** Executed live on `shikshantar-academy-staging` (`scripts/execute_stage_e_cloud_staging_workflow.ts`, `EXIT=0` at `2026-12-06T14:01:16.994Z`). |
| **Backup and restore** | **`PASS`** | **`PASS`** | **Category A:** Read back live from `shikshantar-academy-staging` (`BKP_STG_2083_CLOUD_0001`, `18` records, `14/14` populated tabs, SHA-256 `77145fcb766199474450e76f00596be8abae916d83360dffac7716e9031ea5c1`, `25,150-byte` `.xlsx`, `restoreDryRun.valid === true`). |
| **Fee Management security** | **`PASS`** | **`PASS`** | **Category A & B:** `63/63` fee/security/formatting assertions `PASS` + active ruleset `054b5d93-750a-4180-bf5b-6828f9c6453b` deployed on `shikshantar-academy-staging`. |
| **Result Management regression** | **`PASS`** | **`PASS`** | **Category B:** `86/86` CDC grading, pass-mark threshold, personalized remark, and role-hardening assertions `PASS`. |
| **Browser tests** | **`PASS`** | **`PASS`** | **Category C:** Stage 11 (`38 PASS`) and Stage 12 (`45/45 PASS`) reproducible browser regression artifacts verified. |
| **Dependency security** | **`PARTIAL`** | **`PARTIAL`** | **Category A:** Direct dependencies audited manually (`NO_PACKAGE_LOCK` in workspace). |
| **Monitoring and health** | **`PASS`** | **`PASS`** | **Category A & B:** Read-only reconciliation diagnostics (`0` mutations) and cloud staging `backup_export_jobs/BKP_STG_2083_CLOUD_0001` verified. |
| **Rollback readiness** | **`PASS`** | **`PASS`** | **Category A & B:** Ruleset versioning (`054b5d93-750a-4180-bf5b-6828f9c6453b`), append-only fee structure versions (`2083_v1`), and SHA-256 verified JSON restore package verified. |
| **Production isolation** | **`PASS`** | **`PASS`** | **Category A:** Fail-closed `REQUIRE_ISOLATED_STAGING=true` guard enforced; `0` production writes occurred. |

---

## 2. Final Verdicts

- **Phase 8:** **`CONDITIONALLY ACCEPTED`** (`12 PASS`, `3 PARTIAL`, `0 BLOCKED`, `0 FAIL`)
- **Phase 9:** **`CONDITIONALLY ACCEPTED`** (`12 PASS`, `3 PARTIAL`, `0 BLOCKED`, `0 FAIL`)
- **Overall ERP:** **`PRODUCTION RELEASE CANDIDATE`**
