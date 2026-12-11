# SHIKSHANTAR ACADEMY ERP — PHASE 10
# COMPREHENSIVE FEE MANAGEMENT SECURITY ASSESSMENT & ATTACK-RESISTANCE REPORT

**Assessment Date:** `2026-12-08T18:52:59Z`  
**Target Environment:** `shikshantar-academy-staging` (`(default)` database) — Strict Read-Only Assessment  
**Production Environment Status:** `project-4b410c97-a152-49e7-940` (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) — **0 reads, 0 writes, 0 configuration changes**  
**Code / Rule / Database Mutations Performed During Phase 10:** **0 (Strictly Read-Only)**

---

## 1. Executive Summary

An evidence-based application security assessment, Firebase security rules audit, backend API attack-resistance audit, and 20-scenario financial penetration evaluation were conducted against the Shikshantar Academy ERP Fee Management System following Phase 8 and Phase 9 acceptance.

### Overall Security Posture Summary

1. **Strong Server-Side Cryptographic & Phase 8/9 Baseline Controls (VERIFIED PASS):**
   - **Firebase ID Token & Staging Isolation (`api/_lib/auth.ts`, `server.ts`):** Backend endpoints validate RS256 token format, enforce `checkRevoked=true`, reject production tokens (`aud`/`iss` mismatch against `shikshantar-academy-staging`), block disabled/deleted/revoked profiles (`isUserProfileInactive`), and verify active device session seals.
   - **Turnstile Replay & Fallback Hardening (`DEFECT-AUTH-01`):** `verifyTurnstileToken` (`api/_lib/auth.ts:613–619`) unconditionally blocks `'shikshantar-auto-verified'` (`400`) and enforces single-use token replay tracking in `used_turnstile_tokens`.
   - **Primary Admin Approval PIN & 5-Binding Single-Use Approval Tokens (`DEFECT-FIN-01`):** Primary Admin approval PINs are hashed with salted `crypto.scryptSync` (`N=16384, r=8, p=1, keylen=64`) inside `settings/primary_approval_security` (completely unreadable and unwritable by any client via `firestore.rules:543,557`), verified using `crypto.timingSafeEqual`, and protected by a 5-attempt / 15-minute brute-force lockout (`server.ts:13882–13965`). Approval tokens enforce 5 strict bindings (`operationType`, `studentId`, integer `amount`, `targetId`, canonical SHA-256 `payloadHash`), 15-minute expiry, constant-time hash comparison, and atomic single-use Firestore transaction consumption.
   - **Student/Parent IDOR Protection:** `GET /api/student/fee-ledger` (`server.ts:15465–15646`) enforces own-UID or mutually verified `familyId` sibling checks (`403` on cross-student access).
   - **Backup & Restore Rehearsal Integrity (`DEFECT-BKP-01`):** `verifyAndSimulateStagingRestore` (`src/lib/backupExportEngine.ts:1470–1595`) verifies SHA-256 checksums, 14-tab completeness, 0 leaked secrets, and academic-year consistency across all 13 row-bearing datasets; `POST /api/fees/backup/restore-rehearsal-audit` (`server.ts:16362–16580`) blocks secret-bearing payloads (`400 SENSITIVE_PAYLOAD_REJECTED`) and writes durable idempotent audit records.
   - **CSV / Google Sheets / Excel Formula Injection Protection:** `escapeCsvCell`, `sanitizeSheetCellValue`, and `sanitizeExcelCellValue` (`src/lib/backupExportEngine.ts:505–569, 1138`) prefix formula-triggering characters (`=`, `+`, `-`, `@`, `\t`, `\r`) with `'`.

2. **Newly Identified Phase 10 Security Findings (10 Findings: 1 Critical/P0, 5 High/P1, 3 Medium/P2, 1 Low/P3):**
   - While backend approval-token endpoints and non-admin boundaries (`student`, `teacher`, unauthenticated users) are tightly enforced, **an authenticated Secondary Admin (`role: 'admin', adminTier: 'secondary'`) can bypass several financial controls either via direct Firebase Client SDK writes permitted by `/firestore.rules` or via missing server-side guards on specific secondary endpoints.**

