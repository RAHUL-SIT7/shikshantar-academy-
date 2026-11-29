# FINAL COMPREHENSIVE ADVERSARIAL AUDIT REPORT
## Shikshantar Academy ERP — Result Management, Academic Promotion & Parent Digest V2

- **Audit Date (UTC):** `2026-11-28`
- **Audit Scope:** Independent adversarial verification across Result Management (Share Mode & Standalone Mode), Nepal CDC Grading Engine, Academic Promotion, PDF Report Cards, Parent Email Remediation, Parent Digest V2, Security & Access Control, Stress/Concurrency (up to 300 students / 150 guardians), 5-Viewport Responsive UI, Email Content/Privacy, and Deployment Readiness.
- **Baseline Integrity:** **100% PRESERVED** — All 29 frozen source, locked, and historical evidence files verified byte-for-byte against `tests/phase3_1_evidence_parent_digest_v2/final_freeze_integrity_manifest.json` (`29/29 match, 0 mismatches`). Zero source edits, zero existing test edits, zero Firestore rules edits, zero `package.json` edits, zero production Firebase writes, zero real external emails sent, zero deployments, and zero Git operations.
- **Final Verdict:** **`CONDITIONALLY ACCEPTED`**

---

## 1. Readiness Verdict Breakdown

| Dimension | Status | Rationale |
| :--- | :---: | :--- |
| **Core Functional Code Correctness** | **STRONG WITH 2 TARGETED DEFECTS** | Grading engine (`35%` independent TH/PR, strict NG Option A, 200-case property tests), PDFs (`14/14`), Stage 8 notifications (`26/26`), Stage 12 Result Lock & Promotion (`45/45`), Parent Digest V2 (`34 PASS / 1 WARN / 0 FAIL`), 10-child consolidation, and 300-student / 150-guardian bulk publish stress tests all passed with zero duplicates and zero missing emails. However, **2 HIGH-severity defects** (`DEF-P4-TEACHER-NOTICE-IDOR` and `DEF-P3-SWEEP-RETRY-STRANDED`) were empirically reproduced and require a small targeted remediation stage. |
| **Staging Readiness** | **CONDITIONAL (REMEDIATE 2 HIGH DEFECTS FIRST)** | Remediate the teacher access-control gap on `/api/student/published-results` & `/api/student/publication-notices` and add `retryable` / `nextRetryAt` persistence on `guardian_email_digests` failed sweep transitions before staging sign-off. |
| **Production Readiness** | **NOT YET PRODUCTION-READY** | Pending: (1) remediation of the 2 HIGH defects, (2) configuring `RESEND_API_KEY` (or SMTP) and verifying `SPF`/`DKIM`/`DMARC` for `shikshantaracademy.edu.np`, (3) configuring production `APP_URL`, (4) adding a scheduled Cron trigger (`vercel.json` crons or external scheduler with `CRON_SECRET`) for `/api/internal/process-outbox`, (5) upgrading vulnerable dependencies (`jspdf`, `nodemailer`), (6) hardening CORS allowlist & `400` doc-ID validation, and (7) controlled live smoke test to school-owned inboxes. |

> **Honesty Statement:** No software system can be claimed 100% error-free. Passing prior test suites did not guarantee absence of defects — independent adversarial testing uncovered real security, reliability, scalability, and UI defects documented below.

---

## 2. Phase 0 — Baseline Protection Verification

- Verified `tests/phase3_1_evidence_parent_digest_v2/final_freeze_integrity_manifest.json` and `final_freeze_acceptance_report.md` before and after all audit runs.
- **Post-audit SHA-256 verification:** `29 / 29` files matched exact byte lengths and SHA-256 digests (`0` drift), including `server.ts` (`e8850a76e0c3f21908c85fd398e97c2f61c411855637de24b43c55d507b495ad`), `api/_lib/parentDigestEngine.ts` (`33b2ecef31f4d7ce87f37a4aff8c8b7bde958c132b8aa44056d43418de989193`), `firestore.rules` (`f477503ac52142d6d2f947faddf84e338d00e73af8f4fa4afd80a05f044f4579`), and `package.json` (`b4eeb460015fe1c2d253627b44167e5496293e3f5ce2ca14491935f98abcdebf`).
- Isolated test infrastructure used exclusively: Firebase Auth Emulator (`127.0.0.1:9098`), Firestore Emulator (`127.0.0.1:8085`, project `demo-shikshantar-test`), in-process loopback Resend HTTP server, in-process loopback RFC-5321 SMTP server, and headless Playwright Chromium.

