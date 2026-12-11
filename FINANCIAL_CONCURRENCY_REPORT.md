# SHIKSHANTAR ACADEMY ERP — FINANCIAL & CONCURRENCY SECURITY REPORT

- **Assessment Timestamp:** `2026-12-07T18:42:10Z`
- **Target Staging Environment:** `shikshantar-academy-staging` (Firestore Database `(default)`)
- **Currency & Payment Model:** Physical Cash Only, Whole-Integer Nepalese Rupees (`NPR`, zero online payment gateways)
- **Source Code Modification Status:** Read-only audit (`0` files modified)

---

## 1. Financial Integrity Architecture Overview

Shikshantar Academy ERP enforces a physical-cash-only, integer-NPR accounting model across four core modules:
1. **Cash Payment Engine (`/src/lib/cashPaymentEngine.ts`):** Validates whole-integer NPR inputs (`isValidIntegerCashInput`), computes deterministic excess/change/advance breakdowns (`calculatePaymentBreakdown`), and executes atomic Firestore transactions (`executeCashFeePayment`) locking both `transactions/TXN_${receiptNo}` and `payment_receipt_locks/${receiptNo}`.
2. **Daily Cash Closing Engine (`/src/lib/dailyCashClosingEngine.ts`):** Computes expected drawer cash (`openingCash + cashCollections - cashRefunds`), physical denomination counts, variance diagnostics, and writes immutable daily lock documents (`daily_cash_closings/{YYYY-MM-DD}`).
3. **Principal Approval Cryptographic Governance (`/api/_lib/feeGovernanceCrypto.ts` & `/server.ts`):** Uses salted `crypto.scryptSync` (`N=16384, r=8, p=1, keylen=64`) with constant-time comparison (`crypto.timingSafeEqual`) for Primary Admin PIN verification, 5-attempt / 15-minute lockout, and single-use SHA-256 payload-bound approval tokens (`validateBoundApprovalConsumption`).
4. **Server-Authoritative Refund, Cancellation & Versioning Endpoints (`/server.ts`):** Executes multi-bill refund reversals (`/api/fees/refunds/execute`), out-of-window cancellations (`/api/fees/cancellations/execute`), over-threshold concessions (`/api/fees/concessions/apply`), and append-only fee structure version publishing (`/api/fees/structure-versions/publish`) inside `db.runTransaction`.

---

## 2. Detailed Financial & Concurrency Verification Matrix

### 2.1 Integer NPR Validation & Monetary Conservation (`FIN-03`, `FIN-04`)

| Input / Scenario | Function Tested | Input Parameters | Actual Result | Conservation Invariant Check | Verdict |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Negative NPR amount | `isValidIntegerCashInput(-500)` | `-500` | `false` (Rejected before DB access) | N/A | `PASS` |
| Floating-point decimal NPR | `isValidIntegerCashInput(2500.49)` | `2500.49` | `false` (Rejected before DB access) | N/A | `PASS` |
| String decimal NPR | `isValidIntegerCashInput("2500.49")` | `"2500.49"` | `false` (Rejected before DB access) | N/A | `PASS` |
| Scientific notation string | `isValidIntegerCashInput("5e3")` | `"5e3"` | `false` (Rejected before DB access) | N/A | `PASS` |
| Excess cash tender (`RETURN` mode) | `calculatePaymentBreakdown(3500, 4000, "RETURN")` | `netPayable: 3500, cashTendered: 4000, decision: "RETURN"` | `amountApplied: 3500, cashAppliedToDues: 3500, changeReturned: 500, advanceCreated: 0, paymentStatus: "PAID"` | `3500 + 500 + 0 === 4000 NPR` (`0` discrepancy) | `PASS` |
| Excess cash tender (`ADVANCE` mode) | `calculatePaymentBreakdown(3500, 4000, "ADVANCE")` | `netPayable: 3500, cashTendered: 4000, decision: "ADVANCE"` | `amountApplied: 3500, cashAppliedToDues: 3500, changeReturned: 0, advanceCreated: 500, paymentStatus: "PAID"` | `3500 + 0 + 500 === 4000 NPR` (`0` discrepancy) | `PASS` |

### 2.2 Idempotency, Duplicate Receipts & Multi-Bill Reversals (`FIN-01`, `FIN-02`, `FIN-05`, `FIN-06`)

1. **Receipt Lock Idempotency (`FIN-01`, `FIN-05`):**
   - Inside `executeCashFeePayment` (`src/lib/cashPaymentEngine.ts:444–452`), every payment transaction performs two atomic existence checks before staging any writes:
     - `tx.get(doc(db, 'transactions', 'TXN_' + cleanReceipt))`
     - `tx.get(doc(db, 'payment_receipt_locks', cleanReceipt))`
   - When a duplicate payment or post-network-drop retry arrives with the same `receiptNo` (`RCP_STG_2083_0001`), the transaction immediately aborts with `Error: Duplicate transaction detected for Receipt RCP_STG_2083_0001. Each payment receipt can only be processed once.`.
2. **Multi-Bill Refund Allocation & Duplicate Reversal Protection (`FIN-06`):**
   - Tested on `TX_MULTI_1` (`5000 NPR` total paid across `BILL_A: 3000 NPR` and `BILL_B: 2000 NPR`).
   - `computeMultiBillReversals` and `POST /api/fees/refunds/execute` (`server.ts:13668`) verify that the requested refund amount matches the server-recorded transaction/group total and the bound Primary Admin approval token (`5000 NPR`).
   - Upon execution (`HTTP 200`), `BILL_A.paidAmount` is reduced by exactly `3000 NPR` (`3000 -> 0`, `status: "unpaid"`), `BILL_B.paidAmount` is reduced by exactly `2000 NPR` (`2000 -> 0`, `status: "unpaid"`), and `TX_MULTI_1.status` is set to `"REFUNDED"`.
   - A second refund attempt on `TX_MULTI_1` is rejected inside `db.runTransaction` with `HTTP 409` (`{"error":"Transaction has already been refunded."}`).

