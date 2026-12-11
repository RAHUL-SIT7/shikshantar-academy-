# FIREBASE CLOUD DEPLOYMENT FORENSIC VERIFICATION

**Project:** Shikshantar Academy — School ERP  
**Audit Date (UTC):** `2026-12-06T08:27:00Z`  
**Cloud Staging Verification Verdict:** **`BLOCKED` (No Separate Staging Project Exists)**

---

## 1. Independent Project Identity Inspection

| Configuration / Source | Inspected Path | Actual Value Found | Forensic Finding |
|---|---|---|---|
| **`.firebaserc`** | `/.firebaserc` | *File does not exist* | No multi-project Firebase CLI aliases (`staging` vs `production`) exist in the repository. |
| **`firebase.json`** | `/firebase.json` | `"rules": "firestore.rules"`, `"indexes": "firestore.indexes.json"`, `"emulators": { "auth": 9098, "firestore": 8085 }` | Configures Firestore rules/indexes paths and local emulator ports. |
| **`firebase-applet-config.json`** | `/firebase-applet-config.json` | `"projectId": "project-4b410c97-a152-49e7-940"`, `"firestoreDatabaseId": "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` | Single bound AI Studio Firebase project and named Firestore database. |
| **Client Firebase Init** | `/src/firebase.ts` | Reads `/firebase-applet-config.json` (`project-4b410c97-a152-49e7-940`) | Connects exclusively to `project-4b410c97-a152-49e7-940` unless `VITE_USE_FIREBASE_EMULATOR=true`. |
| **Server Firebase Init** | `/server.ts` (`lines 240–257`) | `loadServerFirebaseConfig()` → `project-4b410c97-a152-49e7-940`, DB `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` | Connects exclusively to `project-4b410c97-a152-49e7-940` unless `USE_FIREBASE_EMULATOR=true`. |
| **Firebase CLI Auth** | `npx firebase-tools projects:list` | `Error: Failed to list Firebase projects` | Non-interactive container has no `firebase login` session or `FIREBASE_TOKEN`. |
| **`firebase.DeployRules` RPC** | AI Studio Integration RPC | `Succeeded: {}` at `2026-12-06T00:05:27-08:00` | Deploys `/firestore.rules` to the bound AI Studio project (`project-4b410c97-a152-49e7-940`), **not** to a separate staging project. |

---

## 2. Answers to Mandatory Section 2 Questions

1. **Does a separate staging Firebase project actually exist?**
   - **NO.** Only `project-4b410c97-a152-49e7-940` exists in the configuration.
2. **What is its exact Project ID?**
   - **None (`N/A — BLOCKED`).**
3. **Is it different from production (`STAGING_PROJECT_ID !== "project-4b410c97-a152-49e7-940"`)?**
   - **NO.** The required condition `STAGING_PROJECT_ID !== PRODUCTION_PROJECT_ID` is **NOT satisfied**.
4. **Does its Firestore database exist?**
   - **Unverifiable / Blocked** because no separate staging project exists. (The bound database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` in `project-4b410c97-a152-49e7-940` exists and contains `17` records: `3` students + `14` fee structures.)
5. **Is Firebase Authentication configured in a separate staging project?**
   - **NO (`BLOCKED`).**
6. **Are the expected authentication providers enabled in a separate staging project?**
   - **Unverifiable (`BLOCKED`).**
7. **Is the application actually connected to staging when staging tests are claimed?**
   - **NO.** When `tests/fee/*` or `scripts/run_option1_cloud_staging_verification.ts` ran, they executed against local in-memory state or local Firebase Emulators (`127.0.0.1:8085` / `127.0.0.1:9098`), not a separate cloud staging Firebase project.
8. **Are production and staging credentials isolated?**
   - **NO (`BLOCKED`).** Because no separate staging project has been provisioned, separate staging credentials do not exist yet.