---

## 3. Phase 1 — Existing Test Inventory & Execution Results

| Suite | Command | Exit | Duration | PASS | WARN | FAIL | Notes |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **Parent Digest V2** | `npx tsx tests/phase3_1_parent_digest_v2.ts` | `0` | 83.8s | 34 | 1 | 0 | `DG-35` WARN = live production email boundary |
| **Stage 8 Notifications (clean emulator)** | `npx tsx tests/phase3_1_stage8_notifications.ts` | `0` | ~45s | 26 | 0 | 0 | First run hit `403` due to leftover `2082` year in shared emulator; clean emulator run passed `26/26` |
| **Stage 9 Report Card PDFs** | `npx tsx tests/phase3_1_stage9_pdfs.ts` | `0` | ~38s | 14 | 0 | 0 | All A4 layout, logo, CDC 35%, NG, remarks, and snapshot checks passed |
| **Stage 12 Result Lock & Promotion** | `npx tsx tests/phase3_1_stage12_result_lock_and_promotion_safety.ts` | `0` | 59.3s | 45 | 0 | 0 | Full Result + Promotion + Rules regression passed `45/45` |
| **Parent Email Remediation (v1)** | `npx tsx tests/phase3_1_parent_email_remediation.ts` | `1` | 8.3s | 6 | 1 | 3 | Expected copy deltas (`REM-02`, `REM-05`, `REM-07` Nepali-first subject/greeting/republish); `REM-10` WARN |
| **Stage 13A Remediation Verification** | `npx tsx tests/phase3_1_stage13a_remediation_verification.ts` | `1` | ~150s | 33 | 0 | 22 | `S13-STRESS-01` + `S13-STRESS-02` exhausted the 30 req/min rate limiter on `/api/academic/execute-promotion` (`429` cascade on 20 checks); `S13A-TARGET-08` flagged expected `server.ts` Digest V2 hash delta. All grading, historical, PDF, Devanagari, and atomic duplicate-roll checks (`S13A-TARGET-01..07`) + nested Stage 12 (`45/45`) passed |
| **Academic Promotion Unit Suite** | `npx tsx test_academic_promotion.ts` | `0` | 2.0s | 57 | 0 | 0 | 100% PASS |
| **Personalized Remark Engine** | `npx tsx tests/test_personalized_remark_engine.ts` | `0` | 2.2s | 58 | 0 | 0 | 100% PASS |
| **Custom Subject Management** | `npx tsx test_custom_subject_management.ts` | `0` | 1.9s | 52 | 0 | 0 | 100% PASS |
| **Report Card Remediation** | `npx tsx test_report_card_remediation.ts` | `0` | 1.2s | 18 | 0 | 0 | 100% PASS |
| **Academic Year Concurrency** | `npx tsx tests/test_academic_year_concurrency.ts` | `0` | 2.0s | 17 | 0 | 0 | 100% PASS |
| **Phase 2.1 Firestore Rules** | `npx tsx tests/test_phase2_1_firestore_rules.ts` | `0` | 22.5s | 10 | 0 | 0 | 100% PASS |
| **Legacy Pre-Stage-12 Unit Suites (5 files)** | `test_phase2_1_core_engine.ts`, `test_subject_configuration.ts`, `test_academic_year_system.ts`, `test_class_result_matrix.ts`, `test_security_hardening.ts` | `1` | 2-3s ea | 134 | 0 | 9 | All 9 failures are superseded pre-Stage-12 policy assertions (Class Teacher publish removed -> Admin-only; canonical exam IDs uppercased; unapproved provisional ranks removed -> `null`) |

---

## 4. Prioritized Defects & Findings (Reproduced Empirically)

