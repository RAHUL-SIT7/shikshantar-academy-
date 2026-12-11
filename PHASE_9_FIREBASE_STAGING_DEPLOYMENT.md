# PHASE 9 — TASK 1: FIREBASE CLOUD STAGING DEPLOYMENT VERIFICATION

**Date:** 2026-04-17  
**Production Reference Project:** `project-4b410c97-a152-49e7-940` (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) — **PROTECTED (0 Production Deploys)**  
**Isolated Cloud Staging Target:** `<STAGING_PROJECT_ID>` (`STAGING_PROJECT_ID !== "project-4b410c97-a152-49e7-940"`)  
**Category 2 (Local Emulator Compilation & Validation) Status:** **`PASS`**  
**Category 4 (Actual Isolated Cloud Staging Deployment) Status:** **`BLOCKED`**

---

## 1. Evidence Classification & Project Identity Guard

| Check | Category | Result | Evidence |
|---|---|---|---|
| Production Project Protection Guard (`STAGING_PROJECT_ID !== "project-4b410c97-a152-49e7-940"`) | Safety Gate | **`ENFORCED`** | `.firebaserc` currently binds `default` to `project-4b410c97-a152-49e7-940`. No production deployment was executed. |
| Separate Cloud Staging Firebase Project Provisioned | Category 4 (Cloud Staging) | **`BLOCKED`** | No separate cloud staging project ID exists in `.firebaserc` or container environment variables. |
| Firebase CLI Cloud Authentication | Category 4 (Cloud Staging) | **`BLOCKED`** | Running `firebase projects:list` in the non-interactive container returns `Firebase CLINotAuthenticatedError`. |
| `firestore.rules` (762 lines) Compilation & 141-Assertion Matrix | Category 2 (Isolated Emulator) | **`PASS`** | Compiled with `0` errors on `127.0.0.1:8085`; `141/141` RBAC and schema validation assertions `PASS`. |
| `firestore.indexes.json` (12 composite indexes) Query Verification | Category 2 (Isolated Emulator) | **`PASS`** | All `12/12` composite index shapes loaded and verified with real multi-field filtered/ordered queries. |

---

## 2. Owner Commands Required to Complete Category 4 Cloud Staging Deployment

Run these commands from an authenticated workstation after creating a separate Firebase staging project (e.g., `shikshantar-erp-staging`):

```bash
# 1. Authenticate Firebase CLI
firebase login

# 2. Enforce Project Identity Guard (never deploy to production)
export STAGING_PROJECT_ID="shikshantar-erp-staging"
export PROD_PROJECT_ID="project-4b410c97-a152-49e7-940"
if [ "$STAGING_PROJECT_ID" = "$PROD_PROJECT_ID" ]; then
  echo "ABORT: STAGING_PROJECT_ID matches production!"
  exit 1
fi

# 3. Register staging alias and verify target
firebase use --add "$STAGING_PROJECT_ID" --alias staging
firebase use staging

# 4. Deploy Firestore Rules and Composite Indexes to staging ONLY
firebase deploy --only firestore:rules,firestore:indexes --project "$STAGING_PROJECT_ID"
```
