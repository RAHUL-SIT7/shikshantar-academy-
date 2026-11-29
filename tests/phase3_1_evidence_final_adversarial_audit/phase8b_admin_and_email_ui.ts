import http from 'http';
import net from 'net';
import fs from 'fs';
import path from 'path';
import express from 'express';
import admin from 'firebase-admin';
import { chromium } from 'playwright';

const AUDIT_DIR = path.join(process.cwd(), 'tests', 'phase3_1_evidence_final_adversarial_audit');
const SHOTS_DIR = path.join(AUDIT_DIR, 'screenshots');
const EMAILS_DIR = path.join(AUDIT_DIR, 'emails');
const PROJECT_ID = 'demo-shikshantar-test';
const AUTH_EMULATOR_HOST = '127.0.0.1:9098';
const FIRESTORE_EMULATOR_HOST = '127.0.0.1:8085';

process.env.USE_FIREBASE_EMULATOR = 'true';
process.env.NODE_ENV = 'test';
process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH_EMULATOR_HOST;
process.env.FIRESTORE_EMULATOR_HOST = FIRESTORE_EMULATOR_HOST;
process.env.GOOGLE_CLOUD_PROJECT = PROJECT_ID;
process.env.GCLOUD_PROJECT = PROJECT_ID;
process.env.FIREBASE_PROJECT_ID = PROJECT_ID;
delete process.env.RESEND_API_KEY;
delete process.env.RESEND_API_URL;

