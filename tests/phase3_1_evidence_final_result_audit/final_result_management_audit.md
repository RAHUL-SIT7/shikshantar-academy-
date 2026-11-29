# Final Result Management Module — Complete Implementation Audit

- **Project**: Shikshantar Academy ERP
- **Audit Timestamp (UTC)**: `2026-11-27T21:58:00Z`
- **Final Decision**: **`CONDITIONALLY ACCEPTED — DOCUMENTED WORK REMAINS`**
- **Freeze Readiness Before Fee Management**: **READY TO FREEZE** *(all 99/99 functional, security, grading, PDF, browser E2E, backup/restore, and academic promotion checks passed; developer should commit the current verified snapshot—including the user-requested post-Stage-14 React duplicate-key fix in `ResultTemplateDesigner.tsx`—as the locked baseline in Git before starting Fee Management)*
- **Production Readiness Statement**: **NOT DEPLOYED TO PRODUCTION AND NOT YET CLEARED FOR UNCONDITIONAL PRODUCTION CUTOVER.** Zero production Firebase records, production Firestore rules, or live deployments were touched. Production rollout remains contingent on Stage 14 environment secret configuration and Stage 15 Devanagari OpenType shaping (if full Nepali conjunct/matra typography is required in production).

---

## 1. Strict Audit Safety Compliance

- Git initialized / branches / commits / pushes: **None** (handled independently by the developer).
- Source code, `firestore.rules`, `package.json`, dependencies modified during this audit: **None**.
- Production Firebase / deployment touched: **None**.
- Stage 15 Devanagari shaping or Fee Management started: **No**.
- All Stage 1–15 evidence directories preserved intact: **Yes**.

---

## 2. Historical Stages Review (Stages 1–15 Direct Evidence Verification)

| Stage | Scope | Verified Result | Evidence Location |
|---|---|---|---|
| Stages 1–6 | Core RBAC & Result Lifecycle | **42 / 42 PASS** *(29 baseline scenarios folded into Stage 10 consolidated ledger)* | `tests/phase3_1_evidence_20261126_1257/suite1_rbac_workflow.json` |
| Stage 7A | Admin Browser E2E | **10 / 10 PASS** | `tests/phase3_1_evidence_20261126_1308/stage7a_admin_report.json` |
| Stage 7B | Teacher Browser E2E | **14 / 14 PASS** | `tests/phase3_1_evidence_20261126_1955/stage7b_teachers_report.json` |
| Stage 7C | Student Browser E2E | **14 / 14 PASS** | `tests/phase3_1_evidence_20261126_2040/stage7c_students_report.json` |
| Stage 8 | Multi-Teacher Notifications | **26 / 26 PASS** | `tests/phase3_1_evidence_20261126_2102/stage8_notifications_report.json` |
| Stage 9 | 4-Exam PDF Visual Inspection | **14 / 14 PASS** | `tests/phase3_1_evidence_20261126_2156/stage9_pdf_inspection_report.json` |
| Stage 10 | Security & Readiness Ledger | **32 / 32 PASS** *(139 / 139 consolidated Stages 1–10)* | `tests/phase3_1_evidence_20261127_111415_stage10/stage10_security_readiness_report.json` |
| Stage 11 | Full ERP Regression *(pre-scope lock)* | **37 / 40 PASS** — `S11-ATT-01` `NOT TESTED` *(Attendance excluded)*, `S11-RES-04` `BLOCKED` *(Excel Upload excluded)*, `S11-FEE-05` `FAIL` *(out-of-scope Salary/Fee data-integrity defect)* | `tests/phase3_1_evidence_20261127T144253Z_stage11/stage11_full_regression_report.json` |
| Stage 12 | Result Management & Promotion Acceptance | **45 / 45 PASS** | `tests/phase3_1_evidence_20261127T175605Z_stage12/stage12_result_acceptance_report.json` |
| Stage 13 | Independent Adversarial Audit | **44 / 47 PASS**, 3 verified defects found (`S13-STRESS-07`, `S13-PDF-01`, `S13-PDF-02`) + 45 / 45 Stage 12 | `tests/phase3_1_evidence_20261127T185145Z_stage13/stage13_adversarial_audit_report.json` |
| Stage 13A | Targeted Remediation & Acceptance Lock | **47 / 47 Stage 13 + 8 / 8 Stage 13A + 45 / 45 Stage 12 = 100 / 100 PASS** | `tests/phase3_1_evidence_20261127T194203Z_stage13a/FINAL_ACCEPTANCE_SUMMARY.md` |
| Stage 14 | Production Readiness & Staging Rehearsal | **25 PASS, 6 WARN, 0 FAIL** + 100 / 100 Phase 6 regression *(Verdict: `CONDITIONALLY READY`)* | `tests/phase3_1_evidence_stage14/stage14_production_readiness_report.md` |
| Stage 15 | Devanagari OpenType Shaping | **BLOCKED** at Phase 1 *(no `.git` repository in `/app/applet` for isolated feature branch)* | `tests/phase3_1_evidence_stage15/stage15_devanagari_shaping_report.md` |