### HIGH-1 (`DEF-P4-TEACHER-NOTICE-IDOR`) — Unassigned Teacher Can Read Any Student's Published Results & Publication Notices
- **Category:** Security / Broken Access Control (Server-Side Bypass of Firestore Rules)
- **Affected Files:** `server.ts:6631-6660` (`GET /api/student/published-results`) and `server.ts:6848-6858` (`GET /api/student/publication-notices`)
- **Root Cause:** Both routes treat `authUser.role === 'teacher'` identically to `authUser.role === 'admin'`, resolving any `?studentId=` (UID, `studentId`, `permanentStudentId`, or `rollNo`) via Firebase Admin SDK without verifying teacher class/section/academic-year authorization (`isStrictClassTeacherAuthorized` / `isStrictSubjectTeacherAuthorized`). Meanwhile, `firestore.rules` explicitly enforces `isAuthorizedTeacherForClass` on `results`/`resultSummary`/`results_secure` and denies teachers on `notifications`.
- **Exact Reproduction Steps:**
  1. Seed active student `adv_stu_1` in Class `3`, Section `A` (`2082 BS`) with published First Terminal results.
  2. Authenticate as teacher `adv_teacher_unassigned` assigned solely to Class `9`, Section `B` (Nepali).
  3. Request `GET /api/student/published-results?studentId=adv_stu_1` with the Class 9-B teacher's Bearer token -> **Returns HTTP 200** with Class 3-A student's complete marks, grades, and GPA.
  4. Request `GET /api/student/publication-notices?studentId=adv_stu_1` with the same token -> **Returns HTTP 200** with the publication notice and guardian greeting (`"आदरणीय अभिभावकज्यू (श्री सुरक्षा अभिभावक),"`).
- **Impact:** Any teacher account can view academic results and guardian names of every student across all classes in the school.
- **Recommended Remediation (Separate Stage):** Verify target student's class/section/year against the teacher's active assignments (or restrict teacher queries to assigned classes/sections only), returning `403 Forbidden` for unassigned students.

### HIGH-2 (`DEF-P3-SWEEP-RETRY-STRANDED`) — Unblocked `WAITING_FOR_SIBLINGS` Digest Permanently Stranded on Transient 503/Timeout
- **Category:** Reliability / Parent Digest V2 Delivery Guarantee
- **Affected Files:** `api/_lib/parentDigestEngine.ts:1187-1202` and `server.ts:10994-10999`
- **Root Cause:** When `processParentDigestForExams` runs via the scheduled sweep (`forceEvaluateWaitingCycles`) and encounters a retryable provider error (e.g., Resend `503`), it writes `status: 'FAILED'` to `guardian_email_digests` **without** setting `retryable: Boolean(outcome.retryable)` or `nextRetryAt`. On subsequent cron sweeps, `server.ts:10996` requires `dd.retryable === true`, so the digest is skipped permanently.
- **Exact Reproduction Steps:**
  1. Seed 2 siblings (`sw_act` Class 3-A, `sw_tr` Class 5-A) sharing guardian `sweep.fail@adv.local`.
  2. Publish Class 3-A -> digest enters `WAITING_FOR_SIBLINGS` (`0` emails sent).
  3. Update `sw_tr` to `TRANSFERRED` (enrollment + user doc).
  4. Configure mock Resend to return `503 Service Unavailable`, then call `POST /api/internal/process-outbox` with `CRON_SECRET`. Digest transitions to `status: "FAILED"` with `retryable: undefined`.
  5. Restore mock Resend to `200 OK`, wait `>150ms`, and invoke `POST /api/internal/process-outbox` twice more.
  6. **Observed Result:** `recoveredEmails = 0`; digest remains permanently stuck in `status: "FAILED"`.
- **Impact:** Parents whose held digests unblock during a temporary email provider blip will never receive their consolidated result notification automatically.
- **Recommended Remediation (Separate Stage):** Persist `retryable: Boolean(outcome.retryable)`, `attempts: nextAttempts`, `maxAttempts: 5`, and exponential `nextRetryAt` on `digestRef` in `parentDigestEngine.ts:1188-1202`.

### HIGH-3 (`DEF-P10-DEPLOY-DEPS-CRON`) — Production Deployment Gaps: Missing Serverless Cron Schedule & Vulnerable Dependencies
- **Category:** Deployment & Dependency Security Readiness
- **Affected Files:** `vercel.json`, `api/index.ts`, `package.json`, `bun.lock`, `server.ts:2007,8759`
- **Findings:**
  1. **Missing Scheduled Outbox Drain:** `api/index.ts` sets `skipOutboxWorker: true` for Vercel serverless execution, and `vercel.json` defines **no `"crons"` entry** for `/api/internal/process-outbox`. Without an external scheduler or Vercel Cron sending `CRON_SECRET`, retries and sibling-unblock sweeps will never execute automatically in production.
  2. **Dependency Audit (`bun audit`):** `58` advisories (`2 critical, 14 high, 33 moderate, 9 low`), led by `jspdf@2.5.2` (2 critical, 8 high) and `nodemailer@6.10.1` (5 high, 20+ moderate).
  3. **Hardcoded Resend Endpoint in Non-Result Helpers:** `server.ts:2007` and `server.ts:8759` call `https://api.resend.com/emails` directly instead of reading `process.env.RESEND_API_URL`, which caused an unintended `401` outbound probe during local Playwright login when a mock `RESEND_API_KEY` was set (zero emails sent).