| Finding ID | Severity | Priority | Title | Primary Location |
| :--- | :--- | :--- | :--- | :--- |
| **`P0-RULE-01`** | **Critical** | **P0** | Permissive Direct Client-Side Firestore Write Rules Allow Secondary Admin to Reopen Closed Days, Mark Bills Paid Without Cash, or Mint Student Advances via Client SDK | `/firestore.rules:820–900` |
| **`P1-FIN-02`** | **High** | **P1** | `submitDailyCashClosing` Writes Directly From Client SDK Without Server-Side Verification or Atomic Consumption of `DAILY_CASH_VARIANCE` Approval Token | `/src/lib/dailyCashClosingEngine.ts:195–250`, `/firestore.rules:896–899` |
| **`P1-FIN-03`** | **High** | **P1** | Client-Side Closed-Day Cash Payment Override Fails on `fee_approval_requests` Rule Denial (`allow update: if false`) & Lacks UI Token Wiring | `/src/lib/cashPaymentEngine.ts:913–923`, `/firestore.rules:912–915`, `SimpleStudentLedgerTab.tsx:1434`, `RemitBillsGeneratorTab.tsx:1603` |
| **`P1-FIN-04`** | **High** | **P1** | Counter Excess-Cash Return (`excessDecision === 'RETURN'`) Fails for Secondary Admin Because `firestore.rules` Restricts `refund_records` Create to `isPrimaryAdmin()` | `/src/lib/cashPaymentEngine.ts:864–885`, `/firestore.rules:882–887` |
| **`P1-API-05`** | **High** | **P1** | `POST /api/fees/cash-ledger/save` Does Not Enforce `pettyCashReviewThreshold` Approval Token on Open Business Days | `/server.ts:14749–14870` |
| **`P1-API-06`** | **High** | **P1** | `POST /api/fees/cash-ledger/update` and `POST /api/fees/cash-ledger/cancel` Do Not Enforce Closed-Day Lock (`daily_cash_closings`) or Petty Cash Threshold | `/server.ts:14920–15117` |
| **`P2-API-07`** | **Medium** | **P2** | `POST /api/fees/structure-versions/publish` Allows Secondary Admin to Publish Fee Structure & Overwrite `settings/fee_structure` Without Verified Primary Admin Token | `/server.ts:13507–13679` |
| **`P2-API-08`** | **Medium** | **P2** | `POST /api/fees/refunds/execute` Allows Posting Refund Cash Outflow Onto Historical Closed `dateBS` Without Closed-Day Lock Check | `/server.ts:14226–14275` |
| **`P2-RULE-09`** | **Medium** | **P2** | Missing Explicit `backup_restore_rehearsals` Read Rule in `/firestore.rules` & Legacy Client-Side Refund/Cancellation Functions Retained in `src/lib/` | `/firestore.rules:917–931`, `/src/lib/paymentRefundEngine.ts`, `/src/lib/paymentCancellationEngine.ts` |
| **`P3-INFRA-10`** | **Low** | **P3** | Broad `.run.app` and `.vercel.app` Suffix Matching in `isAllowedOriginUrl` CORS Helper | `/api/_lib/auth.ts:268–286` |

---

## 2. Assessment Methodology & Scope

1. **Static Code & Rule Inspection:**
   - Complete line-by-line review of `/firestore.rules` (`lines 1–1004`).
   - Full inspection of authentication, token verification, session seals, and rate limiting in `/api/_lib/auth.ts` (`lines 1–660`) and `/server.ts` (`lines 1–2285`).
   - Full inspection of cryptographic PIN & approval token binding/consumption in `/api/_lib/feeGovernanceCrypto.ts` (`lines 1–337`).
   - Full inspection of all fee management backend endpoints in `/server.ts` (`lines 12560–16620`).
   - Full inspection of client-side financial engines in `/src/lib/cashPaymentEngine.ts`, `/src/lib/dailyCashClosingEngine.ts`, `/src/lib/feePolicyEngine.ts`, `/src/lib/paymentRefundEngine.ts`, `/src/lib/paymentCancellationEngine.ts`, and `/src/lib/backupExportEngine.ts`.
   - Full inspection of UI workflows in `/src/components/fee_management/`.
2. **Empirical Non-Destructive Attack Probes (`2026-12-08T18:52:59Z`):**
   - Executed isolated in-memory Express route probes against `/server.ts` handlers with forged tokens, inactive admin profiles, teacher tokens, cross-student IDOR requests, and Secondary Admin tokens attempting policy mutations, open-day high-value petty cash expenses, closed-day cash ledger edits/cancellations, and fee structure publishing.
   - Executed Phase 8/9 remediation and regression test suites (`13/13` remediation tests and `39/39` regression tests passing).
   - Executed `npm audit --json` (`0` vulnerable packages), `compile_applet` (`Build succeeded`), and `lint_applet` (`0` TypeScript errors).

