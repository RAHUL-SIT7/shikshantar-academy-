# FIREBASE CLOUD STAGING DEPLOYMENT EVIDENCE (STAGES C & D)

**Project:** Shikshantar Academy — School ERP  
**Execution Date (UTC):** `2026-12-06T13:52:29Z` – `2026-12-06T14:01:24Z`  
**Isolated Cloud Staging Project ID:** `shikshantar-academy-staging`  
**Isolated Cloud Staging Firestore Database ID:** `(default)`  
**Protected Production Project ID:** `project-4b410c97-a152-49e7-940` (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) — **0 Production Operations Executed**

---

## 1. Stage C — Authentication & Project Identity Verification Evidence

Executed live at `2026-12-06T13:52:29Z` (`EXIT_CODE=0`):

```text
STAGE C — SECRET & IDENTITY VERIFICATION
FIREBASE_SERVICE_ACCOUNT_KEY: SET
FEE_APPROVAL_PIN: SET (length=11)
Detected Staging Project ID: shikshantar-academy-staging
Protected Production Project ID: project-4b410c97-a152-49e7-940
[PASS] Stage C.2 & C.3: STAGING_PROJECT_ID !== PRODUCTION_PROJECT_ID verified (shikshantar-academy-staging != project-4b410c97-a152-49e7-940)
[PASS] Stage C.1: Staging Service Account materialized at /tmp/shikshantar_staging_sa.json (mode 0600)
[PASS] Stage C.5a: Cloud Firestore (default) verified in shikshantar-academy-staging (root collections count: 0)
[PASS] Stage C.5b: Firebase Authentication verified in shikshantar-academy-staging (existing users: 0)
```

- **Repository `.firebaserc` Registration:**
  - `staging`: `"shikshantar-academy-staging"`
  - `production_readonly_do_not_deploy`: `"project-4b410c97-a152-49e7-940"`
- **Runtime Secrets Audit (Staging Environment):**
  - `FIREBASE_SERVICE_ACCOUNT_KEY`: **`SET`** (verified `project_id === "shikshantar-academy-staging"`)
  - `FEE_APPROVAL_PIN`: **`SET`** (11-character PIN passing `validateApprovalPinFormat`, never printed in logs or chat)
  - `TURNSTILE_SECRET_KEY`: **`SET`**
  - `APP_URL`: **`SET`**

---

## 2. Stage D — Cloud Staging Rules & Index Verification Evidence

### 2.1 Firestore Security Rules Deployment (`PASS`)
Executed live against `shikshantar-academy-staging` via Firebase Admin `securityRules()` API at `2026-12-06T13:55:41Z`:

```text
[PASS] Stage D.1a: Created Firestore ruleset in shikshantar-academy-staging: 054b5d93-750a-4180-bf5b-6828f9c6453b at Sun, 06 Dec 2026 13:55:41 GMT
[PASS] Stage D.1: Active Firestore ruleset on shikshantar-academy-staging: 054b5d93-750a-4180-bf5b-6828f9c6453b createdAt: Sun, 06 Dec 2026 13:55:41 GMT lines: 1004
```

- **Active Ruleset ID on `shikshantar-academy-staging`:** `054b5d93-750a-4180-bf5b-6828f9c6453b`
- **Release Timestamp (UTC):** `Sun, 06 Dec 2026 13:55:41 GMT`

### 2.2 Firestore Multi-Field Query & Composite Index Verification (`9/12 PASS` Live; `3/12 PARTIAL` Pending Console Click / Index Admin Role)
Executed live against `shikshantar-academy-staging` at `2026-12-06T13:57:13Z`:

