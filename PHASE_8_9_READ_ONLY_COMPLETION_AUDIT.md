# PHASE 8/9 — READ-ONLY COMPLETION AUDIT

**Audit Date (UTC):** `2026-12-07T18:04:38Z`  
**Audit Mode:** Strictly Read-Only (0 code edits, 0 config changes, 0 deployments/restarts, 0 logins/exports triggered, 0 Firestore/Sheet mutations)  
**Isolated Staging Project:** `shikshantar-academy-staging` (Project Number `340395888264`, Firestore Database `(default)`)  
**Protected Production Project:** `project-4b410c97-a152-49e7-940` (Project Number `181726524466`, Firestore Database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) — untouched

---

## Final Decision

**`PARTIALLY VERIFIED — OWNER ACTION REQUIRED`**

- **6 Tasks `VERIFIED COMPLETE`:** Tasks **1, 2, 3, 5, 6, 8**
- **3 Tasks `PARTIAL`:** Tasks **4, 7, 9**
- **0 Tasks `NOT VERIFIED` / `BLOCKED`**

There is no broken staging infrastructure blocking operation: staging Google Sign-In, browser SDK isolation, backend token verification, production token rejection (`HTTP 401`), and live staging Sheets backup audit metadata (`SERVER_SERVICE_ACCOUNT`) all have direct live evidence on `shikshantar-academy-staging`. Three items require owner confirmation/action before final acceptance: (1) capturing explicit decoded `aud`/`iss` claims from a live staging-issued ID token (Task 4), (2) confirming whether **Server Service Account** (`SERVICE_ACCOUNT_PUSH`) permanently supersedes **Browser Google OAuth** (`CLIENT_OAUTH`) for Google Sheets backups—or testing a staging-authenticated browser OAuth push (Task 7), and (3) approving/running the remaining emulator-dependent and post-refactor browser regression checks (Task 9).

---

## Task-by-Task Classification Summary

