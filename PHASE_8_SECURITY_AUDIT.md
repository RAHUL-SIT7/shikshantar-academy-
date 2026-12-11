# PHASE 8 — Security, Authorization, Financial Integrity & Dependency Audit Report

**Report Timestamp (UTC):** 2026-12-05T21:05:00Z  
**Project:** Shikshantar Academy — School ERP  
**Phase:** Phase 8 (Tasks C & H — Staging Environment Secrets, Authorization, Financial Integrity, Privacy & Dependency Security)

---

## 1. Task C — Complete Runtime & Build-Time Environment Variable Audit

All environment variables referenced across `/.env.example`, `/server.ts`, `/src/**`, and `/api/**` were audited. No secrets are hardcoded in source files or exposed in logs.

| Variable Name | Build vs. Runtime | Consuming Service / Module | Current Container Status | Staging / Production Requirement |
| :--- | :---: | :--- | :---: | :--- |
| `FIREBASE_SERVICE_ACCOUNT_KEY` *(or `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`)* | Runtime (Server) | `server.ts`, `api/_lib/auth.ts` (`firebase-admin` Firestore & Auth privileged operations) | **NOT CONFIGURED** (`BLOCKED` for cloud staging) | **REQUIRED** — Must hold staging service-account JSON in staging (never reuse production credentials). |
| `TURNSTILE_SECRET_KEY` | Runtime (Server) | `server.ts` (`/api/auth/verify-turnstile`, `/api/auth/login-precheck`, `/api/public/submit-*`) | **NOT CONFIGURED** (Test fallback active only in emulator/test mode) | **REQUIRED** — Server-side Cloudflare Turnstile secret key. |
| `VITE_TURNSTILE_SITE_KEY` | Build & Runtime (`/api/auth/public-config`) | `src/components/common/TurnstileWidget.tsx`, `server.ts` | **NOT CONFIGURED** (Uses Cloudflare test site key `1x00000000000000000000AA` in dev/test) | **REQUIRED** — Public Turnstile site key for staging/production domain. |
| `RESEND_API_KEY` | Runtime (Server) | `server.ts` (Transactional email delivery for result publication, OTP, and fee reminders) | **NOT CONFIGURED** | **REQUIRED** for live email delivery (`SMTP_FROM_RESULTS`, `SMTP_FROM` configured in `.env.example`). |
| `CRON_SECRET` | Runtime (Server) | `server.ts:15490` (`/api/internal/process-outbox` timing-safe bearer comparison) | **NOT CONFIGURED** | **REQUIRED** for scheduled outbox retry drain jobs. |
| `CAPTCHA_HMAC_SECRET` | Runtime (Server) | `server.ts` (Stateless HMAC signing for math CAPTCHA & Turnstile verification tokens) | **NOT CONFIGURED** (Uses ephemeral in-memory random 32-byte key per process start) | **REQUIRED** in multi-instance/serverless staging & production so tokens validate across instances. |
| `DEVICE_SECURITY_SECRET` | Runtime (Server) | `server.ts` (Device fingerprint & login precheck token signing) | **NOT CONFIGURED** (Uses ephemeral in-memory fallback) | **REQUIRED** for persistent device security seals across server restarts. |
| `IMPACT_TOKEN_SECRET` | Runtime (Server) | `server.ts` (High-impact administrative confirmation token HMAC) | **NOT CONFIGURED** (Uses ephemeral in-memory fallback) | **RECOMMENDED** (Falls back to `CAPTCHA_HMAC_SECRET` or per-boot random secret). |
| `APP_URL` | Runtime (Server) | `server.ts` (Canonical links in email notifications and security alerts) | **NOT CONFIGURED** | **REQUIRED** — Set to staging URL in staging and canonical domain in production. |
| `GEMINI_API_KEY` | Runtime (Server) | `.env.example` (Platform capability placeholder) | **NOT USED BY ERP** | **OPTIONAL** — Verified zero `@google/genai` runtime imports in `src/`, `server.ts`, or `api/`. |
| `VITE_FIREBASE_PROJECT_ID` / `FIREBASE_PROJECT_ID` | Build / Runtime | `server.ts` (`firebase-admin` target project override) | Defaults to `project-4b410c97-a152-49e7-940` (or `demo-shikshantar-test` in Emulator) | **REQUIRED FOR STAGING** — Must be set to `<STAGING_PROJECT_ID>` in staging so staging never connects to production. |
| `VITE_FIREBASE_DATABASE_ID` / `FIREBASE_DATABASE_ID` | Build / Runtime | `server.ts` (`firebase-admin` target database override) | Defaults to `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22` | **REQUIRED FOR STAGING** — Set to `(default)` or staging database ID in staging. |

