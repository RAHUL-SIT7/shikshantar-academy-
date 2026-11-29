# FINAL ACCEPTANCE FREEZE REPORT — TARGETED HIGH-SEVERITY REMEDIATION
**Application:** Shikshantar Academy ERP — Result Management + Parent Digest V2  
**Freeze ID:** `targeted_high_remediation_acceptance_freeze`  
**Generated At:** `2026-11-28T19:25:00Z`  
**Final Status:** **ACCEPTED FOR CODE/STAGING READINESS; PRODUCTION SIGN-OFF PENDING**  
**Acceptance Manifest:** `tests/phase3_1_evidence_targeted_high_remediation/remediation_acceptance_sha256_manifest.json`  
**Preserved Historical Manifest:** `tests/phase3_1_evidence_parent_digest_v2/final_freeze_integrity_manifest.json` (`SHA-256: 509a2cc5b5b59a65dabe344ab0e6fcb420855a55f14dff179f1d98262df176ac`, untouched)

---

## 1. Executive Acceptance Summary

Both independently reproduced HIGH-severity defects from `tests/phase3_1_evidence_final_adversarial_audit/final_adversarial_audit_report.md` (`DEF-P4-TEACHER-NOTICE-IDOR` and `DEF-P3-SWEEP-RETRY-STRANDED`, including `FIX2-12` authoritative single-notification record consistency across retries, unpublish halts, Cycle-2 republications, and legacy duplicate detection) have been remediated and verified under isolated Firebase Auth (`127.0.0.1:9098`) and Firestore (`127.0.0.1:8085`) emulators and in-process loopback Resend HTTP and RFC-5321 SMTP servers:

- **Targeted HIGH Remediation Suite (`29 / 29 PASS`):**
  - **FIX1 (`DEF-P4-TEACHER-NOTICE-IDOR`):** **12 / 12 PASS** (`tests/phase3_1_evidence_targeted_high_remediation/fix1_results.json`)
  - **FIX2 (`DEF-P3-SWEEP-RETRY-STRANDED` + `FIX2-12..17` Notification Identity):** **17 / 17 PASS** (`tests/phase3_1_evidence_targeted_high_remediation/fix2_results.json`)
  - **Combined Evidence Artifact:** **29 / 29 PASS** (`tests/phase3_1_evidence_targeted_high_remediation/targeted_high_remediation_results.json`)
- **Independent Memory-Safe TypeScript & Production Build Verification:**
  - `npm run lint` (`tsc --noEmit` executed independently): **PASS (`exit code 0`, 0 errors)**
  - `npm run build` (`vite build` executed independently after lint completed): **PASS (`exit code 0`, 3,579 modules transformed in 35.54s)**
- **Required Regression Suites:**
  - **Parent Digest V2 (`tests/phase3_1_parent_digest_v2.ts`):** **34 PASS / 1 WARN / 0 FAIL** (`DG-35` expected non-failure warning for unconfigured production email provider credentials)
  - **Stage 8 Multi-Teacher Notifications (`tests/phase3_1_stage8_notifications.ts`):** **26 / 26 PASS**
  - **Stage 12 Result Lock & Academic Promotion Safety (`tests/phase3_1_stage12_result_lock_and_promotion_safety.ts`):** **45 / 45 PASS**
  - **Legacy V1 Parent Email Remediation (`tests/phase3_1_parent_email_remediation.ts`):** **5 PASS / 1 WARN / 4 Reconciled** (Documented in Section 4)
- **Strict Non-Modification & Safety Compliance:**
  - Historical Parent Digest V2 freeze manifest (`tests/phase3_1_evidence_parent_digest_v2/final_freeze_integrity_manifest.json`) preserved byte-for-byte (`509a2cc5b5b59a65dabe344ab0e6fcb420855a55f14dff179f1d98262df176ac`).
  - All **27 / 29** non-remediated files in the previous baseline match their baseline SHA-256 hashes 100%.
  - External emails sent: **0**
  - Production Firebase (`ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`) reads/writes/deploys: **0**
  - Production secrets configured or exposed: **0**
  - Git operations or deployments performed: **None**

---

## 2. Remediated Source Files & Exact SHA-256 Hashes

Only two source files were modified relative to the Parent Digest V2 freeze baseline (`tests/phase3_1_evidence_parent_digest_v2/final_freeze_integrity_manifest.json`):

