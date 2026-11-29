# Stage 13A — Targeted Remediation Verification & Full Regression Report

- **Timestamp (UTC)**: `2026-11-27T21:54:35.867Z`
- **Evidence Directory**: `tests/phase3_1_evidence_20261127T215236Z_stage13a`
- **Final Decision**: **REJECTED**
- **Production Firebase Hits**: `0` | **External Comms Dispatched**: `0`

## 1. Source Hash Comparison (Stage 13 Baseline vs Stage 13A)

| Artifact | Stage 13 Baseline SHA-256 | Stage 13A Current SHA-256 | Status |
|---|---|---|---|
| `server.ts` | `341d3b0f7f21326d8ec3d73b133c1075ba523b4b69407e1789f099746e1405ff` | `ef787afcf19557461e8d9291ea8403f472a929df012214a395b61e8bfd67ef36` | CHANGED (Fix 1) |
| `firestore.rules` | `f477503ac52142d6d2f947faddf84e338d00e73af8f4fa4afd80a05f044f4579` | `f477503ac52142d6d2f947faddf84e338d00e73af8f4fa4afd80a05f044f4579` | UNCHANGED |
| `package.json` | `b4eeb460015fe1c2d253627b44167e5496293e3f5ce2ca14491935f98abcdebf` | `b4eeb460015fe1c2d253627b44167e5496293e3f5ce2ca14491935f98abcdebf` | UNCHANGED |
| `src/` tree aggregate | `b139a723cbe1e941b36dadfee96fe59c914134700b4de5243122949a286cd57e` | `987b3551c4d13c840f7148ee0d56ba1e7c2e6c7926411b0a35fc23ded8e33c86` | CHANGED (Fix 2 & 3) |
| `/tmp/dist_e2e` aggregate | `a2f2b0966497842477a3217c7409065da8b7b1ba87ab7c82cf9aaa08a30a84f1` | `10a832842efe20b2aa019df4c7c7042d60a01e9a52306440244a9ff8e35e7a7f` | REBUILT |

## 2. Executive Summary

- **Stage 13 Checks (47 checks, incl. 3 remediated defects)**: **47/47 PASS**
- **Stage 13A New Targeted Checks**: **7/8 PASS**
- **Post-Remediation Stage 12 Full Regression**: **45/45 PASS** (`tests/phase3_1_evidence_20261127T215347Z_stage12`)

## 3. All 47 Stage 13 Checks (Remediated + Adversarial Regression)

