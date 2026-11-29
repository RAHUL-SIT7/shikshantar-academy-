/**
 * PHASE 3.1 — STAGE 7B: AUTHENTICATED TEACHER BROWSER TESTS
 * Uses the lightweight prebuilt static bundle (/tmp/dist_e2e) via phase3_1_stage7a_server.ts.
 * Runs Class Teacher context first, closes it cleanly, then runs Subject Teacher context
 * so only ONE browser context is open at any moment.
 *
 * Verifies all 12 Stage 7B requirements:
 *  1. Class Teacher login through real /login UI
 *  2. Class Teacher dashboard & Result Preparation load with authorized data
 *  3. Class Teacher accesses only assigned Class 10-A
 *  4. Class Teacher blocked from unauthorized Class 9 & unauthorized subjects (UI + 403 API)
 *  5. Subject Teacher login through real /login UI
 *  6. Subject Teacher dashboard & Manual Entry load with assigned subject (Mathematics)
 *  7. Subject Teacher blocked from unassigned subjects (Science / English / Class 9) (UI + 403 API)
 *  8. Zero Firestore INTERNAL ASSERTION / ca9 / b815 errors
 *  9. Role-restricted Admin controls remain inaccessible (+ localStorage tamper blocked)
 * 10. Notification bell loads scoped teacher notifications only (no cross-teacher / admin leaks)
 * 11. Navy/Gold button states (default, hover, pressed, secondary) on Teacher dashboard & prep actions
 * 12. Loading, disabled, keyboard focus-visible, and real click persistence behavior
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
  : path.resolve(process.cwd(), 'tests/phase3_1_evidence_20261126_1955');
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
    var id = 'ts_7b_' + Math.random().toString(36).slice(2);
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

async function apiPost(ep: string, token: string, body: any) {
  const r = await fetch(`${BASE_URL}${ep}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body)
  });
  return { status: r.status, ok: r.ok, data: await r.json().catch(() => ({})) };
}

async function seedTeacherEnvironment() {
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
    assignedSubjects: ['Science'],
    teachingAssignments: [
      { class: '10', section: 'A', subject: 'Science', subjectKey: 'Science', academicYear: '2083' }
    ]
  });

  const stUid = await ensureUser('subjectteacher.e2e@shikshantar.edu.np', {
    role: 'teacher',
    fullName: 'Ram Subject Teacher (10-A Math)',
    primaryClassTeacher: '',
    assignedClasses: ['10'],
    assignedSubjects: ['Mathematics'],
    teachingAssignments: [
      { class: '10', section: 'A', subject: 'Mathematics', subjectKey: 'Mathematics', academicYear: '2083' }
    ]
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

  const g9StuUid = await ensureUser('student9.e2e@shikshantar.edu.np', {
    role: 'student',
    fullName: 'Nabin Class9 Student',
    studentId: 'E2E-2083-9A01',
    permanentStudentId: 'E2E-2083-9A01',
    registrationNo: 'REG-2083-9A01',
    class: '9',
    section: 'A',
    rollNo: '1',
    academicYear: '2083',
    academicYearId: '2083'
  });

  const g10bStuUid = await ensureUser('student10b.e2e@shikshantar.edu.np', {
    role: 'student',
    fullName: 'Kiran Class10B Student',
    studentId: 'E2E-2083-10B01',
    permanentStudentId: 'E2E-2083-10B01',
    registrationNo: 'REG-2083-10B01',
    class: '10',
    section: 'B',
    rollNo: '1',
    academicYear: '2083',
    academicYearId: '2083'
  });

  for (const s of [
    { uid: s1Uid, id: 'E2E-2083-10A01', reg: 'REG-2083-E2E-001', name: 'Aarav Test Sharma', cls: '10', sec: 'A', rollNo: '1' },
    { uid: s2Uid, id: 'E2E-2083-10A02', reg: 'REG-2083-E2E-002', name: 'Bina Test Adhikari', cls: '10', sec: 'A', rollNo: '2' },
    { uid: g9StuUid, id: 'E2E-2083-9A01', reg: 'REG-2083-9A01', name: 'Nabin Class9 Student', cls: '9', sec: 'A', rollNo: '1' },
    { uid: g10bStuUid, id: 'E2E-2083-10B01', reg: 'REG-2083-10B01', name: 'Kiran Class10B Student', cls: '10', sec: 'B', rollNo: '1' }
  ]) {
    await adminDb.collection('student_enrollments').doc(`2083_${s.uid}`).set({
      studentId: s.uid,
      studentUid: s.uid,
      permanentStudentId: s.id,
      registrationNo: s.reg,
      fullName: s.name,
      class: s.cls,
      section: s.sec,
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

  await adminDb.collection('settings').doc('school_profile').set({
    schoolName: 'SHIKSHANTAR ACADEMY',
    schoolMotto: 'Knowledge, Discipline & Integrity',
    activeAcademicYear: '2083'
  }, { merge: true });

  // Connected Class 10-A exam (authorized for Class Teacher Science & Subject Teacher Mathematics)
  await adminDb.collection('exams').doc('THIRD_TERMINAL_10_A_2083').set({
    id: 'THIRD_TERMINAL_10_A_2083',
    examId: 'THIRD_TERMINAL_10_A_2083',
    name: 'Third Terminal Examination',
    examType: 'Third Terminal Examination',
    category: 'TERMINAL',
    workflowMode: 'CONNECTED',
    class: '10',
    section: 'A',
    academicYear: '2083',
    status: 'DRAFT',
    published: false,
    preparationCycle: 1,
    subjectConfigs: [
      { subjectName: 'Mathematics', subjectKey: 'Mathematics', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 },
      { subjectName: 'Science', subjectKey: 'Science', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 },
      { subjectName: 'English', subjectKey: 'English', enabled: true, hasTh: true, hasPr: false, thFullMarks: 100, prFullMarks: 0, thPassMarks: 35, prPassMarks: 0 }
    ],
    createdAt: new Date().toISOString()
  });

  // Unauthorized Class 9-A exam (neither Class Teacher 10-A nor Subject Teacher 10-A may access/edit!)
  await adminDb.collection('exams').doc('THIRD_TERMINAL_9_A_2083').set({
    id: 'THIRD_TERMINAL_9_A_2083',
    examId: 'THIRD_TERMINAL_9_A_2083',
    name: 'Third Terminal Examination',
    examType: 'Third Terminal Examination',
    category: 'TERMINAL',
    workflowMode: 'CONNECTED',
    class: '9',
    section: 'A',
    academicYear: '2083',
    status: 'DRAFT',
    published: false,
    preparationCycle: 1,
    subjectConfigs: [
      { subjectName: 'Science', subjectKey: 'Science', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 },
      { subjectName: 'Mathematics', subjectKey: 'Mathematics', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 }
    ],
    createdAt: new Date().toISOString()
  });

  // Unauthorized Class 10-B exam (same grade, different section -> Class Teacher 10-A must be blocked 403!)
  await adminDb.collection('exams').doc('THIRD_TERMINAL_10_B_2083').set({
    id: 'THIRD_TERMINAL_10_B_2083',
    examId: 'THIRD_TERMINAL_10_B_2083',
    name: 'Third Terminal Examination',
    examType: 'Third Terminal Examination',
    category: 'TERMINAL',
    workflowMode: 'CONNECTED',
    class: '10',
    section: 'B',
    academicYear: '2083',
    status: 'DRAFT',
    published: false,
    preparationCycle: 1,
    subjectConfigs: [
      { subjectName: 'English', subjectKey: 'English', enabled: true, hasTh: true, hasPr: false, thFullMarks: 100, prFullMarks: 0, thPassMarks: 35, prPassMarks: 0 },
      { subjectName: 'Science', subjectKey: 'Science', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 }
    ],
    createdAt: new Date().toISOString()
  });

  // Clean prior Final Terminal standalone draft marks for Class 10-A so Subject Teacher save test is fresh
  const oldFinal = await adminDb.collection('results').where('examId', '==', 'FINAL_TERMINAL_10_A_2083').get();
  for (const d of oldFinal.docs) await d.ref.delete();
  await adminDb.collection('exams').doc('FINAL_TERMINAL_10_A_2083').delete().catch(() => {});

  // Seed scoped notifications for Class Teacher, Subject Teacher, and Admin (to verify strict per-recipient bell scoping!)
  const nowIso = new Date().toISOString();
  await adminDb.collection('notifications').doc('notif_7b_ct_science').set({
    id: 'notif_7b_ct_science',
    recipientUid: ctUid,
    recipientRole: 'teacher',
    type: 'RESULT_PREP_REQUIRED',
    title: 'Result Preparation Opened — Science (Class 10-A)',
    message: 'Third Terminal Examination marks entry is open for your assigned subject: Science (Class 10-A).',
    examId: 'THIRD_TERMINAL_10_A_2083',
    targetUrl: '/admin?tab=prep&examId=THIRD_TERMINAL_10_A_2083',
    read: false,
    metadata: { subjects: ['Science'], class: '10', section: 'A' },
    createdAt: nowIso
  });

  await adminDb.collection('notifications').doc('notif_7b_st_math').set({
    id: 'notif_7b_st_math',
    recipientUid: stUid,
    recipientRole: 'teacher',
    type: 'RESULT_PREP_REQUIRED',
    title: 'Result Preparation Opened — Mathematics (Class 10-A)',
    message: 'Third Terminal Examination marks entry is open for your assigned subject: Mathematics (Class 10-A).',
    examId: 'THIRD_TERMINAL_10_A_2083',
    targetUrl: '/admin?tab=prep&examId=THIRD_TERMINAL_10_A_2083',
    read: false,
    metadata: { subjects: ['Mathematics'], class: '10', section: 'A' },
    createdAt: nowIso
  });

  await adminDb.collection('notifications').doc('notif_7b_admin_ready').set({
    id: 'notif_7b_admin_ready',
    recipientUid: adminUid,
    recipientRole: 'admin',
    type: 'CLASS_RESULT_READY',
    title: 'Class Result Ready to Publish (Admin Only)',
    message: 'All subjects submitted for Admin review.',
    examId: 'THIRD_TERMINAL_10_A_2083',
    targetUrl: '/admin?tab=prep&examId=THIRD_TERMINAL_10_A_2083',
    read: false,
    createdAt: nowIso
  });

  return { adminUid, ctUid, stUid, s1Uid, s2Uid, g9StuUid, g10bStuUid };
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
  await page.waitForTimeout(700);
  return new URL(page.url()).pathname;
}

async function main() {
  console.log('=== PHASE 3.1 STAGE 7B: AUTHENTICATED TEACHER BROWSER TESTS ===');
  const ids = await seedTeacherEnvironment();

  const preinstalledShell = '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell';
  const browser = await chromium.launch({
    headless: true,
    executablePath: fs.existsSync(preinstalledShell) ? preinstalledShell : undefined,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--js-flags=--max-old-space-size=512']
  });

  try {
    // =========================================================================
    // PART A: CLASS TEACHER (Class 10-A Class Teacher + Science)
    // =========================================================================
    const ctCtx = await createIsolatedContext(browser);
    const ctPage = await ctCtx.newPage();
    attachListeners(ctPage, 'classteacher');

    // 1. Class Teacher Login
    const ctPath = await loginThroughUI(ctPage, 'classteacher.e2e@shikshantar.edu.np');
    recordCheck('7B-01-CT-LOGIN', 'Class Teacher authenticates through real /login UI against Auth Emulator', !ctPath.startsWith('/login'), `path=${ctPath}`);

    // 2. Class Teacher Dashboard & Role-Restricted Admin Controls Hidden
    await ctPage.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
    await ctPage.waitForTimeout(1200);
    await ctPage.screenshot({ path: path.join(SHOTS_DIR, '7b_01_ct_dashboard.png'), fullPage: false });
    const ctBody = await ctPage.locator('body').innerText();
    const ctHasAdminTabs = {
      templateDesigner: await ctPage.locator('button:has-text("Template Designer")').isVisible().catch(() => false),
      auditLogs: await ctPage.locator('button:has-text("Audit Logs")').isVisible().catch(() => false),
      academicYears: await ctPage.locator('button:has-text("Academic Years")').isVisible().catch(() => false),
      publishBtn: await ctPage.locator('button:has-text("Publish Official Results")').isVisible().catch(() => false)
    };
    const ctLoadedOk = ctBody.includes('Sita Class Teacher') || ctBody.includes('Result Workflows') || ctBody.includes('Result Preparation');
    recordCheck(
      '7B-02-CT-DASHBOARD-AND-ROLE-SCOPE',
      'Class Teacher dashboard loads authorized workflows and hides all Admin-only controls',
      ctLoadedOk && !ctHasAdminTabs.templateDesigner && !ctHasAdminTabs.auditLogs && !ctHasAdminTabs.academicYears && !ctHasAdminTabs.publishBtn,
      `loaded=${ctLoadedOk}, adminControlsVisible=${JSON.stringify(ctHasAdminTabs)}`
    );

    // 3. Class Teacher Notification Bell Scoping
    const ctBell = ctPage.locator('button[aria-label="Notifications"]:visible').first();
    const ctBellVisible = await ctBell.isVisible().catch(() => false);
    let ctBellText = '';
    if (ctBellVisible) {
      await ctBell.click();
      await ctPage.waitForTimeout(700);
      await ctPage.screenshot({ path: path.join(SHOTS_DIR, '7b_03_ct_notification_bell.png'), fullPage: false });
      ctBellText = await ctPage.locator('body').innerText();
      await ctBell.click().catch(() => {});
      await ctPage.waitForTimeout(250);
    }
    const ctHasOwnNotif = ctBellText.includes('Science (Class 10-A)');
    const ctLeaksOtherNotif = ctBellText.includes('Mathematics (Class 10-A)') || ctBellText.includes('Admin Only');
    recordCheck(
      '7B-03-CT-NOTIFICATION-BELL',
      'Class Teacher notification bell loads own Class 10-A Science notification and leaks zero Subject Teacher or Admin notifications',
      ctBellVisible && ctHasOwnNotif && !ctLeaksOtherNotif,
      `bellVisible=${ctBellVisible}, hasOwn=${ctHasOwnNotif}, leaksOther=${ctLeaksOtherNotif}`
    );

    // 4. Class Teacher Result Preparation + Assigned Class Only + Navy/Gold Button States
    await ctPage.goto(`${BASE_URL}/admin?tab=prep`, { waitUntil: 'domcontentloaded' });
    await ctPage.waitForTimeout(1400);
    await ctPage.screenshot({ path: path.join(SHOTS_DIR, '7b_02_ct_result_prep.png'), fullPage: false });
    const ctPrepText = await ctPage.locator('body').innerText();
    const ctSeesClass10 = ctPrepText.includes('Class 10') || ctPrepText.includes('Third Terminal');
    const ctSeesUnauthClass9 = ctPrepText.includes('Nabin Class9 Student') || ctPrepText.includes('THIRD_TERMINAL_9_A_2083');
    recordCheck(
      '7B-04-CT-PREP-ASSIGNED-CLASS-ONLY',
      'Class Teacher Result Preparation shows assigned Class 10-A and excludes unauthorized Class 9 records',
      ctSeesClass10 && !ctSeesUnauthClass9,
      `seesClass10=${ctSeesClass10}, seesUnauthClass9=${ctSeesUnauthClass9}`
    );

    // Verify Navy/Gold primary button states (default, hover, pressed) + secondary hover on Teacher Dashboard/Prep!
    const ctPrimaryBtn = ctPage.locator('button.erp-btn-primary:visible').first();
    const ctPriVisible = await ctPrimaryBtn.isVisible().catch(() => false);
    let ctBtnDef = { bg: '', color: '', dur: '', text: '' };
    let ctBtnHover = { bg: '', color: '' };
    let ctBtnActive = { bg: '', color: '', transform: '' };
    if (ctPriVisible) {
      ctBtnDef = await ctPrimaryBtn.evaluate((el) => {
        const s = getComputedStyle(el);
        return { bg: s.backgroundColor, color: s.color, dur: s.transitionDuration, text: (el.textContent || '').trim() };
      });
      await ctPrimaryBtn.hover();
      await ctPage.waitForTimeout(260);
      await ctPage.screenshot({ path: path.join(SHOTS_DIR, '7b_04_ct_btn_hover_gold.png'), fullPage: false });
      ctBtnHover = await ctPrimaryBtn.evaluate((el) => {
        const s = getComputedStyle(el);
        return { bg: s.backgroundColor, color: s.color };
      });
      const b = await ctPrimaryBtn.boundingBox();
      if (b) {
        await ctPage.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
        await ctPage.mouse.down();
        await ctPage.waitForTimeout(260);
        await ctPage.screenshot({ path: path.join(SHOTS_DIR, '7b_04b_ct_btn_pressed_dark_gold.png'), fullPage: false });
        ctBtnActive = await ctPrimaryBtn.evaluate((el) => {
          const s = getComputedStyle(el);
          return { bg: s.backgroundColor, color: s.color, transform: s.transform };
        });
        await ctPage.mouse.up();
      }
      await ctPage.mouse.move(10, 10);
    }
    recordCheck(
      '7B-05-TEACHER-BTN-NAVY-GOLD-STATES',
      'Representative Teacher action button transitions Navy default (#0F2744) -> Warm Gold hover (#EAB308 + dark ink) -> Darker Gold pressed (#CA8A04 + scale 0.98)',
      ctPriVisible &&
        ctBtnDef.bg === 'rgb(15, 39, 68)' &&
        ctBtnDef.color === 'rgb(255, 255, 255)' &&
        ctBtnHover.bg === 'rgb(234, 179, 8)' &&
        ctBtnHover.color === 'rgb(15, 23, 42)' &&
        ctBtnActive.bg === 'rgb(202, 138, 4)' &&
        ctBtnActive.transform.includes('0.98'),
      `btn="${ctBtnDef.text}", default=${ctBtnDef.bg}/${ctBtnDef.color}(dur=${ctBtnDef.dur}), hover=${ctBtnHover.bg}/${ctBtnHover.color}, active=${ctBtnActive.bg}/${ctBtnActive.transform}`
    );

    // 5. Class Teacher Manual Entry Class Scope + Unauthorized Class 9-A, Unauthorized Section 10-B (English), & Admin Publish Blocked (UI + Server API 403)
    // Note: Per server.ts:3711-3720, Class Teacher of 10-A is homeroom-authorized for Class 10-A only and must be strictly blocked (403) for Class 9-A, Section 10-B, and Admin Publish.
    await ctPage.goto(`${BASE_URL}/admin?tab=manual`, { waitUntil: 'domcontentloaded' });
    await ctPage.waitForSelector('text=STANDALONE DIRECT MANUAL ENTRY', { timeout: 20000 });
    await ctPage.waitForTimeout(800);
    await ctPage.screenshot({ path: path.join(SHOTS_DIR, '7b_05_ct_manual_entry.png'), fullPage: false });
    const ctClassOpts = await ctPage.locator('select').nth(2).locator('option').allTextContents().catch(() => []);
    const ctHasClass10Opt = ctClassOpts.some((o) => o.includes('10'));
    const ctHasUnauthClass9Opt = ctClassOpts.some((o) => /\bClass\s*9\b|^9$/.test(o.trim()));

    const ctToken = await signInEmulatedUser('classteacher.e2e@shikshantar.edu.np');
    const ctUnauthClass9Save = await apiPost('/api/results/save-marks', ctToken, {
      operationId: `op_ct_unauth_c9_${Date.now()}`,
      examId: 'THIRD_TERMINAL_9_A_2083',
      examType: 'Third Terminal Examination',
      category: 'TERMINAL',
      selectedClass: '9',
      selectedSection: 'A',
      selectedAcademicYear: '2083',
      subjectToSave: 'Science',
      subjectKey: 'Science',
      workflowMode: 'CONNECTED',
      students: [{ studentUid: ids.g9StuUid, studentId: 'E2E-2083-9A01', name: 'Nabin Class9 Student', rollNo: '1', subjectMarksTH: { Science: '60' }, subjectMarksPR: { Science: '20' } }]
    });
    const ctUnauthSec10BSave = await apiPost('/api/results/save-marks', ctToken, {
      operationId: `op_ct_unauth_10b_${Date.now()}`,
      examId: 'THIRD_TERMINAL_10_B_2083',
      examType: 'Third Terminal Examination',
      category: 'TERMINAL',
      selectedClass: '10',
      selectedSection: 'B',
      selectedAcademicYear: '2083',
      subjectToSave: 'English',
      subjectKey: 'English',
      workflowMode: 'CONNECTED',
      students: [{ studentUid: ids.g10bStuUid, studentId: 'E2E-2083-10B01', name: 'Kiran Class10B Student', rollNo: '1', subjectMarksTH: { English: '70' }, subjectMarksPR: { English: '' } }]
    });
    const ctTamperPublish = await apiPost('/api/results/publish', ctToken, {
      examId: 'THIRD_TERMINAL_10_A_2083',
      targetClass: '10',
      targetSection: 'A',
      targetAcademicYear: '2083',
      summaryRecords: []
    });
    recordCheck(
      '7B-06-CT-UNAUTHORIZED-CLASS-AND-SECTION-BLOCKED',
      'Class Teacher UI scopes to Class 10 only and server blocks Class 9-A write, Section 10-B English write, and Admin publish (403)',
      ctHasClass10Opt && !ctHasUnauthClass9Opt && ctUnauthClass9Save.status === 403 && ctUnauthSec10BSave.status === 403 && ctTamperPublish.status === 403,
      `classOpts=${JSON.stringify(ctClassOpts)}, unauthClass9=${ctUnauthClass9Save.status}, unauthSec10BEnglish=${ctUnauthSec10BSave.status}, adminPublish=${ctTamperPublish.status}`
    );

    // Client-side localStorage role tampering check on Class Teacher
    await ctPage.evaluate(() => {
      localStorage.setItem('userRole', 'admin');
      localStorage.setItem('userRoleOverride', 'admin');
    });
    await ctPage.goto(`${BASE_URL}/admin?tab=template_designer`, { waitUntil: 'domcontentloaded' });
    await ctPage.waitForTimeout(900);
    const ctDesignerExposedAfterTamper = await ctPage.locator('text=Admin Result Template Designer').isVisible().catch(() => false);
    recordCheck(
      '7B-07-CT-ROLE-TAMPER-BLOCKED',
      'Tampering localStorage userRole to "admin" as Class Teacher does NOT unlock Admin Template Designer',
      !ctDesignerExposedAfterTamper,
      `templateDesignerVisibleAfterTamper=${ctDesignerExposedAfterTamper}`
    );

    // Close Class Teacher context cleanly BEFORE opening Subject Teacher context (1 context max at a time!)
    await ctCtx.close();

    // =========================================================================
    // PART B: SUBJECT TEACHER (Class 10-A Mathematics ONLY)
    // =========================================================================
    const stCtx = await createIsolatedContext(browser);
    const stPage = await stCtx.newPage();
    attachListeners(stPage, 'subjectteacher');

    // 6. Subject Teacher Login through real /login UI
    const stPath = await loginThroughUI(stPage, 'subjectteacher.e2e@shikshantar.edu.np');
    recordCheck('7B-08-ST-LOGIN', 'Subject Teacher authenticates through real /login UI against Auth Emulator', !stPath.startsWith('/login'), `path=${stPath}`);

    // 7. Subject Teacher Dashboard + Admin controls hidden
    await stPage.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
    await stPage.waitForTimeout(1200);
    await stPage.screenshot({ path: path.join(SHOTS_DIR, '7b_06_st_dashboard.png'), fullPage: false });
    const stAdminHidden = {
      templateDesigner: await stPage.locator('button:has-text("Template Designer")').isVisible().catch(() => false),
      auditLogs: await stPage.locator('button:has-text("Audit Logs")').isVisible().catch(() => false),
      academicYears: await stPage.locator('button:has-text("Academic Years")').isVisible().catch(() => false),
      publishBtn: await stPage.locator('button:has-text("Publish Official Results")').isVisible().catch(() => false)
    };
    recordCheck(
      '7B-09-ST-DASHBOARD-AND-ADMIN-RESTRICTIONS',
      'Subject Teacher dashboard loads cleanly and restricts all Admin-only tabs and publish controls',
      !stAdminHidden.templateDesigner && !stAdminHidden.auditLogs && !stAdminHidden.academicYears && !stAdminHidden.publishBtn,
      `adminControlsVisible=${JSON.stringify(stAdminHidden)}`
    );

    // 8. Subject Teacher Notification Bell Scoping
    const stBell = stPage.locator('button[aria-label="Notifications"]:visible').first();
    const stBellVisible = await stBell.isVisible().catch(() => false);
    let stBellText = '';
    if (stBellVisible) {
      await stBell.click();
      await stPage.waitForTimeout(700);
      await stPage.screenshot({ path: path.join(SHOTS_DIR, '7b_08_st_notification_bell.png'), fullPage: false });
      stBellText = await stPage.locator('body').innerText();
      await stBell.click().catch(() => {});
      await stPage.waitForTimeout(250);
    }
    const stHasOwnNotif = stBellText.includes('Mathematics (Class 10-A)');
    const stLeaksOtherNotif = stBellText.includes('Science (Class 10-A)') || stBellText.includes('Admin Only');
    recordCheck(
      '7B-10-ST-NOTIFICATION-BELL',
      'Subject Teacher notification bell displays own Mathematics alert and zero Class Teacher or Admin alerts',
      stBellVisible && stHasOwnNotif && !stLeaksOtherNotif,
      `bellVisible=${stBellVisible}, hasOwn=${stHasOwnNotif}, leaksOther=${stLeaksOtherNotif}`
    );

    // 9. Subject Teacher Assigned Subject UI Scope + Unassigned Subject Blocked (UI + Server API 403)
    await stPage.goto(`${BASE_URL}/admin?tab=manual`, { waitUntil: 'domcontentloaded' });
    await stPage.waitForSelector('text=STANDALONE DIRECT MANUAL ENTRY', { timeout: 20000 });
    await stPage.waitForTimeout(700);
    await stPage.locator('select').nth(1).selectOption('Final Terminal Examination');
    await stPage.locator('select').nth(2).selectOption('10');
    await stPage.waitForSelector('input[aria-label="Aarav Test Sharma Mathematics Theory Marks"]', { timeout: 15000 });
    await stPage.waitForTimeout(500);
    await stPage.screenshot({ path: path.join(SHOTS_DIR, '7b_07_st_manual_entry.png'), fullPage: false });

    const stMathEditable = !(await stPage.locator('input[aria-label="Aarav Test Sharma Mathematics Theory Marks"]').isDisabled());
    const stScienceInputCount = await stPage.locator('input[aria-label="Aarav Test Sharma Science Theory Marks"]').count();
    const stEnglishInputCount = await stPage.locator('input[aria-label="Aarav Test Sharma English Theory Marks"]').count();

    const stToken = await signInEmulatedUser('subjectteacher.e2e@shikshantar.edu.np');
    const stUnauthScienceSave = await apiPost('/api/results/save-marks', stToken, {
      operationId: `op_st_unauth_sci_${Date.now()}`,
      examId: 'THIRD_TERMINAL_10_A_2083',
      examType: 'Third Terminal Examination',
      category: 'TERMINAL',
      selectedClass: '10',
      selectedSection: 'A',
      selectedAcademicYear: '2083',
      subjectToSave: 'Science',
      subjectKey: 'Science',
      workflowMode: 'CONNECTED',
      students: [{ studentUid: ids.s1Uid, studentId: 'E2E-2083-10A01', name: 'Aarav Test Sharma', rollNo: '1', subjectMarksTH: { Science: '65' }, subjectMarksPR: { Science: '22' } }]
    });
    const stUnauthClass9Save = await apiPost('/api/results/save-marks', stToken, {
      operationId: `op_st_unauth_c9_${Date.now()}`,
      examId: 'THIRD_TERMINAL_9_A_2083',
      examType: 'Third Terminal Examination',
      category: 'TERMINAL',
      selectedClass: '9',
      selectedSection: 'A',
      selectedAcademicYear: '2083',
      subjectToSave: 'Mathematics',
      subjectKey: 'Mathematics',
      workflowMode: 'CONNECTED',
      students: [{ studentUid: ids.g9StuUid, studentId: 'E2E-2083-9A01', name: 'Nabin Class9 Student', rollNo: '1', subjectMarksTH: { Mathematics: '65' }, subjectMarksPR: { Mathematics: '22' } }]
    });
    recordCheck(
      '7B-11-ST-SUBJECT-SCOPING-UI-AND-API',
      'Subject Teacher can edit assigned Mathematics only; unassigned Science/English hidden in UI and rejected 403 by server',
      stMathEditable && stScienceInputCount === 0 && stEnglishInputCount === 0 && stUnauthScienceSave.status === 403 && stUnauthClass9Save.status === 403,
      `mathEditable=${stMathEditable}, sciInputs=${stScienceInputCount}, engInputs=${stEnglishInputCount}, unauthSciStatus=${stUnauthScienceSave.status}, unauthClass9Status=${stUnauthClass9Save.status}`
    );

    // 10. Subject Teacher Keyboard Focus-Visible + Loading/Disabled + Real Click Persistence
    const stSaveBtn = stPage.getByRole('button', { name: 'Save Draft', exact: true });
    await stSaveBtn.scrollIntoViewIfNeeded();
    // Move focus via keyboard Tab onto Save Draft (or focus + Tab cycle) to verify warm gold :focus-visible outline
    await stPage.locator('input[aria-label="Bina Test Adhikari Mathematics Practical Marks"]').focus();
    let focusMatched = false;
    let focusOutline = '';
    for (let i = 0; i < 12; i++) {
      await stPage.keyboard.press('Tab');
      const cur = await stPage.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el) return null;
        const s = getComputedStyle(el);
        return {
          tag: el.tagName,
          text: (el.textContent || '').trim(),
          outlineColor: s.outlineColor,
          outlineStyle: s.outlineStyle,
          outlineWidth: s.outlineWidth
        };
      });
      if (cur && cur.tag === 'BUTTON' && (cur.text.includes('Save Draft') || cur.text.includes('Submit'))) {
        focusMatched = cur.outlineStyle === 'solid' && cur.outlineColor === 'rgb(217, 119, 6)';
        focusOutline = `${cur.text}: ${cur.outlineWidth} ${cur.outlineStyle} ${cur.outlineColor}`;
        break;
      }
    }
    await stPage.screenshot({ path: path.join(SHOTS_DIR, '7b_09_st_btn_focus_visible.png'), fullPage: false });
    recordCheck(
      '7B-12-TEACHER-BTN-FOCUS-VISIBLE',
      'Keyboard Tab focus-visible renders warm gold outline (#D97706) on Teacher action button',
      focusMatched,
      `focusOutline="${focusOutline}"`
    );

    // Enter valid Mathematics marks & click Save Draft with controlled in-flight barrier -> verify loading/disabled + Firestore write
    await stPage.locator('input[aria-label="Aarav Test Sharma Mathematics Theory Marks"]').fill('66');
    await stPage.locator('input[aria-label="Aarav Test Sharma Mathematics Practical Marks"]').fill('23');
    await stPage.locator('input[aria-label="Bina Test Adhikari Mathematics Theory Marks"]').fill('54');
    await stPage.locator('input[aria-label="Bina Test Adhikari Mathematics Practical Marks"]').fill('20');

    let releaseStSave: (() => void) | null = null;
    const stSaveStarted = new Promise<void>((resolve) => {
      stPage.route('**/api/results/save-marks', async (route) => {
        resolve();
        await new Promise<void>((r) => {
          releaseStSave = r;
          setTimeout(r, 3500);
        });
        await route.continue();
      });
    });

    await stSaveBtn.click();
    const keepMissingBtn = stPage.getByRole('button', { name: /Save Draft \(Keep Missing\)/i });
    if (await keepMissingBtn.isVisible({ timeout: 600 }).catch(() => false)) {
      await keepMissingBtn.click();
    }
    await Promise.race([stSaveStarted, stPage.waitForTimeout(1500)]);
    await stPage.waitForTimeout(150);

    const stLoadingInfo = await stPage.evaluate(() => {
      const busy = document.querySelector('button[aria-busy="true"]') as HTMLButtonElement | null;
      const target = busy || (Array.from(document.querySelectorAll('button:disabled')).find((b) => (b.textContent || '').includes('Saving')) as HTMLButtonElement | undefined) || null;
      if (!target) return { found: false, disabled: false, ariaBusy: null, text: '', cursor: '', opacity: 1 };
      const s = getComputedStyle(target);
      return {
        found: true,
        disabled: target.disabled,
        ariaBusy: target.getAttribute('aria-busy'),
        text: (target.textContent || '').trim(),
        cursor: s.cursor,
        opacity: parseFloat(s.opacity)
      };
    });
    await stPage.screenshot({ path: path.join(SHOTS_DIR, '7b_10_st_loading_disabled_state.png'), fullPage: false });
    if (releaseStSave) (releaseStSave as () => void)();
    await stPage.waitForTimeout(1100);
    await stPage.unroute('**/api/results/save-marks');

    const mathSavedDoc = (await adminDb.collection('results').where('examId', '==', 'FINAL_TERMINAL_10_A_2083').where('subject', '==', 'Mathematics').get()).docs
      .map((d) => d.data())
      .find((d) => d.studentId === 'E2E-2083-10A01');

    recordCheck(
      '7B-13-TEACHER-BTN-LOADING-DISABLED-AND-CLICK-PERSIST',
      'Subject Teacher Save Draft shows Saving... loading/disabled state (not-allowed, muted) and real click persists Mathematics marks (66) to Firestore',
      stLoadingInfo.found &&
        stLoadingInfo.disabled &&
        stLoadingInfo.ariaBusy === 'true' &&
        stLoadingInfo.text.includes('Saving') &&
        stLoadingInfo.cursor === 'not-allowed' &&
        stLoadingInfo.opacity <= 0.65 &&
        Number(mathSavedDoc?.thMarks) === 66,
      `loading=${JSON.stringify(stLoadingInfo)}, firestoreThMarks=${mathSavedDoc?.thMarks}`
    );

    await stCtx.close();

    // 11. Zero Firestore INTERNAL ASSERTION / ca9 / b815 errors & zero production network hits
    const assertionErrors = consoleErrors.filter((e) =>
      e.includes('INTERNAL ASSERTION FAILED') ||
      e.includes('ca9') ||
      e.includes('b815') ||
      e.includes('subjStatus.replace') ||
      e.includes('permission-denied')
    );
    recordCheck(
      '7B-14-ZERO-FIRESTORE-ASSERTIONS-AND-ISOLATION',
      'Zero Firestore INTERNAL ASSERTION (ca9/b815) errors and zero production Firebase/email traffic across both Teacher sessions',
      assertionErrors.length === 0 && forbiddenNetworkHits.length === 0,
      `assertionErrors=${assertionErrors.length}, forbiddenHits=${forbiddenNetworkHits.length}${assertionErrors.length ? ' -> ' + assertionErrors[0] : ''}`
    );
  } finally {
    await browser.close().catch(() => {});
  }

  const passed = checks.filter((c) => c.passed).length;
  const failed = checks.filter((c) => !c.passed).length;
  const report = {
    stage: 'stage7b_teachers',
    timestamp: new Date().toISOString(),
    total: checks.length,
    passed,
    failed,
    forbiddenNetworkHits,
    consoleErrors,
    checks
  };
  const reportPath = path.join(EVIDENCE_DIR, 'stage7b_teachers_report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`\n=== STAGE 7B SUMMARY: ${passed}/${checks.length} PASSED, ${failed} FAILED, consoleErrors=${consoleErrors.length} ===`);
  if (consoleErrors.length) console.log('Console/Page errors:', consoleErrors);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Stage 7B fatal error:', err);
  process.exit(1);
});
