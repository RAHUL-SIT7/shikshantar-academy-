# GOOGLE SHEETS & GOOGLE DRIVE STAGING OAUTH VERIFICATION

**Project:** Shikshantar Academy — School ERP  
**Audit Date (UTC):** `2026-12-06T15:24:07Z`  
**Inspected Files:** `/src/lib/backupExportEngine.ts` (1438 lines), `/src/components/fee_management/FeeControlCenterTab.tsx`, `/server.ts` (`lines 15271–15540`), `/firebase-applet-config.json`

---

## 1. Implementation & 15-Sheet Structure Verification (`B. LOCAL IMPLEMENTATION VERIFIED` — `PASS`)

1. **OAuth Scopes (`/src/components/fee_management/FeeControlCenterTab.tsx`):**
   - Requests strictly `https://www.googleapis.com/auth/spreadsheets` and `https://www.googleapis.com/auth/drive.file`.
2. **Token Storage & Handling:**
   - Access tokens are obtained client-side via Google Identity Services (`window.google.accounts.oauth2.initTokenClient`), kept in volatile React state only, and transmitted in the request body/header to `/api/fees/backup/sheets-export`. Zero OAuth tokens are persisted to Firestore, `localStorage`, or logs.
3. **Canonical 15-Sheet Ordering (`/src/lib/backupExportEngine.ts:18–34`):**
   1. `README_METADATA` (Executive Overview Sheet)
   2. `students`
   3. `fee_structures`
   4. `fee_structure_versions`
   5. `student_physical_registers`
   6. `remit_bills`
   7. `bill_items`
   8. `student_fees`
   9. `transactions`
   10. `student_advances`
   11. `refund_records`
   12. `cash_ledger`
   13. `daily_cash_closings`
   14. `fee_approval_requests`
   15. `audit_summary`
4. **Formatting, Retry & Scrubbing (`/src/lib/backupExportEngine.ts`):**
   - Verified live at `2026-12-06T15:21:05Z` (`test_google_sheets_backup_formatting_and_parity.ts`, `4/4 PASS` and `E2E-16`, `PASS`): frozen Row 1, basic auto-filters, alternating row banding, bounded column widths (`115px–320px`), integer NPR display mask (`"NPR "#,##0;-"NPR "#,##0;"NPR "0`), exponential retry on HTTP 429/503, and recursive sensitive-field scrubbing (`0` leaks).

---

## 2. Four-Way Distinction of Google Sheets OAuth Verification Status

| Verification Level | Status | Classification | Exact Evidence |
|---|---|---|---|
| **1. OAuth & 15-Sheet Export Code Implemented** | **`PASS`** | **`B. LOCAL IMPLEMENTATION VERIFIED`** | `/src/lib/backupExportEngine.ts`, `/src/components/fee_management/FeeControlCenterTab.tsx`, `/server.ts:15271–15540`. |
| **2. OAuth Verified on Emulator / Synthetic Tests** | **`PASS`** | **`B. LOCAL IMPLEMENTATION VERIFIED`** | `GS-FMT-01..04` (`4/4 PASS`) & `E2E-14..16` (`3/3 PASS`) executed live at `2026-12-06T15:21:05Z–15:21:17Z`. |
| **3. OAuth Connection Verified on Production-Connected Bound Project (`project-4b410c97-a152-49e7-940`)** | **`PASS`** | **`A. LIVE CLOUD VERIFIED` (Bound Project)** | Live jobs `BKP_1796541388431_b35619f1 • 2083 BS` and `BKP_1796509562988_16a9e564 • 2083 BS` (`COMPLETED`, 15 sheets, 17 records, Primary Admin `rahulsah4534@gmail.com`). |
| **4. OAuth Actually Authorized & Uploaded from Separate Cloud Staging Project (`shikshantar-academy-staging`)** | **`PARTIAL / NOT TESTED`** | **`A. LIVE CLOUD VERIFIED` (Snapshot `BKP_STG_2083_CLOUD_0001`) / `H. NOT TESTED` (Live OAuth HTTP Upload from Staging)** | In `shikshantar-academy-staging`, `BKP_STG_2083_CLOUD_0001` assembled all 15 sheets (`18` rows across `14/14` tabs) and `399` Google Sheets `:batchUpdate` formatting requests from live staging Firestore data, **but no interactive browser OAuth upload to Google Drive was executed while connected to `shikshantar-academy-staging`** (because the browser UI in `/src/firebase.ts` and `/server.ts` without `FIREBASE_PROJECT_ID=shikshantar-academy-staging` remains bound to `project-4b410c97-a152-49e7-940`). |
