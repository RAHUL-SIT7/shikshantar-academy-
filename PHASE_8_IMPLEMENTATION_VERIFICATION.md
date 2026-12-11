# PHASE 8 — INDEPENDENT READ-ONLY IMPLEMENTATION VERIFICATION

**Project:** Shikshantar Academy — School ERP  
**Audit Timestamp (UTC):** `2026-12-06T15:20:07Z` – `2026-12-06T15:24:07Z`  
**Audit Mode:** Strictly Read-Only (0 Code, Config, Cloud, or Database Modifications)  
**Protected Production Project ID:** `project-4b410c97-a152-49e7-940` (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`)  
**Verified Cloud Staging Project ID:** `shikshantar-academy-staging` (`(default)` Firestore Database)  
**Phase 8 Final Verdict:** **`CONDITIONALLY ACCEPTED`** *(11 `PASS`, 4 `PARTIAL`, 1 `BLOCKED` across the 16-row Master Implementation Matrix)*

---

## 1. Executive Summary of Read-Only Findings

1. **Separate Cloud Staging Project Exists (`A. LIVE CLOUD VERIFIED` — `PASS`):**
   - Independent read-only Firebase Admin SDK inspection at `2026-12-06T15:24:07Z` confirmed that cloud project **`shikshantar-academy-staging`** exists, is strictly distinct from production (`project-4b410c97-a152-49e7-940`), is registered in `/.firebaserc` (`"staging": "shikshantar-academy-staging"`), and contains an active `(default)` Cloud Firestore database with **16 root collections (`22` synthetic documents)** and active Firestore Security Ruleset **`054b5d93-750a-4180-bf5b-6828f9c6453b`** (`createTime: Sun, 06 Dec 2026 13:55:41 GMT`).
2. **Application Staging Selection & Isolation (`PARTIAL`):**
   - Server-side config loaders (`/server.ts:219–268`, `/api/_lib/auth.ts:27–76`, `/api/_lib/firestoreRest.ts:6–56`) enforce a fail-closed `REQUIRE_ISOLATED_STAGING === 'true'` guard that throws `FATAL_STAGING_GUARD` if `FIREBASE_PROJECT_ID` is missing or matches production, and prioritize explicit `FIREBASE_PROJECT_ID` over `/firebase-applet-config.json`.
   - **Remaining Gap:** Because `FIREBASE_PROJECT_ID` and `FIREBASE_DATABASE_ID` are currently `NOT SET` in the container's runtime environment (only `FIREBASE_SERVICE_ACCOUNT_KEY` and `FEE_APPROVAL_PIN` are `SET`), when `REQUIRE_ISOLATED_STAGING` is not set, `/server.ts` and `/src/firebase.ts` still load `/firebase-applet-config.json` (`project-4b410c97-a152-49e7-940`). Furthermore, client-side `/src/firebase.ts` imports `/firebase-applet-config.json` statically without reading `VITE_FIREBASE_PROJECT_ID`.
3. **Firebase CLI Authentication (`F. BLOCKED — CLI AUTHENTICATION NOT VERIFIED`):**
   - Firebase CLI `15.37.0` is installed, but running `GOOGLE_APPLICATION_CREDENTIALS=/tmp/shikshantar_staging_sa.json npx firebase-tools projects:list` at `2026-12-06T15:20:07Z` returned `Error: Failed to authenticate, have you run firebase login?` (and earlier `firebase-tools deploy` returned `HTTP 403` on `serviceusage.googleapis.com`).
   - All cloud staging operations (`054b5d93-750a-4180-bf5b-6828f9c6453b` ruleset deployment and 9-step synthetic workflow) were executed via the **Firebase Admin SDK** using `FIREBASE_SERVICE_ACCOUNT_KEY`, not via Firebase CLI.
4. **Firestore Indexes on `shikshantar-academy-staging` (`PARTIAL`):**
   - `9/12` multi-field equality queries execute and pass live on `shikshantar-academy-staging`.
   - `3/12` range/collection-group indexes (`notification_outbox: status+lockedUntil`, `notification_outbox: status+nextRetryAt`, `collectionGroup('records'): examId`) were not deployed via API (`403 PERMISSION_DENIED` on index creation endpoint) and require either clicking the 3 Firebase Console links or granting `roles/datastore.indexAdmin`.
5. **Google Sheets Staging OAuth (`PARTIAL`):**
   - `BKP_STG_2083_CLOUD_0001` in `shikshantar-academy-staging` verified live 15-sheet bundle assembly (`18` rows across `14/14` tabs, SHA-256 `77145fcb766199474450e76f00596be8abae916d83360dffac7716e9031ea5c1`, `399` Google Sheets `:batchUpdate` formatting requests, `25,150-byte` `.xlsx` workbook), but no live OAuth upload to Google Drive was triggered from `shikshantar-academy-staging` (live OAuth upload was only triggered from the bound project `project-4b410c97-a152-49e7-940`).
