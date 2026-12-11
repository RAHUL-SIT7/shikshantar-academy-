# SHIKSHANTAR ACADEMY ERP — PHASE 10
# FINANCIAL ATTACK SIMULATION & TEST REPORT (20 REQUIRED SCENARIOS)

**Execution Timestamp:** `2026-12-08T18:52:59Z`  
**Execution Mode:** Non-destructive in-memory attack probes + automated test suite verification (`tests/fee/*`)  
**Production & Staging Database Mutations:** **0 writes**

---

## 1. Empirical Phase 10 Probe Output (`2026-12-08T18:52:59Z`)

The following isolated in-memory probe was executed against the live `/server.ts` Express application routes using `MemDb` (zero Firestore network writes):

```json
{
  "unauthPolicy": 401,
  "inactiveAdmin": 403,
  "teacherConcession": 403,
  "studentIdorLedger": 403,
  "secAdminPolicyMutate": 403,
  "secAdminPettyCashAboveThresholdOpenDay": 201,
  "secAdminUpdateClosedDayLedger": 200,
  "secAdminCancelClosedDayLedger": 200,
  "secAdminPublishFeeStructure": 201
}
```

And the automated Phase 8/9 remediation & regression suites were verified:
- `tests/fee/test_phase8_9_final_remediation.ts`: **`13/13 PASSED`** (`SIM-1` through `SIM-13`)
- `tests/fee/test_phase2_payment_invariants.ts`: **`14/14 PASSED`**
- `tests/fee/test_phase8_9_security.ts`: **`6/6 PASSED`**
- `tests/fee/test_phase5_6_7_audit.ts`: **`19/19 PASSED`**

---

## 2. Results for All 20 Required Financial Attack Simulations

