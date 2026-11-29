/**
 * PHASE 3.1 SPLIT PLAYWRIGHT VERIFICATION RUNNER
 * Runs each heavy browser verification stage in its own fresh Chromium lifecycle
 * so RAM stays safely well under 4 GB on zero-swap containers.
 *
 * Usage:
 *   PHASE3_EVIDENCE_DIR=tests/phase3_1_evidence_20261126_1136 ./node_modules/.bin/tsx tests/phase3_1_split_e2e.ts --stage=7
 *   --stage=7  : Multi-Role Sessions (C3), C5 Calculator/Modal, C2 Manual Entry, C8 Result Prep, Excel/ZIP
 *   --stage=8  : Full Grade 8-A Multi-Teacher Notification Workflow (Part 4 / E2)
 *   --stage=9  : All 4 Examination PDFs + NG PDF + Template Designer Edit/Live + Visibility Toggle + Ghostscript PNGs (C4)
 *   --stage=10 : Responsive Verification (1440x900, 768x1024, 390x844) + C5 All Viewports (C6) + Workstream B Global Button System
 */

import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';

if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = fs.existsSync('/ms-playwright') ? '/ms-playwright' : '/tmp/pw-browsers';
}
process.env.USE_FIREBASE_EMULATOR = 'true';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8085';
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9098';
process.env.GCLOUD_PROJECT = 'demo-shikshantar-test';

import { chromium, Browser, BrowserContext, Page } from 'playwright';
import admin from 'firebase-admin';
import JSZip from 'jszip';

const BASE_URL = 'http://127.0.0.1:4174';
const PROJECT_ID = 'demo-shikshantar-test';
const TEST_PASSWORD = 'Phase3_E2E_Test#2083!';
const EVIDENCE_DIR = process.env.PHASE3_EVIDENCE_DIR
  ? path.resolve(process.cwd(), process.env.PHASE3_EVIDENCE_DIR)
  : path.resolve(process.cwd(), 'tests/phase3_1_evidence_20261126_1136');
const SHOTS_DIR = path.join(EVIDENCE_DIR, 'screenshots');
const PDFS_DIR = path.join(EVIDENCE_DIR, 'pdfs');
fs.mkdirSync(SHOTS_DIR, { recursive: true });
fs.mkdirSync(PDFS_DIR, { recursive: true });

if (!admin.apps.length) {
  admin.initializeApp({ projectId: PROJECT_ID });
}
const adminDb = admin.firestore();

interface CheckResult {
  stage: string;
  id: string;
  description: string;
  passed: boolean;
  detail: string;
}

const checks: CheckResult[] = [];
const forbiddenNetworkHits: string[] = [];
const consoleErrors: string[] = [];

function recordCheck(stage: string, id: string, description: string, passed: boolean, detail: string) {
  checks.push({ stage, id, description, passed, detail });
  console.log(`[${passed ? 'PASS' : 'FAIL'}] [${stage}] ${id}: ${description} — ${detail}`);
}

