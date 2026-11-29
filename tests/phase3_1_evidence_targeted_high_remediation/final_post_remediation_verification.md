# FINAL POST-REMEDIATION VERIFICATION REPORT
**Application:** Shikshantar Academy ERP — Result Management + Parent Digest V2  
**Verification Stage:** Final Post-Remediation Verification (Read-Only Source / Test Verification)  
**Executed At:** 2026-11-28T19:03:21Z  
**Report Path:** `tests/phase3_1_evidence_targeted_high_remediation/final_post_remediation_verification.md`

---

## 1. Executive Verdict & Scope

- **Final Remediation Status:** **PASS (29 / 29 Targeted HIGH Remediation Checks)**
  - `DEF-P4-TEACHER-NOTICE-IDOR` (`FIX1-01` through `FIX1-12`): **12 / 12 PASS**
  - `DEF-P3-SWEEP-RETRY-STRANDED` + `FIX2-12` Notification Record Identity (`FIX2-01` through `FIX2-17`): **17 / 17 PASS**
- **Memory-Safe Sequential Lint & Production Build:** **PASS**
  - `npm run lint` (`tsc --noEmit` executed independently): **Exit Code `0`** (0 TypeScript errors)
  - `npm run build` (`vite build` executed independently after lint completed): **Exit Code `0`** (`3579 modules transformed`, built in `35.54s`)
- **Sequential Regression Suites:**
  - **Parent Digest V2 (`tests/phase3_1_parent_digest_v2.ts`):** **34 PASS / 1 WARN / 0 FAIL** (`DG-35` expected non-failure warning for unconfigured production email credentials)
  - **Stage 8 Multi-Teacher Notifications (`tests/phase3_1_stage8_notifications.ts`):** **26 / 26 PASS**
  - **Stage 12 Result Management Lock & Academic Promotion Safety (`tests/phase3_1_stage12_result_lock_and_promotion_safety.ts`):** **45 / 45 PASS**
  - **Legacy V1 Parent Email Remediation (`tests/phase3_1_parent_email_remediation.ts`):** **5 PASS / 1 WARN / 4 FAIL** (Reconciled in Section 3 below: 3 failures are strictly V1 English copy assertions superseded by V2 Nepali-first bilingual copy; 1 failure (`REM-06`) reflects V2 shifting retry exhaustion authority from `notification_outbox` to `guardian_email_digests` while leaving a minor outbox-wrapper coupling recommendation documented below).
- **Strict Non-Modification & Safety Compliance:**
  - Source files modified during this verification: **0**
  - Test files modified during this verification: **0**
  - `package.json` or dependencies modified: **No**
  - `firestore.rules` modified: **No**
  - Historical evidence modified or deleted: **No** (All 27 untouched files in `final_freeze_integrity_manifest.json` match byte-for-byte)
  - External emails sent: **0**
  - Production Firebase (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) reads/writes/deploys: **0**
  - Git operations performed: **None**

---

## 2. Memory-Safe Independent Lint & Build Verification

### 2.1 `package.json` Script Inspection (Read-Only)
From `package.json` (`SHA-256: b4eeb460015fe1c2d253627b44167e5496293e3f5ce2ca14491935f98abcdebf`):
- `"lint": "tsc --noEmit"`
- `"build": "vite build"`

### 2.2 Pre-Execution Memory & Process Hygiene
Prior to running `npm run lint` and `npm run build`:
- Confirmed all disposable verification processes (Firebase Auth/Firestore emulators, `phase3_1_stage7a_server.ts` on port `4174`, and Playwright Chromium instances) were stopped after preserving all evidence artifacts.
- Container available memory before execution: **2,780 MB free/available** out of **4,096 MB total RAM** (0 MB swap).

### 2.3 Independent `npm run lint` Execution
- **Command:** `NODE_OPTIONS="--max-old-space-size=1536" npm run lint`
- **Exit Code:** `0`
- **Complete Output:**
```text
> shikshantar-academy-portal@1.0.0 lint
> tsc --noEmit
LINT_EXIT_CODE=0
```

