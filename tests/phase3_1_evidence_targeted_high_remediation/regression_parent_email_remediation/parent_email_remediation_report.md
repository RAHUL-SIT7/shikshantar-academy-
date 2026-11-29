# Targeted Parent Result Publication Email Remediation Report
## Shikshantar Academy — Result Management

- **Date:** 2026-11-28
- **Environment Verified:** Isolated Local Firebase Auth & Firestore Emulators (`demo-shikshantar-test`) + In-Process Loopback Resend HTTPS & RFC-5321 SMTP Test Servers
- **External Emails Sent:** `0` (Zero real parents or external mailboxes contacted)
- **Production Firebase / Rules / Dependencies Modified:** `None`
- **Final Verdict:** **`CONDITIONAL PASS`**

---

## 1. Executive Summary

All approved code-level remediations for the Shikshantar Academy Parent Result Publication Email pipeline have been implemented within the minimum required backend files and verified end-to-end against isolated Firebase emulators with local loopback Resend and SMTP test servers.

All 9 code-level remediation checks (`REM-01` through `REM-09`) passed (`0 FAIL`), and both existing Result Management regression suites passed with zero regressions (`Stage 8 Notifications: 26/26 PASS`, `Stage 12 Result Lock & Academic Promotion Safety: 45/45 PASS`).

The final verdict is **`CONDITIONAL PASS`** rather than `PASS` because live production email provider credentials (`RESEND_API_KEY` with verified DNS for `shikshantaracademy.edu.np`, or production SMTP credentials) and `CRON_SECRET` are **not configured in this local build environment**, so real external inbox delivery has not yet been executed and remains pending separate production configuration approval.

---

## 2. Approved Requirements Verification Matrix

| # | Approved Requirement | Status | Verification Evidence |
|---|---|---|---|
| 1 | Automatic notification to registered parent/guardian email on successful Admin publication | **VERIFIED (Isolated)** | `REM-01`: `POST /api/results/publish` enqueues `notification_outbox` and runs bounded inline flush (`outboxProcessedInline: true`) even in Vercel serverless mode (`skipOutboxWorker: true`). |
| 2 | Official sender identity `results@shikshantaracademy.edu.np` | **VERIFIED** | `REM-02`: `From` header fixed to `"Shikshantar Academy Results" <results@shikshantaracademy.edu.np>` (`Reply-To: results@shikshantaracademy.edu.np`). Never hijacked by `SMTP_FROM` or `SMTP_USER`. |
| 3 | Exact email subject `Examination Result Published` | **VERIFIED** | `REM-02`: Subject strictly equals `Examination Result Published`. |
| 4 | Required content: Student name, Class, Exam name, Academic year, clear publication message, secure login-protected result portal link | **VERIFIED** | `REM-02`: Plain-text and HTML templates include Student Name, Class/Section, Examination Name, Academic Year (`YYYY BS`), clean guardian greeting, clear result-publication notice, and login-protected `/result` portal URL. |
| 5 | Never include private marks, grades, or GPA in the email | **VERIFIED** | `REM-02`: Verified zero subject marks, grades, GPA, percentages, or rank strings appear anywhere in plain-text or HTML payloads. |
| 6 | Never fall back to a student's login email when guardian email is missing | **VERIFIED** | `REM-03`: Missing guardian email records `emailStatus: "NO_GUARDIAN_EMAIL"` with `0` dispatch attempts; student login email is never emailed. |
| 7 | Never allow request-body email addresses to override verified guardian records | **VERIFIED** | `REM-08`: Both `server.ts` and `api/_handlers/results/send-publication-emails.ts` resolve students and guardian emails exclusively from active Firestore `/users/{uid}` records and skip unverified students (`SKIPPED_UNVERIFIED_STUDENT`). |

---

## 3. Audit Findings Remediation Summary

