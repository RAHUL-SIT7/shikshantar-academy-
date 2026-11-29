/**
 * PHASE 3 VERIFICATION SUITE 1:
 * - Isolated Emulator Seeding (Synthetic Test Fixtures ONLY)
 * - Stage 4: Role-Based Security Testing (Live Express APIs + Live Firestore Emulator Rules)
 * - Stage 6: Complete Result Workflow (DRAFT -> SUBMITTED -> CORRECTION_REQUESTED -> RESUBMITTED -> APPROVED -> PUBLISHED -> UNPUBLISH -> REPUBLISH)
 */

process.env.USE_FIREBASE_EMULATOR = 'true';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8085';
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9098';
process.env.GCLOUD_PROJECT = 'demo-shikshantar-test';

import fs from 'fs';
import path from 'path';
import admin from 'firebase-admin';
import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, updateDoc, collection } from 'firebase/firestore';

const BASE_URL = 'http://127.0.0.1:4174';
const PROJECT_ID = 'demo-shikshantar-test';
const EVIDENCE_DIR = process.env.PHASE3_EVIDENCE_DIR
  ? path.resolve(process.cwd(), process.env.PHASE3_EVIDENCE_DIR)
  : path.resolve(process.cwd(), 'tests/phase3_evidence');
fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

if (!admin.apps.length) {
  admin.initializeApp({ projectId: PROJECT_ID });
}
const adminDb = admin.firestore();
const adminAuth = admin.auth();

const clientApp = initializeApp({
  apiKey: 'demo-api-key-emulator-only',
  authDomain: 'localhost',
  projectId: PROJECT_ID
}, 'phase3-client-rules');
const clientAuth = getAuth(clientApp);
connectAuthEmulator(clientAuth, 'http://127.0.0.1:9098', { disableWarnings: true });
const clientDb = getFirestore(clientApp);
connectFirestoreEmulator(clientDb, '127.0.0.1', 8085);

interface CheckResult {
  stage: string;
  id: string;
  description: string;
  passed: boolean;
  detail: string;
}

const checks: CheckResult[] = [];
function assertCheck(stage: string, id: string, description: string, condition: boolean, detail: string) {
  checks.push({ stage, id, description, passed: condition, detail });
  const badge = condition ? 'PASS' : 'FAIL';
  console.log(`[${badge}] [${stage}] ${id}: ${description} — ${detail}`);
}

const TEST_PASSWORD = 'Phase3_E2E_Test#2083!';

async function clearEmulators() {
  const fsRes = await fetch(`http://127.0.0.1:8085/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, {
    method: 'DELETE'
  });
  const authRes = await fetch(`http://127.0.0.1:9098/emulator/v1/projects/${PROJECT_ID}/accounts`, {
    method: 'DELETE'
  });
  assertCheck(
    'STAGE-1',
    'S1-EMULATOR-RESET',
    'Reset isolated Firestore & Auth Emulators cleanly',
    fsRes.ok && authRes.ok,
    `firestore=${fsRes.status}, auth=${authRes.status}, project=${PROJECT_ID}`
  );
}

async function createPersona(email: string, profile: Record<string, any>) {
  const userRec = await adminAuth.createUser({
    email,
    password: TEST_PASSWORD,
    displayName: profile.fullName || profile.name,
    emailVerified: true
  });
  await adminAuth.setCustomUserClaims(userRec.uid, {
    role: profile.role,
    adminTier: profile.adminTier || '',
    email_verified: true
  });
  const docData = {
    ...profile,
    uid: userRec.uid,
    email,
    active: true,
    status: 'approved',
    emailVerified: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  await adminDb.collection('users').doc(userRec.uid).set(docData);
  return { uid: userRec.uid, email, profile: docData };
}

async function signInAndGetToken(email: string): Promise<{ uid: string; token: string }> {
  await signOut(clientAuth).catch(() => {});
  const cred = await signInWithEmailAndPassword(clientAuth, email, TEST_PASSWORD);
  const token = await cred.user.getIdToken(true);
  return { uid: cred.user.uid, token };
}

async function apiCall(endpoint: string, method: 'GET' | 'POST', token?: string, body?: any) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data };
}

