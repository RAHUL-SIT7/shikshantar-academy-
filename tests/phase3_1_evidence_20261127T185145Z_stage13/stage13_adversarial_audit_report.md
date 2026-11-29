# Stage 13 — Independent Adversarial Audit & Deep Verification Report

- **Timestamp (UTC)**: `2026-11-27T18:53:25.429Z`
- **Evidence Directory**: `tests/phase3_1_evidence_20261127T185145Z_stage13`
- **Final Decision**: **CONDITIONALLY ACCEPTED**
- **Source Code & Rules Unmodified**: `true` (all SHA-256 hashes identical pre/post run)
- **Production Firebase Hits**: `0` | **External Comms Dispatched**: `0`

## 1. Baseline File Hashes (Pre & Post Audit)

| Artifact | SHA-256 | Unchanged |
|---|---|---|
| `server.ts` | `341d3b0f7f21326d8ec3d73b133c1075ba523b4b69407e1789f099746e1405ff` | YES |
| `firestore.rules` | `f477503ac52142d6d2f947faddf84e338d00e73af8f4fa4afd80a05f044f4579` | YES |
| `package.json` | `b4eeb460015fe1c2d253627b44167e5496293e3f5ce2ca14491935f98abcdebf` | YES |
| `src/` tree aggregate | `b139a723cbe1e941b36dadfee96fe59c914134700b4de5243122949a286cd57e` | YES |
| `/tmp/dist_e2e` aggregate | `a2f2b0966497842477a3217c7409065da8b7b1ba87ab7c82cf9aaa08a30a84f1` | YES |

## 2. Executive Summary (Separated Stage 13 vs Stage 12 Results)

- **New Stage 13 Adversarial Checks**: **44/47 PASS**, **3 FAIL**, **0 BLOCKED**, **0 NOT TESTED**
- **Post-Audit Stage 12 Regression Rerun**: **45/45 PASS**, **0 FAIL** (`tests/phase3_1_evidence_20261127T185237Z_stage12`)

## 3. New Stage 13 Adversarial Test Results

