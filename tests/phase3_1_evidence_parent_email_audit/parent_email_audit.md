# FINAL PARENT RESULT PUBLICATION EMAIL AUDIT
## Shikshantar Academy — Result Management

- **Audit Date (UTC):** 2026-11-28
- **Audit Scope:** Read-only end-to-end inspection + isolated Firebase Auth/Firestore emulator (`demo-shikshantar-test`) + in-process local loopback RFC-5321 SMTP test server (`127.0.0.1`).
- **Safety Verification:** Zero source code modifications, zero Firestore rule changes, zero production Firebase access, zero real parent emails sent (`externalEmailsSent: 0`, `realParentsContacted: 0`), zero secrets printed or persisted.
- **Final Verdict:** **`PARTIALLY IMPLEMENTED`**

---

## 1. Executive Summary

A real server-side parent result publication email pipeline **exists** in Shikshantar Academy's Result Management module (`POST /api/results/publish` → `notification_outbox` → `processNotificationOutbox()` → `nodemailer` SMTP → `publication_email_dispatches` & `notifications`). Under isolated emulator testing with a local loopback SMTP test server, publishing an approved exam automatically enqueues the outbox event, strictly resolves parent/guardian emails (never falling back to student login emails), isolates each parent's email to their own child, omits private marks/grades in favor of a login-protected `/result` link, blocks non-admin roles (`403`) and draft exams (`400`), and prevents duplicate publication emails (`409` + idempotency locks).

However, the end-to-end audit uncovered **7 verified defects/gaps** that prevent parents from reliably receiving publication emails in production:
1. **No email provider configured in current runtime, and `RESEND_API_KEY` (recommended in `.env.example`) is ignored** by both `processNotificationOutbox()` and `/api/results/send-publication-emails`.
2. **Vercel serverless fire-and-forget hazard:** `api/index.ts` disables the 30-second outbox worker (`skipOutboxWorker: true`) while `/api/results/publish` invokes `void processNotificationOutbox()` without `await` — risking silent mid-flight termination on serverless platforms with no cron/worker to drain stuck outbox events.
3. **Failed emails are never retried:** Per-student SMTP failures (`550` rejection) are caught and logged on `notifications/{id}`, but `notification_outbox/{eventId}` is still marked `status: 'COMPLETED', lastError: null, attempts: 0`.
4. **Missing Academic Year & nested double greeting** in outbox email subject/text/HTML (`server.ts:9594-9596`).
5. **Provider `messageId` and SMTP response are discarded** (`await transporter.sendMail(...)` ignores its return value), and no bounce/delivery webhook tracking exists.
6. **Direct endpoint `/api/results/send-publication-emails` security & status defects:** trusts request-body `guardianEmail` before Firestore `/users/{studentUid}`, interpolates names into HTML without escaping, and labels SMTP acceptance as `DELIVERED`.
7. **Diagnostic & republish gaps:** invalid parent email syntax is collapsed into `NO_GUARDIAN_EMAIL` (with `emailError: null`), `@shikshantar.edu.np` is blocked by `PLACEHOLDER_EMAIL_DOMAINS`, and republishing after an unpublish permanently suppresses re-notification even after marks are corrected.

---

## 2. Complete End-to-End Implementation Trace