---

## 3. Admin Module Verification (`PASS`)

Verified directly in `server.ts`, `src/components/admin/ResultPreparationTab.tsx`, `src/components/admin/ResultTemplateDesigner.tsx`, `src/components/admin/ReportCardTemplate.tsx`, and live Stage 12/13/13A suites:

- **Examination Management**: `/api/exams/initialize-or-resume` (`server.ts:2277`), `/api/exams/update-subject-config` (`server.ts:2721`), `/api/exams/terminal-availability` (`server.ts:3029`), and `/api/exams/delete-draft` (`server.ts:3496`) enforce Bikram Sambat active-year rules, support First/Second/Third Terminal and Final exams, and configure class/section, subjects, Theory/Practical full marks, and 35% pass thresholds.
- **Result Preparation**: `/api/exams/authorized-roster` (`server.ts:3092`) and `/api/exams/progress-monitoring` (`server.ts:3186`) load class-section rosters, distinguish incomplete vs submitted subjects, and validate missing/invalid marks.
- **Approval, Publication & Corrections**: `/api/results/approve-exam` (`server.ts:4727`) verifies subject completeness and sets `status: 'APPROVED', published: false` (never auto-publishes). `/api/results/publish` (`server.ts:4817`) requires Admin auth, computes authoritative Nepal CDC grades server-side, freezes `templateSnapshot`, and logs to `audit_logs`. `/api/results/unpublish` (`server.ts:5143`) enforces a mandatory `>= 10`-character audit reason and cascades `published: false` across `exams`, `resultSummary`, `results`, and `results_secure`. Authorized corrections via `/api/results/review-subject` (`server.ts:4573`), resubmission, reapproval, and republication are verified; teachers cannot publish.
- **Result Templates**: `/api/templates/activate` (`server.ts:5755`) activates official templates while `ReportCardTemplate.tsx:21` and `reportCardPdfGenerator.ts` prioritize stored `student.templateSnapshot`, ensuring historical report cards never mutate when active templates change.

---

## 4. Teacher Module Verification (`PASS`)

Verified in `server.ts` (`/api/results/save-marks` L3590, `/api/results/submit-subject` L4384) and Stage 7B/8/12/13 suites:

- Class Teacher and Subject Teacher permissions enforce strict class, section, and subject assignment scoping; unassigned teachers receive HTTP `403`.
- Correct student rosters load per assigned class/section; saved marks persist across reload.
- Numeric `0`, `'AB'`, and missing (`null`) marks remain distinct; negative, overflowing, non-numeric, and simultaneous numeric+`AB` inputs are rejected.
- Multi-teacher subject submissions track completion and notify Admins once all subjects are submitted; correction requests reopen only authorized subjects.
- Teachers are strictly blocked from reviewing, approving, publishing, or unpublishing exams.