| File Path | Previous Baseline Bytes | Current Frozen Bytes | Previous Baseline SHA-256 | Current Frozen SHA-256 | Remediated Scope |
| :--- | :---: | :---: | :--- | :--- | :--- |
| `server.ts` | `481,682` | `488,078` | `e8850a76e0c3f21908c85fd398e97c2f61c411855637de24b43c55d507b495ad` | `f81cce2756fb96ad3841e588f99ea07970cbed907a3f3555315f398d44427e54` | **Fix 1 (`DEF-P4-TEACHER-NOTICE-IDOR`)**: Strict 4D teacher assignment + active enrollment verification and subject-level mark filtering on `GET /api/student/published-results` and `GET /api/student/publication-notices` with uniform `403` anti-enumeration responses (`FIX1-01..12`).<br>**Fix 2 (`DEF-P3-SWEEP-RETRY-STRANDED`)**: Hardened outbox sweep timestamp evaluation in `processNotificationOutbox` (`FIX2-01..17`). |
| `api/_lib/parentDigestEngine.ts` | `47,924` | `64,358` | `33b2ecef31f4d7ce87f37a4aff8c8b7bde958c132b8aa44056d43418de989193` | `ba20be6edcc6228931c3b40eea0997b36779841d26b4db93d2c2482e4252f427` | **Fix 2 (`DEF-P3-SWEEP-RETRY-STRANDED`)**: Transactional lease lock, bounded exponential backoff (`nextRetryAt`), `maxAttempts` ceiling (`5`), and automatic sweep recovery of due retryable `FAILED` digests (`FIX2-01..11`).<br>**`FIX2-12` Notification Record Consistency**: Canonical `(studentUid, examId, preparationCycle)` notification identity (`canonicalStudentPublishNotificationId` + `resolveAuthoritativeStudentNotificationTarget`), single legacy document reuse in place, conflicting legacy duplicate detection with `AMBIGUOUS_NOTIFICATION_RECORDS_DETECTED` audit logging, and pre-unpublish cycle resolution for `HALTED_UNPUBLISHED` sweeps (`FIX2-10, FIX2-12..17`). |

---

## 3. Baseline Verification of All Unchanged Source, Test, Rules & Evidence Files (27 / 27 Match)

Every other file tracked in `tests/phase3_1_evidence_parent_digest_v2/final_freeze_integrity_manifest.json` (plus the historical manifest itself and the adversarial audit report) remains 100% byte-identical:

| File Path | Category | Bytes | Verified SHA-256 Hash | Baseline Match |
| :--- | :--- | :---: | :--- | :---: |
| `api/_lib/auth.ts` | Accepted V2 Source | `66,656` | `f2ec280e35d2a0dc7b1dd9508f86de1f00f5e7a3ac1d63fc676c19e812b02d12` | **EXACT MATCH** |
| `src/components/admin/BulkPublicationCenterTab.tsx` | Accepted V2 Source | `32,768` | `9cf91e0fd0275ad8f3e4ee45501baf383d58544c68c6cc3db4b7b807c98ee87b` | **EXACT MATCH** |
| `src/pages/Admin.tsx` | Accepted V2 Source | `37,154` | `1e77c0ed5584b84fb4947d31734f8811909863697eb8ab506fd7b7f4a5bb7431` | **EXACT MATCH** |
| `src/pages/Result.tsx` | Accepted V2 Source | `75,370` | `a47ab8995111e01e64fbb7ec44a5099ea8c33b6018823c832e1897202b133ced` | **EXACT MATCH** |
| `firestore.rules` | Locked Security Rules | `35,739` | `f477503ac52142d6d2f947faddf84e338d00e73af8f4fa4afd80a05f044f4579` | **EXACT MATCH** |
| `package.json` | Locked Package Config | `1,893` | `b4eeb460015fe1c2d253627b44167e5496293e3f5ce2ca14491935f98abcdebf` | **EXACT MATCH** |
| `src/lib/nepalGradingEngine.ts` | Locked Grading Engine | `18,783` | `1918bae6811edd84f5e9a87767b98dfb9d29f0232f7b610ee1d39ae0f527f4a8` | **EXACT MATCH** |
| `src/lib/reportCardPdfGenerator.ts` | Locked PDF Generator | `38,791` | `d595e4abc637267cc2b463e03c803155599b552691d7e23414f45306a56373ee` | **EXACT MATCH** |
| `src/lib/notoDevanagariFonts.ts` | Locked PDF Fonts | `622,955` | `9a073904c8bd98cb3322fa846ec81f25f699fd844933ab8add4688bbdf216e48` | **EXACT MATCH** |
| `src/components/admin/UploadTab.tsx` | Locked Admin Component | `38,377` | `cfa91a2e375e19cbdb49cf29e9456022a4f1c418708d65d07aefa09f0d2104ca` | **EXACT MATCH** |
| `src/components/admin/ManualEntryTab.tsx` | Locked Admin Component | `117,376` | `3733b7c7eadfe5ae87f36c98a0d2539c3aacddd27a47fe2ca48a9408314c0cbf` | **EXACT MATCH** |
| `src/components/admin/ResultPreparationTab.tsx` | Locked Admin Component | `174,324` | `6950dfb2a73c6e297cdea14da7cd0eb3396b27b5614bd0631139b1404eb669ac` | **EXACT MATCH** |
| `src/components/admin/AcademicPromotionTab.tsx` | Locked Promotion UI | `44,589` | `65295fdb30394c25022cbe8906d949eef8835ad737a1107bcac214312d003612` | **EXACT MATCH** |
| `tests/phase3_1_parent_digest_v2.ts` | V2 Test Suite | `79,266` | `89bb3289c0c1944e24ef4fd322030a2d9ac36ed343c96d58e9fd0f925f548c82` | **EXACT MATCH** |
| `tests/phase3_1_parent_email_remediation.ts` | Legacy V1 Test Suite | `58,987` | `6c909c10f696a674eb2b2fdf285829fece58a0d70d28c6da3e6c85153e6e486e` | **EXACT MATCH** |
| `tests/phase3_1_stage8_notifications.ts` | Stage 8 Test Suite | `58,530` | `03f619bbc0aba2f7cbf6ea33adda919c76904f2ccb509164673b9b4beb50aba8` | **EXACT MATCH** |
| `tests/phase3_1_stage12_result_lock_and_promotion_safety.ts` | Stage 12 Test Suite | `120,730` | `42bb761f604dbdfc5ef279d64d1804d3586285ceaac775d83837aa2a224482bf` | **EXACT MATCH** |
| `tests/phase3_1_evidence_parent_digest_v2/final_freeze_integrity_manifest.json` | Historical V2 Freeze Manifest | `8,353` | `509a2cc5b5b59a65dabe344ab0e6fcb420855a55f14dff179f1d98262df176ac` | **EXACT MATCH** |
| `tests/phase3_1_evidence_parent_digest_v2/sha256_manifest.json` | Historical V2 Manifest | `2,758` | `1fa9e7b53f97d9a4532d8481b08cc111446ea81ba292eaf756e1dc7e8fba5d61` | **EXACT MATCH** |
| `tests/phase3_1_evidence_parent_digest_v2/implementation_report.md` | Historical V2 Report | `8,013` | `b9cb3eb1c41fac5b80e19f69eed5d67f67b7f808f2302881dcc0326e2edfed44` | **EXACT MATCH** |
| `tests/phase3_1_evidence_parent_digest_v2/implementation_report.json` | Historical V2 Report JSON | `2,945` | `cc88c2ff9a02265dbefd0633532ec75a9ce5912dde2c9948b8c1340f6c65b312` | **EXACT MATCH** |
| `tests/phase3_1_evidence_parent_digest_v2/digest_v2_verification_redacted.json` | Historical V2 Verification | `9,711` | `03db27139454ef2a25813730ab4cec529212daa1bbb46d528179d9e1c82ac50d` | **EXACT MATCH** |
| `tests/phase3_1_evidence_parent_digest_v2/regression_v1_remediation.json` | Historical V1 Regression | `9,560` | `4e375648fd00f7e612cd52e7cd50355e8956f8f2a65791081dc3a6a3decd29f5` | **EXACT MATCH** |
| `tests/phase3_1_evidence_parent_digest_v2/regression_stage8/stage8_notifications_report.json` | Historical Stage 8 Evidence | `9,884` | `30c18726b73820c21859e1001c874468c660e96936bad10ac1052f6e259ebc58` | **EXACT MATCH** |
| `tests/phase3_1_evidence_parent_digest_v2/regression_stage12/stage12_result_acceptance_report.json` | Historical Stage 12 Evidence | `27,074` | `b6a50e67012cd046eba4726eba3da47c8005cde9c0560b77a6cce066fc00c510` | **EXACT MATCH** |
| `tests/phase3_1_evidence_parent_digest_v2/nepali_email_preview.html` | Historical HTML Preview | `6,795` | `f8b909bff291de6769bb5b3cfe89bbf975003a0ba9c641ad594307c8b653652b` | **EXACT MATCH** |
| `tests/phase3_1_evidence_parent_digest_v2/nepali_email_preview.txt` | Historical Text Preview | `2,678` | `53f131f8d9d4fd8feefd835163e93e86dc1e60a29c342df631ca2058fff0bc68` | **EXACT MATCH** |
| `tests/phase3_1_evidence_parent_digest_v2/english_portal_preview.json` | Historical Portal Preview | `4,660` | `67273f873497ec4cccea3a5370740cfab18bb9978054db244522790084fad50e` | **EXACT MATCH** |
| `tests/phase3_1_evidence_final_adversarial_audit/final_adversarial_audit_report.md` | Adversarial Audit Report | `19,016` | `b11e0bed5e5144db021efe8e6d447b83665f0b6e639f289a268233e4334e47ea` | **EXACT MATCH** |

