# Final Acceptance Summary — Stage 13A, Result Management & Verified Academic Promotion

- **Acceptance Timestamp (UTC)**: `2026-11-27T20:31:00Z`
- **Status**: **APPROVED & SOURCE-LOCKED (LOCAL / ISOLATED EMULATOR VERIFIED ONLY)**
- **Production Deployment Status**: **NOT DEPLOYED TO PRODUCTION.** Production deployment, production Firestore rules push, and production data operations remain withheld pending separate future authorization. This summary makes no claim that production is verified or live.

---

## 1. Accepted & Source-Locked Modules and Functionality

1. **Result Management Lifecycle (Locked)**:
   - Examination initialization & resumption (`/api/exams/initialize-or-resume`) with operation idempotency and inactive/archived academic year locks.
   - Academic year (`2081`–`2085` B.S.), class, section, and subject configuration with Nepal CDC 35% independent Theory and Practical pass thresholds.
   - Canonical Nepal CDC grading & evaluation (`src/lib/nepalGradingEngine.ts`, `src/lib/canonicalResultEvaluator.ts`): independent 35% TH/PR pass rules, strict `NG` propagation (overall `GPA: null` / `'-'`, `percentage: null` / `'-'`, failed subject listing), distinct handling of `0`, `"AB"`, and missing/`null` marks, and zero fabricated ranks.
   - Scoped Teacher marks entry & subject submission (`/api/results/save-marks`, `/api/results/submit-subject`) enforcing class/subject teaching assignments and input bounds (`0 <= marks <= fullMarks`, no simultaneous numeric + AB).
   - Admin review, correction authorization, exam approval, explicit publication, and reasoned unpublication/republication (`/api/results/review-subject`, `/api/results/approve-exam`, `/api/results/publish`, `/api/results/unpublish`) with audit logging and multi-teacher notifications.
   - Student Result Portal (`src/pages/Result.tsx`, `/api/student/published-results`) with strict student isolation (`?studentId=` peer tampering blocked HTTP 403; draft/approved-but-unpublished results hidden), historical result viewing, and frozen `templateSnapshot` preservation.
   - Official A4 Report Card PDF Generation (`src/lib/reportCardPdfGenerator.ts`, `src/lib/notoDevanagariFonts.ts`): width-aware wrapping/shrink-to-fit for long student names (verified across short, medium, 54-char, and 74-char names), lazy embedded `NotoSansDevanagari` (`normal` + `bold` TTF) with mixed English/Devanagari run splitting, and compact Type1 typography (`helvetica`, `times`, `courier`) for English-only PDFs.

2. **Verified Academic Promotion & Historical Record Safety (Locked)**:
   - Backend transactional promotion (`/api/academic/execute-promotion` in `server.ts`, UI in `src/components/admin/AcademicPromotionTab.tsx`, engine in `src/lib/academicPromotionEngine.ts`):
     - Transactional per-student target-year lock (`student_enrollment_locks/{targetBsYear}_{studentUid}`) guaranteeing concurrency-safe single target enrollment and idempotency across retries, client aborts, and server restarts.
     - Transactional target Roll No. uniqueness (`student_enrollment_roll_locks/{targetBsYear}_{class}_{section}_{roll}` + full target-year `student_enrollments` scan inside `db.runTransaction`), preventing sequential and concurrent duplicate roll assignments while allowing `GRADUATED`/`TRANSFERRED`/`INACTIVE` records not to block active rolls.
     - Strict normalized `role === "student"` identity enforcement (rejecting admins, teachers, missing-role, deleted, and non-existent UIDs) and authoritative `/users/{uid}` permanent ID / EMIS binding.
     - Bikram Sambat forward-only academic year transition enforcement (rejecting same-year, backward, archived, and AD/invalid years).
     - Preservation of Play Group → Nursery, Class 8 → Class 9, Class 9 → Class 10, Class 10 → Graduated, permanent student IDs, EMIS numbers, prior enrollment history, and historical published results.

3. **Explicitly Excluded / Preserved Unchanged (Not Locked as Active Scope)**:
   - Attendance Management: not implemented (excluded).
   - Excel/CSV Result Upload (`src/components/admin/UploadTab.tsx`): excluded by policy and preserved untouched pending separate retirement approval.
   - Fees, Salary, and unrelated ERP modules: untouched.
   - `firestore.rules` and `package.json`: unchanged from Stage 13 baseline.

---

## 2. Exact Test Counts & Preserved Evidence Locations

