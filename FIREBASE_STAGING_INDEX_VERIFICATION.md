# FIREBASE STAGING INDEX VERIFICATION (TASK 1 — 12/12 PASS)

**Project:** Shikshantar Academy — School ERP  
**Verification Date (UTC):** `2026-12-06T17:41:39Z`  
**Isolated Cloud Staging Project ID:** `shikshantar-academy-staging`  
**Isolated Cloud Staging Firestore Database ID:** `(default)`  
**Protected Production Project ID:** `project-4b410c97-a152-49e7-940` (`0` operations executed)  
**Final Index Verification Status:** **`12/12 PASS`**

---

## 1. Live 12/12 Multi-Field & Collection-Group Query Verification Output

Executed live against `shikshantar-academy-staging` (`(default)` database) at `2026-12-06T17:41:39Z` (`EXIT_CODE=0`):

```text
[PASS] 1. users: role+class docs= 1
[PASS] 2. users: role+studentId docs= 1
[PASS] 3. users: role+permanentStudentId docs= 1
[PASS] 4. users: role+rollNo docs= 1
[PASS] 5. student_enrollments: academicYear+class docs= 0
[PASS] 6. student_advances: studentId+status docs= 0
[PASS] 7. results: examId+studentUid docs= 0
[PASS] 8. results: examId+studentId docs= 0
[PASS] 9. resultSummary: studentUid+published docs= 0
[PASS] 10. notification_outbox: status+lockedUntil docs= 0
[PASS] 11. notification_outbox: status+nextRetryAt docs= 0
[PASS] 12. collectionGroup(records): examId docs= 0
TOTAL_PASS: 12 / 12
```

---

## 2. Summary of 12/12 Verified Index Queries on `shikshantar-academy-staging`

| # | Collection / Group | Query Predicates | Live Cloud Staging Status (`shikshantar-academy-staging`) | Docs Returned |
|---|---|---|---|---|
| 1 | `users` | `role == 'student'` + `class == '10'` | **`PASS`** | `1` |
| 2 | `users` | `role == 'student'` + `studentId == 'STU000001'` | **`PASS`** | `1` |
| 3 | `users` | `role == 'student'` + `permanentStudentId == 'STU000001'` | **`PASS`** | `1` |
| 4 | `users` | `role == 'student'` + `rollNo == 1` | **`PASS`** | `1` |
| 5 | `student_enrollments` | `academicYear == '2083'` + `class == '10'` | **`PASS`** | `0` |
| 6 | `student_advances` | `studentId == 'stu_1'` + `status == 'ACTIVE'` | **`PASS`** | `0` |
| 7 | `results` | `examId == 'EX1'` + `studentUid == 'stu_1'` | **`PASS`** | `0` |
| 8 | `results` | `examId == 'EX1'` + `studentId == 'STU000001'` | **`PASS`** | `0` |
| 9 | `resultSummary` | `studentUid == 'stu_1'` + `published == true` | **`PASS`** | `0` |
| 10 | `notification_outbox` | `status == 'PENDING'` + `lockedUntil <= 1000` | **`PASS`** (Index ID: `CICAgOjXh4EK`, `Enabled`) | `0` |
| 11 | `notification_outbox` | `status == 'PENDING'` + `nextRetryAt <= 1000` | **`PASS`** (Index ID: `CICAgJiUpoMK`, `Enabled`) | `0` |
| 12 | `collectionGroup('records')` | `examId == 'EX1'` | **`PASS`** (Collection-group exemption `Enabled`) | `0` |
