# SHIKSHANTAR ACADEMY ERP — PHASE 10
# PRIORITIZED REMEDIATION ROADMAP & POST-REMEDIATION REGRESSION PLAN

**Status:** **AWAITING EXPLICIT OWNER APPROVAL (0 code or rule changes made during Phase 10 assessment)**  
**Constraint:** All future remediation work must execute strictly in `shikshantar-academy-staging` with zero production touches.

---

## 1. Prioritized Remediation Roadmap (Dependency Order)

### Phase 10-A: P0 Critical — Eliminate Direct Client-SDK Financial Write Bypasses (`P0-RULE-01`, `P1-FIN-02`, `P1-FIN-03`, `P1-FIN-04`)

Because `/firestore.rules` cannot verify cryptographic approval tokens or multi-document accounting invariants by itself, all remaining client-side financial transaction writers must be routed through server-authoritative `/api/fees/*` endpoints using the Firebase Admin SDK, after which direct client-SDK write rules in `/firestore.rules` can be locked down.

1. **Step 1 — Server-Authoritative Daily Cash Closing Endpoint (`P1-FIN-02` & `P0-RULE-01`):**
   - **Action:** Add `POST /api/fees/daily-closing/submit` in `/server.ts`.
   - **Logic:**
     - Authenticate caller via `requireAdminAuth`.
     - Inside a Firestore transaction, check if `daily_cash_closings/{dateBS}` is already `CLOSED` or `LOCKED` (reject if already closed).
     - Recompute `openingBalance`, `totalFeeCollections`, `totalOtherIncome`, `totalCashRefunds`, `totalOtherExpenses`, `expectedClosingCash`, and `variance = actualPhysicalCash - expectedClosingCash` directly from server Firestore records.
     - If `variance !== 0` and caller is not Primary Admin (or whenever policy requires approval), require and atomically consume a bound `DAILY_CASH_VARIANCE` approval token via `validateBoundApprovalConsumption`.
     - Write `daily_cash_closings/{dateBS}` (`status: 'CLOSED', isLocked: true`) and append immutable records to `ledger_audit_logs` and `audit_logs`.
   - **Client Update:** Update `submitDailyCashClosing` in `/src/lib/dailyCashClosingEngine.ts` and `DailyCashClosingTab.tsx` to call `POST /api/fees/daily-closing/submit` instead of client-side `setDoc`.
   - **Firestore Rule Hardening (`/firestore.rules:896–899`):**
     ```javascript
     match /daily_cash_closings/{dateId} {
       allow read: if isAdmin();
       allow create, update, delete: if false;
     }
     ```

2. **Step 2 — Server-Authoritative Cash Fee Payment Endpoint (`P1-FIN-03`, `P1-FIN-04`, `P0-RULE-01`):**
   - **Action:** Add `POST /api/fees/payments/execute-cash` in `/server.ts` and route `executeCashFeePayment` (`/src/lib/cashPaymentEngine.ts`) through it when running in the browser.
   - **Logic:**
     - Enforces whole-NPR cash-only validation, idempotency check, receipt collision check, bill ownership & remaining balance check, student advance consumption/creation, counter change return (`refund_records` when `excessDecision === 'RETURN'`), closed-day check against `daily_cash_closings/{dateBS}`, and atomic consumption of `CLOSED_DAY_EDIT` token in `fee_approval_requests/{reqId}` via the Admin SDK.
     - Wire `SimpleStudentLedgerTab.tsx` and `RemitBillsGeneratorTab.tsx` to pass `primaryApprovalRequestId` and `primaryApprovalToken` when a closed-day override is approved.
   - **Why This Solves 3 Findings at Once:**
     - Fixes `P1-FIN-03` (Admin SDK can atomically update `fee_approval_requests/{reqId}` while `/firestore.rules` keeps `allow update: if false`).
     - Fixes `P1-FIN-04` (Admin SDK can record counter change returns in `refund_records` for Secondary Admin cashiers while `/firestore.rules` blocks unapproved client creates).
     - Enables locking down `/firestore.rules` (`P0-RULE-01`) so Secondary Admins cannot directly create `student_advances`, `transactions`, or `cash_ledger` entries or mark `remitBills`/`studentFees` paid from browser DevTools.

---

### Phase 10-B: P1 High — Close Backend Cash Ledger Approval & Closed-Day Gaps (`P1-API-05`, `P1-API-06`)

3. **Step 3 — Enforce `pettyCashReviewThreshold` on Open Business Days in `POST /api/fees/cash-ledger/save` (`P1-API-05`):**
   - **Location:** `/server.ts:14790–14830`.
   - **Logic:** Inside the Firestore transaction, read `settings/fee_control_policy` (`pettyCashReviewThreshold`, default `5000`). When `entryType === 'Expense'`, `amount > pettyCashReviewThreshold`, and `!isClosedDay`:
     - If `adminUser.adminTier !== 'primary'`, require and atomically consume a bound `PETTY_CASH_ABOVE_THRESHOLD` approval token via `validateBoundApprovalConsumption`.

