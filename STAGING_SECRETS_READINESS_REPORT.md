# STAGING RUNTIME SECRETS READINESS REPORT

**Project:** Shikshantar Academy — School ERP  
**Audit Timestamp (UTC):** `2026-12-06T15:20:07Z`  
**Audit Mode:** Strictly Read-Only (No secret values printed or modified)

---

## 1. Live Runtime Variable Verification Matrix

| Variable Name | Live Status (`2026-12-06T15:20:07Z`) | Required By Application? | Forensic Notes |
|---|---|---|---|
| `FIREBASE_PROJECT_ID` | **`NOT SET`** | Recommended for full server staging switch | When unset, `/server.ts:258` falls back to `/firebase-applet-config.json` (`project-4b410c97-a152-49e7-940`) unless `REQUIRE_ISOLATED_STAGING=true`. |
| `FIREBASE_DATABASE_ID` | **`NOT SET`** | Optional (defaults to `(default)` when `FIREBASE_PROJECT_ID` is set) | Staging project `shikshantar-academy-staging` uses `(default)`. |
| `FIREBASE_SERVICE_ACCOUNT_KEY` | **`SET`** | **Required** for Admin SDK cloud staging operations | Verified live: JSON `project_id` is `"shikshantar-academy-staging"` (isolated from production `project-4b410c97-a152-49e7-940`). |
| `FEE_APPROVAL_PIN` | **`SET`** | **Required** for Primary Admin PIN verification | Verified live: passes `validateApprovalPinFormat` (`PIN_MIN_LENGTH >= 6`), evaluated server-side only. |
| `TURNSTILE_SECRET_KEY` | **`SET`** | Optional (Anti-bot challenge verification) | Present in server process environment. |
| `VITE_TURNSTILE_SITE_KEY` | **`SET`** | Optional (Client anti-bot widget) | Present in environment. |
| `RESEND_API_KEY` | **`NOT SET`** | Optional (Email notifications defer cleanly when unset) | Declared in `/.env.example`. |
| `CRON_SECRET` | **`NOT SET`** | Optional (Required only for `/api/internal/process-outbox` cron trigger) | Declared in `/.env.example`. |
| `CAPTCHA_HMAC_SECRET` | **`NOT SET`** | Optional (Uses server-side ephemeral HMAC fallback when unset) | Declared in `/.env.example`. |
| `DEVICE_SECURITY_SECRET` | **`NOT SET`** | Optional (Uses server-side HMAC fallback when unset) | Declared in `/.env.example`. |
| `IMPACT_TOKEN_SECRET` | **`NOT SET`** | Optional (Uses server-side HMAC fallback when unset) | Declared in `/.env.example`. |
| `APP_URL` | **`SET`** | **Required** for origin/link resolution | Configured to the AI Studio Cloud Run URL. |

---

## 2. Production vs. Staging Secret Isolation Finding

- **Service Account Isolation (`PASS`):** `FIREBASE_SERVICE_ACCOUNT_KEY` belongs exclusively to `shikshantar-academy-staging` (`firebase-adminsdk-fbsvc@shikshantar-academy-staging.iam.gserviceaccount.com`) and does **not** grant access to production `project-4b410c97-a152-49e7-940`.
- **Approval PIN Isolation (`PASS`):** `FEE_APPROVAL_PIN` was hashed with salted `scrypt-v1` and stored in `shikshantar-academy-staging` at `fee_governance_secrets/primary_admin_pin`.
- **Remaining Configuration Item (`PARTIAL`):** Setting `FIREBASE_PROJECT_ID=shikshantar-academy-staging` in the staging environment is required whenever running the full Express server (`server.ts`) against `shikshantar-academy-staging` so that `loadServerFirebaseConfig()` selects `shikshantar-academy-staging` instead of `/firebase-applet-config.json`.