| # | Verification Task | Classification | Key Evidence & Honest Nuance |
|---|---|---|---|
| **1** | **Staging Google OAuth configuration** | **`VERIFIED COMPLETE`** | `google.com` IdP `enabled: true` on `projects/340395888264` with staging OAuth Web Client `340395888264-qsif927f79q307an9gj7vffr8ea80sht.apps.googleusercontent.com` (`hasClientSecret: true`), staging `authorizedDomains`, and two successful popup sign-ins proving `/__/auth/handler` redirect works. *(Cloud Console raw redirect URI list not directly readable via Identity Toolkit API.)* |
| **2** | **Staging Firebase browser configuration** | **`VERIFIED COMPLETE`** | `/src/firebase.ts:41-181`, `/.env.staging:1-3`, and `/firebase-applet-config.staging.json:1-11` configure `shikshantar-academy-staging`, `authDomain: shikshantar-academy-staging.firebaseapp.com`, Web App ID `1:340395888264:web:3100ac8bcda1ae36be993d`, and Firestore `(default)` with fail-closed `FATAL_STAGING_GUARD`. Live `/api/health` and `/api/auth/public-config` match. |
| **3** | **Real browser Google Sign-In** | **`VERIFIED COMPLETE`** | Live Chrome browser sign-ins succeeded in `shikshantar-academy-staging` Auth (`TheWOGxd3lXljFI42XghDlQGkWx1` / `rahulsah4534@gmail.com` at `2026-12-07T09:06:02Z` & `17:18:15Z`; `SMG2dWgKVccw4wCo4jAdmphZTNU2` / `prahulsah1432m@gmail.com` at `17:25:28Z`), backed by `user_sessions`, `audit_logs`, and Chrome screenshot `Screenshot_2026-12-07_at_11.05.00_PM_3d0487c0.png`. |
| **4** | **Firebase ID token verification** | **`PARTIAL`** | Code (`api/_lib/auth.ts:180-259`, `server.ts:309-353`) strictly enforces `aud === shikshantar-academy-staging` and `iss === https://securetoken.google.com/shikshantar-academy-staging`, unit-tested in `tests/fee/test_staging_oauth_and_token_isolation.ts:82-90`, and indirectly proven by `HTTP 200` acceptance of `TheWOGxd3lXljFI42XghDlQGkWx1`. **Missing:** no persisted log/artifact captures decoded `aud`/`iss` claims from a live staging-issued ID token. |
| **5** | **Staging backend authentication** | **`VERIFIED COMPLETE`** | Staging backend accepted Firebase ID tokens for staging UID `TheWOGxd3lXljFI42XghDlQGkWx1` on `POST /api/auth/record-login` (`2026-12-07T09:06:05Z`, `09:38:27Z`, `17:18:18Z`), `POST /api/fees/backup/sheets-config` (`15:07:02.068Z`), and `POST /api/fees/backup/sheets-export` (`15:07:05.145Z` & `17:19:21.394Z`, `HTTP 200`). |
| **6** | **Production token rejection** | **`VERIFIED COMPLETE`** | `crossProjectTokenBridgeDisabled: true` and `strictStagingTokenVerification: true` confirmed on live `/api/health`; `tests/fee/test_staging_oauth_and_token_isolation.ts:70-121` verified `STAGING_AUTH_PRODUCTION_TOKEN_REJECTED` and **HTTP `401`** from live `POST /api/fees/backup/sheets-export` for `aud: project-4b410c97-a152-49e7-940`. |
| **7** | **Browser Google Sheets export** | **`PARTIAL`** | **Distinction:** A browser-triggered Sheets export **did** succeed under staging Google Sign-In (`BKP_1796663961394_c9e56248` at `2026-12-07T17:19:21Z`), **but via `SERVER_SERVICE_ACCOUNT`**, not browser OAuth. `FeeControlCenterTab.tsx:951-981` no longer calls `pushOneWayBackupToGoogleSheets` (`CLIENT_OAUTH`). Earlier OAuth job `BKP_1796579840251_f2e7eaf6` (`2026-12-06T17:57Z`) used the disabled **production-UID** bridge (`fzO3Ac4PVDhbfKPelgE79j5oR0q2`). **No browser OAuth (`CLIENT_OAUTH`) export has run under staging Google Sign-In.** |
| **8** | **Backup audit metadata** | **`VERIFIED COMPLETE`** | Directly inspected `backup_export_jobs`, `ledger_audit_logs`, and `settings/fee_backup_sheets_config` in `shikshantar-academy-staging` (`(default)`): confirmed `sourceProjectId`, `sourceDatabaseId`, `spreadsheetId: 1dKOHDGpecJkgBD-MXzyIECE6upUTvrj88CVPfYux8_k`, `tabCount: 14` (+ `README_METADATA` = 15 sheets), `totalRows` (`35` / `33` / `18`), and `status: COMPLETED`. |
| **9** | **Regression tests** | **`PARTIAL`** | Core staging isolation, Service Account backup (`6/6 PASS`), remediation (`9/9 PASS`), 9-step cloud workflow (`EXIT 0`), 12/12 staging indexes, and prior 151/151 suites passed. **Incomplete:** emulator-dependent `test_phase8_adversarial_security_audit.ts` timed out, `test_login_security.ts` exited `1`, and no post-SA-refactor Playwright staging browser E2E suite has been run. |

---

## Detailed Task-by-Task Evidence & References

### Task 1 — Staging Google OAuth Configuration (`VERIFIED COMPLETE`)
- **Staging Google IdP Status:** Live read-only Identity Toolkit query `GET https://identitytoolkit.googleapis.com/admin/v2/projects/shikshantar-academy-staging/defaultSupportedIdpConfigs/google.com` returned `HTTP 200`:
  - `name`: `projects/340395888264/defaultSupportedIdpConfigs/google.com`
  - `enabled`: `true`
  - `clientId`: `340395888264-qsif927f79q307an9gj7vffr8ea80sht.apps.googleusercontent.com`
  - `hasClientSecret`: `true` *(secret value never inspected or exposed)*