---

## 5. Student Module Verification (`PASS`)

Verified in `src/pages/Result.tsx`, `server.ts:5319` (`/api/student/published-results`), `firestore.rules`, and Stage 7C/12/13 suites:

- Authenticated students retrieve only their own published results; `DRAFT` and `APPROVED` (unpublished) exams remain hidden.
- Cross-student access via URL manipulation (`/result?studentId=...`), API parameter tampering (HTTP `403`), and direct Firestore client-SDK reads on `results_secure`/`results`/`resultSummary` are strictly blocked.
- Historical results render with frozen `templateSnapshot`, preserved authorized historical ranks, accurate GPA/percentage on PASS, `NG` (`-` GPA/percentage) with failed-subject notices on NG, live browser PDF downloads, and zero horizontal overflow on desktop (`1440×900`) and mobile (`390×844`).

---

## 6. Nepal CDC Grading Verification (`PASS`)

Verified directly in `src/lib/nepalGradingEngine.ts` (lines 78–554) and `src/lib/canonicalResultEvaluator.ts` (lines 87–353):

- Independent **35%** passing thresholds enforced separately on Theory and Practical components (`computeMinPassMarks` + `calculateSubjectResult`).
- Below 35% in either component produces subject `NG`; any subject `NG` propagates to `overallStatus = 'NG'`, `overallGrade = 'NG'`, `overallGpa = null` (`'-'`), `overallPercentage = null` (`'-'`), and populates `failedSubjects`.
- Five mark states (`NUMBER` including `0`, `'AB'`, `MISSING`, `NOT_APPLICABLE`, `INVALID`) remain strictly distinct; negative and overflowing marks are rejected (`validateMarkValue`).
- Ranks are never fabricated; stored authorized historical ranks (`> 0` and `rankAuthorized !== false`) remain unchanged.
- Unweighted Nepal CDC GPA is computed strictly for complete passing records.

---

## 7. Academic Promotion Verification (`PASS`)

Verified directly in `server.ts:5813-6230` (`/api/academic/execute-promotion`), `src/lib/academicPromotionEngine.ts`, and Stage 12/13/13A suites:

- Supports Play Group → Nursery → … → Class 10 → Graduated and outcomes `PROMOTED`, `RETAINED`, `TRANSFERRED`, `GRADUATED`, `INACTIVE`.
- Enforces forward-only Bikram Sambat transitions, rejects same-year, backward, AD/invalid, and archived/inactive source years.
- Enforces strict normalized `role === 'student'` identity validation (rejecting Admins, Teachers, deleted, and non-existent accounts).
- Uses Firestore transactions with deterministic per-student target-year locks (`student_enrollment_locks/{targetBsYear}_{studentUid}`) guaranteeing retry idempotency, concurrency safety, and zero duplicate `(studentUid, bsYear)` records.
- Enforces target roll-number uniqueness across both `student_enrollment_roll_locks` and full target-year `student_enrollments` scans inside the transaction (while `GRADUATED`/`TRANSFERRED`/`INACTIVE` records do not block active rolls).
- Preserves permanent Student IDs, EMIS numbers, immutable source-year enrollment snapshots, and historical results across fresh sessions and backup/restore drills.

---

## 8. Security & Data Integrity Findings (`PASS WITH KNOWN WARNINGS`)