| Stage / Scope | Result | Evidence Report Path |
|---|---|---|
| Stages 1–6 Baseline (RBAC & Core Result Workflows) | **29 / 29 PASS** | `tests/phase3_1_evidence_20261126_1257/suite1_rbac_workflow.json` |
| Stage 7A (Admin Browser E2E) | **10 / 10 PASS** | `tests/phase3_1_evidence_20261126_1308/stage7a_admin_report.json` |
| Stage 7B (Teacher Browser E2E) | **14 / 14 PASS** | `tests/phase3_1_evidence_20261126_1955/stage7b_teachers_report.json` |
| Stage 7C (Student Browser E2E) | **14 / 14 PASS** | `tests/phase3_1_evidence_20261126_2040/stage7c_students_report.json` |
| Stage 8 (Multi-Teacher Notifications) | **26 / 26 PASS** | `tests/phase3_1_evidence_20261126_2102/stage8_notifications_report.json` |
| Stage 9 (4-Exam PDF Inspection) | **14 / 14 PASS** | `tests/phase3_1_evidence_20261126_2156/stage9_pdf_inspection_report.json` |
| Stage 10 (Security & Readiness Ledger; 1–10 Consolidated) | **32 / 32 PASS** (**139 / 139 PASS** total) | `tests/phase3_1_evidence_20261127_111415_stage10/stage10_security_readiness_report.json` & `phase3_1_consolidated_final_report.json` |
| Stage 11 (Full System Regression — Pre-Lock Assessment) | **37 / 40 PASS** (1 FAIL `S11-ATT-01` excluded Attendance, 1 BLOCKED `S11-MOD-01` excluded Excel Upload, 1 NOT TESTED `S11-MOD-03` unconfigured Email/WhatsApp) | `tests/phase3_1_evidence_20261127T144253Z_stage11/stage11_full_regression_report.json` |
| Stage 12 (Initial Result & Promotion Acceptance Run) | **45 / 45 PASS** | `tests/phase3_1_evidence_20261127T175605Z_stage12/stage12_result_acceptance_report.json` |
| Stage 13 (Independent Adversarial Audit & Pre-Fix Stage 12 Rerun) | **44 / 47 PASS** (3 verified defects found: `S13-STRESS-07`, `S13-PDF-01`, `S13-PDF-02`) + **45 / 45 PASS** Stage 12 rerun | `tests/phase3_1_evidence_20261127T185145Z_stage13/stage13_adversarial_audit_report.json` & `tests/phase3_1_evidence_20261127T185237Z_stage12/stage12_result_acceptance_report.json` |
| **Stage 13A (Post-Remediation Stage 13 Suite)** | **47 / 47 PASS** | `tests/phase3_1_evidence_20261127T194203Z_stage13a/stage13a_remediation_report.json` & `.md` |
| **Stage 13A (New Targeted Remediation Checks)** | **8 / 8 PASS** | `tests/phase3_1_evidence_20261127T194203Z_stage13a/stage13a_remediation_report.json` & `.md` |
| **Stage 13A (Post-Remediation Stage 12 Full Regression)** | **45 / 45 PASS** | `tests/phase3_1_evidence_20261127T194312Z_stage12/stage12_result_acceptance_report.json` |
| **Build & TypeScript Verification** | **PASS** (`vite build` + `tsc --noEmit`) | Verified after Stage 13A edits with 0 errors |

---

## 3. Source Hashes of Locked Files (SHA-256)

Aggregate `src/` tree SHA-256: `72046e2a4fe253adf5aa69c8f079f6fa5cd11cbe8c955951f7a9421358d0b423`

