# RESTORE AUDIT PERSISTENCE & ACADEMIC-YEAR VALIDATION TEST REPORT

- **Execution Timestamp:** `2026-12-08T17:58:41Z` (Synthetic Suite) & `2026-12-08T18:07:21Z` (Live Staging Firestore Verification)
- **Test Harness:** `/tests/fee/test_phase8_9_final_remediation.ts` (Tests 10–13) + `/tests/fee/test_service_account_sheets_backup.ts`
- **Target Staging Project:** `shikshantar-academy-staging` (`(default)` database)
- **Production Writes:** `0`

---

## 1. Execution Matrix (Tests 10–13)

| Test # | Test Case | Component / Endpoint | Expected Outcome | Observed Outcome | Verdict |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Test 10** | Restore academic-year mismatch | `verifyAndSimulateStagingRestore` & `FeeControlCenterTab.tsx` | Reject `2082 BS` package metadata when `expectedAcademicYear: "2083"`; reject `2083 BS` package containing a `2082 BS` row; confirm both UI call sites pass `expectedAcademicYear` | Both package-level and row-level mismatches returned `valid: false`, `academicYearMatched: false`; both UI call sites verified | **PASS** |
| **Test 11** | Restore audit persistence | `persistRestoreRehearsalAudit` & `POST /api/fees/backup/restore-rehearsal-audit` | Persist all required fields in `backup_restore_rehearsals`; reject payloads containing sensitive keys (`400 SENSITIVE_PAYLOAD_REJECTED`); prevent failed rehearsal from being recorded as `PASSED` | Persisted all required fields; rejected `accessToken` payload with `HTTP 400`; forced `finalStatus: "FAILED"` (`forcedPassRejected: true`) on mismatched year even when client sent `status: "PASSED"` | **PASS** |
| **Test 12** | Restore retry and duplicate audit handling | `persistRestoreRehearsalAudit` & `POST /api/fees/backup/restore-rehearsal-audit` | Recover from transient `HTTP 503` via automatic retry; deduplicate repeat submissions with the same `rehearsalKey` without writing duplicate audit logs | Retried automatically after simulated `503`; repeat submission returned `HTTP 200` (`deduplicated: true`) with `0` duplicate `audit_logs` | **PASS** |
| **Test 13** | Failure during audit persistence | `persistRestoreRehearsalAudit` & `FeeControlCenterTab.tsx` | Throw explicit error after retry exhaustion; UI catch block marks `valid: false` and `auditPersisted: false` instead of claiming a verified rehearsal | Threw `Firestore audit storage unavailable` after retries; UI fail-closed state transitions verified | **PASS** |

---

## 2. Live Staging Firestore Audit Evidence (`shikshantar-academy-staging`)

Independent query of `backup_restore_rehearsals/RESTORE_AUDIT_BKP_1796747610619_85ec3ab3_830428314827d543` in `shikshantar-academy-staging`:

```json
{
  "auditId": "RESTORE_AUDIT_BKP_1796747610619_85ec3ab3_830428314827d543",
  "backupJobId": "BKP_1796747610619_85ec3ab3",
  "actorUid": "staging-primary-admin",
  "academicYear": "2083",
  "expectedAcademicYear": "2083",
  "academicYearMatched": true,
  "sourceProjectId": "shikshantar-academy-staging",
  "sourceDatabaseId": "(default)",
  "checksumVerificationResult": "VERIFIED",
  "schemaVerificationResult": "COMPLETE",
  "zeroSensitiveKeysDetected": true,
  "totalRestoredRecords": 38,
  "financialTotals": {
    "activeBillsTotal": 0,
    "successfulCollectionsTotal": 8000,
    "refundsTotal": 500
  },
  "finalStatus": "PASSED",
  "timestampIso": "2026-12-08T18:07:21.735Z"
}
```
