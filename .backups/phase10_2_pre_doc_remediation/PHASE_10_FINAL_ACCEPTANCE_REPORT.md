# SHIKSHANTAR ACADEMY ERP — PHASE 10 FINAL ACCEPTANCE & SIGN-OFF REPORT

**Report Date:** `2026-12-09T22:02:00-08:00`  
**Verified Staging Project:** `shikshantar-academy-staging`  
**Verified Staging Firestore Database:** `(default)`  
**Deployed Staging Ruleset ID:** `0c414f00-7bf1-4c07-ba14-29107794b5e2` (`createTime: Wed, 09 Dec 2026 18:12:51 GMT`)  
**Verified `firestore.rules` SHA-256:** `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`  
**Pre-Step-8B Baseline `firestore.rules` SHA-256:** `946e7475d41a731bbd69799c58fe8f4b664e0165e62efc0d9a1d5685ba3074c1`  
**Protected Production Project / Database:** `project-4b410c97-a152-49e7-940` / `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` (**UNTOUCHED — 0 reads, 0 writes, 0 deployments**)  
**Staging Acceptance Status:** **STAGING VERIFICATION COMPLETE (`1,092 PASS`, `0 FAIL`, `6 BLOCKED` legacy Client-SDK tests, `0 UNTESTED`)**  
**Production Deployment Status:** **NOT DEPLOYED — AWAITING EXPLICIT OWNER AUTHORIZATION & PRODUCTION PRE-FLIGHT GATES**

---

## 1. Executive Summary & Staging vs. Production Distinction

Phase 10 Steps 1 through 9 have been implemented and verified exclusively inside the isolated staging environment (`shikshantar-academy-staging`, database `(default)`). All direct Client-SDK financial write paths have been migrated to authenticated, transactional server-side endpoints (`server.ts`), and the Zero-Client-Write Firestore Security Rules (`SHA-256: 1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`, ruleset `0c414f00-7bf1-4c07-ba14-29107794b5e2`) have been verified in both the local Firestore Rules Emulator (`518/518` assertions) and live staging (`365/365` assertions).

