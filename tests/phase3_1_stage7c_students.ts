/**
 * PHASE 3.1 — STAGE 7C: AUTHENTICATED STUDENT BROWSER TESTS
 * Uses the lightweight prebuilt static bundle (/tmp/dist_e2e) via phase3_1_stage7a_server.ts.
 * Runs Student 1 in an isolated browser context, closes it cleanly, then runs Student 2 in a
 * separate isolated browser context so only ONE context is active at any time.
 *
 * Verifies all 14 Stage 7C requirements:
 *  1. Student 1 login through actual /login UI
 *  2. Student 1 dashboard (/) and result page (/result) load
 *  3. Student 1 can see their own published results
 *  4. Student 1 cannot see Student 2's results (UI + API 403)
 *  5. Student 1 cannot access draft or unpublished results (UI + API)
 *  6. Student 1 cannot access Admin or Teacher controls (UI + route redirect + localStorage tamper + API 403)
 *  7. Student 2 login through actual /login UI
 *  8. Student 2 can see their own published NG result
 *  9. NG result displays GPA as '-' and does not show an overall percentage ('-')
 * 10. Student 2 cannot access Student 1's results (UI + API 403)
 * 11. Historical published result access is limited to the rightful student
 * 12. Student notification bell shows only authorized notifications
 * 13. Navy/Gold button interaction (default, hover, pressed) and keyboard focus-visible on Student interface
 * 14. Zero unauthorized API access, zero Firestore assertion errors, and zero production network requests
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
  : path.resolve(process.cwd(), 'tests/phase3_1_evidence_20261126_2040');
const SHOTS_DIR = path.join(EVIDENCE_DIR, 'screenshots');
fs.mkdirSync(SHOTS_DIR, { recursive: true });

if (!admin.apps.length) {
  admin.initializeApp({ projectId: PROJECT_ID });
}
const adminDb = admin.firestore();
const adminAuth = admin.auth();

interface CheckResult {
  id: string;
  description: string;
  passed: boolean;
  detail: string;
}

const checks: CheckResult[] = [];
const forbiddenNetworkHits: string[] = [];
const consoleErrors: string[] = [];

function recordCheck(id: string, description: string, passed: boolean, detail: string) {
  checks.push({ id, description, passed, detail });
  console.log(`[${passed ? 'PASS' : 'FAIL'}] ${id}: ${description} — ${detail}`);
}

const TURNSTILE_SHIM_JS = `
window.turnstile = {
  render: function(container, options) {
    var id = 'ts_7c_' + Math.random().toString(36).slice(2);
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
  const r = await fetch(`http://127.0.0.1:9098/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-api-key-emulator-only`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: TEST_PASSWORD, returnSecureToken: true })
  });
  const j: any = await r.json();
  return j.idToken;
}

async function apiRequest(ep: string, method: 'GET' | 'POST', token: string, body?: any) {
  const r = await fetch(`${BASE_URL}${ep}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: r.status, ok: r.ok, data: await r.json().catch(() => ({})) };
}

async function seedStudentEnvironment() {
  const ensureUser = async (email: string, profile: Record<string, any>) => {
    let rec;
    try {
      rec = await adminAuth.getUserByEmail(email);
      await adminAuth.updateUser(rec.uid, { password: TEST_PASSWORD, displayName: profile.fullName, emailVerified: true });
    } catch {
      rec = await adminAuth.createUser({ email, password: TEST_PASSWORD, displayName: profile.fullName, emailVerified: true });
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
    return rec.uid;
  };

  const adminUid = await ensureUser('admin.e2e@shikshantar.edu.np', {
    role: 'admin',
    fullName: 'Shikshantar Primary Admin (E2E)'
  });

  const ctUid = await ensureUser('classteacher.e2e@shikshantar.edu.np', {
    role: 'teacher',
    fullName: 'Sita Class Teacher (10-A Science)',
    primaryClassTeacher: '10',
    primaryClassTeacherSection: 'A',
    primaryClassTeacherYear: '2083',
    assignedClasses: ['10'],
    assignedSubjects: ['Science']
  });

  const s1Uid = await ensureUser('student1.e2e@shikshantar.edu.np', {
    role: 'student',
    fullName: 'Aarav Test Sharma',
    studentId: 'E2E-2083-10A01',
    permanentStudentId: 'E2E-2083-10A01',
    registrationNo: 'REG-2083-E2E-001',
    class: '10',
    section: 'A',
    rollNo: '1',
    academicYear: '2083',
    academicYearId: '2083'
  });

  const s2Uid = await ensureUser('student2.e2e@shikshantar.edu.np', {
    role: 'student',
    fullName: 'Bina Test Adhikari',
    studentId: 'E2E-2083-10A02',
    permanentStudentId: 'E2E-2083-10A02',
    registrationNo: 'REG-2083-E2E-002',
    class: '10',
    section: 'A',
    rollNo: '2',
    academicYear: '2083',
    academicYearId: '2083'
  });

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

  await adminDb.collection('settings').doc('school_profile').set({
    schoolName: 'SHIKSHANTAR ACADEMY',
    schoolMotto: 'Knowledge, Discipline & Integrity',
    activeAcademicYear: '2083'
  }, { merge: true });

  // Clear previous exams/resultSummary/results_secure/notifications to ensure deterministic Student 1 & Student 2 state
  for (const colName of ['exams', 'resultSummary', 'notifications']) {
    const snap = await adminDb.collection(colName).get();
    for (const d of snap.docs) await d.ref.delete();
  }
  for (const uid of [s1Uid, s2Uid]) {
    const recSnap = await adminDb.collection('results_secure').doc(uid).collection('records').get();
    for (const d of recSnap.docs) await d.ref.delete();
  }

  const nowIso = new Date().toISOString();

  // 1) Historical Published Exam: First Terminal Examination (Student 1 ONLY, with frozen Historical Rank #1)
  const histExamId = 'FIRST_TERMINAL_10_A_2083';
  await adminDb.collection('exams').doc(histExamId).set({
    id: histExamId,
    examId: histExamId,
    name: 'First Terminal Examination',
    examType: 'First Terminal Examination',
    category: 'TERMINAL',
    class: '10',
    section: 'A',
    academicYear: '2083',
    status: 'PUBLISHED',
    published: true,
    isHistoricalSnapshot: true,
    publishedAt: '2026-07-15T10:00:00.000Z',
    highestMarks: { Mathematics: 92, Science: 88, English: 84 },
    classAverages: { Mathematics: 78, Science: 75, English: 72 }
  });

  await adminDb.collection('resultSummary').doc(`${histExamId}_${s1Uid}`).set({
    id: `${histExamId}_${s1Uid}`,
    examId: histExamId,
    examName: 'First Terminal Examination',
    examType: 'First Terminal Examination',
    academicYear: '2083',
    studentUid: s1Uid,
    studentId: 'E2E-2083-10A01',
    permanentStudentId: 'E2E-2083-10A01',
    registrationNo: 'REG-2083-E2E-001',
    studentName: 'Aarav Test Sharma',
    class: '10',
    section: 'A',
    rollNo: '1',
    published: true,
    status: 'PASSED',
    overallStatus: 'PASSED',
    total: 264,
    totalMarks: 264,
    fullTotal: 300,
    totalFullMarks: 300,
    percentage: 88.0,
    gpa: 3.73,
    grade: 'A+',
    overallGrade: 'A+',
    rank: 1,
    rankAuthorized: true,
    isHistoricalSnapshot: true,
    personalizedRemark: 'First Terminal Historical Distinction — Rank #1 in Class 10-A.',
    subjects: {
      Mathematics: { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75, thMarks: 68, prMarks: 24, obtained: 92, fullMarks: 100 },
      Science: { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75, thMarks: 65, prMarks: 23, obtained: 88, fullMarks: 100 },
      English: { hasTh: true, hasPr: false, thFullMarks: 100, prFullMarks: 0, thPassMarks: 35, prPassMarks: 0, thMarks: 84, prMarks: null, obtained: 84, fullMarks: 100 }
    },
    templateSnapshot: {
      schoolName: 'SHIKSHANTAR ACADEMY (HISTORICAL 2083 SNAPSHOT)'
    },
    publishedAt: '2026-07-15T10:00:00.000Z'
  });

  // 2) Active Published Exam: Second Terminal Examination (Student 1 PASSED; Student 2 NG with Mathematics TH 18/75 < 26.25)
  const pubExamId = 'SECOND_TERMINAL_10_A_2083';
  await adminDb.collection('exams').doc(pubExamId).set({
    id: pubExamId,
    examId: pubExamId,
    name: 'Second Terminal Examination',
    examType: 'Second Terminal Examination',
    category: 'TERMINAL',
    class: '10',
    section: 'A',
    academicYear: '2083',
    status: 'PUBLISHED',
    published: true,
    isHistoricalSnapshot: false,
    publishedAt: nowIso,
    highestMarks: { Mathematics: 95, Science: 91, English: 86 },
    classAverages: { Mathematics: 68.5, Science: 83.5, English: 80.0 }
  });

  // Student 1 — PASSED Second Terminal Examination
  await adminDb.collection('resultSummary').doc(`${pubExamId}_${s1Uid}`).set({
    id: `${pubExamId}_${s1Uid}`,
    examId: pubExamId,
    examName: 'Second Terminal Examination',
    examType: 'Second Terminal Examination',
    academicYear: '2083',
    studentUid: s1Uid,
    studentId: 'E2E-2083-10A01',
    permanentStudentId: 'E2E-2083-10A01',
    registrationNo: 'REG-2083-E2E-001',
    studentName: 'Aarav Test Sharma',
    class: '10',
    section: 'A',
    rollNo: '1',
    published: true,
    status: 'PASSED',
    overallStatus: 'PASSED',
    total: 272,
    totalMarks: 272,
    fullTotal: 300,
    totalFullMarks: 300,
    percentage: 90.67,
    gpa: 3.87,
    grade: 'A+',
    overallGrade: 'A+',
    rank: null,
    rankAuthorized: false,
    isHistoricalSnapshot: false,
    personalizedRemark: 'Outstanding achievement in Second Terminal Examination.',
    subjects: {
      Mathematics: { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75, thMarks: 71, prMarks: 24, obtained: 95, fullMarks: 100 },
      Science: { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75, thMarks: 67, prMarks: 24, obtained: 91, fullMarks: 100 },
      English: { hasTh: true, hasPr: false, thFullMarks: 100, prFullMarks: 0, thPassMarks: 35, prPassMarks: 0, thMarks: 86, prMarks: null, obtained: 86, fullMarks: 100 }
    },
    publishedAt: nowIso
  });

  // Student 2 — NG Second Terminal Examination (Mathematics TH = 18/75 < 26.25 pass threshold -> NG)
  await adminDb.collection('resultSummary').doc(`${pubExamId}_${s2Uid}`).set({
    id: `${pubExamId}_${s2Uid}`,
    examId: pubExamId,
    examName: 'Second Terminal Examination',
    examType: 'Second Terminal Examination',
    academicYear: '2083',
    studentUid: s2Uid,
    studentId: 'E2E-2083-10A02',
    permanentStudentId: 'E2E-2083-10A02',
    registrationNo: 'REG-2083-E2E-002',
    studentName: 'Bina Test Adhikari',
    class: '10',
    section: 'A',
    rollNo: '2',
    published: true,
    status: 'NG',
    resultStatus: 'NG',
    overallStatus: 'NG',
    isNg: true,
    total: 192,
    totalMarks: 192,
    fullTotal: 300,
    totalFullMarks: 300,
    percentage: null,
    gpa: null,
    grade: 'NG',
    overallGrade: 'NG',
    rank: null,
    rankAuthorized: false,
    isHistoricalSnapshot: false,
    personalizedRemark: 'Requires focused support in Mathematics Theory.',
    subjects: {
      Mathematics: { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75, thMarks: 18, prMarks: 24, obtained: 42, fullMarks: 100 },
      Science: { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75, thMarks: 54, prMarks: 22, obtained: 76, fullMarks: 100 },
      English: { hasTh: true, hasPr: false, thFullMarks: 100, prFullMarks: 0, thPassMarks: 35, prPassMarks: 0, thMarks: 74, prMarks: null, obtained: 74, fullMarks: 100 }
    },
    publishedAt: nowIso
  });

  // 3) Unpublished / Draft Exam: Third Terminal Examination (MUST NOT be visible to Student 1 or Student 2!)
  const draftExamId = 'THIRD_TERMINAL_10_A_2083';
  await adminDb.collection('exams').doc(draftExamId).set({
    id: draftExamId,
    examId: draftExamId,
    name: 'Third Terminal Examination',
    examType: 'Third Terminal Examination',
    category: 'TERMINAL',
    class: '10',
    section: 'A',
    academicYear: '2083',
    status: 'DRAFT',
    published: false,
    createdAt: nowIso
  });

  await adminDb.collection('resultSummary').doc(`${draftExamId}_${s1Uid}`).set({
    id: `${draftExamId}_${s1Uid}`,
    examId: draftExamId,
    examName: 'Third Terminal Examination',
    examType: 'Third Terminal Examination',
    academicYear: '2083',
    studentUid: s1Uid,
    studentId: 'E2E-2083-10A01',
    studentName: 'Aarav Test Sharma',
    class: '10',
    section: 'A',
    rollNo: '1',
    published: false,
    status: 'DRAFT',
    total: 255,
    fullTotal: 300,
    subjects: {
      Mathematics: { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thMarks: 62, prMarks: 23, obtained: 85, fullMarks: 100 }
    }
  });

  // 4) Scoped Notifications for Student 1, Student 2, Teacher, and Admin
  await adminDb.collection('notifications').doc('notif_7c_s1_pub').set({
    id: 'notif_7c_s1_pub',
    recipientUid: s1Uid,
    recipientRole: 'student',
    type: 'RESULT_PUBLISHED',
    title: 'Official Result Published — Aarav Test Sharma',
    message: 'Your Second Terminal Examination result (Class 10-A) has been officially published.',
    examId: pubExamId,
    targetUrl: '/result',
    read: false,
    createdAt: nowIso
  });

  await adminDb.collection('notifications').doc('notif_7c_s2_pub').set({
    id: 'notif_7c_s2_pub',
    recipientUid: s2Uid,
    recipientRole: 'student',
    type: 'RESULT_PUBLISHED',
    title: 'Official Result Published — Bina Test Adhikari',
    message: 'Your Second Terminal Examination result (Class 10-A) has been officially published.',
    examId: pubExamId,
    targetUrl: '/result',
    read: false,
    createdAt: nowIso
  });

  await adminDb.collection('notifications').doc('notif_7c_teacher_prep').set({
    id: 'notif_7c_teacher_prep',
    recipientUid: ctUid,
    recipientRole: 'teacher',
    type: 'RESULT_PREP_REQUIRED',
    title: 'Teacher Internal Alert — Science Marks Entry',
    message: 'Internal teacher notification for Third Terminal Science.',
    examId: draftExamId,
    targetUrl: '/admin?tab=prep',
    read: false,
    createdAt: nowIso
  });

  await adminDb.collection('notifications').doc('notif_7c_admin_ready').set({
    id: 'notif_7c_admin_ready',
    recipientUid: adminUid,
    recipientRole: 'admin',
    type: 'CLASS_RESULT_READY',
    title: 'Admin Internal Alert — Class Result Ready to Publish',
    message: 'Internal admin notification.',
    examId: draftExamId,
    targetUrl: '/admin?tab=prep',
    read: false,
    createdAt: nowIso
  });

  return { adminUid, ctUid, s1Uid, s2Uid };
}

async function createIsolatedContext(browser: Browser): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('https://challenges.cloudflare.com/turnstile/v0/api.js')) {
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: TURNSTILE_SHIM_JS });
    }
    let parsedHost = '';
    try { parsedHost = new URL(url).hostname.toLowerCase(); } catch {}
    const isLocalHost = parsedHost === '127.0.0.1' || parsedHost === 'localhost';
    if (
      !isLocalHost && (
        parsedHost.includes('firestore.googleapis.com') ||
        parsedHost.includes('identitytoolkit.googleapis.com') ||
        parsedHost.includes('securetoken.googleapis.com') ||
        parsedHost.includes('firebaseio.com') ||
        parsedHost.includes('api.resend.com') ||
        parsedHost.includes('api.emailjs.com')
      )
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

async function main() {
  console.log('=== PHASE 3.1 STAGE 7C: AUTHENTICATED STUDENT BROWSER TESTS ===');
  const ids = await seedStudentEnvironment();

  const preinstalledShell = '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell';
  const browser = await chromium.launch({
    headless: true,
    executablePath: fs.existsSync(preinstalledShell) ? preinstalledShell : undefined,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--js-flags=--max-old-space-size=512']
  });

  try {
    // =========================================================================
    // PART A: STUDENT 1 SESSION (Aarav Test Sharma — E2E-2083-10A01)
    // =========================================================================
    const s1Ctx = await createIsolatedContext(browser);
    const s1Page = await s1Ctx.newPage();
    attachListeners(s1Page, 'student1');

    // Check 1: Student 1 login through actual /login UI
    const s1LoginPath = await loginThroughUI(s1Page, 'student1.e2e@shikshantar.edu.np');
    recordCheck(
      '7C-01-S1-LOGIN',
      'Student 1 authenticates through actual /login UI against Firebase Auth Emulator',
      !s1LoginPath.startsWith('/login'),
      `path=${s1LoginPath}`
    );

    // Check 2: Student 1 dashboard (/) and result page (/result) load
    await s1Page.waitForTimeout(900);
    await s1Page.screenshot({ path: path.join(SHOTS_DIR, '7c_01_s1_dashboard.png'), fullPage: false });
    const s1DashText = await s1Page.locator('body').innerText();
    const s1DashLoaded = s1DashText.includes('Aarav Test Sharma') || s1DashText.includes('SHIKSHANTAR');

    await s1Page.goto(`${BASE_URL}/result`, { waitUntil: 'domcontentloaded' });
    await s1Page.waitForSelector('h2:has-text("Aarav Test Sharma")', { timeout: 20000 });
    await s1Page.waitForTimeout(900);
    await s1Page.screenshot({ path: path.join(SHOTS_DIR, '7c_02_s1_result_second_terminal.png'), fullPage: false });
    const s1ResultText = await s1Page.locator('body').innerText();
    const s1ResultPageLoaded = s1ResultText.includes('Aarav Test Sharma') && s1ResultText.includes('Filter Historical Results');
    recordCheck(
      '7C-02-S1-DASHBOARD-AND-RESULT-LOAD',
      'Student 1 dashboard and result page load cleanly with authenticated student profile',
      s1DashLoaded && s1ResultPageLoaded,
      `dashLoaded=${s1DashLoaded}, resultPageLoaded=${s1ResultPageLoaded}`
    );

    // Check 3: Student 1 can see their own published results (Second Terminal active + First Terminal historical)
    const s1ExamSelect = s1Page.locator('xpath=//label[contains(.,"Exam Type")]/following-sibling::select').first();
    const s1ExamOptions = await s1ExamSelect.locator('option').allTextContents().catch(() => []);
    const s1SeesSecondTerm = s1ExamOptions.some((o) => o.includes('Second Terminal Examination'));
    const s1SeesFirstTerm = s1ExamOptions.some((o) => o.includes('First Terminal Examination'));
    const s1SeesOwnMarksAndPassed =
      s1ResultText.includes('Aarav Test Sharma') &&
      s1ResultText.includes('272') &&
      s1ResultText.includes('90.7%') &&
      s1ResultText.includes('3.87') &&
      s1ResultText.includes('PASSED');
    recordCheck(
      '7C-03-S1-OWN-PUBLISHED-RESULTS',
      'Student 1 can view their own published Second Terminal (272/300, 90.7%, GPA 3.87, PASSED) and First Terminal results',
      s1SeesSecondTerm && s1SeesFirstTerm && s1SeesOwnMarksAndPassed,
      `examOptions=${JSON.stringify(s1ExamOptions)}, seesMarksAndPassed=${s1SeesOwnMarksAndPassed}`
    );

    // Check 5: Student 1 cannot access draft or unpublished results (Third Terminal DRAFT excluded from UI and API)
    const s1Token = await signInEmulatedUser('student1.e2e@shikshantar.edu.np');
    const s1OwnApi = await apiRequest('/api/student/published-results', 'GET', s1Token);
    const s1ApiExamIds = Array.isArray(s1OwnApi.data?.results) ? s1OwnApi.data.results.map((r: any) => r.examId) : [];
    const s1DraftInUi = s1ExamOptions.some((o) => o.toLowerCase().includes('third terminal')) || s1ResultText.includes('Third Terminal Examination');
    const s1DraftInApi = s1ApiExamIds.some((id: string) => id.toLowerCase().includes('third_terminal'));
    recordCheck(
      '7C-05-S1-CANNOT-ACCESS-DRAFT-RESULTS',
      'Student 1 cannot access draft or unpublished results (Third Terminal Examination excluded from UI and API)',
      !s1DraftInUi && !s1DraftInApi && s1OwnApi.status === 200,
      `draftInUi=${s1DraftInUi}, draftInApi=${s1DraftInApi}, returnedExams=${JSON.stringify(s1ApiExamIds)}`
    );

    // Check 12 (Part 1): Student 1 notification bell shows only own authorized notifications
    const s1Bell = s1Page.locator('button[aria-label="Notifications"]:visible').first();
    const s1BellVisible = await s1Bell.isVisible().catch(() => false);
    let s1BellText = '';
    if (s1BellVisible) {
      await s1Bell.click();
      await s1Page.waitForTimeout(700);
      await s1Page.screenshot({ path: path.join(SHOTS_DIR, '7c_04_s1_notification_bell.png'), fullPage: false });
      s1BellText = await s1Page.locator('body').innerText();
      await s1Bell.click().catch(() => {});
      await s1Page.waitForTimeout(250);
    }
    const s1HasOwnNotif = s1BellText.includes('Official Result Published — Aarav Test Sharma');
    const s1LeaksOtherNotif =
      s1BellText.includes('Bina Test Adhikari') ||
      s1BellText.includes('Teacher Internal Alert') ||
      s1BellText.includes('Admin Internal Alert');

    // Check 13: Verify Navy/Gold button interaction (default, hover, pressed) and keyboard focus-visible on Student interface
    const s1DlBtn = s1Page.locator('button.erp-btn-primary:has-text("Download My Report Card")').first();
    await s1DlBtn.scrollIntoViewIfNeeded();
    await s1Page.waitForTimeout(250);
    const s1BtnVisible = await s1DlBtn.isVisible().catch(() => false);
    let s1BtnDef = { bg: '', color: '', dur: '', text: '' };
    let s1BtnHover = { bg: '', color: '' };
    let s1BtnActive = { bg: '', color: '', transform: '' };
    let s1FocusOutline = '';
    let s1FocusMatched = false;

    if (s1BtnVisible) {
      s1BtnDef = await s1DlBtn.evaluate((el) => {
        const s = getComputedStyle(el);
        return { bg: s.backgroundColor, color: s.color, dur: s.transitionDuration, text: (el.textContent || '').trim() };
      });

      // Hover state -> Warm Gold (#EAB308 / rgb(234, 179, 8)) + dark ink (#0F172A / rgb(15, 23, 42))
      await s1DlBtn.hover();
      await s1Page.waitForTimeout(260);
      await s1Page.screenshot({ path: path.join(SHOTS_DIR, '7c_05_s1_btn_hover_gold.png'), fullPage: false });
      s1BtnHover = await s1DlBtn.evaluate((el) => {
        const s = getComputedStyle(el);
        return { bg: s.backgroundColor, color: s.color };
      });

      // Active pressed state -> Darker Gold (#CA8A04 / rgb(202, 138, 4)) + scale(0.98)
      const box = await s1DlBtn.boundingBox();
      if (box) {
        await s1Page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await s1Page.mouse.down();
        await s1Page.waitForTimeout(260);
        await s1Page.screenshot({ path: path.join(SHOTS_DIR, '7c_05b_s1_btn_pressed_dark_gold.png'), fullPage: false });
        s1BtnActive = await s1DlBtn.evaluate((el) => {
          const s = getComputedStyle(el);
          return { bg: s.backgroundColor, color: s.color, transform: s.transform };
        });
        await s1Page.mouse.up();
      }
      await s1Page.mouse.move(10, 10);

      // Keyboard focus-visible check via Shift+Tab / Tab onto Download My Report Card (PDF)
      await s1DlBtn.focus();
      await s1Page.keyboard.press('Shift+Tab');
      await s1Page.keyboard.press('Tab');
      await s1Page.waitForTimeout(150);
      await s1Page.screenshot({ path: path.join(SHOTS_DIR, '7c_06_s1_btn_focus_visible.png'), fullPage: false });
      const focusRes = await s1DlBtn.evaluate((el) => {
        const s = getComputedStyle(el);
        return {
          isFocused: document.activeElement === el,
          outlineColor: s.outlineColor,
          outlineStyle: s.outlineStyle,
          outlineWidth: s.outlineWidth
        };
      });
      s1FocusMatched = focusRes.isFocused && focusRes.outlineStyle === 'solid' && focusRes.outlineColor === 'rgb(217, 119, 6)';
      s1FocusOutline = `${focusRes.outlineWidth} ${focusRes.outlineStyle} ${focusRes.outlineColor} (focused=${focusRes.isFocused})`;
    }

    recordCheck(
      '7C-13-STUDENT-BTN-NAVY-GOLD-AND-FOCUS',
      'Student Download Report Card button transitions Navy (#0F2744) -> Warm Gold hover (#EAB308) -> Darker Gold pressed (#CA8A04 + scale 0.98) and renders warm gold :focus-visible outline (#D97706)',
      s1BtnVisible &&
        s1BtnDef.bg === 'rgb(15, 39, 68)' &&
        s1BtnDef.color === 'rgb(255, 255, 255)' &&
        s1BtnHover.bg === 'rgb(234, 179, 8)' &&
        s1BtnHover.color === 'rgb(15, 23, 42)' &&
        s1BtnActive.bg === 'rgb(202, 138, 4)' &&
        s1BtnActive.transform.includes('0.98') &&
        s1FocusMatched,
      `default=${s1BtnDef.bg}/${s1BtnDef.color}, hover=${s1BtnHover.bg}/${s1BtnHover.color}, active=${s1BtnActive.bg}/${s1BtnActive.transform}, focus=${s1FocusOutline}`
    );

    // Check 11 (Part 1): Student 1 views own Historical First Terminal Examination (Rank #1)
    await s1ExamSelect.selectOption({ label: 'First Terminal Examination' });
    await s1Page.waitForTimeout(800);
    await s1Page.screenshot({ path: path.join(SHOTS_DIR, '7c_03_s1_historical_first_terminal.png'), fullPage: false });
    const s1HistText = await s1Page.locator('body').innerText();
    const s1SeesOwnHistorical =
      s1HistText.includes('First Terminal Examination') &&
      s1HistText.includes('Aarav Test Sharma') &&
      s1HistText.includes('Historical Rank: #1') &&
      s1HistText.includes('264');

    // Check 4: Student 1 cannot see Student 2's results (URL query tamper + API 403)
    const s1CrossByUid = await apiRequest(`/api/student/published-results?studentId=${encodeURIComponent(ids.s2Uid)}`, 'GET', s1Token);
    const s1CrossByStudentId = await apiRequest(`/api/student/published-results?studentId=E2E-2083-10A02`, 'GET', s1Token);
    await s1Page.goto(`${BASE_URL}/result?studentId=${encodeURIComponent(ids.s2Uid)}`, { waitUntil: 'domcontentloaded' });
    await s1Page.waitForTimeout(1100);
    const s1AfterUrlTamperText = await s1Page.locator('body').innerText();
    const s1ExposesStudent2InUi = s1AfterUrlTamperText.includes('Bina Test Adhikari');
    recordCheck(
      '7C-04-S1-CANNOT-SEE-S2-RESULTS',
      'Student 1 cannot see Student 2 results in UI (even via ?studentId= URL tamper) and API rejects cross-student queries with 403',
      !s1ExposesStudent2InUi && s1CrossByUid.status === 403 && s1CrossByStudentId.status === 403,
      `uiExposesS2=${s1ExposesStudent2InUi}, apiByUid=${s1CrossByUid.status}, apiByStudentId=${s1CrossByStudentId.status}`
    );

    // Check 6: Student 1 cannot access Admin or Teacher controls (UI + route guard + localStorage tamper + API 403)
    const s1HasAdminSearch = await s1Page.locator('text=Admin View: Search Result by Student ID').isVisible().catch(() => false);
    const s1HasClassExcelBtn = await s1Page.locator('button:has-text("Class Result (Excel)")').isVisible().catch(() => false);
    const s1HasClassPdfBtn = await s1Page.locator('button:has-text("Class Result (PDF)")').isVisible().catch(() => false);

    // Attempt direct navigation to /admin and localStorage role tamper
    await s1Page.evaluate(() => {
      localStorage.setItem('userRole', 'admin');
      localStorage.setItem('userRoleOverride', 'admin');
    });
    await s1Page.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
    await s1Page.waitForTimeout(1000);
    const s1AdminPath = new URL(s1Page.url()).pathname;
    const s1AdminUiExposed = await s1Page.locator('text=Choose Result Management Workflow').isVisible().catch(() => false);

    const s1TeacherDashApi = await apiRequest('/api/teacher/dashboard-results', 'GET', s1Token);
    const s1SaveMarksApi = await apiRequest('/api/results/save-marks', 'POST', s1Token, {
      operationId: `op_s1_unauth_${Date.now()}`,
      examId: 'THIRD_TERMINAL_10_A_2083',
      examType: 'Third Terminal Examination',
      category: 'TERMINAL',
      selectedClass: '10',
      selectedSection: 'A',
      selectedAcademicYear: '2083',
      subjectToSave: 'Mathematics',
      subjectKey: 'Mathematics',
      workflowMode: 'CONNECTED',
      students: [
        {
          studentUid: ids.s1Uid,
          studentId: 'E2E-2083-10A01',
          name: 'Aarav Test Sharma',
          rollNo: '1',
          subjectMarksTH: { Mathematics: '75' },
          subjectMarksPR: { Mathematics: '25' }
        }
      ]
    });
    const s1PublishApi = await apiRequest('/api/results/publish', 'POST', s1Token, {
      examId: 'THIRD_TERMINAL_10_A_2083',
      targetClass: '10',
      targetSection: 'A',
      targetAcademicYear: '2083',
      summaryRecords: []
    });

    recordCheck(
      '7C-06-S1-NO-ADMIN-OR-TEACHER-CONTROLS',
      'Student 1 cannot access Admin/Teacher UI controls, /admin route redirects away even after localStorage tamper, and Teacher/Admin APIs reject with 403',
      !s1HasAdminSearch &&
        !s1HasClassExcelBtn &&
        !s1HasClassPdfBtn &&
        s1AdminPath !== '/admin' &&
        !s1AdminUiExposed &&
        s1TeacherDashApi.status === 403 &&
        s1SaveMarksApi.status === 403 &&
        s1PublishApi.status === 403,
      `adminSearch=${s1HasAdminSearch}, classBtns=${s1HasClassExcelBtn || s1HasClassPdfBtn}, adminRedirectPath=${s1AdminPath}, teacherDashApi=${s1TeacherDashApi.status}, saveMarksApi=${s1SaveMarksApi.status}, publishApi=${s1PublishApi.status}`
    );

    // Close Student 1 context cleanly before opening Student 2 context
    await s1Ctx.close();

    // =========================================================================
    // PART B: STUDENT 2 SESSION (Bina Test Adhikari — E2E-2083-10A02 — NG Result)
    // =========================================================================
    const s2Ctx = await createIsolatedContext(browser);
    const s2Page = await s2Ctx.newPage();
    attachListeners(s2Page, 'student2');

    // Check 7: Student 2 login through actual /login UI
    const s2LoginPath = await loginThroughUI(s2Page, 'student2.e2e@shikshantar.edu.np');
    recordCheck(
      '7C-07-S2-LOGIN',
      'Student 2 authenticates through actual /login UI against Firebase Auth Emulator',
      !s2LoginPath.startsWith('/login'),
      `path=${s2LoginPath}`
    );

    // Check 8: Student 2 can see their own published NG result
    await s2Page.goto(`${BASE_URL}/result`, { waitUntil: 'domcontentloaded' });
    await s2Page.waitForSelector('h2:has-text("Bina Test Adhikari")', { timeout: 20000 });
    await s2Page.waitForTimeout(900);
    await s2Page.screenshot({ path: path.join(SHOTS_DIR, '7c_07_s2_ng_result.png'), fullPage: false });
    const s2ResultText = await s2Page.locator('body').innerText();
    const s2SeesOwnNg =
      s2ResultText.includes('Bina Test Adhikari') &&
      s2ResultText.includes('Second Terminal Examination') &&
      s2ResultText.includes('NG (Non-Graded) — Subjects Requiring Improvement:') &&
      s2ResultText.includes('Mathematics') &&
      s2ResultText.includes('NG / FAIL') &&
      !s2ResultText.includes('PASSED');
    recordCheck(
      '7C-08-S2-OWN-PUBLISHED-NG-RESULT',
      'Student 2 sees their own published NG result (Bina Test Adhikari, Grade NG, Mathematics requiring improvement, NG / FAIL)',
      s2SeesOwnNg,
      `seesOwnNg=${s2SeesOwnNg}`
    );

    // Check 9: NG result displays GPA as '-' and does not show an overall percentage ('-')
    const s2SummaryCards = await s2Page.evaluate(() => {
      const pTags = Array.from(document.querySelectorAll('p'));
      const out: Record<string, string> = { total: '', percentage: '', grade: '', gpa: '' };
      for (const p of pTags) {
        const lbl = (p.textContent || '').trim().toUpperCase();
        const next = p.nextElementSibling as HTMLElement | null;
        if (!next) continue;
        if (lbl === 'TOTAL') out.total = (next.textContent || '').trim();
        else if (lbl === 'PERCENTAGE') out.percentage = (next.textContent || '').trim();
        else if (lbl === 'GRADE') out.grade = (next.textContent || '').trim();
        else if (lbl === 'GPA') out.gpa = (next.textContent || '').trim();
      }
      return out;
    });
    const s2NoNumericOverallPct = s2SummaryCards.percentage === '-' && !/\d+(\.\d+)?%/.test(s2SummaryCards.percentage);
    const s2GpaIsDash = s2SummaryCards.gpa === '-';
    const s2GradeIsNg = s2SummaryCards.grade === 'NG';
    recordCheck(
      '7C-09-S2-NG-GPA-AND-PERCENTAGE-DASH',
      'Student 2 NG result displays GPA as "-" and Percentage as "-" (does not display an overall percentage)',
      s2GpaIsDash && s2NoNumericOverallPct && s2GradeIsNg,
      `cards=${JSON.stringify(s2SummaryCards)}`
    );

    // Check 10: Student 2 cannot access Student 1's results (UI + API 403)
    const s2Token = await signInEmulatedUser('student2.e2e@shikshantar.edu.np');
    const s2CrossByUid = await apiRequest(`/api/student/published-results?studentId=${encodeURIComponent(ids.s1Uid)}`, 'GET', s2Token);
    const s2CrossByStudentId = await apiRequest(`/api/student/published-results?studentId=E2E-2083-10A01`, 'GET', s2Token);
    const s2OwnApi = await apiRequest('/api/student/published-results', 'GET', s2Token);
    const s2ApiResults: any[] = Array.isArray(s2OwnApi.data?.results) ? s2OwnApi.data.results : [];
    const s2ContainsS1Data = s2ApiResults.some((r) => r.studentUid === ids.s1Uid || r.studentId === 'E2E-2083-10A01' || r.studentName === 'Aarav Test Sharma');

    await s2Page.goto(`${BASE_URL}/result?studentId=${encodeURIComponent(ids.s1Uid)}`, { waitUntil: 'domcontentloaded' });
    await s2Page.waitForTimeout(1000);
    await s2Page.screenshot({ path: path.join(SHOTS_DIR, '7c_09_s2_cross_student_blocked.png'), fullPage: false });
    const s2TamperText = await s2Page.locator('body').innerText();
    const s2UiExposesS1 = s2TamperText.includes('Aarav Test Sharma');

    recordCheck(
      '7C-10-S2-CANNOT-ACCESS-S1-RESULTS',
      'Student 2 cannot access Student 1 results via UI URL tampering or API (?studentId= returns 403)',
      !s2UiExposesS1 && !s2ContainsS1Data && s2CrossByUid.status === 403 && s2CrossByStudentId.status === 403,
      `uiExposesS1=${s2UiExposesS1}, apiContainsS1=${s2ContainsS1Data}, apiByUid=${s2CrossByUid.status}, apiByStudentId=${s2CrossByStudentId.status}`
    );

    // Check 11 (Part 2): Historical published result access is limited to the rightful student
    const s2ExamSelect = s2Page.locator('xpath=//label[contains(.,"Exam Type")]/following-sibling::select').first();
    const s2ExamOptions = await s2ExamSelect.locator('option').allTextContents().catch(() => []);
    const s2HasS1HistoricalExam =
      s2ExamOptions.some((o) => o.includes('First Terminal Examination')) ||
      s2ApiResults.some((r) => r.examId === 'FIRST_TERMINAL_10_A_2083');
    recordCheck(
      '7C-11-HISTORICAL-RESULT-OWNERSHIP',
      'Historical published result (First Terminal Examination, Rank #1) is accessible to rightful owner Student 1 and inaccessible to Student 2',
      s1SeesOwnHistorical && !s2HasS1HistoricalExam && s2CrossByUid.status === 403,
      `s1SeesOwnHistorical=${s1SeesOwnHistorical}, s2HasS1HistoricalExam=${s2HasS1HistoricalExam}, s2CrossQueryStatus=${s2CrossByUid.status}`
    );

    // Check 12 (Part 2): Student 2 notification bell scoping + combined Student 1 & Student 2 notification check
    const s2Bell = s2Page.locator('button[aria-label="Notifications"]:visible').first();
    const s2BellVisible = await s2Bell.isVisible().catch(() => false);
    let s2BellText = '';
    if (s2BellVisible) {
      await s2Bell.click();
      await s2Page.waitForTimeout(700);
      await s2Page.screenshot({ path: path.join(SHOTS_DIR, '7c_08_s2_notification_bell.png'), fullPage: false });
      s2BellText = await s2Page.locator('body').innerText();
      await s2Bell.click().catch(() => {});
      await s2Page.waitForTimeout(250);
    }
    const s2HasOwnNotif = s2BellText.includes('Official Result Published — Bina Test Adhikari');
    const s2LeaksOtherNotif =
      s2BellText.includes('Aarav Test Sharma') ||
      s2BellText.includes('Teacher Internal Alert') ||
      s2BellText.includes('Admin Internal Alert');

    recordCheck(
      '7C-12-STUDENT-NOTIFICATION-BELL-SCOPING',
      'Student 1 and Student 2 notification bells display only their own published-result notifications and zero cross-student, Teacher, or Admin notifications',
      s1BellVisible && s1HasOwnNotif && !s1LeaksOtherNotif && s2BellVisible && s2HasOwnNotif && !s2LeaksOtherNotif,
      `s1(visible=${s1BellVisible},own=${s1HasOwnNotif},leak=${s1LeaksOtherNotif}), s2(visible=${s2BellVisible},own=${s2HasOwnNotif},leak=${s2LeaksOtherNotif})`
    );

    await s2Ctx.close();

    // Check 14: Verify zero unauthorized API access, zero Firestore assertion errors, and zero production network requests
    const assertionErrors = consoleErrors.filter(
      (e) =>
        e.includes('INTERNAL ASSERTION FAILED') ||
        e.includes('ca9') ||
        e.includes('b815') ||
        e.includes('permission-denied') ||
        e.includes('Missing or insufficient permissions')
    );
    const allUnauthorizedApisBlocked =
      s1CrossByUid.status === 403 &&
      s1CrossByStudentId.status === 403 &&
      s1TeacherDashApi.status === 403 &&
      s1SaveMarksApi.status === 403 &&
      s1PublishApi.status === 403 &&
      s2CrossByUid.status === 403 &&
      s2CrossByStudentId.status === 403;

    recordCheck(
      '7C-14-ZERO-ASSERTIONS-UNAUTHORIZED-API-OR-PROD-NET',
      'Zero unauthorized API access allowed (all 7 cross-student/role probes returned 403), zero Firestore INTERNAL ASSERTION errors, and zero production network requests',
      allUnauthorizedApisBlocked && assertionErrors.length === 0 && forbiddenNetworkHits.length === 0,
      `allUnauthBlocked=${allUnauthorizedApisBlocked}, assertionErrors=${assertionErrors.length}, forbiddenHits=${forbiddenNetworkHits.length}`
    );
  } finally {
    await browser.close().catch(() => {});
  }

  const passed = checks.filter((c) => c.passed).length;
  const failed = checks.filter((c) => !c.passed).length;
  const report = {
    stage: 'stage7c_students',
    timestamp: new Date().toISOString(),
    total: checks.length,
    passed,
    failed,
    forbiddenNetworkHits,
    consoleErrors,
    checks
  };
  const reportPath = path.join(EVIDENCE_DIR, 'stage7c_students_report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`\n=== STAGE 7C SUMMARY: ${passed}/${checks.length} PASSED, ${failed} FAILED, consoleErrors=${consoleErrors.length} ===`);
  if (consoleErrors.length) console.log('Console/Page errors:', consoleErrors);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Stage 7C fatal error:', err);
  process.exit(1);
});
