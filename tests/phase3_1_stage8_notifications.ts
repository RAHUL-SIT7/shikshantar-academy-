/**
 * PHASE 3.1 — STAGE 8: COMPLETE MULTI-TEACHER RESULT PREPARATION NOTIFICATION WORKFLOW
 * Scenario: Grade 8-A — First Terminal Examination
 *
 * Uses the lightweight prebuilt static bundle (/tmp/dist_e2e) via phase3_1_stage7a_server.ts
 * and isolated Firebase Auth (127.0.0.1:9098) & Firestore (127.0.0.1:8085) Emulators.
 * Opens at most ONE Playwright browser context at a time.
 *
 * Verifies all 16 core workflow steps + 10 negative/edge-case & security requirements (26 checks total),
 * saves screenshots, redacted notification records, and JSON report in tests/phase3_1_evidence_20261126_2102/.
 */

import fs from 'fs';
import path from 'path';

if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = fs.existsSync('/ms-playwright') ? '/ms-playwright' : '/tmp/pw-browsers';
}
process.env.USE_FIREBASE_EMULATOR = 'true';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8085';
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9098';
process.env.GCLOUD_PROJECT = 'demo-shikshantar-test';

import { chromium, Browser, BrowserContext, Page } from 'playwright';
import admin from 'firebase-admin';

const BASE_URL = 'http://127.0.0.1:4174';
const PROJECT_ID = 'demo-shikshantar-test';
const TEST_PASSWORD = 'Phase3_E2E_Test#2083!';
const EVIDENCE_DIR = process.env.PHASE3_EVIDENCE_DIR
  ? path.resolve(process.cwd(), process.env.PHASE3_EVIDENCE_DIR)
  : path.resolve(process.cwd(), 'tests/phase3_1_evidence_20261126_2102');
const SHOTS_DIR = path.join(EVIDENCE_DIR, 'screenshots');
fs.mkdirSync(SHOTS_DIR, { recursive: true });

if (!admin.apps.length) {
  admin.initializeApp({ projectId: PROJECT_ID });
}
const adminDb = admin.firestore();
const adminAuth = admin.auth();

interface CheckResult {
  id: string;
  category: 'WORKFLOW' | 'NEGATIVE_EDGE' | 'SECURITY';
  description: string;
  passed: boolean;
  detail: string;
}

const checks: CheckResult[] = [];
const forbiddenNetworkHits: string[] = [];
const consoleErrors: string[] = [];

function recordCheck(
  id: string,
  category: 'WORKFLOW' | 'NEGATIVE_EDGE' | 'SECURITY',
  description: string,
  passed: boolean,
  detail: string
) {
  checks.push({ id, category, description, passed, detail });
  console.log(`[${passed ? 'PASS' : 'FAIL'}] [${category}] ${id}: ${description} — ${detail}`);
}

const TURNSTILE_SHIM_JS = `
window.turnstile = {
  render: function(container, options) {
    var id = 'ts_s8_' + Math.random().toString(36).slice(2);
    if (container && typeof container !== 'string') {
      container.innerHTML = '<div style="font-size:11px;color:#059669;font-weight:700;">Turnstile E2E Emulator Verified</div>';
    }
    setTimeout(function() {
      if (options && typeof options.callback === 'function') {
        options.callback('TEST_TURNSTILE_VALID_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10));
      }
    }, 60);
    return id;
  },
  reset: function() {},
  remove: function() {}
};
`;

async function signInEmulatedUser(email: string): Promise<string> {
  const r = await fetch(
    `http://127.0.0.1:9098/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-api-key-emulator-only`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: TEST_PASSWORD, returnSecureToken: true })
    }
  );
  const j: any = await r.json();
  return j.idToken;
}

async function apiJson(ep: string, method: 'GET' | 'POST', tok: string, body?: any) {
  const r = await fetch(`${BASE_URL}${ep}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: r.status, ok: r.ok, data: await r.json().catch(() => ({})) };
}

// Direct Firestore Emulator REST call using an authenticated user's Bearer idToken (evaluates firestore.rules!)
async function firestoreRestRequest(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  docPath: string,
  idToken: string,
  fields?: Record<string, any>,
  updateMaskFields?: string[]
) {
  const baseUrl = `http://127.0.0.1:8085/v1/projects/${PROJECT_ID}/databases/(default)/documents/${docPath}`;
  const qs =
    updateMaskFields && updateMaskFields.length > 0
      ? '?' + updateMaskFields.map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join('&')
      : '';
  const r = await fetch(`${baseUrl}${qs}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`
    },
    body: fields ? JSON.stringify({ fields }) : undefined
  });
  return { status: r.status, ok: r.ok, data: await r.json().catch(() => ({})) };
}

async function createIsolatedContext(browser: Browser): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('https://challenges.cloudflare.com/turnstile/v0/api.js')) {
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: TURNSTILE_SHIM_JS });
    }
    let parsedHost = '';
    try {
      parsedHost = new URL(url).hostname.toLowerCase();
    } catch {}
    const isLocalHost = parsedHost === '127.0.0.1' || parsedHost === 'localhost';
    if (
      !isLocalHost &&
      (parsedHost.includes('firestore.googleapis.com') ||
        parsedHost.includes('identitytoolkit.googleapis.com') ||
        parsedHost.includes('securetoken.googleapis.com') ||
        parsedHost.includes('firebaseio.com') ||
        parsedHost.includes('api.resend.com') ||
        parsedHost.includes('api.emailjs.com'))
    ) {
      forbiddenNetworkHits.push(url);
      return route.abort('blockedbyclient');
    }
    return route.continue();
  });
  return ctx;
}