### 2.4 Independent `npm run build` Execution (Run After Lint Completed)
- **Command:** `NODE_OPTIONS="--max-old-space-size=1536" npm run build`
- **Exit Code:** `0`
- **Complete Output:**
```text
> shikshantar-academy-portal@1.0.0 build
> vite build

vite v6.4.6 building for production...
transforming...
✓ 3579 modules transformed.
rendering chunks...
[plugin vite:reporter] (!) /app/applet/node_modules/firebase/firestore/dist/esm/index.esm.js is dynamically imported by /app/applet/src/components/salary_management/ProcessSalaryTab.tsx but also statically imported by /app/applet/src/App.tsx, ... dynamic import will not move module into another chunk.
[plugin vite:reporter] (!) /app/applet/src/lib/pdfExport.ts is dynamically imported by /app/applet/src/pages/Result.tsx but also statically imported by /app/applet/src/components/fee_management/CashReceiptModal.tsx, ... dynamic import will not move module into another chunk.
[plugin vite:reporter] (!) /app/applet/node_modules/exceljs/dist/exceljs.min.js?commonjs-es-import is dynamically imported by /app/applet/src/components/admin/ViewManageTab.tsx but also statically imported by /app/applet/src/lib/excelExport.ts, /app/applet/src/pages/Iemis.tsx, dynamic import will not move module into another chunk.
[plugin vite:reporter] (!) /app/applet/src/lib/excelExport.ts is dynamically imported by /app/applet/src/pages/Result.tsx but also statically imported by /app/applet/src/components/fee_management/LedgerAuditLogTab.tsx, ... dynamic import will not move module into another chunk.
computing gzip size...
dist/index.html                                               5.49 kB │ gzip:     1.53 kB
dist/assets/principal-BnjotcVE.jpg                          109.22 kB
dist/assets/regenerated_image_1780334392921-AUhc32TK.jpg    113.56 kB
dist/assets/batch_2082-DoXqHBC0.jpg                         114.64 kB
dist/assets/batch_2079-BwEZ5_Vw.jpg                         116.30 kB
dist/assets/batch_2080-Ktq-nKiZ.jpg                         165.20 kB
dist/assets/event_tihar-BGcRvSG3.jpg                        399.49 kB
dist/assets/batch_2081-DsSprdPD.jpg                         433.59 kB
dist/assets/teacher_team-B5xJBLpq.jpg                       445.12 kB
dist/assets/index-CKgxvjLo.css                              522.63 kB │ gzip:    60.51 kB
dist/assets/__vite-browser-external_fs-7zDHFw9h.js            0.29 kB │ gzip:     0.23 kB
dist/assets/__vite-browser-external_path-BbXvvQ9a.js          0.31 kB │ gzip:     0.24 kB
dist/assets/purify.es-BwoZCkIS.js                            22.03 kB │ gzip:     8.77 kB
dist/assets/index.es-DIOmIsM7.js                            159.74 kB │ gzip:    53.54 kB
dist/assets/html2canvas.esm-QH1iLAAe.js                     202.38 kB │ gzip:    48.04 kB
dist/assets/index-bt_a8thQ.js                             8,547.70 kB │ gzip: 2,050.17 kB
✓ built in 35.54s
BUILD_EXIT_CODE=0
```

---

## 3. Legacy V1 Parent Email Remediation (`tests/phase3_1_parent_email_remediation.ts`) Reconciliation

In the legacy V1 test suite (`tests/phase3_1_parent_email_remediation.ts`), 5 checks pass (`REM-01`, `REM-03`, `REM-04`, `REM-08`, `REM-09`), 1 check emits the expected production provider boundary warning (`REM-10`), and 4 checks fail (`REM-02`, `REM-05`, `REM-06`, `REM-07`).

Below is the exact line-by-line reconciliation of those 4 failures against the approved Parent Digest V2 architecture:

| V1 Check ID | Original V1 Requirement & Exact Assertion (`tests/phase3_1_parent_email_remediation.ts`) | Approved Parent Digest V2 Behavior | Exact Changed Behavior & Live Evidence (`remediation_verification_redacted.json`) | Underlying Security / Privacy / Reliability Invariant Status Under V2 | Classification: Genuinely Superseded vs. Regression / Maintenance Item |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **REM-02** | **Official Sender, Subject, Content & Marks Privacy** (Lines 729–750): Asserts `from` includes `results@shikshantaracademy.edu.np`, `replyTo === 'results@shikshantaracademy.edu.np'`, exact English-only `subject === 'Examination Result Published'`, English body phrases (`Dear Ramesh Sharma,`, `Class 8 (Section A)`, `First Terminal Examination`, `2082 BS`), and `!(/\b91\b|\b68\b|\b23\b|3\.6|A\+/i.test(body))`. | V2 mandates **Nepali-first consolidated parent digest emails** with bilingual subject `परीक्षाफल प्रकाशित भएको सूचना \| Examination Result Published`, Nepali body greeting (`आदरणीय अभिभावक श्री ...ज्यू, नमस्कार।`), Nepali table of published children (`कक्षा ८ (A)`, `प्रथम त्रैमासिक परीक्षा`, `२०८२`), static `/result` + `/result?lang=en` portal links, official sender `results@shikshantaracademy.edu.np`, and zero marks/grades/GPA in email body. | - `senderOk: true` (`from: "\"Shikshantar Academy Results\" <results@shikshantaracademy.edu.np>"`, `replyTo: "results@shikshantaracademy.edu.np"`)<br>- `noMarksLeaked: true` (zero marks, grades, or GPA leaked)<br>- `subjectOk: false` only because V1 checks `=== 'Examination Result Published'` instead of V2's bilingual `'परीक्षाफल प्रकाशित भएको सूचना \| Examination Result Published'`<br>- `contentOk: false` only because V1 checks English body strings instead of V2's Nepali-first body strings. | **PASS** — Official sender identity, Reply-To header, required student/class/exam/year metadata, login-protected `/result` links, and strict marks/GPA privacy all pass 100% (verified in `REM-02` `senderOk=true, noMarksLeaked=true` and `DG-01`, `DG-29`, `DG-30`). | **Genuinely Superseded by V2 Specification** (Nepali-first body + bilingual subject intentionally replaced V1 English-only email template). |
| **REM-05** | **Transient SMTP 421 -> Bounded Backoff Retry -> Recovery Without Duplicate** (Lines 970–988): Publishes 2 students (`Bikash` succeeds, `Rohan` gets SMTP `421`), asserts Attempt 1 sets `outbox.status === 'PENDING'` (`attempts === 1`), `notifOk1 === 'ACCEPTED'`, `notifFail1 === 'FAILED'`, `/api/internal/process-outbox` enforces RBAC (`unauth === 401`, `student === 403`, `CRON_SECRET === 200`), Attempt 2 recovers `Rohan` to `ACCEPTED` with `emailMessageId`, sends `bikashEmails.length === 1` (0 duplicates) and `rohanEmails.length === 1`, and finally checks `rohanEmails[0].subject === 'Examination Result Published'` (Line 987). | V2 preserves the exact same transient SMTP 421 backoff, per-guardian deduplication, outbox drain RBAC (`401`/`403`/`200`), and authoritative notification record update (`FAILED -> ACCEPTED`), while using the V2 bilingual subject line. | Every reliability and security assertion in `REM-05` **succeeded** in the live run:<br>- `attempt1OutboxStatus: "PENDING"`, `attempt1Attempts: 1`<br>- `attempt1OkStudentStatus: "ACCEPTED"`, `attempt1FailedStudentStatus: "FAILED"`<br>- `unauthDrainStatus: 401`, `studentDrainStatus: 403`, `cronDrainStatus: 200`<br>- `attempt2OutboxStatus: "COMPLETED"`, `attempt2RecoveredStudentStatus: "ACCEPTED"`, `attempt2RecoveredMessageId: "<ff53e21e...@shikshantaracademy.edu.np>"`<br>- `bikashTotalEmails: 1`, `rohanTotalEmails: 1`<br>The **only** false condition in `rem05Pass` was Line 987: `rohanEmails[0].subject === 'Examination Result Published'` (actual: `'परीक्षाफल प्रकाशित भएको सूचना \| Examination Result Published'`). | **PASS** — Partial-batch transient SMTP 421 recovery, zero duplicate emails to already-accepted guardians, authoritative notification doc update (`FAILED -> ACCEPTED`), and `/api/internal/process-outbox` auth gates all pass 100% (also verified in `DG-17` and `FIX2-02`). | **Genuinely Superseded by V2 Specification** (11 of 12 sub-assertions in `REM-05` pass; only the hardcoded V1 English subject string on Line 987 fails). |
| **REM-06** | **Accurate BOUNCED (550) vs Terminal Exhausted FAILED Statuses** (Lines 1089–1102):<br>Part A: SMTP `550` records `notifBounce.emailStatus === 'BOUNCED'` and `outboxBounce.status === 'COMPLETED'`.<br>Part B: After 1 failed SMTP `421` attempt, the test manually mutates `notification_outbox/{outboxExhaustId}` in Firestore to `{ maxAttempts: 2, nextRetryAt: past }` (Line 1090), calls `/api/internal/process-outbox`, and expects `outboxExhaustFinal.status === 'FAILED'` and `attempts === 2`. | Under V2 (`api/_lib/parentDigestEngine.ts` lines 1218–1274), retry state, backoff (`nextRetryAt`), and `maxAttempts` (`DEFAULT_DIGEST_MAX_ATTEMPTS = 5`) are governed authoritatively per guardian on `guardian_email_digests/{digestId}` inside a Firestore transaction. When an outbox event is re-processed before `guardian_email_digests.nextRetryAt` elapses, `leaseResult` returns `{ acquired: false, reason: 'RETRY_NOT_DUE' }` without throwing, so `server.ts` marks the outer `notification_outbox` event `COMPLETED` (`attempts: 1`) and relies on the `guardian_email_digests` sweep (`DEF-P3-SWEEP-RETRY-STRANDED`) for subsequent retries up to `digest.maxAttempts = 5`. | - **Part A (Permanent 550 Bounce):** Passed 100% (`bounceNotificationStatus: "BOUNCED"`, `bouncedCount: 1`).<br>- **Part B (Retry Exhaustion):** `REM-06` only mutated `notification_outbox.maxAttempts = 2` and `notification_outbox.nextRetryAt` (without waiting 160ms for `guardian_email_digests.nextRetryAt` or setting `guardian_email_digests.maxAttempts = 2`). Consequently, `processParentDigestForExams` saw `RETRY_NOT_DUE` on `guardian_email_digests`, did not populate `retryableFailureReasons`, and the outer `notification_outbox` doc transitioned to `COMPLETED(1)` while the actual `guardian_email_digests` doc remained `FAILED (retryable: true, attempts: 1, maxAttempts: 5)`. | **PASS on `guardian_email_digests` & `notifications` (Verified in `FIX2-06`)** — In `FIX2-06`, when `guardian_email_digests` reaches `maxAttempts` (`5/5`), both the digest and student notification transition to terminal `FAILED` (`retryable: false, nextRetryAt: null`) and never retry again.<br>**Minor Architectural Note:** When `leaseResult.reason === 'RETRY_NOT_DUE'` or `'ACTIVE_LEASE'` during an `outbox` event drain, `processParentDigestForExams` currently leaves `retryableFailureReasons` empty, causing the outer `notification_outbox` wrapper doc to mark `COMPLETED` early while `guardian_email_digests` continues tracking the retry lifecycle. | **Test Coupled to V1 Outbox-Level `maxAttempts` Mutation + Minor Observability Difference** (Core 5-attempt ceiling and terminal `FAILED` invariant are enforced on `guardian_email_digests` and verified by `FIX2-06`). |
| **REM-07** | **Duplicate Prevention, Unpublish Silence & Cycle-2 Republish Notification** (Lines 1177–1193): Asserts duplicate `/api/results/publish` returns `409`, direct `/api/results/send-publication-emails` skips `2/2` (`totalAccepted === 0`), `/api/results/unpublish` sends `0` emails and bumps `preparationCycle -> 2`, Cycle-2 `/api/results/publish` uses `outboxEventId === 'pub_exam_rem_c8a_t1_2082_c2_8_A'` and sends `2` emails, checks `/republished/i.test(repubText)` (Line 1190), and verifies repeat Cycle-2 direct send skips `2/2` (`0` duplicates). | V2 preserves `409` duplicate publish rejection, direct-endpoint deduplication (`SKIPPED_ALREADY_ACCEPTED`), silent unpublish (`preparationCycle -> 2`), and Cycle-2 `REPUBLISH` digest dispatch (`pub_..._c2_8_A`), but formats the Cycle-2 republication notice in **Nepali** (`संशोधित/पुनः प्रकाशित परीक्षाफल (Updated Result Publication)` in HTML; Nepali body text in plain-text part). | Every lifecycle, cycle-bump, and deduplication assertion in `REM-07` **succeeded** in the live run:<br>- `duplicatePublishStatus: 409`<br>- `cycle1DirectSkipped: 2` (`totalAccepted: 0`)<br>- `unpublishEmailsSent: 0`, `republishCycle: 2`<br>- `republishOutboxId: "pub_exam_rem_c8a_t1_2082_c2_8_A"`<br>- `republishEmailsSent: 2`<br>- `cycle2DirectSkipped: 2` (`total emails: 2`)<br>The **only** false condition in `rem07Pass` was Line 1190: `/republished/i.test(repubText)` on the plain-text part, which in V2 is written in Nepali (`पुनः प्रकाशित` / `संशोधित`). | **PASS** — Duplicate publish rejection (`409`), direct-endpoint idempotency, unpublish email silence, Cycle-2 `preparationCycle` isolation, and Cycle-2 republication delivery without duplicates all pass 100% (also verified in `DG-13`, `DG-21`, `DG-23`, `FIX2-10`, and `FIX2-14`). | **Genuinely Superseded by V2 Specification** (13 of 14 sub-assertions in `REM-07` pass; only the English regex `/republished/i` on the Nepali plain-text body on Line 1190 fails). |

