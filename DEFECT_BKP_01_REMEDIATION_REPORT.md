# DEFECT-BKP-01 — RESTORE UI AND AUDIT PERSISTENCE REMEDIATION REPORT

- **Audit & Remediation Date:** 2026-12-08
- **Target Environment:** `shikshantar-academy-staging` (`(default)` Firestore database)
- **Production Impact:** `0` production writes (`project-4b410c97-a152-49e7-940` untouched)
- **Pre-Change Backup Location:** `/backups/phase_8_9_final_remediation_backup/`
- **Final Defect Status:** **FULLY REMEDIATED & INDEPENDENTLY VERIFIED**

---

## 1. Root Cause Analysis

Prior to this final remediation:
1. **`FeeControlCenterTab.tsx` UI Call Sites (`lines 876` and `897`):**
   - `handleDownloadAndVerifyIndependentJson` and `handleRunStagingRestoreDryRun` invoked `verifyAndSimulateStagingRestore(pkg)` **without** passing `{ expectedAcademicYear: academicYear }`.
   - Neither handler persisted a durable restore-rehearsal audit event to Firestore after running the in-memory verification.
2. **Row-Level Academic Year Validation (`backupExportEngine.ts`):**
   - `verifyAndSimulateStagingRestore` checked package-level `parsed.bundle.metadata.academicYear` when `expectedAcademicYear` was supplied, but did not scan individual financial records (`remit_bills`, `student_fees`, `transactions`, `student_advances`, `refund_records`, `daily_cash_closings`, `fee_structure_versions`) for cross-year row contamination.
3. **Server-Side Durable Restore Rehearsal Audit Trail (`server.ts`):**
   - No dedicated idempotent server endpoint existed to record restore-rehearsal verification outcomes in `backup_restore_rehearsals`, update `backup_export_jobs/{jobId}`, and append an immutable `FEE_RESTORE_REHEARSAL_PASSED` / `FEE_RESTORE_REHEARSAL_FAILED` entry to `audit_logs` and `ledger_audit_logs`.

---

## 2. Implemented Corrections

### 2.1 UI Wiring & Fail-Closed Error Handling (`/src/components/fee_management/FeeControlCenterTab.tsx`)
- **Lines 872–916 (`handleDownloadAndVerifyIndependentJson`) & Lines 927–971 (`handleRunStagingRestoreDryRun`):**
  - Both handlers now pass `{ expectedAcademicYear: academicYear }` directly to `verifyAndSimulateStagingRestore(...)`.
  - Both handlers invoke `await persistRestoreRehearsalAudit(...)` immediately after running the in-memory restore simulation.
  - **Fail-Closed UI State:** If `persistRestoreRehearsalAudit` throws an error after retries, the UI catch block sets `valid: false`, `auditPersisted: false`, and `finalAuditStatus: 'FAILED'`, and displays an error banner stating that the restore verification cannot be marked `PASSED` because durable audit persistence failed.
- **Lines 2195–2203:**
  - The restore rehearsal summary card now displays the verified academic year match (`2083 BS MATCHED` vs `MISMATCH`) and durable Firestore audit status (`PERSISTED (RESTORE_AUDIT_...)` vs `NOT PERSISTED`).

### 2.2 Package + Row-Level Academic Year Validation & Retry Client (`/src/lib/backupExportEngine.ts`)
- **Lines 1472–1517 (`verifyAndSimulateStagingRestore`):**
  - Validates `parsed.bundle.metadata.academicYear` against `expectedAcademicYear`.
  - Scans all row-level `academicYear` fields across `remit_bills`, `student_fees`, `transactions`, `student_advances`, `refund_records`, `daily_cash_closings`, and `fee_structure_versions`, rejecting any row whose academic year does not match `expectedAcademicYear`.
  - Computes a deterministic `rehearsalKey` over `backupId`, `sha256PayloadChecksum`, `expectedAcademicYear`, and verification validity.
- **Lines 1654–1738 (`persistRestoreRehearsalAudit`):**
  - Sends the restore verification summary to `POST /api/fees/backup/restore-rehearsal-audit` with automatic backoff retry (`maxRetries: 2`) on transient network/5xx errors and a deterministic `rehearsalKey` for server-side idempotency.

### 2.3 Server-Enforced Idempotent Audit Persistence (`/server.ts`)
- **Lines 16047–16267 (`POST /api/fees/backup/restore-rehearsal-audit`):**
  - Requires authenticated Admin session (`requireAdminAuth`).
  - **Zero Secret Leakage Guard:** Recursively scans the incoming body with `containsSensitiveKeyRecursive(body)` and rejects any payload containing access tokens, PINs, salts, secrets, private keys, cookies, or OTPs (`HTTP 400 SENSITIVE_PAYLOAD_REJECTED`), then scrubs the stored record with `sanitizeRecordForBackup`.
  - **Fail-Closed Status Derivation:** Independently computes `serverAcademicYearMatched` and derives `finalStatus = (checksumMatched && schemaComplete && zeroSensitiveKeysDetected && serverAcademicYearMatched && clientErrors.length === 0 && body.valid !== false) ? 'PASSED' : 'FAILED'`. A failed rehearsal can **never** be recorded as `PASSED` (`forcedPassRejected: true`).
  - **Transactional Idempotency & Deduplication:** Computes deterministic document ID `RESTORE_AUDIT_${safeJobSlug}_${deterministicKeyHash}` inside `db.runTransaction`. If the document already exists in `backup_restore_rehearsals`, returns `HTTP 200` with `deduplicated: true` without writing duplicate entries to `audit_logs` or `ledger_audit_logs`.
  - **Live Staging Verification Document:** Persisted and verified in `shikshantar-academy-staging` as `backup_restore_rehearsals/RESTORE_AUDIT_BKP_1796747610619_85ec3ab3_830428314827d543` (`finalStatus: "PASSED"`, `academicYear: "2083"`, `checksumVerificationResult: "VERIFIED"`, `schemaVerificationResult: "COMPLETE"`, `zeroSensitiveKeysDetected: true`).