- **Verified Safeguards**: Server-side Firebase ID token verification (`verifyUserAuth`, `requireAdminAuth`) backed by authoritative active Firestore user profiles; strict role & teacher-assignment enforcement; Admin SDK transactional writes for publication, unpublication, template activation, and promotion; immutable `audit_logs`; per-route `rateLimiter` middleware (in-memory per instance); deterministic enrollment and roll locks; strict client-SDK student isolation.
- **Documented Firestore Rules Warnings (Unmodified During Audit)**:
  1. **`firestore.rules` L507 (`/exams/{examId} allow update`)**: Invokes `isAdmin()` 5 times and `isAuthorizedTeacherForClass()` once inside a multi-branch `OR` tree, hitting Firestore's 1,000-CEL expression limit on unauthorized fallback paths (`7 PERMISSION_DENIED: Unable to evaluate the expression as the maximum of 1000 expressions to evaluate has been reached`). Security fails **closed** safely today, but simplifying L507 in a future hardening branch is recommended so legitimate rule changes never exceed the limit.
  2. **`firestore.rules` L607 / L620 (`/resultSummary/{summaryId}` `allow create`/`update`)**: Enforces `percentage is number` on direct client-SDK writes, rejecting direct client-SDK `NG` writes (`percentage: null`). Official publication runs server-side via Admin SDK (`/api/results/publish`), persisting `NG` cleanly while client-SDK spoofing by students or teachers remains denied.

---

## 9. PDF & Report Card Verification (`PASS WITH KNOWN LIMITATION — STAGE 15 PENDING`)

Verified in `src/lib/reportCardPdfGenerator.ts`, `src/lib/notoDevanagariFonts.ts`, `src/components/admin/ReportCardTemplate.tsx`, and `src/pages/Result.tsx`:

- A4 portrait structure (`210×297mm`), school logo & GState watermark, student identity block, exam/academic year heading, subject marks table, summary cards (total, percentage, GPA, grade, status), NG failed-subjects box, remarks, and signature strips verified.
- Width-aware student name wrapping handles short, medium, 54-char, and 74-char names cleanly without colliding with `Class / Section:`.
- Missing optional fields render cleanly without `undefined`/`NaN`; English-only PDFs stay compact (`~22 KB`, Type1 fonts); live browser Student Portal download works end-to-end.
- **Known Limitation (Stage 15 Pending)**: `NotoSansDevanagari` (`Regular` & `Bold`, SIL OFL 1.1) is embedded via `Identity-H` + `ToUnicode` CMap, eliminating WinAnsi mojibake. However, **full Devanagari OpenType GSUB/HarfBuzz shaping is NOT complete**: jsPDF does not reorder pre-base *i-matra* (`ि`) before its base consonant or form native conjunct ligatures. **Stage 15 remains pending and must be completed before production acceptance if accurate Nepali typography is required.**

---

## 10. Live Automated Regression Results (Executed During This Audit)

| Suite / Check | Result | Evidence Path / Notes |
|---|---|---|
| TypeScript Compilation (`tsc --noEmit`) | **PASS (0 errors)** | Executed against current workspace |
| Clean Production Vite Build (`NODE_ENV=production`) | **PASS (5 JS chunks, 0 leaks)** | Built into isolated `/tmp/final_audit_prod_dist` (cleaned after check); 0 emulator hosts, 0 private keys |
| **Stage 12 Regression** | **45 / 45 PASS** | `tests/phase3_1_evidence_20261127T215347Z_stage12/stage12_result_acceptance_report.json` |
| **Stage 13 Adversarial Suite** *(incl. E2E, security, PDF, backup/restore)* | **47 / 47 PASS** | `tests/phase3_1_evidence_20261127T215236Z_stage13a/stage13a_remediation_report.json` |
| **Stage 13A Targeted Verification** | **7 / 8 PASS, 1 FAIL** | `tests/phase3_1_evidence_20261127T215236Z_stage13a/stage13a_remediation_report.json` |
| **Combined 100-Check Target** | **99 / 100 PASS, 1 FAIL** | **99 / 99 functional, security, grading, PDF, E2E & promotion checks PASSED** |

