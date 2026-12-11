# PHASE 8 — FINAL ACCEPTANCE EVIDENCE

**Project:** Shikshantar Academy — School ERP  
**Verification Date (UTC):** `2026-12-06T17:57:38Z`  
**Isolated Cloud Staging Project ID:** `shikshantar-academy-staging`  
**Protected Production Project ID:** `project-4b410c97-a152-49e7-940` (`0` production mutations)  
**Phase 8 Verdict:** **`ACCEPTED` (`9/9 PASS`)**

---

## 1. Phase 8 Verification Checklist & Live Evidence (`9/9 PASS`)

| # | Phase 8 Requirement | Status | Verification Evidence |
|---|---|---|---|
| 1 | Separate Cloud Staging Project (`STAGING_PROJECT_ID !== PRODUCTION_PROJECT_ID`) | **`PASS`** | `shikshantar-academy-staging !== project-4b410c97-a152-49e7-940` verified via `.firebaserc`, `FIREBASE_SERVICE_ACCOUNT_KEY`, and live `/api/health` (`activeFirebaseProjectId: "shikshantar-academy-staging"`, `stagingIsolated: true`). |
| 2 | Client & Server Staging Identity Alignment (`src/firebase.ts` & `server.ts`) | **`PASS`** | Both `/src/firebase.ts:37–90` and `/server.ts:219–330` resolve `shikshantar-academy-staging` / `(default)` and enforce fail-closed `FATAL_STAGING_GUARD` when `REQUIRE_ISOLATED_STAGING=true`. |
| 3 | Firestore Security Rules Deployed to Cloud Staging | **`PASS`** | Active ruleset **`054b5d93-750a-4180-bf5b-6828f9c6453b`** (`1004` compiled lines) live on `shikshantar-academy-staging`. |
| 4 | 3-Role RBAC (`admin`, `teacher`, `student`) & Primary Admin Tier | **`PASS`** | Verified in `/firestore.rules:42–67`, `/server.ts:1186–1210`, and live staging records (`stg_admin_primary_01`, `stg_admin_secondary_01`, `stg_student_01`, `stg_teacher_01`). |
| 5 | Salted `scrypt-v1` Primary Admin PIN & Single-Use SHA-256 Approval Token | **`PASS`** | Verified live in `shikshantar-academy-staging` (`fee_governance_secrets/primary_admin_pin`, `fee_approval_requests/APR_STG_2083_0001` `CONSUMED`). |
| 6 | Monotonic Permanent Student ID (`STU000001`) & Physical Register Mapping | **`PASS`** | Verified live in `shikshantar-academy-staging` (`counters/student_ledger_id = 1`, `users/stg_student_01`, `student_physical_registers/REG_STG_2083_0001`). |
| 7 | Integer-Only NPR Cash Collection, Advance Creation/Consumption & Refund | **`PASS`** | Verified live in `shikshantar-academy-staging` (`BILL_STG_2083_0001` `NPR 8,000`, `TX_STG_2083_0001` `NPR 5,000`, `TX_STG_2083_0002` `NPR 4,500`, `ADV_STG_2083_0001` `1500 -> 1000`, `RFN_STG_2083_0001` `NPR 500`, `CLOSE_STG_2083_01_04` `NPR 9,000` `LOCKED`). |
| 8 | 12/12 Multi-Field & Collection-Group Queries on Cloud Staging | **`PASS` (`12/12 PASS`)** | All `12/12` queries (including `notification_outbox` `lockedUntil`/`nextRetryAt` and `collectionGroup('records').examId`) verified live on `shikshantar-academy-staging` at `2026-12-06T17:41:39Z` (`/FIREBASE_STAGING_INDEX_VERIFICATION.md`). |
| 9 | Live Browser Google Sheets OAuth 15-Sheet Upload from Staging | **`PASS`** | Job **`BKP_1796579840251_f2e7eaf6`** (`COMPLETED` at `2026-12-06T17:57:38.314Z`) exported `18` synthetic rows across `15` sheets from `shikshantar-academy-staging` to separate staging Google Sheet **`1dKOHDGpecJkgBD-MXzyIECE6upUTvrj88CVPfYux8_k`** with audit records `R6uIcdCoh7lbc0KciQD8` and `hAjGdlugU3ArxkArGgid` (`/STAGING_GOOGLE_OAUTH_FINAL_EVIDENCE.md`). |
