# Phase 10 — Firestore Rules Security Audit (Post-Step 8B & Step 9 Verification)

**Date:** 2026-04-17  
**Target File:** `firestore.rules`  
**Deployed Ruleset ID (`shikshantar-academy-staging`):** `0c414f00-7bf1-4c07-ba14-29107794b5e2`  
**Verified SHA-256:** `1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454`  
**Pre-Step-8B Baseline SHA-256:** `946e7475d41a731bbd69799c58fe8f4b664e0165e62efc0d9a1d5685ba3074c1`  
**Audit Status:** **IMPLEMENTED AND VERIFIED IN STAGING (`518/518` Emulator Assertions + `365/365` Live Staging Probe Assertions PASSED)**

---

## 1. Collection-by-Collection Access Matrix (Post-Step 8B Deployed Rules)

| Collection | Read Rules | Create Rules | Update Rules | Delete Rules | Admin-SDK Bypass? | Post-Remediation Finding |
|---|---|---|---|---|---|---|
| `remitBills/{billId}` | `canReadBillingData(resource.data)` | `false` (`L828`) | `false` (`L828`) | `false` (`L828`) | Yes (Server Admin SDK only) | **PASS (`P0-RULE-01` REMEDIATED):** 100% Zero-Client-Write enforced. All creation, payment allocation, and voiding run through server Admin SDK (`server.ts`). |
| `billItems/{itemId}` | `canReadBillingData(resource.data)` | `false` (`L833`) | `false` (`L833`) | `false` (`L833`) | Yes (Server Admin SDK only) | **PASS (`P0-RULE-01` REMEDIATED):** 100% Zero-Client-Write enforced. |
| `studentFees/{feeId}` | `canReadBillingData(resource.data)` | `false` (`L838`) | `false` (`L838`) | `false` (`L838`) | Yes (Server Admin SDK only) | **PASS (`P0-RULE-01` REMEDIATED):** 100% Zero-Client-Write enforced. Direct client fabrication of `PAID` status or balance alterations is impossible. |
| `transactions/{txId}` | `canReadBillingData(resource.data)` | `false` (`L843`) | `false` (`L843`) | `false` (`L843`) | Yes (Server Admin SDK only) | **PASS (`P0-RULE-01` REMEDIATED):** 100% Zero-Client-Write enforced. Legacy `isPrimaryAdmin()` client update window removed. |
| `cash_ledger/{entryId}` | `isAdmin()` | `false` (`L848`) | `false` (`L848`) | `false` (`L848`) | Yes (Server Admin SDK only) | **PASS (`P0-RULE-01` REMEDIATED):** 100% Zero-Client-Write enforced. All cash ledger saves, edits, and cancellations require server-side Primary Admin OTP + server validation. |
| `refund_records/{refundId}` | `isAdmin()` | `false` (`L853`) | `false` (`L853`) | `false` (`L853`) | Yes (Server Admin SDK only) | **PASS (`P0-RULE-01` REMEDIATED):** 100% Zero-Client-Write enforced. All refunds execute through `POST /api/fees/refunds/execute`. |
| `student_advances/{advanceId}` | `canReadBillingData(resource.data)` | `false` (`L858`) | `false` (`L858`) | `false` (`L858`) | Yes (Server Admin SDK only) | **PASS (`P0-RULE-01` REMEDIATED):** 100% Zero-Client-Write enforced. Advance balance creation and consumption are strictly server-controlled. |
| `student_advance_ledger/{entryId}` | `canReadBillingData(resource.data)` | `false` (`L863`) | `false` (`L863`) | `false` (`L863`) | Yes (Server Admin SDK only) | **PASS (`P0-RULE-01` REMEDIATED):** 100% Zero-Client-Write enforced. |
| `daily_cash_closings/{closingId}` | `isAdmin()` | `false` (`L868`) | `false` (`L868`) | `false` (`L868`) | Yes (Server Admin SDK only) | **PASS (`P0-RULE-01` REMEDIATED):** 100% Zero-Client-Write enforced. Closed via `POST /api/fees/daily-closing/submit` with server-derived expected cash and variance OTP gates. |
| `fee_structure_versions/{versionId}` | `isSignedIn()` | `false` | `false` | `false` | Yes (Server Admin SDK only) | **PASS (`P0-RULE-01` & `P2-API-07` REMEDIATED):** Client cannot write directly; server enforces Primary Approval Token. |
| `fee_override_history/{historyId}` | `isAdmin()` | `false` (`L880`) | `false` (`L880`) | `false` (`L880`) | Yes (Server Admin SDK only) | **PASS (`P0-RULE-01` REMEDIATED):** 100% Zero-Client-Write enforced. |
| `fee_payment_excess_requests/{requestId}` | `isAdmin()` | `false` (`L885`) | `false` (`L885`) | `false` (`L885`) | Yes (Server Admin SDK only) | **PASS (`P0-RULE-01` REMEDIATED):** 100% Zero-Client-Write enforced. |
| `payment_intents/{intentId}` | `canReadBillingData(resource.data)` | `false` (`L890`) | `false` (`L890`) | `false` (`L890`) | Yes (Server Admin SDK only) | **PASS (`P0-RULE-01` REMEDIATED):** 100% Zero-Client-Write enforced. |
| `payment_events/{eventId}` | `isAdmin()` | `false` (`L895`) | `false` (`L895`) | `false` (`L895`) | Yes (Server Admin SDK only) | **PASS (`P0-RULE-01` REMEDIATED):** 100% Zero-Client-Write enforced. |
| `ledger_entries/{entryId}` | `canReadBillingData(resource.data)` | `false` (`L900`) | `false` (`L900`) | `false` (`L900`) | Yes (Server Admin SDK only) | **PASS (`P0-RULE-01` REMEDIATED):** 100% Zero-Client-Write enforced. |
| `fee_ledger_migrations/{migrationId}` | `isAdmin()` | `false` (`L905`) | `false` (`L905`) | `false` (`L905`) | Yes (Server Admin SDK only) | **PASS (`P0-RULE-01` REMEDIATED):** 100% Zero-Client-Write enforced. |
| `settlement_locks/{lockId}` | `isAdmin()` | `false` (`L910`) | `false` (`L910`) | `false` (`L910`) | Yes (Server Admin SDK only) | **PASS (`P0-RULE-01` REMEDIATED):** 100% Zero-Client-Write enforced. |
| `outbox_events/{eventId}` | `isAdmin()` | `false` (`L915`) | `false` (`L915`) | `false` (`L915`) | Yes (Server Admin SDK only) | **PASS (`P0-RULE-01` REMEDIATED):** 100% Zero-Client-Write enforced. |
| `primary_approval_otps/{otpId}` | `false` | `false` | `false` | `false` | Yes (Server Admin SDK only) | **PASS:** Client has zero read/write access to OTP hashes. |
| `primary_approval_sessions/{sessionId}` | `false` | `false` | `false` | `false` | Yes (Server Admin SDK only) | **PASS:** Client has zero read/write access to approval sessions. |
| `primary_approval_audit_logs/{logId}` | `isPrimaryAdmin()` | `false` | `false` | `false` | Yes (Server Admin SDK only) | **PASS:** Append-only via Server Admin SDK; read-only for Primary Admin. |
| `document_sequences/{seqId}` | `isAdmin()` | `isAdmin() && isNonFinancialDocumentSequenceId(seqId)` | `isAdmin() && isNonFinancialDocumentSequenceId(seqId)` | `false` | Yes (Server Admin SDK for financial sequences) | **PASS (`P2-RULE-09` REMEDIATED):** Explicit non-financial sequence ID whitelist (`certificate`, `id_card`, `admit_card`, `transfer_certificate`, `character_certificate`, `bonafide_certificate`). Financial sequence IDs (`receipt`, `remit_bill`, `refund`, `cash_ledger`, `voucher`, `daily_closing`) are strictly denied (`PERMISSION_DENIED`) to Client SDK. |
| `settings/{docId}` | `true` (except `primary_approval_security`) | `isAdmin() && !(docId in ['primary_approval_security', 'fee_structure', 'fee_policy', 'fee_control_policy'])` | `isAdmin() && !(docId in ['primary_approval_security', 'fee_structure', 'fee_policy', 'fee_control_policy'])` | `isAdmin() && !(docId in ['primary_approval_security', 'fee_structure', 'fee_policy', 'fee_control_policy'])` | Yes (`primary_approval_security`, `fee_structure`, `fee_policy`, `fee_control_policy` via Server Admin SDK) | **PASS (`P0-RULE-01` REMEDIATED):** Financial settings docs (`fee_structure`, `fee_policy`, `fee_control_policy`) and `primary_approval_security` are completely locked against direct client writes. |
| `audit_logs/{logId}` | `isAdmin()` | `isAdmin() && isNonFinancialAuditLog(request.resource.data)` | `false` | `false` | Yes (Financial audit logs written by Server Admin SDK) | **PASS (`P0-RULE-01` REMEDIATED):** Client-SDK `audit_logs` creates are restricted to non-financial actions/modules (`isNonFinancialAuditLog`), and updates/deletes are unconditionally `false`. |
| `student_physical_registers/{studentId}` | `canReadBillingData(resource.data)` | `isAdmin()` | `isAdmin()` | `false` | Yes | **PASS (Step 8A + Step 8B VERIFIED):** Preserved for non-monetary physical register metadata while authoritative financial event posting status transitions occur exclusively via `POST /api/fees/physical-register/posting-status`. |