### 2.3 Principal Approval Token Concurrency & Cryptographic Binding (`APPR-01`..`APPR-07`, `CONC-02`)

1. **Salted Scrypt PIN Hashing & Brute-Force Lockout (`APPR-01`):**
   - `hashApprovalPin` derives a 64-byte scrypt key (`N=16384, r=8, p=1`) with a 16-byte random salt (`scrypt$16384$8$1$<saltHex>$<hashHex>`).
   - `verifyApprovalPin` uses `crypto.timingSafeEqual` and tracks `failedAttempts`. On the 5th consecutive wrong PIN, `lockedUntilMs` is set to `nowMs + 15 * 60 * 1000` (`HTTP 429`, `code: "LOCKED_OUT"`), and `PRIMARY_APPROVAL_PIN_FAILED` is written to `ledger_audit_logs`.
2. **25-Way Concurrent Single-Use Token Race (`APPR-06` / `E2E-11`):**
   - 25 concurrent requests attempted to consume the same valid single-use approval token (`REQ_RACE_01`) inside `db.runTransaction`.
   - **Result:** Exactly `1` request succeeded (`HTTP 200`, marking `status: "CONSUMED"` and `consumedAtIso`), and `24` requests failed with `HTTP 403` (`code: "ALREADY_CONSUMED"`).
3. **Strict 5-Tuple Cryptographic Payload Binding (`APPR-04`, `APPR-05`):**
   - `computeServerApprovalPayloadHash` binds `(operationType, studentId, amount, targetId, canonicalExtraJson)` into a SHA-256 digest stored on `fee_approval_requests/{requestId}`.
   - Any modification to the student (`STUDENT_MISMATCH`), operation (`OPERATION_MISMATCH`), NPR amount (`AMOUNT_MISMATCH`), target bill/transaction (`TARGET_MISMATCH`), or metadata (`PAYLOAD_TAMPERED`) causes `validateBoundApprovalConsumption` to reject the request with `HTTP 403`.

### 2.4 Monotonic Sequence Allocation Under Concurrency (`FIN-08`, `CONC-05`)

1. **Concurrent Fee Structure Version Publishing (`P4-01`):**
   - Concurrent calls to `POST /api/fees/structure-versions/publish` for academic year `2083` serialized cleanly inside `db.runTransaction`, producing sequential versions `2083_v1` -> `2083_v2` -> `2083_v3` with accurate line-item diffs and zero overwrites of historical bill snapshots.
2. **Concurrent Student Approval & Permanent Ledger ID Assignment (`P3-01`):**
   - Concurrent calls to `POST /api/students/approve` for `stu_pending_1` and `stu_pending_2` atomically incremented the sequence counter inside `db.runTransaction`, assigning unique monotonic Permanent Student IDs (`STU000011`, `STU000012`) while rejecting duplicate class/section/rollNumber collisions (`stu_pending_dup_roll`) with `HTTP 409`.

---

## 3. Financial Security Defect Requiring Owner Approval (`DEFECT-FIN-01`)

### `DEFECT-FIN-01`: Daily Cash Closing Status String Mismatch (`'LOCKED'` vs `'CLOSED'`) and Client-Side Approval Token Check (`FIN-07`)

- **Location:**
  - `/src/lib/cashPaymentEngine.ts` (lines `454–459`)
  - `/src/lib/dailyCashClosingEngine.ts` (lines `179, 226`)
  - `/scripts/execute_stage_e_cloud_staging_workflow.ts` (`CLOSE_STG_2083_01_04`)
- **Technical Description:**
  1. In `executeCashFeePayment` (`/src/lib/cashPaymentEngine.ts:454`), the daily cash closing lock check is implemented as:
     ```ts
     if (dailyCloseSnap.exists() && String(dailyCloseSnap.data()?.status || '').toUpperCase() === 'CLOSED') {
       if (!params.primaryApprovalToken) {
         throw new Error(`DAILY_CASH_CLOSED: Daily cash closing for ${businessDateKey} is already locked...`);
       }
     }
     ```
     While `submitDailyCashClosing` (`dailyCashClosingEngine.ts:226`) writes `status: 'CLOSED'`, the Stage E cloud staging script seeded `daily_cash_closings/CLOSE_STG_2083_01_04` with `status: 'LOCKED'`. Because `'LOCKED' !== 'CLOSED'`, any closing record bearing `status: 'LOCKED'` fails to trigger the post-closing lock guard.
  2. Furthermore, `executeCashFeePayment` runs as a client-side Firestore transaction and checks `!params.primaryApprovalToken` only for boolean truthiness rather than calling the server's `validateBoundApprovalConsumption` to verify and consume a single-use cryptographic token hash.
- **Recommended Fix (Awaiting Owner Approval):**
  1. Normalize the closed-day check in both `/src/lib/cashPaymentEngine.ts:454` and `/src/lib/dailyCashClosingEngine.ts:179` to treat both `'CLOSED'` and `'LOCKED'` (as well as `isLocked === true`) as locked.
  2. Require post-closing payment overrides to consume their single-use approval token on the server via `/api/fees/approvals/consume` (or move post-closing payment execution to a server-authoritative endpoint).