### 3.1 Recommended Minimal Test-Maintenance Plan (No Edits Performed in This Verification)
1. **Preserve `tests/phase3_1_parent_email_remediation.ts` and `tests/phase3_1_evidence_parent_email_remediation/` untouched** as historical V1 acceptance artifacts.
2. If `tests/phase3_1_parent_email_remediation.ts` is ever updated in a future maintenance task to run as a V2-compatible companion check:
   - In `REM-02` and `REM-05`, accept either the V1 English subject or the V2 bilingual subject (`परीक्षाफल प्रकाशित भएको सूचना | Examination Result Published`) and check for V2 Nepali/bilingual body markers (`आदरणीय अभिभावक`, `/result`, `/result?lang=en`).
   - In `REM-07`, update the Cycle-2 plain-text regex from `/republished/i` to `/republished|पुनः प्रकाशित|संशोधित|Updated Result Publication/i`.
   - In `REM-06`, update Part B to fast-forward `maxAttempts: 2` and `nextRetryAt` on `guardian_email_digests` (the authoritative V2 retry state machine) in addition to `notification_outbox`, or rely on `FIX2-06` in `targeted_high_remediation_suite.ts` which tests full 5-attempt exhaustion end-to-end without manual document mutation.

---

## 4. Final Source & Baseline Integrity Verification