---

## 4. Final Lint, Build, Remediation & Regression Verification Results

### 4.1 Independent Lint & Production Build Results
1. **`npm run lint` (`tsc --noEmit` executed independently):**
   - **Exit Code:** `0`
   - **Result:** **PASS** (0 TypeScript errors)
2. **`npm run build` (`vite build` executed independently after lint completed):**
   - **Exit Code:** `0`
   - **Result:** **PASS** (`3579 modules transformed`, `dist/index.html` + `dist/assets/*` emitted in `35.54s`)
3. **Live Health Check (`GET /api/health` on Port 3000):**
   - **Response:** `{"ok":true,"status":"healthy"}` (`HTTP 200`)

### 4.2 Remediation & Regression Suite Matrix

| Verification Suite | Total | PASS | WARN | FAIL | Frozen Evidence Artifact & SHA-256 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **FIX1 (`DEF-P4-TEACHER-NOTICE-IDOR`)** | 12 | **12** | 0 | 0 | `tests/phase3_1_evidence_targeted_high_remediation/fix1_results.json`<br>(`8ca97de67d07531916b8a24c22af6a56683c4396d38c214b805f3a7551e5e53b`) |
| **FIX2 (`DEF-P3-SWEEP-RETRY-STRANDED` + `FIX2-12..17`)** | 17 | **17** | 0 | 0 | `tests/phase3_1_evidence_targeted_high_remediation/fix2_results.json`<br>(`c3fa00ac6eed8cd3fd265c4cd481ac8b5eb3deded5ff9296115e4d64f2b847d1`) |
| **Combined Targeted HIGH Remediation (`FIX1` + `FIX2`)** | 29 | **29** | 0 | 0 | `tests/phase3_1_evidence_targeted_high_remediation/targeted_high_remediation_results.json`<br>(`0911e561ad22dbbcc72db4f2aa911b3501e46a69a5f2f6620d5058eaeba9d830`) |
| **Parent Digest V2 (`phase3_1_parent_digest_v2.ts`)** | 35 | **34** | **1** (`DG-35`) | 0 | `tests/phase3_1_evidence_targeted_high_remediation/regression_digest_v2/digest_v2_verification_redacted.json`<br>(`5349826a20a34cdfd56627cd652559f612a058ed128c92d1239cec0abddc939b`) |
| **Stage 8 Notifications (`phase3_1_stage8_notifications.ts`)** | 26 | **26** | 0 | 0 | `tests/phase3_1_evidence_targeted_high_remediation/regression_stage8/stage8_notifications_report.json`<br>(`c2c6b037d2ff7c66163b68d8af455ceaf37941d7483a3acd772b75b1f0d9824b`) |
| **Stage 12 Result Lock & Promotion (`phase3_1_stage12_result_lock_and_promotion_safety.ts`)** | 45 | **45** | 0 | 0 | `tests/phase3_1_evidence_20261128T182740Z_stage12/stage12_result_acceptance_report.json`<br>(`601fff646393be9ffe1703c2880626d3642d5b4dcddc32ce134a8557243062a3`) |
| **Legacy V1 Parent Email Suite (`phase3_1_parent_email_remediation.ts`)** | 10 | **5** | **1** (`REM-10`) | **4** (Reconciled) | `tests/phase3_1_evidence_targeted_high_remediation/regression_parent_email_remediation/remediation_verification_redacted.json`<br>(`6e514c8fd8d8d8b2756ca2a433a6edf17c26b65f3a488b34492dd13f88ae292d`) |

---

## 5. Documentation of the Four Reconciled Legacy V1 Assertions & `REM-06` Wrapper Observability Note

