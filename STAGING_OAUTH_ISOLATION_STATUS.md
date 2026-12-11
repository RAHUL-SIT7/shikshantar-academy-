# STAGING ENVIRONMENT & OAUTH ISOLATION VERIFICATION STATUS

**Timestamp (UTC):** `2026-12-07T15:07:13Z`  
**Isolated Staging Project ID:** `shikshantar-academy-staging` (`Project Number: 340395888264`)  
**Isolated Staging Firestore DB:** `(default)`  
**Protected Production Project ID:** `project-4b410c97-a152-49e7-940` (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) — **`0` Production Mutations, `/firebase-applet-config.json` Unchanged**  
**Overall Phase 8 / Phase 9 Verdict:** **`COMPLETE — LIVE STAGING SIGN-IN & SERVER SERVICE ACCOUNT GOOGLE SHEETS EXPORT VERIFIED`**

---

## 1. Completed & Verified Staging-Only Changes

| Safeguard | Status | Exact Live Evidence |
|---|---|---|
| **1. Separate Staging Web App** | **`PASS`** | Registered `projects/shikshantar-academy-staging/webApps/1:340395888264:web:3100ac8bcda1ae36be993d` (`displayName: "Shikshantar Academy Staging Web"`, `authDomain: "shikshantar-academy-staging.firebaseapp.com"`) |
| **2. Verified Staging Authorized Domains** | **`PASS`** | Configured `authorizedDomains` on `shikshantar-academy-staging`: `localhost`, `shikshantar-academy-staging.firebaseapp.com`, `shikshantar-academy-staging.web.app`, `ais-dev-uc6g6uxuccqm7lfda3ldzd-725921555856.asia-east1.run.app`, `ais-pre-uc6g6uxuccqm7lfda3ldzd-725921555856.asia-east1.run.app` |
| **3. Staging Google Sign-In IdP & Live User Session** | **`PASS`** | `GET /admin/v2/projects/shikshantar-academy-staging/defaultSupportedIdpConfigs/google.com` → `200 OK`, `enabled: true`, `clientId: "340395888264-qsif927f79q307an9gj7vffr8ea80sht.apps.googleusercontent.com"`. Live interactive staging sign-in verified for `rahulsah4534@gmail.com` (`uid: TheWOGxd3lXljFI42XghDlQGkWx1`, active sessions `sess_mxd1pmyk_ky98ticv` / `sess_mxd2v92r_mddtknms`). |
| **4. Explicit Staging Mode Frontend Config (`/src/firebase.ts`)** | **`PASS`** | Added `/firebase-applet-config.staging.json` & `/.env.staging`. Browser SDK initializes `projectId: "shikshantar-academy-staging"`, `authDomain: "shikshantar-academy-staging.firebaseapp.com"`, `firestoreDatabaseId: "(default)"`. |
| **5. Production Config Unchanged (`/firebase-applet-config.json`)** | **`PASS`** | Verified `projectId: "project-4b410c97-a152-49e7-940"`, `authDomain: "project-4b410c97-a152-49e7-940.firebaseapp.com"`, `firestoreDatabaseId: "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` untouched. |
| **6 & 7. Cross-Project JWT Bridge Disabled + Strict `aud`/`iss` Verification** | **`PASS`** | Disabled `server-applet-oauth-jwt-verifier` (`server.ts`) and `applet-oauth-jwt-verifier` (`api/_lib/auth.ts`) in isolated staging. Live HTTP check with production JWT returns **HTTP `401`**. |
| **8. Server-Side Google Service Account Sheets Backup (Live Cloud Push)** | **`PASS`** | Live `POST /api/fees/backup/sheets-export` (`mode: SERVICE_ACCOUNT_PUSH`) authenticated via staging session (`TheWOGxd3lXljFI42XghDlQGkWx1` / `sess_mxd2v92r_mddtknms`) returned **HTTP `200`** (`jobId: BKP_1796656025145_e783d6b5`, `authMethod: SERVER_SERVICE_ACCOUNT`, `writeStrategy: EXISTING_SHARED_SHEET`, `spreadsheetId: 1dKOHDGpecJkgBD-MXzyIECE6upUTvrj88CVPfYux8_k`, `15` sheets / `14` populated data tabs / `33` rows / `formattingApplied: true`, `0` retries). Configured default target persisted in `shikshantar-academy-staging/settings/fee_backup_sheets_config`. |

---

## 2. Live Google Sheet & Regression Summary

- **Configured Shared Google Sheet:** `https://docs.google.com/spreadsheets/d/1dKOHDGpecJkgBD-MXzyIECE6upUTvrj88CVPfYux8_k/edit`
- **Authorized Service Account:** `firebase-adminsdk-fbsvc@shikshantar-academy-staging.iam.gserviceaccount.com`
- **Zero-Popup Admin Workflow:** Any authorized admin can now click **Push One-Way Google Sheet** in **Fee Management → Control Center → Backup, Excel & Sheets** with zero OAuth popups and zero unverified-app warnings.