| Audit ID | Original Finding | Implemented Remediation | Verification |
|---|---|---|---|
| **CONFIG-01** | `RESEND_API_KEY` was detected by health check, but actual sending silently required SMTP; sender could drift to `SMTP_FROM`/`SMTP_USER`; synthetic domain list needed review for official school domain. | Implemented unified `dispatchResultPublicationEmail()` in `api/_lib/auth.ts` supporting **Resend HTTPS API (`POST https://api.resend.com/emails`) as primary** with automatic **SMTP fallback**; locked default sender to `results@shikshantaracademy.edu.np` (overridable only via `SMTP_FROM_RESULTS`); explicitly allowed `@shikshantaracademy.edu.np` guardian addresses while keeping legacy synthetic `@shikshantar.edu.np` / `@shikshantar.local` / `@example.com` blocked. | `REM-01`, `REM-02`, `REM-03`, `REM-04` **PASS** |
| **TEST-01** | Vercel serverless (`api/index.ts` -> `skipOutboxWorker: true`) could leave `notification_outbox` rows permanently `PENDING` because no background interval runs in serverless lambdas. | `POST /api/results/publish` now runs a bounded inline `processNotificationOutbox({ targetEventId: outboxEventId })` flush before returning HTTP 200. Added authenticated `GET`/`POST /api/internal/process-outbox` (protected via timing-safe `Bearer ${CRON_SECRET}` or Admin token) for serverless scheduled retries. | `REM-01`, `REM-05` **PASS** |
| **TEST-03** | Invalid-format guardian emails and synthetic placeholder emails were not clearly distinguished from missing emails. | Upgraded `resolveResultNotificationRecipientEmail()` to return structured diagnostics (`VALID`, `MISSING`, `INVALID_FORMAT`, `PLACEHOLDER_DOMAIN`). Outbox records `INVALID_GUARDIAN_EMAIL` with `emailDiagnosticReason` separately from `NO_GUARDIAN_EMAIL`. | `REM-04` **PASS** |
| **TEST-05** | Provider acceptance was inaccurately labeled `DELIVERED` on the direct endpoint, and outbox did not capture `providerMessageId`, classify permanent bounces vs transient errors, or retry partial failures safely. | Standardized explicit delivery statuses across all code paths: `QUEUED`/`PENDING`, `ACCEPTED` (`deliveryConfirmed: false`, with `provider`, `providerMessageId`, `providerResponse`), `BOUNCED` (permanent 5xx SMTP/provider rejection — no futile retry), `FAILED` (transient 4xx/5xx/network — re-queued with bounded exponential backoff up to `maxAttempts`, skipping already-`ACCEPTED` students on retry), `NO_GUARDIAN_EMAIL`, `INVALID_GUARDIAN_EMAIL`, and `UNCONFIGURED`. Removed all misleading `DELIVERED` claims where inbox delivery is not confirmed by provider webhooks. | `REM-01`, `REM-05`, `REM-06`, `REM-08` **PASS** |
| **TEST-06** | Unpublish -> reopen -> republish (`preparationCycle >= 2`) reused the static Cycle-1 `outboxEventId` and skipped sending updated-result notifications to parents. | Scoped `outboxEventId` and `email_dispatches` idempotency keys by `preparationCycle` (Cycle 1 preserves `pub_${examId}_${class}_${section}` for backward compatibility; Cycle `>= 2` uses `pub_${examId}_c${preparationCycle}_${class}_${section}`). Unpublishing triggers zero parent emails; republishing in Cycle 2 dispatches fresh updated-result notifications cleanly without duplicates. Outbox retry fails closed if the exam was unpublished before retry execution. | `REM-07` **PASS** |
| **TEST-08** | Guardian greeting could nest duplicate student greeting text and dynamic fields needed explicit HTML escaping across both endpoints. | Unified template construction in `buildResultPublicationEmailContent()` (`api/_lib/auth.ts`) with clean guardian greeting (`Dear Parent/Guardian of ...`) and `escapeEmailHtml()` applied to every dynamic HTML value (student name, guardian name, exam name, class, section, academic year, portal URL). | `REM-02`, `REM-08` **PASS** |
| **SEC-03** | Direct `/api/results/send-publication-emails` trusted request-body `guardianEmail` / student metadata instead of verified Firestore records. | Hardened both `server.ts` and `api/_handlers/results/send-publication-emails.ts` to ignore request-body email/student metadata and resolve active student + guardian email strictly from Firestore `/users/{uid}` (rejecting unverified students and unpublished exams, and enforcing Admin-only RBAC). | `REM-08`, `REM-09` **PASS** |

---

## 4. Standardized Delivery State Semantics