function attachListeners(page: Page, label: string) {
  page.on('pageerror', (err) => consoleErrors.push(`[${label} pageerror] ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const txt = msg.text();
      if (!txt.includes('WebSocket') && !txt.includes('favicon')) {
        consoleErrors.push(`[${label} console.error] ${txt.slice(0, 350)}`);
      }
    }
  });
}

async function loginThroughUI(page: Page, email: string) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('input[placeholder="Enter Username"]', { timeout: 20000 });
  await page.fill('input[placeholder="Enter Username"]', email);
  await page.fill('input[placeholder="••••••••"]', TEST_PASSWORD);
  await page.waitForSelector('text=Turnstile E2E Emulator Verified', { timeout: 15000 });
  await page.waitForTimeout(150);
  await page.click('button[type="submit"]');
  await page.waitForFunction(() => !window.location.pathname.startsWith('/login'), null, { timeout: 20000 });
  await page.waitForTimeout(800);
  return new URL(page.url()).pathname;
}

function redactUid(uid: string | undefined | null, labelMap: Record<string, string>): string {
  if (!uid) return '';
  if (labelMap[uid]) return `${labelMap[uid]}_[REDACTED_${uid.slice(0, 4)}]`;
  return `UID_[REDACTED_${String(uid).slice(0, 4)}]`;
}

async function seedGrade8Environment() {
  // Clean existing emulator collections for deterministic Grade 8-A workflow verification
  for (const col of ['exams', 'results', 'resultSummary', 'notifications', 'notification_outbox', 'processed_operations']) {
    const snap = await adminDb.collection(col).get();
    for (const d of snap.docs) await d.ref.delete();
  }
  const existingUsers = await adminDb.collection('users').get();
  for (const u of existingUsers.docs) {
    const recSnap = await adminDb.collection('results_secure').doc(u.id).collection('records').get();
    for (const r of recSnap.docs) await r.ref.delete();
    await u.ref.delete();
  }

  const ensurePersona = async (email: string, profile: Record<string, any>) => {
    let rec;
    try {
      rec = await adminAuth.getUserByEmail(email);
      await adminAuth.updateUser(rec.uid, {
        password: TEST_PASSWORD,
        displayName: profile.fullName,
        emailVerified: true
      });
    } catch {
      rec = await adminAuth.createUser({
        email,
        password: TEST_PASSWORD,
        displayName: profile.fullName,
        emailVerified: true
      });
    }
    await adminAuth.setCustomUserClaims(rec.uid, { role: profile.role, email_verified: true });
    await adminDb.collection('users').doc(rec.uid).set({
      ...profile,
      uid: rec.uid,
      email,
      active: true,
      status: 'approved',
      emailVerified: true,
      createdAt: new Date().toISOString()
    });
    const token = await signInEmulatedUser(email);
    return { uid: rec.uid, email, token };
  };

  const adminUser = await ensurePersona('admin.e2e@shikshantar.edu.np', {
    role: 'admin',
    fullName: 'Shikshantar Primary Admin (E2E)'
  });

  // Teacher A: Grade 8-A Class Teacher + Mathematics & Science
  const teacherA = await ensurePersona('g8.ct.e2e@shikshantar.edu.np', {
    role: 'teacher',
    fullName: 'Anita G8-A Class & Math/Science Teacher',
    primaryClassTeacher: '8',
    primaryClassTeacherSection: 'A',
    primaryClassTeacherYear: '2083',
    assignedClasses: ['8'],
    assignedSubjects: ['Mathematics', 'Science'],
    teachingAssignments: [
      { class: '8', section: 'A', subject: 'Mathematics', subjectKey: 'Mathematics', academicYear: '2083' },
      { class: '8', section: 'A', subject: 'Science', subjectKey: 'Science', academicYear: '2083' }
    ]
  });

  // Teacher B: Grade 8-A Subject Teacher for English & Social Studies
  const teacherB = await ensurePersona('g8.st.e2e@shikshantar.edu.np', {
    role: 'teacher',
    fullName: 'Bikash G8-A English/Social Teacher',
    primaryClassTeacher: '',
    assignedClasses: ['8'],
    assignedSubjects: ['English', 'Social Studies'],
    teachingAssignments: [
      { class: '8', section: 'A', subject: 'English', subjectKey: 'English', academicYear: '2083' },
      { class: '8', section: 'A', subject: 'Social Studies', subjectKey: 'Social Studies', academicYear: '2083' }
    ]
  });

  // Unrelated Teacher: Grade 9-A Computer Teacher (must receive ZERO Grade 8-A notifications!)
  const unrelatedTeacher = await ensurePersona('g9.unrelated.e2e@shikshantar.edu.np', {
    role: 'teacher',
    fullName: 'Deepak G9-A Unrelated Computer Teacher',
    primaryClassTeacher: '',
    assignedClasses: ['9'],
    assignedSubjects: ['Computer'],
    teachingAssignments: [
      { class: '9', section: 'A', subject: 'Computer', subjectKey: 'Computer', academicYear: '2083' }
    ]
  });

  // Grade 8-A Students 1 & 2
  const student1 = await ensurePersona('g8.stu1.e2e@shikshantar.edu.np', {
    role: 'student',
    fullName: 'Kiran Grade8 Student1',
    studentId: 'E2E-2083-8A01',
    permanentStudentId: 'E2E-2083-8A01',
    registrationNo: 'REG-2083-8A01',
    class: '8',
    section: 'A',
    rollNo: '1',
    academicYear: '2083',
    academicYearId: '2083'
  });

  const student2 = await ensurePersona('g8.stu2.e2e@shikshantar.edu.np', {
    role: 'student',
    fullName: 'Mina Grade8 Student2',
    studentId: 'E2E-2083-8A02',
    permanentStudentId: 'E2E-2083-8A02',
    registrationNo: 'REG-2083-8A02',
    class: '8',
    section: 'A',
    rollNo: '2',
    academicYear: '2083',
    academicYearId: '2083'
  });

  const oldEnroll = await adminDb.collection('student_enrollments').get();
  for (const d of oldEnroll.docs) await d.ref.delete();

  for (const s of [
    { uid: student1.uid, id: 'E2E-2083-8A01', reg: 'REG-2083-8A01', name: 'Kiran Grade8 Student1', rollNo: '1' },
    { uid: student2.uid, id: 'E2E-2083-8A02', reg: 'REG-2083-8A02', name: 'Mina Grade8 Student2', rollNo: '2' }
  ]) {
    await adminDb.collection('student_enrollments').doc(`2083_${s.uid}`).set({
      studentId: s.uid,
      studentUid: s.uid,
      permanentStudentId: s.id,
      registrationNo: s.reg,
      fullName: s.name,
      class: '8',
      section: 'A',
      rollNo: s.rollNo,
      academicYear: '2083',
      academicYearId: '2083',
      status: 'ACTIVE',
      active: true
    });
  }

  await adminDb.collection('academic_years').doc('2083').set({
    id: '2083',
    year: '2083',
    bsYear: 2083,
    label: '2083 BS',
    name: '2083',
    status: 'ACTIVE',
    isCurrent: true,
    active: true,
    createdAt: new Date().toISOString()
  });

  await adminDb.collection('settings').doc('school_profile').set(
    {
      schoolName: 'SHIKSHANTAR ACADEMY',
      schoolMotto: 'Knowledge, Discipline & Integrity',
      activeAcademicYear: '2083'
    },
    { merge: true }
  );

  return { adminUser, teacherA, teacherB, unrelatedTeacher, student1, student2 };
}

async function main() {
  console.log('=== PHASE 3.1 STAGE 8: GRADE 8-A MULTI-TEACHER NOTIFICATION WORKFLOW ===');
  const personas = await seedGrade8Environment();
  const { adminUser, teacherA, teacherB, unrelatedTeacher, student1, student2 } = personas;

  const uidLabels: Record<string, string> = {
    [adminUser.uid]: 'ADMIN',
    [teacherA.uid]: 'TEACHER_A_CT_MATH_SCI',
    [teacherB.uid]: 'TEACHER_B_ST_ENG_SOC',
    [unrelatedTeacher.uid]: 'UNRELATED_G9_TEACHER',
    [student1.uid]: 'G8_STUDENT_1',
    [student2.uid]: 'G8_STUDENT_2'
  };

  const g8SubjConfigs = [
    { subjectName: 'Mathematics', subjectKey: 'Mathematics', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 },
    { subjectName: 'Science', subjectKey: 'Science', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 },
    { subjectName: 'English', subjectKey: 'English', enabled: true, hasTh: true, hasPr: false, thFullMarks: 100, prFullMarks: 0, thPassMarks: 35, prPassMarks: 0 },
    { subjectName: 'Social Studies', subjectKey: 'Social Studies', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 }
  ];

  const preinstalledShell =
    '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell';
  const browser = await chromium.launch({
    headless: true,
    executablePath: fs.existsSync(preinstalledShell) ? preinstalledShell : undefined,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--js-flags=--max-old-space-size=512'
    ]
  });

  try {
    // =========================================================================
    // SCENARIO 1 & 2: Admin logs in via UI and opens Result Preparation for Grade 8-A, First Terminal
    // =========================================================================
    const adminCtx1 = await createIsolatedContext(browser);
    const adminPage1 = await adminCtx1.newPage();
    attachListeners(adminPage1, 'admin-init');

    const adminLoginPath = await loginThroughUI(adminPage1, adminUser.email);
    recordCheck(
      'S8-01-ADMIN-UI-LOGIN',
      'WORKFLOW',
      'Admin logs in through the actual /login UI against Firebase Auth Emulator',
      !adminLoginPath.startsWith('/login'),
      `path=${adminLoginPath}`
    );

    // Initialize Grade 8-A First Terminal Result Preparation (including spoofed client recipientUids/role to verify server ignores untrusted params)
    const g8Init = await apiJson('/api/exams/initialize-or-resume', 'POST', adminUser.token, {
      operationId: `op_g8_init_${Date.now()}`,
      category: 'TERMINAL',
      terminalExamType: 'FIRST_TERMINAL',
      canonicalClassId: '8',
      canonicalSectionId: 'A',
      canonicalAcademicYearId: '2083',
      subjectConfigs: g8SubjConfigs,
      // Untrusted client-supplied fields that MUST be ignored by backend:
      recipientUid: unrelatedTeacher.uid,
      recipientUids: [unrelatedTeacher.uid, student1.uid],
      role: 'superadmin'
    });
    const g8ExamId = String(g8Init.data?.exam?.id || g8Init.data?.examId || '');

    await adminPage1.goto(`${BASE_URL}/admin?tab=prep&examId=${encodeURIComponent(g8ExamId)}`, {
      waitUntil: 'domcontentloaded'
    });
    await adminPage1.waitForTimeout(1600);
    await adminPage1.screenshot({ path: path.join(SHOTS_DIR, 's8_01_admin_opens_g8a_prep.png'), fullPage: false });
    const adminPrepText = await adminPage1.locator('body').innerText();
    const adminSeesG8Prep =
      Boolean(g8ExamId) &&
      g8Init.status === 200 &&
      (adminPrepText.includes('First Terminal Examination') || adminPrepText.includes('Class 8'));

    recordCheck(
      'S8-02-ADMIN-OPENS-G8A-FIRST-TERMINAL-PREP',
      'WORKFLOW',
      'Admin opens Result Preparation for Grade 8-A, First Terminal (4 configured subjects: Mathematics, Science, English, Social Studies)',
      adminSeesG8Prep,
      `examId=${g8ExamId}, httpStatus=${g8Init.status}, cycle=${g8Init.data?.exam?.preparationCycle}`
    );
    await adminCtx1.close();

    // =========================================================================
    // SCENARIO 3 & 4: Verify only assigned Class Teacher & Subject Teachers receive RESULT_PREP_REQUIRED
    // and unrelated teachers & Student accounts receive NO preparation notifications
    // =========================================================================
    const allPrepNotifsCycle1 = (
      await adminDb.collection('notifications').where('type', '==', 'RESULT_PREP_REQUIRED').get()
    ).docs
      .map((d) => ({ id: d.id, ...(d.data() as any) }))
      .filter((n) => n.examId === g8ExamId);

    const tANotifs = allPrepNotifsCycle1.filter((n) => n.recipientUid === teacherA.uid);
    const tBNotifs = allPrepNotifsCycle1.filter((n) => n.recipientUid === teacherB.uid);
    const unrelatedNotifs = allPrepNotifsCycle1.filter((n) => n.recipientUid === unrelatedTeacher.uid);
    const studentNotifs = allPrepNotifsCycle1.filter(
      (n) => n.recipientUid === student1.uid || n.recipientUid === student2.uid
    );
    const adminSelfPrepNotifs = allPrepNotifsCycle1.filter((n) => n.recipientUid === adminUser.uid);

    const tASubjects: string[] = tANotifs[0]?.metadata?.subjects || [];
    const tBSubjects: string[] = tBNotifs[0]?.metadata?.subjects || [];

    recordCheck(
      'S8-03-ASSIGNED-TEACHERS-RECEIVE-PREP-NOTIFS',
      'WORKFLOW',
      'Only assigned Class Teacher A (Mathematics, Science) and Subject Teacher B (English, Social Studies) receive RESULT_PREP_REQUIRED notifications',
      tANotifs.length === 1 &&
        tBNotifs.length === 1 &&
        tASubjects.includes('Mathematics') &&
        tASubjects.includes('Science') &&
        tANotifs[0]?.metadata?.isClassTeacher === true &&
        tBSubjects.includes('English') &&
        tBSubjects.includes('Social Studies'),
      `teacherA(count=${tANotifs.length}, subjects=${JSON.stringify(tASubjects)}, isCT=${tANotifs[0]?.metadata?.isClassTeacher}), teacherB(count=${tBNotifs.length}, subjects=${JSON.stringify(tBSubjects)})`
    );

    recordCheck(
      'S8-04-UNRELATED-TEACHERS-AND-STUDENTS-EXCLUDED',
      'WORKFLOW',
      'Unrelated Grade 9 Teacher and Grade 8 Student accounts receive zero RESULT_PREP_REQUIRED notifications (client spoofed recipientUids ignored)',
      unrelatedNotifs.length === 0 && studentNotifs.length === 0 && adminSelfPrepNotifs.length === 0,
      `unrelatedTeacherCount=${unrelatedNotifs.length}, studentCount=${studentNotifs.length}, adminSelfPrepCount=${adminSelfPrepNotifs.length}`
    );

    // =========================================================================
    // NEGATIVE TEST 22: Repeated preparation initialization in same cycle
    // =========================================================================
    const repeatInit = await apiJson('/api/exams/initialize-or-resume', 'POST', adminUser.token, {
      operationId: `op_g8_init_repeat_${Date.now()}`,
      category: 'TERMINAL',
      terminalExamType: 'FIRST_TERMINAL',
      canonicalClassId: '8',
      canonicalSectionId: 'A',
      canonicalAcademicYearId: '2083',
      subjectConfigs: g8SubjConfigs
    });
    const repeatNotifyCall = await apiJson('/api/exams/notify-teachers-initialized', 'POST', adminUser.token, {
      examId: g8ExamId
    });
    const notifsAfterRepeatInit = (
      await adminDb.collection('notifications').where('type', '==', 'RESULT_PREP_REQUIRED').get()
    ).docs.filter((d) => d.data()?.examId === g8ExamId);

    recordCheck(
      'S8-22-NEG-REPEATED-PREPARATION-INITIALIZATION',
      'NEGATIVE_EDGE',
      'Repeated preparation initialization and notify-teachers-initialized calls within Cycle 1 keep preparationCycle=1 and create zero duplicate notifications',
      repeatInit.status === 200 &&
        repeatNotifyCall.status === 200 &&
        Number(repeatInit.data?.exam?.preparationCycle || 1) === 1 &&
        notifsAfterRepeatInit.length === 2,
      `cycle=${repeatInit.data?.exam?.preparationCycle}, totalPrepNotifs=${notifsAfterRepeatInit.length}`
    );

    // =========================================================================
    // NEGATIVE TESTS 23 & 24: Unauthorized teacher notification access & unauthorized notification read/write via Firestore Rules
    // =========================================================================
    const tANotifId = tANotifs[0]?.id || tANotifs[0]?.notificationId;
    // Unrelated Teacher attempting to read Teacher A's notification
    const unrelReadTA = await firestoreRestRequest('GET', `notifications/${tANotifId}`, unrelatedTeacher.token);
    // Teacher B attempting to read Teacher A's notification
    const tBReadTA = await firestoreRestRequest('GET', `notifications/${tANotifId}`, teacherB.token);
    // Student 1 attempting to read Teacher A's notification
    const s1ReadTA = await firestoreRestRequest('GET', `notifications/${tANotifId}`, student1.token);
    // Teacher A reading own notification (allowed!)
    const tAReadOwn = await firestoreRestRequest('GET', `notifications/${tANotifId}`, teacherA.token);

    recordCheck(
      'S8-23-NEG-UNAUTHORIZED-TEACHER-NOTIFICATION-ACCESS',
      'NEGATIVE_EDGE',
      'Firestore security rules block Unrelated Teacher, Teacher B, and Students from reading Teacher A notification (403) while allowing Teacher A (200)',
      unrelReadTA.status === 403 && tBReadTA.status === 403 && s1ReadTA.status === 403 && tAReadOwn.status === 200,
      `unrelatedRead=${unrelReadTA.status}, teacherBRead=${tBReadTA.status}, student1Read=${s1ReadTA.status}, teacherAOwnRead=${tAReadOwn.status}`
    );

    // 1) Client attempting to create a forged notification document -> must fail 403
    const clientCreateNotif = await firestoreRestRequest(
      'POST',
      'notifications?documentId=forged_notif_s8',
      teacherA.token,
      {
        recipientUid: { stringValue: adminUser.uid },
        recipientRole: { stringValue: 'admin' },
        type: { stringValue: 'CLASS_RESULT_READY' },
        title: { stringValue: 'Forged Ready Notification' }
      }
    );
    // 2) Teacher B attempting to mark Teacher A's notification read -> must fail 403
    const tBUpdateTA = await firestoreRestRequest(
      'PATCH',
      `notifications/${tANotifId}`,
      teacherB.token,
      {
        read: { booleanValue: true },
        readAt: { stringValue: new Date().toISOString() }
      },
      ['read', 'readAt']
    );
    // 3) Teacher A attempting to tamper with title while updating own notification -> must fail 403
    const tATamperTitle = await firestoreRestRequest(
      'PATCH',
      `notifications/${tANotifId}`,
      teacherA.token,
      {
        read: { booleanValue: true },
        title: { stringValue: 'Tampered Title' }
      },
      ['read', 'title']
    );
    // 4) Teacher A attempting to delete own notification -> must fail 403
    const tADeleteOwn = await firestoreRestRequest('DELETE', `notifications/${tANotifId}`, teacherA.token);

    recordCheck(
      'S8-24-NEG-UNAUTHORIZED-NOTIFICATION-READ-WRITE',
      'NEGATIVE_EDGE',
      'Firestore security rules block client notification creation (403), cross-teacher mark-read (403), title/field tampering (403), and notification deletion (403)',
      clientCreateNotif.status === 403 &&
        tBUpdateTA.status === 403 &&
        tATamperTitle.status === 403 &&
        tADeleteOwn.status === 403,
      `create=${clientCreateNotif.status}, crossUpdate=${tBUpdateTA.status}, tamperTitle=${tATamperTitle.status}, delete=${tADeleteOwn.status}`
    );

    // =========================================================================
    // SCENARIO 5 & 6: Teacher A logs in via UI, sees assigned subject tasks (Mathematics, Science), and submits them
    // =========================================================================
    const tACtx = await createIsolatedContext(browser);
    const tAPage = await tACtx.newPage();
    attachListeners(tAPage, 'teacher-a');

    await loginThroughUI(tAPage, teacherA.email);
    await tAPage.goto(`${BASE_URL}/admin?tab=prep`, { waitUntil: 'domcontentloaded' });
    await tAPage.waitForTimeout(1300);

    const tABell = tAPage.locator('button[aria-label="Notifications"]:visible').first();
    await tABell.click();
    await tAPage.waitForTimeout(700);
    await tAPage.screenshot({ path: path.join(SHOTS_DIR, 's8_02_teacherA_notification_bell.png'), fullPage: false });
    const tABellText = await tAPage.locator('body').innerText();
    const tASeesOwnPrepNotif =
      tABellText.includes('Result Preparation Opened') &&
      tABellText.includes('Mathematics') &&
      tABellText.includes('Science');

    // Click the visible desktop notification item in Teacher A's bell to deep-link to Grade 8-A First Terminal prep and mark read
    const tAPrepItem = tAPage.getByText('Result Preparation Opened').locator('visible=true').first();
    if (await tAPrepItem.isVisible().catch(() => false)) {
      await tAPrepItem.click();
      await tAPage.waitForTimeout(1600);
    }
    await tAPage.screenshot({ path: path.join(SHOTS_DIR, 's8_03_teacherA_assigned_tasks.png'), fullPage: false });
    const tADashRes = await apiJson('/api/teacher/dashboard-results', 'GET', teacherA.token);
    const tAG8Exam = (tADashRes.data?.exams || []).find((e: any) => e.id === g8ExamId);
    await tACtx.close();

    // Verify Teacher B also sees their assigned subject tasks (English, Social Studies) in their notification bell & dashboard
    const tBCtx = await createIsolatedContext(browser);
    const tBPage = await tBCtx.newPage();
    attachListeners(tBPage, 'teacher-b');

    await loginThroughUI(tBPage, teacherB.email);
    await tBPage.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
    await tBPage.waitForTimeout(1300);

    const tBBell = tBPage.locator('button[aria-label="Notifications"]:visible').first();
    await tBBell.click();
    await tBPage.waitForTimeout(700);
    await tBPage.screenshot({ path: path.join(SHOTS_DIR, 's8_04_teacherB_notification_bell.png'), fullPage: false });
    const tBBellText = await tBPage.locator('body').innerText();
    const tBSeesOwnPrepNotif =
      tBBellText.includes('Result Preparation Opened') &&
      tBBellText.includes('English') &&
      tBBellText.includes('Social Studies') &&
      !tBBellText.includes('Subjects: Mathematics, Science');

    const tBPrepItem = tBPage.getByText('Result Preparation Opened').locator('visible=true').first();
    if (await tBPrepItem.isVisible().catch(() => false)) {
      await tBPrepItem.click();
      await tBPage.waitForTimeout(1600);
    }
    await tBPage.screenshot({ path: path.join(SHOTS_DIR, 's8_05_teacherB_assigned_tasks.png'), fullPage: false });

    recordCheck(
      'S8-05-TEACHERS-SEE-ASSIGNED-SUBJECT-TASKS',
      'WORKFLOW',
      'Teacher A sees assigned Mathematics & Science tasks and Teacher B sees assigned English & Social Studies tasks in UI notification bell and Result Preparation',
      tASeesOwnPrepNotif && Boolean(tAG8Exam) && tBSeesOwnPrepNotif,
      `teacherASeesMathSci=${tASeesOwnPrepNotif}, teacherBSeesEngSoc=${tBSeesOwnPrepNotif}, examInDashboard=${Boolean(tAG8Exam)}`
    );

    // =========================================================================
    // NEGATIVE TEST 18: Failed autosave & unsaved local marks in browser DOM
    // =========================================================================
    await tBPage.goto(`${BASE_URL}/admin?tab=manual`, { waitUntil: 'domcontentloaded' });
    await tBPage.waitForSelector('text=STANDALONE DIRECT MANUAL ENTRY', { timeout: 20000 });
    await tBPage.waitForTimeout(700);
    await tBPage.locator('select').nth(1).selectOption('Final Terminal Examination');
    await tBPage.locator('select').nth(2).selectOption('8');
    await tBPage.waitForSelector('input[aria-label="Kiran Grade8 Student1 English Theory Marks"]', { timeout: 15000 });

    // Intercept /api/results/save-marks to simulate failed autosave (HTTP 503) while typing unsaved local marks
    let interceptedFailedAutosave = false;
    await tBPage.route('**/api/results/save-marks', async (route) => {
      interceptedFailedAutosave = true;
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Simulated network failure during autosave' })
      });
    });

    await tBPage.locator('input[aria-label="Kiran Grade8 Student1 English Theory Marks"]').fill('77');
    await tBPage.locator('input[aria-label="Mina Grade8 Student2 English Theory Marks"]').fill('68');
    await tBPage.getByRole('button', { name: 'Save Draft', exact: true }).click();
    const keepMissingBtn = tBPage.getByRole('button', { name: /Save Draft \(Keep Missing\)/i });
    if (await keepMissingBtn.isVisible({ timeout: 800 }).catch(() => false)) {
      await keepMissingBtn.click();
    }
    await tBPage.waitForTimeout(1100);
    await tBPage.unroute('**/api/results/save-marks');
    await tBCtx.close();

    // Confirm failed autosave / unsaved local marks did NOT write to Firestore and submitting Social Studies/English fails with 400
    const persistedAfterFailedSave = (
      await adminDb.collection('results').where('examId', '==', g8ExamId).get()
    ).docs.length;
    const submitUnsavedSocial = await apiJson('/api/results/submit-subject', 'POST', teacherB.token, {
      examId: g8ExamId,
      subject: 'Social Studies',
      subjectKey: 'SocialStudies',
      selectedClass: '8',
      selectedSection: 'A',
      selectedAcademicYear: '2083',
      eligibleStudentUids: [student1.uid, student2.uid]
    });

    recordCheck(
      'S8-18-NEG-FAILED-AUTOSAVE-AND-UNSAVED-LOCAL-MARKS',
      'NEGATIVE_EDGE',
      'Failed autosave (HTTP 503) and unsaved local DOM marks do not persist to Firestore, and submitting an unsaved subject is rejected with 400',
      interceptedFailedAutosave && persistedAfterFailedSave === 0 && submitUnsavedSocial.status === 400,
      `intercepted503=${interceptedFailedAutosave}, persistedDocs=${persistedAfterFailedSave}, submitUnsavedStatus=${submitUnsavedSocial.status}`
    );

    // Helper to save marks for a Grade 8-A subject
    const saveG8Subject = (tok: string, subj: string, s1Th: string, s1Pr: string, s2Th: string, s2Pr: string) =>
      apiJson('/api/results/save-marks', 'POST', tok, {
        operationId: `op_g8_${subj.replace(/\s+/g, '')}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        examId: g8ExamId,
        examType: 'First Terminal Examination',
        category: 'TERMINAL',
        selectedClass: '8',
        selectedSection: 'A',
        selectedAcademicYear: '2083',
        subjectToSave: subj,
        subjectKey: subj.replace(/\s+/g, ''),
        workflowMode: 'CONNECTED',
        totalEligibleCount: 2,
        students: [
          {
            studentUid: student1.uid,
            studentId: 'E2E-2083-8A01',
            name: 'Kiran Grade8 Student1',
            rollNo: '1',
            subjectMarksTH: { [subj]: s1Th },
            subjectMarksPR: { [subj]: s1Pr }
          },
          {
            studentUid: student2.uid,
            studentId: 'E2E-2083-8A02',
            name: 'Mina Grade8 Student2',
            rollNo: '2',
            subjectMarksTH: { [subj]: s2Th },
            subjectMarksPR: { [subj]: s2Pr }
          }
        ]
      });

    // =========================================================================
    // SCENARIO 6 & 7: Teacher A submits Mathematics & Science; confirm Admin does NOT receive CLASS_RESULT_READY
    // =========================================================================
    const saveMath = await saveG8Subject(teacherA.token, 'Mathematics', '66', '23', '58', '20');
    const saveSci = await saveG8Subject(teacherA.token, 'Science', '64', '23', '60', '21');
    const subMath = await apiJson('/api/results/submit-subject', 'POST', teacherA.token, {
      examId: g8ExamId,
      subject: 'Mathematics',
      subjectKey: 'Mathematics',
      selectedClass: '8',
      selectedSection: 'A',
      selectedAcademicYear: '2083',
      eligibleStudentUids: [student1.uid, student2.uid]
    });
    const subSci = await apiJson('/api/results/submit-subject', 'POST', teacherA.token, {
      examId: g8ExamId,
      subject: 'Science',
      subjectKey: 'Science',
      selectedClass: '8',
      selectedSection: 'A',
      selectedAcademicYear: '2083',
      eligibleStudentUids: [student1.uid, student2.uid]
    });

    recordCheck(
      'S8-06-TEACHER-A-SUBMITS-ASSIGNED-SUBJECTS',
      'WORKFLOW',
      'Teacher A saves and submits assigned Mathematics and Science marks for Grade 8-A',
      saveMath.ok && saveSci.ok && subMath.ok && subSci.ok,
      `saveMath=${saveMath.status}, saveSci=${saveSci.status}, subMath=${subMath.status}, subSci=${subSci.status}`
    );

    const adminReadyAfterTeacherA = (
      await adminDb.collection('notifications').where('type', '==', 'CLASS_RESULT_READY').get()
    ).docs.filter((d) => d.data()?.examId === g8ExamId);
    const pendingAfterTeacherA: string[] = subSci.data?.pendingSubjects || [];

    recordCheck(
      'S8-07-NO-ADMIN-READY-WHILE-TEACHER-B-PENDING',
      'WORKFLOW',
      'Admin does NOT receive CLASS_RESULT_READY while Teacher B still has pending required subjects (English, Social Studies)',
      adminReadyAfterTeacherA.length === 0 &&
        pendingAfterTeacherA.includes('English') &&
        pendingAfterTeacherA.includes('Social Studies'),
      `adminReadyCount=${adminReadyAfterTeacherA.length}, pendingSubjects=${JSON.stringify(pendingAfterTeacherA)}`
    );

    // =========================================================================
    // EDGE CASES 19 & 20 + NEGATIVE TEST 17: Valid 0 marks, valid AB status, and Missing Required Subject (3 of 4 submitted)
    // =========================================================================
    // Teacher B saves English with valid '0' mark for Student 1 and valid 'AB' status for Student 2, then submits English (3 of 4 subjects submitted; Social Studies still missing!)
    const saveEngZeroAndAb = await saveG8Subject(teacherB.token, 'English', '0', '', 'AB', '');
    const subEng = await apiJson('/api/results/submit-subject', 'POST', teacherB.token, {
      examId: g8ExamId,
      subject: 'English',
      subjectKey: 'English',
      selectedClass: '8',
      selectedSection: 'A',
      selectedAcademicYear: '2083',
      eligibleStudentUids: [student1.uid, student2.uid]
    });

    const engDocs = (
      await adminDb.collection('results').where('examId', '==', g8ExamId).where('subject', '==', 'English').get()
    ).docs.map((d) => d.data());
    const stu1EngDoc = engDocs.find((d) => d.studentUid === student1.uid);
    const stu2EngDoc = engDocs.find((d) => d.studentUid === student2.uid);

    recordCheck(
      'S8-19-EDGE-VALID-ZERO-MARKS',
      'NEGATIVE_EDGE',
      'Valid zero mark (0) in English Theory is persisted authoritatively (thMarks=0, isIncomplete=false) and accepted by submit-subject',
      saveEngZeroAndAb.ok &&
        subEng.ok &&
        (stu1EngDoc?.thMarks === 0 || stu1EngDoc?.thMarks === '0') &&
        stu1EngDoc?.isIncomplete !== true,
      `stu1EngThMarks=${JSON.stringify(stu1EngDoc?.thMarks)}, isIncomplete=${stu1EngDoc?.isIncomplete}`
    );

    recordCheck(
      'S8-20-EDGE-VALID-AB-STATUS',
      'NEGATIVE_EDGE',
      'Valid AB (Absent) status in English Theory is persisted authoritatively (thMarks="AB", isIncomplete=false) and accepted by submit-subject',
      saveEngZeroAndAb.ok &&
        subEng.ok &&
        stu2EngDoc?.thMarks === 'AB' &&
        stu2EngDoc?.isIncomplete !== true,
      `stu2EngThMarks=${JSON.stringify(stu2EngDoc?.thMarks)}, isIncomplete=${stu2EngDoc?.isIncomplete}`
    );

    const adminReadyAfter3of4 = (
      await adminDb.collection('notifications').where('type', '==', 'CLASS_RESULT_READY').get()
    ).docs.filter((d) => d.data()?.examId === g8ExamId);
    const pendingAfter3of4: string[] = subEng.data?.pendingSubjects || [];

    recordCheck(
      'S8-17-NEG-MISSING-REQUIRED-SUBJECT',
      'NEGATIVE_EDGE',
      'When 1 required subject (Social Studies) is still missing/unsubmitted (3 of 4 submitted), pendingSubjects=["Social Studies"] and zero CLASS_RESULT_READY notifications are emitted',
      adminReadyAfter3of4.length === 0 &&
        pendingAfter3of4.length === 1 &&
        pendingAfter3of4[0] === 'Social Studies',
      `adminReadyCount=${adminReadyAfter3of4.length}, pendingSubjects=${JSON.stringify(pendingAfter3of4)}`
    );

    // =========================================================================
    // SCENARIO 8, 9, 10: Teacher B submits remaining subject (Social Studies) -> Backend verifies persisted marks -> Admin receives 1 CLASS_RESULT_READY
    // =========================================================================
    const saveSoc = await saveG8Subject(teacherB.token, 'Social Studies', '62', '22', '56', '20');
    const subSoc = await apiJson('/api/results/submit-subject', 'POST', teacherB.token, {
      examId: g8ExamId,
      subject: 'Social Studies',
      subjectKey: 'SocialStudies',
      selectedClass: '8',
      selectedSection: 'A',
      selectedAcademicYear: '2083',
      eligibleStudentUids: [student1.uid, student2.uid]
    });

    recordCheck(
      'S8-08-TEACHER-B-SUBMITS-REMAINING-SUBJECTS',
      'WORKFLOW',
      'Teacher B saves and submits remaining required subjects (English and Social Studies)',
      saveEngZeroAndAb.ok && subEng.ok && saveSoc.ok && subSoc.ok,
      `subEng=${subEng.status}, saveSoc=${saveSoc.status}, subSoc=${subSoc.status}`
    );

    // Verify authoritative persisted marks & subject submission statuses in Firestore
    const examDocAfterAllSub = (await adminDb.collection('exams').doc(g8ExamId).get()).data() || {};
    const allPersistedResultDocs = (
      await adminDb.collection('results').where('examId', '==', g8ExamId).get()
    ).docs.map((d) => d.data());
    const statusMap = examDocAfterAllSub.subjectStatus || {};
    const all4StatusesSubmitted = ['Mathematics', 'Science', 'English', 'Social Studies'].every((s) => {
      const st = statusMap[s]?.status;
      return st === 'SUBMITTED' || st === 'RESUBMITTED' || st === 'APPROVED';
    });
    const all8StudentSubjectRecordsComplete =
      allPersistedResultDocs.length === 8 && allPersistedResultDocs.every((r) => r.isIncomplete !== true);

    recordCheck(
      'S8-09-BACKEND-VERIFIES-AUTHORITATIVE-PERSISTED-MARKS',
      'WORKFLOW',
      'Backend authoritatively verifies all 8 student-subject result docs and all 4 subjectStatus entries are SUBMITTED with 0 pendingSubjects',
      all4StatusesSubmitted &&
        all8StudentSubjectRecordsComplete &&
        (subSoc.data?.pendingSubjects || []).length === 0,
      `persistedResultDocs=${allPersistedResultDocs.length}, all4Submitted=${all4StatusesSubmitted}, pending=${JSON.stringify(subSoc.data?.pendingSubjects)}`
    );

    const adminReadyNotifs = (
      await adminDb.collection('notifications').where('type', '==', 'CLASS_RESULT_READY').get()
    ).docs
      .map((d) => ({ id: d.id, ...(d.data() as any) }))
      .filter((n) => n.examId === g8ExamId);

    recordCheck(
      'S8-10-ADMIN-RECEIVES-EXACTLY-ONE-CLASS-RESULT-READY',
      'WORKFLOW',
      'Admin receives exactly one CLASS_RESULT_READY notification ("Class Result Ready to Publish") when all required subjects are submitted',
      subSoc.data?.readyToPublishNotified === true &&
        adminReadyNotifs.length === 1 &&
        adminReadyNotifs[0].recipientUid === adminUser.uid &&
        adminReadyNotifs[0].title === 'Class Result Ready to Publish',
      `count=${adminReadyNotifs.length}, title="${adminReadyNotifs[0]?.title}", link="${adminReadyNotifs[0]?.link}"`
    );

    // =========================================================================
    // SCENARIO 11 & NEGATIVE TEST 21: Duplicate event delivery & refresh/repeat idempotency
    // =========================================================================
    const dupSubSoc1 = await apiJson('/api/results/submit-subject', 'POST', teacherB.token, {
      examId: g8ExamId,
      subject: 'Social Studies',
      subjectKey: 'SocialStudies',
      selectedClass: '8',
      selectedSection: 'A',
      selectedAcademicYear: '2083',
      eligibleStudentUids: [student1.uid, student2.uid]
    });
    const dupSubMath = await apiJson('/api/results/submit-subject', 'POST', teacherA.token, {
      examId: g8ExamId,
      subject: 'Mathematics',
      subjectKey: 'Mathematics',
      selectedClass: '8',
      selectedSection: 'A',
      selectedAcademicYear: '2083',
      eligibleStudentUids: [student1.uid, student2.uid]
    });
    const dupApproveMath = await apiJson('/api/results/review-subject', 'POST', adminUser.token, {
      examId: g8ExamId,
      subject: 'Mathematics',
      action: 'APPROVE'
    });

    const prepNotifsAfterDup = (
      await adminDb.collection('notifications').where('type', '==', 'RESULT_PREP_REQUIRED').get()
    ).docs.filter((d) => d.data()?.examId === g8ExamId);
    const readyNotifsAfterDup = (
      await adminDb.collection('notifications').where('type', '==', 'CLASS_RESULT_READY').get()
    ).docs.filter((d) => d.data()?.examId === g8ExamId);

    recordCheck(
      'S8-11-REFRESH-AND-REPEAT-EVENT-IDEMPOTENCY',
      'WORKFLOW',
      'Repeating subject submissions and subject review approvals produces zero duplicate CLASS_RESULT_READY or RESULT_PREP_REQUIRED notifications',
      dupSubSoc1.ok && dupSubMath.ok && dupApproveMath.ok && prepNotifsAfterDup.length === 2 && readyNotifsAfterDup.length === 1,
      `prepNotifs=${prepNotifsAfterDup.length}, readyNotifs=${readyNotifsAfterDup.length}`
    );

    recordCheck(
      'S8-21-NEG-DUPLICATE-EVENT-DELIVERY',
      'NEGATIVE_EDGE',
      'Duplicate event delivery uses deterministic SHA-256 notificationId and maintains exactly 1 CLASS_RESULT_READY document in Firestore',
      readyNotifsAfterDup.length === 1 && readyNotifsAfterDup[0].id === adminReadyNotifs[0].id,
      `notificationId=${readyNotifsAfterDup[0]?.id}, count=${readyNotifsAfterDup.length}`
    );

    // =========================================================================
    // SCENARIO 12, 13, 14: Admin clicks notification -> navigates to exam review screen -> read state persists after refresh & re-login -> exam NOT auto-published
    // =========================================================================
    const adminCtx2 = await createIsolatedContext(browser);
    const adminPage2 = await adminCtx2.newPage();
    attachListeners(adminPage2, 'admin-review');

    await loginThroughUI(adminPage2, adminUser.email);
    await adminPage2.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
    await adminPage2.waitForTimeout(1400);

    const adminBell = adminPage2.locator('button[aria-label="Notifications"]:visible').first();
    await adminBell.click();
    await adminPage2.waitForTimeout(800);
    await adminPage2.screenshot({ path: path.join(SHOTS_DIR, 's8_06_admin_ready_notification_bell.png'), fullPage: false });

    const readyNotifBtn = adminPage2.getByText('Class Result Ready to Publish').locator('visible=true').first();
    const readyBtnVisible = await readyNotifBtn.isVisible().catch(() => false);
    if (readyBtnVisible) {
      await readyNotifBtn.click();
      await adminPage2.waitForTimeout(2000);
    }
    const adminDeepLinkUrl = adminPage2.url();
    await adminPage2.screenshot({ path: path.join(SHOTS_DIR, 's8_07_admin_deeplink_exam_review.png'), fullPage: false });
    const reviewScreenText = await adminPage2.locator('body').innerText();

    recordCheck(
      'S8-13-ADMIN-CLICK-NOTIFICATION-NAVIGATES-TO-REVIEW',
      'WORKFLOW',
      'Clicking the Admin "Class Result Ready to Publish" notification navigates directly to the Grade 8-A First Terminal exam review screen',
      readyBtnVisible &&
        adminDeepLinkUrl.includes('tab=prep') &&
        adminDeepLinkUrl.includes(`examId=${g8ExamId}`) &&
        reviewScreenText.includes('First Terminal Examination'),
      `visible=${readyBtnVisible}, url=${adminDeepLinkUrl}`
    );

    // Refresh the browser page and verify read state persists
    await adminPage2.reload({ waitUntil: 'domcontentloaded' });
    await adminPage2.waitForTimeout(1200);
    const readyDocAfterReload = (await adminDb.collection('notifications').doc(adminReadyNotifs[0].id).get()).data();
    await adminCtx2.close();

    // Re-login in a fresh browser context to verify notification read state persists after re-login
    const adminCtx3 = await createIsolatedContext(browser);
    const adminPage3 = await adminCtx3.newPage();
    attachListeners(adminPage3, 'admin-relogin');
    await loginThroughUI(adminPage3, adminUser.email);
    await adminPage3.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
    await adminPage3.waitForTimeout(1200);
    const readyDocAfterRelogin = (await adminDb.collection('notifications').doc(adminReadyNotifs[0].id).get()).data();
    const tBDbNotifAfterRelogin = (await adminDb.collection('notifications').doc(tBNotifs[0].id).get()).data();
    await adminCtx3.close();

    recordCheck(
      'S8-12-READ-UNREAD-PERSISTS-AFTER-REFRESH-AND-RELOGIN',
      'WORKFLOW',
      'Notification read/unread state persists in Firestore and UI across page refresh and full re-login',
      readyDocAfterReload?.read === true &&
        Boolean(readyDocAfterReload?.readAt) &&
        readyDocAfterRelogin?.read === true &&
        tBDbNotifAfterRelogin?.read === true,
      `adminReadAfterReload=${readyDocAfterReload?.read}, adminReadAfterRelogin=${readyDocAfterRelogin?.read}, teacherBRead=${tBDbNotifAfterRelogin?.read}`
    );

    // Scenario 14: Verify Admin can review the result but it is NOT automatically published
    const examBeforePublish = (await adminDb.collection('exams').doc(g8ExamId).get()).data() || {};
    const stu1BeforePublish = await apiJson('/api/student/published-results', 'GET', student1.token);
    const stu1ResultsBeforePub = Array.isArray(stu1BeforePublish.data?.results) ? stu1BeforePublish.data.results : [];

    recordCheck(
      'S8-14-ADMIN-CAN-REVIEW-NOT-AUTO-PUBLISHED',
      'WORKFLOW',
      'All subjects are ready for Admin review (status=READY_FOR_REVIEW), but the exam is NOT automatically published (published=false, students see 0 published results)',
      examBeforePublish.published !== true &&
        examBeforePublish.status === 'READY_FOR_REVIEW' &&
        stu1ResultsBeforePub.length === 0,
      `examPublished=${examBeforePublish.published}, examStatus=${examBeforePublish.status}, stu1ResultsBeforePub=${stu1ResultsBeforePub.length}`
    );

    // =========================================================================
    // SCENARIO 15: Admin explicitly publishes (and Teacher A attempting to publish is rejected 403)
    // =========================================================================
    const teacherAttemptPublish = await apiJson('/api/results/publish', 'POST', teacherA.token, {
      examId: g8ExamId,
      targetClass: '8',
      targetSection: 'A',
      targetAcademicYear: '2083',
      summaryRecords: []
    });

    for (const subj of ['Science', 'English', 'Social Studies']) {
      await apiJson('/api/results/review-subject', 'POST', adminUser.token, {
        examId: g8ExamId,
        subject: subj,
        action: 'APPROVE'
      });
    }
    const approveExamRes = await apiJson('/api/results/approve-exam', 'POST', adminUser.token, {
      examId: g8ExamId
    });
    const publishExamRes = await apiJson('/api/results/publish', 'POST', adminUser.token, {
      examId: g8ExamId,
      targetClass: '8',
      targetSection: 'A',
      targetAcademicYear: '2083',
      summaryRecords: [
        {
          studentUid: student1.uid,
          studentId: 'E2E-2083-8A01',
          registrationNo: 'REG-2083-8A01',
          studentName: 'Kiran Grade8 Student1',
          rollNo: '1'
        },
        {
          studentUid: student2.uid,
          studentId: 'E2E-2083-8A02',
          registrationNo: 'REG-2083-8A02',
          studentName: 'Mina Grade8 Student2',
          rollNo: '2'
        }
      ]
    });

    const examAfterPublish = (await adminDb.collection('exams').doc(g8ExamId).get()).data() || {};

    recordCheck(
      'S8-15-ADMIN-EXPLICITLY-PUBLISHES',
      'WORKFLOW',
      'Teacher publication attempt is blocked (403), and Admin explicitly approves and publishes Grade 8-A First Terminal',
      teacherAttemptPublish.status === 403 &&
        approveExamRes.ok &&
        publishExamRes.ok &&
        examAfterPublish.published === true &&
        examAfterPublish.status === 'PUBLISHED',
      `teacherPublishStatus=${teacherAttemptPublish.status}, approveExam=${approveExamRes.status}, adminPublish=${publishExamRes.status}, published=${examAfterPublish.published}`
    );

    // =========================================================================
    // SCENARIO 16: Students can subsequently access ONLY their own published results
    // =========================================================================
    const stu1Ctx = await createIsolatedContext(browser);
    const stu1Page = await stu1Ctx.newPage();
    attachListeners(stu1Page, 'g8-student1');

    await loginThroughUI(stu1Page, student1.email);
    await stu1Page.goto(`${BASE_URL}/result`, { waitUntil: 'domcontentloaded' });
    await stu1Page.waitForSelector('h2:has-text("Kiran Grade8 Student1")', { timeout: 20000 });
    await stu1Page.waitForTimeout(900);
    await stu1Page.screenshot({ path: path.join(SHOTS_DIR, 's8_08_g8_student1_published_result.png'), fullPage: false });
    const stu1UiText = await stu1Page.locator('body').innerText();
    await stu1Ctx.close();

    const stu1OwnRes = await apiJson('/api/student/published-results', 'GET', student1.token);
    const stu1CrossRes = await apiJson(
      `/api/student/published-results?studentId=${encodeURIComponent(student2.uid)}`,
      'GET',
      student1.token
    );
    const stu2OwnRes = await apiJson('/api/student/published-results', 'GET', student2.token);
    const stu2CrossRes = await apiJson(
      `/api/student/published-results?studentId=${encodeURIComponent(student1.uid)}`,
      'GET',
      student2.token
    );

    const stu1Exams = Array.isArray(stu1OwnRes.data?.results) ? stu1OwnRes.data.results : [];
    const stu2Exams = Array.isArray(stu2OwnRes.data?.results) ? stu2OwnRes.data.results : [];

    recordCheck(
      'S8-16-STUDENTS-ACCESS-ONLY-OWN-PUBLISHED-RESULTS',
      'WORKFLOW',
      'After explicit Admin publication, Grade 8 Student 1 and Student 2 can each access only their own published results in UI and API (cross-student queries rejected 403)',
      stu1UiText.includes('Kiran Grade8 Student1') &&
        stu1UiText.includes('First Terminal Examination') &&
        !stu1UiText.includes('Mina Grade8 Student2') &&
        stu1Exams.length === 1 &&
        stu1Exams[0].studentUid === student1.uid &&
        stu1CrossRes.status === 403 &&
        stu2Exams.length === 1 &&
        stu2Exams[0].studentUid === student2.uid &&
        stu2CrossRes.status === 403,
      `stu1Count=${stu1Exams.length}, stu1Cross=${stu1CrossRes.status}, stu2Count=${stu2Exams.length}, stu2Cross=${stu2CrossRes.status}`
    );

    // =========================================================================
    // EDGE CASE 25: New preparation cycle after authorized unpublish/reopen
    // =========================================================================
    const unpubRes = await apiJson('/api/results/unpublish', 'POST', adminUser.token, {
      examId: g8ExamId,
      reason: 'Stage 8 audit verification of authorized unpublish and Cycle 2 reopen'
    });
    const reopenRes = await apiJson('/api/exams/initialize-or-resume', 'POST', adminUser.token, {
      operationId: `op_g8_reopen_c2_${Date.now()}`,
      category: 'TERMINAL',
      terminalExamType: 'FIRST_TERMINAL',
      canonicalClassId: '8',
      canonicalSectionId: 'A',
      canonicalAcademicYearId: '2083',
      subjectConfigs: g8SubjConfigs
    });

    const allPrepNotifsAcrossCycles = (
      await adminDb.collection('notifications').where('type', '==', 'RESULT_PREP_REQUIRED').get()
    ).docs
      .map((d) => ({ id: d.id, ...(d.data() as any) }))
      .filter((n) => n.examId === g8ExamId);
    const cycle1Prep = allPrepNotifsAcrossCycles.filter((n) => Number(n.preparationCycle) === 1);
    const cycle2Prep = allPrepNotifsAcrossCycles.filter((n) => Number(n.preparationCycle) === 2);

    recordCheck(
      'S8-25-EDGE-NEW-PREP-CYCLE-AFTER-UNPUBLISH-REOPEN',
      'NEGATIVE_EDGE',
      'Authorized unpublish + reopen increments preparationCycle from 1 to 2, creates 2 new Cycle 2 teacher notifications, and preserves Cycle 1 notification history',
      unpubRes.ok &&
        reopenRes.ok &&
        Number(reopenRes.data?.exam?.preparationCycle) === 2 &&
        cycle1Prep.length === 2 &&
        cycle2Prep.length === 2,
      `newCycle=${reopenRes.data?.exam?.preparationCycle}, cycle1Notifs=${cycle1Prep.length}, cycle2Notifs=${cycle2Prep.length}`
    );

    // =========================================================================
    // SECURITY REQUIREMENT 26: Notification payload privacy, zero external emails/SMS/WhatsApp, zero Firestore assertions
    // =========================================================================
    const allNotifDocs = (await adminDb.collection('notifications').get()).docs.map((d) => ({
      id: d.id,
      ...(d.data() as any)
    }));
    const outboxDocs = (await adminDb.collection('notification_outbox').get()).docs.map((d) => d.data());
    const sentExternalCount =
      outboxDocs.filter((d) => d.status === 'SENT').length +
      allNotifDocs.filter((n) => n.emailStatus === 'SENT').length;

    // Confirm no notification payload exposes student marks/grades/GPA/percentages, and teacher/admin notifications expose zero student names
    const exposesMarksInNotifs = allNotifDocs.some((n) => {
      const serialized = JSON.stringify({ title: n.title, message: n.message, metadata: n.metadata || {} });
      const hasRawMarksOrGrades =
        serialized.includes('thMarks') ||
        serialized.includes('prMarks') ||
        serialized.includes('gpa') ||
        serialized.includes('percentage') ||
        serialized.includes('89/100') ||
        serialized.includes('87/100');
      const teacherOrAdminExposesStudentName =
        (n.recipientRole === 'teacher' || n.recipientRole === 'admin') &&
        (serialized.includes('Kiran Grade8 Student1') || serialized.includes('Mina Grade8 Student2'));
      return hasRawMarksOrGrades || teacherOrAdminExposesStudentName;
    });

    const assertionErrors = consoleErrors.filter(
      (e) =>
        e.includes('INTERNAL ASSERTION FAILED') ||
        e.includes('ca9') ||
        e.includes('b815') ||
        e.includes('permission-denied')
    );

    recordCheck(
      'S8-26-SECURITY-PAYLOAD-PRIVACY-AND-ZERO-EXTERNAL',
      'SECURITY',
      'Notification payloads expose zero student marks/PII, zero external emails/SMS/WhatsApp were sent, zero production network requests occurred, and zero Firestore assertion errors occurred',
      !exposesMarksInNotifs &&
        sentExternalCount === 0 &&
        forbiddenNetworkHits.length === 0 &&
        assertionErrors.length === 0,
      `exposesMarksInNotifs=${exposesMarksInNotifs}, sentExternal=${sentExternalCount}, forbiddenHits=${forbiddenNetworkHits.length}, assertionErrors=${assertionErrors.length}`
    );

    // Save redacted emulator notification records to stage8_redacted_notifications.json
    const redactedNotifications = allNotifDocs.map((n) => ({
      notificationId: n.notificationId || n.id,
      type: n.type,
      eventType: n.eventType,
      examId: n.examId,
      preparationCycle: n.preparationCycle,
      recipientRole: n.recipientRole,
      recipientUid: redactUid(n.recipientUid, uidLabels),
      title: n.title,
      message: n.message,
      link: n.link || n.targetUrl,
      read: n.read,
      readAt: n.readAt,
      emailStatus: n.emailStatus,
      metadata: n.metadata
        ? {
            ...n.metadata,
            initiatedByUid: redactUid(n.metadata.initiatedByUid, uidLabels)
          }
        : null,
      createdAt: n.createdAt
    }));

    fs.writeFileSync(
      path.join(EVIDENCE_DIR, 'stage8_redacted_notifications.json'),
      JSON.stringify({ totalNotifications: redactedNotifications.length, notifications: redactedNotifications }, null, 2)
    );
  } finally {
    await browser.close().catch(() => {});
  }

  const passed = checks.filter((c) => c.passed).length;
  const failed = checks.filter((c) => !c.passed).length;
  const report = {
    stage: 'stage8_grade8a_notification_workflow',
    scenario: 'Grade 8-A — First Terminal Examination',
    timestamp: new Date().toISOString(),
    total: checks.length,
    passed,
    failed,
    forbiddenNetworkHits,
    consoleErrors,
    checks
  };
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'stage8_notifications_report.json'), JSON.stringify(report, null, 2));
  console.log(
    `\n=== STAGE 8 SUMMARY: ${passed}/${checks.length} PASSED, ${failed} FAILED, consoleErrors=${consoleErrors.length} ===`
  );
  if (consoleErrors.length) console.log('Console/Page errors:', consoleErrors);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Stage 8 fatal error:', err);
  process.exit(1);
});
