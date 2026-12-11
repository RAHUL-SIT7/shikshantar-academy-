# SHIKSHANTAR ACADEMY ERP — PHASE 10
# FIRESTORE SECURITY RULES & COLLECTION ISOLATION AUDIT

**Audited File:** `/firestore.rules` (`lines 1–1004`, 1,004 lines total)  
**Assessment Timestamp:** `2026-12-08T18:52:59Z`

---

## 1. Helper Functions & Role/Tier Primitives (`/firestore.rules:1–195`)

| Helper Function | Lines | Logic Summary | Security Evaluation |
| :--- | :--- | :--- | :--- |
| `isSignedIn()` | `11–13` | `request.auth != null` | **PASS** |
| `isAccountActive(data)` | `15–21` | Blocks `disabled == true`, `isDeleted == true`, and `status in ['inactive', 'disabled', 'suspended', 'revoked', 'blocked', 'deleted']` | **PASS** — Enforces real-time account suspension at the Firestore rule layer. |
| `isAdmin()` | `34–48` | Requires `isSignedIn()`, active profile if `users/$(request.auth.uid)` exists, and either verified custom token claim `role == 'admin'` or Firestore `users/$(uid).data.role == 'admin'` | **PASS** — Correctly distinguishes active admins from teachers/students/unauthenticated users. Note: Returns `true` for **both** Primary and Secondary Admins (`adminTier: 'primary' \| 'secondary'`). |
| `isPrimaryAdmin()` | `53–71` | Requires `isAdmin()` AND (`request.auth.token.adminTier == 'primary'` OR `users/$(uid).data.adminTier == 'primary'`, or bootstrap fallback when `settings/admin_tier_registry` has not yet been initialized) | **PASS** — Properly isolates Primary Admin privileges at the rule layer once `settings/admin_tier_registry` is initialized. |
| `isTeacher()` | `73–85` | Requires active profile and `role == 'teacher'` | **PASS** |
| `isOwnStudentDoc(studentId)` | `107–148` | Verifies direct UID match, user email/roll match, or mutually linked `familyId` sibling relationship (`isVerifiedFamilySiblingStudent`) | **PASS** — Prevents cross-student horizontal privilege escalation (IDOR). |

---

## 2. Collection-by-Collection Security Rules Matrix