### Critical Distinction: Staging Verification vs. Production Verification
Passing staging tests **does not** by itself establish production readiness. Specifically:
1. **Different Project & Database Topology:**
   - **Staging (`shikshantar-academy-staging`)** uses the `(default)` Firestore database and a dedicated staging service account (`STAGING_FIREBASE_SERVICE_ACCOUNT_JSON` / `FIREBASE_SERVICE_ACCOUNT_KEY`).
   - **Production (`project-4b410c97-a152-49e7-940`)** uses a **named non-default Firestore database** (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`), as configured in `firebase-applet-config.json`.
2. **Server Admin SDK IAM Prerequisite in Production:**
   - Because Phase 10 Step 8B enforces `allow create, update, delete: if false;` across all 22 financial collections, 100% of financial mutations in production depend on `server.ts` authenticating via `firebase-admin` with a production service account holding `roles/datastore.user` and `roles/firebaseauth.admin` on `project-4b410c97-a152-49e7-940`.
   - Deploying the Step 8B `firestore.rules` to production before verifying production `FIREBASE_SERVICE_ACCOUNT_KEY` and `FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` would block all financial writes.
3. **Production Data & Secret Verification Pending:**
   - Production Primary Admin PIN enrollment (`settings/primary_approval_security`), production pre-cutover 15-tab backup export + SHA-256 checksum verification, and production post-deployment smoke tests have not been executed because production was strictly off-limits during Phase 10.

---

## 2. Consolidation of All 12 Unified Remediation Plan Items, `NEW-01`–`NEW-06`, and Step 8A

The table below consolidates all 12 prioritized remediation items from `PHASE_10_UNIFIED_REMEDIATION_PLAN.md` (spanning `P0-RULE-01` through `P3-INFRA-10` and `NEW-01` through `NEW-06`) plus the Step 8A Physical Register Posting Queue server migration.

| Plan Item # | Finding ID(s) | Severity | Vulnerability / Architectural Gap | Remediated Files & Endpoints | Staging Verification Evidence | Staging Status |
|---:|---|---|---|---|---|---|
| **Item 1** | **`P0-RULE-01`** | **Critical (P0)** | Permissive direct Client-SDK writes to financially authoritative collections and `settings/fee_structure` in `firestore.rules` | `/firestore.rules` (`SHA-256: 1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`): `allow create, update, delete: if false;` enforced across all 22 financial collections, financial `settings/{docId}` (`fee_structure`, `fee_policy`, `fee_control_policy`, `primary_approval_security`), financial `document_sequences`, and forged financial `audit_logs`. | `test_phase10_step8b_firestore_rules.ts` (`518/518 PASS`), `test_phase10_step8b_live_staging_probes.ts` (`365/365 PASS`), `P10-T01`, `P10-T16` | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Item 2** | **`P0-FIN-02` / `P1-FIN-02`** | **Critical (P0) / High (P1)** | Client-side daily cash closing trusted client-supplied `expectedBalance`/`variance` and allowed unapproved variance closing | `/server.ts` (`POST /api/fees/daily-closing/submit`), `/src/lib/dailyCashClosingEngine.ts`, `/src/components/fee_management/FeeControlCenterTab.tsx`: Server recomputes opening balance, inflows, outflows, expected balance, and variance; enforces payload-bound `DAILY_CLOSING_VARIANCE` token when `variance != 0` or `overrideClosedDay == true`; persists `status: 'CLOSED'` and `isLocked: true`. | `test_phase10_step1_daily_closing.ts` (`15/15 PASS`), `P10-T02`, `P10-T03`, `P10-T04` | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Item 3** | **`P1-FIN-03` & `P1-FIN-04`** (`NEW-02`, `NEW-06`) | **High (P1)** | Single-student cash payment trusted client `student.fees`, lacked server advance balance verification, and failed on counter excess change return (`excessDecision: 'RETURN'`) for Secondary Admin cashiers | `/server.ts` (`POST /api/fees/payments/execute-cash`), `/src/lib/cashPaymentEngine.ts`, `SimpleStudentLedgerTab.tsx`, `RemitBillsGeneratorTab.tsx`: Queries authoritative `studentFees` and `student_advances` inside `db.runTransaction()`, enforces `payment_intents` idempotency and `payment_receipt_locks`, validates closed-day locks and `DISCOUNT_OVERRIDE`/`POST_CLOSING_PAYMENT` tokens, and writes counter excess `refund_records` + `cash_ledger` atomically. | `test_phase10_step2_execute_cash.ts` (`13/13 PASS`), `P10-T05` | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Item 4** | **`P1-API-05` / `P1-API-03` (Part A)** | **High (P1)** | `POST /api/fees/cash-ledger/save` did not enforce open-day `pettyCashReviewThreshold` or non-negative live cash balance | `/server.ts` (`POST /api/fees/cash-ledger/save`), `/src/lib/feePolicyEngine.ts`, `TransactionHistoryTab.tsx`: Enforces `pettyCashReviewThreshold` (`403 PETTY_CASH_APPROVAL_REQUIRED`), closed-day lock (`409 DAY_ALREADY_CLOSED`), non-negative cash balance (`400 INSUFFICIENT_CASH_BALANCE`), and single-use token consumption inside `db.runTransaction()`. | `test_phase10_step3_cash_ledger.ts` (`15/15 PASS`), `P10-T07`, `P10-T08` | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Item 5** | **`P1-API-06` / `P1-API-03` (Part B)** (`NEW-03`, `NEW-04` Mismatch A, `NEW-05`) | **High (P1)** | `POST /api/fees/cash-ledger/update` and `/cancel` lacked closed-day lock enforcement, non-negative balance checks, system-entry immutability, and `POST_CLOSING_PAYMENT` operation-type alignment | `/server.ts` (`POST /api/fees/cash-ledger/update`, `POST /api/fees/cash-ledger/cancel`), `TransactionHistoryTab.tsx`: Blocks edits/cancellations of system-generated payment/refund entries (`403 SYSTEM_ENTRY_IMMUTABLE`), enforces closed-day locks across both `dateBS` and `entryDateBS`, enforces non-negative cash balance on outflow increase or inflow cancellation, and aligns `allowedOps`. | `test_phase10_step3_cash_ledger.ts` (`15/15 PASS`), `P10-T07`, `P10-T08` | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Item 6** | **`NEW-01` / `P1-FIN-04` (Part B)** (`NEW-06`) | **High (P1)** | `executeFamilyCashPayment` (`familyBillingEngine.ts`) executed direct Client-SDK writes with zero closed-day check or server sibling verification | `/server.ts` (`POST /api/fees/payments/execute-family-cash`), `/src/lib/familyBillingEngine.ts`, `FamilyConsolidatedBillingTab.tsx`: Verifies active sibling linkage (`parentPhone`/`fatherPhone`/`guardianPhone`/`familyId`, rejecting non-siblings with `403 FAMILY_MISMATCH`), enforces closed-day lock, per-sibling advance boundaries, and idempotency inside an atomic server transaction. | `test_phase10_step4_family_cash.ts` (`17/17 PASS`), `P10-T06` | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Item 7** | **`NEW-02` / `P1-FIN-05`** (`NEW-03`, `NEW-05`) | **High (P1)** | Remit bill voiding (`VoidRemitBillModal.tsx`, `RemitBillsGeneratorTab.tsx`) pre-consumed tokens before non-atomic Client-SDK writes or bypassed tokens altogether | `/server.ts` (`POST /api/fees/remit-bills/void`), `VoidRemitBillModal.tsx`, `RemitBillsGeneratorTab.tsx`: Enforces `BILL_VOID_REVERSAL` / `BILL_VOID` token, closed-day gate (`overrideClosedDay: true` required when closed), and atomically voids/reverses `remitBills`, `studentFees`, `billItems`, `transactions`, `cash_ledger`, `student_advances`, and uniqueness locks. | `test_phase10_step5_remit_bill_void.ts` (`16/16 PASS`), `P10-T09` | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Item 8** | **`P2-API-06`, `P2-API-08`, `NEW-01`, `NEW-03`** | **High (P1) / Medium (P2)** | `POST /api/fees/refunds/execute` contained client-controlled `allowClosedDayPost` bypass flag, relied on `feeDoc.paidAmount` snapshot instead of live `transactions` + `student_advances` - `refund_records`, and omitted negative `cash_ledger` outflow check | `/server.ts` (`POST /api/fees/refunds/execute`): Removed `allowClosedDayPost` bypass flag, enforced closed-day guard, recomputed authoritative `maxRefundable` from live `transactions`, `student_advances`, and `refund_records`, and wrote atomic negative `cash_ledger` outflow entry. | `test_phase10_step6_refunds_and_structure.ts` (`16/16 PASS`), `P10-T10` | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Item 9** | **`NEW-05` (Step 7 Writers)** & **`NEW-04` (XSS Sanitization)** | **High (P1)** | Remaining direct Client-SDK writers (`handleSaveOverride`, bill generation, bulk levy, excess payment requests/decisions, scholarship policy save, initial student approval fee seeding) and missing server HTML XSS sanitization | `/server.ts` (`POST /api/fees/student-fees/override`, `POST /api/fees/remit-bills/generate`, `POST /api/fees/student-fees/levy`, `POST /api/fees/excess-requests/create`, `POST /api/fees/excess-requests/decide`, `POST /api/fees/structure-policy/save`, `POST /api/students/approve` + `sanitizePolicyHtmlServer`). | `test_phase10_step7_remaining_writers.ts` (`9/9 PASS`), `P10-T15` | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Item 10** | **`P2-API-07`** & **`NEW-04` (Defect C)** | **Medium (P2)** | Secondary Admin could publish fee structure versions without Primary Approval Token; `FeeStructure.tsx` lacked modal wiring | `/server.ts` (`POST /api/fees/structure-versions/publish`), `/src/lib/feeStructureVersioningEngine.ts`, `/src/pages/FeeStructure.tsx`: Unconditionally requires Primary Admin or payload-bound `FEE_STRUCTURE_CHANGE`/`FEE_STRUCTURE_UPDATE` single-use token (`403 PRIMARY_APPROVAL_REQUIRED`), sanitizes HTML policy notes, and wires `PrimaryAdminApprovalModal`. | `test_phase10_step6_refunds_and_structure.ts` (`16/16 PASS`), `P10-T11` | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Item 11** | **`P2-RULE-09`** | **Medium (P2)** | Unvalidated `document_sequences` client writes, missing explicit `backup_restore_rehearsals` rule, and callable legacy browser reversal helpers (`processPaymentRefund`, `cancelPaymentTransaction`) | `/firestore.rules` (`isNonFinancialDocumentSequenceId(seqId)` whitelist + explicit `backup_restore_rehearsals` rule), `/src/lib/paymentRefundEngine.ts`, `/src/lib/paymentCancellationEngine.ts` (fail-closed browser guards + `@deprecated` notices), and removal of dead `createManualCashLedgerEntry` export. | `test_phase10_step8a_prelockdown.ts` (`11/11 PASS`), `test_phase10_step8b_firestore_rules.ts` (`518/518 PASS`), `P10-T01`, `P10-T16` | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Item 12** | **`P3-INFRA-10` & `P2-SEC-08` & `NEW-06`** | **Medium (P2) / Low (P3)** | Open-redirect substring match in `sanitizeReturnOrigin`, broad `.run.app`/`.vercel.app` suffix match in Turnstile hostname check, and cross-project OAuth token bridge | `/server.ts` (`sanitizeReturnOrigin` strict `new URL(rawOrigin).origin` allowlist check), `/api/_lib/auth.ts` (`isAllowedOriginUrl`, `isAuthorizedTurnstileHostname`, cross-project token bridge disabled by default and blocked in production). | `test_phase10_step6_refunds_and_structure.ts`, `test_phase10_step8a_prelockdown.ts`, `test_staging_oauth_and_token_isolation.ts` (`7/7 PASS`), `P10-T12`, `P10-T13` | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Step 8A** | **`STEP-8A` Blocker** | **High (P1)** | `updateFinancialEventPhysicalPostingStatus` (`src/lib/physicalRegisterEngine.ts`) wrote directly to `transactions`, `refund_records`, `student_advance_ledger`, and `studentFees` via Client SDK | `/server.ts` (`POST /api/fees/physical-register/posting-status`), `/src/lib/physicalRegisterEngine.ts`, `FeeControlCenterTab.tsx`: Server endpoint enforces Admin RBAC, validates status transitions (`PENDING` ↔ `POSTED` / `VERIFIED`), verifies `studentId` ownership, and mutates only physical register posting metadata while keeping all monetary fields byte-for-byte immutable. | `test_phase10_step8a_prelockdown.ts` (`11/11 PASS`), `P10-T14` | **IMPLEMENTED AND VERIFIED IN STAGING** |

---

## 3. Step-by-Step Implementation Evidence (Steps 1–9)

1. **Step 1 — Server-Side Daily Cash Closing (`POST /api/fees/daily-closing/submit`):**
   - Verified by `npx tsx tests/fee/test_phase10_step1_daily_closing.ts` → **`15/15 PASSED`**.
2. **Step 2 — Server-Side Individual Cash Payment (`POST /api/fees/payments/execute-cash`):**
   - Verified by `npx tsx tests/fee/test_phase10_step2_execute_cash.ts` → **`13/13 PASSED`**.
3. **Step 3 — Cash Ledger Closed-Day, Threshold & Balance Invariants (`/api/fees/cash-ledger/save`, `/update`, `/cancel`):**
   - Verified by `npx tsx tests/fee/test_phase10_step3_cash_ledger.ts` → **`15/15 PASSED`**.
4. **Step 4 — Server-Side Family Cash Settlement (`POST /api/fees/payments/execute-family-cash`):**
   - Verified by `npx tsx tests/fee/test_phase10_step4_family_cash.ts` → **`17/17 PASSED`**.
5. **Step 5 — Server-Side Remit Bill Void/Cancel (`POST /api/fees/remit-bills/void`):**
   - Verified by `npx tsx tests/fee/test_phase10_step5_remit_bill_void.ts` → **`16/16 PASSED`**.
6. **Step 6 — Refund Ceiling Hardening, Structure Publish Gate & Origin Validation (`/api/fees/refunds/execute`, `/api/fees/structure-versions/publish`, `sanitizeReturnOrigin`):**
   - Verified by `npx tsx tests/fee/test_phase10_step6_refunds_and_structure.ts` → **`16/16 PASSED`**.
7. **Step 7 — Remaining Financial Writers Server Migration (`/student-fees/override`, `/remit-bills/generate`, `/student-fees/levy`, `/excess-requests/create`, `/excess-requests/decide`, `/structure-policy/save`):**
   - Verified by `NODE_ENV=test npx tsx tests/fee/test_phase10_step7_remaining_writers.ts` → **`9/9 PASSED`**.
8. **Step 8A — Pre-Lockdown Blocker Remediation (`POST /api/fees/physical-register/posting-status`, Dead Exporter Removal, Turnstile Hostname Hardening):**
   - Verified by `NODE_ENV=test npx tsx tests/fee/test_phase10_step8a_prelockdown.ts` → **`11/11 PASSED`**.
9. **Step 8B — Controlled Firestore Rules Lockdown (Emulator + Live Staging Deployment & Probes):**
   - Local Rules SHA-256: `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`.
   - Deployed exclusively to `shikshantar-academy-staging` (`(default)` database), creating active Ruleset ID `0c414f00-7bf1-4c07-ba14-29107794b5e2`.
   - Emulator verification: `firebase emulators:exec --only firestore "npx tsx tests/fee/test_phase10_step8b_firestore_rules.ts"` → **`8/8 groups PASSED (518/518 assertions)`**.
   - Live staging verification: `npx tsx tests/fee/test_phase10_step8b_live_staging_probes.ts` → **`8/8 groups PASSED (365/365 assertions)`** with 100% synthetic probe cleanup (`57` created, `57` deleted, `0` remaining).
10. **Step 9 — Consolidated Phase 10 Security Regression Suite & Evidence Reconciliation:**
    - Verified by `npx tsx tests/fee/test_phase10_security_remediation.ts` → **`16/16 PASSED`** (`P10-T01` through `P10-T16`).
    - Build (`compile_applet` / `vite build`) and TypeScript static analysis (`lint_applet` / `tsc --noEmit`) both **PASSED** with zero errors.

---

## 4. Final Reconciled Regression Test Matrix (`1,092 PASS`, `0 FAIL`, `6 BLOCKED`, `0 UNTESTED`)

| # | Test Suite File | Execution Command | PASS | FAIL | BLOCKED | UNTESTED | Arithmetic Running Total (PASS) |
|---:|---|---|---:|---:|---:|---:|---:|
| 1 | `tests/fee/test_phase10_step1_daily_closing.ts` | `npx tsx tests/fee/test_phase10_step1_daily_closing.ts` | **15** | 0 | 0 | 0 | 15 |
| 2 | `tests/fee/test_phase10_step2_execute_cash.ts` | `npx tsx tests/fee/test_phase10_step2_execute_cash.ts` | **13** | 0 | 0 | 0 | 28 |
| 3 | `tests/fee/test_phase10_step3_cash_ledger.ts` | `npx tsx tests/fee/test_phase10_step3_cash_ledger.ts` | **15** | 0 | 0 | 0 | 43 |
| 4 | `tests/fee/test_phase10_step4_family_cash.ts` | `npx tsx tests/fee/test_phase10_step4_family_cash.ts` | **17** | 0 | 0 | 0 | 60 |
| 5 | `tests/fee/test_phase10_step5_remit_bill_void.ts` | `npx tsx tests/fee/test_phase10_step5_remit_bill_void.ts` | **16** | 0 | 0 | 0 | 76 |
| 6 | `tests/fee/test_phase10_step6_refunds_and_structure.ts` | `npx tsx tests/fee/test_phase10_step6_refunds_and_structure.ts` | **16** | 0 | 0 | 0 | 92 |
| 7 | `tests/fee/test_phase10_step7_remaining_writers.ts` | `NODE_ENV=test npx tsx tests/fee/test_phase10_step7_remaining_writers.ts` | **9** | 0 | 0 | 0 | 101 |
| 8 | `tests/fee/test_phase10_step8a_prelockdown.ts` | `NODE_ENV=test npx tsx tests/fee/test_phase10_step8a_prelockdown.ts` | **11** | 0 | 0 | 0 | 112 |
| 9 | `tests/fee/test_phase10_step8b_firestore_rules.ts` | `firebase emulators:exec --only firestore "npx tsx tests/fee/test_phase10_step8b_firestore_rules.ts"` | **518** | 0 | 0 | 0 | 630 |
| 10 | `tests/fee/test_phase10_step8b_live_staging_probes.ts` | `npx tsx tests/fee/test_phase10_step8b_live_staging_probes.ts` | **365** | 0 | 0 | 0 | 995 |
| 11 | `tests/fee/test_phase8_9_final_remediation.ts` | `NODE_ENV=test npx tsx tests/fee/test_phase8_9_final_remediation.ts` | **13** | 0 | 0 | 0 | 1,008 |
| 12 | `tests/fee/test_staging_oauth_and_token_isolation.ts` | `NODE_ENV=test npx tsx tests/fee/test_staging_oauth_and_token_isolation.ts` | **7** | 0 | 0 | 0 | 1,015 |
| 13 | `tests/fee/test_critical_remediation_phase1_to_4.ts` | `NODE_ENV=test npx tsx tests/fee/test_critical_remediation_phase1_to_4.ts` | **12** | 0 | **2** | 0 | 1,027 |
| 14 | `tests/fee/test_phase5_reversal_verification.ts` | `firebase emulators:exec --only firestore "npx tsx tests/fee/test_phase5_reversal_verification.ts"` | **0** | 0 | **1** | 0 | 1,027 |
| 15 | `tests/fee/test_phase6_family_ledger_verification.ts` | `firebase emulators:exec --only firestore "npx tsx tests/fee/test_phase6_family_ledger_verification.ts"` | **3** | 0 | **1** | 0 | 1,030 |
| 16 | `tests/fee/test_phase7_reports_analytics_verification.ts` | `firebase emulators:exec --only firestore "npx tsx tests/fee/test_phase7_reports_analytics_verification.ts"` | **19** | 0 | **1** | 0 | 1,049 |
| 17 | `tests/fee/test_phase8_adversarial_security_audit.ts` | `firebase emulators:exec --only firestore "npx tsx tests/fee/test_phase8_adversarial_security_audit.ts"` | **27** | 0 | **1** | 0 | **1,076** |
| **Subtotal (Rows 1–17: Underlying Step & Legacy Suites)** | | | **1,076** | **0** | **6** | **0** | **1,076** |
| 18 | `tests/fee/test_phase10_security_remediation.ts` | `npx tsx tests/fee/test_phase10_security_remediation.ts` | **16** | 0 | 0 | 0 | **1,092** |
| **Grand Total (All 18 Executed Suites)** | | | **1,092** | **0** | **6** | **0** | **1,092** |

---

## 5. Explanation of All 6 `BLOCKED` Legacy Tests & Replacement Server-Side Coverage

The 6 legacy assertions below are classified strictly as **`BLOCKED`** (never `PASS`) because those pre-Phase-10 scripts attempt direct Client-SDK writes to locked financial collections or unapproved Secondary Admin structure publishing that Phase 10 intentionally blocks.

| # | Legacy Suite & Blocked Item | Exact Runtime Block Reason | Why Blocked by Phase 10 Security Policy | Replacement Passing Server-Side / Rules Coverage |
|---:|---|---|---|---|
| **1** | `test_critical_remediation_phase1_to_4.ts` — **`P3-02`** | Regex search for `allow update: if isPrimaryAdmin()` inside `match /transactions/{txId}` fails | Step 8B (`P0-RULE-01`) locked `transactions/{txId}` at `firestore.rules:L843` to `allow create, update, delete: if false;`, removing direct Client-SDK update permission even for Primary Admin. | **`P10-T01`** & **`P10-T09`** in `test_phase10_security_remediation.ts`; **`S5-T01`–`S5-T16`** in `test_phase10_step5_remit_bill_void.ts` (`16/16 PASS`); Group 1 in `test_phase10_step8b_firestore_rules.ts` (`518/518 PASS`). |
| **2** | `test_critical_remediation_phase1_to_4.ts` — **`P4-01`** | `POST /api/fees/structure-versions/publish` called as Secondary Admin (`adminRole: 'secondary'`) without `primaryApprovalToken` returns `HTTP 403 PRIMARY_APPROVAL_REQUIRED` | Step 6 (`P2-API-07`) closed the Secondary Admin bypass so fee structure publication always requires Primary Admin tier or a single-use `FEE_STRUCTURE_CHANGE` approval token. | **`P10-T11`** in `test_phase10_security_remediation.ts`; **`S6-T07`–`S6-T11`** in `test_phase10_step6_refunds_and_structure.ts` (`16/16 PASS`). |
| **3** | `test_phase5_reversal_verification.ts` — **Section A** | `FirebaseError: 7 PERMISSION_DENIED: false for 'create' @ L838` on `studentFees` in Firestore Emulator | The legacy Phase 5 script calls Client-SDK `executeCashFeePayment` directly against the emulator without going through `server.ts`. Step 8B (`firestore.rules:L838`) denies all Client-SDK creates/updates on `studentFees`. | **`P10-T05`** & **`P10-T09`** in `test_phase10_security_remediation.ts`; **`test_phase10_step2_execute_cash.ts`** (`13/13 PASS`); **`test_phase10_step5_remit_bill_void.ts`** (`16/16 PASS`). |
| **4** | `test_phase6_family_ledger_verification.ts` — **Part C** | After `3/3 PASS` on Parts A–B (`FAM-LINK-01`, `FAM-AUTH-LINK-01`, `FAM-STMT-01`), Part C halts with `FirebaseError: 7 PERMISSION_DENIED: false for 'update' @ L828` on `remitBills` | Part C attempts to settle family bills via direct Client-SDK writes to `remitBills` and `studentFees`, which Step 8B (`firestore.rules:L828`) denies. | **`P10-T06`** in `test_phase10_security_remediation.ts`; **`test_phase10_step4_family_cash.ts`** (`17/17 PASS` on `POST /api/fees/payments/execute-family-cash`). |
| **5** | `test_phase7_reports_analytics_verification.ts` — **Part F** | After `19/19 PASS` on Parts A–E (reporting & conservation laws), Part F halts with `FirebaseError: 7 PERMISSION_DENIED: false for 'update' @ L843` on `transactions` | Part F invokes legacy Client-SDK `cancelPaymentTransaction`, which attempts a direct Client-SDK update on `transactions/{txId}`, denied by Step 8B (`firestore.rules:L843`). | **`P10-T09`** in `test_phase10_security_remediation.ts`; **`test_phase10_step5_remit_bill_void.ts`** (`16/16 PASS` on server-side reversal via `POST /api/fees/remit-bills/void`). |
| **6** | `test_phase8_adversarial_security_audit.ts` — **Part L** | After `27/27 PASS` on Parts A–K (RBAC, role escalation, audit immutability, session isolation), Part L halts with `FirebaseError: 7 PERMISSION_DENIED: false for 'create' @ L838` on `studentFees` | Part L attempts to seed `studentFees` via an authenticated Admin Client-SDK call in the emulator, which Step 8B (`firestore.rules:L838`) denies even to Primary/Secondary Admin Client SDKs. | **`P10-T01`**, **`P10-T15`**, and **`P10-T16`** in `test_phase10_security_remediation.ts`; **`test_phase10_step7_remaining_writers.ts`** (`9/9 PASS` for server-side `/student-fees/levy` and `/override`). |

---

## 6. Remaining Limitations, Architectural Assumptions & Risks

1. **Legacy Node/Emulator Test Helpers Retained with Fail-Closed Browser Guards:**
   - `processPaymentRefund` (`src/lib/paymentRefundEngine.ts`) and `cancelPaymentTransaction` (`src/lib/paymentCancellationEngine.ts`) are retained in the codebase solely so legacy test scripts compile, guarded by `if (typeof window !== 'undefined' && !params.customDb) throw new Error(...)` and doubly blocked by `firestore.rules` (`allow create, update, delete: if false;`).
2. **Legacy Phase 5–8 Emulator Scripts Not Rewritten to HTTP Supertest:**
   - Because Phase 10 Step 9 scope prohibited modifying legacy test files to hide failures, the 4 legacy Client-SDK write blocks in `test_phase5`–`test_phase8` and 2 blocks in `test_critical_remediation_phase1_to_4.ts` remain documented as `BLOCKED` and covered by the Step 1–9 server-side test suites.
3. **Production Named Database (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) Configuration Requirement:**
   - In `server.ts:283–288` (`loadServerFirebaseConfig()`), when `FIREBASE_SERVICE_ACCOUNT_KEY` or `FIREBASE_PROJECT_ID` is present in `process.env`, `firestoreDatabaseId` resolves to `process.env.FIREBASE_DATABASE_ID || process.env.STAGING_FIREBASE_DATABASE_ID || '(default)'`.
   - **Assumption / Production Requirement:** In production (`project-4b410c97-a152-49e7-940`), where the database is `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` (not `(default)`), the production environment **must** explicitly set `FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"` and `VITE_FIREBASE_DATABASE_ID="ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"`, and have `REQUIRE_ISOLATED_STAGING` unset (`false`).
4. **Stateless OTP Attempt Cache on Serverless Instances (`/tmp/shikshantar_stateless_otp_attempts.json`):**
   - While Primary Admin financial approval sessions (`primary_approval_otps`, `primary_approval_sessions`, `fee_approval_requests`) are persisted durably in Firestore via the Admin SDK, the secondary stateless login OTP attempt counter in `server.ts:111` writes to `/tmp/shikshantar_stateless_otp_attempts.json`, which is per-instance in serverless deployments. Firestore-backed rate limiting remains the authoritative control for financial approval PINs/OTPs.
5. **Non-Financial `student_physical_registers/{studentId}` Client Writes:**
   - `student_physical_registers/{studentId}` remains writable by `isAdmin()` for non-monetary physical register cover-sheet metadata (`registerBookNo`, `registerPageRange`, `notes`), whereas all posting status transitions on financial events (`transactions`, `refund_records`, `student_advance_ledger`, `studentFees`) are locked to `POST /api/fees/physical-register/posting-status`.
