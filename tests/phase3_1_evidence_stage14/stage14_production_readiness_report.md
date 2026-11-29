# Stage 14 — Production Readiness Audit & Isolated Deployment Rehearsal Report

- **Audit Timestamp (UTC)**: `2026-11-27T21:17:48Z`
- **Release Decision**: **`CONDITIONALLY READY`**
- **Production Deployment Status**: **NOT DEPLOYED.** Production Firebase data, production Firestore security rules, and the locked Stage 13A codebase were **not** modified or deployed.

---

## 1. Executive Summary & Baseline Integrity

All 31 Stage 14 audit and rehearsal checks executed against the untouched Stage 13A accepted baseline with **25 PASS, 6 WARN, 0 FAIL**, **0 production network hits**, and **0 external email/SMS/WhatsApp dispatches**. Fresh Phase 6 regression verification against the locked codebase also passed **100%**:

| Suite / Check | Result | Notes / Evidence |
|---|---|---|
| Baseline SHA-256 Source Lock (`S14-BASE-01`) | **PASS** | `src/` aggregate `72046e2a4fe253adf5aa69c8f079f6fa5cd11cbe8c955951f7a9421358d0b423` + all 10 locked files match Stage 13A Final Acceptance byte-for-byte |
| Stage 14 Audit & Staging Rehearsal | **25 PASS / 6 WARN / 0 FAIL** | `tests/phase3_1_evidence_stage14/stage14_audit_execution.json` |
| Phase 6 — Stage 12 Full Regression | **45 / 45 PASS** | `tests/phase3_1_evidence_20261127T211610Z_stage12/stage12_result_acceptance_report.json` |
| Phase 6 — Stage 13 Adversarial Regression | **47 / 47 PASS** | `tests/phase3_1_evidence_20261127T211454Z_stage13a/stage13a_remediation_report.json` |
| Phase 6 — Stage 13A Targeted Regression | **8 / 8 PASS** | `tests/phase3_1_evidence_20261127T211454Z_stage13a/stage13a_remediation_report.json` |
| TypeScript & Clean Production Build | **PASS** | `tsc --noEmit` (0 errors); `vite build` (5 JS chunks, 0 emulator hosts, 0 private keys) |

*Prior accepted evidence directories (`tests/phase3_1_evidence_20261127T194203Z_stage13a/`, `tests/phase3_1_evidence_20261127T194312Z_stage12/`, and Stages 1–13) remain completely intact.*

---

## 2. Phase 2 — Firestore Security Rules Audit

