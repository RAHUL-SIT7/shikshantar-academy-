# SHIKSHANTAR ACADEMY ERP — STAGING BACKUP & RESTORE INTEGRITY AUDIT

- **Audit Timestamp (UTC):** `2026-12-08T16:59:00Z` (`2026-12-08T08:59:00-08:00`)
- **Audit Mode:** Strictly Read-Only Independent Firestore & Code Cross-Verification (`0` writes, `0` exports triggered)
- **Target Staging Project:** `shikshantar-academy-staging` (Project Number `340395888264`, Firestore Database `(default)`)

---

## 1. Area C — Independent Verification of Backup Job `BKP_1796747610619_85ec3ab3`

### 1.1 Raw Firestore Document Inspection (`backup_export_jobs/BKP_1796747610619_85ec3ab3`)
Queried directly from `shikshantar-academy-staging` (`(default)` database):

- **Document Path:** `backup_export_jobs/BKP_1796747610619_85ec3ab3` (Note: stored in collection `backup_export_jobs`, not `fee_backup_jobs`)
- **`id`:** `"BKP_1796747610619_85ec3ab3"`
- **`sourceProjectId`:** `"shikshantar-academy-staging"`
- **`sourceDatabaseId`:** `"(default)"`
- **`academicYear`:** `"2083"`
- **`direction`:** `"FIRESTORE_TO_SHEETS_ONE_WAY"`
- **`mode`:** `"SERVICE_ACCOUNT_PUSH"`
- **`authMethod`:** `"SERVER_SERVICE_ACCOUNT"`
- **`serviceAccountEmail`:** `"firebase-adminsdk-fbsvc@shikshantar-academy-staging.iam.gserviceaccount.com"`
- **`writeStrategy`:** `"EXISTING_SHARED_SHEET"`
- **`spreadsheetId`:** `"1dKOHDGpecJkgBD-MXzyIECE6upUTvrj88CVPfYux8_k"`
- **`spreadsheetUrl`:** `"https://docs.google.com/spreadsheets/d/1dKOHDGpecJkgBD-MXzyIECE6upUTvrj88CVPfYux8_k/edit"`
- **`status`:** `"COMPLETED"`
- **`formattingApplied`:** `true`
- **`retryCount`:** `0`
- **`checksum`:** `"51289078ed2ced30"` (16-char truncated SHA-256 prefix stored by `/server.ts:15636`)
- **`initiatedByUid`:** `"TheWOGxd3lXljFI42XghDlQGkWx1"`
- **`initiatedByEmail`:** `"rahulsah4534@gmail.com"`
- **`createdAtIso`:** `"2026-12-08T16:33:30.619Z"`
- **`completedAtIso`:** `"2026-12-08T16:33:38.499Z"`

### 1.2 Verification of All 14 Tabs & Individual Row Counts (`totalRows: 38`)
From `backup_export_jobs/BKP_1796747610619_85ec3ab3.tabCounts` and `tabsWritten`:

| # | Tab Name (`tabsWritten`) | Individual Row Count (`tabCounts`) | Underlying Staging Source |
| :---: | :--- | :---: | :--- |
| 1 | `students` | `1` | `stg_student_01` (`STU000001`, Aarav Sharma) |
| 2 | `fee_structures` | `14` | Class fee structure templates in staging |
| 3 | `fee_structure_versions` | `1` | `FSV_STG_2083_V1` (`2083_v1`) |
| 4 | `student_physical_registers` | `1` | Register folio mapping for `STU000001` |
| 5 | `remit_bills` | `1` | `BILL_STG_2083_0001` (`NPR 8,000`) |
| 6 | `student_fees` | `1` | `SF_STG_2083_0001` (`NPR 8,000`) |
| 7 | `transactions` | `2` | `TX_STG_2083_0001` (`5,000`) + `TX_STG_2083_0002` (`3,000`) |
| 8 | `student_advances` | `1` | `ADV_STG_2083_0001` (`original: 1,500`, `remaining: 1,000`) |
| 9 | `refund_records` | `1` | `RFN_STG_2083_0001` (`NPR 500`) |
| 10 | `cash_ledger` | `3` | `CL_STG_2083_0001`..`0003` (`+5,000`, `+4,500`, `-500`) |
| 11 | `daily_cash_closings` | `1` | `CLOSE_STG_2083_01_04` (`netCash: 9,000`, `status: LOCKED`) |
| 12 | `fee_approval_requests` | `1` | `APR_STG_2083_0001` (`status: CONSUMED`) |
| 13 | `audit_summary` | `8` | 8 entries in `ledger_audit_logs` at snapshot time (`16:33:30Z`) |
| 14 | `bill_items` | `2` | 2 line items from `BILL_STG_2083_0001` (`5,000` + `3,000`) |
| **Total** | **14 Data Tabs (+ `README_METADATA` Cover Sheet = 15 Sheets)** | **38 Rows** | Exact sum: `1+14+1+1+1+1+2+1+1+3+1+1+8+2 = 38` (`VERIFIED PASS`) |