async function main() {
  await fetch(`http://${FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: 'DELETE' });
  await fetch(`http://${AUTH_EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/accounts`, { method: 'DELETE' });

  const { createApp } = await import('../../server.js');
  const app = await createApp({ skipVite: true, skipOutboxWorker: true });
  const distE2ePath = '/tmp/dist_e2e';
  const publicPath = path.join(process.cwd(), 'public');
  if (fs.existsSync(publicPath)) app.use(express.static(publicPath));
  app.use(express.static(distE2ePath));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(distE2ePath, 'index.html'));
  });
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as net.AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const db = admin.firestore();

  await db.collection('academic_years').doc('2082').set({
    academicYearId: '2082', yearBs: '2082', bsYear: 2082, canonicalAcademicYearId: '2082',
    academicYear: '2082', displayTitle: '2082 BS', status: 'ACTIVE', isCurrent: true
  });
  await db.collection('settings').doc('academic_year').set({ currentAcademicYear: '2082', currentAcademicYearTitle: '2082 BS' });

  const admRes = await fetch(`http://${AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin.ui@test.local', password: 'AdvPass123!', returnSecureToken: true })
  });
  const admJson: any = await admRes.json();
  await db.collection('users').doc(admJson.localId).set({
    uid: admJson.localId, email: 'admin.ui@test.local', fullName: 'Audit Admin', role: 'admin', adminTier: 'primary', status: 'ACTIVE', active: true
  });
  await db.collection('exams').doc('EX_UI_ADMIN_3A').set({
    name: 'First Terminal Examination', examType: 'First Terminal Examination', terminalExamType: 'FIRST_TERMINAL',
    class: '3', section: 'A', academicYear: '2082', canonicalAcademicYearId: '2082', workflowMode: 'CONNECTED', status: 'APPROVED', published: false, preparationCycle: 1
  });
  await db.collection('exams').doc('EX_UI_ADMIN_5A').set({
    name: 'First Terminal Examination', examType: 'First Terminal Examination', terminalExamType: 'FIRST_TERMINAL',
    class: '5', section: 'A', academicYear: '2082', canonicalAcademicYearId: '2082', workflowMode: 'STANDALONE', status: 'DRAFT', published: false, preparationCycle: 1
  });

  const executablePath = '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell';
  const browser = await chromium.launch({ headless: true, ...(fs.existsSync(executablePath) ? { executablePath } : {}) });
  const viewports = [
    { label: 'desktop_1440x900', width: 1440, height: 900 },
    { label: 'laptop_1280x800', width: 1280, height: 800 },
    { label: 'tablet_768x1024', width: 768, height: 1024 },
    { label: 'mobile_390x844', width: 390, height: 844 },
    { label: 'small_mobile_360x800', width: 360, height: 800 }
  ];
  const overflowMap: Record<string, number> = {};
  const overlapObservations: string[] = [];

  try {
    const admCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const admPage = await admCtx.newPage();
    await admPage.route('https://challenges.cloudflare.com/turnstile/**', (route) => {
      route.fulfill({
        status: 200, contentType: 'application/javascript',
        body: `window.turnstile = { render: (el, opts) => { setTimeout(() => opts.callback && opts.callback('mock_tok'), 30); return 'w1'; }, reset: () => {}, remove: () => {} };`
      });
    });
    await admPage.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
    await admPage.waitForSelector('input[placeholder="Enter Username"]', { timeout: 20000 });
    await admPage.fill('input[placeholder="Enter Username"]', 'admin.ui@test.local');
    await admPage.fill('input[placeholder="••••••••"]', 'AdvPass123!');
    await admPage.waitForTimeout(300);
    await admPage.click('button[type="submit"]');
    await admPage.waitForFunction(() => !window.location.pathname.startsWith('/login'), null, { timeout: 25000 });
    await admPage.waitForTimeout(700);

    await admPage.goto(`${baseUrl}/admin`, { waitUntil: 'domcontentloaded' });
    await admPage.waitForSelector('[data-testid="admin-tab-bulk-publish"]', { timeout: 20000 });
    await admPage.click('[data-testid="admin-tab-bulk-publish"]');
    await admPage.waitForSelector('[data-testid="bulk-publication-center"]', { timeout: 15000 });
    await admPage.waitForTimeout(500);

    for (const vp of viewports) {
      await admPage.setViewportSize({ width: vp.width, height: vp.height });
      await admPage.waitForTimeout(300);
      overflowMap[`admin_bulk_${vp.label}`] = await admPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      const hits = await admPage.evaluate(() => {
        const fixedBtns = Array.from(document.querySelectorAll('button, a')).filter((el) => {
          const st = window.getComputedStyle(el);
          return st.position === 'fixed' && el.getBoundingClientRect().width > 0;
        });
        const targets = Array.from(document.querySelectorAll('[data-testid="bulk-publication-center"] input, [data-testid="bulk-publication-center"] select, [data-testid="bulk-publication-center"] button, [data-testid="bulk-publication-center"] h2'));
        const out: string[] = [];
        for (const fb of fixedBtns) {
          const fr = fb.getBoundingClientRect();
          for (const t of targets) {
            const tr = t.getBoundingClientRect();
            if (!(fr.right <= tr.left || fr.left >= tr.right || fr.bottom <= tr.top || fr.top >= tr.bottom)) {
              out.push(`${(fb.textContent || 'fixed').trim()} overlaps ${t.tagName}("${(t.textContent || t.getAttribute('placeholder') || '').trim().slice(0, 35)}")`);
            }
          }
        }
        return out;
      });
      if (hits.length > 0) overlapObservations.push(`${vp.label}: ${hits.join('; ')}`);
      await admPage.screenshot({ path: path.join(SHOTS_DIR, `admin_bulk_${vp.label}.png`) });
    }
    await admCtx.close();

    // 10-child email logo enabled vs blocked screenshots
    const tenHtml = fs.readFileSync(path.join(EMAILS_DIR, 'ten_child_digest_preview.html'), 'utf8').replace(/http:\/\/127\.0\.0\.1:\d+\/logo\.png/g, `${baseUrl}/logo.png`);
    const eCtx1 = await browser.newContext({ viewport: { width: 720, height: 1100 } });
    const ep1 = await eCtx1.newPage();
    await ep1.setContent(tenHtml, { waitUntil: 'networkidle' });
    const logoEnabledOk = await ep1.evaluate(() => {
      const img = document.querySelector('img');
      return Boolean(img && img.complete && img.naturalWidth > 0);
    });
    await ep1.screenshot({ path: path.join(SHOTS_DIR, 'email_10child_logo_enabled.png'), fullPage: true });
    await eCtx1.close();

    const eCtx2 = await browser.newContext({ viewport: { width: 720, height: 1100 } });
    const ep2 = await eCtx2.newPage();
    await ep2.route('**/*.png', (route) => route.abort());
    await ep2.setContent(tenHtml, { waitUntil: 'domcontentloaded' });
    await ep2.waitForTimeout(200);
    const logoBlockedAltOk = await ep2.evaluate(() => Boolean(document.querySelector('img')?.getAttribute('alt')?.includes('शिक्षान्तर एकेडेमी')));
    await ep2.screenshot({ path: path.join(SHOTS_DIR, 'email_10child_logo_blocked.png'), fullPage: true });
    await eCtx2.close();

    const result = { overflowMap, overlapObservations, logoEnabledOk, logoBlockedAltOk };
    fs.writeFileSync(path.join(AUDIT_DIR, 'phase8b_admin_email_ui.json'), JSON.stringify(result, null, 2), 'utf8');
    console.log('PHASE8B_RESULT:', JSON.stringify(result));
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((e) => {
  console.error('PHASE8B_ERR:', e);
  process.exit(1);
});