| Check ID | Scope | Status | Verified Findings |
|---|---|---|---|
| `S14-RULES-01` | `firestore.rules:507` (`/exams/{examId}` `allow update`) | **PASS** | Assigned class teacher transition (`DRAFT -> READY FOR REVIEW`) allowed; unassigned teacher and assigned teacher publish-escalation (`READY FOR REVIEW -> PUBLISHED`) both denied fail-closed with `7 PERMISSION_DENIED` (observed hitting Firestore's 1,000-CEL cap on fallback paths). |
| `S14-RULES-02` | Student `/exams/{examId}` tampering | **PASS** | Student direct write/publish update denied fail-closed (`7 PERMISSION_DENIED`). |
| `S14-RULES-03` | `firestore.rules:607/620` (`/resultSummary/{summaryId}` `NG`) | **PASS** | Confirmed client-SDK direct `setDoc` with `NG` (`percentage: null`) is rejected (`false for 'create' @ L601`), while official publication via Admin SDK (`/api/results/publish`) writes `NG` (`percentage: null, gpa: null`) cleanly. |
| `S14-RULES-04` | Published `resultSummary` spoofing | **PASS** | Student and class teacher client-SDK `published: true` summary spoofing both blocked (`PERMISSION_DENIED`). |
| `S14-RULES-05` | Cross-student `results_secure` & role escalation | **PASS** | Cross-student `results_secure` read blocked; student `/users/{uid}` role self-escalation blocked. |
| `S14-RULES-06` | Static CEL complexity audit | **WARN** | `L507` calls `isAdmin()` 5 times and `isAuthorizedTeacherForClass()` once inside multi-branch `OR` logic, causing fallback evaluations to hit Firestore's 1,000-CEL limit. While it fails closed today, future `/exams` rule additions could affect legitimate writes. Recommended for cleanup in a post-lock branch. |

---

## 3. Phase 3 — Nepali Unicode PDF Visual & Stream Audit

- **Unicode Embedding & Size Discipline (`S14-PDF-01..05` — PASS)**:
  - Embedded `NotoSansDevanagari-Regular` and `NotoSansDevanagari-Bold` TTF (`Identity-H` + `ToUnicode` CMap) eliminates WinAnsi mojibake across Devanagari vowels, numerals, conjunct strings, and mixed Nepali/English rows.
  - English-only PDFs stay compact (`22,370` bytes) using standard Type1 typography (`helvetica`, `times`, `courier`) without embedding Devanagari font bytes (~`91–103 KB` when Devanagari is present).
  - Long mixed Nepali/English student names wrap cleanly onto 2 lines without colliding with `Class / Section:`.
  - Both Ghostscript 150 DPI rasterization and Chromium downloadable PDF streaming (`%PDF-1.3`, `102,885` bytes standalone + `2,084,004` bytes live Student Portal download) succeeded. (`pdftotext`, `pdfinfo`, and `qpdf` CLI utilities are absent in this container.)
- **Known Visual Limitation (`S14-PDF-06` — WARN)**:
  - Visual PNG inspection (`s14_pdf_vowels_p1.png`, `s14_pdf_conjuncts_p1.png`, `s14_pdf_mixed_ng_p1.png`) confirms all Nepali text is legible and aligned, **but** because jsPDF does not perform OpenType GSUB/HarfBuzz shaping, pre-base *i-matra* (`ि`) renders visually after its base consonant and complex conjuncts use unshaped halant glyph sequences rather than full ligatures.

---

## 4. Phase 4 — Production Configuration & Dependency Audit

- **Positive Controls**:
  - Clean `NODE_ENV=production` Vite build (`S14-CFG-01` — PASS) emits 5 JS chunks with zero emulator host strings (`127.0.0.1:8085/9098`) and zero private keys.
  - `vercel.json` enforces HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, CSP `frame-ancestors 'self'`, and `Cache-Control: no-store` on `/api/*`.
  - Server CORS strictly allowlists `shikshantaracademy.edu.np`, `*.vercel.app`, `*.run.app`, and `localhost`.
  - Email dispatch fails closed when SMTP/Resend credentials are omitted; teacher initialization emails require `ENABLE_TEACHER_INIT_EMAIL=true`; Vercel sets `skipOutboxWorker: true` (`S14-CFG-05` — PASS). (`DeviceVerificationGate.tsx:407` shows server env-var names as admin troubleshooting text, with zero secret values exposed.)
- **Pre-Deploy Conditions & Warnings**:
  1. **Mandatory Production Environment Secrets (`S14-CFG-03` — WARN)**: Deployments **must** explicitly set `FIREBASE_SERVICE_ACCOUNT_KEY`, `CAPTCHA_HMAC_SECRET`, `DEVICE_SECURITY_SECRET`, `TURNSTILE_SECRET_KEY`, and `VERCEL_ENV=production`. Without explicit secrets, `CAPTCHA_HMAC_SECRET` falls back to per-instance ephemeral random bytes (`api/_lib/auth.ts:352-361`, breaking multi-instance verification) and `DEVICE_SECURITY_SECRET` falls back deterministically to a hash of public project/DB IDs (`api/_lib/firestoreRest.ts:393-410`).
  2. **Environment Separation (`S14-CFG-02` — WARN)**: `firebase-applet-config.json` points to production (`project-4b410c97-a152-49e7-940`, DB `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`). No separate cloud-hosted staging Firebase project config exists yet; Stage 14 rehearsed against isolated emulator `demo-shikshantar-test`.
  3. **Health Probe & Rate Limiter (`S14-CFG-04` — WARN)**: `server.ts` has no dedicated JSON `GET /api/health` endpoint (`GET /api/health` serves SPA HTML fallback in static mode; `/api/auth/public-config` returns HTTP 200 JSON). `rateLimitMap` (`server.ts:909`) is in-memory per instance.
  4. **Dependency Advisories (`S14-CFG-06` — WARN)**: Read-only `bun audit` (`tests/phase3_1_evidence_stage14/logs/bun_audit_summary.txt`) reported **2 critical, 14 high, 33 moderate, 9 low** advisories (chiefly `jspdf@2.5.2`, `nodemailer@6.10.1`, transitive `dompurify`, `@grpc/grpc-js`). `package.json` remains frozen under Stage 13A lock.

---

## 5. Phase 5 — Isolated Staging Deployment, Backup/Restore & Rollback Rehearsal (`12 / 12 PASS`)

1. **`S14-REHEARSE-01..03` (Build, Isolation & Startup)**: Built clean `v1` and `v2` bundles in `/tmp/stage14_rehearsal` with active symlink -> `v1`; seeded isolated emulators with external comms disabled; verified `/api/auth/public-config` (200 JSON) and static SPA `/`.
2. **`S14-REHEARSE-04..07` (Auth, Exam Init, Marks Entry, Publish & Isolation)**: Authenticated Admin, Teacher, and Student via browser and API; initialized `FIRST_TERMINAL_8_A_2082`; verified assigned teacher save/submit, unassigned teacher `403`, admin approval/publication, and student cross-peer `403`.
3. **`S14-REHEARSE-08..09` (Canonical Grading & Live PDF Download)**: Verified Pass student (`A+`, `GPA 3.80`, `86%`) and NG student (`grade=NG`, `overallStatus=NG`, `gpa=null`, `percentage=null`, `templateSnapshot` preserved), plus live browser Student Portal PDF download (`2,084,004` bytes) rendered to PNG.
4. **`S14-REHEARSE-10` (Academic Promotion Safety)**: Promoted `2082 -> 2083`, verified retry idempotency, rejected duplicate Roll No. `1` (`failedCount=1`), and confirmed historical `2082` enrollment and results remained intact.
5. **`S14-REHEARSE-11` (Backup & Restore Drill)**: Exported all 26 Firestore collections/subcollections to `s14_staging_backup_snapshot.json`, wiped emulator data, restored from backup, and verified **100% SHA-256 parity** (`5b8e02787168...`).
6. **`S14-REHEARSE-12` (Rollback Drill)**: Forward-deployed `v2`, switched symlink back to `v1`, restarted server, and verified Auth, published result retrieval (`A+`, `GPA 3.80`), and Promotion idempotency post-rollback.

---

## 6. Release Decision & Pre-Go-Live Checklist

**Decision: `CONDITIONALLY READY`**

Core Result Management, Nepal CDC grading, Admin/Teacher/Student isolation, Academic Promotion transactional safety, backup/restore parity, and application rollback all verified cleanly (`0` failures across Stage 12 `45/45`, Stage 13 `47/47`, Stage 13A `8/8`, and Stage 14 `25 PASS / 6 WARN / 0 FAIL`). Controlled production rollout is conditioned on:

1. Configuring `FIREBASE_SERVICE_ACCOUNT_KEY`, `CAPTCHA_HMAC_SECRET`, `DEVICE_SECURITY_SECRET`, `TURNSTILE_SECRET_KEY`, and `VERCEL_ENV=production` in production secrets prior to deployment.
2. Provisioning a separate cloud-hosted Firebase staging project if non-emulator cloud staging rehearsal is required before production cutover.
3. Explicitly accepting the documented jsPDF unshaped Devanagari rendering behavior for this release (or scheduling HarfBuzz/HTML-to-PDF shaping in a separate post-lock branch).
4. Tracking non-blocking technical hardening in a separate post-lock branch: simplifying `firestore.rules:L507` CEL evaluation count, adding a dedicated JSON `GET /api/health` route, upgrading `jspdf`/`nodemailer`/`dompurify` with regression testing, and moving rate limiting to a shared store if multi-instance strict enforcement is needed.
