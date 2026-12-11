# FIRESTORE RULES AND INDEXES — IMPLEMENTATION & CLOUD STAGING VERIFICATION

**Project:** Shikshantar Academy — School ERP  
**Audit Date (UTC):** `2026-12-06T15:24:07Z`  
**Inspected Files:** `/firestore.rules` (762 lines), `/firestore.indexes.json` (104 lines), `/firebase.json` (21 lines)

---

## 1. Source-Code Verification of `firestore.rules` and `firestore.indexes.json`

1. **Index File Presence & `firebase.json` Binding (`PASS`):**
   - `/firebase.json` lines `2–5` reference `"rules": "firestore.rules"` and `"indexes": "firestore.indexes.json"`.
2. **Composite Indexes & Collection-Group Overrides (`PASS` in Source):**
   - `/firestore.indexes.json` lines `2–91` define `11` collection-scoped composite indexes (`users` x4, `student_enrollments` x1, `student_advances` x1, `results` x2, `resultSummary` x1, `notification_outbox` x2).
   - `/firestore.indexes.json` lines `92–102` define `1` `fieldOverrides` entry for collection group `records` on `examId` (`COLLECTION` ASC, `COLLECTION_GROUP` ASC, `COLLECTION_GROUP` DESC).
3. **Security Rule Policy Verification (`/firestore.rules`, 762 lines — `PASS`):**
   - **Three-Role Model:** Enforces `admin`, `teacher`, and `student` (`isValidRole`). Zero `accountant` role rules exist.
   - **Primary Admin Tier:** `isPrimaryAdmin()` checks primary admin email (`rahulsah4534@gmail.com`) or `adminTier == 'primary'` as an authorization tier within `admin`.
   - **Student Privacy & IDOR Protection:** Blocks student self-updates to financial, scholarship, discount, fee-override, class, section, roll, and permanent-ID fields (`FIX-01`, `P3-02`).
   - **Server-Enforced Financial & PIN Writes:** `fee_governance_secrets` (`allow read, write: if false;` for all clients), `fee_structure_versions` (immutable client rules), and `ledger_audit_logs` (immutable audit trail) are protected against client tampering.
   - **No Broad Insecure `allow read, write: if true` Rules:** Verified across all 762 lines.

---

## 2. Cloud Staging Deployment Status (`shikshantar-academy-staging`)

| Artifact | Cloud Staging Status (`shikshantar-academy-staging`) | Verification Category | Independent Evidence |
|---|---|---|---|
| **`firestore.rules`** | **`DEPLOYED & ACTIVE (`PASS`)`** | **`A. LIVE CLOUD VERIFIED`** | Verified live at `2026-12-06T15:24:07Z` via `app.securityRules().getFirestoreRuleset()`: Active Ruleset **`054b5d93-750a-4180-bf5b-6828f9c6453b`** (`createTime: Sun, 06 Dec 2026 13:55:41 GMT`, `1004` compiled lines). |
| **`firestore.indexes.json` (`9/12` Equality Queries)** | **`ACTIVE (`PASS`)`** | **`A. LIVE CLOUD VERIFIED`** | All 9 two-field equality queries across `users`, `student_enrollments`, `student_advances`, `results`, and `resultSummary` executed and succeeded live against `shikshantar-academy-staging`. |
| **`firestore.indexes.json` (`3/12` Range & Collection-Group Indexes)** | **`NOT DEPLOYED (`PARTIAL`)`** | **`A. LIVE CLOUD VERIFIED (Missing Index Error)`** | `notification_outbox` (`status + lockedUntil`, `status + nextRetryAt`) and `collectionGroup('records')` (`examId`) returned `9 FAILED_PRECONDITION: The query requires an index` because the service account lacks `roles/datastore.indexAdmin` and Firebase CLI is not authenticated. Exact 1-click Firebase Console creation links are documented in `/FIREBASE_STAGING_DEPLOYMENT_EVIDENCE.md`. |