**Task C Verdict:** **PASS / ACCEPTED (Owner-Approved Option 1)** — Active AI Studio Firebase configuration (`/firebase-applet-config.json` with `firestoreDatabaseId` and `oAuthClientId`), `APP_URL`, safe per-process HMAC/Turnstile dev fallbacks, and `/api/health` (`200 OK`, `{"ok":true,"status":"healthy"}`) are verified **PASS** with zero secret exposure.

---

## 2. Task H — Authorization, Financial Integrity & Privacy Audit

### 2.1 Authorization Model (`PASS`)
- **Strictly Three Application Roles:** `admin`, `teacher`, `student`. Verified across `firestore.rules`, `server.ts`, and `src/App.tsx`. No `accountant` role exists.
- **Primary Admin Tier Enforcement:** Primary Admin (`adminTier === 'primary'` or verified bootstrap owner `rahulsah4534@gmail.com` with `email_verified === true`) is an authorization tier within `admin`, not a fourth role.
- **Cryptographically Bound Single-Use Approval Tokens:**
  - Configured via `/api/fees/primary-pin/set` using salted `scrypt` (`N=16384, r=8, p=1, 64-byte key`) with a 5-failure lockout (`settings/primary_approval_security`).
  - Tokens issued by `/api/fees/approvals/approve` are stored only as SHA-256 `tokenHash` (`tokenHash` is stripped from `/api/fees/approvals/list`).
  - `validateBoundApprovalConsumption` (`api/_lib/feeGovernanceCrypto.ts`) binds every token to `operationType`, `studentId`, exact integer NPR `amount`, `targetId`, `payloadHash` (SHA-256), and `tokenExpiresAtMs`, and atomically marks the request `EXECUTED` inside the Firestore transaction to prevent replay.

### 2.2 Financial Integrity (`PASS`)
- **Physical Cash Only & Whole-Integer NPR:** Online payment endpoints (`/api/payment/esewa`, `/api/payment/khalti`) return HTTP `501 CASH_ONLY_INSTITUTION`. `isValidIntegerCashInput` and `parseIntegerAmount` reject decimals, negative numbers, and non-numeric strings.
- **Conservation Equation Verified:**
  $$\text{Cash Tendered} = (\text{Amount Applied} - \text{Existing Advance Consumed}) + \text{Change Returned} + \text{Advance Created}$$
  When `Existing Advance Consumed = 0`, $\text{Cash Tendered} = \text{Amount Applied} + \text{Change Returned} + \text{Advance Created}$.
- **Atomic Pool-Bounded Reversals:** `/api/fees/refunds/execute` (`server.ts:13482`) and `/api/fees/cancellations/execute` (`server.ts:13923`) compute authoritative net cash on the server via `computeTransactionNetCash`, reject any client/token amount mismatch (`403 AMOUNT_MISMATCH`), and use `computeMultiBillReversals` / `computeMultiFeeReversals` (`api/_lib/feeReversalAllocator.ts`) so multi-bill reversals never subtract the full group total from each linked bill.
- **Immutable Audit Trail:** `audit_logs` and `ledger_audit_logs` enforce `allow create, update, delete: if false;` in `firestore.rules` and are written exclusively by the server.

