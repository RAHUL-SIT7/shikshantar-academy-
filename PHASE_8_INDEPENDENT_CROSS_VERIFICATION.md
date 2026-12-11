# SHIKSHANTAR ACADEMY ERP — PHASE 8 INDEPENDENT CROSS-VERIFICATION

- **Audit Timestamp (UTC):** `2026-12-08T16:59:00Z` (`2026-12-08T08:59:00-08:00`)
- **Audit Mode:** Strictly Read-Only Independent Cross-Verification (`0` source code changes, `0` config edits, `0` Firestore/Sheets writes, `0` service restarts)
- **Target Staging Project:** `shikshantar-academy-staging` (Project Number `340395888264`, Firestore Database `(default)`)
- **Protected Production Project:** `project-4b410c97-a152-49e7-940` (Project Number `181726524466`, Firestore Database `ai-studio-2507c181-4e37-4730-b71a-25b639c27e22`)

---

## 1. Area A — Environment Isolation Verification

### 1.1 Staging Browser Firebase Configuration (`VERIFIED PASS`)
- **Inspected Files:**
  - `/src/firebase.ts` (lines `41–181`): Enforces `FATAL_STAGING_GUARD` when `VITE_REQUIRE_ISOLATED_STAGING === 'true'`, verifying `projectId === 'shikshantar-academy-staging'` and `authDomain === 'shikshantar-academy-staging.firebaseapp.com'`.
  - `/.env.staging` (lines `1–3`):
    - `VITE_REQUIRE_ISOLATED_STAGING=true`
    - `VITE_FIREBASE_PROJECT_ID=shikshantar-academy-staging`
    - `VITE_FIREBASE_DATABASE_ID=(default)`
  - `/firebase-applet-config.staging.json` (lines `1–11`):
    - `projectId`: `"shikshantar-academy-staging"`
    - `appId`: `"1:340395888264:web:3100ac8bcda1ae36be993d"`
    - `authDomain`: `"shikshantar-academy-staging.firebaseapp.com"`
    - `firestoreDatabaseId`: `"(default)"`

### 1.2 Staging Backend Firebase Configuration & Firestore Database Identity (`VERIFIED PASS`)
- **Live Endpoint Query (`GET http://127.0.0.1:3000/api/health`):**
  ```json
  {
    "status": "ok",
    "activeFirebaseProjectId": "shikshantar-academy-staging",
    "activeFirestoreDatabaseId": "(default)",
    "stagingIsolated": true,
    "crossProjectTokenBridgeDisabled": true,
    "strictStagingTokenVerification": true,
    "expectedAuthDomain": "shikshantar-academy-staging.firebaseapp.com"
  }
  ```
- **Live Public Auth Config Query (`GET http://127.0.0.1:3000/api/auth/public-config`):**
  - Confirmed `projectId: "shikshantar-academy-staging"`, `authDomain: "shikshantar-academy-staging.firebaseapp.com"`, `databaseId: "(default)"`.

### 1.3 Production Configuration Preservation (`VERIFIED PASS`)
- **Inspected File (`/firebase-applet-config.json`):**
  - Remains intact and unmodified (`projectId: "project-4b410c97-a152-49e7-940"`, `appId: "1:181726524466:web:c0eb50d40dc9f426f5069a"`, `firestoreDatabaseId: "ai-studio-2507c181-4e37-4730-b71a-25b639c27e22"`).

### 1.4 Cross-Project Token Bridge Disablement & Production Token Rejection (`VERIFIED PASS`)
- **Inspected Implementation (`/api/_lib/auth.ts:74–120`, `/server.ts:309–353`):**
  - `isStrictStagingAuthEnforced()` returns `true`.
  - `assertStrictStagingTokenClaims()` rejects any token where `aud !== "shikshantar-academy-staging"` or `iss !== "https://securetoken.google.com/shikshantar-academy-staging"` with error code `STAGING_AUTH_PRODUCTION_TOKEN_REJECTED`.