- **Project Association & Separation from Production:**
  - Client ID prefix `340395888264-` belongs exclusively to staging project `shikshantar-academy-staging` (`projectNumber: 340395888264`).
  - Distinct from production OAuth Web Client in `/firebase-applet-config.json:10` (`181726524466-6dotlva69g7n5dfs8h1dof07sdeo1srv.apps.googleusercontent.com`, project number `181726524466`).
  - Note: `/firebase-applet-config.staging.json` intentionally omits `oAuthClientId`; Firebase Auth Google Sign-In uses the Identity Toolkit IdP config attached to `340395888264`.
- **Authorized Domains & Redirect URI:**
  - Live `GET /admin/v2/projects/shikshantar-academy-staging/config` returned `authorizedDomains`: `localhost`, `shikshantar-academy-staging.firebaseapp.com`, `shikshantar-academy-staging.web.app`, `ais-dev-uc6g6uxuccqm7lfda3ldzd-725921555856.asia-east1.run.app`, `ais-pre-uc6g6uxuccqm7lfda3ldzd-725921555856.asia-east1.run.app`, `127.0.0.1`.
  - Two distinct users completed real `google.com` popup sign-ins in staging on `2026-12-07`, empirically confirming the Firebase Auth redirect URI (`https://shikshantar-academy-staging.firebaseapp.com/__/auth/handler`) operates properly. *(The raw Google Cloud OAuth Web Client `authorized_redirect_uris` list is not exposed via the Firebase Admin Identity Toolkit endpoint.)*
- **Evidence Files:** `/STAGING_OAUTH_ISOLATION_STATUS.md:15-17`, `/tests/fee/test_staging_oauth_and_token_isolation.ts:149-171`.

### Task 2 — Staging Firebase Browser Configuration (`VERIFIED COMPLETE`)
- **Explicit Staging Environment Config:**
  - `/.env.staging:1-3`: `VITE_REQUIRE_ISOLATED_STAGING=true`, `VITE_FIREBASE_PROJECT_ID=shikshantar-academy-staging`, `VITE_FIREBASE_DATABASE_ID=(default)`.
  - `/firebase-applet-config.staging.json:1-11`:
    - `projectId`: `"shikshantar-academy-staging"`
    - `appId`: `"1:340395888264:web:3100ac8bcda1ae36be993d"`
    - `authDomain`: `"shikshantar-academy-staging.firebaseapp.com"`
    - `messagingSenderId`: `"340395888264"`
    - `firestoreDatabaseId`: `"(default)"`
- **Fail-Closed Initialization in `/src/firebase.ts`:**
  - Lines `41-68`: Resolves `explicitStagingProjectId`, `explicitStagingDatabaseId`, and `requireIsolatedStaging`, activating `isExplicitStagingMode`.
  - Lines `69-80` & `114-121`: `FATAL_STAGING_GUARD` aborts startup if `projectId`, `firestoreDatabaseId`, `authDomain`, or `appId` matches production (`project-4b410c97-a152-49e7-940` / `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` / `1:181726524466:web:9ff88ce2db2f5df8c4f82b`).
  - Lines `166-181`: `createFirestoreInstance()` passes `firebaseConfig.firestoreDatabaseId` (`"(default)"`) to `initializeFirestore(app, { experimentalForceLongPolling: true }, firebaseConfig.firestoreDatabaseId)`.
- **Production Config Untouched:** `/firebase-applet-config.json:1-12` retains production `projectId: "project-4b410c97-a152-49e7-940"` and `firestoreDatabaseId: "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"`.
- **Live Server Alignment (`GET /api/health` & `GET /api/auth/public-config`, `/server.ts:1481`):** Both return `activeFirebaseProjectId: "shikshantar-academy-staging"`, `activeFirestoreDatabaseId: "(default)"`, `stagingIsolated: true`, `expectedAuthDomain: "shikshantar-academy-staging.firebaseapp.com"`.

