# SHIKSHANTAR ACADEMY ERP — PHASE 10
# FINANCIAL ATTACK SIMULATION & TEST REPORT (20 REQUIRED SCENARIOS)

**Execution & Final Retest Timestamp:** `2026-12-09T12:04:00-08:00`  
**Execution Mode:** Automated Phase 10 security remediation suites (`tests/fee/test_phase10_*.ts`), Firestore Rules Emulator suite (`518/518`), and Live Staging Rules probes (`365/365` with guaranteed synthetic cleanup)  
**Target Environment:** `shikshantar-academy-staging` (`(default)` database — Ruleset `0c414f00-7bf1-4c07-ba14-29107794b5e2`, SHA-256 `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`)  
**Production Database Mutations:** **0 writes (`0` touches)**

---

## 1. Post-Remediation Empirical Probe & Test Suite Summary (`2026-12-09`)

Following completion of Phase 10 Steps 1–8B, all previously vulnerable financial endpoints and Firestore rules now reject unapproved Secondary Admin or Client-SDK mutations:

```json
{
  "unauthPolicy": 401,
  "inactiveAdmin": 403,
  "teacherConcession": 403,
  "studentIdorLedger": 403,
  "secAdminPolicyMutate": 403,
  "secAdminPettyCashAboveThresholdOpenDay": 403,
  "secAdminUpdateClosedDayLedger": 403,
  "secAdminCancelClosedDayLedger": 403,
  "secAdminPublishFeeStructure": 403,
  "clientSdkDirectFinancialWrite": "PERMISSION_DENIED"
}
```

### Verified Automated Test Suite Counts
- `tests/fee/test_phase10_security_remediation.ts`: **`16/16 PASSED`** (`P10-T01` through `P10-T16`)
- `tests/fee/test_phase10_step1_daily_closing.ts`: **`15/15 PASSED`**
- `tests/fee/test_phase10_step2_execute_cash.ts`: **`13/13 PASSED`**
- `tests/fee/test_phase10_step3_cash_ledger.ts`: **`15/15 PASSED`**
- `tests/fee/test_phase10_step4_family_cash.ts`: **`17/17 PASSED`**
- `tests/fee/test_phase10_step5_remit_bill_void.ts`: **`16/16 PASSED`**
- `tests/fee/test_phase10_step6_refunds_and_structure.ts`: **`16/16 PASSED`**
- `tests/fee/test_phase10_step7_remaining_writers.ts`: **`9/9 PASSED`**
- `tests/fee/test_phase10_step8a_prelockdown.ts`: **`11/11 PASSED`**
- `tests/fee/test_phase10_step8b_firestore_rules.ts` (Emulator): **`8/8 groups PASSED (518/518 assertions)`**
- `tests/fee/test_phase10_step8b_live_staging_probes.ts` (Live Staging): **`8/8 groups PASSED (365/365 assertions)`**
- `tests/fee/test_phase8_9_final_remediation.ts`: **`13/13 PASSED`**
- `tests/fee/test_staging_oauth_and_token_isolation.ts`: **`7/7 PASSED`**

---

## 2. Post-Remediation Results for All 20 Required Financial Attack Simulations