---

## 2. Step 8B & Step 9 Verification Evidence

1. **Local Firestore Rules Emulator Verification (`tests/fee/test_phase10_step8b_firestore_rules.ts`):**
   - **Result:** `8/8 groups PASSED (518/518 assertions, 0 FAILED)`
   - Verified `PERMISSION_DENIED` on `create`, `update`, and `delete` across all 22 locked financial collections for `primary_admin`, `secondary_admin`, `teacher`, `student`, `parent`, and `unauthenticated`.
   - Verified `PERMISSION_DENIED` on `settings/fee_structure`, `settings/fee_policy`, `settings/fee_control_policy`, and `settings/primary_approval_security` for all client roles.
   - Verified `PERMISSION_DENIED` on financial `document_sequences` (`receipt_2083`, `remit_bill_2083`, `refund_2083`, `cash_ledger_2083`) and `ALLOW` on whitelisted non-financial `document_sequences` (`certificate_2083`, `id_card_2083`, `admit_card_2083`, `transfer_certificate_2083`, `character_certificate_2083`, `bonafide_certificate_2083`).
   - Verified `PERMISSION_DENIED` on forged financial `audit_logs` and `ALLOW` on non-financial `audit_logs` for admins.
2. **Live Staging Rules Probes (`tests/fee/test_phase10_step8b_live_staging_probes.ts`):**
   - **Result:** `8/8 groups PASSED (365/365 assertions, 0 FAILED)` against `shikshantar-academy-staging` (`(default)` database), with 100% cleanup of all 57 synthetic probe documents.
3. **Consolidated Phase 10 Regression (`tests/fee/test_phase10_security_remediation.ts`):**
   - **Result:** `P10-T01` and `P10-T16` passed (`16/16 PASSED` overall).
