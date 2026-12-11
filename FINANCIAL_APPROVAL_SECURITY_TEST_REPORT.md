# FINANCIAL APPROVAL & CLOSED-DAY SECURITY TEST REPORT

- **Execution Timestamp:** `2026-12-08T17:58:41Z`
- **Test Harness:** `/tests/fee/test_phase8_9_final_remediation.ts` (Tests 1–9) + `/tests/fee/test_critical_remediation_phase1_to_4.ts` + `/tests/fee/test_fee_e2e_lifecycle_and_security.ts`
- **Data Scope:** 100% synthetic staging students (`SYN_STU_001`, `SYN_STU_002`), synthetic receipts (`RCP-SYN-101`..`109`), and synthetic approval tokens
- **Production Writes:** `0`

---

## 1. Execution Matrix (Tests 1–9)

| Test # | Test Case | Endpoint / Engine | Expected Outcome | Observed Outcome | Verdict |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Test 1** | Approval token payload tampering | `POST /api/fees/approvals/consume` & `validateBoundApprovalConsumption` | Reject modified post-approval parameters with `HTTP 403 PAYLOAD_TAMPERED`; leave token unconsumed | `HTTP 403` (`code: "PAYLOAD_TAMPERED"`); token status remained `APPROVED` | **PASS** |
| **Test 2** | Wrong operation type | `POST /api/fees/approvals/consume` & `POST /api/fees/payments/verify-closed-day-override` | Reject token bound to `CONCESSION_ABOVE_THRESHOLD` when presented for `PAYMENT_REFUND` or closed-day override | `HTTP 403` (`code: "OPERATION_MISMATCH"`) on both endpoints | **PASS** |
| **Test 3** | Wrong student ID | `POST /api/fees/payments/verify-closed-day-override` | Reject token bound to `SYN_STU_001` when presented for `SYN_STU_002` | `HTTP 403` (`code: "STUDENT_MISMATCH"`) | **PASS** |
| **Test 4** | Wrong NPR amount | `POST /api/fees/payments/verify-closed-day-override` | Reject token bound to `NPR 2,500` when presented for `NPR 5,000` | `HTTP 403` (`code: "AMOUNT_MISMATCH"`) | **PASS** |
| **Test 5** | Expired token | `POST /api/fees/payments/verify-closed-day-override` | Reject token with `tokenExpiresAtMs < Date.now()` and mark request `EXPIRED` | `HTTP 403` (`code: "EXPIRED"`); document status transitioned to `EXPIRED` | **PASS** |
| **Test 6** | Token replay | `POST /api/fees/payments/verify-closed-day-override` | 1st request succeeds (`200`); 2nd replay request rejected (`403 ALREADY_CONSUMED`) | 1st call `HTTP 200` (`status: "CONSUMED"`); 2nd call `HTTP 403` (`code: "ALREADY_CONSUMED"`) | **PASS** |
| **Test 7** | Concurrent token consumption | `POST /api/fees/payments/verify-closed-day-override` (`10` parallel requests) | Exactly `1` request succeeds (`200`) and `9` requests fail (`403 ALREADY_CONSUMED`) | `1` `HTTP 200`, `9` `HTTP 403 ALREADY_CONSUMED` via Firestore transaction serialization | **PASS** |
| **Test 8** | Closed-day payment rejection | `POST /api/fees/payments/verify-closed-day-override` & `POST /api/fees/cash-ledger/save` | Reject unapproved payment/ledger entry on `CLOSED` or `LOCKED` (`isLocked: true`) day with `403 DAILY_CASH_CLOSED`; allow once with valid 5-tuple bound token | Unapproved requests rejected with `HTTP 403 DAILY_CASH_CLOSED`; bound token request succeeded (`HTTP 200`) | **PASS** |
| **Test 9** | Backdated transaction rejection | `POST /api/fees/payments/verify-closed-day-override` & `POST /api/fees/cash-ledger/save` | Reject backdated payment (`05 Shrawan 2083` -> `2083-04-05`) and cash-ledger posting onto closed/locked BS date with `0` partial mutations | Both rejected with `HTTP 403 DAILY_CASH_CLOSED`; `cash_ledger` document count remained `0` | **PASS** |

---

## 2. Regression Verification

- **`tests/fee/test_critical_remediation_phase1_to_4.ts`:** `14 / 14 PASSED`
- **`tests/fee/test_fee_e2e_lifecycle_and_security.ts`:** `19 / 19 PASSED` (including `E2E-10: Client-Server SHA-256 Approval Payload Hash parity, bound token verification, tamper & replay rejection` and `E2E-11: Concurrency race test`)
