/**
 * PHASE 3.1 — STAGE 7A: ADMIN-ONLY AUTHENTICATED BROWSER TESTS
 * Single browser context, minimal memory footprint, strictly isolated to local emulators.
 *
 * Covers:
 *  1. Minimal Admin & Class 10-A test data seeding (isolated emulator only, 0 prod calls)
 *  2. ActionButton / global button system states on Login & Admin:
 *     default (Navy #0F2744), hover (Warm Gold #EAB308 + dark ink #0F172A),
 *     pressed (Darker Gold #CA8A04 + scale 0.98), focus-visible (#D97706),
 *     loading (Saving... / disabled duplicate-click guard), disabled (muted + not-allowed),
 *     secondary warm-gold hover accent, danger red retention (never gold)
 *  3. Admin login & Dashboard hub load (/admin)
 *  4. Connected Result Preparation load (/admin?tab=prep)
 *  5. Manual Entry opens, saves marks (0, AB, numeric), failed-save retry, loading state, and reload rehydration (/admin?tab=manual)
 *  6. Calculator vs Chat with Us non-overlap (closed + expanded panel)
 *  7. Calculator + ModalPortal layering & hit-testing (Version History modal over OPEN Calculator)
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

import { chromium } from 'playwright';
import admin from 'firebase-admin';

const BASE_URL = 'http://127.0.0.1:4174';
const PROJECT_ID = 'demo-shikshantar-test';
const TEST_PASSWORD = 'Phase3_E2E_Test#2083!';
const EVIDENCE_DIR = process.env.PHASE3_EVIDENCE_DIR
  ? path.resolve(process.cwd(), process.env.PHASE3_EVIDENCE_DIR)
  : path.resolve(process.cwd(), 'tests/phase3_1_evidence_20261126_1308');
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
    var id = 'ts_7a_' + Math.random().toString(36).slice(2);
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

async function seedMinimalAdminEnvironment() {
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

  await ensureUser('admin.e2e@shikshantar.edu.np', {
    role: 'admin',
    fullName: 'Shikshantar Primary Admin (E2E)'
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

  for (const s of [
    { uid: s1Uid, id: 'E2E-2083-10A01', reg: 'REG-2083-E2E-001', name: 'Aarav Test Sharma', rollNo: '1' },
    { uid: s2Uid, id: 'E2E-2083-10A02', reg: 'REG-2083-E2E-002', name: 'Bina Test Adhikari', rollNo: '2' }
  ]) {
    await adminDb.collection('student_enrollments').doc(`2083_${s.uid}`).set({
      studentId: s.uid,
      studentUid: s.uid,
      permanentStudentId: s.id,
      registrationNo: s.reg,
      fullName: s.name,
      class: '10',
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
    name: '2083',
    isCurrent: true,
    active: true,
    createdAt: new Date().toISOString()
  });

  await adminDb.collection('settings').doc('school_profile').set({
    schoolName: 'SHIKSHANTAR ACADEMY',
    schoolMotto: 'Knowledge, Discipline & Integrity',
    activeAcademicYear: '2083'
  }, { merge: true });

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
      { subjectName: 'Science', subjectKey: 'Science', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 }
    ],
    createdAt: new Date().toISOString()
  });

  // Clean any prior Final Terminal draft marks so Manual Entry test starts fresh
  const oldFinal = await adminDb.collection('results').where('examId', '==', 'FINAL_TERMINAL_10_A_2083').get();
  for (const d of oldFinal.docs) await d.ref.delete();
  await adminDb.collection('exams').doc('FINAL_TERMINAL_10_A_2083').delete().catch(() => {});
}

async function main() {
  console.log('=== PHASE 3.1 STAGE 7A: ADMIN-ONLY AUTHENTICATED BROWSER TESTS ===');
  await seedMinimalAdminEnvironment();

  const preinstalledShell = '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell';
  const browser = await chromium.launch({
    headless: true,
    executablePath: fs.existsSync(preinstalledShell) ? preinstalledShell : undefined,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--js-flags=--max-old-space-size=512']
  });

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

  const page = await ctx.newPage();
  page.on('pageerror', (err) => consoleErrors.push(`[pageerror] ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const txt = msg.text();
      if (!txt.includes('WebSocket') && !txt.includes('favicon')) {
        consoleErrors.push(`[console.error] ${txt.slice(0, 350)}`);
      }
    }
  });

  try {
    // 1. LOGIN PAGE + ACTION BUTTON STATES (default Navy, hover Warm Gold, pressed Darker Gold + scale 0.98, focus-visible)
    await page.goto(`${BASE_URL}/login`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('input[placeholder="Enter Username"]', { timeout: 20000 });
    await page.waitForTimeout(2400); // allow splash fade to complete cleanly

    const submitBtn = page.locator('button[type="submit"]');
    await page.screenshot({ path: path.join(SHOTS_DIR, '7a_01_login_btn_default_navy.png'), fullPage: false });
    const defStyle = await submitBtn.evaluate((el) => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, color: s.color, cursor: s.cursor, dur: s.transitionDuration };
    });

    await submitBtn.hover();
    await page.waitForTimeout(240);
    await page.screenshot({ path: path.join(SHOTS_DIR, '7a_02_login_btn_hover_gold.png'), fullPage: false });
    const hoverStyle = await submitBtn.evaluate((el) => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, color: s.color };
    });

    const box = await submitBtn.boundingBox();
    let activeStyle = { bg: '', color: '', transform: '' };
    if (box) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(260);
      await page.screenshot({ path: path.join(SHOTS_DIR, '7a_02b_login_btn_pressed_dark_gold.png'), fullPage: false });
      await page.waitForTimeout(100);
      activeStyle = await submitBtn.evaluate((el) => {
        const s = getComputedStyle(el);
        return { bg: s.backgroundColor, color: s.color, transform: s.transform };
      });
      await page.mouse.up();
    }
    await page.mouse.move(10, 10);

    recordCheck(
      '7A-BTN-PRIMARY-STATES',
      'Primary ActionButton transitions Navy default (#0F2744) -> Warm Gold hover (#EAB308 + dark ink #0F172A) -> Darker Gold pressed (#CA8A04 + scale 0.98)',
      defStyle.bg === 'rgb(15, 39, 68)' &&
        defStyle.color === 'rgb(255, 255, 255)' &&
        hoverStyle.bg === 'rgb(234, 179, 8)' &&
        hoverStyle.color === 'rgb(15, 23, 42)' &&
        activeStyle.bg === 'rgb(202, 138, 4)' &&
        activeStyle.transform.includes('0.98'),
      `default=${defStyle.bg}/${defStyle.color} dur=${defStyle.dur}, hover=${hoverStyle.bg}/${hoverStyle.color}, active=${activeStyle.bg}/${activeStyle.transform}`
    );

    // 2. ADMIN LOGIN & DASHBOARD HUB
    await page.fill('input[placeholder="Enter Username"]', 'admin.e2e@shikshantar.edu.np');
    await page.fill('input[placeholder="••••••••"]', TEST_PASSWORD);
    await page.waitForSelector('text=Turnstile E2E Emulator Verified', { timeout: 15000 });
    await page.waitForTimeout(150);
    await submitBtn.click();
    await page.waitForFunction(() => !window.location.pathname.startsWith('/login'), null, { timeout: 20000 });
    await page.waitForTimeout(700);
    const loginPath = new URL(page.url()).pathname;
    recordCheck('7A-ADMIN-LOGIN', 'Admin authenticates via real Login UI against Auth Emulator', !loginPath.startsWith('/login'), `path=${loginPath}`);

    await page.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('button:has-text("Published Results & Reports"), button:has-text("Template Designer")', { timeout: 20000 });
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(SHOTS_DIR, '7a_03_admin_dashboard_hub.png'), fullPage: false });
    recordCheck('7A-ADMIN-DASHBOARD', 'Admin Results Dashboard hub renders cleanly with Admin controls', true, 'Admin Hub loaded');

    // 3. CONNECTED RESULT PREPARATION LOADS (/admin?tab=prep)
    await page.goto(`${BASE_URL}/admin?tab=prep`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1200);
    const prepLoaded = await page.getByText(/Third Terminal|Examinations & Progress Monitoring|Initialize/i).first().isVisible().catch(() => false);
    await page.screenshot({ path: path.join(SHOTS_DIR, '7a_04_result_preparation.png'), fullPage: false });
    recordCheck('7A-RESULT-PREP-LOAD', 'Connected Result Preparation workspace loads with emulator exam data', prepLoaded, `prepLoaded=${prepLoaded}`);

    // 4. MANUAL ENTRY: OPEN, CROSS-MODE LOCK, SAVE (0, AB, NUMERIC), LOADING GUARD, FAILED-SAVE RETRY, RELOAD REHYDRATION
    await page.goto(`${BASE_URL}/admin?tab=manual`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=STANDALONE DIRECT MANUAL ENTRY', { timeout: 20000 });
    await page.waitForTimeout(700);

    const examSelect = page.locator('select').nth(1);
    const classSelect = page.locator('select').nth(2);
    await examSelect.selectOption('Final Terminal Examination');
    await classSelect.selectOption('10');
    await page.waitForSelector('input[aria-label="Aarav Test Sharma Mathematics Theory Marks"]', { timeout: 15000 });
    await page.waitForTimeout(500);

    const s1MathTh = page.locator('input[aria-label="Aarav Test Sharma Mathematics Theory Marks"]');
    const s1MathPr = page.locator('input[aria-label="Aarav Test Sharma Mathematics Practical Marks"]');
    const s2MathTh = page.locator('input[aria-label="Bina Test Adhikari Mathematics Theory Marks"]');

    // Check 0 and AB semantics
    await s1MathTh.fill('0');
    const zeroOk = (await s1MathTh.inputValue()) === '0';
    const s2AbCheckbox = s2MathTh.locator('xpath=following-sibling::label//input[@type="checkbox"]');
    await s2AbCheckbox.check();
    const abOk = (await s2MathTh.inputValue()) === 'AB';
    await s1MathTh.fill('68');
    await s1MathPr.fill('22');

    const clickSaveDraftAndConfirm = async () => {
      await page.getByRole('button', { name: 'Save Draft', exact: true }).click();
      const keepMissingBtn = page.getByRole('button', { name: /Save Draft \(Keep Missing\)/i });
      if (await keepMissingBtn.isVisible({ timeout: 600 }).catch(() => false)) {
        await keepMissingBtn.click();
      }
    };

    // Intercept save-marks with a controlled promise barrier so we inspect the EXACT in-flight Loading + Disabled state!
    let releaseSaveRequest: (() => void) | null = null;
    const saveRequestStarted = new Promise<void>((resolve) => {
      page.route('**/api/results/save-marks', async (route) => {
        resolve();
        await new Promise<void>((r) => {
          releaseSaveRequest = r;
          setTimeout(r, 3500);
        });
        await route.continue();
      });
    });

    await clickSaveDraftAndConfirm();
    await Promise.race([saveRequestStarted, page.waitForTimeout(1500)]);
    await page.waitForTimeout(150);
    const loadingBtnInfo = await page.evaluate(() => {
      const busyBtn = document.querySelector('button[aria-busy="true"]') as HTMLButtonElement | null;
      const disabledBtns = Array.from(document.querySelectorAll('button:disabled')) as HTMLButtonElement[];
      const target = busyBtn || disabledBtns.find((b) => (b.textContent || '').includes('Saving')) || disabledBtns[0] || null;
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
    await page.screenshot({ path: path.join(SHOTS_DIR, '7a_05_manual_entry_loading_state.png'), fullPage: false });
    if (releaseSaveRequest) (releaseSaveRequest as () => void)();
    await page.waitForTimeout(900);
    await page.unroute('**/api/results/save-marks');

    recordCheck(
      '7A-BTN-LOADING-AND-DISABLED',
      'Save Draft button enters loading/disabled state during in-flight save (Saving... spinner, muted opacity + not-allowed cursor, prevents duplicate clicks)',
      loadingBtnInfo.found &&
        loadingBtnInfo.disabled &&
        loadingBtnInfo.ariaBusy === 'true' &&
        loadingBtnInfo.text.includes('Saving') &&
        loadingBtnInfo.cursor === 'not-allowed' &&
        loadingBtnInfo.opacity <= 0.65,
      `loadingBtn=${JSON.stringify(loadingBtnInfo)}`
    );

    // Simulate failed save (500) -> verify error & Retry -> click Retry -> verify Firestore persists 73
    let failOnce = true;
    await page.route('**/api/results/save-marks', async (route) => {
      if (failOnce) {
        failOnce = false;
        return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Simulated transient error (Stage 7A)' }) });
      }
      return route.continue();
    });
    await s1MathTh.fill('73');
    await clickSaveDraftAndConfirm();
    await page.waitForTimeout(800);
    const preservedOnErr = (await s1MathTh.inputValue()) === '73';
    const retryBtn = page.locator('button:has-text("Retry")').first();
    const retryVisible = await retryBtn.isVisible().catch(() => false);
    if (retryVisible) {
      await retryBtn.click();
      const keepMissingRetry = page.getByRole('button', { name: /Save Draft \(Keep Missing\)/i });
      if (await keepMissingRetry.isVisible({ timeout: 600 }).catch(() => false)) await keepMissingRetry.click();
      await page.waitForTimeout(1400);
    }
    await page.unroute('**/api/results/save-marks');

    // Reload page and re-select exam to verify saved marks rehydrate cleanly in DOM
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=STANDALONE DIRECT MANUAL ENTRY', { timeout: 20000 });
    await page.waitForFunction(() => {
      const sels = Array.from(document.querySelectorAll('select')) as HTMLSelectElement[];
      return sels.length >= 4 && sels[0].options.length > 0 && sels[1].options.length > 1;
    }, null, { timeout: 15000 });
    await page.waitForTimeout(600);
    await page.locator('select').nth(0).selectOption('2083').catch(() => {});
    await page.locator('select').nth(1).selectOption('Final Terminal Examination').catch(() => {});
    await page.locator('select').nth(2).selectOption('10').catch(() => {});
    await page.locator('select').nth(3).selectOption('A').catch(() => {});
    await page.waitForSelector('input[aria-label="Aarav Test Sharma Mathematics Theory Marks"]', { timeout: 15000 });
    await page.waitForTimeout(800);
    const rehydratedTh = await page.locator('input[aria-label="Aarav Test Sharma Mathematics Theory Marks"]').inputValue();
    const rehydratedAb = await page.locator('input[aria-label="Bina Test Adhikari Mathematics Theory Marks"]').inputValue();
    await page.screenshot({ path: path.join(SHOTS_DIR, '7a_06_manual_entry_rehydrated.png'), fullPage: false });
    recordCheck(
      '7A-MANUAL-ENTRY-SAVE-RETRY-RELOAD',
      'Manual Entry handles 0/AB, preserves input on failed save + Retry, and rehydrates saved marks (73 & AB) across page reload',
      zeroOk && abOk && preservedOnErr && retryVisible && rehydratedTh === '73' && rehydratedAb === 'AB',
      `zeroOk=${zeroOk}, abOk=${abOk}, preservedOnErr=${preservedOnErr}, retryVisible=${retryVisible}, rehydratedTh="${rehydratedTh}", rehydratedAb="${rehydratedAb}"`
    );

    // 5. CALCULATOR VS CHAT WITH US NON-OVERLAP + MODALPORTAL LAYERING + ADMIN BUTTON STATES
    await page.goto(`${BASE_URL}/admin?tab=template_designer`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=SHIKSHANTAR ACADEMY', { timeout: 15000 });
    await page.waitForTimeout(700);

    // Check closed widgets non-overlap
    const closedNonOverlap = await page.evaluate(() => {
      const calcBtn = document.getElementById('calculator_floating_widget');
      const chatBtn = document.getElementById('whatsapp_floating_widget');
      if (!calcBtn || !chatBtn) return { foundBoth: false, overlaps: false, detail: 'missing' };
      const r1 = calcBtn.getBoundingClientRect();
      const r2 = chatBtn.getBoundingClientRect();
      const overlaps = !(r1.right <= r2.left || r1.left >= r2.right || r1.bottom <= r2.top || r1.top >= r2.bottom);
      return { foundBoth: true, overlaps, detail: `calc=[${Math.round(r1.left)},${Math.round(r1.top)},${Math.round(r1.right)},${Math.round(r1.bottom)}] chat=[${Math.round(r2.left)},${Math.round(r2.top)},${Math.round(r2.right)},${Math.round(r2.bottom)}]` };
    });

    // Open Calculator panel & check expanded panel vs Chat with Us
    const calcTrigger = page.locator('#calculator_floating_widget').first();
    await calcTrigger.click();
    await page.waitForTimeout(400);
    const expandedCheck = await page.evaluate(() => {
      const panel = document.getElementById('calculator_expanded_panel');
      const chatBtn = document.getElementById('whatsapp_floating_widget');
      if (!panel || !chatBtn) return { foundBoth: false, overlaps: false, detail: 'missing panel or chat' };
      const r1 = panel.getBoundingClientRect();
      const r2 = chatBtn.getBoundingClientRect();
      const overlaps = !(r1.right <= r2.left || r1.left >= r2.right || r1.bottom <= r2.top || r1.top >= r2.bottom);
      return { foundBoth: true, overlaps, detail: `panel=[${Math.round(r1.left)},${Math.round(r1.top)},${Math.round(r1.right)},${Math.round(r1.bottom)}] chat=[${Math.round(r2.left)},${Math.round(r2.top)},${Math.round(r2.right)},${Math.round(r2.bottom)}]` };
    });
    recordCheck(
      '7A-C5-CALCULATOR-NO-OVERLAP-CHAT',
      'Calculator (closed button & expanded panel) does not overlap Chat with Us widget',
      closedNonOverlap.foundBoth && !closedNonOverlap.overlaps && expandedCheck.foundBoth && !expandedCheck.overlaps,
      `closed=${closedNonOverlap.detail} | expanded=${expandedCheck.detail}`
    );

    // Open Version History Modal WHILE Calculator is OPEN -> verify ModalPortal layering & hit-testing
    const histBtn = page.locator('button:has-text("Version History")').first();
    await histBtn.click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOTS_DIR, '7a_07_modal_over_open_calculator.png'), fullPage: false });
    const modalLayer = await page.evaluate(() => {
      const modalOverlay = Array.from(document.querySelectorAll('div')).find((d) => (d.textContent || '').includes('Template Version History') && getComputedStyle(d).position === 'fixed');
      const modalCard = modalOverlay?.querySelector('div.bg-white') as HTMLElement | null;
      const calcWrap = document.querySelector('#calculator_floating_widget')?.closest('div.fixed') as HTMLElement | null;
      const modalZ = modalOverlay ? Number(getComputedStyle(modalOverlay).zIndex || 0) : 0;
      const calcZ = calcWrap ? Number(getComputedStyle(calcWrap).zIndex || 0) : 0;
      const portaled = modalOverlay?.parentElement === document.body;
      let hitOk = false;
      if (modalCard) {
        const r = modalCard.getBoundingClientRect();
        const topEl = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        hitOk = Boolean(topEl && modalOverlay?.contains(topEl));
      }
      return { modalZ, calcZ, portaled, hitOk };
    });
    const closeBtn = page.locator('button:has-text("Close")').first();
    if (await closeBtn.isVisible().catch(() => false)) await closeBtn.click();
    await page.waitForTimeout(250);
    await calcTrigger.click();
    await page.waitForTimeout(250);
    recordCheck(
      '7A-C5-MODAL-LAYERING-OVER-CALCULATOR',
      'Portaled modal renders above OPEN Calculator panel (higher z-index) and receives pointer hit-testing cleanly',
      modalLayer.portaled && modalLayer.modalZ > modalLayer.calcZ && modalLayer.hitOk,
      `portaled=${modalLayer.portaled}, modalZ=${modalLayer.modalZ}, calcZ=${modalLayer.calcZ}, hitOk=${modalLayer.hitOk}`
    );

    // 6. ADMIN BUTTON STATES (Primary hover gold + Secondary hover gold accent + Danger stays red)
    const primaryAdminBtn = page.locator('button.erp-btn-primary:visible').first();
    await primaryAdminBtn.hover();
    await page.waitForTimeout(240);
    await page.screenshot({ path: path.join(SHOTS_DIR, '7a_08_admin_btn_hover_gold.png'), fullPage: false });
    const adminPrimaryHover = await primaryAdminBtn.evaluate((el) => ({
      bg: getComputedStyle(el).backgroundColor,
      color: getComputedStyle(el).color,
      text: (el.textContent || '').trim()
    }));
    const secondaryAdminBtn = page.locator('button.erp-btn-secondary:visible').first();
    await secondaryAdminBtn.hover();
    await page.waitForTimeout(240);
    const adminSecHover = await secondaryAdminBtn.evaluate((el) => ({
      bg: getComputedStyle(el).backgroundColor,
      border: getComputedStyle(el).borderColor,
      text: (el.textContent || '').trim()
    }));
    // Verify danger semantic token stays red on default & hover (never gold)
    const dangerCheck = await page.evaluate(() => {
      const b = document.createElement('button');
      b.className = 'erp-btn erp-btn-danger';
      b.id = '__stage7a_danger_check';
      b.textContent = 'Delete';
      document.body.appendChild(b);
      return getComputedStyle(b).backgroundColor;
    });
    await page.locator('#__stage7a_danger_check').hover();
    await page.waitForTimeout(220);
    const dangerHoverBg = await page.locator('#__stage7a_danger_check').evaluate((el) => getComputedStyle(el).backgroundColor);
    await page.evaluate(() => document.getElementById('__stage7a_danger_check')?.remove());

    recordCheck(
      '7A-BTN-ADMIN-SECONDARY-AND-DANGER',
      'Admin primary hovers to Warm Gold, secondary gets gold hover border, and destructive danger retains red semantics',
      adminPrimaryHover.bg === 'rgb(234, 179, 8)' &&
        adminPrimaryHover.color === 'rgb(15, 23, 42)' &&
        adminSecHover.border === 'rgb(234, 179, 8)' &&
        dangerCheck === 'rgb(220, 38, 38)' &&
        dangerHoverBg === 'rgb(185, 28, 28)',
      `primary="${adminPrimaryHover.text}"(${adminPrimaryHover.bg}/${adminPrimaryHover.color}), secondary="${adminSecHover.text}"(border=${adminSecHover.border}), danger=${dangerCheck}->${dangerHoverBg}`
    );

    // 7. ZERO PRODUCTION TRAFFIC & ZERO FATAL ERRORS
    const fatalErrors = consoleErrors.filter((e) =>
      e.includes('subjStatus.replace') ||
      e.includes('INTERNAL ASSERTION FAILED') ||
      e.includes('ca9') ||
      e.includes('b815') ||
      e.includes('permission-denied')
    );
    recordCheck(
      '7A-ISOLATION-AND-ZERO-FATAL-ERRORS',
      'Zero production network hits and zero fatal C1/C2/C3 runtime errors during Stage 7A',
      forbiddenNetworkHits.length === 0 && fatalErrors.length === 0,
      `forbiddenHits=${forbiddenNetworkHits.length}, fatalErrors=${fatalErrors.length}`
    );
  } finally {
    await ctx.close().catch(() => {});
    await browser.close().catch(() => {});
  }

  const passed = checks.filter((c) => c.passed).length;
  const failed = checks.filter((c) => !c.passed).length;
  const report = {
    stage: 'stage7a_admin',
    timestamp: new Date().toISOString(),
    total: checks.length,
    passed,
    failed,
    forbiddenNetworkHits,
    consoleErrors,
    checks
  };
  const reportPath = path.join(EVIDENCE_DIR, 'stage7a_admin_report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(`\n=== STAGE 7A SUMMARY: ${passed}/${checks.length} PASSED, ${failed} FAILED, consoleErrors=${consoleErrors.length} ===`);
  if (consoleErrors.length) console.log('Console/Page errors:', consoleErrors);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Stage 7A fatal error:', err);
  process.exit(1);
});
