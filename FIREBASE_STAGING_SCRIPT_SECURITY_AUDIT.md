# FIREBASE STAGING SCRIPT & CONFIGURATION SECURITY AUDIT

**Project:** Shikshantar Academy — School ERP  
**Audit Date (UTC):** `2026-12-06T15:24:07Z`  
**Inspected Files:** `/scripts/run_phase9_cloud_staging.sh`, `/scripts/execute_stage_e_cloud_staging_workflow.ts`, `/.firebaserc`, `/firebase.json`, `/firebase-applet-config.json`, `/server.ts`, `/api/_lib/auth.ts`, `/api/_lib/firestoreRest.ts`, `/src/firebase.ts`

---

## 1. Line-by-Line Audit of `scripts/run_phase9_cloud_staging.sh` (91 Lines)

| Check | Status | Exact File & Line Reference | Forensic Assessment |
|---|---|---|---|
| **Requires explicit staging Project ID** | **`PASS`** | `/scripts/run_phase9_cloud_staging.sh:12–19` | Checks `if [ -z "$STAGING_PROJECT_ID" ]` and exits with code `1`. |
| **Rejects protected production Project ID (`project-4b410c97-a152-49e7-940`)** | **`PASS`** | `/scripts/run_phase9_cloud_staging.sh:9, 22–25` | Compares `$STAGING_PROJECT_ID = "$PROD_PROJECT_ID"` and aborts (`exit 1`). Also checks service account JSON `parsed.project_id === "project-4b410c97-a152-49e7-940"` at lines `49–52`. |
| **Rejects protected production Database ID (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`)** | **`PASS`** | `/scripts/run_phase9_cloud_staging.sh:10, 27–30` | Compares `$STAGING_DATABASE_ID = "$PROD_DATABASE_ID"` and aborts (`exit 1`). |
| **Stops on errors (`set -euo pipefail`)** | **`PASS`** | `/scripts/run_phase9_cloud_staging.sh:2` | Enforces `set -euo pipefail`. |
| **Prevents accidental production fallback** | **`PASS`** | `/scripts/run_phase9_cloud_staging.sh:35–39` & `/server.ts:229–243` | Exports `REQUIRE_ISOLATED_STAGING="true"`, `FIREBASE_PROJECT_ID="$STAGING_PROJECT_ID"`, and `FIREBASE_DATABASE_ID="$STAGING_DATABASE_ID"`. |
| **Verifies Firebase CLI account & active project before deployment** | **`PASS` (In Script) / `BLOCKED` (At Runtime)** | `/scripts/run_phase9_cloud_staging.sh:59–68` | Runs `npx firebase-tools projects:list` and checks `grep -q "$STAGING_PROJECT_ID"`. At runtime in this container, `firebase-tools projects:list` fails because no `firebase login` token exists, causing the script to safely abort at line `61` rather than deploying blindly. |
| **Deploys only to intended staging project** | **`PASS`** | `/scripts/run_phase9_cloud_staging.sh:81` | Passes `--project "$STAGING_PROJECT_ID"` to `firebase-tools deploy --only firestore:rules,firestore:indexes`. |
| **Avoids exposing secrets** | **`PASS`** | `/scripts/run_phase9_cloud_staging.sh:43–56` | Materializes `/tmp/shikshantar_staging_sa.json` with `mode: 0o600` without echoing secret contents. |
| **Uses synthetic data only** | **`PASS`** | `/scripts/run_phase9_cloud_staging.sh:85–86` & `/scripts/execute_stage_e_cloud_staging_workflow.ts:75–385` | Uses synthetic records (`STU000001`, `Aarav Sharma (Cloud Staging Synthetic)`, `RMT-2083-00001`, `RCP-2083-00001`). |

---

## 2. Application Staging Selection & Fallback Analysis

1. **Server-Side Fail-Closed Guard (`/server.ts:219–268`, `/api/_lib/auth.ts:27–76`, `/api/_lib/firestoreRest.ts:6–56`):**
   - When `process.env.REQUIRE_ISOLATED_STAGING === 'true'`, all three modules refuse to read `/firebase-applet-config.json` and throw `FATAL_STAGING_GUARD` if `FIREBASE_PROJECT_ID` is unset or equals `project-4b410c97-a152-49e7-940`.
2. **Important Finding on Default Server & Client Mode:**
   - When `REQUIRE_ISOLATED_STAGING` is not set and `FIREBASE_PROJECT_ID` is not set in `process.env`, `/server.ts:258–260` reads `/firebase-applet-config.json` (`project-4b410c97-a152-49e7-940`), even if `FIREBASE_SERVICE_ACCOUNT_KEY` belongs to `shikshantar-academy-staging`.
   - Client-side `/src/firebase.ts:1–25` imports `/firebase-applet-config.json` directly (`project-4b410c97-a152-49e7-940`).
   - Therefore, while CLI/Admin scripts (`scripts/execute_stage_e_cloud_staging_workflow.ts`) connect strictly to `shikshantar-academy-staging`, switching the full browser UI to `shikshantar-academy-staging` requires setting `FIREBASE_PROJECT_ID=shikshantar-academy-staging` and providing the staging web app config to `/src/firebase.ts`.