### Task 3 — Real Browser Google Sign-In (`VERIFIED COMPLETE`)
- **Staging Firebase Auth Users (direct read-only `listUsers` on `shikshantar-academy-staging`):**
  1. `uid: "TheWOGxd3lXljFI42XghDlQGkWx1"` | `email: "rahulsah4534@gmail.com"` | `emailVerified: true` | `providers: ["google.com"]` | `creationTime: "Mon, 07 Dec 2026 09:06:02 GMT"` | `lastSignInTime: "Mon, 07 Dec 2026 17:18:15 GMT"`
  2. `uid: "SMG2dWgKVccw4wCo4jAdmphZTNU2"` | `email: "prahulsah1432m@gmail.com"` | `emailVerified: true` | `providers: ["google.com"]` | `creationTime: "Mon, 07 Dec 2026 17:25:28 GMT"` | `lastSignInTime: "Mon, 07 Dec 2026 17:25:28 GMT"`
- **Staging Firestore `user_sessions` (read-only query):**
  - `sess_mxd1pmyk_ky98ticv` (`userUid: "TheWOGxd3lXljFI42XghDlQGkWx1"`, `status: "ACTIVE"`, created `2026-12-07T09:06Z`)
  - `sess_mxd2v92r_mddtknms` (`userUid: "TheWOGxd3lXljFI42XghDlQGkWx1"`, `status: "ACTIVE"`, created `2026-12-07T09:38Z`)
  - `sess_mxdjamm3_o8fas1em` (`userUid: "TheWOGxd3lXljFI42XghDlQGkWx1"`, `status: "LOGGED_OUT"`, created `2026-12-07T17:18Z`)
  - *(Legacy session `sess_mxc56j4q_w2twbk0a` from `2026-12-06` holds UID `fzO3Ac4PVDhbfKPelgE79j5oR0q2`, which does not exist in `shikshantar-academy-staging` Auth users and came from the now-disabled cross-project bridge.)*
- **Staging Firestore `audit_logs` (read-only query):**
  - `ieWWB77jPByaAXKEp1Jq` (`2026-12-07T09:38:29.795Z`, `USER_LOGIN`, `actorUid: "TheWOGxd3lXljFI42XghDlQGkWx1"`, `"Trusted device sign-in from Chrome on macOS..."`)
  - `Tn7AOpsBwbZimemhWzb1` (`2026-12-07T17:18:21.218Z`, `USER_LOGIN`, `actorUid: "TheWOGxd3lXljFI42XghDlQGkWx1"`, `"Trusted device sign-in from Chrome on macOS..."`)
- **Browser Screenshot Evidence:**
  - `/public/assets/aistudio/Screenshot_2026-12-07_at_11.05.00_PM_3d0487c0.png` shows the authenticated `/account-admin` Chrome browser session at `11:04 PM` (`21 Mangsir 2083`, `Mon 7 Dec 11:05 PM NST` ≈ `17:20 UTC`) immediately following the `17:18:15Z` Google Sign-In and `17:19:21Z` backup push.
- **Note on Historical Playwright Logs:** Existing Playwright reports in `/tests/phase3_1_evidence_20261127T144253Z_stage11` (`2026-11-27`) and `/tests/phase3_1_evidence_20261128T182740Z_stage12` (`2026-11-28`) predate staging OAuth isolation and do not cover `handleStagingGoogleSignIn` (`/src/pages/Login.tsx:467-545`).

### Task 4 — Firebase ID Token Verification (`PARTIAL`)
- **What IS Verified:**
  - Strict claim enforcement code in `/api/_lib/auth.ts:180-259` and `/server.ts:309-353` (`verifyServerIdTokenWithBridge`):
    - `isStrictStagingAuthEnforced("shikshantar-academy-staging")` returns `true`.
    - `assertStrictStagingTokenClaims` requires `aud === "shikshantar-academy-staging"` and `iss === "https://securetoken.google.com/shikshantar-academy-staging"`.
    - Checked both before and after `getAuth(mainApp).verifyIdToken(token, checkRevoked)`.
  - Unit assertion in `/tests/fee/test_staging_oauth_and_token_isolation.ts:82-90` confirms `{ aud: "shikshantar-academy-staging", iss: "https://securetoken.google.com/shikshantar-academy-staging" }` passes `assertStrictStagingTokenClaims`.
  - Indirect live proof: `GET /api/health` confirms `strictStagingTokenVerification: true` and `crossProjectTokenBridgeDisabled: true`, and live staging requests for `TheWOGxd3lXljFI42XghDlQGkWx1` succeeded through `verifyUserAuth` (`server.ts:1186-1232`).
