# SHIKSHANTAR ACADEMY ERP — PHASE 10
# UNIFIED REMEDIATION PLAN & SCOPE RECONCILIATION

**Plan Updated / Live-Verified:** `2026-12-09T12:04:00-08:00`  
**Audit / Verification Mode:** Phase 10 Steps 1–9 Implemented & Live-Verified in Isolated Staging (`shikshantar-academy-staging`)  
**Target Staging Environment:** `shikshantar-academy-staging` (`(default)` Firestore database — active ruleset `0c414f00-7bf1-4c07-ba14-29107794b5e2`, SHA-256 `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`)  
**Production Environment Impact:** **ZERO** (`project-4b410c97-a152-49e7-940` / `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` completely untouched — 0 reads, 0 writes, 0 rule changes, 0 deployments)  
**Overall Acceptance Status:** **IMPLEMENTED AND VERIFIED IN STAGING — All 10 original Phase 10 findings (`P0-RULE-01` through `P3-INFRA-10`), all 6 additional findings (`NEW-01` through `NEW-06`), Step 8A Physical Register Posting Queue server migration, and Step 8B Zero-Client-Write Firestore Rules Lockdown are implemented, deployed exclusively to `shikshantar-academy-staging`, and verified by 100% passing Phase 10 security, emulator Rules (`518/518`), live staging Rules (`365/365`), and consolidated regression suites (`16/16`).**

---

## 1. Executive Reconciliation Summary

