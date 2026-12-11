# GOOGLE SHEETS & DRIVE LIVE INTEGRATION FORENSIC AUDIT

**Project:** Shikshantar Academy — School ERP  
**Audit Date (UTC):** `2026-12-06T08:27:00Z`  
**Production-Connected Live Export Status:** **`VERIFIED (COMPLETED)`**  
**Separate Cloud Staging Google Sheets OAuth Status:** **`BLOCKED`**

---

## 1. Forensic Verification of Google Sheets OAuth & One-Way Export

### 1.1 OAuth Configuration & Scope Verification
- **Configured OAuth Client ID (`/firebase-applet-config.json`):** `181726524466-6dotlva69g7n5dfs8h1dof07sdeo1srv.apps.googleusercontent.com` (provisioned via AI Studio `set_up_oauth` for project `181726524466` / `project-4b410c97-a152-49e7-940`).
- **OAuth Scopes Enforced (`/src/components/fee_management/FeeControlCenterTab.tsx`):**
  - `https://www.googleapis.com/auth/spreadsheets`
  - `https://www.googleapis.com/auth/drive.file`
- **Token Security (`/src/components/fee_management/FeeControlCenterTab.tsx` & `/server.ts:15192–15475`):**
  - Requested client-side via `window.google.accounts.oauth2.initTokenClient` with `prompt: 'consent'`.
  - Held strictly in volatile React memory and transmitted via the `X-Google-Access-Token` request header on `POST /api/fees/backup/sheets-export`.
  - Never persisted in Firestore, `localStorage`, `sessionStorage`, cookies, or server logs (`0` token leaks verified).

### 1.2 Live Completed Export Jobs (Bound Project `project-4b410c97-a152-49e7-940`)
From user-provided screenshots (`/public/assets/aistudio/image_a8bb4d60.png`, `/public/assets/aistudio/image_0655f4d8.png`) and server endpoint inspection:
- **Job 1:** `BKP_1796541388431_b35619f1 • 2083 BS` — Status: `COMPLETED` (`By rahulsah4534@gmail.com • 14 tabs • 17 rows`)
- **Job 2:** `BKP_1796509562988_16a9e564 • 2083 BS` — Status: `COMPLETED` (`By rahulsah4534@gmail.com • 14 tabs • 17 rows`)
- **Job 3:** `BKP_1796508885525_df693863 • 2083 BS` — Status: `READY_FOR_CLIENT_SYNC` (`By rahulsah4534@gmail.com • 14 tabs • 17 rows`)
- **Exported Structure:** 15 sheets total (`README_METADATA` + 14 structured data tabs: `students`, `fee_structures`, `fee_structure_versions`, `student_physical_registers`, `remit_bills`, `bill_items`, `student_fees`, `transactions`, `student_advances`, `refund_records`, `cash_ledger`, `daily_cash_closings`, `fee_approval_requests`, `audit_summary`).
- **Record Breakdown (`17` total rows):** `students: 3`, `fee_structures: 14`, and `0` rows in the remaining 12 collections (each preserving its full Row 1 column header schema and displaying `"No records available for this snapshot."` in Row 2).

### 1.3 Synthetic Formatting, Retry & Failure Resilience Verification (`Category B`)
Live test execution at `2026-12-06T08:23:03Z–08:24:54Z` confirmed:
- **`GS-FMT-01` to `GS-FMT-04` (`4/4 PASS`):** Verified 15-sheet ordering, `README_METADATA` fields, empty-tab schema preservation, frozen Row 1, basic auto-filters, zebra banding, bounded column widths (`115px–320px`), integer NPR currency masks (`"NPR "#,##0;-"NPR "#,##0;"NPR "0`), and 100% numerical parity across JSON, ExcelJS `.xlsx`, and Google Sheets API payloads.
- **`E2E-16` & `P4-02` (`PASS`):** Verified exponential backoff retry recovery on transient HTTP 429/503 responses and persistent job status tracking (`COMPLETED` / `FAILED` with `retryCount` and `ledger_audit_logs` entries).

### 1.4 Forensic Verdict on Staging OAuth Requirement
Per Section 3.E: *"Important: A successful production-connected Google Sheets backup does not satisfy the staging OAuth requirement."*
- Because the live `COMPLETED` exports ran against the bound project `project-4b410c97-a152-49e7-940` rather than a separate cloud staging project (`STAGING_PROJECT_ID !== "project-4b410c97-a152-49e7-940"`), the **Cloud Staging Google Sheets OAuth** requirement is forensically classified as **`BLOCKED`**.