| State | Meaning | Confirmed Inbox Delivery? | Retry Behavior |
|---|---|---|---|
| `PENDING` / `PROCESSING` | Outbox event queued or actively processing in Firestore `notification_outbox`. | No | Processed inline on publish; retried via worker or `/api/internal/process-outbox`. |
| `ACCEPTED` | Email provider (Resend HTTPS API or SMTP MTA) accepted the message and returned a `providerMessageId`. | **No** (`deliveryConfirmed: false`) | Never retried (idempotent skip on retry). |
| `DELIVERED` | Reserved strictly for future verified provider webhook delivery confirmation. **Not emitted** on synchronous API/SMTP handoff. | Yes (only when webhook-confirmed) | Terminal. |
| `BOUNCED` | Permanent provider/SMTP rejection (e.g., SMTP `550` / invalid recipient mailbox). | No | Terminal; not retried to protect sender reputation. |
| `FAILED` | Transient failure (e.g., SMTP `421`, HTTP `429`/`5xx`, timeout/network error). | No | Re-queued with bounded exponential backoff (`attempts < maxAttempts`); transitions outbox to terminal `FAILED` once exhausted. |
| `NO_GUARDIAN_EMAIL` | Student has no guardian email configured; student login email is never used as fallback. | No | Terminal; zero dispatch attempts. |
| `INVALID_GUARDIAN_EMAIL` | Guardian email failed syntax validation (`INVALID_FORMAT`) or used a synthetic/placeholder domain (`PLACEHOLDER_DOMAIN`). | No | Terminal; zero dispatch attempts. |
| `UNCONFIGURED` | Neither `RESEND_API_KEY` nor complete SMTP credentials are configured. | No | Terminal until provider configuration is supplied. |

---

## 5. Verification & Regression Test Results

### 5.1 Targeted Remediation Verification (`tests/phase3_1_parent_email_remediation.ts`)
- **Result:** `9 PASS / 1 WARN / 0 FAIL` (Total: `10`)
- **Evidence:** `tests/phase3_1_evidence_parent_email_remediation/remediation_verification_redacted.json`
- `REM-01` (**PASS**): Resend-only provider path, serverless inline flush (`skipOutboxWorker: true`), `providerMessageId` capture, `ACCEPTED` + `deliveryConfirmed: false`.
- `REM-02` (**PASS**): Official sender `results@shikshantaracademy.edu.np`, exact subject `Examination Result Published`, required fields, clean greeting, `/result` portal link, zero marks/grades/GPA leaked.
- `REM-03` (**PASS**): `@shikshantaracademy.edu.np` guardian email accepted; missing guardian email -> `NO_GUARDIAN_EMAIL` (zero fallback to student login); strict cross-student privacy.
- `REM-04` (**PASS**): Malformed email and synthetic `@shikshantar.edu.np` alias -> `0` dispatches, recorded `INVALID_GUARDIAN_EMAIL` with `INVALID_FORMAT` / `PLACEHOLDER_DOMAIN`.
- `REM-05` (**PASS**): Partial transient SMTP `421` failure -> outbox re-queued to `PENDING` (`attempts=1`) -> `/api/internal/process-outbox` RBAC verified (`unauth=401`, `student=403`, `CRON_SECRET=200`) -> recovered failing student to `ACCEPTED` with `messageId` and `0` duplicates for already-accepted student.
- `REM-06` (**PASS**): Permanent SMTP `550` -> `BOUNCED` (no futile retries); persistent transient `421` -> terminal outbox `FAILED` at `maxAttempts`.
- `REM-07` (**PASS**): Duplicate publish blocked (`409`); Cycle-1 direct repeat skipped (`2/2`); unpublish sent `0` emails (`cycle -> 2`); Cycle-2 republish dispatched `2` updated-result emails via `pub_..._c2_8_A`; Cycle-2 repeat skipped (`2/2`).
- `REM-08` (**PASS**): Direct endpoint RBAC (`403` for student/teacher) & draft exam block (`400`); request-body `guardianEmail` override ignored in favor of verified Firestore record; unverified student skipped (`SKIPPED_UNVERIFIED_STUDENT`); HTML escaped; `status="ACCEPTED"` with `deliveryConfirmed=false` (never `DELIVERED`).
- `REM-09` (**PASS**): Zero credential leaks across Firestore collections and API responses; Firestore rules block students from `notification_outbox` (`403`), `email_dispatches` (`403`), and other students' notifications (`403`) while allowing own notification (`200`).
- `REM-10` (**WARN**): External production email provider credentials (`RESEND_API_KEY` or `SMTP_*`) and `CRON_SECRET` are not configured in this local build environment; real external inbox delivery remains pending production configuration approval.

