# DEFECT-FIN-01 — APPROVAL TOKEN BINDING AND CLOSED-DAY ENFORCEMENT REMEDIATION REPORT

- **Audit & Remediation Date:** 2026-12-08
- **Target Environment:** `shikshantar-academy-staging` (`(default)` Firestore database)
- **Production Impact:** `0` production writes (`project-4b410c97-a152-49e7-940` untouched)
- **Pre-Change Backup Location:** `/backups/phase_8_9_final_remediation_backup/`
- **Final Defect Status:** **FULLY REMEDIATED & INDEPENDENTLY VERIFIED**

---

## 1. Root Cause Analysis

Prior to this final remediation:
1. **Incomplete Server Closed-Day Status Recognition (`/server.ts`):**
   - `/api/fees/cancellations/execute` (`line 14177`) and `/api/fees/cash-ledger/save` (`line 14566`) checked `String(cSnap.data()?.status || '').toUpperCase() === 'CLOSED'`, missing documents written with `status: 'LOCKED'` or `isLocked: true` by `submitDailyCashClosing`.
2. **Incomplete 5-Tuple Binding in Client Transaction (`/src/lib/cashPaymentEngine.ts`):**
   - `executeCashFeePayment` verified `status === 'APPROVED'`, `tokenExpiresAtMs`, `tokenHash`, and `studentId` when `isDayClosed` was true, but did not validate `operationType`, exact `amount`, `targetId`, or canonical SHA-256 `payloadHash` inside the Firestore transaction, nor did it accept `businessDateBS` / `dateBS` to block backdated payment attempts onto historical closed/locked BS dates.
3. **Missing Dedicated Server Closed-Day / Backdated Override Endpoint (`/server.ts`):**
   - While `/api/fees/approvals/consume`, `/api/fees/refunds/execute`, `/api/fees/cancellations/execute`, and `/api/fees/concessions/apply` enforced 5-tuple binding on the server, there was no server-enforced closed-day/backdated payment verification endpoint (`POST /api/fees/payments/verify-closed-day-override`) and `/api/fees/cash-ledger/save` did not support atomic bound approval token consumption on closed/locked dates.

---

## 2. Implemented Corrections

### 2.1 Canonical 5-Tuple Cryptographic Binding (`/api/_lib/feeGovernanceCrypto.ts`)
- **Lines 224–323 (`validateBoundApprovalConsumption`):**
  - Recognizes both `EXECUTED` and `CONSUMED` statuses (as well as `consumedAtMs` and `consumedAtIso`) as single-use consumed states, returning `ALREADY_CONSUMED`.
  - Enforces constant-time token hash comparison via `crypto.timingSafeEqual`.
  - Enforces strict 5-tuple parameter binding:
    1. `operationType` (`OPERATION_MISMATCH`)
    2. `studentId` (`STUDENT_MISMATCH`)
    3. Exact whole-integer NPR `amount` (`AMOUNT_MISMATCH`)
    4. `targetId` (`TARGET_MISMATCH`)
    5. Canonical SHA-256 `payloadHash` (`PAYLOAD_TAMPERED`) — verifying both the caller's computed hash and the stored record's canonical hash over `{ operationType, studentId, amount, targetId, extra }`.

### 2.2 Server-Side Closed-Day & Backdated Enforcement (`/server.ts`)
- **Lines 12561–12583 (`isServerDailyClosingLocked` & `canonicalizeServerBSDateYMD`):**
  - Recognizes `status === 'CLOSED'`, `status === 'LOCKED'`, and `isLocked === true` across both `YYYY-MM-DD` and human-readable BS date strings (e.g., `15 Mangsir 2083` -> `2083-08-15`).
- **Lines 13277–13460 (`POST /api/fees/payments/verify-closed-day-override`):**
  - Checks `daily_cash_closings` inside `db.runTransaction` for the payment's BS date.
  - Rejects any closed-day or backdated payment without a valid token (`HTTP 403 DAILY_CASH_CLOSED`).
  - Validates the 5-tuple bound approval token (`DAILY_CASH_REOPEN_OVERRIDE`, `POST_CLOSING_PAYMENT`, or `BACKDATED_MUTATION`) via `validateBoundApprovalConsumption` and atomically marks the token `CONSUMED` inside the transaction.
- **Lines 14545–14666 (`POST /api/fees/cash-ledger/save`) & Lines 14170–14178 (`POST /api/fees/cancellations/execute`):**
  - Enforces `isServerDailyClosingLocked` inside `db.runTransaction`.
  - Rejects closed-day or backdated cash-ledger postings (`HTTP 403 DAILY_CASH_CLOSED`) unless a 5-tuple bound Primary Admin approval token is atomically verified and consumed in the same transaction.

### 2.3 Client-Side Atomic Transaction Hardening (`/src/lib/cashPaymentEngine.ts`)
- **Lines 345–371 & 405–415:**
  - Added `businessDateBS` / `dateBS` normalization via `canonicalizeBSDateToYMD` so backdated payment attempts onto closed/locked BS dates are caught inside `runTransaction`.
- **Lines 537–613:**
  - Moved the closed-day approval check after the transactional read phase and `calculatePaymentBreakdown` calculation so `breakdown.amountApplied` is authoritatively known.
  - Enforces full 5-tuple verification (`operationType`, `studentId`, `amount`, `targetId`, and canonical SHA-256 `payloadHash` via `computeApprovalPayloadHash`) before atomically transitioning the approval request to `status: 'CONSUMED'` (`lines 910–920`).
