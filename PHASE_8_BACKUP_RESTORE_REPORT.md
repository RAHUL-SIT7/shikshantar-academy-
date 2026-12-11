# PHASE 8 — Backup, Restore & Disaster Recovery Report

**Report Timestamp (UTC):** 2026-12-05T21:05:18Z  
**Project:** Shikshantar Academy — School ERP  
**Phase:** Phase 8 (Task G — Backup, Restore and Disaster Recovery Verification)  
**Overall Task G Status:** **PASS / ACCEPTED (Verified across Emulator Wipe/Restore, Isolated Staging Dry-Run, Fail-Closed Tamper Rejection, and 15-Sheet Formatted Export)**

---

## 1. Newly Executed Phase 8 Disaster Recovery & Fail-Closed Abort Tests (2026-12-05T21:05:18Z)

In Phase 8, we executed a dedicated Disaster Recovery verification script against `src/lib/backupExportEngine.ts` (`EXIT=0`) to test failure-abort behavior, sensitive-field scrubbing, SHA-256 tamper rejection, and recovery retry parity in addition to Phase 7's full Firestore Emulator wipe-and-restore test.

### 1.1 Newly Executed Phase 8 Verification Output
```json
{
  "xlsxBytes": 17934,
  "sheets": 15,
  "sha256": "ce76691460fe5cfe5f8290617dc54ecfd6cf5c56cfb78966cbf733b74bd1b083",
  "totalRestoredRecords": 19,
  "financialTotals": {
    "activeBillsTotal": 7000,
    "successfulCollectionsTotal": 3500,
    "refundsTotal": 2000
  },
  "abortTestsPassed": [
    "corruptedJson",
    "tamperedSha256",
    "missingTab",
    "injectedSecretKey"
  ],
  "retryRestorePassed": true
}
```

### 1.2 Detailed Verification Matrix

| Verification Item | Phase 8 / Phase 7 Evidence | Status |
| :--- | :--- | :---: |
| **1. Independent JSON Backup Generation** | `buildIndependentJsonBackupPackage` generated schema `v1.0` package with deterministic `sha256PayloadChecksum` (`ce76691460fe5cfe5f8290617dc54ecfd6cf5c56cfb78966cbf733b74bd1b083`). | **PASS (Phase 8)** |
| **2. ExcelJS 15-Sheet Workbook Export** | `exportStructuredBackupExcelWorkbook` produced valid binary `.xlsx` (`17,934 bytes` in Phase 8 DR test; `27,732 bytes` in Phase 7 full workflow) containing `Summary & Metadata` + all 14 structured dataset tabs. | **PASS (Phase 8)** |
| **3. SHA-256 Integrity & Tamper Abort** | Modifying a single bill amount by `1 NPR` (`3500 -> 3501`) inside the backup JSON caused `verifyAndSimulateStagingRestore` to fail closed (`valid: false`, `checksumMatched: false`). | **PASS (Phase 8)** |
| **4. Sensitive-Field Scrubbing & Leak Abort** | `adminIssuedPassword`, `pinHash`, and `tokenHash` were automatically stripped during bundle creation. Injecting a `privateKey` property into a backup payload caused restore verification to abort (`valid: false`, `zeroSensitiveKeysDetected: false`). | **PASS (Phase 8)** |
| **5. Corrupted JSON & Incomplete Schema Abort** | Malformed JSON (`"{corrupted-json"`) and missing dataset tabs (`delete datasets.transactions`) both aborted cleanly with zero partial records restored (`valid: false`, `schemaComplete: false`). | **PASS (Phase 8)** |
| **6. Successful Retry & Financial Total Parity** | Retrying restore with the unmodified SHA-256-verified package succeeded (`valid: true`, `19/19` records, `activeBillsTotal: 7000`, `successfulCollectionsTotal: 3500`, `refundsTotal: 2000`). | **PASS (Phase 8)** |
| **7. Real Firestore Wipe & Isolated Restore** | Phase 7 Task 5 Step 8 wiped the isolated Firestore Emulator (`demo-shikshantar-test` -> `0` documents), restored `18` documents across 11 collections from the backup JSON, and verified `/api/student/fee-ledger?academicYear=2083` returned exact pre-wipe balances (`totalBilled: 7000`, `totalPaid: 3500`, `totalDue: 3500`, `STU000001`, `Reg 07 / Page 045`). | **PASS (Phase 7 Baseline)** |

---

## 2. Documented Rollback & Disaster Recovery Sequence

1. **Pre-Release Immutable Baseline:**
   - **Application Build:** `npm run build` artifact (`dist/`) verified via `tests/fee/test_production_build_smoke.ts` (`15/15 PASS`).
   - **Firestore Rules Revision:** `/firestore.rules` (SHA-256: `6c116b5472190cc81b476116086bc59a698820a1e840f467def3734e4844b7b1`).
   - **Firestore Indexes Revision:** `/firestore.indexes.json` (SHA-256: `463d6123aba494d1594216d6a07b81eced6e9955d5d2d80479e323ff9329b4ab`).
   - **Data Snapshot:** Export independent SHA-256 JSON backup + 15-sheet `.xlsx` workbook via `/api/fees/backup/sheets-export` before any release.
2. **Rollback Execution Steps:**
   - **Step 1 (Application):** Redeploy the previous container revision / immutable `dist/` build artifact.
   - **Step 2 (Rules & Indexes):** Restore prior `/firestore.rules` and `/firestore.indexes.json` via `npx firebase deploy --only firestore:rules,firestore:indexes --project <TARGET_PROJECT_ID>`.
   - **Step 3 (Data Recovery — Isolated Staging Verification First):** Run `verifyAndSimulateStagingRestore(backupJson)` to confirm `checksumMatched === true` and `zeroSensitiveKeysDetected === true`, restore into an isolated recovery database first, and verify `/api/student/fee-ledger` financial totals before any production recovery action.
   - **Step 4 (Health & Financial Verification):** Verify `GET /api/health` returns `200 OK` (`{"ok":true,"status":"healthy"}`) and run `npx tsx tests/fee/test_production_build_smoke.ts`.
