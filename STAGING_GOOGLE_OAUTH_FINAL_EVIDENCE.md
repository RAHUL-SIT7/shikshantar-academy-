# STAGING GOOGLE SHEETS OAUTH FINAL EVIDENCE (TASK 4 — VERIFIED PASS)

**Project:** Shikshantar Academy — School ERP  
**Execution Date (UTC):** `2026-12-06T17:57:20Z` – `2026-12-06T17:57:38Z`  
**Active Server Source Project ID:** `shikshantar-academy-staging` (`(default)` database)  
**Protected Production Project ID:** `project-4b410c97-a152-49e7-940` (`0` operations executed)  
**Final Task 4 Status:** **`PASS — LIVE INTERACTIVE BROWSER GOOGLE SHEETS OAUTH UPLOAD COMPLETED ON STAGING`**

---

## 1. Live Interactive Browser Google Sheets OAuth Execution Summary

| Verification Field | Verified Value in `shikshantar-academy-staging` |
|---|---|
| **Backup Export Job ID** | **`BKP_1796579840251_f2e7eaf6`** |
| **Source Firebase Project ID** | **`shikshantar-academy-staging`** |
| **Source Firestore Database ID** | **`(default)`** |
| **Authorized Google Account** | **`rahulsah4534@gmail.com`** (`uid: "fzO3Ac4PVDhbfKPelgE79j5oR0q2"`) |
| **Separate Staging Spreadsheet ID** | **`1dKOHDGpecJkgBD-MXzyIECE6upUTvrj88CVPfYux8_k`** |
| **Staging Spreadsheet URL** | **`https://docs.google.com/spreadsheets/d/1dKOHDGpecJkgBD-MXzyIECE6upUTvrj88CVPfYux8_k/edit`** |
| **Job Status** | **`COMPLETED`** (`completedAtIso: "2026-12-06T17:57:38.314Z"`, `retryCount: 0`) |
| **Total Sheets Written** | **`15` sheets** (`_backup_metadata` / `README_METADATA` overview tab + `14` structured data tabs) |
| **Total Synthetic Staging Rows** | **`18` rows** (`students: 1`, `fee_structures: 1`, `fee_structure_versions: 1`, `student_physical_registers: 1`, `remit_bills: 1`, `bill_items: 2`, `student_fees: 1`, `transactions: 2`, `student_advances: 1`, `refund_records: 1`, `cash_ledger: 3`, `daily_cash_closings: 1`, `fee_approval_requests: 1`, `audit_summary: 1`) |
| **Dataset Checksum** | **`d09b97dc701eae1c`** |
| **OAuth Token & Secret Scrubbing** | **`PASS`** (`0` OAuth access tokens, refresh tokens, PIN hashes, or service account keys persisted in Firestore or exported sheets) |
| **Immutable Audit Log Records (`shikshantar-academy-staging/ledger_audit_logs`)** | 1. **`R6uIcdCoh7lbc0KciQD8`** (`FEE_BACKUP_SNAPSHOT_GENERATED`, `result: "SUCCESS"`, `sourceProjectId: "shikshantar-academy-staging"`, `totalRows: 18`)<br>2. **`hAjGdlugU3ArxkArGgid`** (`FEE_BACKUP_COMPLETED`, `result: "SUCCESS"`, `spreadsheetId: "1dKOHDGpecJkgBD-MXzyIECE6upUTvrj88CVPfYux8_k"`) |

---

## 2. Raw Firestore Document Evidence from `shikshantar-academy-staging`

```json
{
  "id": "BKP_1796579840251_f2e7eaf6",
  "direction": "FIRESTORE_TO_SHEETS_ONE_WAY",
  "mode": "SNAPSHOT",
  "academicYear": "2083",
  "sourceProjectId": "shikshantar-academy-staging",
  "sourceDatabaseId": "(default)",
  "status": "COMPLETED",
  "tabCount": 14,
  "tabCounts": {
    "students": 1,
    "fee_structures": 1,
    "fee_structure_versions": 1,
    "student_physical_registers": 1,
    "remit_bills": 1,
    "bill_items": 2,
    "student_fees": 1,
    "transactions": 2,
    "student_advances": 1,
    "refund_records": 1,
    "cash_ledger": 3,
    "daily_cash_closings": 1,
    "fee_approval_requests": 1,
    "audit_summary": 1
  },
  "totalRows": 18,
  "checksum": "d09b97dc701eae1c",
  "retryCount": 0,
  "initiatedByUid": "fzO3Ac4PVDhbfKPelgE79j5oR0q2",
  "initiatedByEmail": "rahulsah4534@gmail.com",
  "spreadsheetId": "1dKOHDGpecJkgBD-MXzyIECE6upUTvrj88CVPfYux8_k",
  "spreadsheetUrl": "https://docs.google.com/spreadsheets/d/1dKOHDGpecJkgBD-MXzyIECE6upUTvrj88CVPfYux8_k/edit",
  "tabsWritten": [
    "students",
    "fee_structures",
    "fee_structure_versions",
    "student_physical_registers",
    "remit_bills",
    "bill_items",
    "student_fees",
    "transactions",
    "student_advances",
    "refund_records",
    "cash_ledger",
    "daily_cash_closings",
    "fee_approval_requests",
    "audit_summary"
  ],
  "createdAtIso": "2026-12-06T17:57:20.251Z",
  "completedAtIso": "2026-12-06T17:57:38.314Z",
  "updatedAtIso": "2026-12-06T17:57:38.314Z"
}
```