- **Live Staging API Evidence:**
  - `GET http://127.0.0.1:3000/api/student/fee-ledger?studentUid=synth_prod_uid_01` with production-audience token (`aud: "project-4b410c97-a152-49e7-940"`): returned **`HTTP 401`** (`{"error":"Unauthorized: Invalid, expired, or malformed authentication token."}`).
  - `POST http://127.0.0.1:3000/api/fees/backup/sheets-export` with production-audience token: returned **`HTTP 401`**.

---

## 2. Area B — Authentication & Token Claims Verification

### 2.1 Google Sign-In Provider Enabled in Staging (`VERIFIED PASS`)
- **Live Identity Toolkit Query:** `GET https://identitytoolkit.googleapis.com/admin/v2/projects/shikshantar-academy-staging/defaultSupportedIdpConfigs/google.com` returned **`HTTP 200`**:
  - `name`: `"projects/340395888264/defaultSupportedIdpConfigs/google.com"`
  - `enabled`: `true`
  - `clientId`: `"340395888264-qsif927f79q307an9gj7vffr8ea80sht.apps.googleusercontent.com"` (associated with staging project number `340395888264`).

### 2.2 Real Browser Google Sign-In & Staging Backend Acceptance (`VERIFIED PASS`)
- **Independent Staging Firestore Evidence (`shikshantar-academy-staging/(default)`):**
  - **`user_sessions/sess_mxex1r9t_frbh3vob`:**
    - `userUid`: `"TheWOGxd3lXljFI42XghDlQGkWx1"` (Staging-issued Firebase Auth UID for `rahulsah4534@gmail.com`; distinct from production UID `fzO3Ac4PVDhbfKPelgE79j5oR0q2`)
    - `loginAt`: `"2026-12-08T16:31:06.255Z"`
    - `lastActiveAt`: `"2026-12-08T16:40:32.623Z"`
    - `browser`: `"Chrome"`, `operatingSystem`: `"macOS"`
  - **`audit_logs/KQj4RPNvGpmpdPggF0Vb`:**
    - `action`: `"USER_LOGIN"`, `actorUid`: `"TheWOGxd3lXljFI42XghDlQGkWx1"`, `result`: `"SUCCESS"`, `timestampStr`: `"2026-12-08T16:31:08.272Z"`
  - **Authenticated Staging Backend Requests on `2026-12-08`:**
    - `POST /api/fees/backup/sheets-export` (`mode: "SNAPSHOT"`, job `BKP_1796747587720_b9ad391c` at `2026-12-08T16:33:07.720Z`, `HTTP 200`)
    - `POST /api/fees/backup/sheets-export` (`mode: "SERVICE_ACCOUNT_PUSH"`, job `BKP_1796747610619_85ec3ab3` at `2026-12-08T16:33:30.619Z`, `HTTP 200`)

### 2.3 Staging Token `aud` and `iss` Claim Evidence (`PARTIAL`)
- **What is verified:**
  1. Server guard `assertStrictStagingTokenClaims` (`/api/_lib/auth.ts:74–120`) fails closed with `HTTP 401` unless `decoded.aud === "shikshantar-academy-staging"` and `decoded.iss === "https://securetoken.google.com/shikshantar-academy-staging"`.
  2. Unit test `/tests/fee/test_staging_oauth_and_token_isolation.ts` verifies claim enforcement on synthetic token payloads.
  3. Staging backend accepted the browser-supplied Firebase ID token for `TheWOGxd3lXljFI42XghDlQGkWx1` with `HTTP 200` on `2026-12-08T16:31:06Z` and `16:33:30Z` while `strictStagingTokenVerification: true` was active.
- **Why classified `PARTIAL` under Strict Audit Rule #7:**
  - The server does not persist decoded JWT payload fields (`aud`, `iss`, `sub`, `iat`, `exp`) into `user_sessions` or `audit_logs`. Consequently, while acceptance through `assertStrictStagingTokenClaims` deductively proves the claims matched, no persisted log artifact contains a sanitized dump of the raw decoded JWT claims from the browser session.

---

