# STAGING SERVER IDENTITY & CLIENT ALIGNMENT VERIFICATION (TASK 3)

**Project:** Shikshantar Academy — School ERP  
**Verification Date (UTC):** `2026-12-06T16:24:16Z`  
**Active Staging Project ID:** `shikshantar-academy-staging`  
**Active Staging Firestore Database ID:** `(default)`  
**Protected Production Project ID:** `project-4b410c97-a152-49e7-940` (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`)

---

## 1. Server & Client Identity Alignment (`/server.ts`, `/api/_lib/auth.ts`, `/api/_lib/firestoreRest.ts`, `/src/firebase.ts`)

1. **Server Configuration Resolution (`/server.ts:219–310`, `/api/_lib/auth.ts:27–95`, `/api/_lib/firestoreRest.ts:6–75`):**
   - `loadServerFirebaseConfig()`, `loadFirebaseConfig()`, and `loadRestFirebaseConfig()` prioritize:
     1. Explicit `process.env.FIREBASE_PROJECT_ID || process.env.STAGING_FIREBASE_PROJECT_ID`
     2. `extractServerServiceAccountProjectId()` parsed from `process.env.FIREBASE_SERVICE_ACCOUNT_KEY` (`project_id: "shikshantar-academy-staging"`)
   - When `REQUIRE_ISOLATED_STAGING === 'true'`, the server enforces a fail-closed guard (`FATAL_STAGING_GUARD`) that throws immediately if the project ID is missing or matches `project-4b410c97-a152-49e7-940` or if the database ID matches `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`, never reading `/firebase-applet-config.json`.
   - Because `FIREBASE_SERVICE_ACCOUNT_KEY` (`project_id: "shikshantar-academy-staging"`) is active in the server runtime environment, the live running Express server (`http://127.0.0.1:3000`) resolves `activeFirebaseProjectId: "shikshantar-academy-staging"` and `activeFirestoreDatabaseId: "(default)"` by default.

2. **Client Configuration Resolution (`/src/firebase.ts:37–90`):**
   - Updated `/src/firebase.ts` to inspect `FIREBASE_PROJECT_ID`, `STAGING_FIREBASE_PROJECT_ID`, and `VITE_FIREBASE_PROJECT_ID` (along with `FIREBASE_DATABASE_ID` / `VITE_FIREBASE_DATABASE_ID`) before `/firebase-applet-config.json`.
   - Added the identical fail-closed `REQUIRE_ISOLATED_STAGING === 'true'` / `VITE_REQUIRE_ISOLATED_STAGING === 'true'` guard (`FATAL_STAGING_GUARD`) so client and Node imports never fall back to `/firebase-applet-config.json` in isolated staging mode.

---

## 2. Live Read-Only Diagnostics Execution Evidence

### 2.1 Running Application Server Diagnostics (`/api/health` and `/api/auth/public-config`)
Executed against the live server on port `3000` at `2026-12-06T16:23:50Z`:

```json
GET http://127.0.0.1:3000/api/health
{
  "ok": true,
  "status": "healthy",
  "activeFirebaseProjectId": "shikshantar-academy-staging",
  "activeFirestoreDatabaseId": "(default)",
  "stagingIsolated": true
}
```

```json
GET http://127.0.0.1:3000/api/auth/public-config
{
  "turnstileSiteKey": "0x4AAAAAAGJQ8x1AqzQMAYYt",
  "activeFirebaseProjectId": "shikshantar-academy-staging",
  "activeFirestoreDatabaseId": "(default)",
  "stagingIsolated": true
}
```

### 2.2 Client & Server Project Parity Check (`FIREBASE_PROJECT_ID=shikshantar-academy-staging`)
Executed at `2026-12-06T16:24:16Z` (`EXIT_CODE=0`):

```text
CLIENT_FIREBASE_RESOLVED: {"projectId":"shikshantar-academy-staging","firestoreDatabaseId":"(default)"}
SERVER_FIREBASE_RESOLVED: {"activeFirebaseProjectId":"shikshantar-academy-staging","activeFirestoreDatabaseId":"(default)","stagingIsolated":true}
```

- **Result:** **`PASS`** — Both `src/firebase.ts` and `server.ts` resolve `projectId: "shikshantar-academy-staging"` and `firestoreDatabaseId: "(default)"`, with fail-closed protection against falling back to `/firebase-applet-config.json` (`project-4b410c97-a152-49e7-940`).