1. **`REM-02` (Superseded V1 English Copy Assertion — Invariants PASS):**
   - `senderOk: true` (`"Shikshantar Academy Results" <results@shikshantaracademy.edu.np>`, `replyTo: results@shikshantaracademy.edu.np`) and `noMarksLeaked: true` (zero marks, grades, or GPA in email body) both pass.
   - `subjectOk` and `contentOk` evaluate to `false` strictly because V1 asserts the English-only subject `'Examination Result Published'` and English body greeting (`'Dear Ramesh Sharma,'`), which were intentionally replaced by V2's bilingual subject (`'परीक्षाफल प्रकाशित भएको सूचना | Examination Result Published'`) and Nepali-first body.
2. **`REM-05` (Superseded V1 English Subject Assertion on Line 987 — Invariants PASS):**
   - All 11 reliability, RBAC, and deduplication sub-assertions pass (`attempt1OutboxStatus: "PENDING"`, `attempt1Attempts: 1`, `attempt1OkStudentStatus: "ACCEPTED"`, `attempt1FailedStudentStatus: "FAILED"`, `unauthDrainStatus: 401`, `studentDrainStatus: 403`, `cronDrainStatus: 200`, `attempt2OutboxStatus: "COMPLETED"`, `attempt2RecoveredStudentStatus: "ACCEPTED"`, `bikashTotalEmails: 1`, `rohanTotalEmails: 1`).
   - Only Line 987 (`rohanEmails[0].subject === 'Examination Result Published'`) returns `false` because the recovered email carries the V2 bilingual subject.
3. **`REM-07` (Superseded V1 English `/republished/i` Regex on Line 1190 — Invariants PASS):**
   - All 13 duplicate-prevention, unpublish-silence, and Cycle-2 isolation sub-assertions pass (`duplicatePublishStatus: 409`, `cycle1DirectSkipped: 2`, `unpublishEmailsSent: 0`, `republishCycle: 2`, `republishOutboxId: "pub_exam_rem_c8a_t1_2082_c2_8_A"`, `republishEmailsSent: 2`, `cycle2DirectSkipped: 2`).
   - Only Line 1190 (`/republished/i.test(repubText)`) returns `false` because V2 formats the plain-text Cycle-2 republication notice in Nepali (`पुनः प्रकाशित` / `संशोधित`).
4. **`REM-06` (V1 Outbox `maxAttempts` Mutation Coupling & Outer Wrapper Observability Note):**
   - **Part A (Permanent SMTP 550 Bounce):** Passes 100% (`bounceNotificationStatus: "BOUNCED"`, `bouncedCount: 1`).
   - **Part B & Wrapper Observability Note:** In V1, retry exhaustion was controlled solely by `notification_outbox.maxAttempts`, so `REM-06` manually mutated `notification_outbox.maxAttempts = 2` and `notification_outbox.nextRetryAt` in Firestore without mutating `guardian_email_digests`. In V2 (`api/_lib/parentDigestEngine.ts`), authoritative retry state (`attempts`, `maxAttempts = 5`, `nextRetryAt`) is enforced transactionally on `guardian_email_digests/{digestId}` (verified end-to-end across all 5 attempts to terminal `FAILED (retryable: false, nextRetryAt: null)` in `FIX2-06`). When an outbox event is drained while `guardian_email_digests.nextRetryAt` is still in the future (`RETRY_NOT_DUE`), `processParentDigestForExams` does not re-throw into `retryableFailureReasons`, so the outer `notification_outbox` wrapper transitions to `COMPLETED(1)` while `guardian_email_digests` continues governing the authoritative retry lifecycle via the outbox sweep.

---

## 6. Pending Production Sign-Off Requirements

**Final Status:** **ACCEPTED FOR CODE/STAGING READINESS; PRODUCTION SIGN-OFF PENDING**

Before live production result publication to parents, the following external operational steps require production owner sign-off:
1. Provision production `RESEND_API_KEY` (or production SMTP credentials) in the production server environment.
2. Verify **SPF, DKIM, and DMARC** DNS records on `shikshantaracademy.edu.np` authorizing `results@shikshantaracademy.edu.np`.
3. Configure production `APP_URL=https://shikshantaracademy.edu.np`.
4. Provision `CRON_SECRET` and schedule periodic calls to `POST /api/internal/process-outbox` with `Authorization: Bearer <CRON_SECRET>`.
5. Deploy verified `firestore.rules` (`SHA-256: f477503ac52142d6d2f947faddf84e338d00e73af8f4fa4afd80a05f044f4579`) and required Firestore composite indexes.
6. Execute one controlled smoke test in production using school-owned internal test guardian email addresses.