### MEDIUM-1 (`DEF-P7-HUB-SCALABILITY`) — Unbounded Full-Collection Scans on Bulk Publication Hub & $O(G \times S)$ Guardian Loop
- **Category:** Performance & Multi-Year Scalability
- **Affected Files:** `server.ts:6197-6203` (`GET /api/results/publication-hub`) and `api/_lib/parentDigestEngine.ts:628-638`
- **Details:** `GET /api/results/publication-hub` scans 100% of `results`, `exams`, `users (role==student)`, `publication_batches`, and `guardian_email_digests` on every load without `academicYear` filtering. `parentDigestEngine.ts` loops over all student docs for each affected guardian ($O(G \times S)$). While 300 students / 150 guardians completed in `10.66s` cleanly in emulator, multi-year growth (500–2,000 students × 3+ years) will degrade latency and Firestore read costs unless scoped by academic year and pre-indexed by guardian email.

### LOW-1 (`DEF-P4-PATH-TRAVERSAL-500`) — Malformed Document IDs (`../../`, `{$gt}`) Yield HTTP 500 Instead of HTTP 400
- **Affected Files:** `server.ts:5763, 6027, 6424, 6633, 6850`
- **Details:** Passing `examId: "../../users/adv_admin"` or `{ "$gt": "" }` to `publish-batch`, `publish-student`, `unpublish`, or `?studentId=` throws an unhandled Firestore `CollectionReference.doc()` validation error (`HTTP 500`). No data is accessed or mutated, but explicit `typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)` validation should return `400 Bad Request`.

### LOW-2 (`DEF-P4-CORS-SUBDOMAIN-WILDCARD`) — Broad `*.vercel.app` and `*.run.app` CORS Allowlist
- **Affected File:** `api/_lib/auth.ts:145-146`
- **Details:** `Origin: https://evil-attacker.vercel.app` receives `Access-Control-Allow-Origin: https://evil-attacker.vercel.app`. Bearer-token auth prevents cookie CSRF, but production CORS should allow only exact deployment hostnames (e.g., `shikshantaracademy.edu.np`, `www.shikshantaracademy.edu.np`, and exact configured `APP_URL`).

### LOW-3 (`DEF-P2-STALE-PARTIAL-UIDS`) — `exams.publishedStudentUids` Not Cleared on Unpublish
- **Affected File:** `server.ts` (`POST /api/results/unpublish`)
- **Details:** Unpublishing a `partialPublished` Standalone exam sets `published: false` and `partialPublished: false`, but leaves prior UIDs in `exams.publishedStudentUids`. Cycle-2 republish still succeeds cleanly because `resultSummary.published` and `preparationCycle` govern eligibility.

### LOW-4 (`DEF-P8-MOBILE-HEADER-AND-FLOATING-OVERLAP`) — Responsive Visual Overlaps Observed in Browser Screenshots
- **Evidence Screenshots:** `screenshots/portal_ne_small_mobile_360x800.png`, `screenshots/admin_bulk_small_mobile_360x800.png`, `screenshots/portal_ne_desktop_1440x900.png`
- **Observed Issues:**
  1. At `360px` width, top header text `SHIKSHANTAR ACADEMY BASTIPUR` collides with the Nepali date (`13 Mangsir 2083`).
  2. Fixed floating `"Calculator"` button overlaps `"Academic Promotion"` tab link on mobile Admin (`360px`/`390px`).
  3. Fixed floating `"Chat with Us"` button overlaps the student **GPA** card on desktop `/result` (`1440×900`).
  4. Zero horizontal overflow (`0px`) across all 5 tested viewports (`1440×900`, `1280×800`, `768×1024`, `390×844`, `360×800`), and extreme 60-character Devanagari names wrapped cleanly inside the notice card.

---

## 5. Verified Strengths & Adversarial Tests That PASSED