| Test ID | Category | Status | Duration | Details |
|---|---|---|---|---|
| `S13-STRESS-01` | STRESS | **PASS** | 5882ms | 25 simultaneous requests produced exactly 1 enrollment (ENR-2084-000001), sourceClass='9', promoted=1, skipped=24, failed=0. |
| `S13-STRESS-02` | STRESS | **PASS** | 3687ms | 40 simultaneous requests handled safely: 200 OK=5, 429 Rate-Limited=35; exactly 1 target enrollment (ENR-2084-000002) created with sourceClass='9'. |
| `S13-STRESS-03` | STRESS | **PASS** | 418ms | Repeated tampered promotion returned SKIPPED (skippedCount=1); 2083 source (Class 9 Roll 10) and 2084 target (Class 10 Roll 10, sourceClass='9') untouched. |
| `S13-STRESS-04` | STRESS | **PASS** | 385ms | Post-abort retry yielded HTTP 200 (promoted=0, skipped=1) and exactly 1 consistent target enrollment (ENR-2084-000003). |
| `S13-STRESS-05` | STRESS | **PASS** | 66ms | Failed transaction rolled back cleanly: failedCount=1, SEQ_ENR_2084 unchanged (3), 0 lock docs, 0 target enrollments, SA0003 stayed in Class 8. |
| `S13-STRESS-06` | STRESS | **PASS** | 2356ms | First promotion succeeded (ENR-2084-000004); after full Express server restart, retry cleanly skipped (skippedCount=1) with single enrollment & sourceClass='9' intact. |
| `S13-STRESS-07` | STRESS | **FAIL** | 115ms | DEFECT FOUND: Cross-request duplicate Roll No. allowed! SA0003 was assigned Class 10 Sec A Roll 10 in 2084 BS even though SA0010 already holds Class 10 Sec A Roll 10 in 2084 BS (2 active enrollments share Roll 10). server.ts checks intra-batch conflicts in batchRollMap (line 5887) but does not validate against existing target-year student_enrollments. |
| `S13-AUTH-01` | SECURITY_AUTH | **PASS** | 54ms | Non-existent studentUid rejected (failedCount=1). |
| `S13-AUTH-02` | SECURITY_AUTH | **PASS** | 63ms | Deleted student account rejected (failedCount=1, 0 enrollments created). |
| `S13-AUTH-03` | SECURITY_AUTH | **PASS** | 63ms | Account with missing role rejected cleanly (failedCount=1, 0 enrollments). |
| `S13-AUTH-04` | SECURITY_AUTH | **PASS** | 13ms | Class Teacher blocked from /api/academic/execute-promotion (HTTP 403 Forbidden). |
| `S13-AUTH-05` | SECURITY_AUTH | **PASS** | 44ms | Admin UID rejected from receiving student enrollment (failedCount=1, 0 enrollments). |
| `S13-AUTH-06` | SECURITY_AUTH | **PASS** | 22ms | Student token rejected on both self-promotion and peer-promotion (HTTP 403). |
| `S13-AUTH-07` | SECURITY_AUTH | **PASS** | 66ms | Server ignored forged candidate payload fields and wrote authoritative permanentStudentId='SA0001', studentName='Aarav Shrestha', emisNumber='EMIS-8001'. |
| `S13-AUTH-08` | SECURITY_AUTH | **PASS** | 1107ms | All 8 unauthorized Firestore direct operations denied cleanly with PERMISSION_DENIED; Student 1 own-enrollment read allowed. |
| `S13-YEAR-01` | ACADEMIC_YEAR | **PASS** | 58ms | 2083 -> 2083 rejected with HTTP 400 (INVALID_YEAR_TRANSITION). |
| `S13-YEAR-02` | ACADEMIC_YEAR | **PASS** | 10ms | 2083 -> 2082 rejected with HTTP 400 (INVALID_YEAR_TRANSITION). |
| `S13-YEAR-03` | ACADEMIC_YEAR | **PASS** | 14ms | 2081 -> 2084 rejected with HTTP 403 (ACADEMIC_YEAR_NOT_ACTIVE). |
| `S13-YEAR-04` | ACADEMIC_YEAR | **PASS** | 19ms | 2083 -> 2085 rejected with HTTP 403 (TARGET_YEAR_ARCHIVED). |
| `S13-YEAR-05` | ACADEMIC_YEAR | **PASS** | 13ms | 2084 -> 2086 rejected with HTTP 403 (ACADEMIC_YEAR_NOT_ACTIVE). |
| `S13-YEAR-07` | ACADEMIC_YEAR | **PASS** | 9ms | 2026 -> 2084 rejected with HTTP 400 (Valid Bikram Sambat (B.S.) source and target academic years are required (e.g., 2083 and 2084).). |
| `S13-YEAR-06` | ACADEMIC_YEAR | **PASS** | 62ms | Valid forward BS promotion 2083 -> 2084 succeeded (HTTP 200, promotedCount=1). |
| `S13-RES-01` | RESULT_BOUNDARY | **PASS** | 1ms | Verified exact 35.00% boundary: 26.25/75 + 8.75/25 = D (Pass); 26.24/75 = NG; 8.74/25 = NG; 35/100 = D; 34.99/100 = NG. |
| `S13-RES-02` | RESULT_BOUNDARY | **PASS** | 1ms | Verified TH=60/75 (A) + PR=8.5/25 (NG) -> subjectGrade=NG, overallStatus=NG, overallGpa=null. |
| `S13-RES-03` | RESULT_BOUNDARY | **PASS** | 0ms | Verified TH=26/75 (NG) + PR=22/25 (A) -> subjectGrade=NG, overallStatus=NG, overallGpa=null. |
| `S13-RES-04` | RESULT_BOUNDARY | **PASS** | 178ms | Verified thMarks=0, prMarks="AB" (isIncomplete=false), and missing Student 3 Science unstored (distinct from 0). |
| `S13-RES-05` | RESULT_BOUNDARY | **PASS** | 88ms | Overflow marks (75.5/75 TH and 25.5/25 PR) both rejected with HTTP 400. |
| `S13-RES-06` | RESULT_BOUNDARY | **PASS** | 35ms | Negative marks (-0.01, -5) rejected with HTTP 400. |
| `S13-RES-07` | RESULT_BOUNDARY | **PASS** | 60ms | Incomplete Science submission blocked with HTTP 400. |
| `S13-RES-08` | RESULT_BOUNDARY | **PASS** | 44ms | Premature approve-exam (HTTP 400) and premature publish (HTTP 400) both blocked. |
| `S13-RES-09` | RESULT_BOUNDARY | **PASS** | 19ms | Empty reason and <10 char unpublish reason both rejected with HTTP 400. |
| `S13-RES-10` | RESULT_BOUNDARY | **PASS** | 684ms | Unpublished, corrected Science TH 64->65, resubmitted, approved, and republished (SA0001 GPA=3.8, 89%, rank=null). |
| `S13-RES-11` | RESULT_BOUNDARY | **PASS** | 20ms | Cross-student ?studentId=SA0002 and ?studentId=student-2-uid both rejected with HTTP 403. |
| `S13-HIST-01` | HISTORICAL_INTEGRITY | **PASS** | 11ms | Verified 2082 (Class 7 Roll 1) and 2083 (Class 8 Roll 1) enrollments remained untouched. |
| `S13-HIST-02` | HISTORICAL_INTEGRITY | **PASS** | 3ms | 2082 BS published resultSummary & templateSnapshot preserved verbatim (Class 7, Rank #1, GPA 4.0). |
| `S13-HIST-03` | HISTORICAL_INTEGRITY | **PASS** | 169ms | All permanentStudentId, studentId, and emisNumber fields match 100% across /users and all enrollments. |
| `S13-HIST-04` | HISTORICAL_INTEGRITY | **PASS** | 12ms | 2082 historical Rank #1 preserved; new 2083 SECOND_TERMINAL has rank=null (no fabricated ranks). |
| `S13-HIST-05` | HISTORICAL_INTEGRITY | **PASS** | 8ms | Scanned 15 student_enrollments documents: 0 duplicate (studentUid, bsYear) records. |
| `S13-PDF-01` | PDF_UI | **FAIL** | 79ms | DEFECT FOUND IN PDF LAYOUT: 54-char studentName width is 95.5mm at 9.5pt Bold, exceeding the 58mm column gap between Student Name value (x=47mm) and "Class / Section:" label (x=107mm) in src/lib/reportCardPdfGenerator.ts:341 (written unconditionally without maxWidth/truncation/wrapping), colliding with Class/Section. |
| `S13-PDF-02` | PDF_UI | **FAIL** | 7ms | DEFECT FOUND IN PDF NEPALI RENDERING: src/lib/reportCardPdfGenerator.ts only maps fonts to built-in WinAnsi PDF Type1 fonts (helvetica, Helvetica, courier, Courier, times, Times, zapfdingbats, ZapfDingbats, symbol, Symbol) with zero embedded Devanagari/Unicode TTF font (no addFont / ToUnicode CMap for U+0900–U+097F). Devanagari strings ("आरव श्रेष्ठ") are corrupted/garbled via WinAnsi 8-bit charCode encoding inside the PDF. |
| `S13-PDF-03` | PDF_UI | **PASS** | 7ms | Minimal optional fields PDF generated cleanly (22356 bytes, valid %PDF header, zero undefined/NaN text objects). |
| `S13-PDF-04` | PDF_UI | **PASS** | 82ms | Generated valid A4 PDFs for PASSED (24419 bytes) and NG (25447 bytes, NG Failed Subjects box verified). |
| `S13-PDF-05` | PDF_UI | **PASS** | 12333ms | Desktop (1440x900) and Mobile (390x844) rendered with zero horizontal overflow (390px <= 390px) and visible navigation. |
| `S13-PDF-06` | PDF_UI | **PASS** | 7463ms | Student visiting /admin redirected away (/) with zero Admin controls; /result?studentId=SA0002 rendered only own Aarav Shrestha marks with zero Binisha Karki peer data. |
| `S13-BACKUP-01` | BACKUP_RECOVERY | **PASS** | 178ms | Exported 98 emulator docs across 12 collections/subcollections to backup_snapshot_emulator.json. |
| `S13-BACKUP-02` | BACKUP_RECOVERY | **PASS** | 1007ms | Wiped emulator cleanly and restored 100% of collections & subcollections with exact count parity. |
| `S13-BACKUP-03` | BACKUP_RECOVERY | **PASS** | 36ms | Restored historical 2082 Rank #1, templateSnapshot, 2083->2084 enrollment lineage (sourceEnrollmentId=ENR-2083-000001), and API retrieval (2 results) matched 100%. |

## 4. Discovered Defects & Targeted Fix Recommendations

### S13-STRESS-07 — Adversarial cross-request duplicate Roll No. conflict protection in target class/section/year

- **Finding**: DEFECT FOUND: Cross-request duplicate Roll No. allowed! SA0003 was assigned Class 10 Sec A Roll 10 in 2084 BS even though SA0010 already holds Class 10 Sec A Roll 10 in 2084 BS (2 active enrollments share Roll 10). server.ts checks intra-batch conflicts in batchRollMap (line 5887) but does not validate against existing target-year student_enrollments.
- **Reproduction Steps**:
  - 1. Promote SA0010 into targetAcademicYear="2084", targetClass="10", targetSection="A", targetRoll="10".
  - 2. Send a second POST /api/academic/execute-promotion for SA0003 with targetAcademicYear="2084", targetClass="10", targetSection="A", targetRoll="10".
  - 3. Observe HTTP 200 and 2 enrollments in 2084 BS Class 10-A sharing rollNumber="10".
- **Recommended Targeted Fix**: Inside the transaction or pre-transaction target-year check in /api/academic/execute-promotion, load active roll assignments in targetBsYear (excluding the same studentUid) and reject conflicting (targetClass, targetSection, targetRoll) values with HTTP 400 or student failure.

### S13-PDF-01 — PDF geometry check with very long student name (overflow / label collision audit)

- **Finding**: DEFECT FOUND IN PDF LAYOUT: 54-char studentName width is 95.5mm at 9.5pt Bold, exceeding the 58mm column gap between Student Name value (x=47mm) and "Class / Section:" label (x=107mm) in src/lib/reportCardPdfGenerator.ts:341 (written unconditionally without maxWidth/truncation/wrapping), colliding with Class/Section.
- **Reproduction Steps**:
  - 1. Call buildReportCardPdf with studentName="Chandra Bahadur Bishwakarma Adhikari Shrestha Maharjan".
  - 2. src/lib/reportCardPdfGenerator.ts:341 calls pdf.text(studentName, contentX + 30, y + 5.8) with no maxWidth/splitTextToSize.
  - 3. Measured text width (~98mm) extends past x=107mm where "Class / Section:" is drawn.
- **Recommended Targeted Fix**: Apply pdf.splitTextToSize or shrink-to-fit / ellipsis truncation within ~57mm max width on Student Name in src/lib/reportCardPdfGenerator.ts:341.
- **Evidence**: `pdfs/edge_long_name.pdf`

### S13-PDF-02 — PDF Devanagari / Nepali Unicode script encoding audit

- **Finding**: DEFECT FOUND IN PDF NEPALI RENDERING: src/lib/reportCardPdfGenerator.ts only maps fonts to built-in WinAnsi PDF Type1 fonts (helvetica, Helvetica, courier, Courier, times, Times, zapfdingbats, ZapfDingbats, symbol, Symbol) with zero embedded Devanagari/Unicode TTF font (no addFont / ToUnicode CMap for U+0900–U+097F). Devanagari strings ("आरव श्रेष्ठ") are corrupted/garbled via WinAnsi 8-bit charCode encoding inside the PDF.
- **Reproduction Steps**:
  - 1. Pass Nepali Devanagari text (e.g., studentName="आरव श्रेष्ठ") to buildReportCardPdf().
  - 2. Inspect resolvePdfFontFamily() in src/lib/reportCardPdfGenerator.ts:36-45 — returns only "helvetica" | "times" | "courier".
  - 3. Open generated edge_nepali_unicode.pdf: Devanagari glyphs do not render properly in built-in Type1 WinAnsi fonts.
- **Recommended Targeted Fix**: Bundle and register a Unicode Devanagari-capable TTF font (e.g., NotoSansDevanagari) via jsPDF addFileToVFS/addFont when non-ASCII Devanagari characters are detected, or render via Unicode-capable PDF pipeline.
- **Evidence**: `pdfs/edge_nepali_unicode.pdf`

## 5. Security & Historical Integrity Findings

- **Security**: API & Firestore Rules fail-closed across unauthorized Promotion, Result entry/review/approve/publish/unpublish, student_enrollment_locks (explicitly denied to all client SDKs), and cross-student reads.
- **Security**: Stage 11/12 CEL note confirmed: firestore.rules match /exams/{examId} allow update (L507) approaches the 1,000-CEL limit on unauthorized teacher fall-through (still fails closed with PERMISSION_DENIED), and match /resultSummary/{summaryId} allow create (L607) requires numeric percentage (blocking client-SDK NG writes while Admin SDK /api/results/publish handles percentage: null).
- **Historical Integrity**: 2082 BS historical enrollments (ENR-2082-000001) and 2083 BS source enrollments remained 100% immutable across 25-way/40-way concurrency bursts, server restarts, and result republishing.
- **Historical Integrity**: 2082 BS published resultSummary & frozen templateSnapshot (Rank #1, motto preserved) remained unchanged; new 2083 exams kept rank=null.
- **Historical Integrity**: Zero duplicate (studentUid, bsYear) enrollment records across Firestore after all stress tests and backup recovery.

## 6. Post-Audit Stage 12 Full Regression Summary (45 Checks)

- **Stage 12 Rerun Directory**: `tests/phase3_1_evidence_20261127T185237Z_stage12`
- **Result**: **45/45 PASS**

| Stage 12 ID | Status | Title |
|---|---|---|
| `S12-ADMIN-01` | **PASS** | Initialize and manage examinations with idempotency and inactive-year lock |
| `S12-ADMIN-02` | **PASS** | Configure academic year, class, section, and subjects with 35% Nepal CDC pass marks |
| `S12-ADMIN-03` | **PASS** | Access Result Preparation in real browser UI (/admin?tab=prep) |
| `S12-TCH-01` | **PASS** | Scoped access for Class Teacher and Subject Teacher to assigned classes and subjects only |
| `S12-TCH-02` | **PASS** | Correct student roster appears for assigned class, section, and academic year |
| `S12-TCH-05` | **PASS** | Invalid marks are rejected (negative, > fullMarks, non-numeric, simultaneous numeric + AB) |
| `S12-TCH-09` | **PASS** | Unassigned classes, subjects, and students remain inaccessible across API and Firestore Rules |
| `S12-TCH-03` | **PASS** | Marks can be entered, saved, and reloaded accurately by assigned Teachers |
| `S12-TCH-04` | **PASS** | Numeric zero (0), Absent ("AB"), and missing (null) marks remain distinct |
| `S12-ADMIN-06` | **PASS** | Admin sees incomplete and pending subjects and premature approval/publication is blocked |
| `S12-ADMIN-04` | **PASS** | Admin can enter/complete marks and manage correction requests where authorized |
| `S12-TCH-07` | **PASS** | Subject submission and multi-teacher notification workflow |
| `S12-TCH-08` | **PASS** | Teachers cannot review, approve, publish, or unpublish results |
| `S12-ADMIN-05` | **PASS** | Admin reviews all required teacher submissions |
| `S12-TCH-06` | **PASS** | Corrections follow the required authorization and audit process |
| `S12-ADMIN-07` | **PASS** | Approve only complete and valid results without auto-publishing |
| `S12-STU-02` | **PASS** | Draft and approved-but-unpublished results remain hidden from Students |
| `S12-ADMIN-08` | **PASS** | Explicit Admin result publication and audit record generation |
| `S12-ADMIN-09` | **PASS** | Unpublish with mandatory reason (>= 10 chars) and re-publication lifecycle |
| `S12-ADMIN-10` | **PASS** | Admin can view historical results and current report cards |
| `S12-ADMIN-11` | **PASS** | Manage applicable result templates while preserving historical template snapshots |
| `S12-STU-01` | **PASS** | Student can access only their own published results |
| `S12-STU-03` | **PASS** | Another student records cannot be accessed by changing URLs, IDs, or API parameters |
| `S12-STU-04` | **PASS** | GPA, percentage, grades, and PASSED status are displayed accurately for Passing Student 1 |
| `S12-STU-05` | **PASS** | NG result displays GPA and percentage as "-" and lists failed subjects |
| `S12-STU-06` | **PASS** | PDF report-card download and A4 structure verification |
| `S12-STU-07` | **PASS** | Historical published report cards remain unchanged for Student |
| `S12-SEC-01` | **PASS** | Canonical Nepal CDC 35% grading invariants (independent TH/PR, NG propagation, no invented ranks) |
| `S12-PROMO-01` | **PASS** | Normal promotion across supported class transitions (Play Group -> Nursery, 8 -> 9, 10 -> Graduated) |
| `S12-PROMO-02` | **PASS** | Class 9 to Class 10 promotion (2083 BS -> 2084 BS) |
| `S12-PROMO-03` | **PASS** | Academic year transition using Bikram Sambat years and invalid year rejection |
| `S12-PROMO-04` | **PASS** | Permanent student ID and EMIS number remain unchanged across promotions |
| `S12-PROMO-05` | **PASS** | Historical enrollment records (2082 BS & 2083 BS source snapshot) remain unchanged |
| `S12-PROMO-06` | **PASS** | Historical published results and report snapshots remain unchanged after student promotion |
| `S12-PROMO-07` | **PASS** | No duplicate target enrollment and duplicate target Roll No. conflict rejection |
| `S12-PROMO-08` | **PASS** | Repeated promotion requests are safely idempotent without corrupting sourceClass or creating duplicate enrollments |
| `S12-PROMO-09` | **PASS** | Invalid, missing, deleted, or non-student records are rejected |
| `S12-PROMO-10` | **PASS** | Inactive or archived academic years are rejected during Academic Promotion |
| `S12-PROMO-11` | **PASS** | Concurrent promotion attempts do not create duplicate or inconsistent target enrollments |
| `S12-PROMO-12` | **PASS** | Failure during promotion does not leave partial or contradictory enrollment data |
| `S12-PROMO-13` | **PASS** | Verify database state after reload and a fresh authenticated browser session |
| `S12-SEC-02` | **PASS** | Stage 11 Firestore CEL fall-through warning investigation on match /exams/{examId} allow update (L507) |
| `S12-SEC-03` | **PASS** | Direct Firestore Rules authorization matrix across Admin, Assigned Teacher, Unassigned Teacher, and Student |
| `S12-SEC-04` | **PASS** | Obsolete UploadTab component retirement audit (Excel upload excluded by policy) |
| `S12-SEC-05` | **PASS** | Zero external email/SMS/WhatsApp dispatches, zero production Firebase hits, and zero assertion errors |