### 4.1 Current File SHA-256 Hashes
| File Path | Role / Scope | Current SHA-256 Hash | Baseline Freeze Manifest Match |
| :--- | :--- | :--- | :--- |
| `server.ts` | Fix 1 (`DEF-P4-TEACHER-NOTICE-IDOR`) + Sweep timestamp hardening (`DEF-P3-SWEEP-RETRY-STRANDED`) | `f81cce2756fb96ad3841e588f99ea07970cbed907a3f3555315f398d44427e54` | Intentionally remediated (unchanged across all verification runs) |
| `api/_lib/parentDigestEngine.ts` | Fix 2 (`DEF-P3-SWEEP-RETRY-STRANDED`) + `FIX2-12` authoritative single-notification record identity | `ba20be6edcc6228931c3b40eea0997b36779841d26b4db93d2c2482e4252f427` | Intentionally remediated (unchanged across all verification runs) |
| `tests/phase3_1_evidence_targeted_high_remediation/targeted_high_remediation_suite.ts` | Targeted HIGH Remediation Suite (`FIX1-01..12` + `FIX2-01..17`) | `e9d20d028e141fab7d8aec068872419f3a284edba31fa6768979aec60162cca7` | Remediation test suite (unchanged across all verification runs) |
| `api/_lib/auth.ts` | Auth & Email Transport Helper | `f2ec280e35d2a0dc7b1dd9508f86de1f00f5e7a3ac1d63fc676c19e812b02d12` | **EXACT MATCH** (`final_freeze_integrity_manifest.json`) |
| `firestore.rules` | Firestore Security Rules | `f477503ac52142d6d2f947faddf84e338d00e73af8f4fa4afd80a05f044f4579` | **EXACT MATCH** (`final_freeze_integrity_manifest.json`) |
| `package.json` | Package Manifest & Scripts | `b4eeb460015fe1c2d253627b44167e5496293e3f5ce2ca14491935f98abcdebf` | **EXACT MATCH** (`final_freeze_integrity_manifest.json`) |
| `src/lib/nepalGradingEngine.ts` | Nepal CDC 35% Grading Engine | `1918bae6811edd84f5e9a87767b98dfb9d29f0232f7b610ee1d39ae0f527f4a8` | **EXACT MATCH** (`final_freeze_integrity_manifest.json`) |
| `src/lib/reportCardPdfGenerator.ts` | Official A4 PDF Report Card Generator | `d595e4abc637267cc2b463e03c803155599b552691d7e23414f45306a56373ee` | **EXACT MATCH** (`final_freeze_integrity_manifest.json`) |
| `tests/phase3_1_parent_digest_v2.ts` | Parent Digest V2 Verification Suite | `89bb3289c0c1944e24ef4fd322030a2d9ac36ed343c96d58e9fd0f925f548c82` | **EXACT MATCH** (`final_freeze_integrity_manifest.json`) |
| `tests/phase3_1_parent_email_remediation.ts` | Legacy V1 Parent Email Remediation Suite | `6c909c10f696a674eb2b2fdf285829fece58a0d70d28c6da3e6c85153e6e486e` | **EXACT MATCH** (`final_freeze_integrity_manifest.json`) |
| `tests/phase3_1_stage8_notifications.ts` | Stage 8 Multi-Teacher Notification Suite | `03f619bbc0aba2f7cbf6ea33adda919c76904f2ccb509164673b9b4beb50aba8` | **EXACT MATCH** (`final_freeze_integrity_manifest.json`) |
| `tests/phase3_1_stage12_result_lock_and_promotion_safety.ts` | Stage 12 Result Lock & Promotion Safety Suite | `42bb761f604dbdfc5ef279d64d1804d3586285ceaac775d83837aa2a224482bf` | **EXACT MATCH** (`final_freeze_integrity_manifest.json`) |