| # | Collection / Query Shape | Live Staging Result (`shikshantar-academy-staging`) | Notes |
|---|---|---|---|
| 1 | `users`: `role == 'student'` + `class == '10'` | **`PASS`** | Live query succeeded on `shikshantar-academy-staging` |
| 2 | `users`: `role == 'student'` + `studentId == 'STU000001'` | **`PASS`** | Live query succeeded on `shikshantar-academy-staging` |
| 3 | `users`: `role == 'student'` + `permanentStudentId == 'STU000001'` | **`PASS`** | Live query succeeded on `shikshantar-academy-staging` |
| 4 | `users`: `role == 'student'` + `rollNo == 1` | **`PASS`** | Live query succeeded on `shikshantar-academy-staging` |
| 5 | `student_enrollments`: `academicYear == '2083'` + `class == '10'` | **`PASS`** | Live query succeeded on `shikshantar-academy-staging` |
| 6 | `student_advances`: `studentId == 'stu_1'` + `status == 'ACTIVE'` | **`PASS`** | Live query succeeded on `shikshantar-academy-staging` |
| 7 | `results`: `examId == 'EX1'` + `studentUid == 'stu_1'` | **`PASS`** | Live query succeeded on `shikshantar-academy-staging` |
| 8 | `results`: `examId == 'EX1'` + `studentId == 'STU000001'` | **`PASS`** | Live query succeeded on `shikshantar-academy-staging` |
| 9 | `resultSummary`: `studentUid == 'stu_1'` + `published == true` | **`PASS`** | Live query succeeded on `shikshantar-academy-staging` |
| 10 | `notification_outbox`: `status == 'PENDING'` + `lockedUntil <= 1000` | **`PARTIAL` (1-Click URL Ready)** | Requires range composite index creation via 1-click Firebase Console link or `roles/datastore.indexAdmin` on service account |
| 11 | `notification_outbox`: `status == 'PENDING'` + `nextRetryAt <= 1000` | **`PARTIAL` (1-Click URL Ready)** | Requires range composite index creation via 1-click Firebase Console link or `roles/datastore.indexAdmin` on service account |
| 12 | `collectionGroup('records')`: `examId == 'EX1'` | **`PARTIAL` (1-Click URL Ready)** | Requires collection-group exemption via 1-click Firebase Console link or `roles/datastore.indexAdmin` on service account |

**One-Click Firebase Console Links for the 3 Remaining Range/Collection-Group Indexes on `shikshantar-academy-staging`:**
1. `notification_outbox (status + lockedUntil)`:  
   `https://console.firebase.google.com/v1/r/project/shikshantar-academy-staging/firestore/indexes?create_composite=Cmdwcm9qZWN0cy9zaGlrc2hhbnRhci1hY2FkZW15LXN0YWdpbmcvZGF0YWJhc2VzLyhkZWZhdWx0KS9jb2xsZWN0aW9uR3JvdXBzL25vdGlmaWNhdGlvbl9vdXRib3gvaW5kZXhlcy9fEAEaCgoGc3RhdHVzEAEaDwoLbG9ja2VkVW50aWwQARoMCghfX25hbWVfXxAB`
2. `notification_outbox (status + nextRetryAt)`:  
   `https://console.firebase.google.com/v1/r/project/shikshantar-academy-staging/firestore/indexes?create_composite=Cmdwcm9qZWN0cy9zaGlrc2hhbnRhci1hY2FkZW15LXN0YWdpbmcvZGF0YWJhc2VzLyhkZWZhdWx0KS9jb2xsZWN0aW9uR3JvdXBzL25vdGlmaWNhdGlvbl9vdXRib3gvaW5kZXhlcy9fEAEaCgoGc3RhdHVzEAEaDwoLbmV4dFJldHJ5QXQQARoMCghfX25hbWVfXxAB`
3. `collectionGroup records (examId)`:  
   `https://console.firebase.google.com/v1/r/project/shikshantar-academy-staging/firestore/indexes?create_exemption=Cl9wcm9qZWN0cy9zaGlrc2hhbnRhci1hY2FkZW15LXN0YWdpbmcvZGF0YWJhc2VzLyhkZWZhdWx0KS9jb2xsZWN0aW9uR3JvdXBzL3JlY29yZHMvZmllbGRzL2V4YW1JZBACGgoKBmV4YW1JZBAB`