| Test ID | Category | Status | Duration | Details |
|---|---|---|---|---|
| `S13-STRESS-01` | STRESS | **PASS** | 5793ms | 25 simultaneous requests produced exactly 1 enrollment (ENR-2084-000001), sourceClass='9', promoted=1, skipped=24, failed=0. |
| `S13-STRESS-02` | STRESS | **PASS** | 3229ms | 40 simultaneous requests handled safely: 200 OK=5, 429 Rate-Limited=35; exactly 1 target enrollment (ENR-2084-000002) created with sourceClass='9'. |
| `S13-STRESS-03` | STRESS | **PASS** | 454ms | Repeated tampered promotion returned SKIPPED (skippedCount=1); 2083 source (Class 9 Roll 10) and 2084 target (Class 10 Roll 10, sourceClass='9') untouched. |
| `S13-STRESS-04` | STRESS | **PASS** | 385ms | Post-abort retry yielded HTTP 200 (promoted=0, skipped=1) and exactly 1 consistent target enrollment (ENR-2084-000003). |
| `S13-STRESS-05` | STRESS | **PASS** | 79ms | Failed transaction rolled back cleanly: failedCount=1, SEQ_ENR_2084 unchanged (3), 0 lock docs, 0 target enrollments, SA0003 stayed in Class 8. |
| `S13-STRESS-06` | STRESS | **PASS** | 2424ms | First promotion succeeded (ENR-2084-000004); after full Express server restart, retry cleanly skipped (skippedCount=1) with single enrollment & sourceClass='9' intact. |
| `S13-STRESS-07` | STRESS | **PASS** | 128ms | Cross-request duplicate Roll No. in 2084 BS Class 10-A was transactionally rejected (failedCount=1, promotedCount=0, success=false); rollNumber="10" remains exclusively held by SA0010 and SA0003 stays untouched in Class 8. |
| `S13-AUTH-01` | SECURITY_AUTH | **PASS** | 40ms | Non-existent studentUid rejected (failedCount=1). |
| `S13-AUTH-02` | SECURITY_AUTH | **PASS** | 59ms | Deleted student account rejected (failedCount=1, 0 enrollments created). |
| `S13-AUTH-03` | SECURITY_AUTH | **PASS** | 45ms | Account with missing role rejected cleanly (failedCount=1, 0 enrollments). |
| `S13-AUTH-04` | SECURITY_AUTH | **PASS** | 12ms | Class Teacher blocked from /api/academic/execute-promotion (HTTP 403 Forbidden). |
| `S13-AUTH-05` | SECURITY_AUTH | **PASS** | 41ms | Admin UID rejected from receiving student enrollment (failedCount=1, 0 enrollments). |
| `S13-AUTH-06` | SECURITY_AUTH | **PASS** | 23ms | Student token rejected on both self-promotion and peer-promotion (HTTP 403). |
| `S13-AUTH-07` | SECURITY_AUTH | **PASS** | 74ms | Server ignored forged candidate payload fields and wrote authoritative permanentStudentId='SA0001', studentName='Aarav Shrestha', emisNumber='EMIS-8001'. |
| `S13-AUTH-08` | SECURITY_AUTH | **PASS** | 1155ms | All 8 unauthorized Firestore direct operations denied cleanly with PERMISSION_DENIED; Student 1 own-enrollment read allowed. |
| `S13-YEAR-01` | ACADEMIC_YEAR | **PASS** | 51ms | 2083 -> 2083 rejected with HTTP 400 (INVALID_YEAR_TRANSITION). |
| `S13-YEAR-02` | ACADEMIC_YEAR | **PASS** | 10ms | 2083 -> 2082 rejected with HTTP 400 (INVALID_YEAR_TRANSITION). |
| `S13-YEAR-03` | ACADEMIC_YEAR | **PASS** | 14ms | 2081 -> 2084 rejected with HTTP 403 (ACADEMIC_YEAR_NOT_ACTIVE). |
| `S13-YEAR-04` | ACADEMIC_YEAR | **PASS** | 28ms | 2083 -> 2085 rejected with HTTP 403 (TARGET_YEAR_ARCHIVED). |
| `S13-YEAR-05` | ACADEMIC_YEAR | **PASS** | 20ms | 2084 -> 2086 rejected with HTTP 403 (ACADEMIC_YEAR_NOT_ACTIVE). |
| `S13-YEAR-07` | ACADEMIC_YEAR | **PASS** | 33ms | 2026 -> 2084 rejected with HTTP 400 (Valid Bikram Sambat (B.S.) source and target academic years are required (e.g., 2083 and 2084).). |
| `S13-YEAR-06` | ACADEMIC_YEAR | **PASS** | 67ms | Valid forward BS promotion 2083 -> 2084 succeeded (HTTP 200, promotedCount=1). |
| `S13-RES-01` | RESULT_BOUNDARY | **PASS** | 1ms | Verified exact 35.00% boundary: 26.25/75 + 8.75/25 = D (Pass); 26.24/75 = NG; 8.74/25 = NG; 35/100 = D; 34.99/100 = NG. |
| `S13-RES-02` | RESULT_BOUNDARY | **PASS** | 0ms | Verified TH=60/75 (A) + PR=8.5/25 (NG) -> subjectGrade=NG, overallStatus=NG, overallGpa=null. |
| `S13-RES-03` | RESULT_BOUNDARY | **PASS** | 1ms | Verified TH=26/75 (NG) + PR=22/25 (A) -> subjectGrade=NG, overallStatus=NG, overallGpa=null. |
| `S13-RES-04` | RESULT_BOUNDARY | **PASS** | 249ms | Verified thMarks=0, prMarks="AB" (isIncomplete=false), and missing Student 3 Science unstored (distinct from 0). |
| `S13-RES-05` | RESULT_BOUNDARY | **PASS** | 80ms | Overflow marks (75.5/75 TH and 25.5/25 PR) both rejected with HTTP 400. |
| `S13-RES-06` | RESULT_BOUNDARY | **PASS** | 41ms | Negative marks (-0.01, -5) rejected with HTTP 400. |
| `S13-RES-07` | RESULT_BOUNDARY | **PASS** | 28ms | Incomplete Science submission blocked with HTTP 400. |
| `S13-RES-08` | RESULT_BOUNDARY | **PASS** | 42ms | Premature approve-exam (HTTP 400) and premature publish (HTTP 400) both blocked. |
| `S13-RES-09` | RESULT_BOUNDARY | **PASS** | 46ms | Empty reason and <10 char unpublish reason both rejected with HTTP 400. |
| `S13-RES-10` | RESULT_BOUNDARY | **PASS** | 759ms | Unpublished, corrected Science TH 64->65, resubmitted, approved, and republished (SA0001 GPA=3.8, 89%, rank=null). |
| `S13-RES-11` | RESULT_BOUNDARY | **PASS** | 47ms | Cross-student ?studentId=SA0002 and ?studentId=student-2-uid both rejected with HTTP 403. |
| `S13-HIST-01` | HISTORICAL_INTEGRITY | **PASS** | 10ms | Verified 2082 (Class 7 Roll 1) and 2083 (Class 8 Roll 1) enrollments remained untouched. |
| `S13-HIST-02` | HISTORICAL_INTEGRITY | **PASS** | 4ms | 2082 BS published resultSummary & templateSnapshot preserved verbatim (Class 7, Rank #1, GPA 4.0). |
| `S13-HIST-03` | HISTORICAL_INTEGRITY | **PASS** | 160ms | All permanentStudentId, studentId, and emisNumber fields match 100% across /users and all enrollments. |
| `S13-HIST-04` | HISTORICAL_INTEGRITY | **PASS** | 9ms | 2082 historical Rank #1 preserved; new 2083 SECOND_TERMINAL has rank=null (no fabricated ranks). |
| `S13-HIST-05` | HISTORICAL_INTEGRITY | **PASS** | 10ms | Scanned 14 student_enrollments documents: 0 duplicate (studentUid, bsYear) records. |
| `S13-PDF-01` | PDF_UI | **PASS** | 349ms | 54-char studentName cleanly wrapped into 2 lines at 7.6pt Bold (max rendered width 51.8mm <= 57mm gutter before Class / Section) and rendered to PNG (s13_pdf01_long_name_p1.png). |
| `S13-PDF-02` | PDF_UI | **PASS** | 317ms | Embedded NotoSansDevanagari (normal, bold) with Identity-H CIDFontType2 + ToUnicode CMap, preserved mixed Latin "(Aarav)" run, and rendered PNG (s13_pdf02_nepali_unicode_p1.png, 84515 bytes PDF). |
| `S13-PDF-03` | PDF_UI | **PASS** | 6ms | Minimal optional fields PDF generated cleanly (22356 bytes, valid %PDF header, zero undefined/NaN text objects). |
| `S13-PDF-04` | PDF_UI | **PASS** | 65ms | Generated valid A4 PDFs for PASSED (24419 bytes) and NG (25447 bytes, NG Failed Subjects box verified). |
| `S13-PDF-05` | PDF_UI | **PASS** | 13592ms | Desktop (1440x900) and Mobile (390x844) rendered with zero horizontal overflow (390px <= 390px) and visible navigation. |
| `S13-PDF-06` | PDF_UI | **PASS** | 8109ms | Student visiting /admin redirected away (/) with zero Admin controls; /result?studentId=SA0002 rendered only own Aarav Shrestha marks with zero Binisha Karki peer data. |
| `S13-BACKUP-01` | BACKUP_RECOVERY | **PASS** | 174ms | Exported 95 emulator docs across 12 collections/subcollections to backup_snapshot_emulator.json. |
| `S13-BACKUP-02` | BACKUP_RECOVERY | **PASS** | 959ms | Wiped emulator cleanly and restored 100% of collections & subcollections with exact count parity. |
| `S13-BACKUP-03` | BACKUP_RECOVERY | **PASS** | 61ms | Restored historical 2082 Rank #1, templateSnapshot, 2083->2084 enrollment lineage (sourceEnrollmentId=ENR-2083-000001), and API retrieval (2 results) matched 100%. |

## 4. Stage 13A New Targeted Verification Checks

| Test ID | Category | Status | Duration | Details |
|---|---|---|---|---|
| `S13A-TARGET-01` | STAGE13A_TARGETED | **PASS** | 754ms | SA0101 claimed 2084 Class 9-B Roll 7; sequential duplicate SA0102 for 9-B Roll 7 rejected (failedCount=1, zero enrollment written); SA0102 in different section (9-A Roll 7) succeeded. |
| `S13A-TARGET-02` | STAGE13A_TARGETED | **PASS** | 3108ms | Concurrent duplicate roll race resolved atomically: promotedSum=1, failedSum=1, 1 enrollment holds 2084 Class 9-C Roll 3 (SA0103), loser (student-13a-4-uid) remained in Class 8. |
| `S13A-TARGET-03` | STAGE13A_TARGETED | **PASS** | 119ms | Legacy active enrollment without roll-lock blocked duplicate 9-D Roll 5 (failedCount=1), while GRADUATED 10-D Roll 5 did not block active promotion for student-13a-4-uid (promotedCount=1). |
| `S13A-TARGET-04` | STAGE13A_TARGETED | **PASS** | 1131ms | Generated and Ghostscript-rendered all 4 name-length variants (short/medium/long54/extreme74): s13a_name_short_p1.png, s13a_name_medium_p1.png, s13a_name_long54_p1.png, s13a_name_extreme74_p1.png. |
| `S13A-TARGET-05` | STAGE13A_TARGETED | **PASS** | 331ms | Full Nepali + mixed English/Devanagari PDF (95768 bytes) rendered cleanly to PNG (s13a_mixed_nepali_english_p1.png) with both NotoSansDevanagari CIDFontType2 and Helvetica runs intact. |
| `S13A-TARGET-06` | STAGE13A_TARGETED | **PASS** | 19ms | English-only PDFs preserved Type1 typography (helvetica=22509B, times=22509B, courier=22509B) with zero unnecessary Devanagari TTF bloat. |
| `S13A-TARGET-07` | STAGE13A_TARGETED | **PASS** | 7886ms | Browser Download My Report Card (PDF) triggered valid A4 PDF (2084423 bytes, filename=Aarav Shrestha_Second Terminal Examination_ReportCard.pdf) and rendered cleanly to PNG. |
| `S13A-TARGET-08` | STAGE13A_TARGETED | **FAIL** | 15ms | Unhandled test error: Source scope drift detected: rulesSame=true, pkgSame=true, serverChanged=true, srcChanged=true, changedSinceStage13=["server.ts","src/components/admin/ResultTemplateDesigner.tsx","src/lib/notoDevanagariFonts.ts","src/lib/reportCardPdfGenerator.ts"], unexpected=["src/components/admin/ResultTemplateDesigner.tsx"] |

## 5. Post-Remediation Stage 12 Full Regression (45 Checks)

- **Stage 12 Rerun Directory**: `tests/phase3_1_evidence_20261127T215347Z_stage12`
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
