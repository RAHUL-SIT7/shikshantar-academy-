# SHIKSHANTAR ACADEMY ERP — BACKUP & RESTORE SECURITY REPORT

- **Assessment Timestamp:** `2026-12-07T18:42:10Z`
- **Target Staging Environment:** `shikshantar-academy-staging` (Project Number `340395888264`, Firestore Database `(default)`)
- **Backup Directionality:** Strictly One-Way Export (Firestore `(default)` is the sole source of truth; Google Sheets and Excel `.xlsx` are read-only external mirrors)
- **Source Code Modification Status:** Read-only audit (`0` files modified)

---

## 1. Backup & Restore Security Architecture

1. **14-Tab Structured Financial Schema (`BACKUP_SHEET_TABS`, `/src/lib/backupExportEngine.ts`):**
   - Every backup snapshot exports `README_METADATA` plus 14 canonical financial tabs (`student_master`, `fee_structure_versions`, `student_fee_ledgers`, `remit_bills`, `transactions`, `payment_receipt_locks`, `student_advances`, `student_concessions`, `refund_records`, `cancellation_records`, `approval_requests`, `daily_cash_closings`, `reconciliation_reports`, `ledger_audit_logs`).
2. **Recursive Secret Scrubbing (`sanitizeBackupRow`, `/server.ts:15524` & `SENSITIVE_FIELD_PATTERN`, `/src/lib/backupExportEngine.ts:1484`):**
   - Prior to serialization, the exporter recursively strips any key matching `/password|pinHash|pinSalt|secret|token|private_key|apiKey|sessionSeal|otp|credential/i`.
   - During restore verification (`verifyAndSimulateStagingRestore`), a deep recursive scan rejects any package containing sensitive keys (`zeroSensitiveKeysDetected: false`).
3. **SHA-256 Payload Checksum & Isolated In-Memory Restore Rehearsal (`verifyAndSimulateStagingRestore`, `/src/lib/backupExportEngine.ts:1441`):**
   - Computes a 64-character hex SHA-256 digest over the canonical serialized `bundle` (`sha256PayloadChecksum`).
   - Performs restore rehearsal exclusively inside an in-memory `Map` (`mode: "ISOLATED_IN_MEMORY_STAGING_DRY_RUN"`), ensuring zero mutations against live Firestore.
4. **Google Sheets Export Modes & SSRF/Traversal Protection (`extractGoogleResourceId`, `/api/_lib/googleSheetsServiceAccount.ts`):**
   - Validates spreadsheet/folder inputs against strict alphanumeric/hyphen/underscore length (`20..120` chars) and restricts URLs solely to `docs.google.com` and `drive.google.com` (`SA-01` `PASS`).

---

## 2. Backup & Restore Security Test Matrix (`BKP-01` to `BKP-08`)

| Test ID | Scenario | Component / Endpoint | Synthetic Input | Actual Result & Evidence | Classification |
| :--- | :--- | :--- | :--- | :--- | :---: |
| `BKP-01` | Checksum tampering detection | `verifyAndSimulateStagingRestore` (`backupExportEngine.ts:1462`) | `remit_bills[0].paidAmount` altered by `+1 NPR` (`2000 -> 2001`) after SHA-256 checksum calculation | `{"valid":false,"checksumMatched":false,"errors":["SHA-256 payload checksum mismatch — backup file may be corrupted or tampered."]}` | `PASS` |
| `BKP-02` | Partial backup (missing tab) detection | `verifyAndSimulateStagingRestore` (`backupExportEngine.ts:1469`) | `datasets.ledger_audit_logs` removed from backup bundle | `{"valid":false,"schemaComplete":false,"errors":["Missing required backup tabs: ledger_audit_logs"]}` | `PASS` |
| `BKP-03` | Duplicate backup retry & exponential backoff | `pushOneWayBackupToGoogleSheets` & `POST /api/fees/backup/status` | Simulated `HTTP 429` rate limit on attempt 1 followed by retry | Single `fee_backup_jobs` record transitions to `COMPLETED` with `retryCount: 1`; logs `FEE_BACKUP_FAILED` then `FEE_BACKUP_COMPLETED` (`P4-02`, `E2E-16`) | `PASS` |
| `BKP-04` | Unauthorized backup export & target override | `GET /api/fees/backup/status` & `POST /api/fees/backup/sheets-export` | Unauthenticated caller (`LIVE_STAGING`), `teacher` caller, and `secondary` admin passing `targetSpreadsheetInput` | Unauthenticated -> `HTTP 401`; Teacher -> `HTTP 403`; Secondary Admin custom target -> `HTTP 403` (`Only Primary Admin can specify a custom Google Sheet or Drive Folder target`) | `PASS` |
| `BKP-05` | OAuth revocation during export | `pushOneWayBackupToGoogleSheets` & browser Google Sign-In OAuth session | Automated `401/403` mid-export failure vs live browser Google OAuth revocation mid-flight | Automated test logs `FEE_BACKUP_FAILED` and preserves Firestore (`PASS`); live browser OAuth revocation mid-export is `BLOCKED` pending interactive browser Google Sign-In session on staging | `BLOCKED` |
| `BKP-06` | Wrong academic year restore validation | `verifyAndSimulateStagingRestore` (`backupExportEngine.ts:1441`) & `/api/fees/backup/sheets-export` | Restore `2082 BS` snapshot into `2083 BS` target context | `DEFECT-BKP-01`: `verifyAndSimulateStagingRestore` lacks an `expectedAcademicYear` parameter and returns `valid: true` for wrong-year packages; `/api/fees/backup/sheets-export` queries collections without filtering by `academicYear` | `FAIL` |
| `BKP-07` | Secret leakage scrubbing & detection | `sanitizeBackupRow` (`server.ts:15524`) & `verifyAndSimulateStagingRestore` | Injected `pinHash: "leaked_hash_val"` inside `remit_bills[0]` | Exporter strips secret keys; restore verifier rejects package: `{"valid":false,"zeroSensitiveKeysDetected":false,"errors":["Sensitive credential/secret field detected inside backup dataset."]}` | `PASS` |
| `BKP-08` | Production token rejection by staging backup endpoint | `POST http://127.0.0.1:3000/api/fees/backup/sheets-export` | Production-audience JWT (`aud: "project-4b410c97-a152-49e7-940"`) | Rejected live by staging server with `HTTP 401` (`{"error":"Unauthorized: Invalid, expired, or malformed authentication token."}`) | `PASS` |