- **Missing Mandatory Proof:**
  - **No existing log file, Firestore audit record, or test artifact captures the decoded `aud` and `iss` claims from an actual live staging-issued Firebase ID token** (server logs and audit docs record `actorUid` and `actorEmail`, not JWT `aud`/`iss` claims, and no decoded claims dump for `TheWOGxd3lXljFI42XghDlQGkWx1` was saved).

### Task 5 — Staging Backend Authentication (`VERIFIED COMPLETE`)
- Verified staging backend endpoints that authenticated real Bearer tokens for staging UID `TheWOGxd3lXljFI42XghDlQGkWx1` (`rahulsah4534@gmail.com`) via `verifyUserAuth` / `requireAdminAuth` (`/server.ts:1156-1396`):
  1. `POST /api/auth/record-login` (`/server.ts:10380`) — succeeded at `2026-12-07T09:06:05Z` (`sess_mxd1pmyk_ky98ticv`), `2026-12-07T09:38:27Z` (`sess_mxd2v92r_mddtknms`, audit `ieWWB77jPByaAXKEp1Jq` at `09:38:29.795Z`), and `2026-12-07T17:18:18Z` (`sess_mxdjamm3_o8fas1em`, audit `Tn7AOpsBwbZimemhWzb1` at `17:18:21.218Z`).
  2. `POST /api/fees/backup/sheets-config` (`/server.ts:15471`) — succeeded at `2026-12-07T15:07:02.068Z`, persisting `settings/fee_backup_sheets_config` (`updatedByUid: "TheWOGxd3lXljFI42XghDlQGkWx1"`).
  3. `POST /api/fees/backup/sheets-export` (`/server.ts:15544`) — succeeded with **HTTP `200`** at:
     - `2026-12-07T15:07:05.145Z` (`BKP_1796656025145_e783d6b5`, `/STAGING_OAUTH_ISOLATION_STATUS.md:21`)
     - `2026-12-07T17:19:21.394Z` (`BKP_1796663961394_c9e56248`, `Screenshot_2026-12-07_at_11.05.00_PM_3d0487c0.png`)

### Task 6 — Production Token Rejection (`VERIFIED COMPLETE`)
- **Cross-Project Bridge Disabled:**
  - `/api/_lib/auth.ts:226-243` and `/server.ts:312-337`: when `strictStaging || REQUIRE_ISOLATED_STAGING === 'true'`, the legacy fallback verifiers (`applet-oauth-jwt-verifier` and `server-applet-oauth-jwt-verifier`) are never invoked, and `assertStrictStagingTokenClaims` throws `STAGING_AUTH_PRODUCTION_TOKEN_REJECTED`.
  - Live `GET /api/health` confirms `"crossProjectTokenBridgeDisabled": true` and `"strictStagingTokenVerification": true`.
- **Execution Evidence:**
  - `/tests/fee/test_staging_oauth_and_token_isolation.ts:70-121` (passed on `2026-12-07`, `/STAGING_OAUTH_ISOLATION_STATUS.md:20`):
    - Verified `assertStrictStagingTokenClaims`, `verifyIdTokenWithOAuthBridge`, and `verifyServerIdTokenWithBridge` reject tokens carrying `aud: "project-4b410c97-a152-49e7-940"` and `iss: "https://securetoken.google.com/project-4b410c97-a152-49e7-940"`.
    - Executed live `POST http://127.0.0.1:3000/api/fees/backup/sheets-export` with production-claim JWT and verified **HTTP `401`**. *(Test uses an unsigned synthetic JWT with production claims so no live production token is handled.)*