| Collection Path | Lines | Read Rule | Create Rule | Update Rule | Delete Rule | Security Verdict & Findings |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`users/{userId}`** | `422–474` | `isAdmin()` or self (`request.auth.uid == userId`) or active teacher reading basic profiles | Self-registration with `role in ['student', 'teacher']` (cannot self-create as `admin`) or `isAdmin()` | Self update cannot touch `['role', 'adminTier', 'status', 'disabled', 'isDeleted', 'permissions', 'tokensValidAfterMillis']`; Secondary Admin cannot modify Primary Admin or promote anyone to `adminTier: 'primary'` | `isPrimaryAdmin()` only | **PASS** — Prevents vertical privilege escalation (`role` / `adminTier` tampering). |
| **`students/{studentId}`** | `476–492` | `isAdmin()`, `isTeacher()`, or `isOwnStudentDoc(studentId)` | `isAdmin()` | `isAdmin()` | `isPrimaryAdmin()` | **PASS** — Students can only read their own or mutually verified sibling profile. |
| **`settings/{docId}`** | `541–565` | `docId != 'primary_approval_security'` (public/signed-in config reads; `primary_approval_security` denied to all clients) | `isPrimaryAdmin()` for `fee_control_policy`, `admin_tier_registry`, `fee_structure`; `primary_approval_security` denied (`false`) | Same as create: `fee_control_policy`, `admin_tier_registry`, `fee_structure` restricted to `isPrimaryAdmin()`; `primary_approval_security` denied (`false`) | `false` | **PASS** — `settings/primary_approval_security` (containing the Primary Admin `scrypt` PIN hash and salt) is completely inaccessible to all client reads and writes. |
| **`remitBills/{billId}`** | `819–831` | `isAdmin()` or `isOwnStudentDoc(resource.data.studentId)` | `isAdmin()` with `studentId`, `amount >= 0`, `paidAmount >= 0`, `paidAmount <= amount` | `isAdmin()` with `paidAmount <= amount` and `(request.resource.data.paidAmount >= resource.data.paidAmount \|\| isPrimaryAdmin())` | `false` | **VULNERABLE (`P0-RULE-01`)** — While `paidAmount` decrease is restricted to `isPrimaryAdmin()`, a Secondary Admin (`isAdmin()`) can directly update `paidAmount = amount` and `status = 'paid'` from the Client SDK without collecting cash or creating a transaction. |
| **`billItems/{itemId}`** | `833–838` | `isAdmin()` or `isOwnStudentDoc(resource.data.studentId)` | `isAdmin()` | `isAdmin()` | `isPrimaryAdmin()` | **VULNERABLE (`P0-RULE-01`)** — Secondary Admin can directly modify `billItems` amounts from the Client SDK. |
| **`studentFees/{feeId}`** | `840–849` | `isAdmin()` or `isOwnStudentDoc(resource.data.studentId)` | `isAdmin()` | `isAdmin()` with `(paidAmount >= resource.data.paidAmount \|\| isPrimaryAdmin())` | `false` | **VULNERABLE (`P0-RULE-01`)** — Secondary Admin can directly increase `paidAmount` and mark `studentFees` paid from the Client SDK without a cash receipt. |
| **`transactions/{txId}`** | `851–858` | `isAdmin()` or `isOwnStudentDoc(resource.data.studentId)` | `isAdmin()` with `studentId`, `amount > 0`, `type` | `isPrimaryAdmin()` only | `false` | **PARTIAL (`P0-RULE-01`)** — Good: Secondary Admin cannot update or delete existing `transactions` (`allow update: if isPrimaryAdmin(); allow delete: if false;`). Gap: `allow create: if isAdmin()` does not check in `firestore.rules` whether `daily_cash_closings/$(dateBS)` is already locked. |
| **`cash_ledger/{entryId}`** | `860–867` | `isAdmin()` | `isAdmin()` with `amount >= 0`, `type in ['Income', 'Expense']` | `isPrimaryAdmin()` only | `false` | **PARTIAL (`P0-RULE-01`)** — Good: Client updates/deletes are blocked for Secondary Admins (`allow update: if isPrimaryAdmin(); allow delete: if false;`). Gap: Direct client `create` by `isAdmin()` does not enforce `pettyCashReviewThreshold` or `daily_cash_closings` lock in `firestore.rules`. |
| **`student_advances/{advanceId}`** | `869–878` | `isAdmin()` or `isOwnStudentDoc(resource.data.studentId)` | `isAdmin()` with `studentId`, `originalAmount > 0`, `remainingAmount >= 0`, `remainingAmount <= originalAmount` | `isAdmin()` with `(remainingAmount <= resource.data.remainingAmount \|\| isPrimaryAdmin())` | `false` | **VULNERABLE (`P0-RULE-01`)** — `allow create: if isAdmin()` allows a Secondary Admin to create arbitrary new advance credits (`originalAmount: 50000, remainingAmount: 50000`) directly via the Client SDK without any backing cash payment. |
| **`refund_records/{refundId}`** | `882–887` | `isAdmin()` | `isPrimaryAdmin()` with `studentId`, `amount > 0`, `reason`, `dateBS` | `false` | `false` | **DEFECT (`P1-FIN-04`)** — Prevents Secondary Admin from forging refund records via Client SDK, **but** breaks `executeCashFeePayment` when a Secondary Admin cashier returns physical change at the counter (`excessDecision === 'RETURN'`), because `cashPaymentEngine.ts:868` writes to `refund_records` from the client SDK. |
| **`ledger_audit_logs/{logId}`** | `889–894` | `isAdmin()` | `isAdmin()` with `actionType`, `actorUid`, `timestamp` | `false` | `false` | **PASS** — Append-only (`allow update, delete: if false`). |
| **`daily_cash_closings/{dateId}`** | `896–899` | `isAdmin()` | `isAdmin()` | `isAdmin()` | `false` | **VULNERABLE (`P0-RULE-01` & `P1-FIN-02`)** — `allow create, update: if isAdmin()` permits a Secondary Admin to directly update a `CLOSED`/`LOCKED` record back to `status: 'OPEN', isLocked: false` or close a day with a cash variance without Primary Admin approval. |
| **`fee_structure_versions/{versionId}`** | `906–909` | `isAdmin()` | `isPrimaryAdmin()` | `false` | `false` | **PASS at rule layer** — Immutable (`allow update, delete: if false`) and client create restricted to `isPrimaryAdmin()` (though backend endpoint `/api/fees/structure-versions/publish` needs Primary Admin enforcement per `P2-API-07`). |
| **`fee_approval_requests/{reqId}`** | `912–915` | `isAdmin()` | `false` | `false` | `false` | **PASS for tamper protection / DEFECT (`P1-FIN-03`) for client payment engine** — Correctly blocks all client tampering (`allow create, update, delete: if false`), which also means `cashPaymentEngine.ts:915` cannot call `transaction.update(approvalReqRef, ...)` from the browser SDK. |
| **`backup_export_jobs/{jobId}`** | `918–921` | `isAdmin()` | `isAdmin()` | `false` | `false` | **PASS** — Immutable from client once created (`allow update, delete: if false`). |
| **`backup_restore_rehearsals/{auditId}`** | *(Covered by default deny `998–1002`)* | `false` (no explicit match block) | `false` | `false` | `false` | **MINOR GAP (`P2-RULE-09`)** — Server writes via Admin SDK work and client tampering is blocked by default deny, but adding `allow read: if isAdmin(); allow create, update, delete: if false;` is recommended for admin UI visibility. |
| **`audit_logs/{logId}`** | `956–964` | `isAdmin()` | `isSignedIn()` (append-only) | `false` | `false` | **PASS** — Append-only (`allow update, delete: if false`). |
| **`/{document=**}` (Default Catch-All)** | `998–1002` | `false` | `false` | `false` | `false` | **PASS** — Explicit default deny for all unmatched paths. |