---

## 3. Detailed Security Findings

### Finding `P0-RULE-01` — Permissive Direct Client-Side Firestore Write Rules for Secondary Admins
- **Severity:** **Critical (P0)**
- **Affected File:** `/firestore.rules` (`lines 820–900`)
- **Description & Attack Path:**
  While the UI guides Secondary Admins through approval workflows, `/firestore.rules` grants broad `isAdmin()` (`role == 'admin'`, which includes both Primary and Secondary Admins) direct client-SDK write access to core financial collections:
  1. **`daily_cash_closings/{dateId}` (`lines 896–899`):**
     ```javascript
     match /daily_cash_closings/{dateId} {
       allow read, create, update: if isAdmin();
       allow delete: if false;
     }
     ```
     An authenticated Secondary Admin can open browser DevTools and call `updateDoc(doc(db, 'daily_cash_closings', '2083-01-15'), { status: 'OPEN', isLocked: false })` to unlock a closed business day without Primary Admin approval, or alter `actualPhysicalCash` and `variance: 0`.
  2. **`remitBills/{billId}` (`lines 823–829`) & `studentFees/{feeId}` (`lines 842–847`):**
     `allow update: if isAdmin()` checks only that `amount` and `paidAmount` are non-negative numbers (`paidAmount <= amount`) and that `paidAmount` does not decrease unless `isPrimaryAdmin()`. A Secondary Admin can directly update a bill's `paidAmount = amount` and `status = 'paid'` via the Firebase Client SDK without recording any cash receipt in `transactions` or `cash_ledger`.
  3. **`student_advances/{advanceId}` (`line 872`):**
     `allow create: if isAdmin()` permits a Secondary Admin to directly create a synthetic `student_advances` document with an arbitrary `remainingAmount` (e.g., `NPR 50,000`) via the client SDK without a backing cash payment, and then apply that advance to clear student bills.
  4. **`transactions/{txId}` (`line 853`) & `cash_ledger/{entryId}` (`lines 861–865`):**
     `allow create: if isAdmin()` does not check `!exists(/databases/$(database)/documents/daily_cash_closings/$(request.resource.data.dateBS))` or closed status in `firestore.rules`, meaning direct client-SDK creation on a closed day is not blocked at the Firestore rule layer.
- **Recommended Fix:**
  Migrate remaining client-side financial mutations (`executeCashFeePayment`, `submitDailyCashClosing`, bill generation) to server-authoritative `/api/fees/*` endpoints or restrict direct client writes in `firestore.rules` on `daily_cash_closings`, `student_advances`, `transactions`, `cash_ledger`, `remitBills`, and `studentFees` so Secondary Admins cannot mutate payment state or daily closing locks directly from the browser SDK.

---

### Finding `P1-FIN-02` — Unverified Client-Side Variance Approval in `submitDailyCashClosing`
- **Severity:** **High (P1)**
- **Affected Files:** `/src/lib/dailyCashClosingEngine.ts` (`lines 195–250`), `/firestore.rules` (`lines 896–899`)
- **Description & Attack Path:**
  In `/src/lib/dailyCashClosingEngine.ts`:
  ```ts
  if (computation.variance !== 0) {
    if (!params.varianceNote || params.varianceNote.trim().length < 5) {
      throw new Error('A detailed explanation note is required when closing with a cash variance.');
    }
    if (!params.primaryApprovalRequestId) {
      throw new Error('Primary Admin approval is required to close daily cash with a shortage or excess variance.');
    }
  }
  ```
  `submitDailyCashClosing` writes directly to Firestore from the browser using `setDoc(doc(db, 'daily_cash_closings', docId), record)` (`line 245`). It never sends a `primaryApprovalToken` to the backend and never calls `validateBoundApprovalConsumption` for `DAILY_CASH_VARIANCE`. Consequently:
  1. Any non-empty string passed as `primaryApprovalRequestId` satisfies the client check.
  2. Even when a real `DAILY_CASH_VARIANCE` approval request was issued by the Primary Admin, its token is never atomically consumed in `fee_approval_requests`, allowing reuse or parameter tampering.