4. **Step 4 — Enforce Closed-Day Lock (`daily_cash_closings`) & Petty Cash Threshold on `POST /api/fees/cash-ledger/update` and `POST /api/fees/cash-ledger/cancel` (`P1-API-06`):**
   - **Location:** `/server.ts:14920–15117`.
   - **Logic:**
     - Inside both transactions, inspect `daily_cash_closings` for the existing entry's BS date (and the updated target BS date in `/update`).
     - If either date is `CLOSED` or `LOCKED` (`isLocked === true`), require and atomically consume a bound `CLOSED_DAY_EDIT` approval token via `validateBoundApprovalConsumption`.
     - In `/api/fees/cash-ledger/update`, if the updated entry is an `Expense` exceeding `pettyCashReviewThreshold` and the caller is a Secondary Admin, require a bound `PETTY_CASH_ABOVE_THRESHOLD` approval token.

---

### Phase 10-C: P2 Medium & P3 Low — Fee Structure Publishing, Refund Date Guard, Rules & CORS Hardening (`P2-API-07`, `P2-API-08`, `P2-RULE-09`, `P3-INFRA-10`)

5. **Step 5 — Enforce Primary Admin / Bound Token on `POST /api/fees/structure-versions/publish` (`P2-API-07`):**
   - **Location:** `/server.ts:13507–13679`.
   - **Logic:** Require `adminUser.adminTier === 'primary'` OR atomic consumption of a bound `FEE_STRUCTURE_CHANGE` approval token via `validateBoundApprovalConsumption`.

6. **Step 6 — Check Closed-Day Status on `dateBS` in `POST /api/fees/refunds/execute` (`P2-API-08`):**
   - **Location:** `/server.ts:14226–14275`.
   - **Logic:** Check `daily_cash_closings/{dateBS}` inside the transaction; if `dateBS` is already closed/locked, require the refund outflow to be posted on an open business date (or require explicit closed-day override authorization).

7. **Step 7 — Explicit `backup_restore_rehearsals` Read Rule & Legacy Reversal Engine Cleanup (`P2-RULE-09`):**
   - **Location:** `/firestore.rules:921`, `/src/lib/paymentRefundEngine.ts`, `/src/lib/paymentCancellationEngine.ts`.
   - **Logic:** Add `match /backup_restore_rehearsals/{auditId} { allow read: if isAdmin(); allow create, update, delete: if false; }` to `/firestore.rules` and remove deprecated direct client-SDK write paths in `paymentRefundEngine.ts` and `paymentCancellationEngine.ts`.

8. **Step 8 — Tighten `.run.app` / `.vercel.app` Origin Matching in `isAllowedOriginUrl` (`P3-INFRA-10`):**
   - **Location:** `/api/_lib/auth.ts:268–286`.
   - **Logic:** Restrict `.run.app` matching to `ais-dev-*.run.app` and `ais-pre-*.run.app` (plus explicit `ALLOWED_ORIGINS` env entries).

---

## 2. Post-Remediation Regression Test Plan

Upon owner approval to execute the remediation roadmap, the following automated test suites must be executed and verified (`100% PASS`) before completion:

1. **New Phase 10 Attack-Resistance Verification Suite (`tests/fee/test_phase10_security_remediation.ts`):**
   - Test 1: Secondary Admin direct client-SDK write attempts to `daily_cash_closings`, `student_advances`, `transactions`, `cash_ledger`, and `remitBills` payment state are rejected by `firestore.rules`.
   - Test 2: `POST /api/fees/daily-closing/submit` rejects non-zero variance from Secondary Admin without a valid `DAILY_CASH_VARIANCE` token and atomically consumes the token when valid.
   - Test 3: `POST /api/fees/payments/execute-cash` succeeds for closed-day override with a valid `CLOSED_DAY_EDIT` token and succeeds for Secondary Admin counter change return (`excessDecision === 'RETURN'`).
   - Test 4: `POST /api/fees/cash-ledger/save` rejects open-day Secondary Admin `Expense` above `pettyCashReviewThreshold` (`403`) without a `PETTY_CASH_ABOVE_THRESHOLD` token and succeeds (`201`) with a valid token.
   - Test 5: `POST /api/fees/cash-ledger/update` and `/cancel` reject Secondary Admin mutations on a `CLOSED`/`LOCKED` date (`403`) without a `CLOSED_DAY_EDIT` token.
   - Test 6: `POST /api/fees/structure-versions/publish` rejects unapproved Secondary Admin calls (`403`).
   - Test 7: `POST /api/fees/refunds/execute` blocks posting a refund cash outflow onto a historical closed `dateBS` without override.
2. **Existing Phase 2, 5, 6, 7, 8, and 9 Regression Suites (52 tests):**
   - `tests/fee/test_phase8_9_final_remediation.ts` (`13/13`)
   - `tests/fee/test_phase2_payment_invariants.ts` (`14/14`)
   - `tests/fee/test_phase8_9_security.ts` (`6/6`)
   - `tests/fee/test_phase5_6_7_audit.ts` (`19/19`)
3. **Build & Type Check:**
   - `compile_applet` (`0` errors) and `lint_applet` (`0` errors).
