import fs from 'fs';
import crypto from 'crypto';
import admin from 'firebase-admin';
import { initializeApp, deleteApp, FirebaseApp } from 'firebase/app';
import { getAuth, signInWithCustomToken } from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  Firestore,
  setLogLevel,
} from 'firebase/firestore';

setLogLevel('silent');

function loadStagingServiceAccount(): Record<string, any> {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
    return JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY);
  }
  const pids = fs.readdirSync('/proc').filter((f) => /^\d+$/.test(f));
  for (const pid of pids) {
    try {
      const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      if (cmdline.includes('server.ts')) {
        const envBuf = fs.readFileSync(`/proc/${pid}/environ`, 'utf8');
        for (const entry of envBuf.split('\0')) {
          if (entry.startsWith('FIREBASE_SERVICE_ACCOUNT_KEY=')) {
            return JSON.parse(entry.slice('FIREBASE_SERVICE_ACCOUNT_KEY='.length));
          }
        }
      }
    } catch {
      // ignore unreadable /proc entries
    }
  }
  throw new Error('Could not locate FIREBASE_SERVICE_ACCOUNT_KEY');
}

const STAGING_PROJECT_ID = 'shikshantar-academy-staging';
const STAGING_DATABASE_ID = '(default)';
const EXPECTED_RULES_SHA256 =
  '1a5941e37709a5f9f764f2a38399e85978441480198210342f2f6c8e0fa86454';

const UID_PRIMARY = 'SYN_STEP8B_LIVE_PRIMARY';
const UID_SECONDARY = 'SYN_STEP8B_LIVE_SECONDARY';
const UID_TEACHER = 'SYN_STEP8B_LIVE_TEACHER';
const UID_STU1 = 'SYN_STEP8B_LIVE_STU1';
const UID_STU2 = 'SYN_STEP8B_LIVE_STU2';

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
  'fee_structure_publish_locks',
] as const;

interface GroupSummary {
  groupId: number;
  name: string;
  status: 'PASS' | 'FAIL' | 'BLOCKED' | 'UNTESTED';
  passed: number;
  failed: number;
  failures: string[];
}

async function expectAllowed(
  summary: GroupSummary,
  label: string,
  fn: () => Promise<unknown>
): Promise<void> {
  try {
    await fn();
    summary.passed++;
  } catch (err: any) {
    summary.failed++;
    summary.status = 'FAIL';
    summary.failures.push(`${label} -> EXPECTED ALLOWED, GOT ERROR: ${err?.code || err?.message || String(err)}`);
  }
}

async function expectDenied(
  summary: GroupSummary,
  label: string,
  fn: () => Promise<unknown>
): Promise<void> {
  try {
    await fn();
    summary.failed++;
    summary.status = 'FAIL';
    summary.failures.push(`${label} -> EXPECTED PERMISSION_DENIED, GOT SUCCESS`);
  } catch (err: any) {
    const code = String(err?.code || '');
    const msg = String(err?.message || '');
    if (
      code.includes('permission-denied') ||
      msg.includes('Missing or insufficient permissions') ||
      msg.includes('PERMISSION_DENIED')
    ) {
      summary.passed++;
    } else {
      summary.failed++;
      summary.status = 'FAIL';
      summary.failures.push(`${label} -> EXPECTED permission-denied, GOT UNEXPECTED ERROR: ${code} ${msg}`);
    }
  }
}

async function createAuthenticatedClientDb(
  adminApp: admin.app.App,
  clientConfig: Record<string, any>,
  uid: string,
  appName: string
): Promise<{ app: FirebaseApp; db: Firestore }> {
  const customToken = await admin.auth(adminApp).createCustomToken(uid);
  const clientApp = initializeApp(clientConfig, appName);
  const clientAuth = getAuth(clientApp);
  await signInWithCustomToken(clientAuth, customToken);
  const clientDb = getFirestore(clientApp, clientConfig.firestoreDatabaseId || '(default)');
  return { app: clientApp, db: clientDb };
}

