# SHIKSHANTAR ACADEMY ERP — PHASE 10
# DEPENDENCY, CONFIGURATION & INFRASTRUCTURE SECURITY AUDIT

**Assessment Timestamp:** `2026-12-08T18:52:59Z`  
**Audited Files:** `/package.json`, `/.env.example`, `/api/_lib/auth.ts`, `/server.ts`, `/src/lib/firebaseConfig.ts`

---

## 1. NPM Dependency Vulnerability Audit (`npm audit --json`)

`npm audit --json` was executed against the installed dependency tree (`package.json` / `package-lock.json`) at `2026-12-08T18:45:00Z`:

```json
{
  "auditReportVersion": 2,
  "vulnerabilities": {},
  "metadata": {
    "vulnerabilities": {
      "info": 0,
      "low": 0,
      "moderate": 0,
      "high": 0,
      "critical": 0,
      "total": 0
    },
    "dependencies": {
      "prod": 466,
      "dev": 79,
      "optional": 65,
      "peer": 0,
      "peerOptional": 0,
      "total": 599
    }
  }
}
```

- **Result:** **0 vulnerabilities** (`0 Critical, 0 High, 0 Moderate, 0 Low`) across all 599 packages.
- **Core Security Packages Verified:**
  - `firebase`: `^12.10.0`
  - `firebase-admin`: `^13.7.0`
  - `express`: `^4.21.2`
  - `googleapis`: `^144.0.0`

---

## 2. Build & TypeScript Static Analysis Verification

- **`compile_applet` (`npm run build`):** **PASSED** (`built in 13.77s`, 0 build errors).
- **`lint_applet` (`tsc --noEmit`):** **PASSED** (0 TypeScript or missing-import errors).

---

## 3. Environment Variable & Secret Management Audit

| Check Area | Evidence & Location | Status |
| :--- | :--- | :--- |
| **No Hardcoded Private Keys in Repository** | Checked `/.env.example`, `/src/lib/firebaseConfig.ts`, `/server.ts`, `/api/_lib/auth.ts`. `FIREBASE_SERVICE_ACCOUNT_JSON`, `STAGING_FIREBASE_SERVICE_ACCOUNT_JSON`, `TURNSTILE_SECRET_KEY`, and `SESSION_COOKIE_SECRET` are read exclusively from server-side `process.env`. | **PASS** |
| **Client Bundle Secret Isolation** | Vite client bundle only exposes `VITE_*` variables (`VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_API_KEY`, etc.) and public Turnstile site key. No private service-account credentials or HMAC/scrypt secrets are imported into `src/`. | **PASS** |
| **Primary Admin PIN Cryptographic Storage** | `/api/_lib/feeGovernanceCrypto.ts:105–134`: Uses `crypto.scryptSync(normalizedPin, salt, 64, { N: 16384, r: 8, p: 1 })` with a 16-byte random salt and `crypto.timingSafeEqual`. Stored in `settings/primary_approval_security`, which is explicitly denied to all client reads/writes in `/firestore.rules:543, 557`. | **PASS** |
| **Approval Token Hashing** | `/api/_lib/feeGovernanceCrypto.ts:139–162`: Raw token is generated via `crypto.randomBytes(32).toString('hex')` (256 bits of entropy); only `sha256Hex(rawToken)` is stored in `fee_approval_requests/{reqId}.tokenHash`. Raw token is returned once to the Primary Admin and never persisted in Firestore or audit logs. | **PASS** |
| **Staging vs Production Separation** | `/src/lib/firebaseConfig.ts` and `/server.ts:309–353`: Active project is isolated to `shikshantar-academy-staging` (`(default)` database). Server rejects tokens from `project-4b410c97-a152-49e7-940` (`STRICT ENVIRONMENT ISOLATION`). | **PASS** |

---

## 4. HTTP Security Headers, Error Sanitization & CORS Audit

| Control | Implementation Location | Evaluation |
| :--- | :--- | :--- |
| **CORS Origin Validation (`P3-INFRA-10`)** | `setCorsHeaders` & `isAllowedOriginUrl` (`/api/_lib/auth.ts:268–286`) | **LOW FINDING (`P3-INFRA-10`):** `isAllowedOriginUrl` permits any hostname matching `host.endsWith('.run.app') \|\| host.endsWith('.vercel.app')`. Although financial endpoints require `Authorization: Bearer <idToken>` headers (preventing unauthenticated cross-origin attacks), narrowing `.run.app` / `.vercel.app` matching to the application's specific preview/staging hostname patterns (`ais-dev-*.run.app`, `ais-pre-*.run.app`) and explicit `ALLOWED_ORIGINS` is recommended. |
| **Session Seal Cookie Security Flags** | `/server.ts:740–775` | **PASS** — Sets `HttpOnly`, `Secure` (on HTTPS/production), `SameSite=Lax` (or `None; Secure` inside AI Studio preview iframe), and HMAC-SHA256 signature binding `uid`, `sessionVersion`, and `issuedAt`. |
| **API Error Response Sanitization** | `/server.ts` `/api/fees/*` catch blocks | **PASS** — Returns structured JSON `{ error, code }` without leaking raw stack traces, internal file paths, or service account credentials. |
| **Backup & Restore Secret Leak Guard** | `scanObjectForSecrets` (`/src/lib/backupExportEngine.ts:575`) & `containsSensitiveKeysDeep` (`/server.ts:16322`) | **PASS** — Blocks any export or restore rehearsal audit payload containing `private_key`, `client_secret`, `refresh_token`, `access_token`, `password`, `pinHash`, `approvalPinHash`, `rawToken`, `serviceAccount`, or `TURNSTILE_SECRET_KEY`. |