---

## 3. Existing Cloud Staging Backup Audit Evidence in `shikshantar-academy-staging`

Inspection of `shikshantar-academy-staging/fee_backup_jobs` confirmed 4 historical cloud staging backup jobs:
1. `BKP_1796663961394_c9e56248` (`COMPLETED`, `mode: "SERVICE_ACCOUNT_PUSH"`, `exportAuthMode: "SERVER_SERVICE_ACCOUNT"`, `sourceProjectId: "shikshantar-academy-staging"`, `tabCount: 14`, `totalRows: 35`, `spreadsheetId: "1dKOHDGpecJkgBD-MXzyIECE6upUTvrj88CVPfYux8_k"`, `checksumSha256: "20bf3281d7fa578e3461f29346f0e496747e07f64d02109480b37959b6bb0d14"`).
2. `BKP_1796656025145_e783d6b5` (`COMPLETED`, `mode: "SERVICE_ACCOUNT_PUSH"`, `tabCount: 14`, `totalRows: 33`, `checksumSha256: "9d62fb941c139878b9150e23fd97a7e0a31a49ff4788bd3e8e6e227b6980212b"`).
3. `BKP_1796579840251_f2e7eaf6` (`COMPLETED`, `mode: "SNAPSHOT"`, `tabCount: 14`, `totalRows: 18`, `checksumSha256: "4e9990eb8b423bf85ff961a14a46bd83307c3386416c7a89660a70f6f8368352"`).
4. `BKP_STG_2083_CLOUD_0001` (`COMPLETED`, `tabCount: 14`, `totalRows: 18`, `checksumSha256: "cf74ce28135b832a8cfeb0878a5d664180be8655e503d5a53087d92e54f2592c"`).

---

## 4. Discovered Defect & Blocked Item Details

1. **`DEFECT-BKP-01` (`BKP-06` — Missing Academic Year Binding in Restore Rehearsal & Export Query Scope):**
   - **Location:** `/src/lib/backupExportEngine.ts:1441` (`verifyAndSimulateStagingRestore`) and `/server.ts:15577–15606` (`/api/fees/backup/sheets-export`).
   - **Impact:** An operator could rehearse or stage a backup taken from `2082 BS` into a `2083 BS` operational session without `verifyAndSimulateStagingRestore` flagging an academic-year mismatch. Additionally, `/api/fees/backup/sheets-export` fetches up to `spec.limit` documents per collection without filtering by `academicYear`.
   - **Recommended Fix (Awaiting Owner Approval):** Add `expectedAcademicYear?: string` validation to `verifyAndSimulateStagingRestore` so it returns `valid: false` with an explicit error whenever `parsed.bundle.metadata.academicYear !== expectedAcademicYear`.
2. **`BKP-05` (`BLOCKED` — Live Browser OAuth Revocation Mid-Export):**
   - **Reason for `BLOCKED` Classification:** All 4 cloud staging backups in `shikshantar-academy-staging` were executed via `SERVER_SERVICE_ACCOUNT` (`SERVICE_ACCOUNT_PUSH`) or `SNAPSHOT`. Testing live browser Google OAuth revocation mid-export requires an interactive browser Google Sign-In session on `shikshantar-academy-staging`.