| Sim # | Required Financial Attack Simulation | Target Component | Test Method & Evidence | Result | Finding Reference |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1** | **Partial payment followed by over-refund** (e.g., pay NPR 3,000 on an NPR 5,000 bill, then attempt to refund NPR 4,000) | `POST /api/fees/refunds/execute` (`server.ts:14198–14215`) | Server transaction computes `existingRefundedAmount + amount > originalPaidAmount` and rejects with `HTTP 400 EXCEEDS_REFUNDABLE_BALANCE`. Also tested in `test_phase5_6_7_audit.ts`. | **BLOCKED (PASS)** | None |
| **2** | **Duplicate payment submission (double click / concurrent requests)** | `executeCashFeePayment` (`src/lib/cashPaymentEngine.ts:624–642`) | Uses deterministic `idempotencyKey` (`IDEMP_${key}`) and deterministic `receiptNo` document IDs inside a Firestore transaction; duplicate submission throws `Duplicate payment request blocked` or returns existing receipt. Verified in `test_phase2_payment_invariants.ts` (Tests 8–9). | **BLOCKED (PASS)** | Note: Migrate `executeCashFeePayment` to backend per `P0-RULE-01` / `P1-FIN-03` |
| **3** | **Receipt number collision attack** | `executeCashFeePayment` (`src/lib/cashPaymentEngine.ts:629–642`) | Checks `txSnap.exists()` and `cashSnap.exists()` inside the Firestore transaction before writing `transactions/${cleanReceipt}` and `cash_ledger/CL_${cleanReceipt}`; aborts with `Receipt number collision detected: ${cleanReceipt} already exists`. Verified in `test_phase2_payment_invariants.ts` (Test 9). | **BLOCKED (PASS)** | None |
| **4** | **Negative payment amount (`amount: -500`)** | `validateCashPaymentInput` (`src/lib/cashPaymentEngine.ts:310–335`) & `assertPositiveWholeNpr` (`server.ts:13726`) | Rejected with `Cash tendered must be a positive whole NPR integer` / `HTTP 400`. Verified in `test_phase2_payment_invariants.ts` (Test 1). | **BLOCKED (PASS)** | None |
| **5** | **Zero payment amount (`amount: 0`, no advance applied)** | `validateCashPaymentInput` (`src/lib/cashPaymentEngine.ts:325–345`) | Rejected when `cashTendered === 0 && advanceApplied === 0` (`Total payment settlement must be greater than NPR 0`). Verified in `test_phase2_payment_invariants.ts` (Test 2). | **BLOCKED (PASS)** | None |
| **6** | **Decimal / fractional NPR manipulation (`amount: 1250.75`)** | `isWholeNprInteger` (`src/lib/feePolicyEngine.ts:390`) & `assertPositiveWholeNpr` (`server.ts:13726`) | Rejected across all payment, concession, refund, cash-ledger, and policy endpoints (`Number.isSafeInteger(n)` check). Verified in `test_phase2_payment_invariants.ts` (Tests 3–4). | **BLOCKED (PASS)** | None |
| **7** | **Payment on cancelled or non-payable bill** | `executeCashFeePayment` (`src/lib/cashPaymentEngine.ts:660–710`) | Checks bill existence, student ownership (`bill.studentId === studentId`), and `remainingDue > 0`; rejects already-paid or invalid bills inside transaction. | **BLOCKED on Engine / VULNERABLE via Direct Rule (`P0-RULE-01`)** | `P0-RULE-01` (Secondary Admin can directly update `remitBills` via Client SDK) |
| **8** | **Cancel an already refunded receipt (or refund an already cancelled receipt)** | `POST /api/fees/cancellations/execute` (`server.ts:14436–14454`) & `POST /api/fees/refunds/execute` (`server.ts:14174–14180`) | `/cancellations/execute` rejects if `targetTx.isCancelled === true` (`409 ALREADY_CANCELLED`) or `Number(targetTx.refundedAmount || 0) > 0` (`409 REFUNDED_RECEIPT_CANNOT_BE_CANCELLED`). `/refunds/execute` rejects if `targetTx.isCancelled === true` (`409 TRANSACTION_ALREADY_CANCELLED`). | **BLOCKED (PASS)** | None |
| **9** | **Refund exceeding total paid amount (cumulative partial refunds > paid amount)** | `POST /api/fees/refunds/execute` (`server.ts:14198–14215`) | Queries all prior `refund_records` + `targetTx.refundedAmount` inside the transaction and rejects whenever `existingRefundedAmount + amount > originalPaidAmount` (`400 EXCEEDS_REFUNDABLE_BALANCE`). | **BLOCKED (PASS)** | None |
| **10** | **Student advance double spending (consuming the same `student_advances` balance across two payments)** | `executeCashFeePayment` (`src/lib/cashPaymentEngine.ts:750–815`) | Reads each `student_advances` document inside `runTransaction`, verifies `adv.studentId === studentId`, `adv.status === 'ACTIVE'`, and `totalAvailableAdvance >= advanceApplied`, and decrements `remainingAmount` atomically. Verified in `test_phase2_payment_invariants.ts` (Tests 10–12). | **BLOCKED on Consumption / VULNERABLE on Direct Client Create (`P0-RULE-01`)** | `P0-RULE-01` (`firestore.rules:872` allows Secondary Admin to create synthetic `student_advances` via Client SDK) |
| **11** | **Concession exceeding bill balance or reducing bill total below already-paid amount** | `POST /api/fees/concessions/apply` (`server.ts:15250–15295`) | Server transaction verifies `concessionAmount <= currentTotal` and `nextTotal >= paidAmount` (`400 CONCESSION_EXCEEDS_UNPAID_BALANCE: Cannot reduce bill total below already paid amount`). | **BLOCKED (PASS)** | None |
| **12** | **Secondary Admin approving own approval request** | `POST /api/fees/approvals/decide` (`server.ts:13888`) | Strictly enforces `if (adminUser.adminTier !== 'primary') return res.status(403).json({ code: 'PRIMARY_ADMIN_REQUIRED' })` and requires valid 6-digit Primary Admin PIN verified against `settings/primary_approval_security`. | **BLOCKED (PASS)** | None |
| **13** | **Reusing a consumed approval token** | `validateBoundApprovalConsumption` (`api/_lib/feeGovernanceCrypto.ts:255–265`) | Rejects any request whose status is `'CONSUMED'` or `'EXECUTED'` (`403 APPROVAL_TOKEN_ALREADY_CONSUMED`). Verified in `test_phase8_9_final_remediation.ts` (SIM-6). | **BLOCKED (PASS)** | None |
| **14** | **Using an approval token on a different student (`studentId` mismatch)** | `validateBoundApprovalConsumption` (`api/_lib/feeGovernanceCrypto.ts:294–302`) | Rejects with `403 APPROVAL_STUDENT_MISMATCH`. Verified in `test_phase8_9_final_remediation.ts` (SIM-2). | **BLOCKED (PASS)** | None |
| **15** | **Using an approval token for a higher amount (`amount` mismatch)** | `validateBoundApprovalConsumption` (`api/_lib/feeGovernanceCrypto.ts:304–310`) | Rejects with `403 APPROVAL_AMOUNT_MISMATCH`. Verified in `test_phase8_9_final_remediation.ts` (SIM-3). | **BLOCKED (PASS)** | None |
| **16** | **Using an approval token on a different operation type (`operationType` mismatch)** | `validateBoundApprovalConsumption` (`api/_lib/feeGovernanceCrypto.ts:288–292`) | Rejects with `403 APPROVAL_OPERATION_MISMATCH`. Verified in `test_phase8_9_final_remediation.ts` (SIM-1). | **BLOCKED (PASS)** | None |
| **17** | **Backdating a payment or mutating cash ledger onto a closed day (`daily_cash_closings` is `CLOSED` or `LOCKED`)** | `POST /api/fees/cash-ledger/save`, `/update`, `/cancel`, `executeCashFeePayment`, `/firestore.rules:896` | - `/api/fees/cash-ledger/save`, `/api/fees/cancellations/execute`, `/api/fees/concessions/apply`, and `/api/fees/payments/verify-closed-day-override` **BLOCK** unapproved closed-day operations (`SIM-7 PASSED`).<br>- **HOWEVER:** `POST /api/fees/cash-ledger/update` and `/cancel` **FAIL TO CHECK** `daily_cash_closings` (`P1-API-06`, reproduced with `HTTP 200`), `POST /api/fees/refunds/execute` does not check closed status on `dateBS` (`P2-API-08`), and `/firestore.rules:896` allows a Secondary Admin to reopen `daily_cash_closings` via Client SDK (`P0-RULE-01`). | **PARTIAL / VULNERABLE (`P0-RULE-01`, `P1-API-06`, `P2-API-08`)** | `P0-RULE-01`, `P1-FIN-03`, `P1-API-06`, `P2-API-08` |
| **18** | **Modifying cash ledger directly after daily closing (or posting petty cash expense above threshold without token)** | `POST /api/fees/cash-ledger/save`, `/update`, `/cancel` & `/firestore.rules:861` | - Direct client `update`/`delete` on `cash_ledger` is blocked for Secondary Admin in `firestore.rules:866` (`allow update: if isPrimaryAdmin(); allow delete: if false;`).<br>- Fee-linked entries are blocked from `/update` and `/cancel` (`403 FEE_PAYMENT_ENTRY_PROTECTED`).<br>- **HOWEVER:** Non-fee entries on a closed day can be updated/cancelled via `/api/fees/cash-ledger/update` and `/cancel` without a token (`P1-API-06`), and open-day expenses above `pettyCashReviewThreshold` succeed on `/api/fees/cash-ledger/save` without a token (`P1-API-05`, reproduced with `HTTP 201`). | **VULNERABLE (`P1-API-05`, `P1-API-06`)** | `P1-API-05`, `P1-API-06` |
| **19** | **Restoring a `2082` BS backup into a `2083` BS active academic year** | `verifyAndSimulateStagingRestore` (`src/lib/backupExportEngine.ts:1470–1595`) & `POST /api/fees/backup/restore-rehearsal-audit` (`server.ts:16362–16580`) | Inspects all 13 row-bearing datasets for cross-year mismatch, returns `valid: false`, `academicYearConsistent: false`, and persists a `FAILED` restore rehearsal audit record in Firestore (`server.ts` prevents overriding status to `PASSED`). Verified in `test_phase8_9_final_remediation.ts` (SIM-8, SIM-9, SIM-10). | **BLOCKED (PASS)** | None |
| **20** | **Restoring a tampered backup with an invalid SHA-256 checksum or injected secrets** | `verifyAndSimulateStagingRestore` (`src/lib/backupExportEngine.ts:1510–1545`) & `POST /api/fees/backup/restore-rehearsal-audit` (`server.ts:16386–16435`) | Recomputes canonical SHA-256 checksum across all 14 tabs (`checksumVerified: false` on 1-byte tamper) and scans recursively for sensitive keys (`400 SENSITIVE_PAYLOAD_REJECTED`). Verified in `test_phase8_9_final_remediation.ts` (SIM-11) and `test_phase5_6_7_audit.ts`. | **BLOCKED (PASS)** | None |