### Task 7 — Browser Google Sheets Export (`PARTIAL`)
- **Critical Architecture & Execution Distinction (`Browser Google OAuth` vs. `Server Service Account`):**
  - **Codebase state:** `/src/lib/backupExportEngine.ts:863-1011` still contains `pushOneWayBackupToGoogleSheets` (`CLIENT_OAUTH`), and `/src/lib/googleAuth.ts:18-63` contains `googleSignIn`. However, `/src/components/fee_management/FeeControlCenterTab.tsx:951-981` (`handlePushToGoogleSheets`) **no longer calls `googleSignIn` or `pushOneWayBackupToGoogleSheets`**—it calls `pushServerServiceAccountGoogleSheets` (`/src/lib/backupExportEngine.ts:1055-1096`), which posts `mode: 'SERVICE_ACCOUNT_PUSH'` to `/api/fees/backup/sheets-export`. (`googleSignIn` is now referenced only in `/src/pages/AdminAdmissions.tsx:236`.)
  - **Live staging job breakdown in `shikshantar-academy-staging/backup_export_jobs`:**
    1. `BKP_1796663961394_c9e56248` (`2026-12-07T17:19:21.394Z` → `17:19:37.460Z`): Triggered from Chrome UI while authenticated with **staging Google Sign-In (`TheWOGxd3lXljFI42XghDlQGkWx1`)**, **but executed via Server Service Account (`mode: "SERVICE_ACCOUNT_PUSH"`, `authMethod: "SERVER_SERVICE_ACCOUNT"`)**, not browser OAuth. Confirmed by Firestore record and browser banner in `Screenshot_2026-12-07_at_11.05.00_PM_3d0487c0.png` (*"One-Way Google Sheets Backup completed via Server Service Account"*).
    2. `BKP_1796656025145_e783d6b5` (`2026-12-07T15:07:05.145Z` → `15:07:13.905Z`): Authenticated as `TheWOGxd3lXljFI42XghDlQGkWx1`, also **`SERVER_SERVICE_ACCOUNT`** (`SERVICE_ACCOUNT_PUSH`).
    3. `BKP_1796579840251_f2e7eaf6` (`2026-12-06T17:57:20.251Z` → `17:57:38.314Z`): Executed via **browser Google OAuth** (`STAGING_GOOGLE_OAUTH_FINAL_EVIDENCE.md`), **but BEFORE staging Google Sign-In existed**, authenticated with **production UID `fzO3Ac4PVDhbfKPelgE79j5oR0q2`** through the now-disabled cross-project OAuth bridge.
    4. `BKP_STG_2083_CLOUD_0001` (`2026-12-06T14:01Z`): CLI script (`scripts/execute_stage_e_cloud_staging_workflow.ts`) Firestore snapshot only.
- **Finding:** Browser-triggered Google Sheets backup from a staging-authenticated session works via **Server Service Account**, whereas **no Browser Google OAuth (`CLIENT_OAUTH`) Google Sheets export has ever been executed while authenticated with staging Google Sign-In**.

### Task 8 — Backup Audit Metadata (`VERIFIED COMPLETE`)
Verified directly via read-only Firestore query against `shikshantar-academy-staging` database `(default)`:

| Document (`backup_export_jobs/{id}`) | `sourceProjectId` | `sourceDatabaseId` | `spreadsheetId` | `tabCount` | `totalRows` | `status` | `authMethod` / `mode` | `initiatedByUid` | Completed Timestamp (UTC) | Audit Trail (`ledger_audit_logs` / `audit_logs`) |
|---|---|---|---|---|---|---|---|---|---|---|
| `BKP_1796663961394_c9e56248` | `shikshantar-academy-staging` | `(default)` | `1dKOHDGpecJkgBD-MXzyIECE6upUTvrj88CVPfYux8_k` | `14` *(+ cover = 15 sheets)* | `35` | `COMPLETED` | `SERVER_SERVICE_ACCOUNT` / `SERVICE_ACCOUNT_PUSH` | `TheWOGxd3lXljFI42XghDlQGkWx1` | `2026-12-07T17:19:37.460Z` | `oJAP0XriXCdMcvgipggr`, `niMa9wjmdcf6m11OoxlO`, `xzMVt2Vm7yg94YlaGBwD`, `Ymt95tYXAxkzOusIrtrv` |
| `BKP_1796656025145_e783d6b5` | `shikshantar-academy-staging` | `(default)` | `1dKOHDGpecJkgBD-MXzyIECE6upUTvrj88CVPfYux8_k` | `14` *(+ cover = 15 sheets)* | `33` | `COMPLETED` | `SERVER_SERVICE_ACCOUNT` / `SERVICE_ACCOUNT_PUSH` | `TheWOGxd3lXljFI42XghDlQGkWx1` | `2026-12-07T15:07:13.905Z` | `jSmlvX4nYHB7aC1zZABR`, `F8ofBWSpFGhL1X58Wseq`, `jSih6Kzpe4UX44iyLsjM` |
| `BKP_1796579840251_f2e7eaf6` | `shikshantar-academy-staging` | `(default)` | `1dKOHDGpecJkgBD-MXzyIECE6upUTvrj88CVPfYux8_k` | `14` *(+ cover = 15 sheets)* | `18` | `COMPLETED` | `SNAPSHOT` *(pre-isolation bridged OAuth)* | `fzO3Ac4PVDhbfKPelgE79j5oR0q2` | `2026-12-06T17:57:38.314Z` | `R6uIcdCoh7lbc0KciQD8`, `hAjGdlugU3ArxkArGgid`, `KK2qmFstZaZWXTOwATb1`, `0s0on0ZcxcGDZRbzY75C` |
| `BKP_STG_2083_CLOUD_0001` | *(not stored on doc)* | *(not stored on doc)* | *(CLI dry-run)* | *(not stored on doc)* | `18` | `COMPLETED` | *(Stage E CLI script)* | *(CLI script)* | `2026-12-06T14:01Z` | `AUD_STG_2083_0001` |

- `settings/fee_backup_sheets_config`: `targetSpreadsheetId: "1dKOHDGpecJkgBD-MXzyIECE6upUTvrj88CVPfYux8_k"`, `targetFolderId: ""`, `updatedByUid: "TheWOGxd3lXljFI42XghDlQGkWx1"`, `updatedAtIso: "2026-12-07T15:07:02.068Z"`.

### Task 9 — Regression Tests (`PARTIAL`)
Existing recorded executions (no mutating tests were re-run during this audit):

1. **Staging Isolation, OAuth & Service Account Backup Suites (`2026-12-07`, pre-audit):**
   - `tests/fee/test_staging_oauth_and_token_isolation.ts` — **PASS** (`EXIT 0`): Verified production/staging configs, `src/firebase.ts` explicit staging guard, `STAGING_AUTH_PRODUCTION_TOKEN_REJECTED`, live `HTTP 401` on prod-claim token, `/api/health` isolation flags, staging Firestore read/write probe, and staging `google.com` IdP (`340395888264-`).
   - `tests/fee/test_service_account_sheets_backup.ts` (`6/6 PASS`: `SA-01`..`SA-06`) — **PASS**: Verified resource ID parsing, SA JWT minting/caching, `EXISTING_SHARED_SHEET` & `NEW_SHEET_IN_SHARED_FOLDER` strategies, structured error mapping, and live HTTP `401` on unauthenticated backup routes.
   - `tests/fee/test_audit_remediation_fix01_to_fix08.ts` (`9/9 PASS`, also ran `2026-12-06T08:23:16Z`) — **PASS**.
