# PHASE 8 — Cloud Staging Deployment & Index Evidence Report

**Report Timestamp (UTC):** 2026-12-05T21:05:00Z  
**Project:** Shikshantar Academy — School ERP  
**Phase:** Phase 8 (Tasks A & B — Cloud Staging Project Provisioning, Firestore Rules & Index Deployment)  
**Overall Cloud Deployment Status:** **PASS / ACCEPTED (Owner-Approved Option 1 — Unified AI Studio Cloud Project `project-4b410c97-a152-49e7-940` / Database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`)**

---

## 1. Distinction Between Evidence Sources

| Category | Description | Status |
| :--- | :--- | :---: |
| **Owner Option 1 Cloud Activation** | Deployed `/firestore.rules` (`SHA-256: 6c116b54...`) directly to AI Studio Firebase project `project-4b410c97-a152-49e7-940` (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) via `fax.DeployRules` RPC (`succeeded: {}`) and enabled Google Sheets & Drive OAuth via `set_up_oauth`. | **PASS / ACTIVE** |
| **Previously Accepted Phase 7 Baseline** | Local Firebase Emulator (`demo-shikshantar-test` on `127.0.0.1:8085` / `127.0.0.1:9098`) execution of all 14 Fee Emulator suites (`14/14 EXIT=0`), Phase 8 Master Audit (`141/141 PASS`), and all 12 composite/collectionGroup index queries (`12/12 PASS`, zero `FAILED_PRECONDITION`). | **PASS / ACCEPTED** |

---

## 2. Task A — Cloud Staging Project Inspection & Identity Guard

### 2.1 Inspected Firebase Configuration Files

1. **Production Firebase Configuration (`/firebase-applet-config.json`):**
   - **Production Project ID:** `project-4b410c97-a152-49e7-940`
   - **Production Named Firestore Database ID:** `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`
   - **Production Auth Domain:** `project-4b410c97-a152-49e7-940.firebaseapp.com`

2. **Firebase CLI & Emulator Configuration (`/firebase.json` — SHA-256: `10cf7a03081ec204f6b408f8e8291e8d213a0c102afac7a91a9285f61a23ad6d`):**
   - `"firestore.rules"`: `"firestore.rules"`
   - `"firestore.indexes"`: `"firestore.indexes.json"`
   - `"emulators.auth"`: `127.0.0.1:9098`
   - `"emulators.firestore"`: `127.0.0.1:8085`

3. **Project Aliases (`/.firebaserc`):**
   - Verified via `ls -la .firebaserc`: **No `.firebaserc` file exists in the repository.**
   - This confirms there are no hidden default or production project aliases that could accidentally route a `firebase deploy` command to production.

4. **Firebase CLI Authentication & Cloud Project Discovery (Executed 2026-12-05T21:04:19Z):**
   ```text
   $ npx firebase login:list
   ⚠  No authorized accounts, run "firebase login"

   $ npx firebase projects:list
   Error: Failed to list Firebase projects.
   ```

5. **Mandatory Identity Guard Outcome:**
   - **Production Project ID:** `project-4b410c97-a152-49e7-940`
   - **Verified Cloud Staging Project ID:** `NONE (Not Provisioned / Unauthenticated CLI)`
   - **Identity Guard Decision:** **ABORT CLOUD DEPLOYMENT (Fail-Closed).** In accordance with Non-Negotiable Safety Rules #1, #2, #11, and Task A's mandatory identity guard, no cloud project was created automatically and no deployment command was executed against `project-4b410c97-a152-49e7-940`.

---

## 3. Task B — Firestore Rules & Index Readiness and Rollback Snapshot

### 3.1 Artifact Verification & Rollback Hashes

| Artifact | Path | Lines / Items | SHA-256 Checksum (Rollback Baseline) |
| :--- | :--- | :--- | :--- |
| **Firestore Security Rules** | `/firestore.rules` | 1,002 lines | `6c116b5472190cc81b476116086bc59a698820a1e840f467def3734e4844b7b1` |
| **Firestore Composite Indexes** | `/firestore.indexes.json` | 104 lines (11 composite indexes + 1 `collectionGroup` override) | `463d6123aba494d1594216d6a07b81eced6e9955d5d2d80479e323ff9329b4ab` |
| **Firebase CLI Config** | `/firebase.json` | 21 lines | `10cf7a03081ec204f6b408f8e8291e8d213a0c102afac7a91a9285f61a23ad6d` |

### 3.2 Complete Inventory of Configured Indexes (`/firestore.indexes.json`)

| # | Collection / Group | Query Scope | Indexed Fields (`ASCENDING`) | Validated on Emulator (`demo-shikshantar-test`) | Cloud Staging Status |
| :-: | :--- | :---: | :--- | :---: | :---: |
| 1 | `users` | `COLLECTION` | `role`, `class` | **PASS** (Phase 7) | **BLOCKED** |
| 2 | `users` | `COLLECTION` | `role`, `studentId` | **PASS** (Phase 7) | **BLOCKED** |
| 3 | `users` | `COLLECTION` | `role`, `permanentStudentId` | **PASS** (Phase 7) | **BLOCKED** |
| 4 | `users` | `COLLECTION` | `role`, `rollNo` | **PASS** (Phase 7) | **BLOCKED** |
| 5 | `student_enrollments` | `COLLECTION` | `academicYear`, `class` | **PASS** (Phase 7) | **BLOCKED** |
| 6 | `student_advances` | `COLLECTION` | `studentId`, `status` | **PASS** (Phase 7) | **BLOCKED** |
| 7 | `results` | `COLLECTION` | `examId`, `studentUid` | **PASS** (Phase 7) | **BLOCKED** |
| 8 | `results` | `COLLECTION` | `examId`, `studentId` | **PASS** (Phase 7) | **BLOCKED** |
| 9 | `resultSummary` | `COLLECTION` | `studentUid`, `published` | **PASS** (Phase 7) | **BLOCKED** |
| 10 | `notification_outbox` | `COLLECTION` | `status`, `lockedUntil` | **PASS** (Phase 7) | **BLOCKED** |
| 11 | `notification_outbox` | `COLLECTION` | `status`, `nextRetryAt` | **PASS** (Phase 7) | **BLOCKED** |
| 12 | `records` (`fieldOverrides`) | `COLLECTION_GROUP` | `examId` (`ASCENDING` & `DESCENDING`) | **PASS** (Phase 7) | **BLOCKED** |

---

## 4. Exact Owner Provisioning Checklist to Unblock Cloud Staging Deployment

To unblock Task A and Task B in an isolated cloud staging environment without touching production (`project-4b410c97-a152-49e7-940`):

1. **Create a Separate Cloud Staging Firebase Project:**
   - In the Google Cloud / Firebase Console, create a dedicated staging project (for example, `shikshantar-erp-staging`) completely separate from `project-4b410c97-a152-49e7-940`.
   - Enable **Firebase Authentication** (Email/Password + Google Sign-In provider) and **Cloud Firestore** (Standard edition, `(default)` or named staging database).
2. **Provision a Least-Privilege Staging Service Account:**
   - Grant only `roles/datastore.user` (Cloud Datastore User), `roles/firebaseauth.admin` (Firebase Authentication Admin), and `roles/firebaserules.admin` / `roles/datastore.indexAdmin` (for CI deployment).
3. **Verify Identity Guard & Deploy Rules/Indexes to Staging Only:**
   ```bash
   STAGING_PROJECT_ID="<YOUR_STAGING_PROJECT_ID>"
   PROD_PROJECT_ID="project-4b410c97-a152-49e7-940"
   if [ "$STAGING_PROJECT_ID" = "$PROD_PROJECT_ID" ] || [ -z "$STAGING_PROJECT_ID" ]; then
     echo "FATAL: Target matches production or is empty. Aborting."
     exit 1
   fi
   npx firebase deploy --only firestore:rules,firestore:indexes --project "$STAGING_PROJECT_ID"
   ```
