# SHIKSHANTAR ACADEMY ERP — FINAL SECURITY ACCEPTANCE MATRIX

- **Assessment Timestamp:** `2026-12-07T18:42:10Z`
- **Target Staging Environment:** `shikshantar-academy-staging` (Project Number `340395888264`, Firestore Database `(default)`)
- **Source Code Modification Status:** `0` files modified (Strict read-only audit; defects and recommended fixes listed below for owner approval)
- **Overall Assessment Verdict:** **`CONDITIONAL / PARTIALLY VERIFIED — 3 DEFECT FIXES & 2 INTERACTIVE/RESILIENCE CHECKS REQUIRED BEFORE PRODUCTION SIGN-OFF`**

---

## 1. Master Acceptance Matrix by Verification Tier

To maintain strict transparency and never conflate local automated tests with live cloud staging or owner-interactive verification, all 42 test scenarios are separated below by execution tier (`AUTOMATED_HARNESS`, `LIVE_STAGING`, `OWNER_INTERACTIVE`).

| Test ID | Category & Scenario | Automated Harness Verdict | Live Cloud Staging Verdict | Owner-Interactive Verdict | Final Classification |
| :--- | :--- | :---: | :---: | :---: | :---: |
| `AUTH-01` | Repeated invalid login attempts (`4` attempts -> `429` lock + audit log) | `PASS` | Verified via isolated harness (no live account lock) | N/A | **`PASS`** |
| `AUTH-02` | Account lockout & unauthenticated reset prevention (`401`/`423`) | `PASS` | Verified via isolated harness | N/A | **`PASS`** |
| `AUTH-03` | Session revocation enforcement (`401` on `REVOKED` session/token) | `PASS` | Verified via isolated harness | N/A | **`PASS`** |
| `AUTH-04` | Expired token rejection (`HTTP 401`) | `PASS` | `PASS` (`http://127.0.0.1:3000`) | N/A | **`PASS`** |
| `AUTH-05` | Password reset concurrency (`max 2 / 5 min` -> `HTTP 429`) | `PASS` | Verified via isolated harness | N/A | **`PASS`** |
| `AUTH-06` | IP/account rate limiting & Turnstile bypass check (`DEFECT-AUTH-01`) | `FAIL` (`shikshantar-auto-verified` bypass) | `FAIL` (Code defect in `server.ts:750`) | N/A | **`FAIL`** |
| `IDOR-01` | Cross-student published result access (`HTTP 403`) | `PASS` | Verified via isolated harness | N/A | **`PASS`** |
| `IDOR-02` | Cross-student fee ledger access (`HTTP 403`) | `PASS` | Verified via isolated harness | N/A | **`PASS`** |
| `IDOR-03` | Teacher & Secondary Admin attempting restricted Admin operations (`HTTP 403`) | `PASS` | Verified via isolated harness | N/A | **`PASS`** |
| `IDOR-04` | Student role escalation & financial self-edit block (`firestore.rules`) | `PASS` | `PASS` (`firestore.rules` deployed) | N/A | **`PASS`** |
| `IDOR-05` | Unauthorized user ID substitution & session ID hijacking (`HTTP 403`) | `PASS` | Verified via isolated harness | N/A | **`PASS`** |
| `IDOR-06` | Cross-project production token rejection (`HTTP 401`) | `PASS` | `PASS` (`http://127.0.0.1:3000`) | N/A | **`PASS`** |
| `FIN-01` | Duplicate payment requests (`payment_receipt_locks` + `TXN_` guard) | `PASS` | `PASS` (`RCP_STG_2083_0001` locked) | N/A | **`PASS`** |
| `FIN-02` | Concurrent payment collection on same bill/receipt | `PASS` | Verified via transactional harness | N/A | **`PASS`** |
| `FIN-03` | Negative (`-500`) and decimal (`2500.49`) NPR rejection | `PASS` | `PASS` (`isValidIntegerCashInput`) | N/A | **`PASS`** |
| `FIN-04` | Excess tender (`4000` on `3500`) & change/advance conservation | `PASS` | `PASS` (`calculatePaymentBreakdown`) | N/A | **`PASS`** |
| `FIN-05` | Payment retry after network interruption (idempotent receipt lock) | `PASS` | Verified via transactional harness | N/A | **`PASS`** |
| `FIN-06` | Duplicate reversal (`HTTP 409`) & multi-bill pool bound (`3000+2000`) | `PASS` | Verified via transactional harness | N/A | **`PASS`** |
| `FIN-07` | Backdated payment after daily cash closing (`DEFECT-FIN-01`) | `FAIL` (`'LOCKED'` vs `'CLOSED'` & client token check) | `FAIL` (`CLOSE_STG_2083_01_04` uses `'LOCKED'`) | N/A | **`FAIL`** |
| `FIN-08` | Historical fee snapshot immutability (`2083_v1 -> 2083_v2`, `HTTP 409`) | `PASS` | `PASS` (`2083_v1`, `2083_v2` in staging) | N/A | **`PASS`** |
| `FIN-09` | Unauthorized cross-student advance transfer block | `PASS` | Verified via transactional harness | N/A | **`PASS`** |
| `APPR-01` | Incorrect Primary Admin PIN (`403` x4 -> `429` 15-min lock + audit log) | `PASS` | `PASS` (`PRIMARY_APPROVAL_PIN_FAILED` in staging) | N/A | **`PASS`** |
| `APPR-02` | Expired approval token rejection (`HTTP 403 EXPIRED`) | `PASS` | Verified via transactional harness | N/A | **`PASS`** |
| `APPR-03` | Single-use token reuse / replay rejection (`HTTP 403 ALREADY_CONSUMED`) | `PASS` | `PASS` (`REQ_STG_2083_0001` `CONSUMED`) | N/A | **`PASS`** |
| `APPR-04` | Student / operation / amount binding verification (`HTTP 403`) | `PASS` | Verified via transactional harness | N/A | **`PASS`** |
| `APPR-05` | Cryptographic SHA-256 payload hash tampering (`HTTP 403 PAYLOAD_TAMPERED`) | `PASS` | Verified via transactional harness | N/A | **`PASS`** |
| `APPR-06` | 25-way concurrent token consumption race (`1` success, `24` rejected) | `PASS` | Verified via transactional harness | N/A | **`PASS`** |
| `APPR-07` | Unauthorized operation after approval failure (zero target mutations) | `PASS` | Verified via transactional harness | N/A | **`PASS`** |
| `BKP-01` | Checksum tampering detection (`+1 NPR` -> `checksumMatched: false`) | `PASS` | `PASS` (64-char SHA-256 verified) | N/A | **`PASS`** |
| `BKP-02` | Partial backup detection (missing tab -> `schemaComplete: false`) | `PASS` | `PASS` (`14` tabs verified) | N/A | **`PASS`** |
| `BKP-03` | Duplicate backup retry & exponential backoff (`retryCount` + audit logs) | `PASS` | Verified via transactional harness | N/A | **`PASS`** |
| `BKP-04` | Unauthorized export (`401` unauth, `403` teacher, `403` sec-admin custom sheet) | `PASS` | `PASS` (`http://127.0.0.1:3000`) | N/A | **`PASS`** |
| `BKP-05` | OAuth revocation during export | `PASS` (Mock `401/403` mid-export) | `NOT RUN` | `BLOCKED` (Needs interactive browser OAuth login) | **`BLOCKED`** |
| `BKP-06` | Wrong academic year restore validation (`DEFECT-BKP-01`) | `FAIL` (No `expectedAcademicYear` check) | `FAIL` | N/A | **`FAIL`** |
| `BKP-07` | Secret leakage scrubbing & detection (`zeroSensitiveKeysDetected`) | `PASS` | `PASS` (`pinHash` scrubbed in staging backups) | N/A | **`PASS`** |
| `BKP-08` | Production token rejection by staging backup endpoint (`HTTP 401`) | `PASS` | `PASS` (`http://127.0.0.1:3000`) | N/A | **`PASS`** |
| `CONC-01` | Concurrent invalid logins against same account (`db.runTransaction`) | `PASS` | Verified via isolated harness | N/A | **`PASS`** |
| `CONC-02` | Concurrent payment requests & refund races | `PASS` | Verified via transactional harness | N/A | **`PASS`** |
| `CONC-03` | Server restart during synthetic transactions | `PASS` (In-memory tx rollback) | `NOT RUN` (Boundary #7/#8 non-disruption) | `NOT RUN` | **`NOT RUN`** |
| `CONC-04` | Network failure during backup export (`FAILED` status + audit log) | `PASS` | Verified via transactional harness | N/A | **`PASS`** |
| `CONC-05` | Concurrent reads & writes (`2083_v1..v3` & `STU000011..12` sequences) | `PASS` | Verified via transactional harness | N/A | **`PASS`** |
| `CONC-06` | Audit-log consistency under concurrency (1:1 committed parity) | `PASS` | `PASS` (`ledger_audit_logs` verified) | N/A | **`PASS`** |

---

## 2. Summary of Defects & Recommended Fixes (For Owner Approval)

| Defect ID | Severity | Affected Test & Location | Root Cause | Recommended Fix (Requires Owner Approval) |
| :--- | :---: | :--- | :--- | :--- |
| **`DEFECT-AUTH-01`** | **Medium** | `AUTH-06` — `/server.ts:750` (`verifyTurnstileToken`) | `if (!secretKey \|\| token === 'shikshantar-auto-verified')` allows any automated client supplying `'shikshantar-auto-verified'` to bypass Cloudflare Turnstile verification even when `TURNSTILE_SECRET_KEY` is configured. | Restrict the `'shikshantar-auto-verified'` fallback strictly to when `!secretKey` (local dev/test without a Turnstile secret), and require live Cloudflare siteverify whenever `TURNSTILE_SECRET_KEY` is present. |
| **`DEFECT-FIN-01`** | **High** | `FIN-07` — `/src/lib/cashPaymentEngine.ts:454` & `/src/lib/dailyCashClosingEngine.ts:179` | `executeCashFeePayment` checks `status.toUpperCase() === 'CLOSED'`, missing daily closing documents seeded with `status: 'LOCKED'` (`CLOSE_STG_2083_01_04`). In addition, `!params.primaryApprovalToken` is only checked for truthiness on the client rather than consuming a server-verified single-use token. | Check `['CLOSED', 'LOCKED'].includes(status)` (or `isLocked === true`) in both engines, and require post-closing payment overrides to consume their single-use approval token on the server via `/api/fees/approvals/consume`. |
| **`DEFECT-BKP-01`** | **Medium** | `BKP-06` — `/src/lib/backupExportEngine.ts:1441` & `/server.ts:15577` | `verifyAndSimulateStagingRestore(input)` does not validate `parsed.bundle.metadata.academicYear` against a target `expectedAcademicYear`, and `/api/fees/backup/sheets-export` does not filter Firestore queries by `academicYear`. | Add an `expectedAcademicYear` parameter check in `verifyAndSimulateStagingRestore` that fails closed (`valid: false`) if the snapshot academic year does not match the target academic year. |

---

## 3. Owner-Interactive & Non-Disruptive Items Remaining Before Production Sign-Off

1. **Interactive Browser Google Sign-In & Browser OAuth Sheets Export (`BKP-05` / Phase 8–9 Audit Tasks 3, 4, 5, 7):**
   - Sign in interactively via the browser UI against `shikshantar-academy-staging` using Google Sign-In, run one browser-authenticated Google Sheets export (`exportAuthMode: "BROWSER_GOOGLE_OAUTH"`), and verify mid-export revocation handling.
2. **Approval to Patch `DEFECT-AUTH-01`, `DEFECT-FIN-01`, and `DEFECT-BKP-01`:**
   - Once you approve, these three surgical fixes can be applied and verified with automated regression tests.