### 5.2 Regression Verification (Isolated Firebase Emulators)
- **Stage 8 Multi-Teacher Notification Workflow (`tests/phase3_1_stage8_notifications.ts`):** **26/26 PASS, 0 FAIL** (`tests/phase3_1_evidence_parent_email_remediation/regression_stage8/stage8_notifications_report.json`)
- **Stage 12 Result Management Lock & Academic Promotion Safety (`tests/phase3_1_stage12_result_lock_and_promotion_safety.ts`):** **45/45 PASS, 0 FAIL** (`tests/phase3_1_evidence_parent_email_remediation/regression_stage12/stage12_result_acceptance_report.json`)
- **TypeScript (`npx tsc --noEmit`), Production Build (`compile_applet`), & Lint (`lint_applet`):** **PASS**

---

## 6. Scope & File Integrity (SHA-256)

Only the minimum 4 files required for parent publication email remediation (plus the new verification script and evidence artifacts) were modified:

| File | Role | SHA-256 |
|---|---|---|
| `api/_lib/auth.ts` | Modified (Approved Scope) | `45cc7e419a7d7bae4cc68474abf16c60014a158b9399de93bfbe184c9e95db23` |
| `server.ts` | Modified (Approved Scope) | `d3ea7cca03e663cc212ba27f802dbbef9b212413691bfabf97c56f3b40f5a295` |
| `api/_handlers/results/send-publication-emails.ts` | Modified (Approved Scope) | `1beaf79b5d160a5dca6b77aa4c09e9c20d1c41608121fcd844ced8d1ee25953c` |
| `.env.example` | Modified (Docs Only, No Secrets) | `731d41272036181f3471dcbbe1b81dfc21b61c639368c196bc7716b6a3d30d9b` |

### Locked / Untouched Files Confirmed Unchanged
| File / Tree | Status | SHA-256 |
|---|---|---|
| `firestore.rules` | **UNCHANGED** | `f477503ac52142d6d2f947faddf84e338d00e73af8f4fa4afd80a05f044f4579` |
| `package.json` | **UNCHANGED** | `b4eeb460015fe1c2d253627b44167e5496293e3f5ce2ca14491935f98abcdebf` |
| `src/lib/reportCardPdfGenerator.ts` | **UNCHANGED** | `d595e4abc637267cc2b463e03c803155599b552691d7e23414f45306a56373ee` |
| `src/lib/notoDevanagariFonts.ts` | **UNCHANGED** | `9a073904c8bd98cb3322fa846ec81f25f699fd844933ab8add4688bbdf216e48` |
| Entire `src/` tree (aggregate) | **UNCHANGED** | `987b3551c4d13c840f7148ee0d56ba1e7c2e6c7926411b0a35fc23ded8e33c86` |

---

## 7. Remaining External Production Prerequisites (Required to Move from `CONDITIONAL PASS` to `PASS`)

Before production deployment or final full acceptance of Result Management:

1. **Configure Production Email Provider Credentials (Server-Side Only):**
   - **Recommended (Resend):** Set `RESEND_API_KEY` and `SMTP_FROM_RESULTS="results@shikshantaracademy.edu.np"` in production hosting secrets (e.g., Vercel Environment Variables), and complete DNS verification (**SPF**, **DKIM**, **DMARC**) for `shikshantaracademy.edu.np` in Resend.
   - **Alternative (SMTP):** Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM_RESULTS="results@shikshantaracademy.edu.np"` authorized to send as `results@shikshantaracademy.edu.np`.
2. **Configure Serverless Outbox Retry Cron:**
   - Set `CRON_SECRET` in production environment variables and schedule a periodic cron job (e.g., every 5 minutes) calling `GET` or `POST /api/internal/process-outbox` with header `Authorization: Bearer <CRON_SECRET>` so any transient provider failures automatically retry after exponential backoff.
3. **Controlled Staging/Production Inbox Verification:**
   - Once credentials and DNS are approved and provisioned, perform one controlled test publication using a dedicated school-owned test mailbox (never real parent addresses) to confirm end-to-end inbox receipt, DKIM/SPF alignment, and link accessibility.
4. **Optional Enhancement (Separate Approval):**
   - To confirm actual inbox `DELIVERED` vs post-acceptance `BOUNCED` events from Resend, add a verified Resend webhook endpoint in a future approved change.

---

## 8. Final Verdict

### **`CONDITIONAL PASS`**

The Parent Result Publication Email implementation satisfies all approved functional, privacy, reliability, and security requirements in isolated end-to-end testing with zero regressions across Result Management and Academic Promotion. Production email provider credentials, domain DNS verification (`shikshantaracademy.edu.np`), `CRON_SECRET` scheduling, and a controlled live-inbox test remain external dependencies awaiting separate approval before production deployment.