- **Recommended Fix:**
  Route daily cash closing submission through a trusted backend endpoint (`POST /api/fees/daily-closing/submit`) that recomputes `expectedClosingCash` and `variance` server-side from Firestore, requires and atomically consumes a bound `DAILY_CASH_VARIANCE` approval token via `validateBoundApprovalConsumption` whenever `variance !== 0`, and writes `daily_cash_closings/{dateBS}` via Admin SDK while setting `allow create, update: if false;` (or `isPrimaryAdmin()`) in `firestore.rules`.

---

### Finding `P1-FIN-03` — Client-Side Closed-Day Cash Payment Override Blocked by `firestore.rules` & Missing UI Token Wiring
- **Severity:** **High (P1)**
- **Affected Files:** `/src/lib/cashPaymentEngine.ts` (`lines 539–614`, `913–923`), `/firestore.rules` (`lines 912–915`), `/src/components/fee_management/SimpleStudentLedgerTab.tsx` (`lines 1434–1456`), `/src/components/fee_management/RemitBillsGeneratorTab.tsx` (`lines 1603–1629`)
- **Description & Evidence:**
  1. When `executeCashFeePayment` runs in the browser on a closed day with a valid `primaryApprovalRequestId` and `primaryApprovalToken`, line 915 attempts to consume the approval request inside the client-side Firestore transaction:
     ```ts
     transaction.update(approvalReqRef, {
       status: 'CONSUMED',
       consumedAt: nowIso,
       ...
     });
     ```
     However, `/firestore.rules` (`lines 912–915`) explicitly blocks all client updates to `fee_approval_requests`:
     ```javascript
     match /fee_approval_requests/{reqId} {
       allow read: if isAdmin();
       allow create, update, delete: if false;
     }
     ```
     Therefore, while server-side tests using the Firebase Admin SDK pass, any browser-initiated client transaction that attempts to update `fee_approval_requests/{reqId}` fails with `FirebaseError: Missing or insufficient permissions`.
  2. Additionally, neither `SimpleStudentLedgerTab.tsx` (`line 1434`) nor `RemitBillsGeneratorTab.tsx` (`line 1603`) currently passes `primaryApprovalRequestId` / `primaryApprovalToken` into `executeCashFeePayment`.
- **Recommended Fix:**
  Move `executeCashFeePayment` (or closed-day override payment execution) to a server-authoritative backend endpoint (`POST /api/fees/payments/execute-cash`) using the Admin SDK and wire the UI closed-day override modal to pass `primaryApprovalRequestId` and `primaryApprovalToken`.

---

### Finding `P1-FIN-04` — Counter Excess-Cash Return (`excessDecision === 'RETURN'`) Blocked for Secondary Admin by `refund_records` Rule
- **Severity:** **High (P1)**
- **Affected Files:** `/src/lib/cashPaymentEngine.ts` (`lines 864–885`), `/firestore.rules` (`lines 882–887`)
- **Description & Evidence:**
  When a payer hands over cash exceeding `netPayable` (e.g. tendering NPR 5,000 for an NPR 4,500 bill) and selects `excessDecision: 'RETURN'` (physical change returned at counter), `executeCashFeePayment` (`line 868`) writes a `refund_records/REF_${cleanReceipt}` document inside the client-side Firestore transaction.
  However, `/firestore.rules` (`lines 882–887`) states:
  ```javascript
  match /refund_records/{refundId} {
    allow read: if isAdmin();
    allow create: if isPrimaryAdmin()
      && request.resource.data.keys().hasAll(['studentId', 'amount', 'reason', 'dateBS'])
      ...
  }
  ```
  Because `allow create` requires `isPrimaryAdmin()`, any Secondary Admin cashier recording a cash payment where change is returned (`excessDecision === 'RETURN'`) receives `PERMISSION_DENIED` from Firestore.
- **Recommended Fix:**
  Execute cash fee payments through a server-side endpoint (`POST /api/fees/payments/execute-cash`) or distinguish counter change returns from post-payment refunds in `firestore.rules`.

---

