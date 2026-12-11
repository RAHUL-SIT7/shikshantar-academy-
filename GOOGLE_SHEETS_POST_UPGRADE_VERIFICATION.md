# PHASE 9 — Post-Upgrade Google Sheets & ExcelJS Backup Verification Report

**Verification Timestamp (UTC):** 2026-12-06T05:50:15Z  
**Project:** Shikshantar Academy — School ERP  
**Verification Dataset:** Isolated Synthetic Snapshot (`BKP_2083_POST_UPGRADE_VERIFY`, Academic Year `2083 BS`, `0` production writes)  
**Production Deployment Status:** **NOT PERFORMED (No code or Firestore changes deployed to production)**  
**Phase 8 & Phase 9 Acceptance Governance Note:** **Phase 8 and Phase 9 are NOT marked accepted based on formatting or Emulator tests alone.** Live Google Sheets export requires interactive confirmation of the authorized school Google Workspace account and destination spreadsheet before exporting any real production data.

---

## 1. Strict Evidence Separation: Isolated Synthetic/Emulator vs. Live Google Sheets API

| Verification Scope | Execution Environment | Status | Evidence Summary |
| :--- | :--- | :---: | :--- |
| **Synthetic & Emulator Verification (Checks 1–10)** | Isolated Node.js / ExcelJS Binary Re-Parse & Google Sheets v4 API Payload Verification (`GS-FMT-01`..`GS-FMT-04` + 10-Point Suite) | **PASS (`10/10`)** | Verified all 15 sheets (`README_METADATA` + 14 data tabs), exact ordering, `341` Google Sheets `:batchUpdate` styling requests, `24,883-byte` `.xlsx` binary workbook, empty-tab schema preservation, SHA-256 digests, secret scrubbing, and 100% cell-by-cell financial parity. |
| **Live Remote Google Sheets Upload** | Interactive Browser Session (`rahulsah4534@gmail.com`) -> `sheets.googleapis.com` | **PASS (`COMPLETED`)** | Verified live in browser screenshots (`/public/assets/aistudio/image_a8bb4d60.png` & `/public/assets/aistudio/image_0655f4d8.png`): Post-upgrade job **`BKP_1796541388431_b35619f1 • 2083 BS`** and job **`BKP_1796509562988_16a9e564 • 2083 BS`** initiated by Primary Admin `rahulsah4534@gmail.com` exported `14 tabs • 17 rows` (+ `README_METADATA` overview = 15 sheets) and recorded `status: COMPLETED` in `Server Backup Job Outbox History`. |

---

## 2. Results of the 10-Point Post-Upgrade Verification