## 3. Area E — Staging Financial Integrity Verification

Independent read-only query of `shikshantar-academy-staging` (`(default)` database) across all financial collections confirmed the following state:

| Collection | Document Count | Document IDs & Key Financial Fields | Integrity Check |
| :--- | :---: | :--- | :--- |
| `remit_bills` | `1` | `BILL_STG_2083_0001` (`billNo: "RMT-2083-00001"`, `studentId: "stg_student_01"`, `permanentStudentId: "STU000001"`, `totalAmount: 8000`, `paidAmount: 8000`, `dueAmount: 0`, `status: "paid"`) | Active bills total = **NPR 8,000** (`VERIFIED PASS`). *(Note: `remitBills` camelCase collection has `0` docs in staging; `remit_bills` snake_case has `1` doc.)* |
| `student_fees` | `1` | `SF_STG_2083_0001` (`amount: 8000`, `paidAmount: 8000`, `dueAmount: 0`, `status: "paid"`) | Matches `BILL_STG_2083_0001` (`VERIFIED PASS`). |
| `transactions` | `2` | `TX_STG_2083_0001` (`receiptNo: "RCP-2083-00001"`, `amount: 5000`, `cashTendered: 5000`, `status: "SUCCESS"`); `TX_STG_2083_0002` (`receiptNo: "RCP-2083-00002"`, `amount: 3000`, `cashTendered: 4500`, `advanceCreated: 1500`, `status: "SUCCESS"`) | Applied collections = `5000 + 3000` = **NPR 8,000**; physical cash tendered = `5000 + 4500` = **NPR 9,500** (`VERIFIED PASS`). |
| `student_advances` | `1` | `ADV_STG_2083_0001` (`originalAmount: 1500`, `usedAmount: 500`, `remainingAmount: 1000`, `status: "ACTIVE"`) | `1500 - 500 = 1000 NPR` remaining after `500 NPR` refund (`VERIFIED PASS`). |
| `refund_records` | `1` | `RFN_STG_2083_0001` (`refundNo: "RFN-2083-00001"`, `transactionId: "TX_STG_2083_0002"`, `refundAmount: 500`, `status: "COMPLETED"`) | Refunds total = **NPR 500** (`VERIFIED PASS`). |
| `cash_ledger` | `3` | `CL_STG_2083_0001` (`DEBIT +5000`), `CL_STG_2083_0002` (`DEBIT +4500`), `CL_STG_2083_0003` (`CREDIT -500`, `balanceAfter: 9000`) | Net cash ledger balance = `5000 + 4500 - 500` = **NPR 9,000** (`VERIFIED PASS`). |
| `daily_cash_closings` | `1` | `CLOSE_STG_2083_01_04` (`dateBS: "2083-01-04"`, `cashInflow: 9500`, `refundOutflow: 500`, `expectedCash: 9000`, `countedCash: 9000`, `variance: 0`, `status: "LOCKED"`) | Exact reconciliation (`variance: 0`, `VERIFIED PASS`). |
| `fee_approval_requests` | `1` | `APR_STG_2083_0001` (`actionType: "PAYMENT_REFUND"`, `targetRecordId: "TX_STG_2083_0002"`, `amountNpr: 500`, `status: "CONSUMED"`) | Single-use approval marked `CONSUMED` (`VERIFIED PASS`). |
| `payment_receipt_locks` | `0` | Empty in cloud staging (`0` docs) | `PARTIAL`: Seeding script `execute_stage_e_cloud_staging_workflow.ts` wrote `transactions` directly without seeding `payment_receipt_locks` docs (whereas client `executeCashFeePayment` writes `payment_receipt_locks`). |

### Financial & Restore Non-Duplication Check (`VERIFIED PASS`)
- Running the backup snapshot (`BKP_1796747587720_b9ad391c`) and in-memory restore rehearsal (`verifyAndSimulateStagingRestore`) created **zero** duplicate documents in `remit_bills` (`1`), `transactions` (`2`), `refund_records` (`1`), or `cash_ledger` (`3`).