### Exact Individual Failure Report
- **Test ID**: `S13A-TARGET-08` (*Strict source-scope hash comparison against pre-Stage-13A baseline*)
- **Status**: `FAIL`
- **Exact Output**: `Source scope drift detected: rulesSame=true, pkgSame=true, serverChanged=true, srcChanged=true, changedSinceStage13=["server.ts","src/components/admin/ResultTemplateDesigner.tsx","src/lib/notoDevanagariFonts.ts","src/lib/reportCardPdfGenerator.ts"], unexpected=["src/components/admin/ResultTemplateDesigner.tsx"]`
- **Root Cause & Impact**: Between Stage 14 and this audit (`2026-11-27T13:47–13:49`), the user manually requested `"Fix the errors in the app"` / `"do"` to resolve a React duplicate-key warning (`default-shikshantar-v1`) in `ResultTemplateDesigner.tsx`'s `template_versions` history modal. The 4-line fix added `docId: d.id` as the React key without altering any grading, security, PDF, or promotion behavior. No source files were modified during this audit, and no test assertions were altered.

---

## 11. Scope Exclusion Audit (`PASS`)

- **Attendance Management**: Excluded (not implemented).
- **Excel/CSV Marks Upload**: Excluded (`Admin.tsx` has zero active references to `UploadTab`).
- **`src/components/admin/UploadTab.tsx`**: Preserved untouched (SHA-256 identical to Stage 13A lock).
- **Fee Management & Salary Management**: Separate modules; not started or modified during this audit. (Note: Historical Stage 11 defect `S11-FEE-05` belongs to Fee/Salary scope and should be tracked when Fee/Salary development begins.)

---

## 12. Source Hash Comparison Against Stage 13A Lock

- **Locked Files Matching Stage 13A Byte-for-Byte**: **25 / 26**
- **Locked File Differing From Stage 13A**: **1 / 26** (`src/components/admin/ResultTemplateDesigner.tsx` — explained post-Stage-14 user-requested React duplicate-key fix)