async function main() {
  console.log('=== PHASE 3: ISOLATED EMULATOR SEED + STAGE 4 (RBAC/RULES) + STAGE 6 (WORKFLOW) ===');
  await clearEmulators();

  // 1. Provision isolated synthetic test accounts
  const adminPersona = await createPersona('admin.e2e@shikshantar.edu.np', {
    role: 'admin',
    adminTier: 'primary',
    fullName: 'E2E Primary Admin',
    username: 'admin.e2e'
  });

  const classTeacherPersona = await createPersona('classteacher.e2e@shikshantar.edu.np', {
    role: 'teacher',
    fullName: 'E2E Class Teacher (10-A)',
    username: 'classteacher.e2e',
    primaryClassTeacher: '10',
    primaryClassTeacherSection: 'A',
    primaryClassTeacherYear: '2083',
    class: '10',
    section: 'A',
    assignedClasses: ['10'],
    assignedSubjects: ['Science'],
    assignmentKeys: ['10_Science_A_2083'],
    teachingAssignments: [
      { class: '10', section: 'A', subject: 'Science', subjectKey: 'Science', academicYear: '2083' }
    ]
  });

  const subjectTeacherPersona = await createPersona('subjectteacher.e2e@shikshantar.edu.np', {
    role: 'teacher',
    fullName: 'E2E Math Subject Teacher',
    username: 'subjectteacher.e2e',
    primaryClassTeacher: '',
    assignedClasses: ['10'],
    assignedSubjects: ['Mathematics'],
    assignmentKeys: ['10_Mathematics_A_2083'],
    teachingAssignments: [
      { class: '10', section: 'A', subject: 'Mathematics', subjectKey: 'Mathematics', academicYear: '2083' }
    ]
  });

  const student1Persona = await createPersona('student1.e2e@shikshantar.edu.np', {
    role: 'student',
    fullName: 'Aarav Test Sharma',
    name: 'Aarav Test Sharma',
    username: 'student1.e2e',
    studentId: 'E2E-2083-10A01',
    permanentStudentId: 'E2E-2083-10A01',
    registrationNo: 'REG-2083-E2E-001',
    class: '10',
    section: 'A',
    rollNo: '1',
    academicYear: '2083',
    academicYearId: '2083',
    guardianName: 'Ramesh Test Sharma',
    guardianEmail: 'guardian.e2e.noop@shikshantar.edu.np'
  });

  const student2Persona = await createPersona('student2.e2e@shikshantar.edu.np', {
    role: 'student',
    fullName: 'Bina Test Adhikari',
    name: 'Bina Test Adhikari',
    username: 'student2.e2e',
    studentId: 'E2E-2083-10A02',
    permanentStudentId: 'E2E-2083-10A02',
    registrationNo: 'REG-2083-E2E-002',
    class: '10',
    section: 'A',
    rollNo: '2',
    academicYear: '2083',
    academicYearId: '2083',
    guardianName: 'Sita Test Adhikari',
    guardianEmail: 'guardian2.e2e.noop@shikshantar.edu.np'
  });

  // Seed students collection + enrollments + academic year + global settings + rich custom result template
  await adminDb.collection('academic_years').doc('2083').set({
    id: '2083',
    name: '2083 BS',
    bsYear: 2083,
    status: 'ACTIVE',
    isCurrent: true,
    createdAt: new Date().toISOString()
  });

  await adminDb.collection('settings').doc('global').set({
    themeKey: 'shikshantar_elite',
    schoolName: 'SHIKSHANTAR ACADEMY',
    activeAcademicYear: '2083',
    updatedAt: new Date().toISOString()
  });

  // Seed rich custom Result Template matching exact ResultTemplateConfig schema for Stage 5 PDF visual verification
  const customActiveTemplate = {
    id: 'e2e-custom-template-v2',
    versionName: 'E2E Custom Official Marksheet',
    versionNumber: 2,
    isActive: true,
    updatedAt: new Date().toISOString(),
    updatedBy: 'E2E Primary Admin',
    schoolName: 'SHIKSHANTAR ACADEMY',
    schoolAddress: 'Bastipur, Karjanha-05, Siraha, Nepal',
    schoolMotto: 'Knowledge, Discipline & Integrity (E2E Custom)',
    schoolLogoUrl: '/logo.png',
    headerLogoSize: 88,
    headerLogoAlign: 'left' as const,
    watermark: {
      enabled: true,
      logoUrl: '/logo.png',
      opacity: 0.14,
      size: 380,
      positionX: 52,
      positionY: 54
    },
    typography: {
      primaryFont: 'serif',
      headerFont: 'serif',
      accentColor: '#C59B27',
      primaryColor: '#0A3D62',
      borderColor: '#0A3D62',
      pinkHeaderBg: '#f0a4c2'
    },
    layoutElements: [
      { id: 'el-header', type: 'header', label: 'School Branding & Badge Header', visible: true },
      { id: 'el-exam-heading', type: 'exam_heading', label: 'Examination Name Heading Box', visible: true },
      { id: 'el-student-info', type: 'student_info', label: 'Student Identity Box (Name, Reg, Roll, ID)', visible: true },
      { id: 'el-subject-table', type: 'subject_table', label: 'Subject Marks Table (Pink Header)', visible: true },
      { id: 'el-summary-cards', type: 'summary_cards', label: '4 Performance Summary Cards', visible: true },
      { id: 'el-lower-section', type: 'lower_section', label: 'Traits & Behavioral + Performance Grade Table', visible: true },
      { id: 'el-footer-signatures', type: 'footer', label: 'Signatures & Date Strip', visible: true },
      {
        id: 'el-custom-text-1',
        type: 'text',
        label: 'CDC Accreditation Note',
        content: 'CDC NEPAL STANDARDIZED EVALUATION — 2083 BS',
        fontSize: 10,
        fontWeight: 'bold',
        textAlign: 'center',
        color: '#0A3D62',
        x: 105,
        y: 282,
        visible: true
      },
      {
        id: 'el-custom-field-1',
        type: 'field',
        label: 'Custom Reg Token',
        fieldToken: 'Reg Ref: {registrationNo}',
        fontSize: 9,
        fontWeight: 'bold',
        textAlign: 'right',
        color: '#1E293B',
        x: 190,
        y: 17.5,
        visible: true
      },
      {
        id: 'el-custom-divider-1',
        type: 'divider',
        label: 'Gold Accent Divider',
        color: '#C59B27',
        x: 20,
        y: 266.5,
        width: 170,
        visible: true
      }
    ]
  };

  await adminDb.collection('settings').doc('result_template').set(customActiveTemplate);

  for (const stu of [student1Persona, student2Persona]) {
    await adminDb.collection('students').doc(stu.uid).set({
      uid: stu.uid,
      id: stu.uid,
      studentUid: stu.uid,
      studentId: stu.profile.studentId,
      permanentStudentId: stu.profile.permanentStudentId,
      registrationNo: stu.profile.registrationNo,
      fullName: stu.profile.fullName,
      name: stu.profile.fullName,
      email: stu.email,
      class: '10',
      section: 'A',
      rollNo: stu.profile.rollNo,
      academicYear: '2083',
      academicYearId: '2083',
      guardianName: stu.profile.guardianName,
      guardianEmail: stu.profile.guardianEmail,
      status: 'ACTIVE',
      active: true,
      createdAt: new Date().toISOString()
    });
    await adminDb.collection('student_enrollments').doc(`2083_${stu.uid}`).set({
      studentId: stu.uid,
      studentUid: stu.uid,
      permanentStudentId: stu.profile.permanentStudentId,
      registrationNo: stu.profile.registrationNo,
      fullName: stu.profile.fullName,
      class: '10',
      section: 'A',
      rollNo: stu.profile.rollNo,
      academicYear: '2083',
      academicYearId: '2083',
      status: 'ACTIVE',
      active: true
    });
  }

  // Seed Historical Published Exam Snapshot (First Terminal Examination 2083) with distinct historical templateSnapshot + authorized rank #1
  const historicalExamId = 'first_terminal_examination_10_a_2083';
  const historicalTemplateSnapshot = {
    ...customActiveTemplate,
    id: 'historical-snapshot-v1',
    versionName: 'Historical First Terminal 2083 Template',
    schoolName: 'SHIKSHANTAR ACADEMY (HISTORICAL ARCHIVE)',
    schoolMotto: 'Frozen Historical Motto — First Terminal 2083',
    headerLogoAlign: 'center' as const,
    typography: {
      ...customActiveTemplate.typography,
      primaryFont: 'sans-serif',
      primaryColor: '#1E3A8A',
      borderColor: '#1E3A8A',
      pinkHeaderBg: '#dbeafe'
    }
  };

  await adminDb.collection('exams').doc(historicalExamId).set({
    id: historicalExamId,
    examId: historicalExamId,
    name: 'First Terminal Examination',
    examType: 'First Terminal Examination',
    category: 'TERMINAL',
    terminalExamType: 'FIRST_TERMINAL',
    class: '10',
    section: 'A',
    academicYear: '2083',
    academicYearId: '2083',
    canonicalAcademicYearId: '2083',
    workflowMode: 'CONNECTED',
    status: 'PUBLISHED',
    published: true,
    publishedAt: '2026-06-15T10:00:00.000Z',
    isHistoricalSnapshot: true,
    rankAuthorized: true,
    templateSnapshot: historicalTemplateSnapshot,
    subjects: ['Mathematics', 'Science'],
    subjectConfigs: [
      { subjectName: 'Mathematics', subjectKey: 'Mathematics', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 },
      { subjectName: 'Science', subjectKey: 'Science', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 }
    ],
    subjectStatus: {
      Mathematics: { status: 'APPROVED', enteredCount: 2, totalCount: 2 },
      Science: { status: 'APPROVED', enteredCount: 2, totalCount: 2 }
    }
  });

  // Historical results for Student 1 (PASS, Rank 1 authorized) and Student 2 (NG, GPA null)
  const histRecords = [
    { stu: student1Persona, subj: 'Mathematics', th: 68, pr: 24, total: 92, grade: 'A+', gpa: 4.0, isNg: false },
    { stu: student1Persona, subj: 'Science', th: 64, pr: 23, total: 87, grade: 'A', gpa: 3.6, isNg: false },
    { stu: student2Persona, subj: 'Mathematics', th: 20, pr: 22, total: 42, grade: 'NG', gpa: 0.0, isNg: true },
    { stu: student2Persona, subj: 'Science', th: 66, pr: 24, total: 90, grade: 'A+', gpa: 4.0, isNg: false }
  ];

  for (const r of histRecords) {
    const recId = `${historicalExamId}_${r.stu.uid}_${r.subj}`;
    const payload = {
      id: recId,
      examId: historicalExamId,
      examName: 'First Terminal Examination',
      examType: 'First Terminal Examination',
      studentUid: r.stu.uid,
      studentId: r.stu.profile.studentId,
      permanentStudentId: r.stu.profile.permanentStudentId,
      registrationNo: r.stu.profile.registrationNo,
      studentName: r.stu.profile.fullName,
      rollNo: r.stu.profile.rollNo,
      class: '10',
      section: 'A',
      academicYear: '2083',
      subject: r.subj,
      subjectKey: r.subj,
      thMarks: r.th,
      prMarks: r.pr,
      marks: r.total,
      thFull: 75,
      prFull: 25,
      thPass: 26.25,
      prPass: 8.75,
      fullMarks: 100,
      grade: r.grade,
      gradePoint: r.gpa,
      isNg: r.isNg,
      published: true,
      updatedAt: '2026-06-15T10:00:00.000Z'
    };
    await adminDb.collection('results').doc(recId).set(payload);
    await adminDb.collection('results_secure').doc(r.stu.uid).set({
      studentUid: r.stu.uid,
      studentId: r.stu.profile.studentId,
      class: '10',
      section: 'A',
      academicYear: '2083'
    }, { merge: true });
    await adminDb.collection('results_secure').doc(r.stu.uid).collection('records').doc(recId).set(payload);
  }

  await adminDb.collection('resultSummary').doc(`${historicalExamId}_${student1Persona.uid}`).set({
    examId: historicalExamId,
    examName: 'First Terminal Examination',
    examType: 'First Terminal Examination',
    studentUid: student1Persona.uid,
    studentId: student1Persona.profile.studentId,
    permanentStudentId: student1Persona.profile.permanentStudentId,
    registrationNo: student1Persona.profile.registrationNo,
    studentName: student1Persona.profile.fullName,
    rollNo: '1',
    class: '10',
    section: 'A',
    academicYear: '2083',
    totalMarks: 179,
    totalFullMarks: 200,
    percentage: 89.5,
    gpa: 3.8,
    finalGrade: 'A',
    status: 'PASS',
    overallResultStatus: 'PASS',
    failedSubjects: [],
    rank: 1,
    rankAuthorized: true,
    isHistoricalSnapshot: true,
    templateSnapshot: historicalTemplateSnapshot,
    personalizedRemark: 'Aarav Test Sharma demonstrated outstanding academic mastery in Mathematics and Science.',
    published: true,
    publishedAt: '2026-06-15T10:00:00.000Z'
  });

  await adminDb.collection('resultSummary').doc(`${historicalExamId}_${student2Persona.uid}`).set({
    examId: historicalExamId,
    examName: 'First Terminal Examination',
    examType: 'First Terminal Examination',
    studentUid: student2Persona.uid,
    studentId: student2Persona.profile.studentId,
    permanentStudentId: student2Persona.profile.permanentStudentId,
    registrationNo: student2Persona.profile.registrationNo,
    studentName: student2Persona.profile.fullName,
    rollNo: '2',
    class: '10',
    section: 'A',
    academicYear: '2083',
    totalMarks: 132,
    totalFullMarks: 200,
    percentage: 0,
    gpa: null,
    finalGrade: 'NG',
    status: 'NG',
    overallResultStatus: 'NG',
    failedSubjects: ['Mathematics'],
    rank: null,
    rankAuthorized: false,
    isHistoricalSnapshot: true,
    templateSnapshot: historicalTemplateSnapshot,
    personalizedRemark: 'Bina Test Adhikari requires focused remedial support in Mathematics (Theory).',
    published: true,
    publishedAt: '2026-06-15T10:00:00.000Z'
  });

  // Acquire tokens for all personas
  const adminTok = (await signInAndGetToken(adminPersona.email)).token;
  const classTeacherTok = (await signInAndGetToken(classTeacherPersona.email)).token;
  const subjectTeacherTok = (await signInAndGetToken(subjectTeacherPersona.email)).token;
  const student1Tok = (await signInAndGetToken(student1Persona.email)).token;
  const student2Tok = (await signInAndGetToken(student2Persona.email)).token;

  // =========================================================================
  // STAGE 6 + STAGE 4: COMPLETE WORKFLOW + RBAC SECURITY TESTS
  // =========================================================================
  const initRes = await apiCall('/api/exams/initialize-or-resume', 'POST', adminTok, {
    operationId: `op_init_${Date.now()}`,
    category: 'TERMINAL',
    terminalExamType: 'SECOND_TERMINAL',
    canonicalClassId: '10',
    canonicalSectionId: 'A',
    canonicalAcademicYearId: '2083',
    subjectConfigs: [
      { subjectName: 'Mathematics', subjectKey: 'Mathematics', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 },
      { subjectName: 'Science', subjectKey: 'Science', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 }
    ]
  });
  const wfExamId = initRes.data?.exam?.id || initRes.data?.examId;
  assertCheck(
    'STAGE-6',
    'S6-INIT-EXAM',
    'Admin initializes Second Terminal Examination (Class 10 A, 2083)',
    initRes.ok && Boolean(wfExamId),
    `status=${initRes.status}, examId=${wfExamId}`
  );

  // RBAC: Unauthenticated request rejected (401)
  const unauthRes = await apiCall('/api/results/save-marks', 'POST', undefined, {
    operationId: 'op_unauth_1',
    examId: wfExamId,
    selectedClass: '10',
    selectedSection: 'A',
    selectedAcademicYear: '2083',
    subjectToSave: 'Mathematics',
    students: [{ studentUid: student1Persona.uid, subjectMarksTH: { Mathematics: '60' }, subjectMarksPR: { Mathematics: '20' } }]
  });
  assertCheck(
    'STAGE-4',
    'S4-UNAUTH-API-DENIED',
    'Unauthenticated direct API call to /api/results/save-marks is rejected',
    unauthRes.status === 401,
    `status=${unauthRes.status}, error=${unauthRes.data?.error || ''}`
  );

  // RBAC: Student attempting save-marks rejected (403)
  const stuSaveRes = await apiCall('/api/results/save-marks', 'POST', student1Tok, {
    operationId: `op_stu_save_${Date.now()}`,
    examId: wfExamId,
    selectedClass: '10',
    selectedSection: 'A',
    selectedAcademicYear: '2083',
    subjectToSave: 'Mathematics',
    students: [{ studentUid: student1Persona.uid, subjectMarksTH: { Mathematics: '75' }, subjectMarksPR: { Mathematics: '25' } }]
  });
  assertCheck(
    'STAGE-4',
    'S4-STUDENT-WRITE-DENIED',
    'Student direct API call to /api/results/save-marks is rejected',
    stuSaveRes.status === 403,
    `status=${stuSaveRes.status}, error=${stuSaveRes.data?.error || ''}`
  );

  // RBAC: Subject Teacher (Math only) attempting Science save-marks rejected (403)
  const subjWrongRes = await apiCall('/api/results/save-marks', 'POST', subjectTeacherTok, {
    operationId: `op_st_wrong_${Date.now()}`,
    examId: wfExamId,
    selectedClass: '10',
    selectedSection: 'A',
    selectedAcademicYear: '2083',
    subjectToSave: 'Science',
    subjectKey: 'Science',
    students: [
      { studentUid: student1Persona.uid, subjectMarksTH: { Science: '60' }, subjectMarksPR: { Science: '20' } }
    ]
  });
  assertCheck(
    'STAGE-4',
    'S4-SUBJECT-TEACHER-UNASSIGNED-DENIED',
    'Subject Teacher (Mathematics) blocked from saving unassigned subject (Science)',
    subjWrongRes.status === 403,
    `status=${subjWrongRes.status}, error=${subjWrongRes.data?.error || ''}`
  );

  // RBAC: Class Teacher attempting unassigned Class 9 rejected (403)
  const ctWrongClassRes = await apiCall('/api/results/save-marks', 'POST', classTeacherTok, {
    operationId: `op_ct_wrong_${Date.now()}`,
    examId: 'second_terminal_examination_9_a_2083',
    selectedClass: '9',
    selectedSection: 'A',
    selectedAcademicYear: '2083',
    subjectToSave: 'Science',
    subjectKey: 'Science',
    students: [
      { studentUid: student1Persona.uid, subjectMarksTH: { Science: '60' }, subjectMarksPR: { Science: '20' } }
    ]
  });
  assertCheck(
    'STAGE-4',
    'S4-CLASS-TEACHER-UNASSIGNED-CLASS-DENIED',
    'Class Teacher (10-A) blocked from saving marks for unassigned Class 9',
    ctWrongClassRes.status === 403,
    `status=${ctWrongClassRes.status}, error=${ctWrongClassRes.data?.error || ''}`
  );

  // Authorized Subject Teacher saves Mathematics DRAFT (Student 1 PASS, Student 2 NG in TH: 20/75 < 35%)
  const mathSaveRes = await apiCall('/api/results/save-marks', 'POST', subjectTeacherTok, {
    operationId: `op_math_save_${Date.now()}`,
    examId: wfExamId,
    examType: 'Second Terminal Examination',
    category: 'TERMINAL',
    selectedClass: '10',
    selectedSection: 'A',
    selectedAcademicYear: '2083',
    subjectToSave: 'Mathematics',
    subjectKey: 'Mathematics',
    workflowMode: 'CONNECTED',
    totalEligibleCount: 2,
    students: [
      {
        studentUid: student1Persona.uid,
        studentId: student1Persona.profile.studentId,
        name: student1Persona.profile.fullName,
        rollNo: '1',
        subjectMarksTH: { Mathematics: '65' },
        subjectMarksPR: { Mathematics: '22' }
      },
      {
        studentUid: student2Persona.uid,
        studentId: student2Persona.profile.studentId,
        name: student2Persona.profile.fullName,
        rollNo: '2',
        subjectMarksTH: { Mathematics: '20' },
        subjectMarksPR: { Mathematics: '24' }
      }
    ]
  });
  assertCheck(
    'STAGE-6',
    'S6-MATH-DRAFT-SAVE',
    'Subject Teacher saves Mathematics DRAFT marks (Student 1 pass, Student 2 TH=20/75 NG)',
    mathSaveRes.ok,
    `status=${mathSaveRes.status}, saved=${mathSaveRes.data?.savedCount ?? 'n/a'}, error=${mathSaveRes.data?.error || ''}`
  );

  // Authorized Class Teacher saves Science DRAFT (both pass, Student 2 gets 94/100 to prove NG rule overrides high aggregate!)
  const sciSaveRes = await apiCall('/api/results/save-marks', 'POST', classTeacherTok, {
    operationId: `op_sci_save_${Date.now()}`,
    examId: wfExamId,
    examType: 'Second Terminal Examination',
    category: 'TERMINAL',
    selectedClass: '10',
    selectedSection: 'A',
    selectedAcademicYear: '2083',
    subjectToSave: 'Science',
    subjectKey: 'Science',
    workflowMode: 'CONNECTED',
    totalEligibleCount: 2,
    students: [
      {
        studentUid: student1Persona.uid,
        studentId: student1Persona.profile.studentId,
        name: student1Persona.profile.fullName,
        rollNo: '1',
        subjectMarksTH: { Science: '62' },
        subjectMarksPR: { Science: '23' }
      },
      {
        studentUid: student2Persona.uid,
        studentId: student2Persona.profile.studentId,
        name: student2Persona.profile.fullName,
        rollNo: '2',
        subjectMarksTH: { Science: '70' },
        subjectMarksPR: { Science: '24' }
      }
    ]
  });
  assertCheck(
    'STAGE-6',
    'S6-SCI-DRAFT-SAVE',
    'Class Teacher saves Science DRAFT marks (Student 2 gets 94/100)',
    sciSaveRes.ok,
    `status=${sciSaveRes.status}, error=${sciSaveRes.data?.error || ''}`
  );

  // FIRESTORE RULES DIRECT CHECKS (while wfExamId is UNPUBLISHED DRAFT and historicalExamId is PUBLISHED)
  await signInAndGetToken(student1Persona.email);
  let s1ReadOwnPub = false;
  try {
    const snap = await getDoc(doc(clientDb, 'resultSummary', `${historicalExamId}_${student1Persona.uid}`));
    s1ReadOwnPub = snap.exists();
  } catch (e) { s1ReadOwnPub = false; }
  assertCheck('STAGE-4', 'S4-RULES-STU-OWN-PUBLISHED', 'Firestore Rules allow Student 1 to read own PUBLISHED summary', s1ReadOwnPub, `allowed=${s1ReadOwnPub}`);

  let s1ReadOwnDraftDenied = false;
  try {
    await getDoc(doc(clientDb, 'results', `${wfExamId}_${student1Persona.uid}_Mathematics`));
  } catch (e: any) {
    s1ReadOwnDraftDenied = String(e?.code || e?.message).includes('permission-denied');
  }
  assertCheck('STAGE-4', 'S4-RULES-STU-UNPUBLISHED-DENIED', 'Firestore Rules block Student 1 from reading own UNPUBLISHED draft marks', s1ReadOwnDraftDenied, `denied=${s1ReadOwnDraftDenied}`);

  let s1ReadOtherStuDenied = false;
  try {
    await getDoc(doc(clientDb, 'resultSummary', `${historicalExamId}_${student2Persona.uid}`));
  } catch (e: any) {
    s1ReadOtherStuDenied = String(e?.code || e?.message).includes('permission-denied');
  }
  assertCheck('STAGE-4', 'S4-RULES-STU-OTHER-STUDENT-DENIED', 'Firestore Rules block Student 1 from reading Student 2 published summary', s1ReadOtherStuDenied, `denied=${s1ReadOtherStuDenied}`);

  let s1ForgeNotifDenied = false;
  try {
    await setDoc(doc(clientDb, 'notifications', 'forged_notif_1'), {
      recipientUid: student1Persona.uid,
      recipientRole: 'student',
      type: 'RESULT_PUBLISHED',
      title: 'Forged',
      message: 'Forged',
      link: '/result',
      eventId: 'forged'
    });
  } catch (e: any) {
    s1ForgeNotifDenied = String(e?.code || e?.message).includes('permission-denied');
  }
  assertCheck('STAGE-4', 'S4-RULES-FORGE-NOTIF-DENIED', 'Firestore Rules block client forging notifications', s1ForgeNotifDenied, `denied=${s1ForgeNotifDenied}`);

  // RBAC: Invalid & forged/expired tokens rejected (401)
  const invalidTokRes = await apiCall('/api/results/save-marks', 'POST', 'invalid.tampered.token', {
    operationId: 'op_inv_tok_1',
    examId: wfExamId,
    selectedClass: '10',
    selectedSection: 'A',
    selectedAcademicYear: '2083',
    subjectToSave: 'Mathematics',
    students: [{ studentUid: student1Persona.uid, subjectMarksTH: { Mathematics: '60' }, subjectMarksPR: { Mathematics: '20' } }]
  });
  assertCheck(
    'STAGE-4',
    'S4-INVALID-TOKEN-DENIED',
    'Malformed/invalid Bearer token on /api/results/save-marks is rejected (401)',
    invalidTokRes.status === 401,
    `status=${invalidTokRes.status}, error=${invalidTokRes.data?.error || ''}`
  );

  const expiredForgedJwt = 'eyJhbGciOiJSUzI1NiIsImtpZCI6ImZha2UifQ.eyJzdWIiOiJmYWtlIiwiZXhwIjoxMDAwMDAwfQ.invalidsig';
  const expiredTokPubRes = await apiCall('/api/results/publish', 'POST', expiredForgedJwt, {
    examId: wfExamId,
    targetClass: '10',
    targetSection: 'A',
    targetAcademicYear: '2083',
    summaryRecords: [{ studentUid: student1Persona.uid }]
  });
  assertCheck(
    'STAGE-4',
    'S4-EXPIRED-FORGED-TOKEN-DENIED',
    'Expired/forged JWT Bearer token on /api/results/publish is rejected (401)',
    expiredTokPubRes.status === 401,
    `status=${expiredTokPubRes.status}, error=${expiredTokPubRes.data?.error || ''}`
  );

  // Direct published record mutation blocked even for Admin via Firestore Rules!
  await signInAndGetToken(adminPersona.email);
  let adminMutatePublishedDenied = false;
  try {
    await updateDoc(doc(clientDb, 'resultSummary', `${historicalExamId}_${student1Persona.uid}`), {
      totalMarks: 200
    });
  } catch (e: any) {
    adminMutatePublishedDenied = String(e?.code || e?.message).includes('permission-denied');
  }
  assertCheck('STAGE-4', 'S4-RULES-PUBLISHED-IMMUTABLE', 'Firestore Rules block direct client update to PUBLISHED resultSummary', adminMutatePublishedDenied, `denied=${adminMutatePublishedDenied}`);

  let adminMutatePublishedResultDocDenied = false;
  try {
    await updateDoc(doc(clientDb, 'results', `${historicalExamId}_${student1Persona.uid}_Mathematics`), {
      thMarks: 75
    });
  } catch (e: any) {
    adminMutatePublishedResultDocDenied = String(e?.code || e?.message).includes('permission-denied');
  }
  assertCheck('STAGE-4', 'S4-RULES-PUBLISHED-RESULTS-DOC-IMMUTABLE', 'Firestore Rules block direct client update to PUBLISHED results doc', adminMutatePublishedResultDocDenied, `denied=${adminMutatePublishedResultDocDenied}`);

  // Direct client modification of audit_logs & ledger_audit_logs blocked even for Admin!
  let adminWriteAuditDenied = false;
  try {
    await setDoc(doc(clientDb, 'audit_logs', 'forged_audit_admin'), {
      action: 'FORGED',
      actorRole: 'admin',
      timestamp: new Date().toISOString()
    });
  } catch (e: any) {
    adminWriteAuditDenied = String(e?.code || e?.message).includes('permission-denied');
  }
  assertCheck('STAGE-4', 'S4-RULES-AUDIT-LOGS-IMMUTABLE-ADMIN', 'Firestore Rules block direct client creation/modification of audit_logs even as Admin', adminWriteAuditDenied, `denied=${adminWriteAuditDenied}`);

  let adminWriteLedgerAuditDenied = false;
  try {
    await setDoc(doc(clientDb, 'ledger_audit_logs', 'forged_ledger_audit_admin'), {
      action: 'FORGED',
      timestamp: new Date().toISOString()
    });
  } catch (e: any) {
    adminWriteLedgerAuditDenied = String(e?.code || e?.message).includes('permission-denied');
  }
  assertCheck('STAGE-4', 'S4-RULES-LEDGER-AUDIT-IMMUTABLE', 'Firestore Rules block direct client creation/modification of ledger_audit_logs', adminWriteLedgerAuditDenied, `denied=${adminWriteLedgerAuditDenied}`);

  // C7: Client-side collection `list` on results/resultSummary MUST fail closed, and authorized Class Teacher `update` on unpublished draft succeeds (<1000 CEL limit)
  const { getDocs } = await import('firebase/firestore');
  await signInAndGetToken(student1Persona.email);
  let stuListResultsDenied = false;
  try {
    await getDocs(collection(clientDb, 'results'));
  } catch (e: any) {
    stuListResultsDenied = String(e?.code || e?.message).includes('permission-denied');
  }
  let stuListSummaryDenied = false;
  try {
    await getDocs(collection(clientDb, 'resultSummary'));
  } catch (e: any) {
    stuListSummaryDenied = String(e?.code || e?.message).includes('permission-denied');
  }
  assertCheck(
    'STAGE-4',
    'S4-C7-RULES-LIST-FAIL-CLOSED',
    'Firestore Rules C7 fail-closed: client list queries on results & resultSummary are denied',
    stuListResultsDenied && stuListSummaryDenied,
    `resultsDenied=${stuListResultsDenied}, summaryDenied=${stuListSummaryDenied}`
  );

  // Subject Teacher direct Firestore write to unassigned Science blocked
  await signInAndGetToken(subjectTeacherPersona.email);
  let stDirectScienceDenied = false;
  try {
    await updateDoc(doc(clientDb, 'results', `${wfExamId}_${student1Persona.uid}_Science`), {
      thMarks: 75
    });
  } catch (e: any) {
    stDirectScienceDenied = String(e?.code || e?.message).includes('permission-denied');
  }
  assertCheck('STAGE-4', 'S4-RULES-ST-DIRECT-UNASSIGNED-DENIED', 'Firestore Rules block Subject Teacher direct write to unassigned Science doc', stDirectScienceDenied, `denied=${stDirectScienceDenied}`);

  // C7: Class Teacher direct Firestore update on unpublished assigned draft evaluates within CEL limits without INVALID_ARGUMENT/overflow
  await signInAndGetToken(classTeacherPersona.email);
  let ctDirectDraftUpdateAllowed = false;
  let ctDirectDraftUpdateErr = '';
  try {
    await updateDoc(doc(clientDb, 'results', `${wfExamId}_${student1Persona.uid}_Science`), {
      updatedAt: new Date().toISOString()
    });
    ctDirectDraftUpdateAllowed = true;
  } catch (e: any) {
    ctDirectDraftUpdateErr = `${e?.code || ''}: ${e?.message || e}`;
  }
  assertCheck(
    'STAGE-4',
    'S4-C7-RULES-DRAFT-UPDATE-CEL-OK',
    'Firestore Rules C7: authorized Class Teacher draft update evaluates cleanly under 1000 CEL expression limit',
    ctDirectDraftUpdateAllowed,
    `allowed=${ctDirectDraftUpdateAllowed}${ctDirectDraftUpdateErr ? `, err=${ctDirectDraftUpdateErr}` : ''}`
  );

  // Invalid workflow transition: Admin cannot approve exam while subjects are DRAFT
  const invalidApprove = await apiCall('/api/results/approve-exam', 'POST', adminTok, {
    examId: wfExamId,
    expectedSubjects: ['Mathematics', 'Science']
  });
  assertCheck(
    'STAGE-6',
    'S6-INVALID-APPROVE-FROM-DRAFT',
    'Invalid transition: Approve Exam rejected while subjects are still DRAFT',
    invalidApprove.status === 400,
    `status=${invalidApprove.status}, error=${invalidApprove.data?.error || ''}`
  );

  // Invalid workflow transition: Admin cannot publish before APPROVED
  const invalidPublish = await apiCall('/api/results/publish', 'POST', adminTok, {
    examId: wfExamId,
    targetClass: '10',
    targetSection: 'A',
    targetAcademicYear: '2083',
    summaryRecords: [{ studentUid: student1Persona.uid, studentId: student1Persona.profile.studentId }]
  });
  assertCheck(
    'STAGE-6',
    'S6-INVALID-PUBLISH-BEFORE-APPROVE',
    'Invalid transition: Publish rejected before exam is APPROVED',
    invalidPublish.status === 400 || invalidPublish.status === 409,
    `status=${invalidPublish.status}, error=${invalidPublish.data?.error || ''}`
  );

  // Submit Mathematics (Subject Teacher: DRAFT -> SUBMITTED)
  const submitMath = await apiCall('/api/results/submit-subject', 'POST', subjectTeacherTok, {
    examId: wfExamId,
    subject: 'Mathematics',
    subjectKey: 'Mathematics',
    selectedClass: '10',
    selectedSection: 'A',
    selectedAcademicYear: '2083',
    eligibleStudentUids: [student1Persona.uid, student2Persona.uid],
    expectedSubjects: ['Mathematics', 'Science']
  });
  assertCheck(
    'STAGE-6',
    'S6-SUBMIT-MATH',
    'Subject Teacher submits Mathematics (DRAFT -> SUBMITTED)',
    submitMath.ok && (submitMath.data?.subjectStatus === 'SUBMITTED' || submitMath.data?.status === 'SUBMITTED'),
    `status=${submitMath.status}, subjectStatus=${submitMath.data?.subjectStatus || submitMath.data?.status}, error=${submitMath.data?.error || ''}`
  );

  // Submit Science (Class Teacher: DRAFT -> SUBMITTED)
  const submitSci = await apiCall('/api/results/submit-subject', 'POST', classTeacherTok, {
    examId: wfExamId,
    subject: 'Science',
    subjectKey: 'Science',
    selectedClass: '10',
    selectedSection: 'A',
    selectedAcademicYear: '2083',
    eligibleStudentUids: [student1Persona.uid, student2Persona.uid],
    expectedSubjects: ['Mathematics', 'Science']
  });
  assertCheck(
    'STAGE-6',
    'S6-SUBMIT-SCI',
    'Class Teacher submits Science (DRAFT -> SUBMITTED)',
    submitSci.ok && (submitSci.data?.subjectStatus === 'SUBMITTED' || submitSci.data?.status === 'SUBMITTED') && submitSci.data?.examStatus === 'READY_FOR_REVIEW',
    `status=${submitSci.status}, subjectStatus=${submitSci.data?.subjectStatus || submitSci.data?.status}, examStatus=${submitSci.data?.examStatus}`
  );

  // RBAC: Class Teacher & Subject Teacher CANNOT approve or publish
  const ctApproveDenied = await apiCall('/api/results/approve-exam', 'POST', classTeacherTok, {
    examId: wfExamId,
    expectedSubjects: ['Mathematics', 'Science']
  });
  assertCheck('STAGE-4', 'S4-CLASS-TEACHER-APPROVE-DENIED', 'Class Teacher blocked from approving exam', ctApproveDenied.status === 403, `status=${ctApproveDenied.status}`);

  const stPublishDenied = await apiCall('/api/results/publish', 'POST', subjectTeacherTok, {
    examId: wfExamId,
    targetClass: '10',
    targetSection: 'A',
    targetAcademicYear: '2083',
    summaryRecords: [{ studentUid: student1Persona.uid }]
  });
  assertCheck('STAGE-4', 'S4-SUBJECT-TEACHER-PUBLISH-DENIED', 'Subject Teacher blocked from publishing exam', stPublishDenied.status === 403, `status=${stPublishDenied.status}`);

  // Admin requests correction on Mathematics (SUBMITTED -> CORRECTION_REQUESTED)
  const reqCorr = await apiCall('/api/results/review-subject', 'POST', adminTok, {
    examId: wfExamId,
    subject: 'Mathematics',
    action: 'REQUEST_CORRECTION',
    note: 'Please re-verify Student 1 theory answer sheet',
    expectedSubjects: ['Mathematics', 'Science']
  });
  assertCheck(
    'STAGE-6',
    'S6-CORRECTION-REQUESTED',
    'Admin requests correction on Mathematics (SUBMITTED -> CORRECTION_REQUESTED)',
    reqCorr.ok && reqCorr.data?.subjectStatus === 'CORRECTION_REQUESTED',
    `status=${reqCorr.status}, subjectStatus=${reqCorr.data?.subjectStatus}, error=${reqCorr.data?.error || ''}`
  );

  // Subject Teacher edits & resubmits Mathematics (CORRECTION_REQUESTED -> RESUBMITTED)
  const mathResave = await apiCall('/api/results/save-marks', 'POST', subjectTeacherTok, {
    operationId: `op_math_resave_${Date.now()}`,
    examId: wfExamId,
    examType: 'Second Terminal Examination',
    category: 'TERMINAL',
    selectedClass: '10',
    selectedSection: 'A',
    selectedAcademicYear: '2083',
    subjectToSave: 'Mathematics',
    subjectKey: 'Mathematics',
    workflowMode: 'CONNECTED',
    totalEligibleCount: 2,
    students: [
      {
        studentUid: student1Persona.uid,
        studentId: student1Persona.profile.studentId,
        name: student1Persona.profile.fullName,
        rollNo: '1',
        subjectMarksTH: { Mathematics: '68' },
        subjectMarksPR: { Mathematics: '23' }
      },
      {
        studentUid: student2Persona.uid,
        studentId: student2Persona.profile.studentId,
        name: student2Persona.profile.fullName,
        rollNo: '2',
        subjectMarksTH: { Mathematics: '20' },
        subjectMarksPR: { Mathematics: '24' }
      }
    ]
  });
  assertCheck('STAGE-6', 'S6-CORRECTION-RESAVE', 'Subject Teacher updates Mathematics after correction request', mathResave.ok, `status=${mathResave.status}`);

  const resubmitMath = await apiCall('/api/results/submit-subject', 'POST', subjectTeacherTok, {
    examId: wfExamId,
    subject: 'Mathematics',
    subjectKey: 'Mathematics',
    selectedClass: '10',
    selectedSection: 'A',
    selectedAcademicYear: '2083',
    eligibleStudentUids: [student1Persona.uid, student2Persona.uid],
    expectedSubjects: ['Mathematics', 'Science']
  });
  assertCheck(
    'STAGE-6',
    'S6-RESUBMIT-MATH',
    'Subject Teacher resubmits Mathematics (CORRECTION_REQUESTED -> RESUBMITTED)',
    resubmitMath.ok && (resubmitMath.data?.subjectStatus === 'RESUBMITTED' || resubmitMath.data?.status === 'RESUBMITTED'),
    `status=${resubmitMath.status}, subjectStatus=${resubmitMath.data?.subjectStatus || resubmitMath.data?.status}`
  );

  // Admin approves both subjects + approves exam
  const approveMath = await apiCall('/api/results/review-subject', 'POST', adminTok, {
    examId: wfExamId,
    subject: 'Mathematics',
    action: 'APPROVE',
    expectedSubjects: ['Mathematics', 'Science']
  });
  const approveSci = await apiCall('/api/results/review-subject', 'POST', adminTok, {
    examId: wfExamId,
    subject: 'Science',
    action: 'APPROVE',
    expectedSubjects: ['Mathematics', 'Science']
  });
  const approveExam = await apiCall('/api/results/approve-exam', 'POST', adminTok, {
    examId: wfExamId,
    expectedSubjects: ['Mathematics', 'Science']
  });
  assertCheck(
    'STAGE-6',
    'S6-ADMIN-APPROVE-EXAM',
    'Admin approves subjects & approves exam (READY_FOR_REVIEW -> APPROVED)',
    approveMath.ok && approveSci.ok && approveExam.ok && approveExam.data?.status === 'APPROVED',
    `math=${approveMath.status}, sci=${approveSci.status}, exam=${approveExam.status} (${approveExam.data?.status}), err=${approveExam.data?.error || ''}`
  );

  // Admin publishes exam (APPROVED -> PUBLISHED)
  const pubPayload = {
    examId: wfExamId,
    targetClass: '10',
    targetSection: 'A',
    targetAcademicYear: '2083',
    summaryRecords: [
      {
        studentUid: student1Persona.uid,
        studentId: student1Persona.profile.studentId,
        permanentStudentId: student1Persona.profile.permanentStudentId,
        registrationNo: student1Persona.profile.registrationNo,
        studentName: student1Persona.profile.fullName,
        rollNo: '1'
      },
      {
        studentUid: student2Persona.uid,
        studentId: student2Persona.profile.studentId,
        permanentStudentId: student2Persona.profile.permanentStudentId,
        registrationNo: student2Persona.profile.registrationNo,
        studentName: student2Persona.profile.fullName,
        rollNo: '2'
      }
    ]
  };
  const publishRes = await apiCall('/api/results/publish', 'POST', adminTok, pubPayload);
  assertCheck(
    'STAGE-6',
    'S6-ADMIN-PUBLISH',
    'Admin publishes approved exam (APPROVED -> PUBLISHED)',
    publishRes.ok,
    `status=${publishRes.status}, error=${publishRes.data?.error || ''}`
  );

  // Verify Firestore Emulator state after publish: Nepal CDC NG rule, null GPA, no new rank, templateSnapshot frozen!
  const s1SumSnap = await adminDb.collection('resultSummary').doc(`${wfExamId}_${student1Persona.uid}`).get();
  const s2SumSnap = await adminDb.collection('resultSummary').doc(`${wfExamId}_${student2Persona.uid}`).get();
  const s1Sum = s1SumSnap.data() || {};
  const s2Sum = s2SumSnap.data() || {};

  assertCheck(
    'STAGE-6',
    'S6-PASS-SUMMARY-VERIFIED',
    'Published PASS student summary has valid GPA, percentage, personalizedRemark, templateSnapshot, and NO new rank',
    s1Sum.published === true &&
      ['PASS', 'PASSED'].includes(String(s1Sum.status || s1Sum.overallResultStatus || s1Sum.overallStatus)) &&
      typeof s1Sum.gpa === 'number' && s1Sum.gpa > 0 &&
      Boolean(s1Sum.templateSnapshot) &&
      Boolean(s1Sum.personalizedRemark) &&
      (s1Sum.rank === null || s1Sum.rank === undefined) &&
      s1Sum.rankAuthorized !== true,
    `status=${s1Sum.status || s1Sum.overallResultStatus || s1Sum.overallStatus}, gpa=${s1Sum.gpa}, pct=${s1Sum.percentage}, rank=${s1Sum.rank}, hasSnap=${Boolean(s1Sum.templateSnapshot)}, remarkLen=${String(s1Sum.personalizedRemark || '').length}`
  );

  assertCheck(
    'STAGE-6',
    'S6-NG-SUMMARY-VERIFIED',
    'Published NG student (failed 1 TH component despite 94/100 in Science) has status=NG, gpa=null, failedSubjects=[Mathematics]',
    s2Sum.published === true &&
      (s2Sum.status === 'NG' || s2Sum.overallResultStatus === 'NG' || s2Sum.overallStatus === 'NG') &&
      s2Sum.gpa === null &&
      Array.isArray(s2Sum.failedSubjects) && s2Sum.failedSubjects.includes('Mathematics'),
    `status=${s2Sum.status || s2Sum.overallResultStatus || s2Sum.overallStatus}, gpa=${s2Sum.gpa}, pct=${s2Sum.percentage}, failedSubjects=${JSON.stringify(s2Sum.failedSubjects)}`
  );

  // Published immutability via API
  const editPublishedApi = await apiCall('/api/results/save-marks', 'POST', adminTok, {
    operationId: `op_edit_pub_${Date.now()}`,
    examId: wfExamId,
    selectedClass: '10',
    selectedSection: 'A',
    selectedAcademicYear: '2083',
    subjectToSave: 'Mathematics',
    subjectKey: 'Mathematics',
    students: [{ studentUid: student1Persona.uid, subjectMarksTH: { Mathematics: '74' }, subjectMarksPR: { Mathematics: '25' } }]
  });
  assertCheck(
    'STAGE-6',
    'S6-PUBLISHED-IMMUTABLE-API',
    'Editing marks on PUBLISHED exam via API is rejected (immutability enforced)',
    !editPublishedApi.ok && (editPublishedApi.status === 409 || editPublishedApi.status === 403 || editPublishedApi.status === 400),
    `status=${editPublishedApi.status}, error=${editPublishedApi.data?.error || ''}`
  );

  // Allow non-blocking initial publish notification outbox to settle, then verify duplicate publish creates ZERO duplicate notifications
  await new Promise((r) => setTimeout(r, 700));
  const notifsBeforeDup = await adminDb.collection('notifications').where('type', '==', 'RESULT_PUBLISHED').get();
  const notifCountBefore = notifsBeforeDup.size;

  const dupPublishRes = await apiCall('/api/results/publish', 'POST', adminTok, pubPayload);
  await new Promise((r) => setTimeout(r, 500));
  const notifsAfterDup = await adminDb.collection('notifications').where('type', '==', 'RESULT_PUBLISHED').get();
  const notifCountAfter = notifsAfterDup.size;
  assertCheck(
    'STAGE-6',
    'S6-NO-DUPLICATE-PUBLISH-OR-NOTIF',
    'Duplicate publication is rejected (409) and creates ZERO duplicate notifications',
    dupPublishRes.status === 409 && notifCountBefore === 2 && notifCountAfter === notifCountBefore,
    `dupStatus=${dupPublishRes.status}, notifBefore=${notifCountBefore}, notifAfter=${notifCountAfter}`
  );

  // Unpublish tests: non-admin blocked, short reason blocked, valid reason succeeds, then re-approve & re-publish
  const ctUnpubDenied = await apiCall('/api/results/unpublish', 'POST', classTeacherTok, {
    examId: wfExamId,
    reason: 'Unauthorized teacher attempting to reopen published exam'
  });
  assertCheck('STAGE-4', 'S4-CLASS-TEACHER-UNPUBLISH-DENIED', 'Class Teacher blocked from unpublishing exam', ctUnpubDenied.status === 403, `status=${ctUnpubDenied.status}`);

  const shortReasonUnpub = await apiCall('/api/results/unpublish', 'POST', adminTok, {
    examId: wfExamId,
    reason: 'fix'
  });
  assertCheck('STAGE-6', 'S6-UNPUBLISH-SHORT-REASON-REJECTED', 'Admin unpublish with <10 char reason is rejected', shortReasonUnpub.status === 400, `status=${shortReasonUnpub.status}`);

  const validUnpub = await apiCall('/api/results/unpublish', 'POST', adminTok, {
    examId: wfExamId,
    reason: 'Authorized audit review verification of Second Terminal marks'
  });
  const examAfterUnpub = (await adminDb.collection('exams').doc(wfExamId).get()).data();
  assertCheck(
    'STAGE-6',
    'S6-UNPUBLISH-WITH-REASON-OK',
    'Admin unpublish with detailed audit reason succeeds and unlocks exam',
    validUnpub.ok && examAfterUnpub?.published === false,
    `status=${validUnpub.status}, examStatus=${examAfterUnpub?.status}, published=${examAfterUnpub?.published}`
  );

  // Re-submit -> re-approve -> re-publish Second Terminal (unpublish properly returns exam to DRAFT!)
  await apiCall('/api/results/submit-subject', 'POST', subjectTeacherTok, {
    examId: wfExamId, subject: 'Mathematics', subjectKey: 'Mathematics', selectedClass: '10', selectedSection: 'A', selectedAcademicYear: '2083',
    eligibleStudentUids: [student1Persona.uid, student2Persona.uid], expectedSubjects: ['Mathematics', 'Science']
  });
  await apiCall('/api/results/submit-subject', 'POST', classTeacherTok, {
    examId: wfExamId, subject: 'Science', subjectKey: 'Science', selectedClass: '10', selectedSection: 'A', selectedAcademicYear: '2083',
    eligibleStudentUids: [student1Persona.uid, student2Persona.uid], expectedSubjects: ['Mathematics', 'Science']
  });
  await apiCall('/api/results/review-subject', 'POST', adminTok, { examId: wfExamId, subject: 'Mathematics', action: 'APPROVE', expectedSubjects: ['Mathematics', 'Science'] });
  await apiCall('/api/results/review-subject', 'POST', adminTok, { examId: wfExamId, subject: 'Science', action: 'APPROVE', expectedSubjects: ['Mathematics', 'Science'] });
  await apiCall('/api/results/approve-exam', 'POST', adminTok, { examId: wfExamId, expectedSubjects: ['Mathematics', 'Science'] });
  const republishRes = await apiCall('/api/results/publish', 'POST', adminTok, pubPayload);
  assertCheck('STAGE-6', 'S6-REPUBLISH-OK', 'Full re-submit -> re-approve -> re-publish pipeline succeeds after audit unpublish', republishRes.ok, `status=${republishRes.status}`);

  // Seed one DRAFT Third Terminal Examination for Stage 3 Manual Marks Entry & Autosave browser testing
  const draftInit = await apiCall('/api/exams/initialize-or-resume', 'POST', adminTok, {
    operationId: `op_init_t3_${Date.now()}`,
    category: 'TERMINAL',
    terminalExamType: 'THIRD_TERMINAL',
    canonicalClassId: '10',
    canonicalSectionId: 'A',
    canonicalAcademicYearId: '2083',
    subjectConfigs: [
      { subjectName: 'Mathematics', subjectKey: 'Mathematics', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 },
      { subjectName: 'Science', subjectKey: 'Science', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 },
      { subjectName: 'English', subjectKey: 'English', enabled: true, hasTh: true, hasPr: false, thFullMarks: 100, prFullMarks: 0, thPassMarks: 35, prPassMarks: 0 }
    ]
  });
  const draftExamId = draftInit.data?.exam?.id || draftInit.data?.examId;
  assertCheck('STAGE-1', 'S1-DRAFT-EXAM-SEEDED', 'Seed isolated Third Terminal DRAFT exam for Stage 3 browser marks-entry/autosave tests', draftInit.ok && Boolean(draftExamId), `examId=${draftExamId}`);

  // Verify ZERO external emails sent (SMTP not configured -> outbox empty or no SENT external emails)
  const outboxSnap = await adminDb.collection('notification_outbox').get();
  const sentEmails = outboxSnap.docs.filter(d => d.data()?.status === 'SENT');
  assertCheck('STAGE-1', 'S1-ZERO-EXTERNAL-EMAILS', 'Confirm zero external emails dispatched during isolated emulator testing', sentEmails.length === 0, `outboxTotal=${outboxSnap.size}, sentExternal=${sentEmails.length}`);

  // Save report JSON
  const passed = checks.filter(c => c.passed).length;
  const failed = checks.filter(c => !c.passed).length;
  const summary = {
    timestamp: new Date().toISOString(),
    projectId: PROJECT_ID,
    total: checks.length,
    passed,
    failed,
    personas: {
      admin: { uid: adminPersona.uid, email: adminPersona.email },
      classTeacher: { uid: classTeacherPersona.uid, email: classTeacherPersona.email },
      subjectTeacher: { uid: subjectTeacherPersona.uid, email: subjectTeacherPersona.email },
      student1: { uid: student1Persona.uid, email: student1Persona.email, studentId: student1Persona.profile.studentId },
      student2: { uid: student2Persona.uid, email: student2Persona.email, studentId: student2Persona.profile.studentId }
    },
    exams: {
      historicalExamId,
      workflowExamId: wfExamId,
      draftExamId
    },
    checks
  };
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'suite1_rbac_workflow.json'), JSON.stringify(summary, null, 2));
  console.log(`\n=== SUITE 1 SUMMARY: ${passed}/${checks.length} PASSED, ${failed} FAILED ===`);
  if (failed > 0) process.exit(1);
  process.exit(0);
}

main().catch((err) => {
  console.error('Suite 1 fatal error:', err);
  process.exit(1);
});