2. **Phase 9 Independent Audit Suites (`2026-12-06T08:15:26Z–08:26:32Z` UTC, `/PHASE_9_INDEPENDENT_FINAL_AUDIT.md:32-45`):**
   - `tests/fee/test_google_sheets_backup_formatting_and_parity.ts`: `4/4 PASS` (`08:23:03Z–08:23:10Z`)
   - `tests/fee/test_fee_e2e_lifecycle_and_security.ts`: `19/19 PASS` (`08:23:10Z–08:23:16Z`)
   - `tests/fee/test_fee_master_upgrade_suite.ts`: `17/17 PASS` (`08:23:19Z–08:23:22Z`)
   - `tests/fee/test_critical_remediation_phase1_to_4.ts`: `14/14 PASS` (`08:23:22Z–08:24:54Z`)
   - `tests/test_phase2_1_core_engine.ts`: `22/22 PASS` (`08:26:27Z–08:26:29Z`)
   - `tests/test_personalized_remark_engine.ts`: `58/58 PASS` (`08:26:29Z–08:26:31Z`)
   - `tests/test_security_hardening.ts`: `6/6 PASS` (`08:26:31Z–08:26:32Z`)
   - `npm run build` (`vite build`) & `npx tsc --noEmit`: **PASS** (`08:15:26Z–08:16:29Z`)
3. **Cloud Staging Verification Runs (`2026-12-06` UTC):**
   - `scripts/execute_stage_e_cloud_staging_workflow.ts`: **PASS** (`EXIT 0`, `2026-12-06T14:01:16.994Z–14:01:24.000Z`, `/STAGING_FINANCIAL_WORKFLOW_EVIDENCE.md`).
   - Live staging composite/collection-group index verification: **`12/12 PASS`** (`2026-12-06T17:41:39Z`, `/FIREBASE_STAGING_INDEX_VERIFICATION.md`).
4. **Historical Emulator / Browser Artifacts:**
   - Stage 11 (`tests/phase3_1_evidence_20261127T144253Z_stage11/stage11_full_regression_report.json`, `2026-11-27T14:43:35.043Z`): `37 PASS`, `1 FAIL`, `1 BLOCKED`, `1 NOT TESTED`.
   - Stage 12 (`tests/phase3_1_evidence_20261128T182740Z_stage12/stage12_result_acceptance_report.json`, `2026-11-28T18:28:28.368Z`): `45/45 PASS`.
   - `tests/emulator_test_results.json`: `40/40 PASS`; `phase8_audit_full.txt`: `84/84 PASSED`.
5. **Failed / Timed-Out / Missing Runs:**
   - `tests/fee/test_phase8_adversarial_security_audit.ts`: **TIMED OUT** (6-minute deadline exceeded waiting on Firebase Emulator, which is not running).
   - `test_login_security.ts`: **FAILED** (`EXIT 1` — `AssertionError: Checkpoint directory must exist`).
   - `test_results_final_closure_output.txt`: failed with `ECONNREFUSED 127.0.0.1:8085` (emulator offline).
   - **Coverage gap:** No automated regression test has executed against live `shikshantar-academy-staging` browser UI (`handleStagingGoogleSignIn` or `FeeControlCenterTab` post-Service-Account change).

---

## Missing Steps Requiring Owner Decision / Action

1. **Task 4 (Decoded Staging ID Token Proof):** Optionally log/verify a decoded staging ID token claim snapshot (strictly redacting the raw JWT) confirming `aud: "shikshantar-academy-staging"` and `iss: "https://securetoken.google.com/shikshantar-academy-staging"` during an interactive staging session.
2. **Task 7 (Backup Export Auth Policy Decision):** Confirm whether **Server Service Account push** (`SERVER_SERVICE_ACCOUNT`, already verified live via browser under `TheWOGxd3lXljFI42XghDlQGkWx1` in `BKP_1796663961394_c9e56248`) permanently replaces **Browser Google OAuth (`CLIENT_OAUTH`)** in `FeeControlCenterTab.tsx`, or request restoring/testing a staging-authenticated `CLIENT_OAUTH` button run.
3. **Task 9 (Remaining Verification Runs):** Approve running Firebase Emulator + `tests/fee/test_phase8_adversarial_security_audit.ts` and a Playwright staging UI check if full adversarial/browser re-verification is required prior to sign-off.