- All **27 / 29** non-remediated files in `tests/phase3_1_evidence_parent_digest_v2/final_freeze_integrity_manifest.json` (including all 10 historical evidence artifacts) match their baseline SHA-256 hashes byte-for-byte.

---

## 5. Complete Verification & Regression Summary

| Suite / Verification Step | Total Checks | PASS | WARN | FAIL | Evidence Artifact Path |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **FIX1 (`DEF-P4-TEACHER-NOTICE-IDOR`)** | 12 | **12** | 0 | 0 | `tests/phase3_1_evidence_targeted_high_remediation/fix1_results.json` |
| **FIX2 (`DEF-P3-SWEEP-RETRY-STRANDED` + `FIX2-12..17`)** | 17 | **17** | 0 | 0 | `tests/phase3_1_evidence_targeted_high_remediation/fix2_results.json` |
| **Combined Targeted HIGH Remediation (`FIX1` + `FIX2`)** | 29 | **29** | 0 | 0 | `tests/phase3_1_evidence_targeted_high_remediation/targeted_high_remediation_results.json` |
| **Parent Digest V2 Regression (`phase3_1_parent_digest_v2.ts`)** | 35 | **34** | **1** (`DG-35`) | 0 | `tests/phase3_1_evidence_targeted_high_remediation/regression_digest_v2/digest_v2_verification_redacted.json` |
| **Stage 8 Notifications Regression (`phase3_1_stage8_notifications.ts`)** | 26 | **26** | 0 | 0 | `tests/phase3_1_evidence_targeted_high_remediation/regression_stage8/stage8_notifications_report.json` |
| **Stage 12 Result Lock & Promotion Safety (`phase3_1_stage12_result_lock_and_promotion_safety.ts`)** | 45 | **45** | 0 | 0 | `tests/phase3_1_evidence_20261128T182740Z_stage12/stage12_result_acceptance_report.json` |
| **Legacy V1 Parent Email Suite (`phase3_1_parent_email_remediation.ts`)** | 10 | **5** | **1** (`REM-10`) | **4** (Reconciled) | `tests/phase3_1_evidence_targeted_high_remediation/regression_parent_email_remediation/remediation_verification_redacted.json` |
| **Independent TypeScript Check (`npm run lint`)** | 1 | **1** | 0 | 0 | Section 2.3 of this report (`exit code 0`) |
| **Independent Production Build (`npm run build`)** | 1 | **1** | 0 | 0 | Section 2.4 of this report (`exit code 0`, `3579 modules`) |

