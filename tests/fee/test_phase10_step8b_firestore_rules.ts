/**
 * Phase 10 — Step 8B Firestore Security Rules Verification Suite
 *
 * Requires Firebase Firestore Emulator (`127.0.0.1:8085` or `FIRESTORE_EMULATOR_HOST`)
 * and Java runtime to execute via `@firebase/rules-unit-testing`.
 *
 * Run with:
 *   firebase emulators:exec --only firestore "npx tsx tests/fee/test_phase10_step8b_firestore_rules.ts"
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  RulesTestEnvironment
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, query, where } from 'firebase/firestore';

const PROJECT_ID = 'demo-shikshantar-step8b-rules';

const LOCKED_FINANCIAL_COLLECTIONS = [
  'remitBills',
  'billItems',
  'studentFees',
  'transactions',
  'cash_ledger',
  'student_advances',
  'refund_records',
  'excess_payment_requests',
  'daily_cash_closings',
  'payment_receipt_locks',
  'annual_fee_locks',
  'admission_fee_locks',
  'billing_month_locks',
  'archived_student_fees',
  'fee_structure_versions',
  'fee_approval_requests',
  'backup_export_jobs',
  'backup_restore_rehearsals',
  'audit_logs',
  'ledger_audit_logs',
  'physical_posting_locks',
  'fee_structure_publish_locks'
];

const LOCKED_SETTINGS_DOCS = [
  'fee_structure',
  'fee_policy',
  'fee_control_policy',
  'primary_approval_security'
];

async function run() {
  const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
  const [host, portStr] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085').split(':');

  const testEnv: RulesTestEnvironment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host,
      port: Number(portStr || 8085),
      rules: rulesText
    }
  });

  let passed = 0;
  let failed = 0;

  async function check(label: string, fn: () => Promise<void>) {
    try {
      await fn();
      console.log(`  [PASS] ${label}`);
      passed++;
    } catch (err: any) {
      console.error(`  [FAIL] ${label}: ${err?.message || err}`);
      failed++;
    }
  }

  try {
    await testEnv.withSecurityRulesDisabled(async (adminCtx) => {
      const db = adminCtx.firestore();
      await setDoc(doc(db, 'users', 'primary_admin'), {
        role: 'admin',
        adminTier: 'primary',
        active: true,
        status: 'approved',
        fullName: 'Primary Admin'
      });
      await setDoc(doc(db, 'users', 'secondary_admin'), {
        role: 'admin',
        adminTier: 'secondary',
        active: true,
        status: 'approved',
        fullName: 'Secondary Admin'
      });
      await setDoc(doc(db, 'users', 'teacher_1'), {
        role: 'teacher',
        active: true,
        status: 'approved',
        fullName: 'Teacher One'
      });
      await setDoc(doc(db, 'users', 'student_1'), {
        role: 'student',
        active: true,
        status: 'approved',
        fullName: 'Student One',
        monthlyFee: 2000,
        feeLifecycleStatus: 'ACTIVE'
      });
      await setDoc(doc(db, 'users', 'student_2'), {
        role: 'student',
        active: true,
        status: 'approved',
        fullName: 'Student Two',
        monthlyFee: 2000
      });

      for (const col of LOCKED_FINANCIAL_COLLECTIONS) {
        await setDoc(doc(db, col, 'seed_doc_1'), {
          studentId: 'student_1',
          amount: 1000,
          status: 'active'
        });
      }
      await setDoc(doc(db, 'remitBills', 'seed_stu2'), {
        studentId: 'student_2',
        totalAmount: 2500,
        status: 'Pending'
      });
      await setDoc(doc(db, 'transactions', 'seed_stu2'), {
        studentId: 'student_2',
        amount: 2500,
        status: 'SUCCESS'
      });
      for (const settingId of LOCKED_SETTINGS_DOCS) {
        await setDoc(doc(db, 'settings', settingId), { updatedAtIso: '2026-01-01T00:00:00Z' });
      }
      await setDoc(doc(db, 'student_physical_registers', 'student_1_2083'), {
        studentId: 'student_1',
        academicYear: '2083',
        registerNo: '04',
        folioPageNo: '112',
        physicalRegisterRef: 'Reg 04 / Page 112'
      });
      await setDoc(doc(db, 'salary_structures', 'teacher_1'), { basicSalary: 35000 });
      await setDoc(doc(db, 'salary_records', 'sal_1'), { teacherId: 'teacher_1', netPay: 35000 });
      await setDoc(doc(db, 'salary_requests', 'req_1'), { teacherId: 'teacher_1', status: 'PENDING' });
    });

    const primaryDb = testEnv.authenticatedContext('primary_admin', { email_verified: true }).firestore();
    const secondaryDb = testEnv.authenticatedContext('secondary_admin', { email_verified: true }).firestore();
    const bootstrapDb = testEnv
      .authenticatedContext('bootstrap_uid', { email: 'rahulsah4534@gmail.com', email_verified: true })
      .firestore();
    const teacherDb = testEnv.authenticatedContext('teacher_1', { email_verified: true }).firestore();
    const student1Db = testEnv.authenticatedContext('student_1', { email_verified: true }).firestore();
    const unauthDb = testEnv.unauthenticatedContext().firestore();

    await check('All locked financial collections deny direct create/update/delete across Primary, Secondary, Bootstrap, Teacher, Student, Unauth', async () => {
      const actors = [primaryDb, secondaryDb, bootstrapDb, teacherDb, student1Db, unauthDb];
      for (const col of LOCKED_FINANCIAL_COLLECTIONS) {
        for (const actorDb of actors) {
          await assertFails(setDoc(doc(actorDb, col, 'attacker_create'), { studentId: 'student_1', amount: 1 }));
          await assertFails(updateDoc(doc(actorDb, col, 'seed_doc_1'), { amount: 999999 }));
          await assertFails(deleteDoc(doc(actorDb, col, 'seed_doc_1')));
        }
      }
    });

    await check('Locked settings docs deny direct writes across all actors while preserving public/admin reads cleanly', async () => {
      const actors = [primaryDb, secondaryDb, bootstrapDb, teacherDb, student1Db, unauthDb];
      for (const sDoc of LOCKED_SETTINGS_DOCS) {
        for (const actorDb of actors) {
          await assertFails(setDoc(doc(actorDb, 'settings', sDoc), { hacked: true }));
          await assertFails(updateDoc(doc(actorDb, 'settings', sDoc), { hacked: true }));
          await assertFails(deleteDoc(doc(actorDb, 'settings', sDoc)));
        }
      }
      await assertSucceeds(getDoc(doc(student1Db, 'settings', 'fee_structure')));
      await assertSucceeds(getDoc(doc(secondaryDb, 'settings', 'fee_policy')));
      await assertFails(getDoc(doc(primaryDb, 'settings', 'primary_approval_security')));
      await assertFails(getDoc(doc(student1Db, 'settings', 'fee_policy')));
      await assertSucceeds(setDoc(doc(secondaryDb, 'settings', 'official_registered_docs'), { documents: [] }));
    });

    await check('Nested subcollections under financial collections and settings are denied', async () => {
      await assertFails(setDoc(doc(primaryDb, 'transactions', 'seed_doc_1', 'nested', 'x'), { v: 1 }));
      await assertFails(setDoc(doc(primaryDb, 'remitBills', 'seed_doc_1', 'nested', 'x'), { v: 1 }));
      await assertFails(setDoc(doc(primaryDb, 'settings', 'fee_structure', 'nested', 'x'), { v: 1 }));
      await assertFails(getDoc(doc(primaryDb, 'transactions', 'seed_doc_1', 'nested', 'x')));
    });

    await check('Read access: Admin reads financial collections; Student reads own only; cross-student & Teacher denied', async () => {
      await assertSucceeds(getDoc(doc(secondaryDb, 'transactions', 'seed_doc_1')));
      await assertSucceeds(getDoc(doc(secondaryDb, 'daily_cash_closings', 'seed_doc_1')));
      await assertSucceeds(getDoc(doc(student1Db, 'remitBills', 'seed_doc_1')));
      await assertSucceeds(getDoc(doc(student1Db, 'transactions', 'seed_doc_1')));
      await assertSucceeds(
        getDocs(query(collection(student1Db, 'remitBills'), where('studentId', '==', 'student_1')))
      );
      await assertFails(getDoc(doc(student1Db, 'remitBills', 'seed_stu2')));
      await assertFails(getDoc(doc(student1Db, 'transactions', 'seed_stu2')));
      await assertFails(getDoc(doc(teacherDb, 'transactions', 'seed_doc_1')));
      await assertFails(getDoc(doc(teacherDb, 'daily_cash_closings', 'seed_doc_1')));
    });

    await check('Mandatory exception: document_sequences preserves RCP/SEQ IDs and blocks RMT/REF/REV/delete', async () => {
      for (const allowedSeq of ['SEQ_STUDENT', 'SEQ_TEACHER', 'SEQ_ADMIN', 'SEQ_ENR_2083', 'RCP_2083']) {
        await assertSucceeds(setDoc(doc(secondaryDb, 'document_sequences', allowedSeq), { lastIssuedSequence: 1 }));
        await assertSucceeds(updateDoc(doc(secondaryDb, 'document_sequences', allowedSeq), { lastIssuedSequence: 2 }));
        await assertFails(deleteDoc(doc(primaryDb, 'document_sequences', allowedSeq)));
      }
      for (const blockedSeq of ['RMT_2083', 'REF_2083', 'REV_2083', 'ADV_2083', 'FEE_STRUCT_VER_2083']) {
        await assertFails(setDoc(doc(primaryDb, 'document_sequences', blockedSeq), { lastIssuedSequence: 99 }));
      }
      await assertFails(setDoc(doc(student1Db, 'document_sequences', 'RCP_2083'), { lastIssuedSequence: 99 }));
    });

    await check('Mandatory exception: student_physical_registers allows Admin create/update and denies delete', async () => {
      await assertSucceeds(
        setDoc(doc(secondaryDb, 'student_physical_registers', 'student_1_2083'), {
          studentId: 'student_1',
          registerNo: '04',
          folioPageNo: '113'
        }, { merge: true })
      );
      await assertFails(deleteDoc(doc(primaryDb, 'student_physical_registers', 'student_1_2083')));
      await assertFails(setDoc(doc(student1Db, 'student_physical_registers', 'student_1_2083'), { registerNo: '99' }));
    });

    await check('Mandatory exception: users lifecycle fields and monthlyFee remain Admin-updatable while Student cannot tamper', async () => {
      await assertSucceeds(
        updateDoc(doc(secondaryDb, 'users', 'student_1'), {
          feeLifecycleStatus: 'WITHDRAWN',
          withdrawalMonth: 'Ashwin',
          monthlyFee: 2200
        })
      );
      await assertFails(updateDoc(doc(student1Db, 'users', 'student_1'), { monthlyFee: 0 }));
      await assertFails(updateDoc(doc(student1Db, 'users', 'student_1'), { feeLifecycleStatus: 'ACTIVE' }));
    });

    await check('Mandatory exception: payroll workflows remain unchanged for Admin and Teacher', async () => {
      await assertSucceeds(getDoc(doc(teacherDb, 'salary_structures', 'teacher_1')));
      await assertSucceeds(getDoc(doc(teacherDb, 'salary_records', 'sal_1')));
      await assertSucceeds(setDoc(doc(teacherDb, 'salary_requests', 'req_2'), { teacherId: 'teacher_1', status: 'PENDING' }));
      await assertSucceeds(updateDoc(doc(secondaryDb, 'salary_requests', 'req_1'), { status: 'APPROVED' }));
      await assertFails(getDoc(doc(student1Db, 'salary_records', 'sal_1')));
    });

    console.log(`\nStep 8B Rules Summary: ${passed} passed, ${failed} failed\n`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await testEnv.cleanup();
  }
}

run().catch((err) => {
  console.error('Fatal Step 8B Rules test error:', err);
  process.exit(1);
});