---

## 3. Concrete Rule-Level Recommendations (Awaiting Owner Approval)

1. **Lock `daily_cash_closings/{dateId}` against client-side reopening or unapproved variance creation (`P0-RULE-01`, `P1-FIN-02`):**
   - Route `submitDailyCashClosing` through a server-authoritative backend endpoint (`POST /api/fees/daily-closing/submit`) and change `/firestore.rules:896–899` to:
     ```javascript
     match /daily_cash_closings/{dateId} {
       allow read: if isAdmin();
       allow create, update, delete: if false;
     }
     ```
2. **Route Cash Payment Execution (`executeCashFeePayment`) Through Backend Admin SDK & Lock Direct Client Financial Mutations (`P0-RULE-01`, `P1-FIN-03`, `P1-FIN-04`):**
   - By moving `executeCashFeePayment` to `POST /api/fees/payments/execute-cash` (using the Admin SDK transaction), the server atomically updates `remitBills`, `studentFees`, `transactions`, `cash_ledger`, `student_advances`, `refund_records`, and `fee_approval_requests` while `/firestore.rules` can disallow direct client-SDK mutations on `student_advances`, `transactions`, `cash_ledger`, and payment-status fields of `remitBills`/`studentFees`.
3. **Add Explicit Read-Only Admin Match Block for `backup_restore_rehearsals/{auditId}` (`P2-RULE-09`):**
   ```javascript
   match /backup_restore_rehearsals/{auditId} {
     allow read: if isAdmin();
     allow create, update, delete: if false;
   }
   ```