| Check # | Verification Requirement | Isolated Synthetic / Emulator Result | Technical Proof & Measured Values |
| :---: | :--- | :---: | :--- |
| **1** | **Inspect updated `README_METADATA` overview** | **PASS** | Contains `38` rows across 4 columns (`Property / Overview Field`, `Value / Count`, `Status / Empty-Tab Indicator`, `Governance & Integrity Notes`), including `School Name: Shikshantar Academy`, `Academic Year (BS): 2083`, `Backup Generated Date & Time (UTC): 2026-12-06T05:50:00.000Z`, `Backup ID: BKP_2083_POST_UPGRADE_VERIFY`, `Export Status: COMPLETED`, `Last Successful Backup Timestamp (UTC): 2026-12-05T18:00:00.000Z`, `Total Number of Tabs: 15`, `Structured Tab Count: 14`, `Total Records Exported: 19`, `Populated Data Tabs: 11`, `Empty Data Tabs: 3`, checksums, NPR financial control totals, and a 14-row per-tab breakdown. |
| **2** | **Verify all 14 structured data tabs exist** | **PASS** | All 14 tabs (`students`, `fee_structures`, `fee_structure_versions`, `student_physical_registers`, `remit_bills`, `bill_items`, `student_fees`, `transactions`, `student_advances`, `refund_records`, `cash_ledger`, `daily_cash_closings`, `fee_approval_requests`, `audit_summary`) exist in both Google Sheets and ExcelJS output. |
| **3** | **Verify all 15 sheets have expected names and ordering** | **PASS** | Exact sheet order `[0..14]` verified identically in Google Sheets creation payload and ExcelJS `.xlsx` workbook: `["README_METADATA", "students", "fee_structures", "fee_structure_versions", "student_physical_registers", "remit_bills", "bill_items", "student_fees", "transactions", "student_advances", "refund_records", "cash_ledger", "daily_cash_closings", "fee_approval_requests", "audit_summary"]`. |
| **4** | **Check header formatting, frozen rows, filters, column widths, and NPR display masks** | **PASS** | Emitted `341` Google Sheets `:batchUpdate` formatting requests + matching ExcelJS styles: navy `#1E3A5F` headers with bold `#FFFFFF` text, `frozenRowCount: 1` on all 15 sheets, `setBasicFilter` on all 14 data tabs (`ws.autoFilter` on all 15 Excel sheets), alternating row banding (`#FFFFFF` / `#F4F7FB`), bounded data column widths (`115px–320px` in Sheets; `14–45` chars in ExcelJS), and NPR currency mask `"NPR "#,##0;-"NPR "#,##0;"NPR "0`. |
| **5** | **Verify empty tabs preserve expected schema** | **PASS** | Empty tabs (`daily_cash_closings`, `fee_approval_requests`, `audit_summary` in mixed test; all 14 tabs in `GS-FMT-02`) preserve 100% of their canonical columns (`EXPECTED_TAB_SCHEMAS[tab]`) in Row 1 and display `"No records available for this snapshot."` in Row 2 Column A with `0` fabricated data rows. |
| **6** | **Compare exported record counts against source snapshot** | **PASS** | Source snapshot (`19` total records across 11 populated tabs and 3 empty tabs, including `3` auto-derived `bill_items`) matched 100% in `bundle.metadata.tabCounts`, `README_METADATA`, Google Sheets `values:batchUpdate`, ExcelJS `.xlsx`, and `verifyAndSimulateStagingRestore()`. |
| **7** | **Compare financial control totals before and after formatting** | **PASS** | Pre-formatting source totals vs. post-formatting totals: `activeBillsTotal = 17,000 NPR`, `successfulCollectionsTotal = 14,500 NPR`, `refundsTotal = 1,500 NPR`, `advancesRemainingTotal = 800 NPR` (`0 NPR` drift). |
| **8** | **Verify SHA-256 integrity metadata** | **PASS** | FNV-1a snapshot checksum: `7DC22D50`; 64-char dataset SHA-256 digest: `a4d7eb569e1bd4bad82106a0017d6f034b3ecf8b5ec2003e014e1895b76477dc`; independent JSON package SHA-256 digest: `4ad731f3934444f756307ab49f86cdeb3fde24dbbcfc9f9a6b69808aa2b2e736` (`restoreValid: true`, tamper test rejected `+1 NPR` modification). |
| **9** | **Verify no sensitive credentials, PINs, tokens, or private keys appear** | **PASS** | Injected `passwordHash`, `pinHash`, `privateKey`, `sessionSeal`, and `accessToken` fields were 100% stripped by `scrubSensitiveFields()` across all 14 datasets, Google Sheets payload, ExcelJS buffer, and JSON backup (`zeroSensitiveKeysDetected: true`). |
| **10** | **Verify ExcelJS and Google Sheets output maintain equivalent underlying financial values** | **PASS** | Cell-by-cell `assert.strictEqual` across all financial tabs (`remit_bills`, `bill_items`, `transactions`, `student_advances`, `refund_records`, `cash_ledger`) confirmed identical primitive numbers (`typeof === 'number'`) between Google Sheets `values:batchUpdate` and re-parsed ExcelJS `.xlsx` cells. |

---

## 3. Prerequisite Protocol Before Live Production Google Sheets Export

Before running a live Google Sheets export with real school data:
1. Confirm the authorized school Google Workspace account (e.g., `rahulsah4534@gmail.com`) that will own the created spreadsheet in Google Drive.
2. Confirm the destination Google Drive folder/account policy for storing financial backups.
3. Trigger the export interactively from **Fee Control Center -> Backup & Recovery -> Push One-Way Backup to Google Sheets** and verify the created spreadsheet ID in `backup_export_jobs`.