| Locked File | SHA-256 |
|---|---|
| `server.ts` | `ef787afcf19557461e8d9291ea8403f472a929df012214a395b61e8bfd67ef36` |
| `firestore.rules` | `f477503ac52142d6d2f947faddf84e338d00e73af8f4fa4afd80a05f044f4579` |
| `package.json` | `b4eeb460015fe1c2d253627b44167e5496293e3f5ce2ca14491935f98abcdebf` |
| `src/lib/nepalGradingEngine.ts` | `1918bae6811edd84f5e9a87767b98dfb9d29f0232f7b610ee1d39ae0f527f4a8` |
| `src/lib/canonicalResultEvaluator.ts` | `607bea7a575994cc0cff1646758d8b7b888e9bfd6a89ae62a386c632c36bb406` |
| `src/lib/resultPreparationEngine.ts` | `363597321af27413a2793a2ea670993b2c00d4e4e4a16a7a65e6ae5f4e2fb185` |
| `src/lib/academicPromotionEngine.ts` | `351857454f5d1cdebd841e3e571481c0f084cd793ddd20b26a71344309ae8192` |
| `src/lib/academicYearEngine.ts` | `51e3801a2033b6b43c4cd35192ea35d33ffd862e80d2efc95d912ad67319fd57` |
| `src/lib/classResultMatrixEngine.ts` | `31dbdacd814adf89967062579127cb3e60779a843b601aab610aac3c4346b10b` |
| `src/lib/personalizedRemarkEngine.ts` | `b344ec2150cea07041d5dfafce86a8ef48116438a22428220961ebb45dab28d7` |
| `src/lib/studentRemarksEngine.ts` | `961f94e9b661bf3b0e73da6f6f65b0aa89b34d6471e0ab51e904ab35664b12b2` |
| `src/lib/activeTemplateLoader.ts` | `2b076865bcfc4524f1f3c921db9feb92a0a8fcf875c98b9ae2c885a8a4b3ca50` |
| `src/lib/reportCardPdfGenerator.ts` | `d595e4abc637267cc2b463e03c803155599b552691d7e23414f45306a56373ee` |
| `src/lib/notoDevanagariFonts.ts` | `9a073904c8bd98cb3322fa846ec81f25f699fd844933ab8add4688bbdf216e48` |
| `src/pages/Result.tsx` | `0fadca2ed77a7fda56a5197de04c2f4e473753fb5ba00b86b6bb1ae131e4085e` |
| `src/components/admin/ResultPreparationTab.tsx` | `6950dfb2a73c6e297cdea14da7cd0eb3396b27b5614bd0631139b1404eb669ac` |
| `src/components/admin/AcademicPromotionTab.tsx` | `65295fdb30394c25022cbe8906d949eef8835ad737a1107bcac214312d003612` |
| `src/components/admin/AcademicYearManagementTab.tsx` | `a146203edce548337604f7203f93537c2846efee169621f0063c3208c9fa9439` |
| `src/components/admin/ClassResultMatrix.tsx` | `481ff7299b2dbf15f4d060e76d7c88e422f29fa29401cf2c2235ee84956b0007` |
| `src/components/admin/IndividualStudentResultTab.tsx` | `7796953e0b85a86235470c0c39ba70d405bc101bed331d4b08ce6a12a5b2f77c` |
| `src/components/admin/ReportCardTemplate.tsx` | `1fab834b4a89cbaf44dbaba27888309dcf226b27710a173bc55fcf943b747af2` |
| `src/components/admin/ResultTemplateDesigner.tsx` | `71fbff65903add4017ac6e11be3204eeddeeb06083279db8c9f9a074cf274618` |
| `src/components/admin/UploadTab.tsx` *(obsolete — preserved, not deleted)* | `cfa91a2e375e19cbdb49cf29e9456022a4f1c418708d65d07aefa09f0d2104ca` |
| `tests/phase3_1_stage12_result_lock_and_promotion_safety.ts` | `42bb761f604dbdfc5ef279d64d1804d3586285ceaac775d83837aa2a224482bf` |
| `tests/phase3_1_stage13_adversarial_audit.ts` | `830e3a7d2e43e8f69f4dc8b7ab0c60216b65e2ca2ce94b31a47663be9bb7afc0` |
| `tests/phase3_1_stage13a_remediation_verification.ts` | `027c28f4b1db9a342038eb4f36bad1aaee1cfd1baddf0f4cdd9e5fb9ec31768a` |

---

## 4. Known Limitations

1. **Devanagari OpenType Complex Shaping in jsPDF**:
   - `NotoSansDevanagari-Regular.ttf` and `NotoSansDevanagari-Bold.ttf` are embedded via `jsPDF.addFileToVFS`/`addFont` (`Identity-H` + `ToUnicode` CMap) whenever Devanagari Unicode (`U+0900–U+097F`) is present, eliminating WinAnsi character corruption and preserving full Unicode text and mixed English/Devanagari inline rendering.
   - However, jsPDF's native TrueType renderer maps codepoints directly without an OpenType GSUB/HarfBuzz shaping engine, so complex conjunct ligatures and pre-base vowel signs (e.g., short *i-matra* `ि`) do not visually reorder before the consonant cluster as a native browser/HarfBuzz engine does. Achieving full OpenType shaping in the future would require a client-side shaper (`harfbuzzjs`/canvas rasterization) or headless-browser HTML-to-PDF rendering.

2. **Firestore Security Rules Expression-Limit Warning (`L507`) & Client-SDK `NG` Write Guard (`L607`)**:
   - In `firestore.rules`, `match /exams/{examId} allow update` (L507) approaches Firestore's 1,000-CEL expression evaluation ceiling when an unauthorized teacher hits the fallback rules path (`Unable to evaluate the expression as the maximum of 1000 expressions to evaluate has been reached`). Firestore fails **closed** (`PERMISSION_DENIED`), so unauthorized writes are blocked (`S12-SEC-02`, `S12-SEC-03`), though simplifying that rule predicate remains a future cleanup option if desired.
   - Additionally, `match /resultSummary/{summaryId} allow create` (L607) requires numeric `percentage` on direct client-SDK creates; all official `NG` publication writes (`percentage: null`) execute server-side through the Admin SDK via `/api/results/publish`.

3. **Deferred / Excluded Capabilities**:
   - Attendance Management and Excel/CSV upload (`UploadTab.tsx`) are excluded and remain inactive/obsolete.
   - External email/WhatsApp dispatch verification was blocked/excluded in isolated emulator runs (`S11-MOD-03`).

---

## 5. Production Deployment & Non-Modification Statement

- **No changes** were made to `server.ts`, `src/`, `firestore.rules`, `package.json`, `UploadTab.tsx`, or any Stage 1–13A evidence directories during this final acceptance lock step.
- **No production Firestore rules or production database records** were modified.
- **Production deployment has NOT occurred.** Neither the application nor `firestore.rules` has been deployed to production, and production is not claimed to be verified or live. Production rollout remains a separate, explicitly authorized future step.