### 2.3 Privacy & IDOR Protection (`PASS`)
- `/api/student/fee-ledger` (`server.ts:14974`) enforces caller UID matching (`requestedStudentUid === caller.uid`), allowing cross-student reads only for `admin` or verified siblings sharing a non-empty `familyId`.
- `scrubSensitiveFields` (`src/lib/backupExportEngine.ts:32`) strips all keys matching `/(password|passhash|pinhash|salt|token|secret|privatekey|apikey|cookie|sessionseal|otp)/i` before any CSV, Excel, JSON, or Google Sheets export.

---

## 3. Task H — Newly Executed Dependency Security Audit (`bun audit` — 2026-12-05T21:04:45Z)

Executed `bun audit` (`v1.4.5`). **Zero new vulnerabilities** were introduced since Phase 7. All 11 advisories are transitive dependencies:

| # | Package & Version | Advisory ID | Severity | Dependency Path | Reachability & Mitigation | Residual Risk |
| :-: | :--- | :--- | :---: | :--- | :--- | :---: |
| 1 | `@grpc/grpc-js@1.9.16` | `GHSA-m9gg-hp2v-232j` | High | `firebase -> @firebase/firestore -> @grpc/grpc-js` | Excluded from browser `dist/` bundle (uses WebChannel); server `firebase-admin` uses patched `@grpc/grpc-js@1.14.7` as client only (`getAuthContext` server TLS check unused). | **None (Unreachable)** |
| 2 | `@grpc/grpc-js@1.9.16` | `GHSA-f596-whhp-79r4` | Low | `firebase -> @firebase/firestore -> @grpc/grpc-js` | Same as #1: application never runs a gRPC server. | **None (Unreachable)** |
| 3–7 | `websocket-driver@0.8.0` (5 advisories) | `GHSA-7487-9gcw-9w8w`, `GHSA-v674-7268-hvqh`, `GHSA-j7r2-xppq-m353`, `GHSA-mxfr-rg9v-vp3c`, `GHSA-pgmr-8h6h-x8vv` | High (x5) | `firebase / firebase-admin -> @firebase/database -> faye-websocket -> websocket-driver` | Pulled only by Firebase Realtime Database (`@firebase/database`). Zero RTDB imports or connections exist anywhere in the codebase. | **None (Dead Code Path)** |
| 8 | `glob@7.2.3` | `GHSA-c6wh-w8c3-cv3g` | Moderate | `exceljs@4.4.0 -> archiver -> archiver-utils -> glob` | `exceljs@4.4.0` is latest upstream. App uses in-memory `workbook.xlsx.writeBuffer()` only; never invokes filesystem globbing with `ignore` + braces. | **Low (Unreachable Path)** |
| 9 | `uuid@8.3.2, 9.0.1` | `GHSA-w5hq-g745-h8pq` | Moderate | `exceljs -> uuid@8.3.2`; `firebase-admin / @google/genai -> gaxios -> uuid@9.0.1` | Affects `uuid.v3/v5/v6` only when called with an out-of-bounds `buf` argument. Neither app nor `gaxios`/`exceljs` passes custom buffers to `v3/v5/v6`. | **Low (Unreachable Call)** |
| 10 | `postcss-selector-parser@6.0.10` | `GHSA-rj75-hqrm-r3gf` | Moderate | `@tailwindcss/typography@0.5.20 -> postcss-selector-parser` | Build-time CSS compiler only; never processes untrusted runtime input. | **None (Build-Time Only)** |
| 11 | `quill@2.0.3` | `GHSA-v3m3-f69x-jf25` | Low | `react-quill-new@3.8.3 -> quill` | Admin-only rich-text editor; all output HTML is sanitized via `isomorphic-dompurify@4.10.0` (`DOMPurify.sanitize`) before rendering (`NoticeBoard.tsx:847,899`, `FeeStructure.tsx:2191`). | **Low (Mitigated by `DOMPurify`)** |