This plan reconciles **all 10 findings from `PHASE_10_SECURITY_ASSESSMENT_REPORT.md` (`P0-RULE-01` through `P3-INFRA-10`)**, **all partially implemented areas from `FINAL_PHASE_8_9_IMPLEMENTATION_COMPLETENESS_AUDIT.md` (Checks #1, #2, #3, #5, and #8)**, and **6 additional security weaknesses (`NEW-01` through `NEW-06`) live-verified against the current repository source tree**.

### Critical Source-Verification Findings (Reality Check Against Current Codebase)

1. **In-Progress Workspace Edits Are Present But Unverified & Incomplete:**
   - Earlier work in this workspace modified `firestore.rules`, `server.ts`, `api/_lib/auth.ts`, `src/lib/cashPaymentEngine.ts`, `src/lib/dailyCashClosingEngine.ts`, `src/lib/feePolicyEngine.ts`, `src/lib/paymentRefundEngine.ts`, `src/lib/paymentCancellationEngine.ts`, `FeeControlCenterTab.tsx`, `SimpleStudentLedgerTab.tsx`, `RemitBillsGeneratorTab.tsx`, and `TransactionHistoryTab.tsx`, and added `tests/fee/test_phase10_security_remediation.ts`.
   - **None of those changes are accepted or verified yet:** `tests/fee/test_phase10_security_remediation.ts` currently fails to run (`createApp` options mismatch), staging Firestore Rules have not been updated/verified, and direct source inspection revealed **serious remaining loopholes and defects inside both existing code and the in-progress edits** (detailed below).
2. **File-Path Correction (`DailyCashClosingTab.tsx` Does Not Exist):**
   - `FINAL_PHASE_8_9_IMPLEMENTATION_COMPLETENESS_AUDIT.md` referenced `DailyCashClosingTab.tsx:206`. Direct inspection of `/src/components/fee_management/` confirms **`DailyCashClosingTab.tsx` does not exist**. The actual UI component invoking `submitDailyCashClosing` is **`/src/components/fee_management/FeeControlCenterTab.tsx`** (lines `63` and `705`).
3. **Why Previous Partial Rule Tweaks Are Insufficient (`P0-RULE-01` Still Exploitable):**
   - Live inspection of `/firestore.rules` (`lines 557–560` and `822–999`) confirms that an authenticated **Secondary Admin** using the Firebase Client SDK from browser DevTools can still bypass server controls:
     - `settings/fee_structure` (`lines 557–560`): `allow write: if docId != "primary_approval_security" && ((docId == "fee_policy" && isPrimaryAdmin()) || (docId != "fee_policy" && isAdmin()))` — allows ANY Secondary Admin to overwrite `settings/fee_structure` directly from the client SDK, bypassing `POST /api/fees/structure-versions/publish`.
     - `transactions/{txId}` (`line 876`): `allow create: if isAdmin();` — can forge receipts directly on a **CLOSED** day.
     - `cash_ledger/{entryId}` (`lines 884–888`): `allow create: if isPrimaryAdmin() || (isAdmin() && ...)` — bypasses `POST /api/fees/cash-ledger/save` petty-cash threshold and closed-day checks.
     - `daily_cash_closings/{dateId}` (`lines 930–934`): `allow create` permits `isAdmin()` with client-supplied `variance == 0` — can forge a zero-variance closing directly without server recomputation.
     - `student_advances/{advanceId}` (`lines 895–899`) and `refund_records/{refundId}` (`lines 912–917`): only check non-empty string fields (`sourceTransactionId != ''`, `receiptNo != ''`), which are trivially forgeable from the browser SDK.
     - `remitBills/{billId}` (`lines 822–841`), `billItems/{itemId}` (`line 847`), and `studentFees/{feeId}` (`lines 853–870`): `allow create: if isAdmin()` and `allow update` only check non-empty string `transactionId` / `receiptNo` when increasing `paidAmount` — trivially forgeable without an actual cash transaction.
     - `annual_fee_locks`, `admission_fee_locks`, `billing_month_locks`, and **`payment_receipt_locks`** (`lines 980–994`): all four have `allow read, write: if isAdmin()` — allowing a Secondary Admin to delete billing or receipt uniqueness locks directly from the client SDK and force duplicate bills or duplicate receipt numbers.
     - `document_sequences` (`lines 975–978`) and `archived_student_fees` (`lines 996–999`): `allow create, update: if isAdmin()`.
   - **Architectural Conclusion:** All financially authoritative collections (`transactions`, `cash_ledger`, `daily_cash_closings`, `student_advances`, `refund_records`, `remitBills`, `studentFees`, `billItems`, `payment_receipt_locks`, `annual_fee_locks`, `admission_fee_locks`, `billing_month_locks`, `excess_payment_requests`, `fee_approval_requests`, `fee_structure_versions`, `audit_logs`, `ledger_audit_logs`, `backup_export_jobs`, `backup_restore_rehearsals`, `archived_student_fees`) and `settings/fee_structure` must enforce **`allow create, update, delete: if false;`** (strictly Admin SDK via `/api/fees/*`) in `/firestore.rules` once every remaining client-SDK write caller is migrated to server-authoritative endpoints.
4. **Newly Discovered High-Risk Gaps & Defects in Current Source (`NEW-01` – `NEW-06`):**
   - **`NEW-01` (P1):** `executeFamilyCashPayment` (`/src/lib/familyBillingEngine.ts:415–730`, invoked by `FamilyConsolidatedBillingTab.tsx`) still executes direct Client-SDK writes to `remitBills`, `studentFees`, `student_advances`, `users`, `payment_receipt_locks`, `transactions`, and `cash_ledger`, and **never checks `daily_cash_closings`** (completely bypassing closed-day enforcement).
   - **`NEW-02` (P1):** `VoidRemitBillModal.tsx:96–164` pre-consumes `BILL_VOID` tokens before a non-atomic Client-SDK `batch.commit()`, and `RemitBillsGeneratorTab.tsx:1764,1846` (`confirmDeleteBill` / `confirmBulkDeleteBills`) voids bills and deletes uniqueness locks via Client SDK **without any Primary Admin approval token**; both also fail for Secondary Admins under `firestore.rules:825,856`.
   - **`NEW-03` (P1):** In-progress `POST /api/fees/refunds/execute` (`/server.ts:14140`) contains a **client-controlled closed-day bypass flag**: `if (explicitRefundDateBS && isCandidateDateClosed(explicitRefundDateBS) && body.allowClosedDayPost !== true)`. Any caller can send `"allowClosedDayPost": true` to bypass closed-day protection.
   - **`NEW-04` (P1):** Three defects verified in in-progress Phase 10 code:
     - `TransactionHistoryTab.tsx:242` requests `operationType: 'POST_CLOSING_PAYMENT'` for closed-day cash ledger cancellation, but `POST /api/fees/cash-ledger/cancel` (`/server.ts:15396`) only permits `['DAILY_CASH_REOPEN_OVERRIDE', 'BACKDATED_MUTATION', 'PETTY_CASH_ABOVE_THRESHOLD', 'PAYMENT_CANCELLATION']` (guaranteed `403 OPERATION_MISMATCH`).
     - `POST /api/fees/payments/execute-cash` (`/server.ts:16121`) reads `rawFees` from `studentData.fees` (`users/{studentId}`) or client-supplied `body.student.fees` instead of querying live `studentFees` documents from Firestore.
     - `FeeStructure.tsx:919` (`handleSavePolicy`) writes directly to `settings/fee_structure` via Client SDK `setDoc`, bypassing `POST /api/fees/structure-versions/publish`, and `publishFeeStructureVersion` (`/src/lib/feeStructureVersioningEngine.ts:211–255`) does not yet accept/pass `approvalToken` or open `PrimaryAdminApprovalModal` for Secondary Admins.
   - **`NEW-05` (P1):** Remaining direct Client-SDK writers to `studentFees`, `transactions`, `remitBills`, `billItems`, `excess_payment_requests`, `settings/fee_structure`, and locks: `SimpleStudentLedgerTab.tsx:1917` (`handleSaveOverride`), `RemitBillsGeneratorTab.tsx:1310` (`handleGenerateBills` `writeBatch`), `src/lib/atomicBillingTransactionEngine.ts:256–448`, `src/lib/cashPaymentEngine.ts:1151–1225` (`createExcessPaymentRequest` / `processAdminExcessDecision`), `src/pages/FeeStructure.tsx:592,654,919`, and `src/pages/UserApprovals.tsx:1508,1521`.
   - **`NEW-06` (P2):** `POST /api/fees/payments/verify-closed-day-override` (`/server.ts:13328`) remains disconnected from the UI (called only by `tests/fee/test_phase8_9_final_remediation.ts`) because browser payments now route atomically to `POST /api/fees/payments/execute-cash`; additionally, Turnstile hostname validation in `/api/_lib/auth.ts:716–723` still retains broad `.vercel.app` / `.run.app` suffix matching even though `isAllowedOriginUrl` (`lines 247–275`) was tightened.

---

## 2. Mandatory Reconciliation Matrix (Items A through F)

| Area | Verified Current Source State | Mapped Finding IDs | Mapped Phase 8/9 Checks | Unified Dependency-Aware Resolution |
| :--- | :--- | :--- | :--- | :--- |
| **A. Client-side `executeCashFeePayment` (`SimpleStudentLedgerTab.tsx:1447,1576`, `RemitBillsGeneratorTab.tsx:1614,1700`) + `executeFamilyCashPayment` (`FamilyConsolidatedBillingTab.tsx`)** | `cashPaymentEngine.ts:446–483` delegates browser calls to `POST /api/fees/payments/execute-cash`, and both tabs catch `DAILY_CASH_CLOSED` to open `PrimaryAdminApprovalModal` (`operationType="POST_CLOSING_PAYMENT"`). **HOWEVER:** `/server.ts:16121` reads `student.fees` from client payload instead of querying live `studentFees`; `familyBillingEngine.ts:480–730` still uses direct Client SDK with zero closed-day check; `createExcessPaymentRequest` / `processAdminExcessDecision` still write directly from Client SDK. | `P0-RULE-01`, `P1-FIN-03`, `P1-FIN-04`, `NEW-01`, `NEW-04`, `NEW-05` | Check #1, Check #3, Check #5 | Fix `POST /api/fees/payments/execute-cash` to query live `studentFees` authoritatively from Firestore (never trust client `student.fees`). Add `POST /api/fees/payments/execute-family-cash` with full closed-day + bound token enforcement and migrate `executeFamilyCashPayment` browser path. Migrate excess-payment request/decision helpers to `/api/fees/excess-requests/*`. |
| **B. Client-side `submitDailyCashClosing` (`FeeControlCenterTab.tsx:705`; note `DailyCashClosingTab.tsx` does not exist)** | `dailyCashClosingEngine.ts:212–239` delegates browser calls to `POST /api/fees/daily-closing/submit` (`/server.ts:15497`), and `FeeControlCenterTab.tsx:661–735` passes `primaryApprovalToken` directly without pre-consuming. **HOWEVER:** `firestore.rules:930–934` still permits direct Client-SDK `create` with `variance == 0`, allowing Browser DevTools bypass; endpoint does not yet persist `isLocked: true` and is not yet verified by passing tests. | `P0-RULE-01`, `P1-FIN-02` | Check #1, Check #3, Check #5 | Persist `isLocked: true` in `POST /api/fees/daily-closing/submit`, lock `daily_cash_closings` in `firestore.rules` to `allow create, update, delete: if false;` (strictly Admin SDK), and verify server-recomputed variance & atomic token consumption under full test coverage. |
| **C. Firestore direct writes (`fee_approval_requests`, `refund_records`, `remitBills`, `studentFees`, `transactions`, `cash_ledger`, `student_advances`, `daily_cash_closings`, locks, `excess_payment_requests`, `settings/fee_structure`, `backup_restore_rehearsals`)** | `fee_approval_requests`, `fee_structure_versions`, `audit_logs`, `ledger_audit_logs`, `backup_export_jobs`, and `backup_restore_rehearsals` already enforce `allow create, update, delete: if false;`. **HOWEVER:** `transactions`, `cash_ledger`, `daily_cash_closings`, `student_advances`, `refund_records`, `remitBills`, `studentFees`, `billItems`, `excess_payment_requests`, `settings/fee_structure`, `archived_student_fees`, `document_sequences`, and all 4 lock collections (`annual_fee_locks`, `admission_fee_locks`, `billing_month_locks`, `payment_receipt_locks`) STILL allow Client-SDK writes by `isAdmin()`. | `P0-RULE-01`, `P1-FIN-03`, `P1-FIN-04`, `P2-RULE-09`, `NEW-01`, `NEW-02`, `NEW-05` | Check #3 | Migrate remaining Client-SDK financial writers (`familyBillingEngine.ts`, `VoidRemitBillModal.tsx`, `RemitBillsGeneratorTab.tsx` bill generate & void/delete, `SimpleStudentLedgerTab.tsx` `handleSaveOverride`, `atomicBillingTransactionEngine.ts`, `FeeStructure.tsx` levy/policy save, `UserApprovals.tsx` initial fee creation, `excess_payment_requests`) to server-authoritative `/api/fees/*` endpoints, then lock all financial collections and `settings/fee_structure` in `/firestore.rules` to `allow create, update, delete: if false;`. |
| **D. API enforcement (`/api/fees/cash-ledger/save`, `/update`, `/cancel`, `/api/fees/structure-versions/publish`, `/api/fees/refunds/execute`, `/api/fees/cancellations/execute`)** | In-progress edits added threshold/closed-day checks on `/cash-ledger/*`, Primary/token check on `/structure-versions/publish`, and closed-day check on `/refunds/execute` & `/cancellations/execute`. **HOWEVER:** (1) `/refunds/execute:14140` has a client-controlled `body.allowClosedDayPost !== true` bypass flag; (2) `/cash-ledger/cancel:15396` rejects `POST_CLOSING_PAYMENT` sent by `TransactionHistoryTab.tsx:242`; (3) `/structure-versions/publish:13603` skips Primary enforcement if PIN is not yet configured & policy flag unset, and `FeeStructure.tsx` lacks token modal wiring. | `P1-API-05`, `P1-API-06`, `P2-API-07`, `P2-API-08`, `NEW-03`, `NEW-04` | Check #2, Check #3, Check #5 | Remove `body.allowClosedDayPost` bypass on `/refunds/execute`. Align `allowedOps` between `TransactionHistoryTab.tsx` and `/cash-ledger/cancel` (include `POST_CLOSING_PAYMENT` + `DAILY_CASH_REOPEN_OVERRIDE`). Enforce unconditional Primary Admin or bound `FEE_STRUCTURE_UPDATE` token on `/structure-versions/publish` outside test mode and wire `PrimaryAdminApprovalModal` into `FeeStructure.tsx`. Route `FeeStructure.tsx:919` (`handleSavePolicy`) through server endpoint. |
| **E. Legacy client-side financial functions (`processPaymentRefund`, `cancelPaymentTransaction`)** | Browser guard (`if (typeof window !== 'undefined' && !params.customDb)`) is present in both functions (`paymentRefundEngine.ts:92`, `paymentCancellationEngine.ts:110`), preserving Node/emulator execution for 7 existing test files (`partL`, `partM`, `test_phase5_reversal_verification`, `test_phase6_family_ledger_verification`, `test_phase7_reports_analytics_verification`, `test_phase8_adversarial_security_audit`, `test_critical_remediation_phase1_to_4`). Zero UI callers exist. | `P2-RULE-09` | Check #8 | Keep browser guard blocking direct Client-SDK execution; add explicit `@deprecated` JSDoc notices; do NOT silently delete while 7 regression test suites import them; once `firestore.rules` sets `allow create, update, delete: if false;` on `transactions`/`refund_records`/`cash_ledger`, client-SDK execution is doubly impossible at the database layer. |
| **F. All Original Phase 10 Findings (`P0-RULE-01` – `P3-INFRA-10`) & CORS / Auth / Turnstile Hardening** | `api/_lib/auth.ts:247–275` tightened `isAllowedOriginUrl` and removed residual cross-project JWT bridge fallback, **but `api/_lib/auth.ts:720–721` (Turnstile `siteverifyHostname` check) STILL permits arbitrary `.vercel.app` / `.run.app` suffixes**. None of the Phase 10 fixes have been verified by a passing test suite yet. | `P3-INFRA-10`, `NEW-06` | Check #2, Check #10 | Tighten Turnstile hostname check at `api/_lib/auth.ts:716–723` to reuse `isAllowedOriginUrl`. Fix `test_phase10_security_remediation.ts`'s `createApp` harness and execute full Phase 10 security, attack-retest, and regression suites + verify build, `tsc --noEmit`, and staging Firestore Rules deployment. |

---

## 3. Prioritized Item-by-Item Remediation Plan (P0 → P1 → P2 → P3)

Every item below specifies all **12 mandatory plan fields** based strictly on verified current source code.

---

### PRIORITY P0 — CRITICAL

#### Item 1: `P0-RULE-01` — Permissive Direct Client-SDK Writes to Financially Authoritative Collections in `/firestore.rules`

1. **Original Finding ID:** `P0-RULE-01` (Reconciled with Completeness Audit Check #3 and `NEW-05`).
2. **Current Verified Status:** **`PARTIALLY IMPLEMENTED / STILL EXPLOITABLE`** — Current `/firestore.rules` (`lines 557–560` and `822–999`) still permits direct Client-SDK `create`/`update`/`write` by `isAdmin()` (including Secondary Admin) on `settings/fee_structure`, `remitBills`, `billItems`, `studentFees`, `transactions`, `cash_ledger`, `student_advances`, `refund_records`, `excess_payment_requests`, `daily_cash_closings`, `document_sequences`, `archived_student_fees`, `annual_fee_locks`, `admission_fee_locks`, `billing_month_locks`, and `payment_receipt_locks`. String-presence checks (`transactionId != ''`, `receiptNo != ''`, `variance == 0`) are trivially bypassable from Browser DevTools.
3. **Root Cause:** Client-SDK write rules were left open to support legacy browser transactions (`cashPaymentEngine.ts`, `dailyCashClosingEngine.ts`, `familyBillingEngine.ts`, `atomicBillingTransactionEngine.ts`, `VoidRemitBillModal.tsx`, `RemitBillsGeneratorTab.tsx` bill generate/void, `SimpleStudentLedgerTab.tsx` manual override, `FeeStructure.tsx`, `UserApprovals.tsx`).
4. **Affected Source Files and Functions:**
   - `/firestore.rules` (`lines 557–560` `settings/{docId}`; `lines 822–999` `remitBills`, `billItems`, `studentFees`, `transactions`, `cash_ledger`, `student_advances`, `refund_records`, `excess_payment_requests`, `daily_cash_closings`, `document_sequences`, `annual_fee_locks`, `admission_fee_locks`, `billing_month_locks`, `payment_receipt_locks`, `archived_student_fees`)
   - All client-SDK writers enumerated in `P1-FIN-02`, `P1-FIN-03`, `NEW-01`, `NEW-02`, and `NEW-05`.
5. **Related Duplicate / Overlapping Findings:** `P1-FIN-02`, `P1-FIN-03`, `P1-FIN-04`, `P2-RULE-09`, `NEW-01`, `NEW-02`, `NEW-05`, Completeness Audit Check #1 & Check #3.
6. **Required Code and Rules Changes:**
   - **Stage A (Lockdown immediately after migrating payments & closing):** Set `allow create, update, delete: if false;` on `transactions`, `cash_ledger`, `daily_cash_closings`, `student_advances`, `refund_records`, `payment_receipt_locks`, `fee_approval_requests`, `fee_structure_versions`, `audit_logs`, `ledger_audit_logs`, `backup_export_jobs`, and `backup_restore_rehearsals` (keeping `allow read` scoped strictly to `isAdmin()` or student owner where applicable).
   - **Stage B (Full Lockdown immediately after migrating bill generation, bill voiding, manual override, excess requests, and fee structure policy save):** Set `allow create, update, delete: if false;` on `remitBills`, `billItems`, `studentFees`, `excess_payment_requests`, `annual_fee_locks`, `admission_fee_locks`, `billing_month_locks`, `archived_student_fees`, and deny client writes to `settings/fee_structure` (`docId != "fee_structure"` in `settings/{docId}` `allow write` so all fee structure mutations route through server endpoints).
7. **Backend Migration Requirements:** Depends on completion of Items 2, 3, 6, 7, and 9 below (`POST /api/fees/daily-closing/submit`, `POST /api/fees/payments/execute-cash`, `POST /api/fees/payments/execute-family-cash`, `POST /api/fees/remit-bills/void`, `POST /api/fees/remit-bills/generate`, `POST /api/fees/student-fees/override`, `POST /api/fees/excess-requests/*`, `POST /api/fees/structure-policy/save`).
8. **Security Tests:**
   - Firestore Rules emulator/unit tests verifying that **Secondary Admin**, **Primary Admin**, **Teacher**, **Student**, and **Unauthenticated** clients are ALL denied (`PERMISSION_DENIED`) when attempting direct Client-SDK `create`, `update`, or `delete` on `transactions`, `cash_ledger`, `daily_cash_closings`, `student_advances`, `refund_records`, `remitBills`, `studentFees`, `billItems`, `fee_approval_requests`, `backup_restore_rehearsals`, `settings/fee_structure`, and all 4 lock collections.
   - Verify `read` rules still permit Admin reads and Student own-record reads (`isStudentOwner(resource.data.studentId)`) while denying cross-student and Teacher reads.
9. **Financial Regression Tests:** Run `test_phase2_payment_invariants.ts`, `test_phase5_6_7_audit.ts`, `test_phase8_9_security.ts`, `test_phase8_9_final_remediation.ts`, and `test_phase10_security_remediation.ts`.
10. **Dependencies and Implementation Order:** **Order #10 (Final Rules Lockdown)** — Apply Stage A rules immediately after Items 2–3 & 6 complete; apply Stage B rules immediately after Items 7 & 9 complete; deploy rules **exclusively** to `shikshantar-academy-staging`.
11. **Rollback Strategy:** Restore `/firestore.rules` from `.backups/phase10_pre_remediation/firestore.rules` and re-deploy to staging if an unforeseen client read/write dependency surfaces.
12. **Acceptance Criteria:** Zero direct Client-SDK writes permitted to any financially authoritative collection or `settings/fee_structure` in staging `firestore.rules`; every financial mutation executes exclusively through authenticated, policy-enforcing `/api/fees/*` endpoints using Admin SDK transactions.

---

### PRIORITY P1 — HIGH

#### Item 2: `P1-FIN-02` — Server-Authoritative Daily Cash Closing Submission & Variance Approval Enforcement

1. **Original Finding ID:** `P1-FIN-02` (Reconciled with Completeness Audit Check #1 & Check #5).
2. **Current Verified Status:** **`IN-PROGRESS / UNVERIFIED`** — `POST /api/fees/daily-closing/submit` exists at `/server.ts:15497–15795`, `submitDailyCashClosing` (`/src/lib/dailyCashClosingEngine.ts:212–239`) delegates browser calls to it, and `FeeControlCenterTab.tsx:661–735` passes `primaryApprovalToken` directly. **However:** (a) `/firestore.rules:930–934` still permits direct Client-SDK `create` with `variance == 0`; (b) `POST /api/fees/daily-closing/submit` must explicitly persist `isLocked: true` alongside `status: 'CLOSED'` and validate `openingCashBalance` against prior closed day's closing balance where available; (c) the endpoint has NOT been verified by passing automated tests yet.
3. **Root Cause:** Daily closing previously wrote directly from Client SDK (`setDoc`) and pre-consumed tokens outside a transaction, trusting client-computed `expectedClosingCash` and `variance`.
4. **Affected Source Files and Functions:**
   - `/server.ts` (`POST /api/fees/daily-closing/submit`, lines `15497–15795`)
   - `/src/lib/dailyCashClosingEngine.ts` (`submitDailyCashClosing`, lines `195–290`)
   - `/src/components/fee_management/FeeControlCenterTab.tsx` (`handleSubmitDailyClosing`, lines `661–747`)
   - `/firestore.rules` (`match /daily_cash_closings/{dateId}`, lines `928–937`)
5. **Related Duplicate / Overlapping Findings:** `P0-RULE-01`, Completeness Audit Check #1 & Check #5.
6. **Required Code and Rules Changes:**
   - In `POST /api/fees/daily-closing/submit`: persist `isLocked: true` alongside `status: 'CLOSED'` so all downstream lock checkers see both flags; verify non-negative integer `openingCashBalance` and server recomputation of `grossFeeCashCollections`, `refundsOutflow`, `pettyCashOutflow`, `expectedClosingCash`, and `variance`; preserve `409 DAILY_CASH_ALREADY_CLOSED` on duplicate closing.
   - Lock `daily_cash_closings/{dateId}` in `/firestore.rules` to `allow read: if isAdmin(); allow create, update, delete: if false;`.
7. **Backend Migration Requirements:** Finalize `isLocked: true` and test verification on `POST /api/fees/daily-closing/submit`.
8. **Security Tests:**
   - Zero-variance closing succeeds for authorized Admin (`201`).
   - Client passing forged `variance: 0` / `expectedClosingCash` when authoritative server variance is non-zero is rejected (`403 PRIMARY_APPROVAL_REQUIRED`).
   - Non-zero variance with wrong amount/date/operationType/expired/replayed token is rejected (`403`).
   - Non-zero variance with valid 5-binding `DAILY_CLOSING_VARIANCE` token succeeds, atomically marks token `CONSUMED`, and writes immutable `audit_logs` + `ledger_audit_logs`.
   - Duplicate closing on same BS date is rejected (`409 DAILY_CASH_ALREADY_CLOSED`).
   - Teacher, Student, and unauthenticated callers receive `403` / `401`.
9. **Financial Regression Tests:** Verify `expectedClosingCash = openingCashBalance + netFeeCashCollections - refundsOutflow - pettyCashOutflow` matches `computeDailyCashClosingSummary` across exact payments, counter excess returns, refunds, and petty-cash expenses.
10. **Dependencies and Implementation Order:** **Order #1** (Unblocks locking `daily_cash_closings` in `firestore.rules` and provides authoritative closed-day state for Items 3–8).
11. **Rollback Strategy:** Restore `server.ts`, `dailyCashClosingEngine.ts`, and `FeeControlCenterTab.tsx` from `.backups/phase10_pre_remediation/`.
12. **Acceptance Criteria:** Server recomputes variance from authoritative Firestore collections, atomically consumes `DAILY_CLOSING_VARIANCE` tokens, writes `status: 'CLOSED'` + `isLocked: true`, and client-SDK writes to `daily_cash_closings` are blocked in `firestore.rules`.

---

#### Item 3: `P1-FIN-03` & `P1-FIN-04` — Server-Authoritative Single-Student Cash Payment Execution, Closed-Day Override & Counter Excess Return

1. **Original Finding ID:** `P1-FIN-03` and `P1-FIN-04` (Reconciled with Completeness Audit Checks #1, #3, #5 and `NEW-04` Defect B).
2. **Current Verified Status:** **`IN-PROGRESS / DEFECT FOUND IN DRAFT`** — `POST /api/fees/payments/execute-cash` exists at `/server.ts:15797–16560`, `executeCashFeePayment` (`/src/lib/cashPaymentEngine.ts:446–483`) delegates browser calls to it, and `SimpleStudentLedgerTab.tsx` (`lines 1447, 1576, 4034`) & `RemitBillsGeneratorTab.tsx` (`lines 1614, 1700, 4937`) wire `PrimaryAdminApprovalModal` (`POST_CLOSING_PAYMENT`). **HOWEVER, live source inspection confirmed 2 defects in the draft endpoint:**
   - **Defect 1 (`/server.ts:16121`):** Reads `rawFees` from `studentData.fees` (`users/{studentId}`) or client-supplied `body.student.fees` instead of querying authoritative `studentFees` documents (`db.collection('studentFees').where('studentId', '==', studentId)`). Because live student dues live in the `studentFees` collection, unpaid dues are missed and a malicious caller can forge `body.student.fees`.
   - **Defect 2 (`/server.ts:16337` vs `15946`):** Field naming consistency between `remainingCredit`/`remainingBalance` on `student_advances` and `receiptNo`/`sourceReceiptNo` on `refund_records` (`EXCESS_CASH_RETURN`) must be standardized so downstream readers and refund/cancellation reversals resolve identically.
3. **Root Cause:** Browser Client-SDK execution in `executeCashFeePayment` conflicted with `firestore.rules` on `fee_approval_requests` (`allow update: if false`) and `refund_records` (`isPrimaryAdmin()`), and UI tabs did not prompt for `POST_CLOSING_PAYMENT` approval on closed dates.
4. **Affected Source Files and Functions:**
   - `/server.ts` (`POST /api/fees/payments/execute-cash`, lines `15797–16560`)
   - `/src/lib/cashPaymentEngine.ts` (`executeCashFeePayment`, lines `397–485`)
   - `/src/components/fee_management/SimpleStudentLedgerTab.tsx` (`handleProcessPayment`, `handleCompletePostClosingPaymentWithApproval`, lines `1430–1645`)
   - `/src/components/fee_management/RemitBillsGeneratorTab.tsx` (`handlePayRemitBill`, `handleCompletePostClosingRemitPayment`, lines `1570–1730`)
5. **Related Duplicate / Overlapping Findings:** `P0-RULE-01`, `NEW-01`, `NEW-04`, Completeness Audit Checks #1, #3, #5.
6. **Required Code and Rules Changes:**
   - Fix `POST /api/fees/payments/execute-cash` (`/server.ts`):
     - Pre-query `db.collection('studentFees').where('studentId', '==', studentId).get()` and re-read each target `studentFees` document inside `db.runTransaction` (never trust client `body.student.fees` for live `paidAmount`/`dueAmount`).
     - Validate `businessDateBS` / `dateBS` format canonically (`YYYY-MM-DD`); reject backdating onto any closed date without a bound `POST_CLOSING_PAYMENT` / `BACKDATED_MUTATION` / `DAILY_CASH_REOPEN_OVERRIDE` token.
     - Keep strict whole-integer NPR validation, atomic receipt lock (`payment_receipt_locks/{cleanReceipt}`), atomic FIFO `student_advances` consumption, waterfall allocation across `studentFees` + `remitBills`, counter excess return (`refund_records` with `type: 'EXCESS_CASH_RETURN'`, `status: 'RETURNED_TO_GUARDIAN'`, `receiptNo` + `sourceReceiptNo`, plus `cash_ledger` outflow), and immutable `audit_logs` + `ledger_audit_logs`.
   - Preserve the Node/emulator `customDb` branch in `src/lib/cashPaymentEngine.ts` so existing Phase 2/5/8 unit tests remain intact.
7. **Backend Migration Requirements:** Fix authoritative `studentFees` reads and field normalization in `POST /api/fees/payments/execute-cash`.
8. **Security Tests:**
   - Secondary Admin open-day payment with `excessDecision: 'RETURN'` succeeds (`201`) and creates `refund_records` (`EXCESS_CASH_RETURN`) + `cash_ledger` atomically.
   - Open-day payment with `excessDecision: 'ADVANCE'` creates `student_advances`, and subsequent payment consumes it FIFO.
   - Closed-day payment without token is rejected (`403 DAILY_CASH_CLOSED`).
   - Closed-day payment with wrong `studentId`, wrong `amount`, wrong `targetId`, wrong `operationType`, expired token, or replayed token is rejected (`403`).
   - 5 concurrent requests with the same valid `POST_CLOSING_PAYMENT` token -> strictly 1 succeeds, 4 rejected (`409 DUPLICATE_RECEIPT` / `403 ALREADY_CONSUMED`).
   - Client-supplied tampered `student.fees` is ignored in favor of authoritative Firestore `studentFees`.
9. **Financial Regression Tests:** Verify receipt math (`cashTendered = cashAppliedToCurrentDues + changeReturned + advanceCreated`), waterfall allocation, `remitBills` synchronization, and `test_phase2_payment_invariants.ts` (`14/14`).
10. **Dependencies and Implementation Order:** **Order #2** (Immediately after Item 2).
11. **Rollback Strategy:** Restore `server.ts`, `cashPaymentEngine.ts`, `SimpleStudentLedgerTab.tsx`, and `RemitBillsGeneratorTab.tsx` from `.backups/phase10_pre_remediation/`.
12. **Acceptance Criteria:** All browser cash payments (open day, counter change return, advance credit/consumption, and closed-day Primary-approved override) execute atomically through `POST /api/fees/payments/execute-cash` against live Firestore `studentFees`.

---

#### Item 4: `P1-API-05` — Server-Side `pettyCashReviewThreshold` Enforcement on `POST /api/fees/cash-ledger/save`

1. **Original Finding ID:** `P1-API-05` (Reconciled with Completeness Audit Check #3 & Check #5).
2. **Current Verified Status:** **`IN-PROGRESS / UNVERIFIED`** — Logic exists in `POST /api/fees/cash-ledger/save` (`/server.ts:14873–15060`) and `TransactionHistoryTab.tsx:186` wires `PrimaryAdminApprovalModal` (`PETTY_CASH_ABOVE_THRESHOLD`), **but it has not been verified by passing automated tests yet**, and `/firestore.rules:882–891` still permits direct Client-SDK `create` on `cash_ledger`.
3. **Root Cause:** Previously, `/api/fees/cash-ledger/save` only checked `isClosedDay`, ignoring `settings/fee_policy.pettyCashReviewThreshold` on open business days.
4. **Affected Source Files and Functions:**
   - `/server.ts` (`POST /api/fees/cash-ledger/save`, lines `14873–15060`)
   - `/src/lib/feePolicyEngine.ts` (`executeServerCashLedgerSave`)
   - `/src/components/fee_management/TransactionHistoryTab.tsx` (`handleSaveCashEntry`, `handleExecuteCashLedgerWithApproval`)
   - `/firestore.rules` (`match /cash_ledger/{entryId}`, lines `882–891`)
5. **Related Duplicate / Overlapping Findings:** `P1-API-06`, `P0-RULE-01`, Completeness Audit Checks #1, #3, #5.
6. **Required Code and Rules Changes:**
   - Verify `/server.ts:14928` reads `pettyCashReviewThreshold` from `settings/fee_policy` (falling back to `settings/fee_control_policy` if present, then `DEFAULT_SERVER_FEE_POLICY.pettyCashReviewThreshold`).
   - Verify Secondary Admin `Expense` > threshold without token returns `403 PETTY_CASH_APPROVAL_REQUIRED`, and valid 5-binding `PETTY_CASH_ABOVE_THRESHOLD` token is atomically consumed in the same transaction.
   - Lock `cash_ledger` in `/firestore.rules` to `allow create, update, delete: if false;` once Items 3 & 6 are complete.
7. **Backend Migration Requirements:** Verify existing transaction hardening in `POST /api/fees/cash-ledger/save`.
8. **Security Tests:**
   - Secondary Admin `Expense <= threshold` on open day -> `200/201`.
   - Secondary Admin `Expense > threshold` without token -> `403 PETTY_CASH_APPROVAL_REQUIRED`.
   - Secondary Admin `Expense > threshold` with tampered amount / expired / replayed token -> `403`.
   - Secondary Admin `Expense > threshold` with valid bound `PETTY_CASH_ABOVE_THRESHOLD` token -> `200/201` + token marked `CONSUMED`.
   - Primary Admin `Expense > threshold` on open day -> `200/201`.
9. **Financial Regression Tests:** Verify manual Income and small Expense entries appear in Daily Register and Daily Cash Closing calculations.
10. **Dependencies and Implementation Order:** **Order #3**.
11. **Rollback Strategy:** Restore `server.ts`, `feePolicyEngine.ts`, and `TransactionHistoryTab.tsx` from `.backups/phase10_pre_remediation/`.
12. **Acceptance Criteria:** Direct API calls and UI submissions above `pettyCashReviewThreshold` by Secondary Admin cannot succeed without atomic consumption of a bound `PETTY_CASH_ABOVE_THRESHOLD` token.

---

#### Item 5: `P1-API-06` — Closed-Day Lock & Threshold Enforcement on `POST /api/fees/cash-ledger/update` and `/api/fees/cash-ledger/cancel` (Including `NEW-04` Operation-Type Fix)

1. **Original Finding ID:** `P1-API-06` (Reconciled with Completeness Audit Check #3, Check #5, and `NEW-04` Mismatch A).
2. **Current Verified Status:** **`IN-PROGRESS / BUG DETECTED IN DRAFT`** — Transaction logic and `daily_cash_closings` checks exist in `/api/fees/cash-ledger/update` (`/server.ts:15065–15315`) and `/api/fees/cash-ledger/cancel` (`/server.ts:15318–15495`), **HOWEVER:**
   - `TransactionHistoryTab.tsx:242` opens `PrimaryAdminApprovalModal` with `operationType: 'POST_CLOSING_PAYMENT'` when `/cancel` returns `DAILY_CASH_CLOSED`, whereas `/server.ts:15396` only allows `['DAILY_CASH_REOPEN_OVERRIDE', 'BACKDATED_MUTATION', 'PETTY_CASH_ABOVE_THRESHOLD', 'PAYMENT_CANCELLATION']`, causing a guaranteed `403 OPERATION_MISMATCH`.
   - Also ensure `/api/fees/cash-ledger/update` checks `daily_cash_closings` for BOTH the existing entry date and any modified target date.
3. **Root Cause:** `/update` and `/cancel` previously never queried `daily_cash_closings`, allowing post-closing manipulation of historical cash register figures, and `/update` did not check `pettyCashReviewThreshold`.
4. **Affected Source Files and Functions:**
   - `/server.ts` (`POST /api/fees/cash-ledger/update`, lines `15065–15315`; `POST /api/fees/cash-ledger/cancel`, lines `15318–15495`)
   - `/src/components/fee_management/TransactionHistoryTab.tsx` (`handleExecuteDeleteCashEntry`, `handleEditSubmit`, `handleExecuteCashLedgerWithApproval`, lines `186, 242, 1011`)
5. **Related Duplicate / Overlapping Findings:** `P1-API-05`, `NEW-04`, Completeness Audit Checks #3 & #5.
6. **Required Code and Rules Changes:**
   - In `/server.ts:15396` (`POST /api/fees/cash-ledger/cancel`): include `'POST_CLOSING_PAYMENT'` in `allowedOps` (aligning with `TransactionHistoryTab.tsx:242` and `/cash-ledger/save` & `/update`).
   - Verify fee-linked cash ledger entries remain strictly immutable (`403 AMOUNT_IMMUTABLE` on update, `403` on cancel) regardless of open/closed day.
   - Verify closed-day update and closed-day cancel reject both Primary and Secondary Admins when no bound approval token is supplied (`403 DAILY_CASH_CLOSED`), and atomically consume the bound token when supplied.
7. **Backend Migration Requirements:** Alignment fix in `/server.ts:15396` and verification of both endpoints.
8. **Security Tests:**
   - Open-day Secondary Admin update increasing `Expense` above `pettyCashReviewThreshold` without token -> `403 PETTY_CASH_APPROVAL_REQUIRED`.
   - Closed-day `/update` without token -> `403 DAILY_CASH_CLOSED`.
   - Closed-day `/cancel` without token -> `403 DAILY_CASH_CLOSED`.
   - Closed-day `/update` and `/cancel` with valid bound `POST_CLOSING_PAYMENT` or `DAILY_CASH_REOPEN_OVERRIDE` token -> `200`, token marked `CONSUMED`, immutable audit log written.
   - Replayed token on `/update` or `/cancel` -> `403 ALREADY_CONSUMED`.
9. **Financial Regression Tests:** Verify open-day non-fee-linked manual entry edits (below threshold) and open-day cancellations continue to work and preserve `cash_ledger` auditability.
10. **Dependencies and Implementation Order:** **Order #4**.
11. **Rollback Strategy:** Restore `server.ts` and `TransactionHistoryTab.tsx` from `.backups/phase10_pre_remediation/`.
12. **Acceptance Criteria:** Neither `/api/fees/cash-ledger/update` nor `/api/fees/cash-ledger/cancel` allows unapproved closed-day mutations or above-threshold petty cash escalation, and UI modal `operationType` matches server `allowedOps` with zero `OPERATION_MISMATCH`.

---

#### Item 6: `NEW-01` — Migrate Client-Side `executeFamilyCashPayment` (`familyBillingEngine.ts`) to Server-Authoritative Backend Endpoint

1. **Original Finding ID:** `NEW-01` (Newly discovered during mandatory source inspection of `remitBills`, `studentFees`, `transactions`, `cash_ledger`, and `student_advances` direct writes).
2. **Current Verified Status:** **`OPEN — NOT YET STARTED`** — Verified at `/src/lib/familyBillingEngine.ts:415–730` and `/src/components/fee_management/FamilyConsolidatedBillingTab.tsx`. Executes direct Client-SDK `runTransaction` with **zero closed-day check against `daily_cash_closings`**.
3. **Root Cause:** Family Consolidated Billing was implemented via a separate client-SDK transaction engine (`familyBillingEngine.ts`) that was never migrated alongside single-student payments or integrated with `daily_cash_closings` / Primary Admin approval tokens.
4. **Affected Source Files and Functions:**
   - `/server.ts` (New endpoint `POST /api/fees/payments/execute-family-cash`)
   - `/src/lib/familyBillingEngine.ts` (`executeFamilyCashPayment`, lines `415–730`)
   - `/src/components/fee_management/FamilyConsolidatedBillingTab.tsx` (Closed-day `PrimaryAdminApprovalModal` wiring)
5. **Related Duplicate / Overlapping Findings:** `P0-RULE-01`, `P1-FIN-03`, `P1-FIN-04`, `NEW-05`.
6. **Required Code and Rules Changes:**
   - Add `POST /api/fees/payments/execute-family-cash` in `/server.ts`:
     - Enforce `requireAdminAuth`, whole-integer NPR validation, duplicate receipt lock (`payment_receipt_locks/{cleanReceipt}`), and **`daily_cash_closings` closed-day enforcement** (requiring atomic consumption of a bound `POST_CLOSING_PAYMENT` / `DAILY_CASH_REOPEN_OVERRIDE` token when closed).
     - Re-read live `remitBills` and linked `studentFees` inside `db.runTransaction` on the server, apply child-by-child waterfall allocation, handle `excessDecision` (`ADVANCE` or `RETURN` via `refund_records` + `cash_ledger`), create `transactions` + `cash_ledger`, and write `audit_logs` + `ledger_audit_logs`.
   - Update `executeFamilyCashPayment` in `/src/lib/familyBillingEngine.ts` to delegate browser calls (`typeof window !== 'undefined' && !params.customDb && auth.currentUser`) to `POST /api/fees/payments/execute-family-cash`, preserving Node/emulator `customDb` execution for `test_phase6_family_ledger_verification.ts`.
   - Wire `PrimaryAdminApprovalModal` (`operationType: 'POST_CLOSING_PAYMENT'`) into `FamilyConsolidatedBillingTab.tsx` when `DAILY_CASH_CLOSED` is returned.
7. **Backend Migration Requirements:** New Express endpoint `POST /api/fees/payments/execute-family-cash` in `/server.ts`.
8. **Security Tests:**
   - Closed-day family cash payment without approval token -> `403 DAILY_CASH_CLOSED`.
   - Closed-day family cash payment with valid 5-binding `POST_CLOSING_PAYMENT` token -> `201` + atomic token consumption.
   - Secondary Admin family payment with excess `RETURN` -> `201`.
   - Unauthenticated / Teacher / Student -> `401` / `403`.
9. **Financial Regression Tests:** Run `tests/fee/test_phase6_family_ledger_verification.ts` + verify multi-child bill allocation, linked `studentFees` sync, and designated-child advance credit.
10. **Dependencies and Implementation Order:** **Order #5** (Required BEFORE Stage A lockdown of `transactions`, `cash_ledger`, `student_advances`, `refund_records`, `payment_receipt_locks` in `firestore.rules`).
11. **Rollback Strategy:** Revert `/server.ts`, `/src/lib/familyBillingEngine.ts`, and `/src/components/fee_management/FamilyConsolidatedBillingTab.tsx` to pre-change backups.
12. **Acceptance Criteria:** Family consolidated cash payments run server-authoritatively, enforce closed-day locks and bound tokens, and pass `test_phase6_family_ledger_verification.ts` and Phase 10 security tests.

---

#### Item 7: `NEW-02` — Migrate Unpaid Remit Bill Voiding (`VoidRemitBillModal.tsx` & `RemitBillsGeneratorTab.tsx`) to Server-Authoritative `POST /api/fees/remit-bills/void`

1. **Original Finding ID:** `NEW-02` (Newly discovered during source inspection of `remitBills` and `studentFees` direct writes).
2. **Current Verified Status:** **`OPEN — NOT YET STARTED`** — Verified at `/src/components/fee_management/VoidRemitBillModal.tsx:96–164` and `/src/components/fee_management/RemitBillsGeneratorTab.tsx:1764,1846` (`confirmDeleteBill`, `confirmBulkDeleteBills`).
3. **Root Cause:** `VoidRemitBillModal.tsx` pre-consumes `BILL_VOID` tokens before running a non-atomic client-SDK `writeBatch`, while `RemitBillsGeneratorTab.tsx` voids single/bulk bills and deletes uniqueness locks via client-SDK without any approval token; both also fail for Secondary Admins because `firestore.rules:825,856` blocks non-Primary Admins from setting `status: 'void'`.
4. **Affected Source Files and Functions:**
   - `/server.ts` (New endpoint `POST /api/fees/remit-bills/void`)
   - `/src/components/fee_management/VoidRemitBillModal.tsx` (`handleConfirmVoid`, lines `60–185`)
   - `/src/components/fee_management/RemitBillsGeneratorTab.tsx` (`confirmDeleteBill`, lines `1746–1826`; `confirmBulkDeleteBills`, lines `1828–1905`)
   - `/src/lib/feePolicyEngine.ts` (Add `executeServerVoidRemitBills` helper)
5. **Related Duplicate / Overlapping Findings:** `P0-RULE-01`, `NEW-05`.
6. **Required Code and Rules Changes:**
   - Add `POST /api/fees/remit-bills/void` in `/server.ts`:
     - Enforce `requireAdminAuth`.
     - Inside `db.runTransaction`, read target `remitBills`, reject any bill with `paidAmount > 0`, `transactionId`, or `status in ['paid', 'partial']` (`409 BILL_HAS_PAYMENTS`).
     - Require Primary Admin tier OR atomic consumption of a bound `BILL_VOID` approval token (`validateBoundApprovalConsumption`).
     - Atomically mark `remitBills`, linked `studentFees`, and `billItems` as `status: 'void'`, release matching `billing_month_locks`, `annual_fee_locks`, and `admission_fee_locks` only where `lock.billId === bill.id`, and write immutable `audit_logs` + `ledger_audit_logs`.
   - Update `VoidRemitBillModal.tsx` to pass `approvalRequestId` + `approvalToken` directly to `POST /api/fees/remit-bills/void` (removing pre-consumption `consumeFeeApprovalToken` and client `writeBatch`).
   - Update `confirmDeleteBill` and `confirmBulkDeleteBills` in `RemitBillsGeneratorTab.tsx` to route through `POST /api/fees/remit-bills/void` (prompting `PrimaryAdminApprovalModal` with `operationType: 'BILL_VOID'` when caller is Secondary Admin).
7. **Backend Migration Requirements:** New Express endpoint `POST /api/fees/remit-bills/void`.
8. **Security Tests:**
   - Secondary Admin voiding bill without `BILL_VOID` token -> `403 PRIMARY_APPROVAL_REQUIRED`.
   - Voiding a paid/partial bill -> `409 BILL_HAS_PAYMENTS`.
   - Primary Admin or Secondary Admin with valid bound `BILL_VOID` token -> `200`, bill + `studentFees` + `billItems` marked `void`, locks released atomically, token marked `CONSUMED`.
   - Replayed/tampered `BILL_VOID` token -> `403`.
9. **Financial Regression Tests:** Verify void-and-reissue flow releases covered months cleanly so replacement bills can be generated without false duplicate-billing errors.
10. **Dependencies and Implementation Order:** **Order #6** (Required BEFORE Stage B lockdown of `remitBills`, `studentFees`, and lock collections in `firestore.rules`).
11. **Rollback Strategy:** Revert `/server.ts`, `VoidRemitBillModal.tsx`, `RemitBillsGeneratorTab.tsx`, and `feePolicyEngine.ts` to pre-change backups.
12. **Acceptance Criteria:** Zero client-SDK `writeBatch` calls remain for bill voiding; paid bills cannot be voided; Secondary Admins cannot void bills without a bound `BILL_VOID` token.

---

#### Item 8: `NEW-03` & `P2-API-08` — Remove Client Bypass Flag & Enforce Closed-Day Outflow Guard on `POST /api/fees/refunds/execute`

1. **Original Finding ID:** `P2-API-08` + `NEW-03` (Elevated to **P1** because the in-progress draft introduced a client-controlled bypass flag).
2. **Current Verified Status:** **`IN-PROGRESS / BYPASS VULNERABILITY IN DRAFT`** — Verified live at `/server.ts:14140`: `if (explicitRefundDateBS && isCandidateDateClosed(explicitRefundDateBS) && body.allowClosedDayPost !== true)`. Any caller can send `"allowClosedDayPost": true` to bypass closed-day enforcement.
3. **Root Cause:** Original code defaulted refund outflow `dateBS` to the original transaction's historical BS date without checking `daily_cash_closings`; the in-progress patch added an unauthenticated boolean escape hatch (`body.allowClosedDayPost`).
4. **Affected Source Files and Functions:**
   - `/server.ts` (`POST /api/fees/refunds/execute`, lines `13982–14455`, specifically line `14140`)
5. **Related Duplicate / Overlapping Findings:** `P1-API-06`.
6. **Required Code and Rules Changes:**
   - Remove `&& body.allowClosedDayPost !== true` unconditionally from `/server.ts:14140`.
   - When `explicitRefundDateBS` is supplied and that BS date is `CLOSED`/`LOCKED`, ALWAYS return `403 DAILY_CASH_CLOSED` (never stamp a refund outflow onto a closed historical cash register day).
   - When `explicitRefundDateBS` is omitted and `txOriginalDateBS` is already closed, default to today's current BS date (`formatBSDate(new Date())`) AND verify today's BS date is also open (rejecting with `403 DAILY_CASH_CLOSED` if today is already closed).
7. **Backend Migration Requirements:** Remove client bypass flag and enforce today's BS date check in `POST /api/fees/refunds/execute`.
8. **Security Tests:**
   - Calling `POST /api/fees/refunds/execute` with closed `dateBS: '2083-01-10'` AND `allowClosedDayPost: true` -> MUST be rejected (`403 DAILY_CASH_CLOSED`) without consuming the refund token.
   - Calling `POST /api/fees/refunds/execute` on an open date -> succeeds (`200`), reverses `studentFees`/`remitBills`/`student_advances`, writes `refund_records` + `cash_ledger`.
9. **Financial Regression Tests:** Run `test_phase8_9_final_remediation.ts`, `test_phase5_reversal_verification.ts`, and `test_critical_remediation_phase1_to_4.ts`.
10. **Dependencies and Implementation Order:** **Order #7**.
11. **Rollback Strategy:** Revert `/server.ts` refund handler to pre-Phase-10 backup.
12. **Acceptance Criteria:** Refund outflows can never be backdated onto a closed BS day via any request parameter or client flag.

---

#### Item 9: `NEW-05` — Migrate Remaining Client-SDK Writers (`handleSaveOverride`, Bill Generation, Levy/Admission Fees, Excess Requests, Fee Structure Policy Save) to Server Endpoints

1. **Original Finding ID:** `NEW-05` (Newly discovered during mandatory source inspection of `remitBills`, `studentFees`, `billItems`, `transactions`, `excess_payment_requests`, `settings/fee_structure`, and lock collections).
2. **Current Verified Status:** **`OPEN`** — Verified active Client-SDK financial write paths still present in:
   - `/src/components/fee_management/SimpleStudentLedgerTab.tsx:1917` (`handleSaveOverride` writes directly to `studentFees` and `transactions` via `writeBatch`)
   - `/src/components/fee_management/RemitBillsGeneratorTab.tsx:1310` (`handleGenerateBills` writes directly to `remitBills`, `studentFees`, `billItems`, and locks via `writeBatch`)
   - `/src/lib/atomicBillingTransactionEngine.ts:256–448` (`generateSingleStudentBillTransactionally` writes directly to `remitBills`, `studentFees`, `billItems`, `billing_month_locks`, `annual_fee_locks`, `admission_fee_locks`)
   - `/src/lib/cashPaymentEngine.ts:1151–1225` (`createExcessPaymentRequest` / `processAdminExcessDecision` write directly to `excess_payment_requests`)
   - `/src/pages/FeeStructure.tsx:592,654` (bulk levy writes directly to `studentFees`) and `919` (`handleSavePolicy` writes directly to `settings/fee_structure`)
   - `/src/pages/UserApprovals.tsx:1508,1521` (writes initial Admission/Baisakh rows directly to `studentFees`)
3. **Root Cause:** These operational admin flows were built directly on the Firebase Client SDK prior to Phase 8–10 server-authoritative hardening.
4. **Affected Source Files and Functions:**
   - `/server.ts` (Add `POST /api/fees/student-fees/override`, `POST /api/fees/remit-bills/generate`, `POST /api/fees/student-fees/levy`, `POST /api/fees/excess-requests/create`, `POST /api/fees/excess-requests/decide`, `POST /api/fees/structure-policy/save`)
   - `/src/components/fee_management/SimpleStudentLedgerTab.tsx` (`handleSaveOverride`)
   - `/src/components/fee_management/RemitBillsGeneratorTab.tsx` (`handleGenerateBills`)
   - `/src/lib/atomicBillingTransactionEngine.ts` (`generateSingleStudentBillTransactionally`)
   - `/src/lib/cashPaymentEngine.ts` (`createExcessPaymentRequest`, `processAdminExcessDecision`)
   - `/src/pages/FeeStructure.tsx` (`handleApplyBulkLevy` / `handleSavePolicy`)
   - `/src/pages/UserApprovals.tsx` (delegate initial fee setup to server approval route `/api/students/approve`)
5. **Related Duplicate / Overlapping Findings:** `P0-RULE-01`, `NEW-02`, `NEW-04`.
6. **Required Code and Rules Changes:**
   - Route `handleSaveOverride` to `POST /api/fees/student-fees/override` (Primary Admin only, checks closed-day lock, writes atomic `studentFees` + `transactions` + `audit_logs`).
   - Route both `RemitBillsGeneratorTab.tsx:1310` (`handleGenerateBills`) and browser calls in `generateSingleStudentBillTransactionally` to `POST /api/fees/remit-bills/generate` (allocating sequential bill numbers and enforcing uniqueness locks atomically server-side, while preserving `customDb` branch for Node/emulator tests).
   - Route `createExcessPaymentRequest` & `processAdminExcessDecision` to `POST /api/fees/excess-requests/create` & `/decide`.
   - Route `FeeStructure.tsx` bulk levy & scholarship policy save to server endpoints (Primary Admin / bound token).
   - Move `UserApprovals.tsx` initial `studentFees` creation into existing server-authoritative `POST /api/students/approve`.
7. **Backend Migration Requirements:** 6 Admin SDK routes in `/server.ts` (reusing existing validation/sequence/audit helpers) + hook inside `/api/students/approve`.
8. **Security Tests:**
   - Secondary Admin calling `POST /api/fees/student-fees/override` -> `403 PRIMARY_ADMIN_REQUIRED`.
   - Secondary Admin calling `POST /api/fees/structure-policy/save` -> `403 PRIMARY_ADMIN_REQUIRED`.
   - Duplicate month billing on `POST /api/fees/remit-bills/generate` -> `409` uniqueness lock rejection.
   - Unauthenticated / Teacher / Student on all new routes -> `401` / `403`.
9. **Financial Regression Tests:** Verify single & batch bill generation, duplicate-month lock prevention, bulk levy application, excess-request workflow, and student approval fee seeding all work end-to-end.
10. **Dependencies and Implementation Order:** **Order #8** (Unblocks Stage B zero-client-write lockdown of `remitBills`, `studentFees`, `billItems`, `excess_payment_requests`, `settings/fee_structure`, and all 3 billing lock collections in Item 1).
11. **Rollback Strategy:** Keep pre-change backups of all modified pages/engines; revert individual client callers if needed.
12. **Acceptance Criteria:** Zero remaining browser Client-SDK writes to `studentFees`, `remitBills`, `billItems`, `transactions`, `excess_payment_requests`, `settings/fee_structure`, or billing lock collections.

---

### PRIORITY P2 — MEDIUM

#### Item 10: `P2-API-07` — Unconditional Primary Admin / Bound Token Enforcement on `POST /api/fees/structure-versions/publish` + UI Wiring (`NEW-04`)

1. **Original Finding ID:** `P2-API-07` (Reconciled with Completeness Audit Check #2 and `NEW-04` Defect C).
2. **Current Verified Status:** **`IN-PROGRESS / PARTIAL`** — `/server.ts:13603–13671` enforces Primary Admin or `FEE_STRUCTURE_UPDATE` token only when `pinConfigured || policyData.requirePrimaryApprovalForStructureUpdate === true || Boolean(approvalRequestId || approvalToken)`. **Gaps:** (a) if Primary PIN has not yet been configured in a fresh environment and the policy flag is absent, a Secondary Admin can still publish; (b) `/firestore.rules:557–560` still allows direct Client-SDK writes to `settings/fee_structure` by any `isAdmin()`; (c) `publishFeeStructureVersion` (`/src/lib/feeStructureVersioningEngine.ts:211–255`) and `/src/pages/FeeStructure.tsx:882, 1455` do not accept/pass `approvalToken` or prompt `PrimaryAdminApprovalModal` on `403 PRIMARY_APPROVAL_REQUIRED`.
3. **Root Cause:** Endpoint originally checked only `requireAdminAuth`, `firestore.rules` left `settings/fee_structure` writable by `isAdmin()`, and UI callers were never updated for bound `FEE_STRUCTURE_UPDATE` tokens.
4. **Affected Source Files and Functions:**
   - `/server.ts` (`POST /api/fees/structure-versions/publish`, lines `13513–13745`)
   - `/src/lib/feeStructureVersioningEngine.ts` (`publishFeeStructureVersion`, lines `211–255`)
   - `/src/pages/FeeStructure.tsx` (`handleSave`, lines `877–902`; print-chart sync button, lines `1450–1473`)
   - `/firestore.rules` (`match /settings/{docId}`, lines `557–560`)
5. **Related Duplicate / Overlapping Findings:** `NEW-04`, `P0-RULE-01`, Completeness Audit Check #2.
6. **Required Code and Rules Changes:**
   - In `/server.ts:13603`: enforce `adminUser.adminTier === 'primary'` OR valid bound `FEE_STRUCTURE_UPDATE` / `FEE_STRUCTURE_CHANGE` token unconditionally in all non-test environments (preserving compatibility for legacy unconfigured sequence-number tests strictly when `process.env.NODE_ENV === 'test' && !pinConfigured && policyData.requirePrimaryApprovalForStructureUpdate !== true`).
   - Update `publishFeeStructureVersion` to accept optional `approvalToken?: string` and pass it in the request body; update `FeeStructure.tsx` to handle `PRIMARY_APPROVAL_REQUIRED` by opening `PrimaryAdminApprovalModal` (`operationType: 'FEE_STRUCTURE_UPDATE'`).
   - Exclude `fee_structure` from client `allow write` in `/firestore.rules:557–560`.
7. **Backend Migration Requirements:** Tighten `requiresPrimaryGovernance` condition in `/server.ts:13603`.
8. **Security Tests:**
   - Secondary Admin without token (even when PIN is unconfigured outside test mode, or when PIN is configured) -> `403 PRIMARY_APPROVAL_REQUIRED`.
   - Secondary Admin with valid bound `FEE_STRUCTURE_UPDATE` token -> `200/201` + token marked `CONSUMED`.
   - Direct Client-SDK write to `settings/fee_structure` -> `PERMISSION_DENIED`.
   - Primary Admin -> `200/201`.
9. **Financial Regression Tests:** Verify `test_phase5_emulator_adversarial_and_financial_audit.ts` (C-09) and `test_critical_remediation_phase1_to_4.ts` (P4-01) sequential `v1 -> v2 -> v3` version numbering tests still pass without modifying existing test assertions.
10. **Dependencies and Implementation Order:** **Order #7** (Alongside Item 8).
11. **Rollback Strategy:** Restore `/server.ts`, `/src/lib/feeStructureVersioningEngine.ts`, `/src/pages/FeeStructure.tsx`, and `/firestore.rules` from backups.
12. **Acceptance Criteria:** No Secondary Admin can publish fee structure versions or mutate `settings/fee_structure` in staging without a server-consumed bound `FEE_STRUCTURE_UPDATE` token.

---

#### Item 11: `P2-RULE-09` — Explicit `backup_restore_rehearsals` Rules, Legacy Reversal Engine Browser Guards & Disconnected Endpoint Audit (`NEW-06`)

1. **Original Finding ID:** `P2-RULE-09` (Reconciled with Completeness Audit Check #8 & `NEW-06`).
2. **Current Verified Status:** **`IN-PROGRESS / UNVERIFIED`** —
   - `/firestore.rules:960–963` explicitly defines `match /backup_restore_rehearsals/{auditId} { allow read: if isAdmin(); allow create, update, delete: if false; }`.
   - `/src/lib/paymentRefundEngine.ts:92–97` (`processPaymentRefund`) and `/src/lib/paymentCancellationEngine.ts:110–115` (`cancelPaymentTransaction`) enforce `if (typeof window !== 'undefined' && !params.customDb) throw new Error(...)`.
   - `POST /api/fees/payments/verify-closed-day-override` (`/server.ts:13328`) remains for backward compatibility with `test_phase8_9_final_remediation.ts`, while live UI closed-day payments now execute atomically through `POST /api/fees/payments/execute-cash`.
3. **Root Cause:** `backup_restore_rehearsals` previously lacked an explicit read rule; legacy client reversal engines remained callable from browser code; `verify-closed-day-override` was never wired into UI.
4. **Affected Source Files and Functions:**
   - `/firestore.rules` (`match /backup_restore_rehearsals/{auditId}`, lines `960–963`)
   - `/src/lib/paymentRefundEngine.ts` (`processPaymentRefund`, lines `92–97`)
   - `/src/lib/paymentCancellationEngine.ts` (`cancelPaymentTransaction`, lines `110–115`)
   - `/server.ts` (`POST /api/fees/payments/verify-closed-day-override`, lines `13328–13510` — document deprecation/test-compatibility role)
5. **Related Duplicate / Overlapping Findings:** `P0-RULE-01`, Completeness Audit Check #8, `NEW-06`.
6. **Required Code and Rules Changes:**
   - Add explicit `@deprecated` JSDoc annotations to `processPaymentRefund` and `cancelPaymentTransaction` documenting that they are retained solely for Node/emulator test suites (`customDb`) and strictly blocked at runtime in browsers.
   - Verify via `grep` that zero UI files in `src/components/` or `src/pages/` import `processPaymentRefund` or `cancelPaymentTransaction`.
   - Deploy updated `/firestore.rules` to `shikshantar-academy-staging`.
7. **Backend Migration Requirements:** None (refunds & cancellations already execute on `/api/fees/refunds/execute` and `/api/fees/cancellations/execute`).
8. **Security Tests:**
   - Verify `processPaymentRefund` and `cancelPaymentTransaction` throw `CLIENT_REFUND_BLOCKED` / `CLIENT_CANCELLATION_BLOCKED` when `window` is defined without `customDb`.
   - Verify `backup_restore_rehearsals` denies client writes and allows Admin reads in staging Firestore Rules.
9. **Financial Regression Tests:** Verify all 7 existing test files importing `processPaymentRefund` / `cancelPaymentTransaction` still compile and pass.
10. **Dependencies and Implementation Order:** **Order #9**.
11. **Rollback Strategy:** Restore `paymentRefundEngine.ts`, `paymentCancellationEngine.ts`, and `firestore.rules` from backups.
12. **Acceptance Criteria:** Browser execution of legacy reversal functions is blocked both in TypeScript and at the Firestore Rules layer, with zero broken regression suites.

---

### PRIORITY P3 — LOW

#### Item 12: `P3-INFRA-10` — Strict CORS & Turnstile Hostname Allowlist + Removal of Residual Cross-Project JWT Bridge Fallback

1. **Original Finding ID:** `P3-INFRA-10` (plus residual Turnstile hostname suffix match in `api/_lib/auth.ts:720–721` and cross-project bridge cleanup).
2. **Current Verified Status:** **`IN-PROGRESS / PARTIAL`** — `/api/_lib/auth.ts:247–275` tightened `isAllowedOriginUrl` to permit only `ais-dev-*`/`ais-pre-*` `.run.app`, `shikshantar*` hosts, `shikshantaracademy.edu.np`, `localhost`/`127.0.0.1`, and `process.env.ALLOWED_ORIGINS`, and removed the residual `applet-oauth-jwt-verifier` cross-project fallback. **HOWEVER, live inspection revealed `/api/_lib/auth.ts:716–723` (`verifyTurnstileToken` hostname check) still allows ANY `siteverifyHostname.endsWith('.vercel.app') || siteverifyHostname.endsWith('.run.app')`!**
3. **Root Cause:** Broad `.run.app` / `.vercel.app` suffix checks allowed arbitrary third-party Cloud Run or Vercel origins to pass CORS and Turnstile hostname checks.
4. **Affected Source Files and Functions:**
   - `/api/_lib/auth.ts` (`verifyIdTokenWithOAuthBridge`, lines `225–238`; `isAllowedOriginUrl`, lines `247–275`; `verifyTurnstileToken` hostname check, lines `716–731`)
   - `/server.ts` (CORS middleware at line `1117` using `isAllowedOriginUrl`)
5. **Related Duplicate / Overlapping Findings:** Phase 8/9 staging isolation check (`DEFECT-AUTH-01` / Check #2), `NEW-06`.
6. **Required Code and Rules Changes:**
   - Replace the broad `.vercel.app` / `.run.app` suffix check at `/api/_lib/auth.ts:717–723` with `isAllowedOriginUrl(\`https://${siteverifyHostname}\`)` (plus explicit `localhost`/`127.0.0.1` match).
   - Verify `server.ts` CORS middleware uses `isAllowedOriginUrl` consistently across all `/api/*` routes.
7. **Backend Migration Requirements:** None.
8. **Security Tests:**
   - Verify `isAllowedOriginUrl` and Turnstile hostname check return `true` for `ais-dev-*.run.app`, `ais-pre-*.run.app`, `shikshantar*.vercel.app`, `www.shikshantaracademy.edu.np`, `http://localhost:3000`.
   - Verify both return `false` for `https://evil-attacker.run.app`, `https://phishing.vercel.app`, `https://attacker.example.com`.
   - Verify `applet-oauth-jwt-verifier` string does not exist anywhere in `/api/_lib/auth.ts` or `/server.ts`.
9. **Financial Regression Tests:** Verify `/api/health`, Turnstile-protected routes, and authenticated `/api/fees/*` calls work from staging preview origin.
10. **Dependencies and Implementation Order:** **Order #9** (Verified in final test pass alongside Item 11).
11. **Rollback Strategy:** Restore `/api/_lib/auth.ts` from `.backups/phase10_pre_remediation/auth.ts`.
12. **Acceptance Criteria:** Arbitrary third-party `.run.app` and `.vercel.app` origins are rejected in both CORS and Turnstile hostname verification; zero cross-project token bridge code remains in the repository.

---

## 4. Dependency-Ordered Execution Sequence (Awaiting Plan Review)

| Step | Plan Item(s) | Scope | Unblocks |
| :--- | :--- | :--- | :--- |
| **Step 1** | Item 2 (`P1-FIN-02`) | Persist `isLocked: true` on `POST /api/fees/daily-closing/submit` and verify server-recomputed variance & atomic token consumption. | Authoritative closed-day lock state & `daily_cash_closings` rule lockdown. |
| **Step 2** | Item 3 (`P1-FIN-03`, `P1-FIN-04`, `NEW-04` Defect B) | Fix `POST /api/fees/payments/execute-cash` to read authoritative live `studentFees` from Firestore (not client `body.student.fees`), normalize field names, and validate canonical `dateBS`. | Single-student cash payments + counter excess return + closed-day override. |
| **Step 3** | Item 4 (`P1-API-05`) & Item 5 (`P1-API-06`, `NEW-04` Mismatch A) | Align `allowedOps` between `TransactionHistoryTab.tsx:242` and `POST /api/fees/cash-ledger/cancel:15396`; verify `pettyCashReviewThreshold` and closed-day checks across `/save`, `/update`, `/cancel`. | Lockdown of `cash_ledger` in `firestore.rules`. |
| **Step 4** | Item 6 (`NEW-01`) | Implement `POST /api/fees/payments/execute-family-cash` with closed-day lock & token checks; delegate `familyBillingEngine.ts` browser path; wire `PrimaryAdminApprovalModal` into `FamilyConsolidatedBillingTab.tsx`. | **Stage A `firestore.rules` Lockdown** (`transactions`, `cash_ledger`, `daily_cash_closings`, `student_advances`, `refund_records`, `payment_receipt_locks` → `allow create, update, delete: if false;`). |
| **Step 5** | Item 7 (`NEW-02`) | Implement `POST /api/fees/remit-bills/void` with atomic `BILL_VOID` token consumption + paid-bill guard + lock release; migrate `VoidRemitBillModal.tsx` and `RemitBillsGeneratorTab.tsx` (`confirmDeleteBill`, `confirmBulkDeleteBills`). | Safe bill voiding for both Primary and Secondary Admins without Client-SDK rules bypass. |
| **Step 6** | Item 8 (`P2-API-08`, `NEW-03`) & Item 10 (`P2-API-07`, `NEW-04` Defect C) | Remove client-controlled `body.allowClosedDayPost` bypass on `POST /api/fees/refunds/execute`; enforce unconditional Primary Admin / `FEE_STRUCTURE_UPDATE` token on `POST /api/fees/structure-versions/publish`; wire `approvalToken` + modal in `FeeStructure.tsx`. | Closure of all API-level policy gaps (`P1-API-05` through `P2-API-08`). |
| **Step 7** | Item 9 (`NEW-05`) | Migrate remaining Client-SDK financial writers (`handleSaveOverride`, `RemitBillsGeneratorTab.tsx:1310` bill generation, `atomicBillingTransactionEngine.ts` browser path, `createExcessPaymentRequest`/`processAdminExcessDecision`, `FeeStructure.tsx` levy & policy save, `UserApprovals.tsx` initial fee creation) to server-authoritative endpoints. | **Stage B `firestore.rules` Lockdown** (`remitBills`, `studentFees`, `billItems`, `excess_payment_requests`, `settings/fee_structure`, `archived_student_fees`, and all 3 billing lock collections → `allow create, update, delete: if false;`). |
| **Step 8** | Item 1 (`P0-RULE-01`), Item 11 (`P2-RULE-09`), Item 12 (`P3-INFRA-10`) | Apply full Stage A + Stage B zero-client-write financial lockdown in `/firestore.rules`, deploy rules **exclusively to `shikshantar-academy-staging`**, tighten Turnstile hostname check in `api/_lib/auth.ts:716–723`, and verify legacy engine browser guards. | Complete elimination of `P0-RULE-01` client-SDK bypass surface. |
| **Step 9** | Verification & Reporting | Fix `tests/fee/test_phase10_security_remediation.ts` `createApp` harness and expand tests to cover all 12 plan items + all security/financial attack scenarios; run all Phase 2, 5–7, 8/9, and Phase 10 suites against staging/isolated harness; run `compile_applet` + `lint_applet`; produce Phase 10 acceptance & attack-retest evidence reports. | Evidence-based Phase 8/9 & Phase 10 sign-off readiness. |

---

## 5. Non-Negotiable Safeguards & Policy Preservation Checklist

- **Isolated Staging Only:** All edits, tests, synthetic data, and Firestore Rule deployments target strictly `shikshantar-academy-staging` (`(default)` database). Production Firebase (`project-4b410c97-a152-49e7-940` / `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) remains untouched.
- **Exactly Three Application Roles:** `admin`, `teacher`, `student`. Primary Admin (`adminTier: 'primary'`) and Secondary Admin (`adminTier: 'secondary'`) remain strictly authorization tiers inside `role: 'admin'`.
- **Cash-Only Whole-Integer NPR Policy:** Preserved across every payment, refund, adjustment, and daily closing endpoint; no payment gateways or automatic late fines introduced.
- **No Fee-Based Academic Blocking:** Results, marksheets, and attendance remain completely unblocked by fee status.
- **No Silent Deletion of Legacy Functions:** `processPaymentRefund` and `cancelPaymentTransaction` remain guarded against browser execution while preserving compatibility with all 7 existing Node/emulator test suites until callers are migrated.
- **Honest Acceptance Gate:** All items in Steps 1–9 have been implemented and verified in isolated staging (`shikshantar-academy-staging`) with zero production impact.

---

## 6. Phase 10 Step 1–9 Final Verification & Staging Acceptance Record (`2026-12-09`)

| Step | Scope / Finding IDs | Verification Suite | Execution Result | Status |
| :--- | :--- | :--- | :--- | :--- |
| **Step 1** | `P1-FIN-02` (`POST /api/fees/daily-closing/submit`) | `tests/fee/test_phase10_step1_daily_closing.ts` | **`15/15 PASSED`** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Step 2** | `P1-FIN-03`, `P1-FIN-04`, `NEW-04` (`POST /api/fees/payments/execute-cash`) | `tests/fee/test_phase10_step2_execute_cash.ts` | **`13/13 PASSED`** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Step 3** | `P1-API-05`, `P1-API-06`, `NEW-04` (`/api/fees/cash-ledger/save`, `/update`, `/cancel`) | `tests/fee/test_phase10_step3_cash_ledger.ts` | **`15/15 PASSED`** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Step 4** | `NEW-01` (`POST /api/fees/payments/execute-family-cash`) | `tests/fee/test_phase10_step4_family_cash.ts` | **`17/17 PASSED`** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Step 5** | `NEW-02` (`POST /api/fees/remit-bills/void`) | `tests/fee/test_phase10_step5_remit_bill_void.ts` | **`16/16 PASSED`** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Step 6** | `P2-API-07`, `P2-API-08`, `NEW-03`, `NEW-04` (`/refunds/execute`, `/structure-versions/publish`) | `tests/fee/test_phase10_step6_refunds_and_structure.ts` | **`16/16 PASSED`** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Step 7** | `NEW-05` (`/student-fees/override`, `/remit-bills/generate`, `/excess-requests/*`, `/student-fees/levy`, `/structure-policy/save`, `/api/students/approve`) | `tests/fee/test_phase10_step7_remaining_writers.ts` | **`9/9 PASSED`** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Step 8A** | Pre-Lockdown Blocker Remediation (`POST /api/fees/physical-register/posting-status`, `isAuthorizedTurnstileHostname`, legacy browser guards) | `tests/fee/test_phase10_step8a_prelockdown.ts` | **`11/11 PASSED`** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Step 8B (Emulator)** | `P0-RULE-01`, `P2-RULE-09` (`/firestore.rules` SHA-256 `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`) | `tests/fee/test_phase10_step8b_firestore_rules.ts` | **`8/8 groups PASSED (518/518 assertions)`** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Step 8B (Live Staging)** | Live deployed ruleset `0c414f00-7bf1-4c07-ba14-29107794b5e2` on `shikshantar-academy-staging` (`(default)`) | `tests/fee/test_phase10_step8b_live_staging_probes.ts` | **`8/8 groups PASSED (365/365 assertions)`** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **Step 9** | Consolidated Phase 10 Security Remediation Suite (`P10-T01` through `P10-T16`) | `tests/fee/test_phase10_security_remediation.ts` | **`16/16 PASSED`** | **IMPLEMENTED AND VERIFIED IN STAGING** |