| Stage | Location | Observed Behavior |
|---|---|---|
| **1. Admin Publish UI** | `src/components/admin/ResultPreparationTab.tsx:1939-2010`, `ViewManageTab.tsx:346-407`, `ManualEntryTab.tsx:1378-1433` | Calls `POST /api/results/publish` with Bearer ID token. Does **not** call `/api/results/send-publication-emails` or legacy `src/lib/emailService.ts:sendGuardianResultPublicationEmail()`. Note: `ResultPreparationTab.tsx:2004` hardcodes `{ totalSent: 0, failedCount: 0, smtpConfigured: true }` in UI feedback without checking real server SMTP state. |
| **2. Publication API** | `server.ts:4817-5139` (`POST /api/results/publish`) | Admin-only (`requireAdminAuth`), enforces `status === 'APPROVED'`, blocks duplicate publish (`409`), recalculates Nepal CDC grades/GPA server-side, writes `exams`, `resultSummary`, `results`, `results_secure`, and creates durable outbox doc `notification_outbox/pub_${examId}_${normClass}_${cleanSection}` (`status: 'PENDING'`). |
| **3. Notification Trigger** | `server.ts:5126-5128`, `server.ts:9710-9712`, `api/index.ts:7` | Fires `void processNotificationOutbox()` **non-blockingly** (unawaited) before returning HTTP 200. Long-lived Node server also polls every 30s (`setInterval`), **but Vercel (`api/index.ts:7`) sets `skipOutboxWorker: true`**, leaving no background polling worker. |
| **4. Parent Email Lookup** | `server.ts:9511`, `api/_lib/auth.ts:899-942` (`resolveResultNotificationRecipientEmail`) | Reads authoritative Firestore `/users/{studentUid}` (filtered by valid enrollment/profile for class, section, and canonical academic year). Strictly checks `guardianEmail`, `parentEmail`, `fatherEmail`, `motherEmail` — **never** falls back to student login `email`. Validates format + rejects `PLACEHOLDER_EMAIL_DOMAINS`. |
| **5. Idempotency Lock** | `server.ts:9546-9604` | Atomically claims `publication_email_dispatches/{examId}_{studentUid}_{recipientEmail}` via `.create()`. Releases lock on SMTP error so retry would be safe; writes mirror lock by `studentIdentifier`. |
| **6. Email Generation** | `server.ts:9533-9597` | Generates plain-text + HTML email containing student name, guardian name, exam name, class, privacy notice, and login-protected `${APP_URL}/result` button. **Omits Academic Year (`canonicalExamYear`)** and does not HTML-escape interpolated strings. |
| **7. Provider & Config** | `api/_lib/auth.ts:756-884`, `server.ts:9522-9527` | Uses `nodemailer` SMTP (`SMTP_USER`, `SMTP_PASSWORD`/`SMTP_PASS`, optional `SMTP_HOST`/`SMTP_PORT`/`SMTP_SECURE`, defaults to `smtp.gmail.com:465`). **Ignores `RESEND_API_KEY`** (`transportOptions: null`), unlike security alerts (`server.ts:7328`). |
| **8. Delivery Logging** | `server.ts:9598-9638` | Updates `publication_email_dispatches` (`status: 'SENT'`, `sentAt`) and `notifications/{sha256}` (`emailStatus: 'SENT' | 'FAILED' | 'NO_GUARDIAN_EMAIL' | 'UNCONFIGURED'`, `emailError`). **Discards SMTP `info.messageId` and provider response.** |
| **9. Secondary Direct Route** | `server.ts:2098-2274`, `api/_handlers/results/send-publication-emails.ts` | Admin-only, requires published exam, checks `publication_email_dispatches`. **Not called by current UI**, yet remains live and trusts client-supplied `guardianEmail` before checking Firestore `/users/{uid}`. |

---

## 3. Delivery State Distinction

| Delivery State | Verified Status in Audit | Evidence |
|---|---|---|
| **Triggered** | **CONFIRMED (Emulator)** | `POST /api/results/publish` immediately enqueues `notification_outbox/pub_...` and invokes `processNotificationOutbox()`. |
| **Queued** | **CONFIRMED (Emulator)** | Durable `notification_outbox` doc created in Firestore batch with `status: 'PENDING'`, `eventType: 'RESULT_PUBLISHED'`. |
| **Accepted by email provider** | **CONFIRMED ONLY ON LOCAL LOOPBACK SMTP SINK** | Local RFC-5321 SMTP server (`127.0.0.1`) returned `250 2.0.0 OK` for 2 valid parent emails. **Not verified on a real external SMTP/Resend provider** because no live SMTP credentials exist in this environment (and `RESEND_API_KEY` is unsupported by this pipeline). |
| **Delivered (to parent inbox)** | **NOT CONFIRMED** | No real external provider delivery, no inbox verification, no delivery webhook/DSN tracking, and provider `messageId` is discarded. (Direct endpoint falsely labels SMTP acceptance as `DELIVERED`.) |
| **Bounced or failed** | **PARTIALLY HANDLED** | Synchronous SMTP `550` failure is caught, lock is released, and `notifications.emailStatus = 'FAILED'` + `emailError` are saved — **but** outbox marks event `COMPLETED` with zero retry, and async post-acceptance bounces are untracked. |

---

## 4. Test Matrix (Isolated Emulator + Local Loopback SMTP)

