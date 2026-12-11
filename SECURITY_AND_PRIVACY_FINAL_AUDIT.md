# SECURITY AND PRIVACY — INDEPENDENT FORENSIC FINAL AUDIT

**Project:** Shikshantar Academy — School ERP  
**Audit Date (UTC):** `2026-12-06T08:27:00Z`  
**Source-Code Security & Privacy Verdict:** **`PASS (0 Security or Privacy Defects Found in Code)`**

---

## 1. Authentication, 3-Role Architecture & Primary Admin Tier

- **Strict 3-Role Model (`admin`, `teacher`, `student`):**
  - Inspected `/firestore.rules`, `/server.ts` (`ServerCaller.role`), and `/src/lib/reportingAccessControl.ts`.
  - Only three application roles exist (`admin`, `teacher`, `student`). Legacy `accountant` role labels and defaults were completely removed (`FIX-08`, `P4-03` verified live at `2026-12-06T08:24:54Z`).
- **Primary Admin Authorization Tier (`adminTier: 'primary' | 'secondary'`):**
  - Primary Admin (`rahulsah4534@gmail.com` / `adminTier == 'primary'`) is enforced as an authorization tier within the `admin` role, not a fourth role.
  - High-risk operations (out-of-window cancellations, refunds, concessions above threshold, daily cash closing variance, fee structure publishing) require either Primary Admin identity or a valid single-use bound approval token verified by `/api/_lib/feeGovernanceCrypto.ts` (`FIX-06`).
  - Secondary Admin bypass attempts via direct Firestore writes are blocked by `/firestore.rules` (`P3-02` verified live).

---

## 2. Student Privacy & IDOR Protection

- **Student Self-Update Lockdown (`FIX-01` & `P3-02`):**
  - `/firestore.rules` explicitly blocks students from creating or modifying financial, scholarship, discount, fee-override, class, section, roll-number, or permanent-ID fields on their `users/{uid}` document.
- **Sanitized Student Fee Ledger Endpoint (`FIX-05`):**
  - `/src/pages/Account.tsx` fetches the authenticated student's ledger exclusively via `GET /api/student/fee-ledger`, which verifies the caller's Firebase ID token (`caller.uid`) and filters out internal admin notes, approval hashes, and other students' records.
- **Family Ledger Authorization:**
  - `/src/lib/familyBillingEngine.ts` requires explicit verified family linkage (`verifiedOnly`) and excludes unverified heuristic phone-number matches (`test_fee_master_upgrade_suite.ts` `PASS`).

---

## 3. Backup Security & Credential Hygiene

- **One-Way Export Only:**
  - `/src/lib/backupExportEngine.ts` and `/server.ts` (`/api/fees/backup/sheets-export`) perform strict one-way exports from Firestore to ExcelJS / Google Sheets / JSON. Zero code paths exist that import data from Google Sheets into Firestore.
- **Sensitive-Field Scrubbing (`0` Leaks):**
  - `scrubSensitiveFields` in `/src/lib/backupExportEngine.ts` strips all keys matching `password`, `pin`, `pinHash`, `salt`, `token`, `secret`, `privateKey`, `oauth`, `refreshToken`, `accessToken`, and `approvalTokenHash` before building any sheet or JSON payload.
  - Verified live in `E2E-14`, `E2E-15`, and `GS-FMT-01..04`.
- **Destination Control:**
  - Google Sheets backups are created using the authenticated admin's OAuth token (`drive.file` scope) inside that admin's own Google Drive with no public link sharing.

---

## 4. Result Management & Nepal CDC Grading Integrity

- **CDC Grading Policy & Pass Thresholds (`test_phase2_1_core_engine.ts` — `22/22 PASS` live at `2026-12-06T08:26:27Z`):**
  - Inspected `/src/lib/nepalGradingEngine.ts` and `/src/lib/studentRemarksEngine.ts`.
  - Enforces official Nepal CDC 8-grade scale (`A+` 90% / 4.0 down to `NG` <35% / 0.0).
  - Evaluates Theory (`TH`) and Practical (`PR`) pass thresholds independently; failing either component yields subject `NG` and withholds aggregate GPA (`GPA = 0` / `NG`).
- **Personalized Remark & Missing-Mark Safety (`test_personalized_remark_engine.ts` — `58/58 PASS` live at `2026-12-06T08:26:29Z`):**
  - Never fabricates pass marks or completion remarks when marks or component configurations are missing (`INCOMPLETE` status enforced).
- **Historical Snapshots & Permanent Student ID Preservation (`FIX-03` & `P3-01`):**
  - Monotonic `STU000001` permanent student IDs are assigned atomically in `/api/students/approve` and preserved across academic-year promotions and historical result snapshots.