| File | Stage 13A Accepted SHA-256 | Current SHA-256 | Match |
|---|---|---|---|
| `server.ts` | `ef787afcf19557461e8d9291ea8403f472a929df012214a395b61e8bfd67ef36` | `ef787afcf19557461e8d9291ea8403f472a929df012214a395b61e8bfd67ef36` | **MATCH** |
| `firestore.rules` | `f477503ac52142d6d2f947faddf84e338d00e73af8f4fa4afd80a05f044f4579` | `f477503ac52142d6d2f947faddf84e338d00e73af8f4fa4afd80a05f044f4579` | **MATCH** |
| `package.json` | `b4eeb460015fe1c2d253627b44167e5496293e3f5ce2ca14491935f98abcdebf` | `b4eeb460015fe1c2d253627b44167e5496293e3f5ce2ca14491935f98abcdebf` | **MATCH** |
| `src/lib/nepalGradingEngine.ts` | `1918bae6811edd84f5e9a87767b98dfb9d29f0232f7b610ee1d39ae0f527f4a8` | `1918bae6811edd84f5e9a87767b98dfb9d29f0232f7b610ee1d39ae0f527f4a8` | **MATCH** |
| `src/lib/canonicalResultEvaluator.ts` | `607bea7a575994cc0cff1646758d8b7b888e9bfd6a89ae62a386c632c36bb406` | `607bea7a575994cc0cff1646758d8b7b888e9bfd6a89ae62a386c632c36bb406` | **MATCH** |
| `src/lib/resultPreparationEngine.ts` | `363597321af27413a2793a2ea670993b2c00d4e4e4a16a7a65e6ae5f4e2fb185` | `363597321af27413a2793a2ea670993b2c00d4e4e4a16a7a65e6ae5f4e2fb185` | **MATCH** |
| `src/lib/academicPromotionEngine.ts` | `351857454f5d1cdebd841e3e571481c0f084cd793ddd20b26a71344309ae8192` | `351857454f5d1cdebd841e3e571481c0f084cd793ddd20b26a71344309ae8192` | **MATCH** |
| `src/lib/academicYearEngine.ts` | `51e3801a2033b6b43c4cd35192ea35d33ffd862e80d2efc95d912ad67319fd57` | `51e3801a2033b6b43c4cd35192ea35d33ffd862e80d2efc95d912ad67319fd57` | **MATCH** |
| `src/lib/classResultMatrixEngine.ts` | `31dbdacd814adf89967062579127cb3e60779a843b601aab610aac3c4346b10b` | `31dbdacd814adf89967062579127cb3e60779a843b601aab610aac3c4346b10b` | **MATCH** |
| `src/lib/personalizedRemarkEngine.ts` | `b344ec2150cea07041d5dfafce86a8ef48116438a22428220961ebb45dab28d7` | `b344ec2150cea07041d5dfafce86a8ef48116438a22428220961ebb45dab28d7` | **MATCH** |
| `src/lib/studentRemarksEngine.ts` | `961f94e9b661bf3b0e73da6f6f65b0aa89b34d6471e0ab51e904ab35664b12b2` | `961f94e9b661bf3b0e73da6f6f65b0aa89b34d6471e0ab51e904ab35664b12b2` | **MATCH** |
| `src/lib/activeTemplateLoader.ts` | `2b076865bcfc4524f1f3c921db9feb92a0a8fcf875c98b9ae2c885a8a4b3ca50` | `2b076865bcfc4524f1f3c921db9feb92a0a8fcf875c98b9ae2c885a8a4b3ca50` | **MATCH** |
| `src/lib/reportCardPdfGenerator.ts` | `d595e4abc637267cc2b463e03c803155599b552691d7e23414f45306a56373ee` | `d595e4abc637267cc2b463e03c803155599b552691d7e23414f45306a56373ee` | **MATCH** |
| `src/lib/notoDevanagariFonts.ts` | `9a073904c8bd98cb3322fa846ec81f25f699fd844933ab8add4688bbdf216e48` | `9a073904c8bd98cb3322fa846ec81f25f699fd844933ab8add4688bbdf216e48` | **MATCH** |
| `src/pages/Result.tsx` | `0fadca2ed77a7fda56a5197de04c2f4e473753fb5ba00b86b6bb1ae131e4085e` | `0fadca2ed77a7fda56a5197de04c2f4e473753fb5ba00b86b6bb1ae131e4085e` | **MATCH** |
| `src/components/admin/ResultPreparationTab.tsx` | `6950dfb2a73c6e297cdea14da7cd0eb3396b27b5614bd0631139b1404eb669ac` | `6950dfb2a73c6e297cdea14da7cd0eb3396b27b5614bd0631139b1404eb669ac` | **MATCH** |
| `src/components/admin/AcademicPromotionTab.tsx` | `65295fdb30394c25022cbe8906d949eef8835ad737a1107bcac214312d003612` | `65295fdb30394c25022cbe8906d949eef8835ad737a1107bcac214312d003612` | **MATCH** |
| `src/components/admin/AcademicYearManagementTab.tsx` | `a146203edce548337604f7203f93537c2846efee169621f0063c3208c9fa9439` | `a146203edce548337604f7203f93537c2846efee169621f0063c3208c9fa9439` | **MATCH** |
| `src/components/admin/ClassResultMatrix.tsx` | `481ff7299b2dbf15f4d060e76d7c88e422f29fa29401cf2c2235ee84956b0007` | `481ff7299b2dbf15f4d060e76d7c88e422f29fa29401cf2c2235ee84956b0007` | **MATCH** |
| `src/components/admin/IndividualStudentResultTab.tsx` | `7796953e0b85a86235470c0c39ba70d405bc101bed331d4b08ce6a12a5b2f77c` | `7796953e0b85a86235470c0c39ba70d405bc101bed331d4b08ce6a12a5b2f77c` | **MATCH** |
| `src/components/admin/ReportCardTemplate.tsx` | `1fab834b4a89cbaf44dbaba27888309dcf226b27710a173bc55fcf943b747af2` | `1fab834b4a89cbaf44dbaba27888309dcf226b27710a173bc55fcf943b747af2` | **MATCH** |
| `src/components/admin/ResultTemplateDesigner.tsx` | `71fbff65903add4017ac6e11be3204eeddeeb06083279db8c9f9a074cf274618` | `f03b3dd2d1bd6f2b5bd4c45d819285e9c8d17b737db4d27800a9e2d508f31c40` | **DIFF** *(user-approved duplicate key fix)* |
| `src/components/admin/UploadTab.tsx` | `cfa91a2e375e19cbdb49cf29e9456022a4f1c418708d65d07aefa09f0d2104ca` | `cfa91a2e375e19cbdb49cf29e9456022a4f1c418708d65d07aefa09f0d2104ca` | **MATCH** |
| `tests/phase3_1_stage12_result_lock_and_promotion_safety.ts` | `42bb761f604dbdfc5ef279d64d1804d3586285ceaac775d83837aa2a224482bf` | `42bb761f604dbdfc5ef279d64d1804d3586285ceaac775d83837aa2a224482bf` | **MATCH** |
| `tests/phase3_1_stage13_adversarial_audit.ts` | `830e3a7d2e43e8f69f4dc8b7ab0c60216b65e2ca2ce94b31a47663be9bb7afc0` | `830e3a7d2e43e8f69f4dc8b7ab0c60216b65e2ca2ce94b31a47663be9bb7afc0` | **MATCH** |
| `tests/phase3_1_stage13a_remediation_verification.ts` | `027c28f4b1db9a342038eb4f36bad1aaee1cfd1baddf0f4cdd9e5fb9ec31768a` | `027c28f4b1db9a342038eb4f36bad1aaee1cfd1baddf0f4cdd9e5fb9ec31768a` | **MATCH** |
| **Aggregate `src/` Tree** | `72046e2a4fe253adf5aa69c8f079f6fa5cd11cbe8c955951f7a9421358d0b423` | `987b3551c4d13c840f7148ee0d56ba1e7c2e6c7926411b0a35fc23ded8e33c86` | **DIFF** *(from `ResultTemplateDesigner.tsx` only)* |

