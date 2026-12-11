# SHIKSHANTAR ACADEMY ERP — AUTHORIZATION & IDOR SECURITY REPORT

- **Assessment Timestamp:** `2026-12-07T18:42:10Z`
- **Target Staging Environment:** `shikshantar-academy-staging` (Project Number `340395888264`, Firestore Database `(default)`)
- **RBAC Model:** Strict 3-Role Architecture (`admin` [Tier: `primary` | `secondary`], `teacher`, `student`)
- **Source Code Modification Status:** Read-only audit (`0` files modified)

---

## 1. Role-Based Access Control (RBAC) & IDOR Defense Architecture

1. **Server-Side Identity & Role Resolution (`verifyUserAuth`, `/server.ts:1156–1315`):**
   - Every protected `/api/*` route resolves the caller's identity from the verified Firebase ID token (`decoded.uid`) and fetches the authoritative profile from `users/{decoded.uid}` in Firestore.
   - Client-supplied role claims or request body fields are never trusted for authorization; `role` (`admin`, `teacher`, `student`) and `adminTier` (`primary`, `secondary`) are derived strictly from the server-side `users/{uid}` document.
   - Inactive, pending, or deleted accounts (`isUserProfileInactive(userData)`) are rejected at the authentication gate with `HTTP 403` (`Forbidden: User account is inactive, pending, or deleted.`).
