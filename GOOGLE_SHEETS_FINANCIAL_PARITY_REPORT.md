# Google Sheets & ExcelJS Financial Parity & Integrity Report

**Verification Timestamp (UTC):** 2026-12-06T05:50:15Z  
**Project:** Shikshantar Academy — School ERP  
**Verification Environment:** Isolated Synthetic / Emulator Verification (`BKP_2083_POST_UPGRADE_VERIFY` & `GS-FMT-04`)  
**Production Data Contact:** **ZERO (No production records exported or modified)**

---

## 1. Financial Control Totals Before and After Formatting

Verified across raw input records, `BackupSnapshotBundle`, `README_METADATA`, Google Sheets `values:batchUpdate` payload, binary re-parsed ExcelJS `.xlsx` (`24,883 bytes`), and `verifyAndSimulateStagingRestore()`:

| Financial Control Metric | Pre-Formatting Source Total (NPR) | Post-Formatting `README_METADATA` Value | Google Sheets `values:batchUpdate` Sum | Re-Parsed ExcelJS `.xlsx` Cell Sum | Restore Dry-Run Verified Total | Display Mask Applied | Drift |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Active Remit Bills Total** (`bill_01: 12500` + `bill_02: 4500`; `bill_03_void: 50000 cancelled` excluded) | `17000` | `17000` (`number`) | `17000` (`number`) | `17000` (`number`) | `17000` (`number`) | `"NPR "#,##0;-"NPR "#,##0;"NPR "0` | **`0 NPR`** |
| **Derived Bill Line Items Total** (`4500 + 8000 + 4500`) | `17000` | `17000` (`number`) | `17000` (`number`) | `17000` (`number`) | `17000` (`number`) | `"NPR "#,##0;-"NPR "#,##0;"NPR "0` | **`0 NPR`** |
| **Successful Cash Collections Total** (`tx_01: 10000` + `tx_02: 4500`) | `14500` | `14500` (`number`) | `14500` (`number`) | `14500` (`number`) | `14500` (`number`) | `"NPR "#,##0;-"NPR "#,##0;"NPR "0` | **`0 NPR`** |
| **Recorded Refunds Total** (`ref_01: 1500`) | `1500` | `1500` (`number`) | `1500` (`number`) | `1500` (`number`) | `1500` (`number`) | `"NPR "#,##0;-"NPR "#,##0;"NPR "0` | **`0 NPR`** |
| **Active Student Advances Remaining** (`adv_01: 800`) | `800` | `800` (`number`) | `800` (`number`) | `800` (`number`) | `800` (`number`) | `"NPR "#,##0;-"NPR "#,##0;"NPR "0` | **`0 NPR`** |
| **Cash Ledger Final Running Balance** (`10000 + 4500 - 1500`) | `13000` | `13000` (`number`) | `13000` (`number`) | `13000` (`number`) | `13000` (`number`) | `"NPR "#,##0;-"NPR "#,##0;"NPR "0` | **`0 NPR`** |

---

## 2. Cell-by-Cell Equivalence Between Google Sheets and ExcelJS Outputs (Check 10)

Every cell in `remit_bills`, `bill_items`, `transactions`, `student_advances`, `refund_records`, and `cash_ledger` was compared using strict type-and-value equality (`assert.strictEqual(googleSheetsValue, excelJsCellValue)`):

| Tab Name | Record ID | Monetary Columns Verified | Google Sheets `values:batchUpdate` Cell Values | Re-Parsed ExcelJS `.xlsx` Cell Values | `typeof` in Both | Equivalence |
| :--- | :--- | :--- | :--- | :--- | :---: | :---: |
| `remit_bills` | `bill_01` | `totalAmount`, `paidAmount`, `dueAmount` | `12500`, `10000`, `2500` | `12500`, `10000`, `2500` | `'number'` | **EXACT MATCH** |
| `remit_bills` | `bill_02` | `totalAmount`, `paidAmount`, `dueAmount` | `4500`, `4500`, `0` | `4500`, `4500`, `0` | `'number'` | **EXACT MATCH** |
| `bill_items` | `bill_01_item_0..1`, `bill_02_item_0` | `amount` | `4500`, `8000`, `4500` | `4500`, `8000`, `4500` | `'number'` | **EXACT MATCH** |
| `transactions` | `tx_01` | `amount`, `cashTendered`, `changeReturned`, `advanceApplied`, `advanceCreated` | `10000`, `11000`, `200`, `0`, `800` | `10000`, `11000`, `200`, `0`, `800` | `'number'` | **EXACT MATCH** |
| `transactions` | `tx_02` | `amount`, `cashTendered`, `changeReturned`, `advanceApplied`, `advanceCreated` | `4500`, `4500`, `0`, `0`, `0` | `4500`, `4500`, `0`, `0`, `0` | `'number'` | **EXACT MATCH** |
| `student_advances` | `adv_01` | `originalAmount`, `usedAmount`, `remainingAmount` | `800`, `0`, `800` | `800`, `0`, `800` | `'number'` | **EXACT MATCH** |
| `refund_records` | `ref_01` | `refundAmount` | `1500` | `1500` | `'number'` | **EXACT MATCH** |
| `cash_ledger` | `cl_01..cl_03` | `amount`, `balanceAfter` | `(10000, 10000)`, `(4500, 14500)`, `(1500, 13000)` | `(10000, 10000)`, `(4500, 14500)`, `(1500, 13000)` | `'number'` | **EXACT MATCH** |

*(Note: Verify conservation equation on `tx_01`: $\text{Cash Tendered } (11000) = \text{Amount Applied } (10000) + \text{Change Returned } (200) + \text{Advance Created } (800)$ — 100% conserved before and after formatting.)*

---

## 3. SHA-256 Integrity & Sensitive-Field Scrubbing Verification (Checks 8 & 9)

1. **Cryptographic Checksums Verified:**
   - **FNV-1a Snapshot Checksum (`bundle.metadata.checksum`):** `7DC22D50`
   - **Dataset SHA-256 Digest (`bundle.metadata.sha256Checksum`):** `a4d7eb569e1bd4bad82106a0017d6f034b3ecf8b5ec2003e014e1895b76477dc`
   - **Independent JSON Package SHA-256 Digest (`pkg.sha256PayloadChecksum`):** `4ad731f3934444f756307ab49f86cdeb3fde24dbbcfc9f9a6b69808aa2b2e736`
   - **Tamper Rejection Test:** Modifying any financial field by `+1 NPR` immediately invalidates the SHA-256 checksum (`checksumMatched: false`, `valid: false`).
2. **Sensitive Credentials Scrubbing (`0` Secrets Present):**
   - Synthetic test records were seeded with `passwordHash: "SCRUB_ME_1"`, `pinHash: "SCRUB_ME_2"`, `privateKey: "SCRUB_ME_3"`, `sessionSeal: "SCRUB_ME_4"`, and `accessToken: "SCRUB_ME_5"`.
   - Deep inspection of `bundle.datasets`, Google Sheets `values:batchUpdate` payload, re-parsed ExcelJS `.xlsx` worksheets, and the JSON backup package confirmed **0 occurrences** of any secret key or value (`zeroSensitiveKeysDetected: true`).
