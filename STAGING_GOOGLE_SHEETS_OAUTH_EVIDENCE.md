# STAGING GOOGLE SHEETS OAUTH & 15-TAB EXPORT EVIDENCE

**Project:** Shikshantar Academy — School ERP  
**Audit Date (UTC):** `2026-12-06T14:01:24Z`  
**Cloud Staging Project ID:** `shikshantar-academy-staging`  
**Production Reference Project ID:** `project-4b410c97-a152-49e7-940`

---

## 1. Evidence Classification for Google Sheets OAuth Integration

| Verification Dimension | Bound Project (`project-4b410c97-a152-49e7-940`) | Cloud Staging Project (`shikshantar-academy-staging`) | Status |
|---|---|---|---|
| **15-Sheet Snapshot Generation from Live Cloud Firestore** | `BKP_1796541388431_b35619f1` (`17` records: 3 students, 14 fee structures, 12 empty tabs) | `BKP_STG_2083_CLOUD_0001` (`18` records across all `14/14` populated tabs, `0` empty tabs, SHA-256 `77145fcb766199474450e76f00596be8abae916d83360dffac7716e9031ea5c1`) | **`PASS`** |
| **15-Sheet Google Sheets API Payload & `:batchUpdate` Formatting Requests** | `293–341` requests verified | `399` formatting requests generated from live `shikshantar-academy-staging` snapshot (`README_METADATA` + 14 data tabs) | **`PASS`** |
| **ExcelJS `.xlsx` 15-Sheet Binary Workbook Generation** | Verified | `25,150-byte` `.xlsx` binary workbook generated from live `shikshantar-academy-staging` snapshot (`0` NPR drift) | **`PASS`** |
| **Isolated Restore Rehearsal (`verifyAndSimulateStagingRestore`)** | `valid: true` (`17` rows) | `valid: true` (`18` rows across `14/14` tabs, `0` secret leaks, SHA-256 verified) | **`PASS`** |
| **Live Browser OAuth Push to Google Sheets (`spreadsheets` + `drive.file`)** | **`COMPLETED`** (`BKP_1796541388431_b35619f1` & `BKP_1796509562988_16a9e564`, `rahulsah4534@gmail.com`) | **`PARTIAL / READY FOR BROWSER CLICK`** — Cloud staging snapshot `BKP_STG_2083_CLOUD_0001` is generated and stored in `shikshantar-academy-staging`; pushing to live Google Sheets requires an interactive browser OAuth click by the owner (`rahulsah4534@gmail.com`) because OAuth access tokens are volatile and never stored on the server. | **`PARTIAL`** |

---

## 2. Why Live Google Sheets OAuth Cannot Be Automated Without a Browser Click

Per the `workspace-integration` architecture and non-negotiable security rules:
1. Google Workspace OAuth (`https://www.googleapis.com/auth/spreadsheets`, `https://www.googleapis.com/auth/drive.file`) is strictly client-side (`window.google.accounts.oauth2.initTokenClient`) and held only in volatile browser memory.
2. No OAuth refresh tokens or access tokens are stored in Firestore, `.env`, or server logs.
3. Consequently, automated CLI/server scripts (`scripts/execute_stage_e_cloud_staging_workflow.ts`) verify the live Cloud Firestore snapshot (`BKP_STG_2083_CLOUD_0001`), the 15-sheet values matrix, the `399` Google Sheets `:batchUpdate` formatting requests, and the `25,150-byte` `.xlsx` workbook from `shikshantar-academy-staging`, while the live remote Google Drive upload requires the owner's browser click.