2. **Strict Staging Token Isolation (`assertStrictStagingTokenClaims`, `/api/_lib/auth.ts:74–120`):**
   - When `REQUIRE_ISOLATED_STAGING=true`, the server enforces exact claim equality:
     - `aud === "shikshantar-academy-staging"`
     - `iss === "https://securetoken.google.com/shikshantar-academy-staging"`
   - Any token carrying the production audience (`project-4b410c97-a152-49e7-940` or `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) is rejected before any route handler executes (`STAGING_AUTH_PRODUCTION_TOKEN_REJECTED`, `HTTP 401`).
3. **Firestore Security Rules Hardening (`/firestore.rules:250–520`):**
   - Enforces the 3-role boundary directly at the database layer.
   - Blocks students from editing academic or financial fields (`role`, `adminTier`, `status`, `active`, `permanentStudentId`, `studentId`, `class`, `rollNumber`, `monthlyFee`, `scholarshipAmount`, `discount`, `advanceBalance`, `familyId`).
   - Blocks Secondary Admins from directly writing discounts above policy thresholds, modifying `fee_structure_versions` (`allow create, update, delete: if false;`), or deleting `ledger_audit_logs` (`allow update, delete: if false;`).

---

## 2. Authorization & IDOR Test Execution Matrix (`IDOR-01` to `IDOR-06`)

| Test ID | Attack Vector | Target Endpoint / Rule | Caller Identity | Target Resource | Actual HTTP Status & Response | Result |
| :--- | :--- | :--- | :--- | :--- | :--- | :---: |
| `IDOR-01` | Cross-student published exam result access | `GET /api/student/published-results?studentId=stu_synth_2` | `stu_synth_1` (`role: "student"`, `STU000101`) | `stu_synth_2` (`STU000102`) | `HTTP 403` `{"error":"Forbidden: Students may only access their own published results."}` | `PASS` |
| `IDOR-02` | Cross-student fee ledger access (no shared `familyId`) | `GET /api/student/fee-ledger?studentUid=stu_synth_2` | `stu_synth_1` (`role: "student"`) | `stu_synth_2` fee ledger | `HTTP 403` `{"error":"Forbidden: You can only view your own fee ledger."}` | `PASS` |
| `IDOR-03A` | Teacher attempting to read student financial ledger | `GET /api/student/fee-ledger?studentUid=stu_synth_1` | `teacher_synth_1` (`role: "teacher"`) | `stu_synth_1` fee ledger | `HTTP 403` `{"error":"Forbidden: Student fee ledger is restricted to students and administrators."}` | `PASS` |
| `IDOR-03B` | Teacher attempting to mutate institutional fee policy | `POST /api/fees/policy` | `teacher_synth_1` (`role: "teacher"`) | `settings/fee_policy` | `HTTP 403` `{"error":"Forbidden: Administrative privileges required."}` | `PASS` |
| `IDOR-03C` | Secondary Admin attempting Primary-Admin-only policy mutation | `POST /api/fees/policy` | `sec_admin_1` (`role: "admin", adminTier: "secondary"`) | `settings/fee_policy` | `HTTP 403` `{"error":"Forbidden: Only Primary Admin may modify institutional fee policy thresholds."}` | `PASS` |
| `IDOR-03D` | Secondary Admin attempting custom Google Sheets backup exfiltration target | `POST /api/fees/backup/sheets-export` (`targetSpreadsheetInput`) | `sec_admin_1` (`role: "admin", adminTier: "secondary"`) | Custom external Google Sheet ID | `HTTP 403` `{"error":"Forbidden: Only Primary Admin can specify a custom Google Sheet or Drive Folder target."}` | `PASS` |
| `IDOR-04` | Student role escalation & self-profile financial tampering | `/firestore.rules` (`users/{userId}`) & `/api/users/create` | `stu_synth_1` (`role: "student"`) | `users/stu_synth_1` (`role: "admin"`, `scholarshipAmount: 5000`) | Denied by `firestore.rules` (`P3-02`, `E2E-18`) and server `requireAdminAuth` (`HTTP 403`) | `PASS` |
| `IDOR-05A` | Parameter pollution / conflicting student ID substitution | `GET /api/student/fee-ledger?studentUid=stu_synth_1&studentId=stu_synth_2` | `stu_synth_1` (`role: "student"`) | Conflicting `studentUid` vs `studentId` | `HTTP 403` `{"error":"Forbidden: Conflicting student identifiers."}` | `PASS` |
| `IDOR-05B` | Cross-user session identifier hijacking | `POST /api/auth/record-login` (`sessionId: "sess_other_2"`) | `stu_synth_1` (`role: "student"`) | `user_sessions/sess_other_2` (owned by `stu_synth_2`) | `HTTP 403` `{"error":"Forbidden: Session identifier belongs to another user."}` | `PASS` |
| `IDOR-06` | Cross-project production token presented to staging API | `GET /api/student/fee-ledger` & `POST /api/fees/backup/sheets-export` | Synthetic JWT with `aud: "project-4b410c97-a152-49e7-940"` | Staging endpoints on `http://127.0.0.1:3000` | `HTTP 401` `{"error":"Unauthorized: Invalid, expired, or malformed authentication token."}` (`STAGING_AUTH_PRODUCTION_TOKEN_REJECTED`) | `PASS` |

---

## 3. Code-Level Verification of Critical IDOR Guards

1. **Result Portal Access Guard (`resolvePortalStudentAccess`, `/server.ts:6980–7065`):**
   - Compares the requested `studentId` against the authenticated student's `uid`, `studentId`, and `permanentStudentId`.
   - If the caller is a `student` and the target does not match their own record (or a verified sibling sharing a non-empty `familyId` where explicitly permitted), the function immediately returns `HTTP 403`.
2. **Fee Ledger Dual-Parameter & Sibling Verification (`/server.ts:15160–15235`):**
   - Explicitly rejects `role === 'teacher'` (`HTTP 403`).
   - Resolves both `studentUid` and `studentId` if both are supplied; if they resolve to different student records, it immediately aborts with `HTTP 403` (`Forbidden: Conflicting student identifiers.`), preventing HTTP parameter pollution attacks.
   - Cross-student access is permitted only for `admin` callers or verified siblings whose `users` profiles share an identical non-empty `familyId`.
3. **Primary vs. Secondary Admin Tier Separation (`/server.ts`):**
   - Primary-Admin-exclusive operations (`/api/fees/policy` `POST`, `/api/fees/primary-pin/set`, `/api/fees/approvals/approve`, `/api/fees/approvals/reject`, `/api/fees/backup/sheets-config` `POST`, and custom `targetSpreadsheetInput`/`targetFolderInput` overrides in `/api/fees/backup/sheets-export`) explicitly check `caller.adminTier === 'primary'` and return `HTTP 403` to Secondary Admins.
   - Secondary Admins attempting refunds (`/api/fees/refunds/execute`), out-of-window cancellations (`/api/fees/cancellations/execute`), or over-threshold concessions (`/api/fees/concessions/apply`) are blocked with `HTTP 403` unless they supply a valid, unconsumed, payload-bound Primary Admin approval token.

---

## 4. Authorization & IDOR Conclusion

All 6 required Authorization and IDOR test scenarios (`IDOR-01` through `IDOR-06`) **PASSED** with zero privilege escalation or cross-student data leakage.