| Phase | Check ID | Verified Result |
| :--- | :--- | :--- |
| **Phase 2** | `P2-STANDALONE-PARTIAL-CYCLE`, `P2-STUDENT-ACCESS-AND-HISTORY` | Standalone individual publish (`200`), duplicate block (`409`), incomplete block (`400`), unpublish (`200`), Cycle-2 republish (`200`), strict student cross-access block (`403`), and audit logs verified. |
| **Phase 3** | `P3-TEN-CHILDREN` | **1 guardian with 10 children across Classes 1–10 (Sections A & B)**: Staggered batches (3, 6, 9 published) sent `0` emails; publishing child #10 sent **exactly 1 consolidated Nepali email** containing all 10 children (`emails/ten_child_digest_preview.html`). |
| **Phase 3** | `P3-EXEMPTION-AND-WITHDRAWAL` | Setting `examExemptions['2082_FIRST_TERMINAL'] = true` and `WITHDRAWN` status unblocked a held digest on cron sweep, including only the active child (`1` email). |
| **Phase 3** | `P3-CONCURRENT-WORKERS`, `P3-CONCURRENT-MULTI-CLASS-SIBLINGS` | **5 simultaneous cron workers + 3 repeated runs** -> **1 email**; concurrent multi-class publish for same 2-child guardian -> **1 consolidated email with both children**. |
| **Phase 4** | `P4-AUTH-AND-RBAC`, `P4-BODY-EMAIL-OVERRIDE`, `P4-CRON-SECRET`, `P4-FIRESTORE-RULES-SERVER-ONLY`, `P4-RATE-LIMIT` | Unauthenticated (`401`), fake token (`401`), `alg:none` JWT (`401`), missing role (`403`), suspended admin (`403`), student/teacher promotion (`403`), body `guardianEmail` override ignored, timing-safe `CRON_SECRET` enforced (`401`/`200`), direct Firestore reads on all 5 server-only collections + `resultSummary` tampering blocked (`403`), and rate limiter enforced (`429`). |
| **Phase 5** | `P5-GRADING` | All 16 CDC grade boundaries, exact 35% TH/PR independence (`26.25/75`, `8.75/25`, `26.24`->NG, `8.74`->NG), `0` vs `AB` vs `null`, invalid/negative/overflow rejection, strict NG Option A (`overallGpa: null`, `gpaDisplayText: "-"`), and **200 randomized property cases** passed `100%`. |
| **Phase 6** | `P6-API-FUZZING` | Malformed JSON, missing fields, wrong types, empty strings, `>50` batch cap, and 200KB ID cleanly rejected (`400`). |
| **Phase 7** | `P7-STRESS-10`, `50`, `100`, `300` | **10 students (5 guardians):** `724ms`, `0` dup, `0` miss · **50 students (25 guardians):** `2,257ms`, `0` dup, `0` miss · **100 students (50 guardians):** `4,438ms`, `0` dup, `0` miss · **300 students (150 guardians across 10 classes):** `10,664ms`, `505MB` RSS, `150/150` digests, `0` duplicates, `0` missing. |
| **Phase 8** | `P8-RESPONSIVE-5-VIEWPORTS` | `0px` horizontal overflow across `1440×900`, `1280×800`, `768×1024`, `390×844`, `360×800`; long Devanagari wrapping, English `?lang=en` toggle, slow-network load, and email logo enabled/blocked screenshots verified. |
| **Phase 9** | `P9-EMAIL-CONTENT-PRIVACY` | Verified official sender (`results@shikshantaracademy.edu.np`), reply-to, bilingual subject, logo, school address, Nepali greeting, HTML/XSS escaping (`&lt;script&gt;`), zero marks/GPA/grades/PII in email & URL, and Resend/SMTP parity. |

---

## 6. Evidence Artifacts Generated (Read-Only Audit Directory)

All new audit evidence is isolated in `tests/phase3_1_evidence_final_adversarial_audit/`:
- `final_adversarial_audit_report.md` & `final_adversarial_audit_report.json`
- `adversarial_audit_results.json` & `phase8b_admin_email_ui.json`
- `logs/phase1_unit_engine_runs.json`, `logs/adversarial_runner.log`, `logs/stage8_clean_rerun.log`, `logs/stage9_rerun.log`
- `emails/ten_child_digest_preview.html`, `emails/ten_child_digest_preview.txt`, `emails/xss_escaped_nepali_email.html`, `emails/xss_escaped_nepali_email.txt`
- `screenshots/`: 5-viewport Student `/result` (Nepali & English), 5-viewport Admin Bulk Publication Center, and 10-child Email (logo enabled & logo blocked)
- `regression_digest_v2/`, `regression_stage8/`, `regression_stage9/`, `regression_stage12/`, `regression_stage13a/`, `regression_v1_remediation/`