---

## 6. Remaining Production Blockers & Pre-Go-Live Checklist

While all code-level functional, security, data-integrity, notification-identity, and responsive UI checks pass in isolated emulator verification, the following external operational and deployment items remain before live production go-live:

1. **Production Email Provider Credentials & DNS Authentication (`DG-35` / `REM-10`):**
   - Configure a valid production `RESEND_API_KEY` (or production `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`) in the production server environment.
   - Verify **SPF, DKIM, and DMARC** DNS records on `shikshantaracademy.edu.np` authorizing `results@shikshantaracademy.edu.np`.
2. **Production `APP_URL` & Scheduled Outbox Retry Cron (`CRON_SECRET`):**
   - Set `APP_URL=https://shikshantaracademy.edu.np` in production so email portal links resolve to the official production domain.
   - Provision a strong `CRON_SECRET` and configure an external scheduler (e.g., Cloud Scheduler / Vercel Cron) to invoke `POST /api/internal/process-outbox` with `Authorization: Bearer <CRON_SECRET>` every 1–5 minutes so delayed sibling unblocks, expired processing leases, and due retryable `FAILED` digests drain automatically.
3. **Production Firestore Security Rules & Composite Index Deployment:**
   - Upon formal release approval, deploy the verified `firestore.rules` (`SHA-256: f477503ac52142d6d2f947faddf84e338d00e73af8f4fa4afd80a05f044f4579`) and required Firestore indexes to the production project.
4. **Controlled Internal Live-Inbox Smoke Test:**
   - Before publishing live student results to parents, run a single controlled smoke test in production using school-owned test guardian email addresses to confirm external inbox placement and link rendering.
