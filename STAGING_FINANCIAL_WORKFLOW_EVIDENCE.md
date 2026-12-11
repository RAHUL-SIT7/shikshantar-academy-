# STAGING FINANCIAL WORKFLOW EVIDENCE (STAGE E — LIVE ON `shikshantar-academy-staging`)

**Project:** Shikshantar Academy — School ERP  
**Cloud Staging Project ID:** `shikshantar-academy-staging` (`!= project-4b410c97-a152-49e7-940`)  
**Cloud Staging Firestore Database ID:** `(default)`  
**Execution Command:** `npx tsx scripts/execute_stage_e_cloud_staging_workflow.ts`  
**Execution Timestamp (UTC):** `2026-12-06T14:01:16.994Z` – `2026-12-06T14:01:24.000Z`  
**Exit Code:** **`0` (`PASS`)**

---

## 1. Live Cloud Staging Execution Output

```text
====================================================================
STAGE E — LIVE CLOUD STAGING 9-STEP FINANCIAL WORKFLOW EXECUTION
====================================================================
Target Cloud Project   : shikshantar-academy-staging (Verified != project-4b410c97-a152-49e7-940)
Target Firestore DB    : (default)
Execution Start (UTC)  : 2026-12-06T14:01:16.994Z
--------------------------------------------------------------------
[PASS] Step 1 & 2: Primary Admin scrypt-v1 PIN initialized & verified in cloud staging Firestore
[PASS] Step 3: 3-role users created & Permanent Student ID (STU000001) assigned atomically in cloud staging
[PASS] Step 4: Fee structure v1 (NPR 8,000) published in cloud staging
[PASS] Step 5: Bill RMT-2083-00001 (NPR 8,000) generated in cloud staging
[PASS] Step 6, 7 & 8: Physical cash receipts RCP-2083-00001 (NPR 5,000) & RCP-2083-00002 (NPR 4,500 tendered = 3,000 applied + 0 change + 1,500 advance) persisted in cloud staging
[PASS] Step 9: Bound Primary Admin approval token verified & consumed; NPR 500 refund executed (Advance remaining = NPR 1,000)
[PASS] Step 10 & 11: Daily cash closing LOCKED at Net NPR 9,000 (0 variance) and immutable audit record persisted in cloud staging
--------------------------------------------------------------------
[PASS] Step 12: Live Cloud Staging 15-Sheet Snapshot & Restore Verification:
  - Backup Job ID in Cloud Staging : BKP_STG_2083_CLOUD_0001
  - Total Sheets                   : 15 (README_METADATA + 14 data tabs)
  - Total Cloud Staging Records    : 18 (14/14 populated tabs, 0 empty tabs)
  - SHA-256 Checksum               : 77145fcb766199474450e76f00596be8abae916d83360dffac7716e9031ea5c1
  - Active Bills Total             : NPR 8000
  - Applied Bill Collections       : NPR 8000 (Cash Inflow = NPR 9,500)
  - Refunds Total                  : NPR 500
  - Advances Remaining Total       : NPR 1000
  - Sheets Formatting Requests     : 399
  - ExcelJS Workbook Size          : 25150 bytes
  - Staging Restore Valid          : true
====================================================================
```

---

## 2. Step-by-Step Cloud Firestore Document Verification in `shikshantar-academy-staging`

| Step | Requirement | Cloud Firestore Document Path (`shikshantar-academy-staging`) | Verified Values | Status |
|---|---|---|---|---|
| **1** | Three-role authorization (`admin`, `teacher`, `student`) & Primary Admin tier | `users/stg_admin_primary_01`, `users/stg_admin_secondary_01`, `users/stg_teacher_01`, `users/stg_student_01` | Strict 3 roles (`admin`, `teacher`, `student`) + `adminTier: 'primary' | 'secondary'` | **`PASS`** |
| **2** | Primary Admin PIN initialization | `fee_governance_secrets/primary_admin_pin` | `algorithm: 'scrypt-v1'`, constant-time `verifyApprovalPin` verified against staging `FEE_APPROVAL_PIN` | **`PASS`** |
| **3** | Permanent student ID assignment & physical register folio | `counters/student_ledger_id`, `users/stg_student_01`, `student_physical_registers/REG_STG_2083_0001` | `permanentStudentId: 'STU000001'`, `registerNo: 'REG-2083-STG-101'`, `pageNo: '12'` | **`PASS`** |
| **4** | Fee structure publication | `feeStructures/FS_STG_2083_CLASS_10`, `fee_structure_versions/FSV_STG_2083_V1` | `versionId: '2083_v1'`, `totalFee: 8000` (`tuition: 5000`, `exam: 1500`, `computer: 1500`) | **`PASS`** |
| **5** | Bill generation | `remit_bills/BILL_STG_2083_0001`, `student_fees/SF_STG_2083_0001` | `billNo: 'RMT-2083-00001'`, `totalAmount: 8000`, 2 line items (`5000 + 3000`) | **`PASS`** |
| **6** | Integer NPR physical cash collection & conservation equation | `transactions/TX_STG_2083_0001`, `transactions/TX_STG_2083_0002` | `RCP-2083-00001`: `5000 = 5000 + 0 + 0`; `RCP-2083-00002`: `4500 = 3000 + 0 + 1500` (`paymentMethod: 'CASH'`) | **`PASS`** |
| **7** | Advance handling | `student_advances/ADV_STG_2083_0001` | `originalAmount: 1500` → after refund `usedAmount: 500`, `remainingAmount: 1000`, `status: 'ACTIVE'` | **`PASS`** |
| **8** | Receipt generation | `transactions/TX_STG_2083_0001`, `transactions/TX_STG_2083_0002` | `RCP-2083-00001` (`NPR 5,000`) and `RCP-2083-00002` (`NPR 4,500` cash tendered) | **`PASS`** |
| **9** | Authorized reversal/refund (bound single-use token) | `fee_approval_requests/APR_STG_2083_0001`, `refund_records/RFN_STG_2083_0001` | Bound SHA-256 payload hash & single-use token verified via `validateBoundApprovalConsumption`; `refundAmount: 500` | **`PASS`** |
| **10** | Daily cash closing | `cash_ledger/CL_STG_2083_0001..0003`, `daily_cash_closings/CLOSE_STG_2083_01_04` | `cashInflow: 9500`, `refundOutflow: 500`, `expectedCash: 9000`, `countedCash: 9000`, `netCash: 9000`, `variance: 0`, `status: 'LOCKED'` | **`PASS`** |
| **11** | Immutable audit records | `ledger_audit_logs/AUD_STG_2083_0001` | `actionType: 'CLOUD_STAGING_9_STEP_WORKFLOW_COMPLETED'`, `amountNpr: 9000` | **`PASS`** |
| **12** | Backup export & restore rehearsal from live cloud staging DB | `backup_export_jobs/BKP_STG_2083_CLOUD_0001` | 15 sheets (`README_METADATA` + 14 data tabs), `18` records (`14/14` populated tabs), SHA-256 `77145fcb766199474450e76f00596be8abae916d83360dffac7716e9031ea5c1`, `restoreDryRun.valid === true` | **`PASS`** |