Execution artifact: `tests/phase3_1_evidence_parent_email_audit/audit_execution_redacted.json`
Totals: **16 checks executed — 9 PASS, 3 WARN, 4 FAIL, 0 NOT IMPLEMENTED**

| ID | Check | Status | Verified Result & Evidence |
|---|---|---|---|
| **CONFIG-01** | Runtime Provider Config & Resend Compatibility | **FAIL** | Runtime env has `SMTP_HOST=false`, `SMTP_USER=false`, `SMTP_PASSWORD=false`, `RESEND_API_KEY=false`. Tested `getSmtpTransportConfig()` with only `RESEND_API_KEY`: returns `configured: true, transportOptions: null`, causing result emails to fail as `UNCONFIGURED` / HTTP `503`. |
| **TEST-01** | Publish Result Triggers Outbox & Provider Acceptance | **WARN** | HTTP `200`, `notification_outbox` transitioned `PENDING` → `COMPLETED`, local SMTP accepted 2 parent emails, `notifications.emailStatus = 'SENT'`. **WARN:** Provider `messageId` is not saved, and Vercel serverless runs unawaited `void processNotificationOutbox()` with `skipOutboxWorker: true`. |
| **TEST-02** | Correct Recipient (Parent Only, Never Student Login) | **PASS** | SMTP `RCPT TO` sent exclusively to registered `guardianEmail` (`pa***@audit-sink.test`). Zero emails sent to any student login email (including Student C who lacked a guardian email). |
| **TEST-03** | Correct Content (Student, Class, Exam, Academic Year, Privacy) | **FAIL** | Subject/text/HTML contain student name (`Aarav Sharma`), guardian name (`Ramesh Sharma`), exam name (`First Terminal Examination`), class (`Class 8`), login-protected `/result` link, and zero leaked marks/GPA. **FAIL:** Academic year (`2082`) is **missing** from subject, text, and HTML in `processNotificationOutbox()`, and HTML nests `"Dear Aarav Sharma, your result..."` beneath `"Dear Ramesh Sharma,"`. |
| **TEST-04** | Missing Parent Email Handled Safely | **PASS** | Student C (`guardianEmail: ''`) recorded `emailStatus: 'NO_GUARDIAN_EMAIL'`, zero crash, and did not block delivery for Students A & B. |
| **TEST-05** | Invalid Parent Email Handled Safely | **WARN** | Malformed (`not-an-email-address@@bad`) and placeholder (`@example.com`) caused 0 SMTP attempts and 0 crashes. **WARN:** Silently collapsed into `NO_GUARDIAN_EMAIL` (`emailError: null`) instead of `INVALID_GUARDIAN_EMAIL`; `@shikshantar.edu.np` is also blocked by `PLACEHOLDER_EMAIL_DOMAINS`. |
| **TEST-06** | Provider Failure Handled, Logged & Retried | **FAIL** | Local SMTP `550 5.1.1 Mailbox unavailable` logged `emailStatus: 'FAILED'` + `emailError` on `notifications` and released idempotency lock. **FAIL:** `notification_outbox` still transitioned to `status: 'COMPLETED', lastError: null, attempts: 0`, preventing automatic retry. |
| **TEST-07** | Duplicate Publication Request | **PASS** | Repeat `POST /api/results/publish` blocked with HTTP `409`; repeat `POST /api/results/send-publication-emails` returned `totalSent: 0, skippedCount: 2` (`SKIPPED_ALREADY_SENT`); 0 duplicate emails sent. |
| **TEST-08** | Republish After Unpublish | **WARN** | Re-approve (`200`) + republish (`200`) reset `notification_outbox` to `PENDING` → `COMPLETED`, sending `0` emails because `publication_email_dispatches` (keyed without `preparationCycle`) and `notifications.emailStatus === 'SENT'` permanently suppress re-notification even if corrected marks were republished. |
| **TEST-09** | Unpublish Result | **PASS** | `POST /api/results/unpublish` returned HTTP `200`, enqueued 0 outbox docs, and sent 0 emails. |
| **TEST-10** | Two Different Students Isolation | **PASS** | Parent A received strictly Student A's details (`aLeaksB: false`); Parent B received strictly Student B's details (`bLeaksA: false`). |
| **SEC-01** | Non-Admin Role Restriction | **PASS** | Student and Teacher tokens blocked with HTTP `403` on both `/api/results/publish` and `/api/results/send-publication-emails`; 0 emails sent. |
| **SEC-02** | Draft / Unpublished Exam Blocked | **PASS** | Both `/api/results/publish` and `/api/results/send-publication-emails` rejected `DRAFT` exam with HTTP `400`; 0 emails sent. |
| **SEC-03** | Direct Endpoint Authority, HTML Escaping & Status | **FAIL** | `POST /api/results/send-publication-emails` sent to spoofed request-body `guardianEmail` instead of Firestore `/users/{uid}` (`clientOverrideSucceeded: true`), injected raw HTML (`<b>Evil</b>`, `<script>...`) unescaped (`htmlInjectedUnescaped: true`), and returned misleading `status: 'DELIVERED'` (`reportsMisleadingDelivered: true`). |
| **SEC-04** | Zero Secrets in Firestore or API Responses | **PASS** | Scanned `notification_outbox`, `notifications`, `publication_email_dispatches`, `audit_logs`, and all HTTP responses: 0 SMTP credential leaks. |
| **SEC-05** | Firestore Rules Access Protection | **PASS** | Student token blocked (`403`) from reading `notification_outbox`, `publication_email_dispatches`, and another student's `notifications/{id}`; allowed (`200`) to read own notification. |

