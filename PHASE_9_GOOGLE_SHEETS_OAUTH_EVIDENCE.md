# PHASE 9 — TASK 3: GOOGLE SHEETS OAUTH & 15-TAB BACKUP EVIDENCE RECONCILIATION

**Date:** 2026-04-17  
**Category 1 (Production-Connected Live Google Sheets Export) Status:** **`VERIFIED (`COMPLETED`)`**  
**Category 2 & 3 (Emulator Formatting Parity & Isolated Restore Rehearsal) Status:** **`PASS (`10/10`)`**  
**Category 4 (Isolated Cloud Staging Google Sheets OAuth Export) Status:** **`BLOCKED`**

---

## 1. Category 1 — Live Production-Connected Google Sheets Backup Inspection

Inspection of `/public/assets/aistudio/image_a8bb4d60.png`, `/public/assets/aistudio/image_0655f4d8.png`, `/firebase-applet-config.json`, `/server.ts`, and `/src/lib/backupExportEngine.ts` confirms:

| Inspection Item | Verified Value / Evidence | Status |
|---|---|---|
| **OAuth Client ID** | `286330712008-m8143k1fc742a9dc11f8665339d3p5r6.apps.googleusercontent.com` | **ACTIVE** |
| **Authorized School Account** | `rahulsah4534@gmail.com` (Primary Admin session verified via Firebase ID token) | **AUTHORIZED** |
| **OAuth Scopes Used** | `https://www.googleapis.com/auth/spreadsheets`, `https://www.googleapis.com/auth/drive.file` | **LEAST-PRIVILEGE** |
| **OAuth Token Storage** | Volatile React in-memory state + `X-Google-Access-Token` header on POST `/api/fees/backup/sheets-export`; **never** written to Firestore, `localStorage`, or logs | **VERIFIED (`0` leaks)** |
| **Completed Live Backup Job 1 (Latest)** | `BKP_1796541388431_b35619f1 • 2083 BS` — Status: `COMPLETED` (`By rahulsah4534@gmail.com • 14 tabs • 17 rows`) | **VERIFIED** |
| **Completed Live Backup Job 2** | `BKP_1796509562988_16a9e564 • 2083 BS` — Status: `COMPLETED` (`By rahulsah4534@gmail.com • 14 tabs • 17 rows`) | **VERIFIED** |
| **Server Snapshot Job 3** | `BKP_1796508885525_df693863 • 2083 BS` — Status: `READY_FOR_CLIENT_SYNC` (`By rahulsah4534@gmail.com • 14 tabs • 17 rows`) | **VERIFIED** |
| **Total Sheets Created** | **15 sheets** (`README_METADATA` + 14 structured data tabs in canonical order) | **VERIFIED** |
| **Total Records Exported** | **17 records** (`students`: `3`, `fee_structures`: `14`, remaining 12 structured tabs: `0` records) | **VERIFIED** |
| **Source Database Read vs Mutation** | Read-only snapshot from bound AI Studio Firestore database (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`); only `backup_export_jobs` and `ledger_audit_logs` recorded the backup job metadata (`0` financial or student mutations) | **VERIFIED** |

---

## 2. Empty Dataset Investigation (Why 12 Structured Datasets Have 0 Records in Live Snapshot)

The live snapshot exported `17` records total:
- `students`: **3 records** (from `users` collection where `role == 'student'`)
- `fee_structures`: **14 records** (14 class fee structures from `settings/fee_structure` / `feeStructures` covering Nursery through Class 10)
- Remaining 12 structured tabs (`fee_structure_versions`, `student_physical_registers`, `remit_bills`, `bill_items`, `student_fees`, `transactions`, `student_advances`, `refund_records`, `cash_ledger`, `daily_cash_closings`, `fee_approval_requests`, `audit_summary`): **0 records**

**Root Cause Confirmation:**
- In `/server.ts` (`lines 15255–15340`), `/api/fees/backup/sheets-export` queries the actual live collections in `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`.
- Because the live school database currently contains 3 registered student profiles and 14 configured class fee structures—and no live fee bills, payments, advances, refunds, or daily cash closings have been posted in the live database yet—those 12 collections legitimately contain `0` documents.
- Every empty tab preserves its full canonical schema header in Row 1 and displays `"No records available for this snapshot."` in Row 2, and `README_METADATA` reports `0` records with status `EMPTY — No records available for this snapshot.` without treating empty collections as an export failure and without fabricating any student or financial records.

---

## 3. Why Category 1 Live Export Does Not Satisfy Category 4 Cloud Staging

Per mandatory Phase 8/9 governance rules:
- The live Google Sheets export (`BKP_1796541388431_b35619f1` and `BKP_1796509562988_16a9e564`) ran against the production-connected AI Studio database (`project-4b410c97-a152-49e7-940`).
- Category 4 requires executing Google Sheets OAuth backup export from an **isolated cloud Firebase staging project** (`STAGING_PROJECT_ID !== "project-4b410c97-a152-49e7-940"`) populated with the 9-step synthetic financial workflow.
- Therefore, Category 1 is recorded as **`VERIFIED (COMPLETED)`**, while Category 4 remains **`BLOCKED`**.