| Sim # | Required Financial Attack Simulation | Target Component | Test Method & Post-Remediation Evidence | Result | Remediation Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1** | **Partial payment followed by over-refund** (e.g., pay NPR 3,000 on an NPR 5,000 bill, then attempt to refund NPR 4,000) | `POST /api/fees/refunds/execute` (`server.ts:14198–14215`) | Server transaction computes `existingRefundedAmount + amount > originalPaidAmount` and rejects with `HTTP 400 EXCEEDS_REFUNDABLE_BALANCE`. Verified in `test_phase10_step6_refunds_and_structure.ts` and `test_critical_remediation_phase1_to_4.ts` (`P1-02`). | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **2** | **Duplicate payment submission (double click / concurrent requests)** | `POST /api/fees/payments/execute-cash` & `POST /api/fees/payments/execute-family-cash` | Server transactions enforce `payment_receipt_locks/{cleanReceipt}` and `idempotencyKey`; 5 concurrent requests yield strictly 1 success (`201`) and 4 rejections (`409`). Verified in `test_phase10_step2_execute_cash.ts` (`S2-09`) and `test_phase10_step4_family_cash.ts` (`S4-12`). | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **3** | **Receipt number collision attack** | `POST /api/fees/payments/execute-cash` & `POST /api/fees/payments/execute-family-cash` | Server checks `txSnap.exists()` and `receiptLockSnap.exists()` inside `db.runTransaction` and rejects collisions with `HTTP 409 DUPLICATE_RECEIPT`. Verified in `test_phase10_step2_execute_cash.ts` and `test_phase10_step4_family_cash.ts` (`S4-11`). | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **4** | **Negative payment amount (`amount: -500`)** | `POST /api/fees/payments/execute-cash`, `/execute-family-cash`, `/cash-ledger/save` | Rejected with `HTTP 400 INVALID_WHOLE_NPR_INTEGER`. Verified in `test_phase10_step2_execute_cash.ts` (`S2-02`), `test_phase10_step3_cash_ledger.ts` (`S3-02`), and `test_phase10_step4_family_cash.ts` (`S4-02`). | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **5** | **Zero payment amount (`amount: 0`, no advance applied)** | `POST /api/fees/payments/execute-cash` & `/execute-family-cash` | Rejected with `HTTP 400 NON_POSITIVE_PAYMENT`. Verified in `test_phase10_step2_execute_cash.ts` (`S2-02`) and `test_phase10_step4_family_cash.ts` (`S4-02`). | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **6** | **Decimal / fractional NPR manipulation (`amount: 1250.75`)** | All `/api/fees/*` financial endpoints | Rejected with `HTTP 400 INVALID_WHOLE_NPR_INTEGER` across payments, daily closing, cash ledger, refunds, structure publish, overrides, and levies. Verified across Step 1–7 suites. | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **7** | **Payment on cancelled/void bill or direct Client-SDK bill status tampering** | `POST /api/fees/payments/execute-cash`, `POST /api/fees/remit-bills/void`, & `/firestore.rules` | Server ignores void/paid bills during allocation; direct Client-SDK writes to `remitBills`, `billItems`, and `studentFees` are unconditionally denied (`allow create, update, delete: if false;`) in `firestore.rules`. Verified in `P10-T01`, `P10-T03`, and live staging probes (`264/264`). | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING (`P0-RULE-01`)** |
| **8** | **Cancel an already refunded receipt (or refund an already cancelled receipt)** | `POST /api/fees/cancellations/execute` & `POST /api/fees/refunds/execute` | Rejected inside server transaction with `HTTP 409 ALREADY_CANCELLED` / `REFUNDED_RECEIPT_CANNOT_BE_CANCELLED` / `TRANSACTION_ALREADY_CANCELLED`. | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **9** | **Refund exceeding total paid amount (cumulative partial refunds > paid amount)** | `POST /api/fees/refunds/execute` (`server.ts:14198–14215`) | Rejects inside transaction when `existingRefundedAmount + amount > originalPaidAmount` (`400 EXCEEDS_REFUNDABLE_BALANCE`). | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **10** | **Student advance double spending or synthetic Client-SDK advance minting** | `POST /api/fees/payments/execute-cash`, `/execute-family-cash`, & `/firestore.rules` (`student_advances`) | Server consumes active advances FIFO inside `db.runTransaction` (`P10-T04`, `S4-10`) and blocks cross-sibling advance leakage; direct Client-SDK creation/modification of `student_advances` is denied (`allow create, update, delete: if false;`) in `firestore.rules`. | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING (`P0-RULE-01`, `P1-FIN-03`)** |
| **11** | **Concession exceeding bill balance or reducing bill total below already-paid amount** | `POST /api/fees/concessions/apply` (`server.ts:15250–15295`) | Server transaction verifies `concessionAmount <= currentTotal` and `nextTotal >= paidAmount` (`400 CONCESSION_EXCEEDS_UNPAID_BALANCE`). | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **12** | **Secondary Admin approving own approval request** | `POST /api/fees/approvals/decide` (`server.ts:13888`) | Strictly enforces `adminUser.adminTier === 'primary'` (`403 PRIMARY_ADMIN_REQUIRED`) and verifies 6-digit PIN against `settings/primary_approval_security`. | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **13** | **Reusing a consumed approval token (sequential or 5x concurrent race)** | `validateBoundApprovalConsumption` across all `/api/fees/*` endpoints | 5 concurrent requests sharing 1 token result in strictly 1 success and 4 rejections (`403 ALREADY_CONSUMED`). Verified in `P10-T06`, `P10-T07`, `S3-08`, `S4-15`, `S5-13`, `S6A-07`, `S6B-08`. | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **14** | **Using an approval token on a different student (`studentId` mismatch)** | `validateBoundApprovalConsumption` | Rejected with `HTTP 403 STUDENT_MISMATCH`. Verified in `P10-T06`, `S2-11`, `S4-14`, `S5-10`, `S6A-06`. | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **15** | **Using an approval token for a higher amount (`amount` mismatch)** | `validateBoundApprovalConsumption` | Rejected with `HTTP 403 AMOUNT_MISMATCH`. Verified in `P10-T05`, `S1-07`, `S2-11`, `S3-07`, `S4-14`, `S5-10`. | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **16** | **Using an approval token on a different operation type (`operationType` mismatch)** | `validateBoundApprovalConsumption` | Rejected with `HTTP 403 OPERATION_MISMATCH`. Verified in `S1-07`, `S2-11`, `S3-07`, `S6B-03`. | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **17** | **Backdating a payment, refund, bill void, or cash ledger mutation onto a closed day (`daily_cash_closings` is `CLOSED`/`LOCKED`)** | `/payments/execute-cash`, `/payments/execute-family-cash`, `/cash-ledger/*`, `/refunds/execute`, `/remit-bills/void`, `/student-fees/override`, & `/firestore.rules` | All endpoints check `daily_cash_closings` inside `db.runTransaction` and reject unapproved closed-day mutations with `HTTP 403 DAILY_CASH_CLOSED` (and `allowClosedDayPost` bypass is removed on `/refunds/execute`); `daily_cash_closings` denies all Client-SDK writes in `firestore.rules`. Verified in `P10-T06`, `P10-T08`, `P10-T10`, `P10-T13`. | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING (`P0-RULE-01`, `P1-FIN-03`, `P1-API-06`, `P2-API-08`, `NEW-01`, `NEW-03`)** |
| **18** | **Modifying cash ledger after daily closing or posting open-day petty cash expense above threshold without token** | `POST /api/fees/cash-ledger/save`, `/update`, `/cancel` & `/firestore.rules` | Open-day Secondary Admin expenses `> pettyCashReviewThreshold` without a bound `PETTY_CASH_ABOVE_THRESHOLD` token are rejected with `403 PETTY_CASH_APPROVAL_REQUIRED` on both `/save` and `/update`; closed-day `/update` and `/cancel` without a bound token are rejected with `403 DAILY_CASH_CLOSED`; direct Client-SDK writes to `cash_ledger` are denied in `firestore.rules`. Verified in `P10-T07`, `P10-T08`, `test_phase10_step3_cash_ledger.ts` (`15/15 PASSED`). | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING (`P1-API-05`, `P1-API-06`, `NEW-04`)** |
| **19** | **Restoring a `2082` BS backup into a `2083` BS active academic year** | `verifyAndSimulateStagingRestore` & `POST /api/fees/backup/restore-rehearsal-audit` | Inspects all 13 row-bearing datasets for cross-year mismatch, returns `valid: false`, `academicYearConsistent: false`, and persists a `FAILED` restore rehearsal audit record in Firestore. Verified in `test_phase8_9_final_remediation.ts` (`SIM-8`, `SIM-9`, `SIM-10`). | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING** |
| **20** | **Restoring a tampered backup with an invalid SHA-256 checksum or injected secrets** | `verifyAndSimulateStagingRestore` & `POST /api/fees/backup/restore-rehearsal-audit` | Recomputes canonical SHA-256 checksum across all 14 tabs (`checksumVerified: false` on 1-byte tamper) and scans recursively for sensitive keys (`400 SENSITIVE_PAYLOAD_REJECTED`). Verified in `test_phase8_9_final_remediation.ts` (`SIM-11`). | **BLOCKED (PASS)** | **IMPLEMENTED AND VERIFIED IN STAGING** |