---

## 5. Documented Defects & Minimal Recommended Fixes (Pending Approval)

> No source files were modified during this audit. All fixes below await explicit user approval.

### Defect 1 — Resend API Key Ignored by Result Publication Email Pipeline
- **Files & Functions:** `server.ts:9522-9614` (`processNotificationOutbox`), `server.ts:2118-2252` (`/api/results/send-publication-emails`), `api/_handlers/results/send-publication-emails.ts:45-165`
- **Root Cause:** `.env.example` promotes `RESEND_API_KEY` as the primary provider, and `getSmtpTransportConfig()` returns `{ configured: true, resendApiKey, transportOptions: null }` when only `RESEND_API_KEY` is set. Both result email paths require `Boolean(smtpConfig.transportOptions)` and never call Resend's REST API (`https://api.resend.com/emails`), unlike `server.ts:7328`.
- **Minimal Recommended Fix:** Extract a shared server-side `sendTransactionalEmail()` helper that tries Resend HTTPS API first when `smtpConfig.resendApiKey` is set (returning `{ provider: 'resend', messageId }`) and falls back to `nodemailer` SMTP when `smtpConfig.transportOptions` is present (returning `{ provider: 'smtp', messageId: info.messageId, response: info.response }`). Configure real production credentials (`RESEND_API_KEY` with verified domain DNS or valid `SMTP_HOST`/`SMTP_USER`/`SMTP_PASSWORD`) in deployment secrets.

### Defect 2 — Serverless Fire-and-Forget Outbox Termination Hazard (Vercel)
- **Files & Functions:** `api/index.ts:7`, `server.ts:5126-5128` (`/api/results/publish`), `server.ts:9710-9712`
- **Root Cause:** `api/index.ts` passes `skipOutboxWorker: true` (disabling `setInterval`), and `/api/results/publish` calls `void processNotificationOutbox()` without awaiting it. On Vercel Serverless Functions, unawaited promises are frozen/killed once the HTTP response finishes.
- **Minimal Recommended Fix:** On serverless (`process.env.VERCEL` or `options?.skipOutboxWorker`), either await bounded outbox execution (e.g., `await Promise.race([processNotificationOutbox(), timeout(6000)])`) or use Vercel `waitUntil()` + an authenticated scheduled cron endpoint (`POST /api/internal/process-outbox` protected by `CRON_SECRET`) to drain pending/retryable outbox events reliably.

### Defect 3 — Outbox Marks Event `COMPLETED` When Per-Student Email Delivery Fails
- **Files & Functions:** `server.ts:9605-9657` (`processNotificationOutbox`)
- **Root Cause:** Per-student `mailErr` is caught inside the student loop and never rethrown or tracked in a failure counter, so Step 5 unconditionally marks `notification_outbox/{eventId}` as `status: 'COMPLETED', lastError: null`. Transient SMTP outages permanently drop parent emails with zero retries.
- **Minimal Recommended Fix:** Track `retryableFailureCount` in the student loop; if `retryableFailureCount > 0`, throw a summary error (or transition the outbox doc to `PENDING` with `attempts + 1` and exponential `nextRetryAt` backoff up to `maxAttempts`). Already-sent students are skipped safely on retry via `publication_email_dispatches`.