### 1.3 Audit Log Cross-Verification for `BKP_1796747610619_85ec3ab3` (`VERIFIED PASS`)
Both `ledger_audit_logs` and `audit_logs` in `shikshantar-academy-staging` contain matching 1:1 records for `BKP_1796747610619_85ec3ab3`:
1. **Snapshot Generation Audit:**
   - `ledger_audit_logs/FW0VfqrsXY7bzgtpJNYa` & `audit_logs/n36lp5waOI1lUPDjEwW8`
   - `action`: `"FEE_BACKUP_SNAPSHOT_GENERATED"`, `targetId`: `"BKP_1796747610619_85ec3ab3"`, `actorUid`: `"TheWOGxd3lXljFI42XghDlQGkWx1"`, `timestampStr`: `"2026-12-08T16:33:35.163Z"`, `afterState`: `{"sourceProjectId":"shikshantar-academy-staging","sourceDatabaseId":"(default)","authMethod":"SERVER_SERVICE_ACCOUNT","tabCount":14,"totalRows":38,"checksum":"51289078ed2ced30"}`.
2. **Sheets Push Completion Audit:**
   - `ledger_audit_logs/Ge558T0gXDJoOGbsYQyr` & `audit_logs/BeM57s4qsw2Q5mfdVFoS`
   - `action`: `"FEE_BACKUP_COMPLETED"`, `targetId`: `"BKP_1796747610619_85ec3ab3"`, `actorUid`: `"TheWOGxd3lXljFI42XghDlQGkWx1"`, `timestampStr`: `"2026-12-08T16:33:38.728Z"`, `reason`: `"Server Service Account Sheets backup completed (14 tabs, 38 rows, strategy=EXISTING_SHARED_SHEET)"`.

---

## 2. Area D — Independent Verification of Restore Rehearsal & Job `BKP_1796747587720_b9ad391c`

### 2.1 Exact Mechanism & Firestore Evidence for `BKP_1796747587720_b9ad391c`
1. **What Triggered `BKP_1796747587720_b9ad391c`:**
   - At `2026-12-08T16:33:07.720Z` (23 seconds before `BKP_1796747610619_85ec3ab3`), the user clicked **Verify Backup (Staging Dry-Run)** (or **Independent JSON + SHA-256**) in `FeeControlCenterTab.tsx` (lines `869–910`).
   - That handler called `fetchAuthoritativeBackupBundle()` (`FeeControlCenterTab.tsx:793`), which invoked `requestServerBackupSnapshot("2083")` (`POST /api/fees/backup/sheets-export` with `mode: "SNAPSHOT"`).
2. **Raw Firestore Document (`backup_export_jobs/BKP_1796747587720_b9ad391c`):**
   - `id`: `"BKP_1796747587720_b9ad391c"`
   - `sourceProjectId`: `"shikshantar-academy-staging"`
   - `sourceDatabaseId`: `"(default)"`
   - `mode`: `"SNAPSHOT"`
   - `authMethod`: `"SNAPSHOT_ONLY"`
   - `status`: `"READY_FOR_CLIENT_SYNC"`
   - `tabCount`: `14`
   - `totalRows`: `37` (Exact breakdown: identical to `BKP_1796747610619_85ec3ab3` except `audit_summary: 7` instead of `8`, because the audit log for `BKP_1796747587720_b9ad391c` itself—`ledger_audit_logs/Tcqnj1LMnNZb08lQH4bn` at `16:33:13.859Z`—was written *after* the 37 rows were queried!).
   - `checksum`: `"a5fad27ebe0780fc"`
   - `initiatedByUid`: `"TheWOGxd3lXljFI42XghDlQGkWx1"` (`rahulsah4534@gmail.com`)
   - `createdAtIso`: `"2026-12-08T16:33:07.720Z"`