### Finding `P1-API-05` — `POST /api/fees/cash-ledger/save` Does Not Enforce `pettyCashReviewThreshold` on Open Business Days
- **Severity:** **High (P1)**
- **Affected File:** `/server.ts` (`lines 14749–14870`)
- **Empirical Reproduction (`2026-12-08T18:52:59Z`):**
  - Probe: Secondary Admin sent `POST /api/fees/cash-ledger/save` with `{ type: 'Expense', amount: 25000, category: 'Supplies', date: '2083-01-20', academicYear: '2083' }` on an open day while `settings/fee_control_policy.pettyCashReviewThreshold` was `5000`.
  - Actual Response: `HTTP 201 Created` (`"secAdminPettyCashAboveThresholdOpenDay": 201`).
- **Root Cause:**
  In `/server.ts:14801`, `POST /api/fees/cash-ledger/save` only requires an approval token when `isClosedDay` is true (`if (isClosedDay) { ... }`). It never reads `settings/fee_control_policy.pettyCashReviewThreshold` when `entryType === 'Expense'` on an open day to require a bound `PETTY_CASH_ABOVE_THRESHOLD` approval token from Secondary Admins.
- **Recommended Fix:**
  In `POST /api/fees/cash-ledger/save`, load `settings/fee_control_policy` inside the transaction; when `entryType === 'Expense'`, `amount > pettyCashReviewThreshold`, and `adminUser.adminTier !== 'primary'` (or whenever policy requires token approval), enforce `validateBoundApprovalConsumption` with `expectedOperationType: 'PETTY_CASH_ABOVE_THRESHOLD'`.

---

### Finding `P1-API-06` — `POST /api/fees/cash-ledger/update` and `POST /api/fees/cash-ledger/cancel` Bypass Closed-Day Lock (`daily_cash_closings`) and Petty Cash Threshold
- **Severity:** **High (P1)**
- **Affected File:** `/server.ts` (`lines 14920–15117`)
- **Empirical Reproduction (`2026-12-08T18:52:59Z`):**
  - Probe 1: Secondary Admin sent `POST /api/fees/cash-ledger/update` for an existing expense entry (`CL_101`, date `2083-01-15`, where `daily_cash_closings/2083-01-15` is `CLOSED` and `isLocked: true`), changing `amount` from `500` to `50000` without any Primary Admin approval token.
    - Actual Response: `HTTP 200 OK` (`"secAdminUpdateClosedDayLedger": 200`).
  - Probe 2: Secondary Admin sent `POST /api/fees/cash-ledger/cancel` for `CL_101` on closed date `2083-01-15` without any Primary Admin approval token.
    - Actual Response: `HTTP 200 OK` (`"secAdminCancelClosedDayLedger": 200`).
- **Root Cause:**
  While both endpoints properly block mutations of fee-linked entries (`isFeePaymentLinkedCashEntry`), neither endpoint checks `daily_cash_closings` for the entry's existing date (or updated target date), and `/api/fees/cash-ledger/update` does not check `pettyCashReviewThreshold`.
- **Recommended Fix:**
  In both `POST /api/fees/cash-ledger/update` and `POST /api/fees/cash-ledger/cancel`, inspect `daily_cash_closings` for both the existing entry date and any new date; if either date is `CLOSED`/`LOCKED` (or if an updated expense exceeds `pettyCashReviewThreshold`), require and atomically consume a bound Primary Admin approval token.

---

### Finding `P2-API-07` — `POST /api/fees/structure-versions/publish` Allows Secondary Admin to Publish Fee Structure Without Primary Admin Approval
- **Severity:** **Medium (P2)**
- **Affected File:** `/server.ts` (`lines 13507–13679`)
- **Empirical Reproduction (`2026-12-08T18:52:59Z`):**
  - Probe: Secondary Admin sent `POST /api/fees/structure-versions/publish` with `{ academicYear: '2083', classes: { '10': { Tuition: 100 } }, changeReason: 'Tamper tuition' }`.
  - Actual Response: `HTTP 201 Created` (`"secAdminPublishFeeStructure": 201`), overwriting `settings/fee_structure` and creating `fee_structure_versions/2083_v1`.
- **Root Cause:**
  The endpoint only checks `requireAdminAuth` (which succeeds for Secondary Admins) and stores `body.approvalRequestId` as an unverified metadata string (`line 13618`). It does not require `adminUser.adminTier === 'primary'` or atomically consume a bound `FEE_STRUCTURE_CHANGE` approval token.