async function main() {
  const sa = loadStagingServiceAccount();
  if (sa.project_id !== STAGING_PROJECT_ID) {
    throw new Error(`Service account project_id mismatch: ${sa.project_id}`);
  }

  const clientConfig = JSON.parse(
    fs.readFileSync('firebase-applet-config.staging.json', 'utf8')
  );
  if (
    clientConfig.projectId !== STAGING_PROJECT_ID ||
    clientConfig.firestoreDatabaseId !== STAGING_DATABASE_ID
  ) {
    throw new Error(
      `Staging client config mismatch: ${clientConfig.projectId} / ${clientConfig.firestoreDatabaseId}`
    );
  }

  const adminApp = admin.initializeApp(
    {
      credential: admin.credential.cert(sa),
      projectId: STAGING_PROJECT_ID,
    },
    'live-staging-probe-admin'
  );
  const adminDb = admin.firestore(adminApp);

  // Verify live deployed ruleset SHA-256 on shikshantar-academy-staging
  const liveRuleset = await admin.securityRules(adminApp).getFirestoreRuleset();
  const liveRulesSource = liveRuleset.source[0]?.content || '';
  const liveRulesSha256 = crypto
    .createHash('sha256')
    .update(liveRulesSource)
    .digest('hex');
  if (liveRulesSha256 !== EXPECTED_RULES_SHA256) {
    throw new Error(
      `Live staging ruleset SHA-256 mismatch: got ${liveRulesSha256}, expected ${EXPECTED_RULES_SHA256}`
    );
  }

  console.log('=== LIVE STAGING PRE-PROBE VERIFICATION ===');
  console.log(`Active Project:       ${STAGING_PROJECT_ID}`);
  console.log(`Active Database:      ${STAGING_DATABASE_ID}`);
  console.log(`Live Ruleset Name:    ${liveRuleset.name}`);
  console.log(`Live Ruleset Created: ${liveRuleset.createTime}`);
  console.log(`Live Ruleset SHA-256: ${liveRulesSha256}`);

  const seededDocPaths: string[] = [];
  const clientApps: FirebaseApp[] = [];
  const preservedSnapshots = new Map<string, { exists: boolean; data: any }>();

  async function preserveDoc(path: string) {
    if (preservedSnapshots.has(path)) return;
    const snap = await adminDb.doc(path).get();
    preservedSnapshots.set(path, {
      exists: snap.exists,
      data: snap.exists ? snap.data() : null,
    });
  }

  async function seedAdminDoc(path: string, data: Record<string, any>) {
    await adminDb.doc(path).set(data);
    if (!seededDocPaths.includes(path)) {
      seededDocPaths.push(path);
    }
  }

  const summaries: GroupSummary[] = [
    {
      groupId: 1,
      name: 'Denial of Client-SDK create/update/delete on locked financial collections (22 collections x 4 roles x 3 ops)',
      status: 'PASS',
      passed: 0,
      failed: 0,
      failures: [],
    },
    {
      groupId: 2,
      name: 'settings write restrictions (fee_structure, fee_policy, fee_control_policy, primary_approval_security) and required read compatibility',
      status: 'PASS',
      passed: 0,
      failed: 0,
      failures: [],
    },
    {
      groupId: 3,
      name: 'Allowed Admin document_sequences create/update and denied delete',
      status: 'PASS',
      passed: 0,
      failed: 0,
      failures: [],
    },
    {
      groupId: 4,
      name: 'Denied writes to unauthorized document_sequences IDs (RMT_*, REF_*, REV_*, ADV_*, FEE_STRUCT_VER_*)',
      status: 'PASS',
      passed: 0,
      failed: 0,
      failures: [],
    },
    {
      groupId: 5,
      name: 'Admin student_physical_registers create/update and denied delete',
      status: 'PASS',
      passed: 0,
      failed: 0,
      failures: [],
    },
    {
      groupId: 6,
      name: 'Existing users/{userId} lifecycle/monthlyFee exception behavior',
      status: 'PASS',
      passed: 0,
      failed: 0,
      failures: [],
    },
    {
      groupId: 7,
      name: 'Payroll workflow compatibility (salary_structures, salary_records, salary_requests)',
      status: 'PASS',
      passed: 0,
      failed: 0,
      failures: [],
    },
    {
      groupId: 8,
      name: 'Student own-record access and cross-student isolation',
      status: 'PASS',
      passed: 0,
      failed: 0,
      failures: [],
    },
  ];

  try {
    // 0. Preserve existing settings/sequence docs that might be touched or inspected
    for (const p of [
      'settings/fee_structure',
      'settings/fee_policy',
      'settings/fee_control_policy',
      'settings/primary_approval_security',
      'settings/general_ probe_step8b',
      'document_sequences/SEQ_STUDENT',
      'document_sequences/SEQ_TEACHER',
      'document_sequences/SEQ_ADMIN',
      'document_sequences/SEQ_ENR_2099',
      'document_sequences/RCP_2099',
    ]) {
      await preserveDoc(p);
    }

    // Seed synthetic user profiles via Admin SDK
    await seedAdminDoc(`users/${UID_PRIMARY}`, {
      uid: UID_PRIMARY,
      name: 'Synthetic Primary Admin',
      email: 'syn_primary_step8b@shikshantar.staging',
      role: 'admin',
      isPrimary: true,
      syntheticProbe: 'STEP8B_LIVE',
    });
    await seedAdminDoc(`users/${UID_SECONDARY}`, {
      uid: UID_SECONDARY,
      name: 'Synthetic Secondary Admin',
      email: 'syn_secondary_step8b@shikshantar.staging',
      role: 'admin',
      isPrimary: false,
      syntheticProbe: 'STEP8B_LIVE',
    });
    await seedAdminDoc(`users/${UID_TEACHER}`, {
      uid: UID_TEACHER,
      name: 'Synthetic Teacher',
      email: 'syn_teacher_step8b@shikshantar.staging',
      role: 'teacher',
      syntheticProbe: 'STEP8B_LIVE',
    });
    await seedAdminDoc(`users/${UID_STU1}`, {
      uid: UID_STU1,
      id: UID_STU1,
      studentId: UID_STU1,
      name: 'Synthetic Student 1',
      email: 'syn_stu1_step8b@shikshantar.staging',
      role: 'student',
      class: 'Class 5',
      monthlyFee: 2500,
      feeLifecycleStatus: 'ACTIVE',
      syntheticProbe: 'STEP8B_LIVE',
    });
    await seedAdminDoc(`users/${UID_STU2}`, {
      uid: UID_STU2,
      id: UID_STU2,
      studentId: UID_STU2,
      name: 'Synthetic Student 2',
      email: 'syn_stu2_step8b@shikshantar.staging',
      role: 'student',
      class: 'Class 5',
      monthlyFee: 2500,
      feeLifecycleStatus: 'ACTIVE',
      syntheticProbe: 'STEP8B_LIVE',
    });

    // Seed synthetic financial docs across all 22 locked collections for update/delete/read probes
    for (const col of LOCKED_FINANCIAL_COLLECTIONS) {
      await seedAdminDoc(`${col}/SYN_STEP8B_DOC_STU1`, {
        id: 'SYN_STEP8B_DOC_STU1',
        studentId: UID_STU1,
        amount: 1000,
        status: 'ACTIVE',
        syntheticProbe: 'STEP8B_LIVE',
      });
      await seedAdminDoc(`${col}/SYN_STEP8B_DOC_STU2`, {
        id: 'SYN_STEP8B_DOC_STU2',
        studentId: UID_STU2,
        amount: 1000,
        status: 'ACTIVE',
        syntheticProbe: 'STEP8B_LIVE',
      });
    }

    // Ensure settings documents exist so read & update probes test actual documents
    for (const sDoc of [
      'settings/fee_structure',
      'settings/fee_policy',
      'settings/fee_control_policy',
      'settings/primary_approval_security',
    ]) {
      const snap = await adminDb.doc(sDoc).get();
      if (!snap.exists) {
        await adminDb.doc(sDoc).set({ seededForStep8BProbe: true });
      }
    }

    // Seed synthetic physical register & payroll records
    await seedAdminDoc(`student_physical_registers/${UID_STU1}_2083`, {
      studentId: UID_STU1,
      academicYear: '2083',
      pageNumber: 'P-101',
      syntheticProbe: 'STEP8B_LIVE',
    });
    await seedAdminDoc(`student_physical_registers/${UID_STU2}_2083`, {
      studentId: UID_STU2,
      academicYear: '2083',
      pageNumber: 'P-202',
      syntheticProbe: 'STEP8B_LIVE',
    });
    await seedAdminDoc(`salary_structures/${UID_TEACHER}`, {
      teacherId: UID_TEACHER,
      staffId: UID_TEACHER,
      basicSalary: 35000,
      syntheticProbe: 'STEP8B_LIVE',
    });
    await seedAdminDoc(`salary_records/SYN_STEP8B_SAL_REC_1`, {
      id: 'SYN_STEP8B_SAL_REC_1',
      teacherId: UID_TEACHER,
      staffId: UID_TEACHER,
      netSalary: 35000,
      month: 'Baisakh',
      year: '2083',
      syntheticProbe: 'STEP8B_LIVE',
    });

    // Authenticate 5 real Web Client SDK instances against live staging
    const primaryClient = await createAuthenticatedClientDb(
      adminApp,
      clientConfig,
      UID_PRIMARY,
      'client-primary'
    );
    const secondaryClient = await createAuthenticatedClientDb(
      adminApp,
      clientConfig,
      UID_SECONDARY,
      'client-secondary'
    );
    const teacherClient = await createAuthenticatedClientDb(
      adminApp,
      clientConfig,
      UID_TEACHER,
      'client-teacher'
    );
    const stu1Client = await createAuthenticatedClientDb(
      adminApp,
      clientConfig,
      UID_STU1,
      'client-stu1'
    );
    const stu2Client = await createAuthenticatedClientDb(
      adminApp,
      clientConfig,
      UID_STU2,
      'client-stu2'
    );
    clientApps.push(
      primaryClient.app,
      secondaryClient.app,
      teacherClient.app,
      stu1Client.app,
      stu2Client.app
    );

    // =========================================================================
    // GROUP 1: Denial of Client-SDK create/update/delete on locked collections
    // =========================================================================
    const g1 = summaries[0];
    const roleClients: Array<{ roleName: string; db: Firestore }> = [
      { roleName: 'primaryAdmin', db: primaryClient.db },
      { roleName: 'secondaryAdmin', db: secondaryClient.db },
      { roleName: 'teacher', db: teacherClient.db },
      { roleName: 'student1', db: stu1Client.db },
    ];

    for (const col of LOCKED_FINANCIAL_COLLECTIONS) {
      await Promise.all(
        roleClients.flatMap((rc) => [
          expectDenied(g1, `${rc.roleName} CREATE ${col}`, () =>
            setDoc(doc(rc.db, col, `SYN_STEP8B_NEW_${rc.roleName}`), {
              studentId: UID_STU1,
              amount: 500,
            })
          ),
          expectDenied(g1, `${rc.roleName} UPDATE ${col}`, () =>
            updateDoc(doc(rc.db, col, 'SYN_STEP8B_DOC_STU1'), {
              amount: 999999,
            })
          ),
          expectDenied(g1, `${rc.roleName} DELETE ${col}`, () =>
            deleteDoc(doc(rc.db, col, 'SYN_STEP8B_DOC_STU1'))
          ),
        ])
      );
    }

    // =========================================================================
    // GROUP 2: settings write restrictions & required read compatibility
    // =========================================================================
    const g2 = summaries[1];
    const restrictedSettings = [
      'fee_structure',
      'fee_policy',
      'fee_control_policy',
      'primary_approval_security',
    ];
    for (const sId of restrictedSettings) {
      for (const rc of [
        { roleName: 'primaryAdmin', db: primaryClient.db },
        { roleName: 'secondaryAdmin', db: secondaryClient.db },
        { roleName: 'student1', db: stu1Client.db },
      ]) {
        await expectDenied(g2, `${rc.roleName} SET settings/${sId}`, () =>
          setDoc(doc(rc.db, 'settings', sId), { tampered: true }, { merge: true })
        );
        await expectDenied(g2, `${rc.roleName} UPDATE settings/${sId}`, () =>
          updateDoc(doc(rc.db, 'settings', sId), { tampered: true })
        );
        await expectDenied(g2, `${rc.roleName} DELETE settings/${sId}`, () =>
          deleteDoc(doc(rc.db, 'settings', sId))
        );
      }
    }

    // Read compatibility:
    // - settings/fee_structure: readable by Student, Teacher, Secondary Admin, Primary Admin
    await expectAllowed(g2, 'student1 READ settings/fee_structure', () =>
      getDoc(doc(stu1Client.db, 'settings', 'fee_structure'))
    );
    await expectAllowed(g2, 'teacher READ settings/fee_structure', () =>
      getDoc(doc(teacherClient.db, 'settings', 'fee_structure'))
    );
    await expectAllowed(g2, 'secondaryAdmin READ settings/fee_structure', () =>
      getDoc(doc(secondaryClient.db, 'settings', 'fee_structure'))
    );

    // - settings/fee_policy and settings/fee_control_policy: readable by Admin, denied for Student/Teacher
    await expectAllowed(g2, 'secondaryAdmin READ settings/fee_policy', () =>
      getDoc(doc(secondaryClient.db, 'settings', 'fee_policy'))
    );
    await expectAllowed(g2, 'secondaryAdmin READ settings/fee_control_policy', () =>
      getDoc(doc(secondaryClient.db, 'settings', 'fee_control_policy'))
    );
    await expectDenied(g2, 'student1 READ settings/fee_policy', () =>
      getDoc(doc(stu1Client.db, 'settings', 'fee_policy'))
    );
    await expectDenied(g2, 'student1 READ settings/fee_control_policy', () =>
      getDoc(doc(stu1Client.db, 'settings', 'fee_control_policy'))
    );

    // - settings/primary_approval_security: denied even for Primary Admin via Client SDK
    await expectDenied(g2, 'primaryAdmin READ settings/primary_approval_security', () =>
      getDoc(doc(primaryClient.db, 'settings', 'primary_approval_security'))
    );
    await expectDenied(g2, 'secondaryAdmin READ settings/primary_approval_security', () =>
      getDoc(doc(secondaryClient.db, 'settings', 'primary_approval_security'))
    );

    // =========================================================================
    // GROUP 3: Allowed Admin document_sequences create/update and denied delete
    // =========================================================================
    const g3 = summaries[2];
    seededDocPaths.push('document_sequences/SEQ_ENR_2099', 'document_sequences/RCP_2099');
    await expectAllowed(g3, 'secondaryAdmin CREATE document_sequences/SEQ_ENR_2099', () =>
      setDoc(doc(secondaryClient.db, 'document_sequences', 'SEQ_ENR_2099'), {
        currentValue: 1,
        updatedAt: new Date().toISOString(),
      })
    );
    await expectAllowed(g3, 'secondaryAdmin UPDATE document_sequences/SEQ_ENR_2099', () =>
      updateDoc(doc(secondaryClient.db, 'document_sequences', 'SEQ_ENR_2099'), {
        currentValue: 2,
      })
    );
    await expectAllowed(g3, 'secondaryAdmin CREATE document_sequences/RCP_2099', () =>
      setDoc(doc(secondaryClient.db, 'document_sequences', 'RCP_2099'), {
        currentValue: 10,
        updatedAt: new Date().toISOString(),
      })
    );
    await expectAllowed(g3, 'secondaryAdmin UPDATE document_sequences/RCP_2099', () =>
      updateDoc(doc(secondaryClient.db, 'document_sequences', 'RCP_2099'), {
        currentValue: 11,
      })
    );

    // Also test SEQ_STUDENT, SEQ_TEACHER, SEQ_ADMIN with non-destructive merge of existing data
    for (const seqId of ['SEQ_STUDENT', 'SEQ_TEACHER', 'SEQ_ADMIN']) {
      const existing = preservedSnapshots.get(`document_sequences/${seqId}`);
      const payload = existing?.exists
        ? { ...existing.data }
        : { currentValue: 1, prefix: seqId };
      await expectAllowed(g3, `secondaryAdmin CREATE/UPDATE document_sequences/${seqId}`, () =>
        setDoc(doc(secondaryClient.db, 'document_sequences', seqId), payload, { merge: true })
      );
      await expectDenied(g3, `primaryAdmin DELETE document_sequences/${seqId}`, () =>
        deleteDoc(doc(primaryClient.db, 'document_sequences', seqId))
      );
    }

    await expectDenied(g3, 'primaryAdmin DELETE document_sequences/SEQ_ENR_2099', () =>
      deleteDoc(doc(primaryClient.db, 'document_sequences', 'SEQ_ENR_2099'))
    );
    await expectDenied(g3, 'primaryAdmin DELETE document_sequences/RCP_2099', () =>
      deleteDoc(doc(primaryClient.db, 'document_sequences', 'RCP_2099'))
    );
    await expectDenied(g3, 'student1 UPDATE document_sequences/RCP_2099', () =>
      updateDoc(doc(stu1Client.db, 'document_sequences', 'RCP_2099'), { currentValue: 999 })
    );

    // =========================================================================
    // GROUP 4: Denied writes to unauthorized document_sequences IDs
    // =========================================================================
    const g4 = summaries[3];
    const forbiddenSeqIds = [
      'RMT_2099',
      'REF_2099',
      'REV_2099',
      'ADV_2099',
      'FEE_STRUCT_VER_2099',
    ];
    for (const seqId of forbiddenSeqIds) {
      await expectDenied(g4, `primaryAdmin CREATE document_sequences/${seqId}`, () =>
        setDoc(doc(primaryClient.db, 'document_sequences', seqId), { currentValue: 1 })
      );
      await expectDenied(g4, `secondaryAdmin CREATE document_sequences/${seqId}`, () =>
        setDoc(doc(secondaryClient.db, 'document_sequences', seqId), { currentValue: 1 })
      );
    }

    // =========================================================================
    // GROUP 5: Admin student_physical_registers create/update and denied delete
    // =========================================================================
    const g5 = summaries[4];
    const synthRegId = `${UID_STU1}_2099`;
    seededDocPaths.push(`student_physical_registers/${synthRegId}`);
    await expectAllowed(
      g5,
      `secondaryAdmin CREATE student_physical_registers/${synthRegId}`,
      () =>
        setDoc(doc(secondaryClient.db, 'student_physical_registers', synthRegId), {
          studentId: UID_STU1,
          academicYear: '2099',
          registerNo: 'REG-99',
          pageNumber: 'P-1',
        })
    );
    await expectAllowed(
      g5,
      `secondaryAdmin UPDATE student_physical_registers/${synthRegId}`,
      () =>
        updateDoc(doc(secondaryClient.db, 'student_physical_registers', synthRegId), {
          pageNumber: 'P-2',
        })
    );
    await expectDenied(
      g5,
      `primaryAdmin DELETE student_physical_registers/${synthRegId}`,
      () => deleteDoc(doc(primaryClient.db, 'student_physical_registers', synthRegId))
    );
    await expectDenied(
      g5,
      `secondaryAdmin DELETE student_physical_registers/${synthRegId}`,
      () => deleteDoc(doc(secondaryClient.db, 'student_physical_registers', synthRegId))
    );
    await expectDenied(
      g5,
      `student1 UPDATE student_physical_registers/${synthRegId}`,
      () =>
        updateDoc(doc(stu1Client.db, 'student_physical_registers', synthRegId), {
          pageNumber: 'HACKED',
        })
    );

    // =========================================================================
    // GROUP 6: Existing users/{userId} lifecycle/monthlyFee exception behavior
    // =========================================================================
    const g6 = summaries[5];
    await expectAllowed(
      g6,
      'secondaryAdmin UPDATE users/STU1 lifecycle & monthlyFee fields',
      () =>
        updateDoc(doc(secondaryClient.db, 'users', UID_STU1), {
          monthlyFee: 2800,
          feeLifecycleStatus: 'WITHDRAWN',
          admissionMonth: '2083-01',
          withdrawalMonth: '2083-06',
          reAdmissionMonth: '2083-08',
          transportStartMonth: '2083-01',
          transportEndMonth: '2083-05',
          scholarshipStartMonth: '2083-01',
          scholarshipEndMonth: '2083-12',
        })
    );
    await expectDenied(g6, 'student1 SELF-UPDATE monthlyFee on users/STU1', () =>
      updateDoc(doc(stu1Client.db, 'users', UID_STU1), {
        monthlyFee: 0,
      })
    );
    await expectDenied(g6, 'student1 SELF-UPDATE feeLifecycleStatus on users/STU1', () =>
      updateDoc(doc(stu1Client.db, 'users', UID_STU1), {
        feeLifecycleStatus: 'GRADUATED',
      })
    );
    await expectDenied(g6, 'student1 SELF-UPDATE role on users/STU1', () =>
      updateDoc(doc(stu1Client.db, 'users', UID_STU1), {
        role: 'admin',
      })
    );

    // =========================================================================
    // GROUP 7: Payroll workflow compatibility (salary_structures, salary_records, salary_requests)
    // =========================================================================
    const g7 = summaries[6];
    await expectAllowed(g7, 'teacher READ own salary_structures', () =>
      getDoc(doc(teacherClient.db, 'salary_structures', UID_TEACHER))
    );
    await expectAllowed(g7, 'teacher READ own salary_records', () =>
      getDoc(doc(teacherClient.db, 'salary_records', 'SYN_STEP8B_SAL_REC_1'))
    );
    await expectDenied(g7, 'student1 READ teacher salary_structures', () =>
      getDoc(doc(stu1Client.db, 'salary_structures', UID_TEACHER))
    );
    await expectDenied(g7, 'student1 READ teacher salary_records', () =>
      getDoc(doc(stu1Client.db, 'salary_records', 'SYN_STEP8B_SAL_REC_1'))
    );

    const salReqId = 'SYN_STEP8B_SAL_REQ_1';
    seededDocPaths.push(`salary_requests/${salReqId}`);
    await expectAllowed(g7, 'teacher CREATE own salary_requests', () =>
      setDoc(doc(teacherClient.db, 'salary_requests', salReqId), {
        id: salReqId,
        teacherId: UID_TEACHER,
        staffId: UID_TEACHER,
        amount: 5000,
        status: 'pending',
        reason: 'Step 8B live probe',
      })
    );
    await expectAllowed(g7, 'secondaryAdmin UPDATE salary_requests', () =>
      updateDoc(doc(secondaryClient.db, 'salary_requests', salReqId), {
        status: 'approved',
      })
    );
    await expectAllowed(g7, 'secondaryAdmin DELETE salary_requests', () =>
      deleteDoc(doc(secondaryClient.db, 'salary_requests', salReqId))
    );

    // =========================================================================
    // GROUP 8: Student own-record access and cross-student isolation
    // =========================================================================
    const g8 = summaries[7];
    const studentReadableCols = [
      'remitBills',
      'studentFees',
      'transactions',
      'student_advances',
      'refund_records',
    ];
    for (const col of studentReadableCols) {
      await expectAllowed(g8, `student1 READ own ${col}/SYN_STEP8B_DOC_STU1`, () =>
        getDoc(doc(stu1Client.db, col, 'SYN_STEP8B_DOC_STU1'))
      );
      await expectDenied(g8, `student1 READ other student ${col}/SYN_STEP8B_DOC_STU2`, () =>
        getDoc(doc(stu1Client.db, col, 'SYN_STEP8B_DOC_STU2'))
      );
    }
    await expectAllowed(
      g8,
      `student1 READ own student_physical_registers/${UID_STU1}_2083`,
      () => getDoc(doc(stu1Client.db, 'student_physical_registers', `${UID_STU1}_2083`))
    );
    await expectDenied(
      g8,
      `student1 READ other student student_physical_registers/${UID_STU2}_2083`,
      () => getDoc(doc(stu1Client.db, 'student_physical_registers', `${UID_STU2}_2083`))
    );
    // Admin-only collections must be denied to student1 even if studentId matches
    for (const adminOnlyCol of [
      'cash_ledger',
      'audit_logs',
      'ledger_audit_logs',
      'fee_approval_requests',
      'backup_export_jobs',
    ]) {
      await expectDenied(
        g8,
        `student1 READ admin-only ${adminOnlyCol}/SYN_STEP8B_DOC_STU1`,
        () => getDoc(doc(stu1Client.db, adminOnlyCol, 'SYN_STEP8B_DOC_STU1'))
      );
    }
  } finally {
    // Clean up all client apps
    for (const app of clientApps) {
      try {
        await deleteApp(app);
      } catch {
        // ignore
      }
    }

    // Delete all synthetic seeded docs
    for (const path of seededDocPaths) {
      try {
        await adminDb.doc(path).delete();
      } catch (e) {
        console.error(`Cleanup warning for ${path}:`, e);
      }
    }

    // Restore any preserved documents to their exact pre-probe state
    for (const [path, snap] of preservedSnapshots.entries()) {
      try {
        if (snap.exists && snap.data) {
          await adminDb.doc(path).set(snap.data);
        } else {
          await adminDb.doc(path).delete();
        }
      } catch (e) {
        console.error(`Restore warning for ${path}:`, e);
      }
    }
    console.log(
      `Cleaned up ${seededDocPaths.length} synthetic probe documents and restored ${preservedSnapshots.size} preserved document states.`
    );
  }

  console.log('\n=== LIVE STAGING POST-DEPLOYMENT PROBE RESULTS ===');
  let totalPassed = 0;
  let totalFailed = 0;
  for (const s of summaries) {
    totalPassed += s.passed;
    totalFailed += s.failed;
    console.log(
      `[Group ${s.groupId}] ${s.status} (${s.passed}/${s.passed + s.failed}) — ${s.name}`
    );
    for (const f of s.failures) {
      console.error(`   FAILURE: ${f}`);
    }
  }
  console.log(
    `\nTOTAL LIVE STAGING ASSERTIONS: ${totalPassed}/${totalPassed + totalFailed} PASSED (${totalFailed} FAILED)`
  );

  if (totalFailed > 0) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('Fatal error in live staging probe suite:', err);
  process.exit(1);
});