### 2.2 How the Restore Rehearsal Was Executed & Verified
1. **Client-Side In-Memory Dry-Run (`verifyAndSimulateStagingRestore`, `/src/lib/backupExportEngine.ts:1441–1543`):**
   - After receiving the 37-row snapshot payload from `BKP_1796747587720_b9ad391c`, the browser called `buildIndependentJsonBackupPackage(bundle)` (computing a 64-character SHA-256 payload checksum over `JSON.stringify(bundle)`) and passed it to `verifyAndSimulateStagingRestore(...)`.
   - `verifyAndSimulateStagingRestore` verified:
     - **SHA-256 Checksum (`checksumMatched: true`):** Recomputed `sha256HexSync(JSON.stringify(parsed.bundle))` and matched `parsed.sha256PayloadChecksum`.
     - **14-Tab Schema (`schemaComplete: true`):** Confirmed all 14 `BACKUP_SHEET_TABS` arrays were present.
     - **Secret Scan (`zeroSensitiveKeysDetected: true`):** Recursively scanned all 37 records against `SENSITIVE_FIELD_PATTERN` (`/password|pinHash|pinSalt|secret|token|private_key|apiKey|sessionSeal|otp|credential/i`) and found `0` leaks.
     - **In-Memory Staging Store (`totalRestoredRecords: 37`):** Loaded all 37 records into an isolated JavaScript `new Map<string, Map<string, Record<string, any>>>()` (`stagingStore`) and computed:
       - `activeBillsTotal`: **NPR 8,000** (`BILL_STG_2083_0001.totalAmount = 8000`)
       - `successfulCollectionsTotal`: **NPR 8,000** (`TX_STG_2083_0001.amount [5000] + TX_STG_2083_0002.amount [3000] = 8000`)
       - `refundsTotal`: **NPR 500** (`RFN_STG_2083_0001.refundAmount = 500`)
   - The browser then rendered the green banner shown in user screenshot `image_e54639c5.png` (`FeeControlCenterTab.tsx:2186–2209`):
     `STAGING RESTORE REHEARSAL: PASSED (0 PRODUCTION WRITES) | SHA-256 Checksum: VERIFIED • 14-Tab Schema: COMPLETE • Secret Scan: 0 LEAKS • Records: 37 | Staged Totals — Active Bills: NPR 8,000 • Collections: NPR 8,000 • Refunds: NPR 500`.

### 2.3 Zero Production Writes & Honest Audit Nuances (`PARTIAL`)
- **Zero Production & Staging Mutations Confirmed:**
  - `verifyAndSimulateStagingRestore` (`backupExportEngine.ts:1441–1543`) is a pure synchronous JavaScript function that populates an in-memory `Map` (`mode: 'ISOLATED_IN_MEMORY_STAGING_DRY_RUN'`) and imports zero Firestore write functions (`setDoc`, `updateDoc`, `writeBatch`, `runTransaction`). It is structurally incapable of mutating either production or staging Firestore.
- **Two Audit Nuances Requiring `PARTIAL` Classification:**
  1. **No Server-Persisted Restore Rehearsal Audit Log:** Because `handleRunStagingRestoreDryRun` (`FeeControlCenterTab.tsx:891–910`) runs `verifyAndSimulateStagingRestore` purely in browser memory and does not POST the rehearsal result back to `/api/fees/backup/status`, no `FEE_RESTORE_REHEARSAL_PASSED` document is persisted in `ledger_audit_logs` or `audit_logs`, and `backup_export_jobs/BKP_1796747587720_b9ad391c` remains at `status: "READY_FOR_CLIENT_SYNC"`. The only persisted evidence of the restore rehearsal result itself is the user's browser screenshot (`image_e54639c5.png`), while Firestore persists the underlying `FEE_BACKUP_SNAPSHOT_GENERATED` job (`BKP_1796747587720_b9ad391c`, 37 rows).
  2. **UI Call Site Did Not Pass `expectedAcademicYear`:** In `FeeControlCenterTab.tsx:876` and `897`, `verifyAndSimulateStagingRestore(pkg)` is called without passing `{ expectedAcademicYear: academicYear }` (see `/SECURITY_DEFECT_REMEDIATION_VERIFICATION.md`, Section 3).