- **Recommended Fix:**
  Require either `adminUser.adminTier === 'primary'` or atomic consumption of a bound `FEE_STRUCTURE_CHANGE` approval token via `validateBoundApprovalConsumption` inside `POST /api/fees/structure-versions/publish`.

---

### Finding `P2-API-08` — `POST /api/fees/refunds/execute` Can Post Refund Outflow Onto a Historical Closed `dateBS`
- **Severity:** **Medium (P2)**
- **Affected File:** `/server.ts` (`lines 14226–14275`)
- **Description & Evidence:**
  In `POST /api/fees/refunds/execute` (`line 14226`):
  ```ts
  const dateBS = String(body.dateBS || targetTx.dateBS || targetTx.date || '');
  ```
  When `body.dateBS` is omitted (or set to the original transaction's historical date), the new `cash_ledger` refund outflow entry (`REF_CL_${refundId}`) is stamped with that historical `dateBS` without checking whether `daily_cash_closings/{dateBS}` is already `CLOSED`/`LOCKED`. This retroactively alters the computed cash outflow for a closed historical date.
- **Recommended Fix:**
  Check `daily_cash_closings/{dateBS}` inside the refund transaction; if `dateBS` is already closed/locked, either reject unless an explicit closed-day override is authorized or require the refund cash outflow to be posted on the current open business date.

---

### Finding `P2-RULE-09` — Missing Explicit `backup_restore_rehearsals` Rule in `/firestore.rules` & Legacy Client Reversal Engines Retained
- **Severity:** **Medium (P2)**
- **Affected Files:** `/firestore.rules` (`lines 917–931`), `/src/lib/paymentRefundEngine.ts`, `/src/lib/paymentCancellationEngine.ts`
- **Description & Evidence:**
  1. `backup_restore_rehearsals` is written by the server via Admin SDK (`POST /api/fees/backup/restore-rehearsal-audit`), and all client writes are blocked by the default catch-all deny rule (`firestore.rules:998–1002`). However, there is no explicit `match /backup_restore_rehearsals/{auditId}` block granting `allow read: if isAdmin();` for client-side audit inspection.
  2. While all UI buttons in `SimpleStudentLedgerTab.tsx` now invoke `POST /api/fees/refunds/execute` and `POST /api/fees/cancellations/execute`, the legacy client-side functions `processPaymentRefund` (`/src/lib/paymentRefundEngine.ts:75`) and `cancelPaymentTransaction` (`/src/lib/paymentCancellationEngine.ts:71`) remain exported in `src/lib/`.
- **Recommended Fix:**
  Add `match /backup_restore_rehearsals/{auditId} { allow read: if isAdmin(); allow create, update, delete: if false; }` to `/firestore.rules` and deprecate/remove direct client-SDK write helpers from `paymentRefundEngine.ts` and `paymentCancellationEngine.ts`.

---

### Finding `P3-INFRA-10` — Broad `.run.app` and `.vercel.app` Suffix Matching in `isAllowedOriginUrl`
- **Severity:** **Low (P3)**
- **Affected File:** `/api/_lib/auth.ts` (`lines 268–286`)
- **Description & Evidence:**
  `isAllowedOriginUrl` includes:
  ```ts
  host.endsWith('.run.app') || host.endsWith('.vercel.app')
  ```
  Because financial APIs use `Authorization: Bearer <idToken>` headers rather than ambient cookies, cross-site request forgery without a valid Firebase ID token is already blocked (`401`). However, restricting `.run.app` / `.vercel.app` origins to the app's own deployment prefixes (`ais-dev-*.run.app`, `ais-pre-*.run.app`, and configured `ALLOWED_ORIGINS`) follows least-privilege CORS hardening.

---

## 4. What Could Not Be Verified / Assessment Boundaries

1. **Live Production Firebase Rules & Data (`project-4b410c97-a152-49e7-940`):**
   - Per strict Phase 10 safety boundaries, **zero requests or queries were issued against production Firebase**. All live inspection was restricted to repository source code, local in-memory route probes, and staging (`shikshantar-academy-staging`).
2. **External Google Workspace Domain-Wide IAM Permissions:**
   - The Google Sheets service account (`FIREBASE_SERVICE_ACCOUNT_JSON`) was verified in staging for spreadsheet export (`1dKOHDGpecJkgBD-MXzyIECE6upUTvrj88CVPfYux8_k`), but Google Cloud Console IAM role bindings outside the repository are external to the codebase.