---

## 13. Known Limitations & Remaining Work

1. **Stage 15 — Full Devanagari OpenType Shaping (Pending)**: Required before production cutover if accurate Nepali pre-base *i-matra* (`ि`) and complex conjunct rendering is mandatory.
2. **Baseline Lock Update in Git**: When the developer commits this verified snapshot to Git before Fee Management, record the updated hash for `ResultTemplateDesigner.tsx` (or revert that 4-line UI fix if strict byte-equality with Stage 13A is preferred).
3. **Stage 14 Production Rollout Conditions**: Explicitly configure `FIREBASE_SERVICE_ACCOUNT_KEY`, `CAPTCHA_HMAC_SECRET`, `DEVICE_SECURITY_SECRET`, `TURNSTILE_SECRET_KEY`, and `VERCEL_ENV=production`; simplify `firestore.rules` L507 CEL complexity, add a dedicated JSON `/api/health` route, and upgrade `jspdf`/`nodemailer`/`dompurify` in a separate post-lock maintenance branch.
4. **Separate Future Scope**: Address `S11-FEE-05` during Fee/Salary work; decide separately on retiring `UploadTab.tsx`.

---

## 14. Final Audit Decision

**`CONDITIONALLY ACCEPTED — DOCUMENTED WORK REMAINS`**

The Result Management and Academic Promotion modules are functionally complete, secure, and verified across all 99 functional, RBAC, Nepal CDC grading, PDF, E2E, backup/restore, and concurrency checks (`0` functional defects). Once you review these findings and commit the baseline in Git, Result Management is safe to freeze so Fee Management development can begin.