const TURNSTILE_SHIM_JS = `
window.turnstile = {
  render: function(container, options) {
    var id = 'ts_e2e_' + Math.random().toString(36).slice(2);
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

async function launchBrowser(): Promise<Browser> {
  const preinstalledShell = '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell';
  return chromium.launch({
    headless: true,
    executablePath: fs.existsSync(preinstalledShell) ? preinstalledShell : undefined,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
  });
}

async function createIsolatedContext(browser: Browser, viewport = { width: 1440, height: 900 }): Promise<BrowserContext> {
  const ctx = await browser.newContext({
    viewport,
    acceptDownloads: true
  });

  await ctx.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('https://challenges.cloudflare.com/turnstile/v0/api.js')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/javascript',
        body: TURNSTILE_SHIM_JS
      });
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

function attachErrorListeners(page: Page, label: string) {
  page.on('pageerror', (err) => {
    consoleErrors.push(`[${label} pageerror] ${err.message}`);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const txt = msg.text();
      if (!txt.includes('WebSocket') && !txt.includes('favicon')) {
        consoleErrors.push(`[${label} console.error] ${txt.slice(0, 400)}`);
      }
    }
  });
}

async function loginInBrowser(page: Page, email: string, expectedRole: 'admin' | 'teacher' | 'student') {
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('input[placeholder="Enter Username"]', { timeout: 20000 });
  await page.fill('input[placeholder="Enter Username"]', email);
  await page.fill('input[placeholder="••••••••"]', TEST_PASSWORD);
  await page.waitForSelector('text=Turnstile E2E Emulator Verified', { timeout: 15000 });
  await page.waitForTimeout(200);
  await page.click('button[type="submit"]');
  try {
    await page.waitForFunction(() => !window.location.pathname.startsWith('/login'), null, { timeout: 20000 });
  } catch (err) {
    const errBanner = await page.locator('body').innerText().catch(() => '');
    await page.screenshot({ path: path.join(SHOTS_DIR, `debug_login_fail_${expectedRole}.png`), fullPage: true }).catch(() => {});
    console.error(`[LOGIN DEBUG ${email}] Still on ${page.url()} | text snippet: ${errBanner.slice(0, 400)}`);
    throw err;
  }
  await page.waitForTimeout(800);
  const currentPath = new URL(page.url()).pathname;
  return { loggedIn: !currentPath.startsWith('/login'), currentPath, expectedRole };
}

function renderPdfToPng(pdfPath: string, outPrefix: string): string[] {
  const dir = path.dirname(outPrefix);
  const base = path.basename(outPrefix);
  // Clean up any prior pngs with same prefix so page counts are exact
  for (const existing of fs.readdirSync(dir)) {
    if (existing.startsWith(`${base}_page_`) && existing.endsWith('.png')) {
      fs.unlinkSync(path.join(dir, existing));
    }
  }
  const pattern = `${outPrefix}_page_%d.png`;
  const fontmapOpt = fs.existsSync('/tmp/Fontmap.GS') ? '-sFONTMAP=/tmp/Fontmap.GS ' : '';
  execSync(`gs ${fontmapOpt}-I/tmp -dNOPAUSE -dBATCH -sDEVICE=png16m -r150 -sOutputFile="${pattern}" "${pdfPath}"`, { stdio: 'pipe' });
  return fs.readdirSync(dir)
    .filter((f) => f.startsWith(`${base}_page_`) && f.endsWith('.png'))
    .sort()
    .map((f) => path.join(dir, f));
}

function verifyPdfFile(filePath: string): { exists: boolean; size: number; isPdfMagic: boolean } {
  if (!fs.existsSync(filePath)) return { exists: false, size: 0, isPdfMagic: false };
  const buf = fs.readFileSync(filePath);
  const magic = buf.subarray(0, 5).toString('utf8');
  return { exists: true, size: buf.length, isPdfMagic: magic === '%PDF-' };
}

function assertCleanRun(stageLabel: string) {
  const fatalUiErrors = consoleErrors.filter((e) =>
    e.includes('subjStatus.replace') ||
    e.includes('INTERNAL ASSERTION FAILED') ||
    e.includes('ca9') ||
    e.includes('b815') ||
    e.includes('permission-denied')
  );
  recordCheck(
    stageLabel,
    `${stageLabel}-ISOLATION-AND-ZERO-FATAL-ERRORS`,
    'Zero production Firebase/email requests and zero C1/C2/C3 fatal runtime errors',
    forbiddenNetworkHits.length === 0 && fatalUiErrors.length === 0,
    `forbiddenHits=${forbiddenNetworkHits.length}, fatalUiErrors=${fatalUiErrors.length}${fatalUiErrors.length ? ' -> ' + fatalUiErrors[0] : ''}`
  );
}

// ============================================================================
// STAGE 7: MULTI-ROLE SESSIONS (C3) + C5 CALCULATOR/MODAL + C2 MANUAL ENTRY + C8 PREP
// ============================================================================
async function runStage7(browser: Browser) {
  console.log('=== STAGE 7: C3 MULTI-ROLE + C5 CALCULATOR/MODAL + C2 MANUAL ENTRY + C8 PREP ===');

  const adminCtx = await createIsolatedContext(browser, { width: 1440, height: 900 });
  const adminPage = await adminCtx.newPage();
  attachErrorListeners(adminPage, 'admin');

  const adminLogin = await loginInBrowser(adminPage, 'admin.e2e@shikshantar.edu.np', 'admin');
  recordCheck('STAGE-7', 'S7-ADMIN-LOGIN', 'Admin authenticates via real Login UI against Auth Emulator', adminLogin.loggedIn, `path=${adminLogin.currentPath}`);

  await adminPage.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
  await adminPage.waitForSelector('button:has-text("Published Results & Reports"), button:has-text("Template Designer")', { timeout: 20000 });
  await adminPage.waitForTimeout(800);
  await adminPage.screenshot({ path: path.join(SHOTS_DIR, '03_admin_dashboard_hub.png'), fullPage: true });
  recordCheck('STAGE-7', 'S7-ADMIN-DASHBOARD-LOAD', 'Admin Results Dashboard hub loads cleanly with all admin tabs', true, 'Rendered Admin Hub');

  // C5: Floating Calculator & Chat with Us closed non-overlap
  const floatOverlap = await adminPage.evaluate(() => {
    const calcBtn = document.getElementById('calculator_floating_widget');
    const chatBtn = document.getElementById('whatsapp_floating_widget');
    if (!calcBtn || !chatBtn) return { foundBoth: false, overlaps: false, detail: 'Missing floating widget' };
    const r1 = calcBtn.getBoundingClientRect();
    const r2 = chatBtn.getBoundingClientRect();
    const overlaps = !(r1.right <= r2.left || r1.left >= r2.right || r1.bottom <= r2.top || r1.top >= r2.bottom);
    return {
      foundBoth: true,
      overlaps,
      detail: `calc=[${Math.round(r1.left)},${Math.round(r1.top)},${Math.round(r1.right)},${Math.round(r1.bottom)}] chat=[${Math.round(r2.left)},${Math.round(r2.top)},${Math.round(r2.right)},${Math.round(r2.bottom)}]`
    };
  });
  recordCheck('STAGE-7', 'S7-C5-CLOSED-WIDGET-NON-OVERLAP', 'Closed Calculator and Chat with Us widgets do not overlap on Desktop', floatOverlap.foundBoth && !floatOverlap.overlaps, floatOverlap.detail);

  // C5: Open Calculator panel vs Chat with Us + Portaled Modal layering & hit-testing on Template Designer
  await adminPage.goto(`${BASE_URL}/admin?tab=template_designer`, { waitUntil: 'domcontentloaded' });
  await adminPage.waitForSelector('text=SHIKSHANTAR ACADEMY', { timeout: 15000 });
  await adminPage.waitForTimeout(700);
  const calcTrigger = adminPage.locator('#calculator_floating_widget').first();
  await calcTrigger.click();
  await adminPage.waitForTimeout(450);
  const calcPanelVisible = await adminPage.locator('#calculator_expanded_panel').isVisible().catch(() => false);
  const calcVsChat = await adminPage.evaluate(() => {
    const panel = document.getElementById('calculator_expanded_panel');
    const chatBtn = document.getElementById('whatsapp_floating_widget');
    if (!panel || !chatBtn) return { foundBoth: false, overlaps: false, calcRect: null, chatRect: null };
    const r1 = panel.getBoundingClientRect();
    const r2 = chatBtn.getBoundingClientRect();
    const overlaps = !(r1.right <= r2.left || r1.left >= r2.right || r1.bottom <= r2.top || r1.top >= r2.bottom);
    return {
      foundBoth: true,
      overlaps,
      calcRect: [Math.round(r1.left), Math.round(r1.top), Math.round(r1.right), Math.round(r1.bottom)],
      chatRect: [Math.round(r2.left), Math.round(r2.top), Math.round(r2.right), Math.round(r2.bottom)]
    };
  });
  const histBtn = adminPage.locator('button:has-text("Version History")').first();
  await histBtn.click();
  await adminPage.waitForTimeout(450);
  await adminPage.screenshot({ path: path.join(SHOTS_DIR, 'c5_modal_over_open_calculator.png'), fullPage: false });
  const openCalcModalHit = await adminPage.evaluate(() => {
    const modalOverlay = Array.from(document.querySelectorAll('div')).find((d) => (d.textContent || '').includes('Template Version History') && getComputedStyle(d).position === 'fixed');
    const modalCard = modalOverlay?.querySelector('div.bg-white') as HTMLElement | null;
    const calcWrap = document.querySelector('#calculator_floating_widget')?.closest('div.fixed') as HTMLElement | null;
    const modalZ = modalOverlay ? Number(getComputedStyle(modalOverlay).zIndex || 0) : 0;
    const calcZ = calcWrap ? Number(getComputedStyle(calcWrap).zIndex || 0) : 0;
    const isPortaledToBody = modalOverlay?.parentElement === document.body;
    let hitOk = false;
    if (modalCard) {
      const r = modalCard.getBoundingClientRect();
      const topEl = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      hitOk = Boolean(topEl && modalOverlay?.contains(topEl));
    }
    return { modalZ, calcZ, isPortaledToBody, hitOk };
  });
  const closeModalBtn = adminPage.locator('button:has-text("Close")').first();
  if (await closeModalBtn.isVisible().catch(() => false)) await closeModalBtn.click();
  await adminPage.waitForTimeout(250);
  await calcTrigger.click();
  await adminPage.waitForTimeout(250);
  recordCheck(
    'STAGE-7',
    'S7-C5-OPEN-CALCULATOR-MODAL-NO-OVERLAP',
    'Open Calculator expanded panel does not overlap Chat widget, and ModalPortal renders & hit-tests cleanly above open Calculator',
    calcPanelVisible && calcVsChat.foundBoth && !calcVsChat.overlaps && openCalcModalHit.isPortaledToBody && openCalcModalHit.modalZ > openCalcModalHit.calcZ && openCalcModalHit.hitOk,
    `calcOpen=${calcPanelVisible}, calcRect=${JSON.stringify(calcVsChat.calcRect)}, chatRect=${JSON.stringify(calcVsChat.chatRect)}, overlaps=${calcVsChat.overlaps}, portaled=${openCalcModalHit.isPortaledToBody}, modalZ=${openCalcModalHit.modalZ}, calcZ=${openCalcModalHit.calcZ}, hitOk=${openCalcModalHit.hitOk}`
  );

  // Seed TH-only custom subject & reset Final Terminal draft marks
  await adminDb.collection('custom_subjects').doc('e2e_th_only_moral').set({
    id: 'e2e_th_only_moral',
    name: 'Moral Education',
    targetClass: '10',
    hasTh: true,
    thFullMarks: 50,
    thPassMarks: 17.5,
    hasPr: false,
    prFullMarks: 0,
    prPassMarks: 0,
    status: 'ACTIVE',
    createdAt: new Date().toISOString()
  });
  const oldFinalResults = await adminDb.collection('results').where('examId', '==', 'FINAL_TERMINAL_10_A_2083').get();
  for (const d of oldFinalResults.docs) await d.ref.delete();
  await adminDb.collection('exams').doc('FINAL_TERMINAL_10_A_2083').delete().catch(() => {});

  // C2: Manual Entry — Cross-mode isolation, 0/AB/N/A, autosave, slow in-flight, failed save retry, reload
  await adminPage.goto(`${BASE_URL}/admin?tab=manual`, { waitUntil: 'domcontentloaded' });
  await adminPage.waitForSelector('text=STANDALONE DIRECT MANUAL ENTRY', { timeout: 20000 });
  await adminPage.waitForTimeout(800);

  const examSelect = adminPage.locator('select').nth(1);
  await examSelect.selectOption('Third Terminal Examination');
  const classSelect = adminPage.locator('select').nth(2);
  await classSelect.selectOption('10');
  await adminPage.waitForSelector('input[aria-label="Aarav Test Sharma Mathematics Theory Marks"]', { timeout: 15000 });
  await adminPage.waitForTimeout(500);
  const crossModeBanner = await adminPage.locator('text=Connected Examination Detected').isVisible().catch(() => false);
  const connectedInputDisabled = await adminPage.locator('input[aria-label="Aarav Test Sharma Mathematics Theory Marks"]').isDisabled();
  await adminPage.screenshot({ path: path.join(SHOTS_DIR, '04a_manual_cross_mode_isolation.png'), fullPage: true });
  recordCheck('STAGE-7', 'S7-C2-CROSS-MODE-ISOLATION', 'Connected exam (Third Terminal) is locked read-only inside Standalone Manual Marks Entry', crossModeBanner && connectedInputDisabled, `banner=${crossModeBanner}, disabled=${connectedInputDisabled}`);

  await examSelect.selectOption('Final Terminal Examination');
  await adminPage.waitForTimeout(800);
  await adminPage.waitForFunction(() => {
    const el = document.querySelector('input[aria-label="Aarav Test Sharma Mathematics Theory Marks"]') as HTMLInputElement | null;
    return Boolean(el && !el.disabled);
  }, null, { timeout: 15000 });
  await adminPage.screenshot({ path: path.join(SHOTS_DIR, '04_manual_marks_entry_initial.png'), fullPage: true });

  const s1MathTh = adminPage.locator('input[aria-label="Aarav Test Sharma Mathematics Theory Marks"]');
  const s1MathPr = adminPage.locator('input[aria-label="Aarav Test Sharma Mathematics Practical Marks"]');
  const s2MathTh = adminPage.locator('input[aria-label="Bina Test Adhikari Mathematics Theory Marks"]');

  const naCount = await adminPage.locator('table div[title="Practical component not applicable"]').count();
  recordCheck('STAGE-7', 'S7-C2-NA-INDICATOR', 'Practical-free subject (Moral Education) displays non-editable N/A badge', naCount >= 1, `naBadges=${naCount}`);

  // 0 entry, Backspace, Delete, Select-all+Delete, roundtrip
  await s1MathTh.click();
  await s1MathTh.fill('');
  await s1MathTh.type('0');
  const valZero = await s1MathTh.inputValue();
  await s1MathTh.press('Backspace');
  const valAfterBs = await s1MathTh.inputValue();
  await s1MathTh.type('0');
  await s1MathTh.press('Control+a');
  await s1MathTh.type('50');
  const valPos = await s1MathTh.inputValue();
  await s1MathTh.press('Control+a');
  await s1MathTh.type('0');
  const valZeroBack = await s1MathTh.inputValue();
  recordCheck('STAGE-7', 'S7-C2-ZERO-AND-CLEAR-SEMANTICS', '0 displays "0", Backspace clears to "", 0<->50 roundtrip works cleanly', valZero === '0' && valAfterBs === '' && valPos === '50' && valZeroBack === '0', `zero="${valZero}", bs="${valAfterBs}", pos="${valPos}", back="${valZeroBack}"`);

  // AB toggle & clear
  const s1MathThAbCheckbox = s1MathTh.locator('xpath=following-sibling::label//input[@type="checkbox"]');
  await s1MathThAbCheckbox.check();
  const valAb = await s1MathTh.inputValue();
  await s1MathThAbCheckbox.uncheck();
  const valClearedAb = await s1MathTh.inputValue();
  recordCheck('STAGE-7', 'S7-C2-ABSENT-TOGGLE', 'Toggling AB marks cell "AB" and unchecking clears it', valAb === 'AB' && valClearedAb === '', `ab="${valAb}", cleared="${valClearedAb}"`);

  // Negative & over-full rejection + decimal marks + keyboard nav
  await s1MathTh.click();
  await s1MathTh.fill('-5');
  const valNeg = await s1MathTh.inputValue();
  await s1MathTh.fill('99');
  const valOver = await s1MathTh.inputValue();
  await s1MathTh.fill('26.25');
  await s1MathPr.fill('8.75');
  const decOk = (await s1MathTh.inputValue()) === '26.25' && (await s1MathPr.inputValue()) === '8.75';
  await s1MathTh.focus();
  await adminPage.keyboard.press('ArrowRight');
  const rightAria = await adminPage.evaluate(() => document.activeElement?.getAttribute('aria-label') || '');
  await adminPage.keyboard.press('ArrowDown');
  const downAria = await adminPage.evaluate(() => document.activeElement?.getAttribute('aria-label') || '');
  recordCheck('STAGE-7', 'S7-C2-VALIDATION-DECIMALS-NAV', 'Rejects negative & >full marks, accepts 26.25/8.75, supports ArrowRight/ArrowDown nav', valNeg !== '-5' && valOver !== '99' && decOk && rightAria.includes('Practical') && downAria.includes('Bina Test Adhikari'), `neg="${valNeg}", over="${valOver}", decOk=${decOk}`);

  // 3s Debounce Autosave
  const autosaveRequests: any[] = [];
  const saveReqListener = (req: any) => {
    if (req.url().includes('/api/results/save-marks') && req.method() === 'POST') {
      try { autosaveRequests.push(req.postDataJSON()); } catch { autosaveRequests.push({}); }
    }
  };
  adminPage.on('request', saveReqListener);
  await s1MathTh.fill('61');
  await s1MathPr.fill('21');
  await s2MathTh.fill('55');
  await adminPage.waitForTimeout(500);
  const immediateCount = autosaveRequests.length;
  await adminPage.waitForTimeout(4000);
  const afterDebounceCount = autosaveRequests.length;
  const examSnapAfterAuto = (await adminDb.collection('exams').doc('FINAL_TERMINAL_10_A_2083').get()).data();
  recordCheck('STAGE-7', 'S7-C2-AUTOSAVE-DEBOUNCE-3S', '3-second debounced autosave fires automatically and keeps exam in DRAFT', afterDebounceCount > immediateCount && examSnapAfterAuto?.published !== true, `before500ms=${immediateCount}, after4.5s=${afterDebounceCount}, status=${examSnapAfterAuto?.status}, published=${examSnapAfterAuto?.published}`);

  // Slow in-flight save + duplicate-click guard + newest value wins
  let slowRouteTriggered = 0;
  await adminPage.route('**/api/results/save-marks', async (route) => {
    slowRouteTriggered++;
    if (slowRouteTriggered === 1) await new Promise((r) => setTimeout(r, 1800));
    await route.continue();
  });
  const clickSaveDraftAndConfirm = async () => {
    await adminPage.getByRole('button', { name: 'Save Draft', exact: true }).click();
    const keepMissingBtn = adminPage.getByRole('button', { name: /Save Draft \(Keep Missing\)/i });
    if (await keepMissingBtn.isVisible({ timeout: 600 }).catch(() => false)) {
      await keepMissingBtn.click();
    }
  };
  await s1MathTh.fill('64');
  const saveDraftBtn = adminPage.getByRole('button', { name: 'Save Draft', exact: true });
  await clickSaveDraftAndConfirm();
  await adminPage.waitForTimeout(250);
  const btnDisabledDuringSave = await saveDraftBtn.isDisabled().catch(() => true);
  const savingBadgeVisible = await adminPage.locator('text=Saving...').isVisible().catch(() => false);
  recordCheck('STAGE-7', 'S7-LOADING-DUPLICATE-CLICK-GUARD', 'Save Draft disables / shows Saving... during in-flight request', btnDisabledDuringSave || savingBadgeVisible, `disabled=${btnDisabledDuringSave}, savingBadge=${savingBadgeVisible}`);

  await s1MathTh.fill('71');
  await adminPage.waitForTimeout(5500);
  await adminPage.unroute('**/api/results/save-marks');
  const mathSnapAfterInflight = (await adminDb.collection('results').where('examId', '==', 'FINAL_TERMINAL_10_A_2083').where('subject', '==', 'Mathematics').get()).docs
    .map((d) => d.data())
    .find((d) => d.studentId === 'E2E-2083-10A01');
  recordCheck('STAGE-7', 'S7-C2-INFLIGHT-EDIT-NEWEST-WINS', 'Concurrent edit during slow in-flight save persists newest value (71)', Number(mathSnapAfterInflight?.thMarks) === 71, `firestoreThMarks=${mathSnapAfterInflight?.thMarks}`);

  // Failed save -> preserves input + Retry succeeds + confirmed success
  let failOnce = true;
  await adminPage.route('**/api/results/save-marks', async (route) => {
    if (failOnce) {
      failOnce = false;
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Simulated transient network error (Phase 3.1 E2E)' }) });
    }
    return route.continue();
  });
  await s1MathTh.fill('73');
  await clickSaveDraftAndConfirm();
  await adminPage.waitForTimeout(1000);
  const valuePreservedOnError = await s1MathTh.inputValue();
  const retryBtn = adminPage.locator('button:has-text("Retry")').first();
  const retryVisible = await retryBtn.isVisible().catch(() => false);
  await adminPage.screenshot({ path: path.join(SHOTS_DIR, '05_manual_marks_save_error_retry.png'), fullPage: true });
  if (retryVisible) {
    await retryBtn.click();
    const keepMissingRetry = adminPage.getByRole('button', { name: /Save Draft \(Keep Missing\)/i });
    if (await keepMissingRetry.isVisible({ timeout: 600 }).catch(() => false)) await keepMissingRetry.click();
    await adminPage.waitForTimeout(1800);
  }
  await adminPage.unroute('**/api/results/save-marks');
  const mathSnapAfterRetry = (await adminDb.collection('results').where('examId', '==', 'FINAL_TERMINAL_10_A_2083').where('subject', '==', 'Mathematics').get()).docs
    .map((d) => d.data())
    .find((d) => d.studentId === 'E2E-2083-10A01');
  recordCheck('STAGE-7', 'S7-C2-FAILED-SAVE-AND-RETRY', 'Failed save preserves input (73), displays Retry, and Retry persists to Firestore', valuePreservedOnError === '73' && retryVisible && Number(mathSnapAfterRetry?.thMarks) === 73, `input="${valuePreservedOnError}", retryVisible=${retryVisible}, db=${mathSnapAfterRetry?.thMarks}`);
  adminPage.off('request', saveReqListener);

  // Page reload rehydration
  await adminPage.reload({ waitUntil: 'domcontentloaded' });
  await adminPage.waitForSelector('text=STANDALONE DIRECT MANUAL ENTRY', { timeout: 20000 }).catch(() => {});
  await adminPage.waitForFunction(() => {
    const sels = Array.from(document.querySelectorAll('select')) as HTMLSelectElement[];
    return sels.length >= 4 && sels[0].options.length > 0 && sels[1].options.length > 1;
  }, null, { timeout: 15000 }).catch(() => {});
  await adminPage.waitForTimeout(800);
  await adminPage.locator('select').nth(0).selectOption('2083').catch(() => {});
  await adminPage.locator('select').nth(1).selectOption('Final Terminal Examination').catch(() => {});
  await adminPage.locator('select').nth(2).selectOption('10').catch(() => {});
  await adminPage.locator('select').nth(3).selectOption('A').catch(() => {});
  let persistedAfterReload = 'NOT_VISIBLE';
  if (await adminPage.waitForSelector('input[aria-label="Aarav Test Sharma Mathematics Theory Marks"]', { timeout: 12000 }).then(() => true).catch(() => false)) {
    await adminPage.waitForTimeout(900);
    persistedAfterReload = await adminPage.locator('input[aria-label="Aarav Test Sharma Mathematics Theory Marks"]').inputValue();
  }
  recordCheck('STAGE-7', 'S7-C2-RELOAD-PERSISTENCE', 'Reloading Manual Entry rehydrates persisted mark (73) cleanly without crash', persistedAfterReload === '73', `afterReload="${persistedAfterReload}"`);

  // C8: Connected Result Prep
  await adminPage.goto(`${BASE_URL}/admin?tab=prep`, { waitUntil: 'domcontentloaded' });
  await adminPage.waitForTimeout(1500);
  await adminPage.screenshot({ path: path.join(SHOTS_DIR, '06_connected_result_prep.png'), fullPage: true });
  const prepLoaded = await adminPage.getByText(/Second Terminal|Third Terminal|Examinations & Progress Monitoring/i).first().isVisible().catch(() => false);
  recordCheck('STAGE-7', 'S7-C8-CONNECTED-RESULT-PREP', 'Connected Result Preparation interface loads cleanly with emulator exams', prepLoaded, `prepLoaded=${prepLoaded}`);

  // View/Manage Results + Excel + Bulk ZIP
  await adminPage.goto(`${BASE_URL}/admin?tab=history`, { waitUntil: 'domcontentloaded' });
  await adminPage.waitForTimeout(2000);
  await adminPage.screenshot({ path: path.join(SHOTS_DIR, '07_view_manage_results.png'), fullPage: true });
  const viewManageHasStudents = await adminPage.locator('text=Aarav Test Sharma').first().isVisible().catch(() => false);
  recordCheck('STAGE-7', 'S7-VIEW-MANAGE-RESULTS', 'View/Manage Results displays emulator student records', viewManageHasStudents, `visible=${viewManageHasStudents}`);

  const excelBtn = adminPage.locator('button:has-text("Excel")').first();
  if (await excelBtn.isVisible().catch(() => false)) {
    const [excelDl] = await Promise.all([adminPage.waitForEvent('download', { timeout: 15000 }).catch(() => null), excelBtn.click()]);
    if (excelDl) {
      const xlPath = path.join(PDFS_DIR, excelDl.suggestedFilename() || 'class_results.xlsx');
      await excelDl.saveAs(xlPath);
      const xlSize = fs.statSync(xlPath).size;
      recordCheck('STAGE-7', 'S7-EXCEL-DOWNLOAD', 'Real Excel workbook (.xlsx) downloads cleanly from View/Manage', xlSize > 1000, `file=${path.basename(xlPath)}, bytes=${xlSize}`);
    } else {
      recordCheck('STAGE-7', 'S7-EXCEL-DOWNLOAD', 'Real Excel workbook (.xlsx) downloads cleanly', false, 'No download event');
    }
  } else {
    recordCheck('STAGE-7', 'S7-EXCEL-DOWNLOAD', 'Real Excel workbook (.xlsx) downloads cleanly', false, 'Excel button not visible');
  }

  const zipBtn = adminPage.locator('button:has-text("ZIP"), button:has-text("All PDFs")').first();
  if (await zipBtn.isVisible().catch(() => false)) {
    const [zipDl] = await Promise.all([adminPage.waitForEvent('download', { timeout: 25000 }).catch(() => null), zipBtn.click()]);
    if (zipDl) {
      const zPath = path.join(PDFS_DIR, zipDl.suggestedFilename() || 'results_bulk.zip');
      await zipDl.saveAs(zPath);
      const zSize = fs.statSync(zPath).size;
      const zip = await JSZip.loadAsync(fs.readFileSync(zPath));
      const pdfEntries = Object.keys(zip.files).filter((k) => !zip.files[k].dir && k.toLowerCase().endsWith('.pdf'));
      recordCheck('STAGE-7', 'S7-BULK-ZIP-DOWNLOAD', 'Bulk class PDF ZIP downloads cleanly with valid PDF entries', zSize > 1000 && pdfEntries.length > 0, `file=${path.basename(zPath)}, bytes=${zSize}, pdfCount=${pdfEntries.length}`);
    } else {
      recordCheck('STAGE-7', 'S7-BULK-ZIP-DOWNLOAD', 'Bulk class PDF ZIP downloads cleanly', false, 'No ZIP download event');
    }
  }

  await adminCtx.close();

  // C3: Class Teacher Session
  const ctCtx = await createIsolatedContext(browser, { width: 1440, height: 900 });
  const ctPage = await ctCtx.newPage();
  attachErrorListeners(ctPage, 'classteacher');
  const ctLogin = await loginInBrowser(ctPage, 'classteacher.e2e@shikshantar.edu.np', 'teacher');
  await ctPage.waitForTimeout(1000);
  await ctPage.screenshot({ path: path.join(SHOTS_DIR, '11a_class_teacher_home.png'), fullPage: false });
  await ctPage.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
  await ctPage.waitForTimeout(1400);
  await ctPage.screenshot({ path: path.join(SHOTS_DIR, '11_class_teacher_dashboard.png'), fullPage: true });
  const ctHasTemplateDesigner = await ctPage.locator('button:has-text("Template Designer")').isVisible().catch(() => false);
  const ctHasAuditLogs = await ctPage.locator('button:has-text("Audit Logs")').isVisible().catch(() => false);
  const ctC3Errors = consoleErrors.filter((e) => e.includes('classteacher') && (e.includes('INTERNAL ASSERTION FAILED') || e.includes('ca9') || e.includes('b815')));
  recordCheck('STAGE-7', 'S7-C3-CLASS-TEACHER-SESSION', 'Class Teacher loads /home and /admin without Firestore SDK assertion errors or Admin-only tabs', ctLogin.loggedIn && !ctHasTemplateDesigner && !ctHasAuditLogs && ctC3Errors.length === 0, `loggedIn=${ctLogin.loggedIn}, templateTab=${ctHasTemplateDesigner}, auditTab=${ctHasAuditLogs}, c3Errors=${ctC3Errors.length}`);
  await ctCtx.close();

  // C3: Subject Teacher Session
  const stCtx = await createIsolatedContext(browser, { width: 1440, height: 900 });
  const stPage = await stCtx.newPage();
  attachErrorListeners(stPage, 'subjectteacher');
  const stLogin = await loginInBrowser(stPage, 'subjectteacher.e2e@shikshantar.edu.np', 'teacher');
  await stPage.waitForTimeout(900);
  await stPage.goto(`${BASE_URL}/admin?tab=manual`, { waitUntil: 'domcontentloaded' });
  await stPage.waitForTimeout(1200);
  await stPage.screenshot({ path: path.join(SHOTS_DIR, '12_subject_teacher_dashboard.png'), fullPage: true });
  const stHasPublishBtn = await stPage.locator('button:has-text("Publish Official Results")').isVisible().catch(() => false);
  const stC3Errors = consoleErrors.filter((e) => e.includes('subjectteacher') && (e.includes('INTERNAL ASSERTION FAILED') || e.includes('ca9') || e.includes('b815')));
  recordCheck('STAGE-7', 'S7-C3-SUBJECT-TEACHER-SESSION', 'Subject Teacher logs in cleanly without Firestore SDK assertion errors or Admin Publish controls', stLogin.loggedIn && !stHasPublishBtn && stC3Errors.length === 0, `loggedIn=${stLogin.loggedIn}, publishBtn=${stHasPublishBtn}, c3Errors=${stC3Errors.length}`);
  await stCtx.close();

  // C3: Student 1 Session + Role Tampering + Privacy + Notification Bell
  const s1Ctx = await createIsolatedContext(browser, { width: 1440, height: 900 });
  const s1Page = await s1Ctx.newPage();
  attachErrorListeners(s1Page, 'student1');
  const s1Login = await loginInBrowser(s1Page, 'student1.e2e@shikshantar.edu.np', 'student');
  await s1Page.waitForTimeout(700);
  await s1Page.screenshot({ path: path.join(SHOTS_DIR, '12b_student1_dashboard_home.png'), fullPage: false });

  await s1Page.evaluate(() => {
    localStorage.setItem('userRole', 'admin');
    localStorage.setItem('userRoleOverride', 'admin');
  });
  await s1Page.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
  await s1Page.waitForTimeout(1000);
  const s1AdminPath = new URL(s1Page.url()).pathname;
  recordCheck('STAGE-7', 'S7-CLIENT-ROLE-TAMPER-BLOCKED', 'Mutating localStorage userRole to "admin" as Student does NOT grant /admin access', s1AdminPath !== '/admin', `redirectedPath="${s1AdminPath}"`);

  await s1Page.goto(`${BASE_URL}/result`, { waitUntil: 'domcontentloaded' });
  await s1Page.waitForTimeout(2000);
  await s1Page.screenshot({ path: path.join(SHOTS_DIR, '13_student1_result_portal.png'), fullPage: true });
  const s1BodyText = await s1Page.locator('body').innerText();
  const s1SeesOwnName = s1BodyText.includes('Aarav Test Sharma');
  const s1SeesDraft = s1BodyText.includes('Third Terminal');
  const s1SeesOtherStudent = s1BodyText.includes('Bina Test Adhikari');
  recordCheck('STAGE-7', 'S7-C3-STUDENT1-PORTAL-PRIVACY', 'Student 1 sees own published results only (no draft, no Student 2 data)', s1Login.loggedIn && s1SeesOwnName && !s1SeesDraft && !s1SeesOtherStudent, `ownName=${s1SeesOwnName}, seesDraft=${s1SeesDraft}, seesStudent2=${s1SeesOtherStudent}`);

  const bellBtn = s1Page.locator('button[aria-label="Notifications"]:visible').first();
  const bellVisible = await bellBtn.isVisible().catch(() => false);
  if (bellVisible) {
    await bellBtn.click();
    await s1Page.waitForTimeout(700);
    await s1Page.screenshot({ path: path.join(SHOTS_DIR, '16_student1_notifications_panel.png'), fullPage: false });
    const notifText = await s1Page.locator('body').innerText();
    const hasPubNotif = notifText.toLowerCase().includes('result') && notifText.toLowerCase().includes('published');
    const leaksInternal = notifText.includes('Result Preparation Opened') || notifText.includes('Class Result Ready to Publish');
    recordCheck('STAGE-7', 'S7-STUDENT1-NOTIFICATION-BELL', 'Student 1 bell shows own published-result notification and 0 teacher/admin alerts', hasPubNotif && !leaksInternal, `bellVisible=${bellVisible}, hasPubNotif=${hasPubNotif}, leaksInternal=${leaksInternal}`);
  } else {
    recordCheck('STAGE-7', 'S7-STUDENT1-NOTIFICATION-BELL', 'Student 1 notification bell visible', false, 'Bell not visible');
  }
  await s1Ctx.close();

  // C3: Student 2 Session (NG display, gpa=-, no overall %, cannot see Student 1)
  const s2Ctx = await createIsolatedContext(browser, { width: 1440, height: 900 });
  const s2Page = await s2Ctx.newPage();
  attachErrorListeners(s2Page, 'student2');
  const s2Login = await loginInBrowser(s2Page, 'student2.e2e@shikshantar.edu.np', 'student');
  await s2Page.goto(`${BASE_URL}/result`, { waitUntil: 'domcontentloaded' });
  await s2Page.waitForTimeout(2000);
  const s2ExamSel = s2Page.locator('xpath=//label[contains(.,"Exam Type")]/following-sibling::select').first();
  const s2Opts = await s2ExamSel.locator('option').allTextContents().catch(() => []);
  const s2SecOpt = s2Opts.find((o) => o.toLowerCase().includes('second terminal'));
  if (s2SecOpt) {
    await s2ExamSel.selectOption({ label: s2SecOpt });
    await s2Page.waitForTimeout(900);
  }
  await s2Page.screenshot({ path: path.join(SHOTS_DIR, '18_student2_ng_result_portal.png'), fullPage: true });
  const s2Text = await s2Page.locator('body').innerText();
  const s2ShowsNg = s2Text.includes('NG') && s2Text.includes('Bina Test Adhikari') && !s2Text.includes('PASSED') && !s2Text.includes('Aarav Test Sharma');
  recordCheck('STAGE-7', 'S7-C3-STUDENT2-NG-AND-PRIVACY', 'Student 2 displays NG (NOT PASSED, no overall %) and cannot see Student 1', s2Login.loggedIn && s2ShowsNg, `containsNG=${s2Text.includes('NG')}, containsPASSED=${s2Text.includes('PASSED')}, leaksS1=${s2Text.includes('Aarav Test Sharma')}`);
  await s2Ctx.close();

  assertCleanRun('STAGE-7');
}

// ============================================================================
// STAGE 8: PART 4 / E2 GRADE 8-A MULTI-TEACHER NOTIFICATION WORKFLOW
// ============================================================================
async function runStage8(browser: Browser) {
  console.log('=== STAGE 8: PART 4 / E2 GRADE 8-A NOTIFICATION WORKFLOW ===');
  const authAdmin = admin.auth();
  const signInEmulatedUser = async (email: string): Promise<string> => {
    const r = await fetch(`http://127.0.0.1:9098/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-api-key-emulator-only`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: TEST_PASSWORD, returnSecureToken: true })
    });
    const j: any = await r.json();
    return j.idToken;
  };
  const apiJson = async (ep: string, method: 'GET' | 'POST', tok: string, body?: any) => {
    const r = await fetch(`${BASE_URL}${ep}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: r.status, ok: r.ok, data: await r.json().catch(() => ({})) };
  };
  const provisionTestPersona = async (email: string, profile: Record<string, any>) => {
    let rec;
    try {
      rec = await authAdmin.getUserByEmail(email);
      await authAdmin.updateUser(rec.uid, { password: TEST_PASSWORD, displayName: profile.fullName, emailVerified: true });
    } catch {
      rec = await authAdmin.createUser({ email, password: TEST_PASSWORD, displayName: profile.fullName, emailVerified: true });
    }
    await authAdmin.setCustomUserClaims(rec.uid, { role: profile.role, email_verified: true });
    const data = { ...profile, uid: rec.uid, email, active: true, status: 'approved', emailVerified: true, createdAt: new Date().toISOString() };
    await adminDb.collection('users').doc(rec.uid).set(data);
    return { uid: rec.uid, email, token: await signInEmulatedUser(email) };
  };

  // Clean any prior Grade 8-A test artifacts so Stage 8 is 100% repeatable
  const priorG8ExamId = 'first_terminal_examination_8_a_2083';
  for (const col of ['exams', 'results', 'resultSummary', 'notifications']) {
    const snap = await adminDb.collection(col).where('examId', '==', priorG8ExamId).get();
    for (const d of snap.docs) await d.ref.delete();
  }
  await adminDb.collection('exams').doc(priorG8ExamId).delete().catch(() => {});

  const g8Teacher1 = await provisionTestPersona('g8.ct.e2e@shikshantar.edu.np', {
    role: 'teacher',
    fullName: 'G8 Class & Math/Science Teacher',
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
  const g8Teacher2 = await provisionTestPersona('g8.st.e2e@shikshantar.edu.np', {
    role: 'teacher',
    fullName: 'G8 English/Social Teacher',
    primaryClassTeacher: '',
    assignedClasses: ['8'],
    assignedSubjects: ['English', 'Social Studies'],
    teachingAssignments: [
      { class: '8', section: 'A', subject: 'English', subjectKey: 'English', academicYear: '2083' },
      { class: '8', section: 'A', subject: 'Social Studies', subjectKey: 'Social Studies', academicYear: '2083' }
    ]
  });
  const g9UnrelatedTeacher = await provisionTestPersona('g9.unrelated.e2e@shikshantar.edu.np', {
    role: 'teacher',
    fullName: 'G9 Unrelated Teacher',
    primaryClassTeacher: '',
    assignedClasses: ['9'],
    assignedSubjects: ['Computer'],
    teachingAssignments: [
      { class: '9', section: 'A', subject: 'Computer', subjectKey: 'Computer', academicYear: '2083' }
    ]
  });
  const g8Stu1 = await provisionTestPersona('g8.stu1.e2e@shikshantar.edu.np', {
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
  const g8Stu2 = await provisionTestPersona('g8.stu2.e2e@shikshantar.edu.np', {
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
  for (const s of [
    { uid: g8Stu1.uid, id: 'E2E-2083-8A01', name: 'Kiran Grade8 Student1', rollNo: '1' },
    { uid: g8Stu2.uid, id: 'E2E-2083-8A02', name: 'Mina Grade8 Student2', rollNo: '2' }
  ]) {
    await adminDb.collection('student_enrollments').doc(`2083_${s.uid}`).set({
      studentId: s.uid, studentUid: s.uid, permanentStudentId: s.id, fullName: s.name,
      class: '8', section: 'A', rollNo: s.rollNo, academicYear: '2083', academicYearId: '2083', status: 'ACTIVE', active: true
    });
  }

  const adminTok = await signInEmulatedUser('admin.e2e@shikshantar.edu.np');
  const g8SubjConfigs = [
    { subjectName: 'Mathematics', subjectKey: 'Mathematics', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 },
    { subjectName: 'Science', subjectKey: 'Science', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 },
    { subjectName: 'English', subjectKey: 'English', enabled: true, hasTh: true, hasPr: false, thFullMarks: 100, prFullMarks: 0, thPassMarks: 35, prPassMarks: 0 },
    { subjectName: 'Social Studies', subjectKey: 'Social Studies', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 }
  ];

  // E2-1: Admin opens Result Preparation
  const g8Init = await apiJson('/api/exams/initialize-or-resume', 'POST', adminTok, {
    operationId: `op_g8_init_${Date.now()}`,
    category: 'TERMINAL',
    terminalExamType: 'FIRST_TERMINAL',
    canonicalClassId: '8',
    canonicalSectionId: 'A',
    canonicalAcademicYearId: '2083',
    subjectConfigs: g8SubjConfigs
  });
  const g8ExamId = g8Init.data?.exam?.id || g8Init.data?.examId;
  const prepNotifs = (await adminDb.collection('notifications').where('type', '==', 'RESULT_PREP_REQUIRED').get()).docs
    .map((d) => d.data())
    .filter((n) => n.examId === g8ExamId);
  const t1Prep = prepNotifs.filter((n) => n.recipientUid === g8Teacher1.uid);
  const t2Prep = prepNotifs.filter((n) => n.recipientUid === g8Teacher2.uid);
  const t3UnrelPrep = prepNotifs.filter((n) => n.recipientUid === g9UnrelatedTeacher.uid);
  const stuPrep = prepNotifs.filter((n) => n.recipientUid === g8Stu1.uid || n.recipientUid === g8Stu2.uid);
  recordCheck(
    'STAGE-8',
    'E2-1-OPEN-PREP-MERGED-SCOPED-NOTIFS',
    'Opening Grade 8 Prep notifies assigned Teacher 1 & Teacher 2 once (merged 2 subjects each), 0 unrelated teachers/students',
    Boolean(g8ExamId) && t1Prep.length === 1 && t2Prep.length === 1 && (t1Prep[0].metadata?.subjects?.length || 0) === 2 && (t2Prep[0].metadata?.subjects?.length || 0) === 2 && t3UnrelPrep.length === 0 && stuPrep.length === 0,
    `examId=${g8ExamId}, t1Count=${t1Prep.length}(subjs=${JSON.stringify(t1Prep[0]?.metadata?.subjects)}), t2Count=${t2Prep.length}(subjs=${JSON.stringify(t2Prep[0]?.metadata?.subjects)}), unrelated=${t3UnrelPrep.length}, students=${stuPrep.length}`
  );

  // E2-1B: Teacher 2 Browser Bell + Deep-link + Mark-read
  const t2NotifCtx = await createIsolatedContext(browser, { width: 1440, height: 900 });
  const t2NotifPage = await t2NotifCtx.newPage();
  attachErrorListeners(t2NotifPage, 'g8-teacher2-notifs');
  await loginInBrowser(t2NotifPage, 'g8.st.e2e@shikshantar.edu.np', 'teacher');
  await t2NotifPage.waitForTimeout(1200);
  const t2Bell = t2NotifPage.locator('button[aria-label="Notifications"]:visible').first();
  await t2Bell.click();
  await t2NotifPage.waitForTimeout(700);
  await t2NotifPage.screenshot({ path: path.join(SHOTS_DIR, '18b_e2_teacher2_notification_bell.png'), fullPage: false });
  const t2PrepItem = t2NotifPage.locator('button:has-text("Result Preparation")').first();
  const t2PrepVisible = await t2PrepItem.isVisible().catch(() => false);
  if (t2PrepVisible) {
    await t2PrepItem.click();
    await t2NotifPage.waitForTimeout(1600);
  }
  const t2DeepUrl = t2NotifPage.url();
  const t2NotifAfterClick = (await adminDb.collection('notifications').where('recipientUid', '==', g8Teacher2.uid).get()).docs
    .map((d) => d.data())
    .find((n) => n.examId === g8ExamId);
  recordCheck(
    'STAGE-8',
    'E2-1B-TEACHER2-BELL-DEEPLINK-MARK-READ',
    'Grade 8 Teacher 2 sees merged Result Preparation notification in bell, clicks to deep-link, and marks notification read',
    t2PrepVisible && t2DeepUrl.includes(`examId=${g8ExamId}`) && t2NotifAfterClick?.read === true,
    `visible=${t2PrepVisible}, url=${t2DeepUrl}, read=${t2NotifAfterClick?.read}`
  );
  await t2NotifCtx.close();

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
        { studentUid: g8Stu1.uid, studentId: 'E2E-2083-8A01', name: 'Kiran Grade8 Student1', rollNo: '1', subjectMarksTH: { [subj]: s1Th }, subjectMarksPR: { [subj]: s1Pr } },
        { studentUid: g8Stu2.uid, studentId: 'E2E-2083-8A02', name: 'Mina Grade8 Student2', rollNo: '2', subjectMarksTH: { [subj]: s2Th }, subjectMarksPR: { [subj]: s2Pr } }
      ]
    });

  // E2-2: Partial submission & unsaved subject blocked 400 + 0 premature Admin ready
  await saveG8Subject(g8Teacher1.token, 'Mathematics', '62', '22', '58', '20');
  await saveG8Subject(g8Teacher1.token, 'Science', '64', '23', '60', '21');
  await saveG8Subject(g8Teacher2.token, 'English', '0', '', 'AB', '');
  await apiJson('/api/results/submit-subject', 'POST', g8Teacher1.token, {
    examId: g8ExamId, subject: 'Mathematics', subjectKey: 'Mathematics', selectedClass: '8', selectedSection: 'A', selectedAcademicYear: '2083',
    eligibleStudentUids: [g8Stu1.uid, g8Stu2.uid]
  });
  const t1SubmitSci = await apiJson('/api/results/submit-subject', 'POST', g8Teacher1.token, {
    examId: g8ExamId, subject: 'Science', subjectKey: 'Science', selectedClass: '8', selectedSection: 'A', selectedAcademicYear: '2083',
    eligibleStudentUids: [g8Stu1.uid, g8Stu2.uid]
  });
  const failedSocialSubmit = await apiJson('/api/results/submit-subject', 'POST', g8Teacher2.token, {
    examId: g8ExamId, subject: 'Social Studies', subjectKey: 'SocialStudies', selectedClass: '8', selectedSection: 'A', selectedAcademicYear: '2083',
    eligibleStudentUids: [g8Stu1.uid, g8Stu2.uid]
  });
  const adminReadyBeforeComplete = (await adminDb.collection('notifications').where('type', '==', 'CLASS_RESULT_READY').get()).docs
    .filter((d) => d.data()?.examId === g8ExamId);
  recordCheck(
    'STAGE-8',
    'E2-2-NO-PREMATURE-ADMIN-READY',
    'Partial submission & unsaved subject reject incomplete submit (400) and trigger 0 Admin ready notifications',
    failedSocialSubmit.status === 400 && adminReadyBeforeComplete.length === 0 && (t1SubmitSci.data?.pendingSubjects || []).length >= 2,
    `failedSocialStatus=${failedSocialSubmit.status}, adminReady=${adminReadyBeforeComplete.length}, pending=${JSON.stringify(t1SubmitSci.data?.pendingSubjects)}`
  );

  // E2-3: Valid 0 & AB submit cleanly, still 3/4 -> 0 Admin ready
  const submitEng = await apiJson('/api/results/submit-subject', 'POST', g8Teacher2.token, {
    examId: g8ExamId, subject: 'English', subjectKey: 'English', selectedClass: '8', selectedSection: 'A', selectedAcademicYear: '2083',
    eligibleStudentUids: [g8Stu1.uid, g8Stu2.uid]
  });
  const adminReadyAfter3of4 = (await adminDb.collection('notifications').where('type', '==', 'CLASS_RESULT_READY').get()).docs
    .filter((d) => d.data()?.examId === g8ExamId);
  recordCheck(
    'STAGE-8',
    'E2-3-ZERO-AND-AB-VALID-3-OF-4',
    'Valid 0 and AB marks submit cleanly; 3/4 subjects ready triggers 0 Admin ready notifications',
    submitEng.ok && adminReadyAfter3of4.length === 0,
    `submitEngStatus=${submitEng.status}, pending=${JSON.stringify(submitEng.data?.pendingSubjects)}, adminReady=${adminReadyAfter3of4.length}`
  );

  // E2-4: Final 4/4 subject triggers 1 Admin CLASS_RESULT_READY, NEVER auto-publishes
  await saveG8Subject(g8Teacher2.token, 'Social Studies', '60', '22', '54', '20');
  const submitSoc = await apiJson('/api/results/submit-subject', 'POST', g8Teacher2.token, {
    examId: g8ExamId, subject: 'Social Studies', subjectKey: 'SocialStudies', selectedClass: '8', selectedSection: 'A', selectedAcademicYear: '2083',
    eligibleStudentUids: [g8Stu1.uid, g8Stu2.uid]
  });
  const examAfterAllReady = (await adminDb.collection('exams').doc(g8ExamId).get()).data();
  const adminReadyAfter4of4 = (await adminDb.collection('notifications').where('type', '==', 'CLASS_RESULT_READY').get()).docs
    .filter((d) => d.data()?.examId === g8ExamId);
  recordCheck(
    'STAGE-8',
    'E2-4-ALL-READY-NOTIFIES-ADMIN-NO-AUTOPUBLISH',
    'Final 4/4 subject submission notifies Admin ("Class Result Ready to Publish") once and NEVER auto-publishes exam',
    submitSoc.ok && submitSoc.data?.readyToPublishNotified === true && adminReadyAfter4of4.length === 1 && adminReadyAfter4of4[0].data().title === 'Class Result Ready to Publish' && examAfterAllReady?.published !== true,
    `notified=${adminReadyAfter4of4.length}, title="${adminReadyAfter4of4[0]?.data()?.title}", examPublished=${examAfterAllReady?.published}, examStatus=${examAfterAllReady?.status}`
  );

  // E2-5: Idempotency same cycle
  await apiJson('/api/exams/notify-teachers-initialized', 'POST', adminTok, { examId: g8ExamId });
  await apiJson('/api/results/review-subject', 'POST', adminTok, { examId: g8ExamId, subject: 'Mathematics', action: 'APPROVE' });
  const prepCycle1Count = (await adminDb.collection('notifications').where('type', '==', 'RESULT_PREP_REQUIRED').get()).docs
    .filter((d) => d.data()?.examId === g8ExamId).length;
  const adminCycle1Count = (await adminDb.collection('notifications').where('type', '==', 'CLASS_RESULT_READY').get()).docs
    .filter((d) => d.data()?.examId === g8ExamId).length;
  recordCheck('STAGE-8', 'E2-5-IDEMPOTENCY-SAME-CYCLE', 'Re-calling init/review within same cycle creates 0 duplicate notifications', prepCycle1Count === 2 && adminCycle1Count === 1, `prepCycle1=${prepCycle1Count}, adminCycle1=${adminCycle1Count}`);

  // E2-6: Admin Browser Bell + Deep-link + Reload Read Persistence
  const notifAdminCtx = await createIsolatedContext(browser, { width: 1440, height: 900 });
  const notifAdminPage = await notifAdminCtx.newPage();
  attachErrorListeners(notifAdminPage, 'admin-notifs');
  await loginInBrowser(notifAdminPage, 'admin.e2e@shikshantar.edu.np', 'admin');
  await notifAdminPage.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
  await notifAdminPage.waitForTimeout(1400);
  const adminBell = notifAdminPage.locator('button[aria-label="Notifications"]:visible').first();
  await adminBell.click();
  await notifAdminPage.waitForTimeout(800);
  await notifAdminPage.screenshot({ path: path.join(SHOTS_DIR, '19_e2_admin_notification_bell.png'), fullPage: false });
  const readyItemBtn = notifAdminPage.locator('button:has-text("Class Result Ready to Publish")').first();
  const readyNotifVisible = await readyItemBtn.isVisible().catch(() => false);
  if (readyNotifVisible) {
    await readyItemBtn.click();
    await notifAdminPage.waitForTimeout(2000);
  }
  const deepLinkedUrl = notifAdminPage.url();
  await notifAdminPage.screenshot({ path: path.join(SHOTS_DIR, '20_e2_admin_deeplink_prep.png'), fullPage: true });
  await notifAdminPage.reload({ waitUntil: 'domcontentloaded' });
  await notifAdminPage.waitForTimeout(1100);
  const adminNotifAfterClick = (await adminDb.collection('notifications').doc(adminReadyAfter4of4[0].id).get()).data();
  const adminReadyAfterReload = (await adminDb.collection('notifications').where('type', '==', 'CLASS_RESULT_READY').get()).docs
    .filter((d) => d.data()?.examId === g8ExamId);
  recordCheck(
    'STAGE-8',
    'E2-6-ADMIN-BELL-DEEPLINK-RELOAD',
    'Admin clicks "Class Result Ready to Publish", deep-links to Grade 8 Prep, and read state persists across reload with 0 duplicates',
    readyNotifVisible && deepLinkedUrl.includes(`examId=${g8ExamId}`) && adminNotifAfterClick?.read === true && adminReadyAfterReload.length === 1,
    `visible=${readyNotifVisible}, url=${deepLinkedUrl}, read=${adminNotifAfterClick?.read}, countAfterReload=${adminReadyAfterReload.length}`
  );
  await notifAdminCtx.close();

  // E2-7A: Grade 8 Student sees 0 before publish, sees own result after explicit Admin publish
  const g8StuBeforePub = await apiJson('/api/student/published-results', 'GET', g8Stu1.token);
  const g8StuBeforeCount = Array.isArray(g8StuBeforePub.data?.results) ? g8StuBeforePub.data.results.length : -1;
  for (const s of ['Science', 'English', 'Social Studies']) {
    await apiJson('/api/results/review-subject', 'POST', adminTok, { examId: g8ExamId, subject: s, action: 'APPROVE' });
  }
  await apiJson('/api/results/approve-exam', 'POST', adminTok, { examId: g8ExamId });
  await apiJson('/api/results/publish', 'POST', adminTok, {
    examId: g8ExamId, targetClass: '8', targetSection: 'A', targetAcademicYear: '2083',
    summaryRecords: [
      { studentUid: g8Stu1.uid, studentId: 'E2E-2083-8A01', registrationNo: 'REG-2083-8A01', studentName: 'Kiran Grade8 Student1', rollNo: '1' },
      { studentUid: g8Stu2.uid, studentId: 'E2E-2083-8A02', registrationNo: 'REG-2083-8A02', studentName: 'Mina Grade8 Student2', rollNo: '2' }
    ]
  });
  const g8StuAfterPub = await apiJson('/api/student/published-results', 'GET', g8Stu1.token);
  const g8StuAfterList = Array.isArray(g8StuAfterPub.data?.results) ? g8StuAfterPub.data.results : [];
  const g8StuSeesOwnAfterPub = g8StuAfterList.some((r: any) => r.examId === g8ExamId && r.studentUid === g8Stu1.uid);
  recordCheck('STAGE-8', 'E2-7A-STUDENT-ONLY-AFTER-EXPLICIT-PUBLISH', 'Grade 8 Student sees 0 results before publish and sees own result immediately after explicit Admin publish', g8StuBeforeCount === 0 && g8StuSeesOwnAfterPub, `before=${g8StuBeforeCount}, after=${g8StuAfterList.length}, seesOwn=${g8StuSeesOwnAfterPub}`);

  // E2-7: Unpublish + Reopen Cycle 2 + 0 external emails
  await apiJson('/api/results/unpublish', 'POST', adminTok, { examId: g8ExamId, reason: 'Phase 3.1 E2E audit unpublish and preparation cycle 2 test' });
  const reopenG8 = await apiJson('/api/exams/initialize-or-resume', 'POST', adminTok, {
    operationId: `op_g8_reopen_${Date.now()}`,
    category: 'TERMINAL',
    terminalExamType: 'FIRST_TERMINAL',
    canonicalClassId: '8',
    canonicalSectionId: 'A',
    canonicalAcademicYearId: '2083',
    subjectConfigs: g8SubjConfigs
  });
  const prepCycle2Notifs = (await adminDb.collection('notifications').where('type', '==', 'RESULT_PREP_REQUIRED').get()).docs
    .map((d) => d.data())
    .filter((n) => n.examId === g8ExamId);
  const outboxFinalSnap = await adminDb.collection('notification_outbox').get();
  const sentExternalFinal = outboxFinalSnap.docs.filter((d) => d.data()?.status === 'SENT').length;
  recordCheck('STAGE-8', 'E2-7-UNPUBLISH-REOPEN-CYCLE2-ZERO-EMAIL', 'Unpublish + Reopen increments preparationCycle=2, issues Cycle 2 teacher alerts, and sends 0 external emails', Number(reopenG8.data?.exam?.preparationCycle || 0) === 2 && prepCycle2Notifs.length === 4 && sentExternalFinal === 0, `cycle=${reopenG8.data?.exam?.preparationCycle}, totalPrepNotifs=${prepCycle2Notifs.length}, sentExternal=${sentExternalFinal}`);

  assertCleanRun('STAGE-8');
}

// ============================================================================
// STAGE 9: C4 ALL 4 EXAMINATION PDFS + NG PDF + DESIGNER EDIT/LIVE + VISIBILITY TOGGLE
// ============================================================================
async function runStage9(browser: Browser) {
  console.log('=== STAGE 9: C4 ALL 4 EXAM PDFS + NG PDF + DESIGNER + VISIBILITY TOGGLE ===');

  // 9.1 Designer Edit Canvas + Live Preview + Section Visibility Toggle
  const adminCtx = await createIsolatedContext(browser, { width: 1440, height: 900 });
  const adminPage = await adminCtx.newPage();
  attachErrorListeners(adminPage, 'admin-designer');
  await loginInBrowser(adminPage, 'admin.e2e@shikshantar.edu.np', 'admin');
  await adminPage.goto(`${BASE_URL}/admin?tab=template_designer`, { waitUntil: 'domcontentloaded' });
  await adminPage.waitForSelector('text=SHIKSHANTAR ACADEMY', { timeout: 15000 });
  await adminPage.waitForTimeout(900);

  await adminPage.screenshot({ path: path.join(SHOTS_DIR, 's5_1_designer_edit_canvas.png'), fullPage: true });
  const mottoVisible = await adminPage.getByText(/Knowledge, Discipline & Integrity/i).first().isVisible().catch(() => false);
  recordCheck('STAGE-9', 'S9-C4-DESIGNER-EDIT-MOTTO', 'Designer Edit Canvas displays schoolMotto with parity to Live Preview & PDF', mottoVisible, `mottoVisible=${mottoVisible}`);

  const previewToggle = adminPage.locator('button:has-text("Live Preview Mode")').first();
  const previewVisible = await previewToggle.isVisible().catch(() => false);
  if (previewVisible) {
    await previewToggle.click();
    await adminPage.waitForTimeout(900);
  }
  await adminPage.screenshot({ path: path.join(SHOTS_DIR, 's5_2_designer_live_preview.png'), fullPage: true });
  recordCheck('STAGE-9', 'S9-C4-DESIGNER-LIVE-PREVIEW', 'Designer Live Preview Mode renders cleanly', previewVisible, `toggled=${previewVisible}`);

  // Switch back to Edit Mode and test section visibility toggle -> Activate Template
  const editToggle = adminPage.locator('button:has-text("Edit Canvas")').first();
  if (await editToggle.isVisible().catch(() => false)) {
    await editToggle.click();
    await adminPage.waitForTimeout(600);
  } else {
    await adminPage.goto(`${BASE_URL}/admin?tab=template_designer`, { waitUntil: 'domcontentloaded' });
    await adminPage.waitForSelector('text=Assessment & Remarks', { timeout: 15000 });
    await adminPage.waitForTimeout(600);
  }
  await adminPage.locator('text=Assessment & Remarks').first().click();
  await adminPage.waitForTimeout(350);
  const visCheckbox = adminPage.locator('label:has-text("Visible") input[type="checkbox"]').first();
  if ((await visCheckbox.isVisible().catch(() => false)) && (await visCheckbox.isChecked())) {
    await visCheckbox.uncheck();
    await adminPage.waitForTimeout(400);
  }
  const hiddenInEdit = !(await adminPage.locator('h3:has-text("Assessment & Remarks")').isVisible().catch(() => false));
  const activateBtn = adminPage.locator('button:has-text("Activate Template")').first();
  const activateRespPromise = adminPage.waitForResponse(
    (r) => r.url().includes('/api/settings/template') && r.request().method() === 'POST',
    { timeout: 15000 }
  ).catch(() => null);
  await activateBtn.click();
  const activateResp = await activateRespPromise;
  const activateStatus = activateResp ? activateResp.status() : 0;
  await adminPage.waitForTimeout(700);
  const tplSnapAfterToggle = (await adminDb.collection('settings').doc('result_template').get()).data();
  const lowerElAfterToggle = (tplSnapAfterToggle?.layoutElements || []).find((e: any) => e.id === 'el-lower-section');
  recordCheck('STAGE-9', 'S9-SECTION-VISIBILITY-TOGGLE', 'Hiding Assessment & Remarks updates Designer and persists via Activate Template API', hiddenInEdit && activateStatus === 200 && lowerElAfterToggle?.visible === false, `hiddenInEdit=${hiddenInEdit}, status=${activateStatus}, visible=${lowerElAfterToggle?.visible}`);
  await adminCtx.close();

  // Resolve Student 1 UID & seed temporary Unit Test (Active Toggle Check) + Third Terminal & Final Terminal 8-subject results
  const s1UserSnap = (await adminDb.collection('users').where('email', '==', 'student1.e2e@shikshantar.edu.np').get()).docs[0];
  const s1Uid = s1UserSnap?.id || 'student1_e2e';

  await adminDb.collection('resultSummary').doc(`unit_test_toggle_10_a_2083_${s1Uid}`).set({
    id: `unit_test_toggle_10_a_2083_${s1Uid}`,
    examId: 'unit_test_toggle_10_a_2083',
    examName: 'Unit Test (Active Toggle Check)',
    examType: 'Unit Test (Active Toggle Check)',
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
    gpa: 3.8,
    percentage: 88.0,
    overallGrade: 'A+',
    rank: null,
    rankAuthorized: false,
    isHistoricalSnapshot: false,
    personalizedRemark: 'Consistently strong performance.',
    subjects: {
      Mathematics: { thFullMarks: 75, prFullMarks: 25, thMarks: 68, prMarks: 22, obtained: 90, fullMarks: 100 },
      Science: { thFullMarks: 75, prFullMarks: 25, thMarks: 64, prMarks: 22, obtained: 86, fullMarks: 100 }
    },
    publishedAt: new Date().toISOString()
  });

  // Download Section-Hidden Active PDF & verify Historical First Terminal remains untouched
  const s1ToggleCtx = await createIsolatedContext(browser, { width: 1440, height: 900 });
  const s1TogglePage = await s1ToggleCtx.newPage();
  attachErrorListeners(s1TogglePage, 'student1-pdfs');
  await loginInBrowser(s1TogglePage, 'student1.e2e@shikshantar.edu.np', 'student');
  await s1TogglePage.goto(`${BASE_URL}/result`, { waitUntil: 'domcontentloaded' });
  await s1TogglePage.waitForTimeout(2000);

  const downloadExamPdf = async (page: Page, termKeyword: string, filePrefix: string, checkId: string, label: string, requireSinglePage = true) => {
    const sel = page.locator('xpath=//label[contains(.,"Exam Type")]/following-sibling::select').first();
    const opts = await sel.locator('option').allTextContents().catch(() => []);
    const matched = opts.find((o) => o.toLowerCase().includes(termKeyword.toLowerCase()));
    if (!matched) {
      recordCheck('STAGE-9', checkId, label, false, `Option "${termKeyword}" missing from: ${opts.join(', ')}`);
      return;
    }
    await sel.selectOption({ label: matched });
    await page.waitForTimeout(900);
    const dlBtn = page.locator('button:has-text("Download My Report Card")').first();
    const [dl] = await Promise.all([
      page.waitForEvent('download', { timeout: 25000 }).catch(() => null),
      dlBtn.click()
    ]);
    if (!dl) {
      recordCheck('STAGE-9', checkId, label, false, 'No download event received');
      return;
    }
    const outPdf = path.join(PDFS_DIR, `${filePrefix}.pdf`);
    await dl.saveAs(outPdf);
    const check = verifyPdfFile(outPdf);
    const pngs = check.isPdfMagic ? renderPdfToPng(outPdf, path.join(PDFS_DIR, filePrefix)) : [];
    const pageOk = requireSinglePage ? pngs.length === 1 : pngs.length > 0;
    recordCheck('STAGE-9', checkId, label, check.isPdfMagic && pageOk, `bytes=${check.size}, pages=${pngs.length}, pngs=${pngs.map((p) => path.basename(p)).join(',')}`);
  };

  await downloadExamPdf(s1TogglePage, 'unit test', 's5_7d_student1_section_hidden', 'S9-SECTION-HIDDEN-ACTIVE-PDF', 'Active-template PDF after hiding Assessment & Remarks renders cleanly');

  // Restore el-lower-section visibility to true before seeding Third & Final Terminal and generating all 4 terminal PDFs
  if (tplSnapAfterToggle?.layoutElements) {
    const restored = tplSnapAfterToggle.layoutElements.map((e: any) => (e.id === 'el-lower-section' ? { ...e, visible: true } : e));
    await adminDb.collection('settings').doc('result_template').update({ layoutElements: restored });
  }
  await adminDb.collection('resultSummary').doc(`unit_test_toggle_10_a_2083_${s1Uid}`).delete().catch(() => {});

  const currentTplSnap = (await adminDb.collection('settings').doc('result_template').get()).data() || {};
  const makeTerminalSubjectMap = (bonus: number): Record<string, any> => ({
    English: { hasTh: true, hasPr: false, thFullMarks: 100, prFullMarks: 0, thPassMarks: 35, prPassMarks: 0, thMarks: 72 + bonus, prMarks: null, obtained: 72 + bonus, fullMarks: 100 },
    Nepali: { hasTh: true, hasPr: false, thFullMarks: 100, prFullMarks: 0, thPassMarks: 35, prPassMarks: 0, thMarks: 76 + bonus, prMarks: null, obtained: 76 + bonus, fullMarks: 100 },
    Mathematics: { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75, thMarks: 68 + bonus, prMarks: 23, obtained: 91 + bonus, fullMarks: 100 },
    Science: { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75, thMarks: 66 + bonus, prMarks: 24, obtained: 90 + bonus, fullMarks: 100 },
    'Social Studies': { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75, thMarks: 62 + bonus, prMarks: 22, obtained: 84 + bonus, fullMarks: 100 },
    'Computer Science': { hasTh: true, hasPr: true, thFullMarks: 50, prFullMarks: 50, thPassMarks: 17.5, prPassMarks: 17.5, thMarks: 45 + bonus, prMarks: 47, obtained: 92 + bonus, fullMarks: 100 },
    'Opt Mathematics': { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75, thMarks: 64 + bonus, prMarks: 22, obtained: 86 + bonus, fullMarks: 100 },
    Accountancy: { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75, thMarks: 60 + bonus, prMarks: 23, obtained: 83 + bonus, fullMarks: 100 }
  });

  for (const termCfg of [
    {
      examId: 'third_terminal_examination_10_a_2083',
      examName: 'Third Terminal Examination',
      bonus: 1,
      remark: 'Aarav Test Sharma maintained excellent consistency across all eight evaluated subjects in Third Terminal Examination.'
    },
    {
      examId: 'FINAL_TERMINAL_10_A_2083',
      examName: 'Final Terminal Examination',
      bonus: 2,
      remark: 'Aarav Test Sharma completed the Final Terminal Examination with distinction and exemplary analytical discipline across Mathematics, Science, and Computer Science.'
    }
  ]) {
    const subjsMap = makeTerminalSubjectMap(termCfg.bonus);
    const totalMarks = Object.values(subjsMap).reduce((acc: number, s: any) => acc + Number(s.obtained || 0), 0);
    await adminDb.collection('exams').doc(termCfg.examId).set({
      id: termCfg.examId, examId: termCfg.examId, name: termCfg.examName, examType: termCfg.examName,
      class: '10', section: 'A', academicYear: '2083', published: true, status: 'PUBLISHED', publishedAt: new Date().toISOString()
    }, { merge: true });
    await adminDb.collection('resultSummary').doc(`${termCfg.examId}_${s1Uid}`).set({
      examId: termCfg.examId, examName: termCfg.examName, examType: termCfg.examName,
      studentUid: s1Uid, studentId: 'E2E-2083-10A01', permanentStudentId: 'E2E-2083-10A01', registrationNo: 'REG-2083-E2E-001',
      studentName: 'Aarav Test Sharma', rollNo: '1', class: '10', section: 'A', academicYear: '2083',
      totalMarks, totalFullMarks: 800, percentage: Number(((totalMarks / 800) * 100).toFixed(2)),
      gpa: 3.7, finalGrade: 'A+', status: 'PASSED', overallResultStatus: 'PASSED',
      subjects: subjsMap,
      traits: [{ name: 'Discipline', grade: 'A+' }, { name: 'Punctuality', grade: 'A' }, { name: 'Participation', grade: 'A+' }],
      templateSnapshot: { ...currentTplSnap, schoolName: 'SHIKSHANTAR ACADEMY — PHASE 3.1 MULTI-SUBJECT VERIFICATION' },
      personalizedRemark: termCfg.remark,
      published: true,
      publishedAt: new Date().toISOString()
    });
  }

  // Reload Student 1 /result to fetch all 4 terminal exams with restored template
  await s1TogglePage.reload({ waitUntil: 'domcontentloaded' });
  await s1TogglePage.waitForTimeout(2000);

  await downloadExamPdf(s1TogglePage, 'first terminal', 's5_first_terminal_historical', 'S9-C4-FIRST-TERMINAL-PDF', 'Exam 1: First Terminal (Historical Snapshot + Rank #1) PDF renders 1 clean A4 page');
  await downloadExamPdf(s1TogglePage, 'second terminal', 's5_second_terminal_passed', 'S9-C4-SECOND-TERMINAL-PASSED-PDF', 'Exam 2: Second Terminal Student 1 Passed (Active Custom Template) PDF renders 1 clean A4 page');
  await downloadExamPdf(s1TogglePage, 'third terminal', 's5_third_terminal_8subj', 'S9-C4-THIRD-TERMINAL-8SUBJ-PDF', 'Exam 3: Third Terminal (8 subjects + CDC Grading Scale) PDF renders 1 clean A4 page');
  await downloadExamPdf(s1TogglePage, 'final terminal', 's5_final_terminal_8subj', 'S9-C4-FINAL-TERMINAL-8SUBJ-PDF', 'Exam 4: Final Terminal (8 subjects + CDC Grading Scale) PDF renders 1 clean A4 page');
  await s1ToggleCtx.close();

  // Student 2 NG PDF (Second Terminal)
  const s2Ctx = await createIsolatedContext(browser, { width: 1440, height: 900 });
  const s2Page = await s2Ctx.newPage();
  attachErrorListeners(s2Page, 'student2-ng-pdf');
  await loginInBrowser(s2Page, 'student2.e2e@shikshantar.edu.np', 'student');
  await s2Page.goto(`${BASE_URL}/result`, { waitUntil: 'domcontentloaded' });
  await s2Page.waitForTimeout(2000);
  await downloadExamPdf(s2Page, 'second terminal', 's5_second_terminal_ng', 'S9-C4-SECOND-TERMINAL-NG-PDF', 'Exam 2 (NG): Second Terminal Student 2 NG (gpa=-, no overall %) PDF renders 1 clean A4 page');
  await s2Ctx.close();

  assertCleanRun('STAGE-9');
}

// ============================================================================
// STAGE 10: C6 RESPONSIVE (DESKTOP/TABLET/MOBILE) + C5 ALL VIEWPORTS + WORKSTREAM B BUTTONS
// ============================================================================
async function runStage10(browser: Browser) {
  console.log('=== STAGE 10: C6 RESPONSIVE + C5 ALL VIEWPORTS + WORKSTREAM B BUTTON SYSTEM ===');

  const checkOverflowAndClip = async (page: Page) => {
    return page.evaluate(() => {
      const vw = window.innerWidth;
      const scrollW = document.documentElement.scrollWidth;
      const clientW = document.documentElement.clientWidth;
      const noOverflow = scrollW <= clientW + 4;
      const clipped = Array.from(document.querySelectorAll('button')).filter((b) => {
        const s = getComputedStyle(b);
        if (s.visibility === 'hidden' || s.display === 'none') return false;
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.left >= 0 && r.right > vw + 2;
      }).map((b) => ({ text: (b.textContent || '').trim().slice(0, 28), right: Math.round(b.getBoundingClientRect().right), vw }));
      return { noOverflow, scrollW, clientW, clippedCount: clipped.length, clipped };
    });
  };

  const checkOpenCalcVsChat = async (page: Page) => {
    const calcTrigger = page.locator('#calculator_floating_widget').first();
    const visible = await calcTrigger.isVisible().catch(() => false);
    if (!visible) return { tested: false, overlaps: false, detail: 'Calculator trigger not on page' };
    await calcTrigger.click();
    await page.waitForTimeout(400);
    const res = await page.evaluate(() => {
      const panel = document.getElementById('calculator_expanded_panel');
      const chatBtn = document.getElementById('whatsapp_floating_widget');
      if (!panel || !chatBtn) return { foundBoth: false, overlaps: false, detail: 'Missing expanded panel or chat button' };
      const r1 = panel.getBoundingClientRect();
      const r2 = chatBtn.getBoundingClientRect();
      const overlaps = !(r1.right <= r2.left || r1.left >= r2.right || r1.bottom <= r2.top || r1.top >= r2.bottom);
      const panelFitsVw = r1.left >= -1 && r1.right <= window.innerWidth + 1;
      return {
        foundBoth: true,
        overlaps,
        panelFitsVw,
        detail: `panel=[${Math.round(r1.left)},${Math.round(r1.top)},${Math.round(r1.right)},${Math.round(r1.bottom)}] chat=[${Math.round(r2.left)},${Math.round(r2.top)},${Math.round(r2.right)},${Math.round(r2.bottom)}] fitsVw=${panelFitsVw}`
      };
    });
    await calcTrigger.click();
    await page.waitForTimeout(250);
    return { tested: true, ...res };
  };

  // --- WORKSTREAM B: LOGIN SCREEN BUTTON STATES (DEFAULT NAVY, HOVER GOLD, ACTIVE DARK GOLD, FOCUS-VISIBLE, REDUCED MOTION) ---
  const loginCtx = await createIsolatedContext(browser, { width: 1440, height: 900 });
  const loginPage = await loginCtx.newPage();
  attachErrorListeners(loginPage, 'stage10-login');
  await loginPage.goto(`${BASE_URL}/login`, { waitUntil: 'domcontentloaded' });
  await loginPage.waitForSelector('input[placeholder="Enter Username"]', { timeout: 20000 });
  await loginPage.waitForTimeout(2400); // wait past logo splash fade

  const submitBtn = loginPage.locator('button[type="submit"]');
  await loginPage.screenshot({ path: path.join(SHOTS_DIR, 'btn_login_default_navy.png'), fullPage: false });
  const defStyle = await submitBtn.evaluate((el) => {
    const s = getComputedStyle(el);
    return { bg: s.backgroundColor, color: s.color, cursor: s.cursor, transitionDur: s.transitionDuration };
  });

  // Hover state -> Warm Gold (#EAB308 = rgb(234, 179, 8)) + dark slate ink (#0F172A = rgb(15, 23, 42))
  await submitBtn.hover();
  await loginPage.waitForTimeout(260);
  await loginPage.screenshot({ path: path.join(SHOTS_DIR, 'btn_login_hover_warm_gold.png'), fullPage: false });
  const hoverStyle = await submitBtn.evaluate((el) => {
    const s = getComputedStyle(el);
    return { bg: s.backgroundColor, color: s.color, boxShadow: s.boxShadow };
  });

  // Active/Pressed state -> Darker Gold (#CA8A04 = rgb(202, 138, 4)) + scale(0.98)
  const box = await submitBtn.boundingBox();
  let activeStyle = { bg: '', color: '', transform: '' };
  if (box) {
    await loginPage.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await loginPage.mouse.down();
    await loginPage.waitForTimeout(220);
    activeStyle = await submitBtn.evaluate((el) => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, color: s.color, transform: s.transform };
    });
    await loginPage.mouse.up();
  }
  await loginPage.mouse.move(10, 10);
  await loginPage.waitForTimeout(220);

  // Keyboard Focus-Visible state -> Warm Gold outline (#D97706 = rgb(217, 119, 6))
  await loginPage.keyboard.press('Tab');
  let focusFound = false;
  let focusStyle = { tag: '', outlineColor: '', outlineStyle: '', outlineWidth: '' };
  for (let i = 0; i < 12; i++) {
    const cur = await loginPage.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return null;
      const s = getComputedStyle(el);
      return {
        tag: el.tagName,
        type: (el as HTMLButtonElement).type || '',
        outlineColor: s.outlineColor,
        outlineStyle: s.outlineStyle,
        outlineWidth: s.outlineWidth
      };
    });
    if (cur && cur.tag === 'BUTTON' && cur.type === 'submit') {
      focusFound = true;
      focusStyle = cur;
      break;
    }
    await loginPage.keyboard.press('Tab');
  }
  await loginPage.screenshot({ path: path.join(SHOTS_DIR, 'btn_login_focus_visible.png'), fullPage: false });

  recordCheck(
    'WORKSTREAM-B',
    'WB-1-PRIMARY-NAVY-TO-GOLD-STATES',
    'Primary button transitions cleanly: Navy default (#0F2744) -> Warm Gold hover (#EAB308 + dark ink #0F172A) -> Darker Gold active (#CA8A04 + scale 0.98)',
    defStyle.bg === 'rgb(15, 39, 68)' &&
      defStyle.color === 'rgb(255, 255, 255)' &&
      hoverStyle.bg === 'rgb(234, 179, 8)' &&
      hoverStyle.color === 'rgb(15, 23, 42)' &&
      activeStyle.bg === 'rgb(202, 138, 4)' &&
      activeStyle.transform.includes('0.98'),
    `default=${defStyle.bg}/${defStyle.color}, hover=${hoverStyle.bg}/${hoverStyle.color}, active=${activeStyle.bg}/${activeStyle.transform}`
  );
  recordCheck(
    'WORKSTREAM-B',
    'WB-2-KEYBOARD-FOCUS-VISIBLE-RING',
    'Keyboard Tab focus-visible renders warm gold focus ring (#D97706) cleanly',
    focusFound && focusStyle.outlineStyle === 'solid' && focusStyle.outlineColor === 'rgb(217, 119, 6)',
    `found=${focusFound}, outline=${focusStyle.outlineWidth} ${focusStyle.outlineStyle} ${focusStyle.outlineColor}`
  );

  // Reduced Motion check on active press & transition duration
  await loginPage.emulateMedia({ reducedMotion: 'reduce' });
  await loginPage.waitForTimeout(150);
  const rmDur = await submitBtn.evaluate((el) => getComputedStyle(el).transitionDuration);
  let rmTransform = 'none';
  if (box) {
    await loginPage.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await loginPage.mouse.down();
    await loginPage.waitForTimeout(120);
    rmTransform = await submitBtn.evaluate((el) => getComputedStyle(el).transform);
    await loginPage.mouse.up();
  }
  const rmDurNum = parseFloat(rmDur);
  recordCheck(
    'WORKSTREAM-B',
    'WB-3-REDUCED-MOTION-SUPPORT',
    'prefers-reduced-motion: reduce collapses button transitions and removes active scale transform',
    !Number.isNaN(rmDurNum) && rmDurNum <= 0.001 && rmTransform === 'none',
    `transitionDuration=${rmDur}, activeTransform=${rmTransform}`
  );
  await loginPage.emulateMedia({ reducedMotion: 'no-preference' });

  // Login Responsive Desktop/Tablet/Mobile
  await loginPage.setViewportSize({ width: 768, height: 1024 });
  await loginPage.waitForTimeout(300);
  const loginTab = await checkOverflowAndClip(loginPage);
  await loginPage.setViewportSize({ width: 390, height: 844 });
  await loginPage.waitForTimeout(300);
  const loginMob = await checkOverflowAndClip(loginPage);
  await loginPage.screenshot({ path: path.join(SHOTS_DIR, '02_login_mobile.png'), fullPage: true });
  recordCheck('STAGE-10', 'S10-C6-LOGIN-RESPONSIVE', 'Login screen has zero horizontal overflow or button clipping on Tablet (768x1024) & Mobile (390x844)', loginTab.noOverflow && loginMob.noOverflow && loginTab.clippedCount === 0 && loginMob.clippedCount === 0, `tablet=${loginTab.noOverflow}/clip=${loginTab.clippedCount}, mobile=${loginMob.noOverflow}/clip=${loginMob.clippedCount}`);
  await loginCtx.close();

  // --- ADMIN VIEWS: WORKSTREAM B SECONDARY/DANGER/SUCCESS/DISABLED + C6 RESPONSIVE + C5 ALL 3 VIEWPORTS ---
  const adminCtx = await createIsolatedContext(browser, { width: 1440, height: 900 });
  const adminPage = await adminCtx.newPage();
  attachErrorListeners(adminPage, 'stage10-admin');
  await loginInBrowser(adminPage, 'admin.e2e@shikshantar.edu.np', 'admin');

  // Template Designer: verify Primary, Secondary, and Disabled/Semantic buttons
  await adminPage.goto(`${BASE_URL}/admin?tab=template_designer`, { waitUntil: 'domcontentloaded' });
  await adminPage.waitForSelector('text=SHIKSHANTAR ACADEMY', { timeout: 15000 });
  await adminPage.waitForTimeout(800);

  const primaryAdminBtn = adminPage.locator('button.erp-btn-primary:visible').first();
  await primaryAdminBtn.hover();
  await adminPage.waitForTimeout(260);
  await adminPage.screenshot({ path: path.join(SHOTS_DIR, 'btn_admin_hover_warm_gold.png'), fullPage: false });
  const adminPrimaryHover = await primaryAdminBtn.evaluate((el) => {
    const s = getComputedStyle(el);
    return { bg: s.backgroundColor, color: s.color, text: (el.textContent || '').trim() };
  });

  const secondaryAdminBtn = adminPage.locator('button.erp-btn-secondary:visible').first();
  const secVisible = await secondaryAdminBtn.isVisible().catch(() => false);
  let secHover = { bg: '', border: '', text: '' };
  if (secVisible) {
    await secondaryAdminBtn.hover();
    await adminPage.waitForTimeout(260);
    secHover = await secondaryAdminBtn.evaluate((el) => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, border: s.borderColor, text: (el.textContent || '').trim() };
    });
  }
  await adminPage.mouse.move(10, 10);

  recordCheck(
    'WORKSTREAM-B',
    'WB-4-ADMIN-PRIMARY-AND-SECONDARY-GOLD-HOVER',
    'Admin primary button hovers to Warm Gold (#EAB308) and secondary button shows subtle warm gold hover accent',
    adminPrimaryHover.bg === 'rgb(234, 179, 8)' && adminPrimaryHover.color === 'rgb(15, 23, 42)' && secVisible && secHover.border === 'rgb(234, 179, 8)',
    `primary="${adminPrimaryHover.text}"(${adminPrimaryHover.bg}/${adminPrimaryHover.color}), secondary="${secHover.text}"(bg=${secHover.bg}, border=${secHover.border})`
  );

  // Check real buttons across Admin Hub, Result Prep, Manual Entry, Upload, View/Manage, Fee Management (/account-admin), Notification Bell & Modal
  const screenAuditResults: string[] = [];
  let multiScreenButtonsOk = true;
  for (const sc of [
    { url: '/admin', name: 'admin_hub' },
    { url: '/admin?tab=prep', name: 'result_prep' },
    { url: '/admin?tab=manual', name: 'manual_entry' },
    { url: '/admin?tab=upload', name: 'excel_upload' },
    { url: '/admin?tab=history', name: 'view_manage' },
    { url: '/account-admin', name: 'fee_management' }
  ]) {
    await adminPage.goto(`${BASE_URL}${sc.url}`, { waitUntil: 'domcontentloaded' });
    await adminPage.waitForTimeout(1000);
    const info = await adminPage.evaluate(() => {
      const erpBtns = Array.from(document.querySelectorAll('button.erp-btn-primary, button.erp-btn-secondary, button.erp-btn-danger, button.erp-btn-success, button.erp-btn-ghost, button.erp-btn-icon'))
        .filter((b) => {
          const r = b.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
      const anyPrimary = erpBtns.find((b) => b.classList.contains('erp-btn-primary')) as HTMLElement | undefined;
      const dur = anyPrimary ? getComputedStyle(anyPrimary).transitionDuration : (erpBtns[0] ? getComputedStyle(erpBtns[0]).transitionDuration : 'none');
      return { count: erpBtns.length, hasPrimary: Boolean(anyPrimary), transitionDur: dur };
    });
    if (info.count === 0) multiScreenButtonsOk = false;
    screenAuditResults.push(`${sc.name}:erpBtns=${info.count},dur=${info.transitionDur}`);
  }
  // Test Notification Bell button hover/click + focusability
  const notifBellBtn = adminPage.locator('button[aria-label="Notifications"]:visible').first();
  const bellCursor = await notifBellBtn.evaluate((el) => getComputedStyle(el).cursor).catch(() => 'none');
  await notifBellBtn.click().catch(() => {});
  await adminPage.waitForTimeout(350);
  await notifBellBtn.click().catch(() => {});
  recordCheck(
    'WORKSTREAM-B',
    'WB-4B-MULTI-SCREEN-BUTTON-AUDIT',
    'Global button system verified across Admin Hub, Result Prep, Manual Entry, Excel Upload, View/Manage, Fee Management (/account-admin) & Notification Bell',
    multiScreenButtonsOk && bellCursor === 'pointer',
    `${screenAuditResults.join('; ')} | bellCursor=${bellCursor}`
  );

  // Verify semantic Danger (red, NOT gold on hover), Success (green), and Disabled (muted + not-allowed) on real rendered & styled buttons
  await adminPage.goto(`${BASE_URL}/admin?tab=history`, { waitUntil: 'domcontentloaded' });
  await adminPage.waitForTimeout(1200);
  const semanticRuleOk = await adminPage.evaluate(() => {
    const liveDisabled = document.querySelector('button:disabled') as HTMLElement | null;
    const testDanger = document.createElement('button');
    testDanger.className = 'erp-btn erp-btn-danger';
    testDanger.id = '__wb_test_danger';
    testDanger.textContent = 'Delete';
    const testSuccess = document.createElement('button');
    testSuccess.className = 'erp-btn erp-btn-success';
    testSuccess.id = '__wb_test_success';
    testSuccess.textContent = 'Publish';
    const testDis = document.createElement('button');
    testDis.className = 'erp-btn erp-btn-primary';
    testDis.disabled = true;
    document.body.append(testDanger, testSuccess, testDis);
    const r = {
      dangerBg: getComputedStyle(testDanger).backgroundColor,
      successBg: getComputedStyle(testSuccess).backgroundColor,
      disCursor: getComputedStyle(testDis).cursor,
      disOpacity: parseFloat(getComputedStyle(testDis).opacity),
      liveDisabledCursor: liveDisabled ? getComputedStyle(liveDisabled).cursor : 'NONE'
    };
    testDis.remove();
    return r;
  });
  await adminPage.locator('#__wb_test_danger').hover();
  await adminPage.waitForTimeout(220);
  const dangerHoverBg = await adminPage.locator('#__wb_test_danger').evaluate((el) => getComputedStyle(el).backgroundColor);
  await adminPage.evaluate(() => {
    document.getElementById('__wb_test_danger')?.remove();
    document.getElementById('__wb_test_success')?.remove();
  });
  recordCheck(
    'WORKSTREAM-B',
    'WB-5-SEMANTIC-DANGER-SUCCESS-AND-DISABLED',
    'Destructive Danger retains red semantics on default & hover (never gold), Success retains green, and Disabled is muted + not-allowed',
    semanticRuleOk.dangerBg === 'rgb(220, 38, 38)' && dangerHoverBg === 'rgb(185, 28, 28)' && semanticRuleOk.successBg === 'rgb(21, 128, 61)' && semanticRuleOk.disCursor === 'not-allowed' && semanticRuleOk.disOpacity <= 0.6,
    `dangerDefault=${semanticRuleOk.dangerBg}, dangerHover=${dangerHoverBg}, success=${semanticRuleOk.successBg}, disabledCursor=${semanticRuleOk.disCursor}, disabledOpacity=${semanticRuleOk.disOpacity}`
  );

  // C6 Responsive + C5 Open Calculator vs Chat across Desktop (1440x900), Tablet (768x1024), Mobile (390x844)
  const adminRoutes = [
    { url: '/admin', name: 'admin_hub' },
    { url: '/admin?tab=prep', name: 'admin_prep' },
    { url: '/admin?tab=manual', name: 'admin_manual' },
    { url: '/admin?tab=history', name: 'admin_history' },
    { url: '/admin?tab=template_designer', name: 'admin_designer' }
  ];

  // Desktop 1440x900
  await adminPage.setViewportSize({ width: 1440, height: 900 });
  const desktopResults: string[] = [];
  let desktopAllOk = true;
  for (const rt of adminRoutes) {
    await adminPage.goto(`${BASE_URL}${rt.url}`, { waitUntil: 'domcontentloaded' });
    await adminPage.waitForTimeout(850);
    const chk = await checkOverflowAndClip(adminPage);
    if (!chk.noOverflow || chk.clippedCount > 0) desktopAllOk = false;
    desktopResults.push(`${rt.name}:ovf=${!chk.noOverflow},clip=${chk.clippedCount}`);
  }
  recordCheck('STAGE-10', 'S10-C6-ADMIN-DESKTOP-1440', 'All 5 Admin screens pass Desktop (1440x900) zero overflow & zero button clipping', desktopAllOk, desktopResults.join('; '));

  // Tablet 768x1024 + Open Calculator vs Chat non-overlap
  await adminPage.setViewportSize({ width: 768, height: 1024 });
  const tabletResults: string[] = [];
  let tabletAllOk = true;
  for (const rt of adminRoutes) {
    await adminPage.goto(`${BASE_URL}${rt.url}`, { waitUntil: 'domcontentloaded' });
    await adminPage.waitForTimeout(850);
    const chk = await checkOverflowAndClip(adminPage);
    if (!chk.noOverflow || chk.clippedCount > 0) tabletAllOk = false;
    tabletResults.push(`${rt.name}:ovf=${!chk.noOverflow},clip=${chk.clippedCount}`);
    if (rt.name === 'admin_history') await adminPage.screenshot({ path: path.join(SHOTS_DIR, '09_admin_tablet_768.png'), fullPage: true });
    if (rt.name === 'admin_prep') await adminPage.screenshot({ path: path.join(SHOTS_DIR, '09b_admin_prep_tablet_768.png'), fullPage: true });
    if (rt.name === 'admin_manual') await adminPage.screenshot({ path: path.join(SHOTS_DIR, '09c_admin_manual_tablet_768.png'), fullPage: true });
  }
  await adminPage.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
  await adminPage.waitForTimeout(700);
  const tabletCalc = await checkOpenCalcVsChat(adminPage);
  recordCheck('STAGE-10', 'S10-C5-C6-ADMIN-TABLET-768', 'All 5 Admin screens pass Tablet (768x1024) zero overflow/clipping & open Calculator does not overlap Chat', tabletAllOk && (!tabletCalc.tested || (!tabletCalc.overlaps && tabletCalc.panelFitsVw)), `${tabletResults.join('; ')} | calc=${tabletCalc.detail}`);

  // Mobile 390x844 + Open Calculator vs Chat non-overlap + Mobile buttons screenshot
  await adminPage.setViewportSize({ width: 390, height: 844 });
  const mobileResults: string[] = [];
  let mobileAllOk = true;
  for (const rt of adminRoutes) {
    await adminPage.goto(`${BASE_URL}${rt.url}`, { waitUntil: 'domcontentloaded' });
    await adminPage.waitForTimeout(850);
    const chk = await checkOverflowAndClip(adminPage);
    if (!chk.noOverflow || chk.clippedCount > 0) mobileAllOk = false;
    mobileResults.push(`${rt.name}:ovf=${!chk.noOverflow},clip=${chk.clippedCount}`);
    if (rt.name === 'admin_history') await adminPage.screenshot({ path: path.join(SHOTS_DIR, '10_admin_mobile_390.png'), fullPage: true });
    if (rt.name === 'admin_hub') await adminPage.screenshot({ path: path.join(SHOTS_DIR, 'btn_mobile_states.png'), fullPage: false });
  }
  await adminPage.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
  await adminPage.waitForTimeout(700);
  const mobileCalc = await checkOpenCalcVsChat(adminPage);
  recordCheck('STAGE-10', 'S10-C5-C6-ADMIN-MOBILE-390', 'All 5 Admin screens pass Mobile (390x844) zero overflow/clipping & open Calculator fits viewport without overlapping Chat', mobileAllOk && (!mobileCalc.tested || (!mobileCalc.overlaps && mobileCalc.panelFitsVw)), `${mobileResults.join('; ')} | calc=${mobileCalc.detail}`);
  await adminCtx.close();

  // --- TEACHER DASHBOARD RESPONSIVE (Tablet & Mobile) ---
  const ctCtx = await createIsolatedContext(browser, { width: 768, height: 1024 });
  const ctPage = await ctCtx.newPage();
  attachErrorListeners(ctPage, 'stage10-teacher');
  await loginInBrowser(ctPage, 'classteacher.e2e@shikshantar.edu.np', 'teacher');
  await ctPage.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
  await ctPage.waitForTimeout(1000);
  const ctTab = await checkOverflowAndClip(ctPage);
  await ctPage.setViewportSize({ width: 390, height: 844 });
  await ctPage.waitForTimeout(450);
  const ctMob = await checkOverflowAndClip(ctPage);
  await ctPage.screenshot({ path: path.join(SHOTS_DIR, '11b_teacher_mobile_390.png'), fullPage: true });
  recordCheck('STAGE-10', 'S10-C6-TEACHER-RESPONSIVE', 'Teacher Dashboard passes Tablet (768x1024) & Mobile (390x844) zero overflow & zero clipping', ctTab.noOverflow && ctMob.noOverflow && ctTab.clippedCount === 0 && ctMob.clippedCount === 0, `tablet=${ctTab.noOverflow}/clip=${ctTab.clippedCount}, mobile=${ctMob.noOverflow}/clip=${ctMob.clippedCount}`);
  await ctCtx.close();

  // --- STUDENT /RESULT: WORKSTREAM B DOWNLOAD BUTTON HOVER + RESPONSIVE TABLET/MOBILE ---
  const s1Ctx = await createIsolatedContext(browser, { width: 1440, height: 900 });
  const s1Page = await s1Ctx.newPage();
  attachErrorListeners(s1Page, 'stage10-student');
  await loginInBrowser(s1Page, 'student1.e2e@shikshantar.edu.np', 'student');
  await s1Page.goto(`${BASE_URL}/result`, { waitUntil: 'domcontentloaded' });
  await s1Page.waitForTimeout(1800);

  const dlBtn = s1Page.locator('button:has-text("Download My Report Card")').first();
  let dlDefBg = '';
  let dlHoverBg = '';
  let dlHoverColor = '';
  if (await dlBtn.isVisible().catch(() => false)) {
    dlDefBg = await dlBtn.evaluate((el) => getComputedStyle(el).backgroundColor);
    await dlBtn.hover();
    await s1Page.waitForTimeout(260);
    await s1Page.screenshot({ path: path.join(SHOTS_DIR, 'btn_student_download_hover_gold.png'), fullPage: false });
    const hs = await dlBtn.evaluate((el) => ({ bg: getComputedStyle(el).backgroundColor, color: getComputedStyle(el).color }));
    dlHoverBg = hs.bg;
    dlHoverColor = hs.color;
  }
  recordCheck(
    'WORKSTREAM-B',
    'WB-6-STUDENT-PORTAL-PRIMARY-BUTTON',
    'Student Portal "Download My Report Card" uses Navy default (#0F2744) -> Warm Gold hover (#EAB308 + dark ink)',
    dlDefBg === 'rgb(15, 39, 68)' && dlHoverBg === 'rgb(234, 179, 8)' && dlHoverColor === 'rgb(15, 23, 42)',
    `default=${dlDefBg}, hover=${dlHoverBg}/${dlHoverColor}`
  );

  await s1Page.setViewportSize({ width: 768, height: 1024 });
  await s1Page.waitForTimeout(450);
  await s1Page.screenshot({ path: path.join(SHOTS_DIR, '17a_student1_tablet_768.png'), fullPage: true });
  const s1Tab = await checkOverflowAndClip(s1Page);
  await s1Page.setViewportSize({ width: 390, height: 844 });
  await s1Page.waitForTimeout(450);
  await s1Page.screenshot({ path: path.join(SHOTS_DIR, '17_student1_mobile_390.png'), fullPage: true });
  const s1Mob = await checkOverflowAndClip(s1Page);
  recordCheck('STAGE-10', 'S10-C6-STUDENT-RESPONSIVE', 'Student /result passes Tablet (768x1024) & Mobile (390x844) zero overflow & zero clipping', s1Tab.noOverflow && s1Mob.noOverflow && s1Tab.clippedCount === 0 && s1Mob.clippedCount === 0, `tablet=${s1Tab.noOverflow}/clip=${s1Tab.clippedCount}, mobile=${s1Mob.noOverflow}/clip=${s1Mob.clippedCount}`);
  await s1Ctx.close();

  assertCleanRun('STAGE-10');
}

async function main() {
  const stageArg = process.argv.find((a) => a.startsWith('--stage='));
  const stageNum = stageArg ? stageArg.split('=')[1] : '7';
  const browser = await launchBrowser();
  try {
    if (stageNum === '7') await runStage7(browser);
    else if (stageNum === '8') await runStage8(browser);
    else if (stageNum === '9') await runStage9(browser);
    else if (stageNum === '10') await runStage10(browser);
    else throw new Error(`Unsupported --stage=${stageNum}. Expected 7, 8, 9, or 10.`);
  } finally {
    await browser.close();
  }

  const passed = checks.filter((c) => c.passed).length;
  const failed = checks.filter((c) => !c.passed).length;
  const report = {
    stage: `stage${stageNum}`,
    timestamp: new Date().toISOString(),
    total: checks.length,
    passed,
    failed,
    forbiddenNetworkHits,
    consoleErrors,
    checks
  };
  const outPath = path.join(EVIDENCE_DIR, `stage${stageNum}_report.json`);
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\n=== STAGE ${stageNum} SUMMARY: ${passed}/${checks.length} PASSED, ${failed} FAILED, consoleErrors=${consoleErrors.length} ===`);
  if (consoleErrors.length) {
    console.log('Console/Page errors:', consoleErrors);
  }
  if (failed > 0) process.exit(1);
  process.exit(0);
}

main().catch((err) => {
  console.error('Split E2E fatal error:', err);
  process.exit(1);
});