### Defect 4 — Missing Academic Year & Double Greeting in Outbox Email Copy
- **Files & Functions:** `server.ts:9533-9534`, `server.ts:9594-9596` (`processNotificationOutbox`)
- **Root Cause:** `canonicalExamYear` is stored on `claimPayload` and `notifications` but omitted from `subject`, `text`, and `html`. In `html`, `<p>Dear <strong>${student.guardianName}</strong>,</p>` is immediately followed by `<p>${message}</p>` (`Dear ${student.name}, your result...`).
- **Minimal Recommended Fix:** Include `Session ${canonicalExamYear} BS` in `subject`, `text`, and `html`, and replace `<p>${message}</p>` in the parent email HTML with a parent-addressed sentence matching `text`.

### Defect 5 — Provider `messageId` and SMTP Delivery Response Not Recorded
- **Files & Functions:** `server.ts:9590-9604`, `server.ts:2231-2252`, `api/_handlers/results/send-publication-emails.ts:144-160`
- **Root Cause:** `const info = await transporter.sendMail(...)` is not captured, leaving no provider correlation ID for support, bounce reconciliation, or audit verification.
- **Minimal Recommended Fix:** Persist `provider`, `providerMessageId: info.messageId || null`, and `providerResponse: String(info.response || '').slice(0, 200)` on `publication_email_dispatches` and `notifications`, and rename status from `'DELIVERED'` to `'ACCEPTED_BY_PROVIDER'` (or `'SENT'`) until webhook delivery confirmation is integrated.

### Defect 6 — Direct `/api/results/send-publication-emails` Trusts Request-Body Email & Lacks HTML Escaping
- **Files & Functions:** `server.ts:2141-2245`, `api/_handlers/results/send-publication-emails.ts:68-153`, `server.ts:9596`
- **Root Cause:** The direct endpoint resolves `req.body.students[].guardianEmail` *before* reading Firestore `/users/{studentUid}`, and neither endpoint HTML-escapes interpolated names (`guardianName`, `studentName`, `examType`).
- **Minimal Recommended Fix:** Always load authoritative `/users/{studentUid}` server-side FIRST (ignoring client-supplied email overrides when `studentUid` exists), apply an `escapeHtml()` helper to all HTML interpolations in both outbox and direct templates, and ensure `status: 'ACCEPTED'` (not `'DELIVERED'`).

### Defect 7 — Invalid Email Diagnostics, School Domain Filter & Republish Policy
- **Files & Functions:** `api/_lib/auth.ts:900-942`, `server.ts:9543-9556`, `server.ts:5083`
- **Root Cause:** (a) Malformed addresses return `{ email: '', source: '' }` identically to empty fields (`NO_GUARDIAN_EMAIL`); (b) `shikshantar.edu.np` is listed in `PLACEHOLDER_EMAIL_DOMAINS`; (c) `publication_email_dispatches` ignores `preparationCycle`, silently suppressing emails on republish after mark corrections.
- **Minimal Recommended Fix:** (a) Return a distinct reason (`INVALID_GUARDIAN_EMAIL` vs `NO_GUARDIAN_EMAIL`) when a non-empty guardian email fails validation; (b) review whether `@shikshantar.edu.np` should only be excluded for synthetic student login addresses rather than legitimate staff-parent mailboxes; (c) decide school policy on republish (either explicitly document "notify once per exam" or allow an opt-in "Notify parents of corrected result" checkbox keyed by `preparationCycle`).

---

## 6. Baseline Integrity Verification (Unmodified Source Hashes)

```
ef787afcf19557461e8d9291ea8403f472a929df012214a395b61e8bfd67ef36  server.ts
f477503ac52142d6d2f947faddf84e338d00e73af8f4fa4afd80a05f044f4579  firestore.rules
b4eeb460015fe1c2d253627b44167e5496293e3f5ce2ca14491935f98abcdebf  package.json
c5cd5e55e44b638536c144215ff47816a56b649cb86752877f634b66f5bc6319  api/index.ts
16e483a6d16d7bdd3b7fc3b018cfa67c38405d6362bf0015f5915dbc66a45f25  api/_lib/auth.ts
66aba08ff224fd65bb7f75659cb9745b4da07a0183b2fa7fe5072b95151b0924  api/_handlers/results/send-publication-emails.ts
```
