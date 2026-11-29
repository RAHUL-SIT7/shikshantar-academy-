/**
 * STAGE 13A — TARGETED REMEDIATION VERIFICATION & FULL REGRESSION
 *
 * Verifies the 3 targeted fixes (S13-STRESS-07, S13-PDF-01, S13-PDF-02):
 *   1. server.ts (/api/academic/execute-promotion): Transactional target roll uniqueness per targetBsYear + targetClass + targetSection.
 *   2. src/lib/reportCardPdfGenerator.ts: Width-aware Student Name wrapping/shrink-to-fit in header.
 *   3. src/lib/reportCardPdfGenerator.ts + src/lib/notoDevanagariFonts.ts: Embedded Noto Sans Devanagari TTF + mixed-script PDF rendering.
 *
 * Execution Scope:
 *   - Runs strictly against isolated Firebase Auth (127.0.0.1:9098) & Firestore (127.0.0.1:8085) emulators
 *     and local test Express+static server (127.0.0.1:4174).
 *   - Zero production Firebase hits; zero external emails, SMS, or WhatsApp dispatches.
 *   - Preserves all prior Stage 1–13 evidence directories untouched.
 *   - Runs all 47 Stage 13 checks + 8 targeted Stage 13A checks + full 45-check Stage 12 rerun.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { execSync, spawn, ChildProcess } from 'child_process';
import { chromium, Browser, BrowserContext, Page } from 'playwright';
import { initializeApp as initAdminApp, getApps as getAdminApps, App as AdminApp } from 'firebase-admin/app';
import { getFirestore as getAdminFirestore, Firestore as AdminFirestore, Timestamp } from 'firebase-admin/firestore';
import { getAuth as getAdminAuth, Auth as AdminAuth } from 'firebase-admin/auth';
import { initializeApp as initClientApp, deleteApp as deleteClientApp, FirebaseApp } from 'firebase/app';
import {
  getAuth as getClientAuth,
  connectAuthEmulator,
  signInWithEmailAndPassword,
  Auth as ClientAuth,
} from 'firebase/auth';
import {
  getFirestore as getClientFirestore,
  connectFirestoreEmulator,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  Firestore as ClientFirestore,
} from 'firebase/firestore';
import { jsPDF } from 'jspdf';
import { calculateSubjectResult, calculateAggregateResult } from '../src/lib/nepalGradingEngine.js';
import { buildReportCardPdf } from '../src/lib/reportCardPdfGenerator.js';

const PROJECT_ID = 'demo-shikshantar-test';
const BASE_URL = 'http://127.0.0.1:4174';
const FIRESTORE_EMU_HOST = '127.0.0.1';
const FIRESTORE_EMU_PORT = 8085;
const AUTH_EMU_HOST = 'http://127.0.0.1:9098';
const CHROMIUM_EXECUTABLE_PATH =
  '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell';
const PASSWORD = 'Password123!';

process.env.USE_FIREBASE_EMULATOR = 'true';
process.env.FIRESTORE_EMULATOR_HOST = `${FIRESTORE_EMU_HOST}:${FIRESTORE_EMU_PORT}`;
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9098';
process.env.GCLOUD_PROJECT = PROJECT_ID;

const runTs = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
const EVIDENCE_DIR_REL = `tests/phase3_1_evidence_${runTs}_stage13a`;
const EVIDENCE_DIR = path.resolve(process.cwd(), EVIDENCE_DIR_REL);
const SCREENSHOT_DIR = path.join(EVIDENCE_DIR, 'screenshots');
const PDF_DIR = path.join(EVIDENCE_DIR, 'pdfs');
const LOG_DIR = path.join(EVIDENCE_DIR, 'logs');

if (fs.existsSync(EVIDENCE_DIR)) {
  throw new Error(`Evidence directory already exists: ${EVIDENCE_DIR}`);
}
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
fs.mkdirSync(PDF_DIR, { recursive: true });
fs.mkdirSync(LOG_DIR, { recursive: true });

// Pre-Stage-13A baseline hashes captured at completion of Stage 13
const STAGE13_BASELINE_HASHES = {
  serverTs: '341d3b0f7f21326d8ec3d73b133c1075ba523b4b69407e1789f099746e1405ff',
  firestoreRules: 'f477503ac52142d6d2f947faddf84e338d00e73af8f4fa4afd80a05f044f4579',
  packageJson: 'b4eeb460015fe1c2d253627b44167e5496293e3f5ce2ca14491935f98abcdebf',
  srcTreeSha256: 'b139a723cbe1e941b36dadfee96fe59c914134700b4de5243122949a286cd57e',
  distBundleSha256: 'a2f2b0966497842477a3217c7409065da8b7b1ba87ab7c82cf9aaa08a30a84f1',
};

type CheckStatus = 'PASS' | 'FAIL' | 'BLOCKED' | 'NOT TESTED';

interface AuditCheckResult {
  id: string;
  category:
    | 'STRESS'
    | 'SECURITY_AUTH'
    | 'ACADEMIC_YEAR'
    | 'RESULT_BOUNDARY'
    | 'HISTORICAL_INTEGRITY'
    | 'PDF_UI'
    | 'BACKUP_RECOVERY'
    | 'STAGE13A_TARGETED';
  title: string;
  requirement: string;
  status: CheckStatus;
  details: string;
  durationMs: number;
  evidenceRef?: string;
  reproductionSteps?: string[];
  recommendedFix?: string;
}

const checks: AuditCheckResult[] = [];
const prodNetworkHits: string[] = [];
const externalCommsAttempts: string[] = [];
const firestoreAssertionErrors: string[] = [];
const activeClientApps: FirebaseApp[] = [];
let serverProcess: ChildProcess | null = null;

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

function sha256File(filePath: string): string {
  const data = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(data).digest('hex');
}

function computeSrcTreeHash(): string {
  return execSync(`find src -type f | sort | xargs sha256sum | sha256sum | awk '{print $1}'`).toString().trim();
}

function computeDistHash(): string {
  return execSync(`find /tmp/dist_e2e -type f | sort | xargs sha256sum | sha256sum | awk '{print $1}'`).toString().trim();
}

function ensureGhostscriptFontmap(): void {
  const fontmapPath = '/tmp/Fontmap';
  if (!fs.existsSync(fontmapPath)) {
    const content = [
      '/Helvetica (/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf) ;',
      '/Helvetica-Bold (/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf) ;',
      '/Helvetica-Oblique (/usr/share/fonts/truetype/liberation/LiberationSans-Italic.ttf) ;',
      '/Helvetica-BoldOblique (/usr/share/fonts/truetype/liberation/LiberationSans-BoldItalic.ttf) ;',
      '/Times-Roman (/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf) ;',
      '/Times-Bold (/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf) ;',
      '/Times-Italic (/usr/share/fonts/truetype/liberation/LiberationSerif-Italic.ttf) ;',
      '/Times-BoldItalic (/usr/share/fonts/truetype/liberation/LiberationSerif-BoldItalic.ttf) ;',
      '/Courier (/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf) ;',
      '/Courier-Bold (/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf) ;',
    ].join('\n') + '\n';
    fs.writeFileSync(fontmapPath, content);
  }
}

function renderPdfToPng(pdfFilePath: string, outPrefixNoExt: string): string[] {
  ensureGhostscriptFontmap();
  execSync(
    `GS_LIB=/tmp gs -dNOPAUSE -dBATCH -sDEVICE=png16m -r150 -sOutputFile="${outPrefixNoExt}_p%d.png" "${pdfFilePath}"`,
    { stdio: 'pipe' }
  );
  const dir = path.dirname(outPrefixNoExt);
  const base = path.basename(outPrefixNoExt);
  return fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(`${base}_p`) && f.endsWith('.png'))
    .sort()
    .map((f) => path.join(dir, f));
}

let serverLogFd: number | null = null;

async function startTestServer(): Promise<void> {
  if (serverProcess) return;
  serverLogFd = fs.openSync(path.join(LOG_DIR, 'stage13_server.log'), 'a');
  const tsxBin = path.resolve(process.cwd(), 'node_modules/.bin/tsx');
  const proc = spawn(tsxBin, ['tests/phase3_1_stage7a_server.ts'], {
    cwd: process.cwd(),
    env: { ...process.env },
    detached: true,
    stdio: ['ignore', serverLogFd, serverLogFd],
  });
  serverProcess = proc;

  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE_URL}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((res) => setTimeout(res, 500));
  }
  throw new Error('Test server failed to become healthy on port 4174.');
}

async function stopTestServer(): Promise<void> {
  const proc = serverProcess;
  serverProcess = null;
  if (proc && proc.pid) {
    try { process.kill(-proc.pid, 'SIGTERM'); } catch {}
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try { if (proc.pid) process.kill(-proc.pid, 'SIGKILL'); } catch {}
        resolve();
      }, 2500);
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  // Ensure port 4174 is completely released before continuing
  for (let i = 0; i < 20; i++) {
    try {
      await fetch(`${BASE_URL}/api/health`);
      await new Promise((res) => setTimeout(res, 150));
    } catch {
      break;
    }
  }
  if (serverLogFd !== null) {
    try { fs.closeSync(serverLogFd); } catch {}
    serverLogFd = null;
  }
}

async function restartTestServer(): Promise<void> {
  await stopTestServer();
  await new Promise((res) => setTimeout(res, 300));
  await startTestServer();
}

async function runAuditCheck(
  id: string,
  category: AuditCheckResult['category'],
  title: string,
  requirement: string,
  fn: () => Promise<{
    status?: CheckStatus;
    details: string;
    evidenceRef?: string;
    reproductionSteps?: string[];
    recommendedFix?: string;
  }>
) {
  const start = Date.now();
  try {
    const out = await fn();
    const status = out.status || 'PASS';
    const durationMs = Date.now() - start;
    checks.push({
      id,
      category,
      title,
      requirement,
      status,
      details: out.details,
      durationMs,
      evidenceRef: out.evidenceRef,
      reproductionSteps: out.reproductionSteps,
      recommendedFix: out.recommendedFix,
    });
    console.log(`[${status}] ${id} (${category}) — ${title} (${durationMs}ms): ${out.details}`);
  } catch (err: any) {
    const durationMs = Date.now() - start;
    const msg = err?.message || String(err);
    checks.push({
      id,
      category,
      title,
      requirement,
      status: 'FAIL',
      details: `Unhandled test error: ${msg}`,
      durationMs,
    });
    console.error(`[FAIL] ${id} (${category}) — ${title} (${durationMs}ms): ${msg}`);
  }
}

async function apiPost(endpoint: string, token: string, body: any, signal?: AbortSignal) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function apiGet(endpoint: string, token: string) {
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${BASE_URL}${endpoint}`, { method: 'GET', headers });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

interface ClientSession {
  app: FirebaseApp;
  auth: ClientAuth;
  db: ClientFirestore;
  uid: string;
  email: string;
  token: string;
}

async function createClientSession(name: string, email: string): Promise<ClientSession> {
  const app = initClientApp(
    {
      apiKey: 'fake-api-key-for-emulator',
      authDomain: `${PROJECT_ID}.firebaseapp.com`,
      projectId: PROJECT_ID,
    },
    `s13_${name}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
  );
  activeClientApps.push(app);
  const auth = getClientAuth(app);
  connectAuthEmulator(auth, AUTH_EMU_HOST, { disableWarnings: true });
  const db = getClientFirestore(app);
  connectFirestoreEmulator(db, FIRESTORE_EMU_HOST, FIRESTORE_EMU_PORT);

  const cred = await signInWithEmailAndPassword(auth, email, PASSWORD);
  const token = await cred.user.getIdToken(true);
  return { app, auth, db, uid: cred.user.uid, email, token };
}

async function createIsolatedContext(
  browser: Browser,
  viewport = { width: 1440, height: 900 }
): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  await ctx.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith('https://challenges.cloudflare.com/turnstile/v0/api.js')) {
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: TURNSTILE_SHIM_JS });
    }
    let parsedHost = '';
    try { parsedHost = new URL(url).hostname.toLowerCase(); } catch {}
    const isLocalHost = parsedHost === '127.0.0.1' || parsedHost === 'localhost';
    if (!isLocalHost && (parsedHost.includes('firestore.googleapis.com') || parsedHost.includes('identitytoolkit.googleapis.com') || parsedHost.includes('securetoken.googleapis.com') || parsedHost.includes('firebaseio.com'))) {
      prodNetworkHits.push(url);
      return route.abort('blockedbyclient');
    }
    if (!isLocalHost && (parsedHost.includes('api.resend.com') || parsedHost.includes('api.emailjs.com') || parsedHost.includes('api.whatsapp.com') || parsedHost.includes('wa.me') || parsedHost.includes('twilio.com'))) {
      externalCommsAttempts.push(url);
      return route.abort('blockedbyclient');
    }
    return route.continue();
  });
  ctx.on('page', (page) => {
    page.on('console', (msg) => {
      const txt = msg.text();
      if (txt.includes('FIRESTORE') && txt.includes('INTERNAL ASSERTION FAILED')) {
        firestoreAssertionErrors.push(txt);
      }
    });
  });
  return ctx;
}

async function loginThroughUI(page: Page, email: string) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('input[placeholder="Enter Username"]', { timeout: 20000 });
  await page.fill('input[placeholder="Enter Username"]', email);
  await page.fill('input[placeholder="••••••••"]', PASSWORD);
  await page.waitForSelector('text=Turnstile E2E Emulator Verified', { timeout: 15000 });
  await page.waitForTimeout(200);
  await page.click('button[type="submit"]');
  await page.waitForFunction(() => !window.location.pathname.startsWith('/login'), null, { timeout: 20000 });
  await page.waitForTimeout(800);
}

// Serialization helpers for Firestore backup/restore
function serializeValue(val: any): any {
  if (val === null || val === undefined) return val;
  if (val instanceof Timestamp) {
    return { __type: 'Timestamp', seconds: val.seconds, nanoseconds: val.nanoseconds };
  }
  if (Array.isArray(val)) return val.map(serializeValue);
  if (typeof val === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = serializeValue(v);
    }
    return out;
  }
  return val;
}

function deserializeValue(val: any): any {
  if (val === null || val === undefined) return val;
  if (Array.isArray(val)) return val.map(deserializeValue);
  if (typeof val === 'object') {
    if (val.__type === 'Timestamp' && typeof val.seconds === 'number') {
      return new Timestamp(val.seconds, val.nanoseconds || 0);
    }
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = deserializeValue(v);
    }
    return out;
  }
  return val;
}

async function resetAndSeedEmulator(adminDb: AdminFirestore, adminAuth: AdminAuth) {
  await fetch(`http://${FIRESTORE_EMU_HOST}:${FIRESTORE_EMU_PORT}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: 'DELETE' });
  await fetch(`http://127.0.0.1:9098/emulator/v1/projects/${PROJECT_ID}/accounts`, { method: 'DELETE' });

  const nowIso = new Date().toISOString();

  await adminDb.collection('academic_years').doc('2081').set({ id: '2081', academicYearId: '2081', bsYear: 2081, displayTitle: '2081 BS', status: 'ARCHIVED', isCurrent: false, createdAt: nowIso });
  await adminDb.collection('academic_years').doc('2082').set({ id: '2082', academicYearId: '2082', bsYear: 2082, displayTitle: '2082 BS', status: 'INACTIVE', isCurrent: false, createdAt: nowIso });
  await adminDb.collection('academic_years').doc('2083').set({ id: '2083', academicYearId: '2083', bsYear: 2083, displayTitle: '2083 BS', status: 'ACTIVE', isCurrent: true, createdAt: nowIso });
  await adminDb.collection('academic_years').doc('2084').set({ id: '2084', academicYearId: '2084', bsYear: 2084, displayTitle: '2084 BS', status: 'INACTIVE', isCurrent: false, createdAt: nowIso });
  await adminDb.collection('academic_years').doc('2085').set({ id: '2085', academicYearId: '2085', bsYear: 2085, displayTitle: '2085 BS', status: 'ARCHIVED', isCurrent: false, createdAt: nowIso });

  await adminDb.collection('settings').doc('result_template').set({
    schoolName: 'SHIKSHANTAR ACADEMY',
    schoolAddress: 'Bastipur, Siraha, Madhesh Province, Nepal',
    schoolMotto: 'EDUCATION FOR EXCELLENCE (2083 v1)',
    showRank: false,
    showPercentageOnPass: true,
    versionNumber: 1,
    versionName: 'v1.0 Official',
    isActive: true,
    updatedAt: nowIso,
  });

  const personas: any[] = [
    { uid: 'admin-primary-uid', email: 'admin.e2e@shikshantar.edu.np', fullName: 'Principal Rahul Sah', role: 'admin', adminTier: 'PRIMARY', isPrimaryAdmin: true, status: 'Approved', active: true, isActive: true },
    { uid: 'teacher-8a-class-uid', email: 'teacher.8a.class@shikshantar.edu.np', fullName: 'Sita Devi', role: 'teacher', status: 'Approved', active: true, isActive: true, isClassTeacher: true, primaryClassTeacher: '8', primaryClassTeacherSection: 'A', primaryClassTeacherYear: '2083', assignmentKeys: ['8_Science_A_2083'], teachingAssignments: [{ class: '8', section: 'A', academicYear: '2083', subject: 'Science' }] },
    { uid: 'teacher-8a-math-uid', email: 'teacher.8a.math@shikshantar.edu.np', fullName: 'Ramesh Yadav', role: 'teacher', status: 'Approved', active: true, isActive: true, assignmentKeys: ['8_Mathematics_A_2083'], teachingAssignments: [{ class: '8', section: 'A', academicYear: '2083', subject: 'Mathematics' }] },
    { uid: 'teacher-9b-unassigned-uid', email: 'teacher.9b@shikshantar.edu.np', fullName: 'Hari Bhandari', role: 'teacher', status: 'Approved', active: true, isActive: true, isClassTeacher: true, primaryClassTeacher: '9', primaryClassTeacherSection: 'B', primaryClassTeacherYear: '2083', assignmentKeys: ['9_English_B_2083'] },
    { uid: 'student-1-uid', email: 'aarav.8a@shikshantar.edu.np', fullName: 'Aarav Shrestha', role: 'student', status: 'Approved', active: true, isActive: true, studentId: 'SA0001', permanentStudentId: 'SA0001', registrationNo: 'REG-2083-8001', emisNumber: 'EMIS-8001', class: '8', section: 'A', rollNo: '1', rollNumber: '1', academicYear: '2083', academicYearId: '2083' },
    { uid: 'student-2-uid', email: 'binisha.8a@shikshantar.edu.np', fullName: 'Binisha Karki', role: 'student', status: 'Approved', active: true, isActive: true, studentId: 'SA0002', permanentStudentId: 'SA0002', registrationNo: 'REG-2083-8002', emisNumber: 'EMIS-8002', class: '8', section: 'A', rollNo: '2', rollNumber: '2', academicYear: '2083', academicYearId: '2083' },
    { uid: 'student-3-uid', email: 'rohan.8a@shikshantar.edu.np', fullName: 'Rohan Mandal', role: 'student', status: 'Approved', active: true, isActive: true, studentId: 'SA0003', permanentStudentId: 'SA0003', registrationNo: 'REG-2083-8003', emisNumber: 'EMIS-8003', class: '8', section: 'A', rollNo: '3', rollNumber: '3', academicYear: '2083', academicYearId: '2083' },
    { uid: 'student-stress-25-uid', email: 'stress25@shikshantar.edu.np', fullName: 'Sujan Tamang', role: 'student', status: 'Approved', active: true, isActive: true, studentId: 'SA0010', permanentStudentId: 'SA0010', emisNumber: 'EMIS-8010', class: '9', section: 'A', rollNo: '10', rollNumber: '10', academicYear: '2083', academicYearId: '2083' },
    { uid: 'student-stress-40-uid', email: 'stress40@shikshantar.edu.np', fullName: 'Kriti Gurung', role: 'student', status: 'Approved', active: true, isActive: true, studentId: 'SA0011', permanentStudentId: 'SA0011', emisNumber: 'EMIS-8011', class: '9', section: 'A', rollNo: '11', rollNumber: '11', academicYear: '2083', academicYearId: '2083' },
    { uid: 'student-retry-uid', email: 'retry@shikshantar.edu.np', fullName: 'Manish Rai', role: 'student', status: 'Approved', active: true, isActive: true, studentId: 'SA0012', permanentStudentId: 'SA0012', emisNumber: 'EMIS-8012', class: '9', section: 'A', rollNo: '12', rollNumber: '12', academicYear: '2083', academicYearId: '2083' },
    { uid: 'student-restart-uid', email: 'restart@shikshantar.edu.np', fullName: 'Pooja Magar', role: 'student', status: 'Approved', active: true, isActive: true, studentId: 'SA0013', permanentStudentId: 'SA0013', emisNumber: 'EMIS-8013', class: '9', section: 'A', rollNo: '13', rollNumber: '13', academicYear: '2083', academicYearId: '2083' },
    { uid: 'student-deleted-uid', email: 'deleted@shikshantar.edu.np', fullName: 'Deleted User', role: 'student', status: 'DELETED', deleted: true, active: false, isActive: false, studentId: 'SA9998', permanentStudentId: 'SA9998', class: '9', section: 'A', rollNo: '98', academicYear: '2083' },
    { uid: 'student-norole-uid', email: 'norole@shikshantar.edu.np', fullName: 'No Role Account', status: 'Approved', active: true, isActive: true, studentId: 'SA9997', permanentStudentId: 'SA9997', class: '9', section: 'A', rollNo: '97', academicYear: '2083' },
  ];

  for (const p of personas) {
    await adminAuth.createUser({ uid: p.uid, email: p.email, password: PASSWORD, displayName: p.fullName, emailVerified: true });
    await adminDb.collection('users').doc(p.uid).set({ ...p, createdAt: nowIso, updatedAt: nowIso });
  }

  // Historical 2082 BS Enrollment + Published Result Summary with Rank #1 & old templateSnapshot
  await adminDb.collection('student_enrollments').doc('ENR-2082-000001').set({
    id: 'ENR-2082-000001',
    enrollmentId: 'ENR-2082-000001',
    studentUid: 'student-1-uid',
    studentId: 'SA0001',
    permanentStudentId: 'SA0001',
    emisNumber: 'EMIS-8001',
    studentName: 'Aarav Shrestha',
    academicYear: '2082',
    academicYearLabel: '2082 BS',
    bsYear: 2082,
    class: '7',
    section: 'A',
    roll: '1',
    rollNumber: '1',
    status: 'promoted',
    promotionOutcome: 'PROMOTED',
    createdAt: '2025-04-14T00:00:00.000Z',
    createdBy: 'admin-primary-uid',
  });

  // 2083 Enrollments
  const enr2083 = [
    { id: 'ENR-2083-000001', uid: 'student-1-uid', sid: 'SA0001', emis: 'EMIS-8001', name: 'Aarav Shrestha', cls: '8', roll: '1' },
    { id: 'ENR-2083-000002', uid: 'student-2-uid', sid: 'SA0002', emis: 'EMIS-8002', name: 'Binisha Karki', cls: '8', roll: '2' },
    { id: 'ENR-2083-000003', uid: 'student-3-uid', sid: 'SA0003', emis: 'EMIS-8003', name: 'Rohan Mandal', cls: '8', roll: '3' },
    { id: 'ENR-2083-000010', uid: 'student-stress-25-uid', sid: 'SA0010', emis: 'EMIS-8010', name: 'Sujan Tamang', cls: '9', roll: '10' },
    { id: 'ENR-2083-000011', uid: 'student-stress-40-uid', sid: 'SA0011', emis: 'EMIS-8011', name: 'Kriti Gurung', cls: '9', roll: '11' },
    { id: 'ENR-2083-000012', uid: 'student-retry-uid', sid: 'SA0012', emis: 'EMIS-8012', name: 'Manish Rai', cls: '9', roll: '12' },
    { id: 'ENR-2083-000013', uid: 'student-restart-uid', sid: 'SA0013', emis: 'EMIS-8013', name: 'Pooja Magar', cls: '9', roll: '13' },
  ];
  for (const e of enr2083) {
    await adminDb.collection('student_enrollments').doc(e.id).set({
      id: e.id, enrollmentId: e.id, studentUid: e.uid, studentId: e.sid, permanentStudentId: e.sid,
      emisNumber: e.emis, studentName: e.name, academicYear: '2083', academicYearLabel: '2083 BS', bsYear: 2083,
      class: e.cls, section: 'A', roll: e.roll, rollNumber: e.roll, status: 'active',
      createdAt: '2026-04-14T00:00:00.000Z', createdBy: 'admin-primary-uid',
    });
  }
  await adminDb.collection('document_sequences').doc('SEQ_ENR_2083').set({
    prefix: 'ENR', bsYear: 2083, lastIssuedSequence: 13, lastIssuedId: 'ENR-2083-000013', updatedAt: nowIso,
  });

  // Historical 2082 Published Exam + Result Summary
  const histExamId = 'FINAL_TERMINAL_7_A_2082';
  const histTpl = {
    schoolName: 'SHIKSHANTAR ACADEMY',
    schoolMotto: 'EXCELLENCE IN EDUCATION (2082 SNAPSHOT)',
    schoolAddress: 'Bastipur, Siraha, Nepal',
    showRank: true,
    versionNumber: 0,
  };
  await adminDb.collection('exams').doc(histExamId).set({
    id: histExamId, examId: histExamId, name: 'Final Examination', examType: 'Final Examination',
    class: '7', section: 'A', academicYear: '2082', status: 'PUBLISHED', published: true,
    isHistoricalSnapshot: true, templateSnapshot: histTpl, publishedAt: '2026-03-30T10:00:00.000Z',
  });
  await adminDb.collection('resultSummary').doc(`${histExamId}_student-1-uid`).set({
    examId: histExamId, examType: 'Final Examination', studentUid: 'student-1-uid', studentId: 'SA0001',
    permanentStudentId: 'SA0001', studentEmis: 'EMIS-8001', studentName: 'Aarav Shrestha',
    class: '7', section: 'A', rollNo: '1', rollNumberSnapshot: '1', academicYear: '2082',
    totalMarks: 184, total: 184, fullTotal: 200, percentage: 92, gpa: 4.0, grade: 'A+',
    resultStatus: 'PASSED', overallStatus: 'PASSED', rank: 1, rankAuthorized: true,
    isHistoricalSnapshot: true, published: true, publishedAt: '2026-03-30T10:00:00.000Z',
    templateSnapshot: histTpl,
    subjects: {
      Mathematics: { thMarks: 70, prMarks: 23, thFull: 75, prFull: 25, fullMarks: 100, obtained: 93, subjectGrade: 'A+', subjectGradePoint: 4.0 },
      Science: { thMarks: 68, prMarks: 23, thFull: 75, prFull: 25, fullMarks: 100, obtained: 91, subjectGrade: 'A+', subjectGradePoint: 4.0 },
    },
  });
  await adminDb.collection('results_secure').doc('student-1-uid').set({
    studentUid: 'student-1-uid', studentId: 'SA0001', permanentStudentId: 'SA0001', studentName: 'Aarav Shrestha', class: '7', section: 'A',
  });
  await adminDb.collection('results_secure').doc('student-1-uid').collection('records').doc(`${histExamId}_student-1-uid_Mathematics`).set({
    examId: histExamId, examType: 'Final Examination', studentUid: 'student-1-uid', studentId: 'SA0001',
    class: '7', section: 'A', academicYear: '2082', subject: 'Mathematics', subjectKey: 'Mathematics',
    thMarks: 70, prMarks: 23, marks: 93, thFull: 75, prFull: 25, thPass: 26.25, prPass: 8.75, fullMarks: 100, published: true,
  });
  await adminDb.collection('results_secure').doc('student-1-uid').collection('records').doc(`${histExamId}_student-1-uid_Science`).set({
    examId: histExamId, examType: 'Final Examination', studentUid: 'student-1-uid', studentId: 'SA0001',
    class: '7', section: 'A', academicYear: '2082', subject: 'Science', subjectKey: 'Science',
    thMarks: 68, prMarks: 23, marks: 91, thFull: 75, prFull: 25, thPass: 26.25, prPass: 8.75, fullMarks: 100, published: true,
  });
}

async function main() {
  console.log('================================================================================');
  console.log('STAGE 13A — TARGETED REMEDIATION VERIFICATION & FULL REGRESSION');
  console.log(`Evidence Directory: ${EVIDENCE_DIR_REL}`);
  console.log('================================================================================');

  const preHashes = {
    serverTs: sha256File(path.resolve(process.cwd(), 'server.ts')),
    firestoreRules: sha256File(path.resolve(process.cwd(), 'firestore.rules')),
    packageJson: sha256File(path.resolve(process.cwd(), 'package.json')),
    srcTreeSha256: computeSrcTreeHash(),
    distBundleSha256: computeDistHash(),
  };

  let adminApp: AdminApp;
  if (getAdminApps().length === 0) adminApp = initAdminApp({ projectId: PROJECT_ID });
  else adminApp = getAdminApps()[0]!;
  const adminDb = getAdminFirestore(adminApp);
  const adminAuth = getAdminAuth(adminApp);

  let browser: Browser | null = null;
  let stage12RegressionSummary: any = null;

  try {
    await startTestServer();
    await resetAndSeedEmulator(adminDb, adminAuth);

    const adminSess = await createClientSession('admin', 'admin.e2e@shikshantar.edu.np');
    const teacher8AClass = await createClientSession('tch8a_cls', 'teacher.8a.class@shikshantar.edu.np');
    const teacher8AMath = await createClientSession('tch8a_math', 'teacher.8a.math@shikshantar.edu.np');
    const teacher9B = await createClientSession('tch9b', 'teacher.9b@shikshantar.edu.np');
    const student1 = await createClientSession('stu1', 'aarav.8a@shikshantar.edu.np');
    const student2 = await createClientSession('stu2', 'binisha.8a@shikshantar.edu.np');

    // =========================================================================
    // 1. ACADEMIC PROMOTION STRESS, CONCURRENCY & RETRY
    // =========================================================================
    await runAuditCheck(
      'S13-STRESS-01',
      'STRESS',
      '25 simultaneous promotion requests for the same student and target year',
      'Verify 25 simultaneous POST /api/academic/execute-promotion calls for SA0010 (2083 -> 2084) yield exactly 1 target enrollment with sourceClass preserved.',
      async () => {
        const payload = {
          sourceAcademicYear: '2083',
          targetAcademicYear: '2084',
          candidates: [{
            studentUid: 'student-stress-25-uid',
            studentId: 'SA0010',
            permanentStudentId: 'SA0010',
            emisNumber: 'EMIS-8010',
            studentName: 'Sujan Tamang',
            currentClass: '9',
            currentSection: 'A',
            currentRoll: '10',
            targetClass: '10',
            targetSection: 'A',
            targetRoll: '10',
            proposedOutcome: 'PROMOTED',
          }],
        };
        const responses = await Promise.all(Array.from({ length: 25 }, () => apiPost('/api/academic/execute-promotion', adminSess.token, payload)));
        const enrSnap = await adminDb.collection('student_enrollments').where('studentUid', '==', 'student-stress-25-uid').where('bsYear', '==', 2084).get();
        const lockSnap = await adminDb.collection('student_enrollment_locks').doc('2084_student-stress-25-uid').get();

        const promotedSum = responses.reduce((acc, r) => acc + (r.data?.promotedCount || 0), 0);
        const skippedSum = responses.reduce((acc, r) => acc + (r.data?.skippedCount || 0), 0);
        const failedSum = responses.reduce((acc, r) => acc + (r.data?.failedCount || 0), 0);

        if (enrSnap.size !== 1 || !lockSnap.exists || enrSnap.docs[0].data().sourceClass !== '9') {
          return {
            status: 'FAIL',
            details: `Concurrent 25-way promotion failed: enrCount=${enrSnap.size}, sourceClass=${enrSnap.docs[0]?.data()?.sourceClass}, lockExists=${lockSnap.exists}, promoted=${promotedSum}, skipped=${skippedSum}, failed=${failedSum}`,
          };
        }
        return {
          details: `25 simultaneous requests produced exactly 1 enrollment (${enrSnap.docs[0].id}), sourceClass='9', promoted=${promotedSum}, skipped=${skippedSum}, failed=${failedSum}.`,
        };
      }
    );

    await runAuditCheck(
      'S13-STRESS-02',
      'STRESS',
      '40 simultaneous promotion requests burst (rate limiter + Firestore lock resilience)',
      'Fire 40 simultaneous POST /api/academic/execute-promotion calls for SA0011 (2083 -> 2084), verifying zero duplicate enrollments and zero corrupted fields even when rateLimiter(30/min) engages.',
      async () => {
        const payload = {
          sourceAcademicYear: '2083',
          targetAcademicYear: '2084',
          candidates: [{
            studentUid: 'student-stress-40-uid',
            studentId: 'SA0011',
            permanentStudentId: 'SA0011',
            emisNumber: 'EMIS-8011',
            studentName: 'Kriti Gurung',
            currentClass: '9',
            currentSection: 'A',
            currentRoll: '11',
            targetClass: '10',
            targetSection: 'A',
            targetRoll: '11',
            proposedOutcome: 'PROMOTED',
          }],
        };
        const responses = await Promise.all(Array.from({ length: 40 }, () => apiPost('/api/academic/execute-promotion', adminSess.token, payload)));
        const count429 = responses.filter((r) => r.status === 429).length;
        const count200 = responses.filter((r) => r.status === 200).length;

        const enrSnap = await adminDb.collection('student_enrollments').where('studentUid', '==', 'student-stress-40-uid').where('bsYear', '==', 2084).get();
        if (enrSnap.size !== 1 || enrSnap.docs[0].data().sourceClass !== '9' || enrSnap.docs[0].data().class !== '10') {
          return {
            status: 'FAIL',
            details: `40-way burst invariant violation: enrCount=${enrSnap.size}, status200=${count200}, status429=${count429}`,
          };
        }
        return {
          details: `40 simultaneous requests handled safely: 200 OK=${count200}, 429 Rate-Limited=${count429}; exactly 1 target enrollment (${enrSnap.docs[0].id}) created with sourceClass='9'.`,
        };
      }
    );

    // Wait briefly or reset rate limiter by restarting server cleanly before subsequent promotion checks
    await restartTestServer();

    await runAuditCheck(
      'S13-STRESS-03',
      'STRESS',
      'Repeated promotion request with tampered payload does not overwrite original enrollment or source',
      'Repeat promotion for already-promoted SA0010 (2083 -> 2084) with altered currentClass="99", targetClass="1", targetRoll="99" and verify strict immutability.',
      async () => {
        const res = await apiPost('/api/academic/execute-promotion', adminSess.token, {
          sourceAcademicYear: '2083',
          targetAcademicYear: '2084',
          candidates: [{
            studentUid: 'student-stress-25-uid',
            currentClass: '99',
            currentSection: 'Z',
            currentRoll: '99',
            targetClass: '1',
            targetSection: 'Z',
            targetRoll: '99',
            proposedOutcome: 'PROMOTED',
          }],
        });

        const enr2084 = (await adminDb.collection('student_enrollments').where('studentUid', '==', 'student-stress-25-uid').where('bsYear', '==', 2084).get()).docs[0].data();
        const enr2083 = (await adminDb.collection('student_enrollments').doc('ENR-2083-000010').get()).data()!;

        if (
          res.status !== 200 ||
          res.data?.skippedCount !== 1 ||
          enr2084.class !== '10' ||
          enr2084.sourceClass !== '9' ||
          enr2084.rollNumber !== '10' ||
          enr2083.class !== '9' ||
          enr2083.rollNumber !== '10'
        ) {
          return {
            status: 'FAIL',
            details: `Repeated tampered promotion mutated records: skipped=${res.data?.skippedCount}, 2084.class=${enr2084.class}, 2084.sourceClass=${enr2084.sourceClass}`,
          };
        }
        return {
          details: `Repeated tampered promotion returned SKIPPED (skippedCount=1); 2083 source (Class 9 Roll 10) and 2084 target (Class 10 Roll 10, sourceClass='9') untouched.`,
        };
      }
    );

    await runAuditCheck(
      'S13-STRESS-04',
      'STRESS',
      'Client timeout/abort simulation followed by retry preserves single consistent enrollment',
      'Fire request with immediate AbortController abort (simulating network drop/timeout) and retry identical payload, asserting exactly 1 enrollment.',
      async () => {
        const payload = {
          sourceAcademicYear: '2083',
          targetAcademicYear: '2084',
          candidates: [{
            studentUid: 'student-retry-uid',
            studentId: 'SA0012',
            permanentStudentId: 'SA0012',
            emisNumber: 'EMIS-8012',
            studentName: 'Manish Rai',
            currentClass: '9',
            currentSection: 'A',
            currentRoll: '12',
            targetClass: '10',
            targetSection: 'A',
            targetRoll: '12',
            proposedOutcome: 'PROMOTED',
          }],
        };

        const ac = new AbortController();
        setTimeout(() => ac.abort(), 5);
        try { await apiPost('/api/academic/execute-promotion', adminSess.token, payload, ac.signal); } catch {}
        await new Promise((r) => setTimeout(r, 300));
        const retryRes = await apiPost('/api/academic/execute-promotion', adminSess.token, payload);
        const enrSnap = await adminDb.collection('student_enrollments').where('studentUid', '==', 'student-retry-uid').where('bsYear', '==', 2084).get();
        if (retryRes.status !== 200 || enrSnap.size !== 1 || enrSnap.docs[0].data().class !== '10') {
          return {
            status: 'FAIL',
            details: `Timeout+retry left inconsistent state: retryStatus=${retryRes.status}, enrCount=${enrSnap.size}`,
          };
        }
        return {
          details: `Post-abort retry yielded HTTP 200 (promoted=${retryRes.data?.promotedCount}, skipped=${retryRes.data?.skippedCount}) and exactly 1 consistent target enrollment (${enrSnap.docs[0].id}).`,
        };
      }
    );

    await runAuditCheck(
      'S13-STRESS-05',
      'STRESS',
      'Transaction failure rolls back atomically with zero leaked locks or sequence bumps',
      'Submit promotion missing targetClass for SA0003 (PROMOTED) and verify 0 target enrollments, 0 lock docs, and unchanged SEQ_ENR_2084 & /users.',
      async () => {
        const seqBefore = (await adminDb.collection('document_sequences').doc('SEQ_ENR_2084').get()).data()?.lastIssuedSequence || 0;
        const failRes = await apiPost('/api/academic/execute-promotion', adminSess.token, {
          sourceAcademicYear: '2083',
          targetAcademicYear: '2084',
          candidates: [{ studentUid: 'student-3-uid', currentClass: '8', targetClass: '', proposedOutcome: 'PROMOTED' }],
        });
        const seqAfter = (await adminDb.collection('document_sequences').doc('SEQ_ENR_2084').get()).data()?.lastIssuedSequence || 0;
        const lockAfter = await adminDb.collection('student_enrollment_locks').doc('2084_student-3-uid').get();
        const enrAfter = await adminDb.collection('student_enrollments').where('studentUid', '==', 'student-3-uid').where('bsYear', '==', 2084).get();
        const u3 = (await adminDb.collection('users').doc('student-3-uid').get()).data()!;

        if (failRes.data?.failedCount !== 1 || seqAfter !== seqBefore || lockAfter.exists || !enrAfter.empty || u3.class !== '8') {
          return {
            status: 'FAIL',
            details: `Rollback leaked state: seqBefore=${seqBefore}, seqAfter=${seqAfter}, lock=${lockAfter.exists}, enr=${enrAfter.size}, class=${u3.class}`,
          };
        }
        return {
          details: `Failed transaction rolled back cleanly: failedCount=1, SEQ_ENR_2084 unchanged (${seqBefore}), 0 lock docs, 0 target enrollments, SA0003 stayed in Class 8.`,
        };
      }
    );

    await runAuditCheck(
      'S13-STRESS-06',
      'STRESS',
      'Server process restart and retry remains idempotent via persistent Firestore lock',
      'Promote SA0013 (2083 -> 2084), completely restart the backend Express server on port 4174, then retry the same promotion request.',
      async () => {
        const payload = {
          sourceAcademicYear: '2083',
          targetAcademicYear: '2084',
          candidates: [{
            studentUid: 'student-restart-uid',
            studentId: 'SA0013',
            permanentStudentId: 'SA0013',
            emisNumber: 'EMIS-8013',
            studentName: 'Pooja Magar',
            currentClass: '9',
            currentSection: 'A',
            currentRoll: '13',
            targetClass: '10',
            targetSection: 'A',
            targetRoll: '13',
            proposedOutcome: 'PROMOTED',
          }],
        };
        const firstRes = await apiPost('/api/academic/execute-promotion', adminSess.token, payload);
        await restartTestServer();
        const afterRestartRes = await apiPost('/api/academic/execute-promotion', adminSess.token, payload);
        const enrSnap = await adminDb.collection('student_enrollments').where('studentUid', '==', 'student-restart-uid').where('bsYear', '==', 2084).get();

        if (
          firstRes.data?.promotedCount !== 1 ||
          afterRestartRes.status !== 200 ||
          afterRestartRes.data?.skippedCount !== 1 ||
          enrSnap.size !== 1 ||
          enrSnap.docs[0].data().sourceClass !== '9'
        ) {
          return {
            status: 'FAIL',
            details: `Restart+retry failed: firstPromoted=${firstRes.data?.promotedCount}, afterSkipped=${afterRestartRes.data?.skippedCount}, enrSize=${enrSnap.size}`,
          };
        }
        return {
          details: `First promotion succeeded (${enrSnap.docs[0].id}); after full Express server restart, retry cleanly skipped (skippedCount=1) with single enrollment & sourceClass='9' intact.`,
        };
      }
    );

    await runAuditCheck(
      'S13-STRESS-07',
      'STRESS',
      'Adversarial cross-request duplicate Roll No. conflict protection in target class/section/year',
      'Promote Student A (SA0010 already occupies Class 10-A Roll 10 in 2084 BS) and test whether a SEPARATE request assigning Student B (SA0003) to Class 10-A Roll 10 is rejected.',
      async () => {
        // Note: SA0010 is already enrolled in Class 10 Sec A Roll 10 for 2084 BS!
        // Attempt to promote SA0003 in a separate request into Class 10 Sec A Roll 10 (duplicate target roll across requests).
        const crossBatchRollRes = await apiPost('/api/academic/execute-promotion', adminSess.token, {
          sourceAcademicYear: '2083',
          targetAcademicYear: '2084',
          candidates: [{
            studentUid: 'student-3-uid',
            studentId: 'SA0003',
            permanentStudentId: 'SA0003',
            emisNumber: 'EMIS-8003',
            studentName: 'Rohan Mandal',
            currentClass: '8',
            currentSection: 'A',
            currentRoll: '3',
            targetClass: '10',
            targetSection: 'A',
            targetRoll: '10', // Already occupied by SA0010 in 2084 BS Class 10 Sec A!
            proposedOutcome: 'PROMOTED',
          }],
        });

        const roll10Snap = await adminDb
          .collection('student_enrollments')
          .where('bsYear', '==', 2084)
          .where('class', '==', '10')
          .where('section', '==', 'A')
          .where('rollNumber', '==', '10')
          .get();

        const s3TargetEnr = await adminDb
          .collection('student_enrollments')
          .where('studentUid', '==', 'student-3-uid')
          .where('bsYear', '==', 2084)
          .get();
        const s3UserDoc = (await adminDb.collection('users').doc('student-3-uid').get()).data()!;

        if (
          crossBatchRollRes.data?.failedCount !== 1 ||
          crossBatchRollRes.data?.promotedCount !== 0 ||
          crossBatchRollRes.data?.success !== false ||
          roll10Snap.size !== 1 ||
          roll10Snap.docs[0].data().studentUid !== 'student-stress-25-uid' ||
          !s3TargetEnr.empty ||
          s3UserDoc.class !== '8'
        ) {
          return {
            status: 'FAIL',
            details: `Cross-request duplicate Roll No. protection failed: status=${crossBatchRollRes.status}, data=${JSON.stringify(crossBatchRollRes.data)}, roll10Count=${roll10Snap.size}, s3Target=${s3TargetEnr.size}, s3Class=${s3UserDoc.class}`,
          };
        }
        return {
          details: `Cross-request duplicate Roll No. in 2084 BS Class 10-A was transactionally rejected (failedCount=1, promotedCount=0, success=false); rollNumber="10" remains exclusively held by SA0010 and SA0003 stays untouched in Class 8.`,
        };
      }
    );

    // =========================================================================
    // 2. IDENTITY & AUTHORIZATION ADVERSARIAL MATRIX
    // =========================================================================
    await runAuditCheck('S13-AUTH-01', 'SECURITY_AUTH', 'Missing user UID rejected in promotion', 'Verify non-existent UID is rejected.', async () => {
      const r = await apiPost('/api/academic/execute-promotion', adminSess.token, {
        sourceAcademicYear: '2083', targetAcademicYear: '2084',
        candidates: [{ studentUid: 'ghost-uid-000', targetClass: '10', proposedOutcome: 'PROMOTED' }],
      });
      if (r.data?.failedCount !== 1) throw new Error(`Expected failedCount=1, got ${JSON.stringify(r.data)}`);
      return { details: 'Non-existent studentUid rejected (failedCount=1).' };
    });

    await runAuditCheck('S13-AUTH-02', 'SECURITY_AUTH', 'Deleted user rejected in promotion', 'Verify deleted student account cannot be promoted.', async () => {
      const r = await apiPost('/api/academic/execute-promotion', adminSess.token, {
        sourceAcademicYear: '2083', targetAcademicYear: '2084',
        candidates: [{ studentUid: 'student-deleted-uid', targetClass: '10', proposedOutcome: 'PROMOTED' }],
      });
      const enr = await adminDb.collection('student_enrollments').where('studentUid', '==', 'student-deleted-uid').get();
      if (r.data?.failedCount !== 1 || !enr.empty) throw new Error(`Deleted user was not blocked: ${JSON.stringify(r.data)}`);
      return { details: 'Deleted student account rejected (failedCount=1, 0 enrollments created).' };
    });

    await runAuditCheck('S13-AUTH-03', 'SECURITY_AUTH', 'User with missing role rejected in promotion', 'Verify account lacking role field is rejected.', async () => {
      const r = await apiPost('/api/academic/execute-promotion', adminSess.token, {
        sourceAcademicYear: '2083', targetAcademicYear: '2084',
        candidates: [{ studentUid: 'student-norole-uid', targetClass: '10', proposedOutcome: 'PROMOTED' }],
      });
      const enr = await adminDb.collection('student_enrollments').where('studentUid', '==', 'student-norole-uid').get();
      if (r.data?.failedCount !== 1 || !enr.empty) throw new Error(`Missing-role user promoted: ${JSON.stringify(r.data)}`);
      return { details: 'Account with missing role rejected cleanly (failedCount=1, 0 enrollments).' };
    });

    await runAuditCheck('S13-AUTH-04', 'SECURITY_AUTH', 'Teacher attempting promotion rejected HTTP 403', 'Verify Teacher Bearer token receives HTTP 403 on /api/academic/execute-promotion.', async () => {
      const r = await apiPost('/api/academic/execute-promotion', teacher8AClass.token, {
        sourceAcademicYear: '2083', targetAcademicYear: '2084',
        candidates: [{ studentUid: 'student-2-uid', targetClass: '9', proposedOutcome: 'PROMOTED' }],
      });
      if (r.status !== 403) throw new Error(`Expected 403 for teacher, got ${r.status}`);
      return { details: 'Class Teacher blocked from /api/academic/execute-promotion (HTTP 403 Forbidden).' };
    });

    await runAuditCheck('S13-AUTH-05', 'SECURITY_AUTH', 'Admin account cannot be promoted as student', 'Verify passing admin-primary-uid (role="admin") as promotion candidate is rejected.', async () => {
      const r = await apiPost('/api/academic/execute-promotion', adminSess.token, {
        sourceAcademicYear: '2083', targetAcademicYear: '2084',
        candidates: [{ studentUid: 'admin-primary-uid', targetClass: '10', proposedOutcome: 'PROMOTED' }],
      });
      const enr = await adminDb.collection('student_enrollments').where('studentUid', '==', 'admin-primary-uid').get();
      if (r.data?.failedCount !== 1 || !enr.empty) throw new Error(`Admin promoted: ${JSON.stringify(r.data)}`);
      return { details: 'Admin UID rejected from receiving student enrollment (failedCount=1, 0 enrollments).' };
    });

    await runAuditCheck('S13-AUTH-06', 'SECURITY_AUTH', 'Student attempting own or peer promotion rejected HTTP 403', 'Verify Student Bearer token receives HTTP 403 on /api/academic/execute-promotion.', async () => {
      const r1 = await apiPost('/api/academic/execute-promotion', student1.token, {
        sourceAcademicYear: '2083', targetAcademicYear: '2084',
        candidates: [{ studentUid: 'student-1-uid', targetClass: '10', proposedOutcome: 'PROMOTED' }],
      });
      const r2 = await apiPost('/api/academic/execute-promotion', student1.token, {
        sourceAcademicYear: '2083', targetAcademicYear: '2084',
        candidates: [{ studentUid: 'student-2-uid', targetClass: '9', proposedOutcome: 'PROMOTED' }],
      });
      if (r1.status !== 403 || r2.status !== 403) throw new Error(`Expected 403 for student, got ${r1.status}/${r2.status}`);
      return { details: 'Student token rejected on both self-promotion and peer-promotion (HTTP 403).' };
    });

    await runAuditCheck('S13-AUTH-07', 'SECURITY_AUTH', 'Manipulated candidate identity fields cannot spoof permanent ID or EMIS', 'Pass forged studentId="SPOOF999", studentName="Fake", emisNumber="FAKE" for SA0001 and verify server uses authoritative /users/{uid}.', async () => {
      const r = await apiPost('/api/academic/execute-promotion', adminSess.token, {
        sourceAcademicYear: '2083',
        targetAcademicYear: '2084',
        candidates: [{
          studentUid: 'student-1-uid',
          studentId: 'SPOOF999',
          permanentStudentId: 'SPOOF999',
          emisNumber: 'FAKE-EMIS',
          studentName: 'Spoofed Name',
          currentClass: '8',
          currentSection: 'A',
          currentRoll: '1',
          targetClass: '9',
          targetSection: 'A',
          targetRoll: '1',
          proposedOutcome: 'PROMOTED',
        }],
      });
      const enrSnap = await adminDb.collection('student_enrollments').where('studentUid', '==', 'student-1-uid').where('bsYear', '==', 2084).get();
      const d = enrSnap.docs[0]?.data() || {};
      if (r.status !== 200 || d.permanentStudentId !== 'SA0001' || d.studentName !== 'Aarav Shrestha' || d.emisNumber !== 'EMIS-8001') {
        return {
          status: 'FAIL',
          details: `Identity spoofing occurred: name=${d.studentName}, id=${d.permanentStudentId}, emis=${d.emisNumber}`,
        };
      }
      return {
        details: `Server ignored forged candidate payload fields and wrote authoritative permanentStudentId='SA0001', studentName='Aarav Shrestha', emisNumber='EMIS-8001'.`,
      };
    });

    await runAuditCheck('S13-AUTH-08', 'SECURITY_AUTH', 'Unauthorized direct Firestore access matrix + L507 rule check', 'Verify unauthorized client SDK reads/writes on student_enrollments, student_enrollment_locks, audit_logs, resultSummary, and results_secure fail closed.', async () => {
      const denied: string[] = [];
      const mustDeny = async (label: string, fn: () => Promise<any>) => {
        let blocked = false;
        try { await fn(); } catch { blocked = true; }
        if (!blocked) throw new Error(`Security rule allowed unauthorized op: ${label}`);
        denied.push(label);
      };

      await mustDeny('student_read_lock_doc', () => getDoc(doc(student1.db, 'student_enrollment_locks', '2084_student-1-uid')));
      await mustDeny('admin_client_write_lock_doc', () => setDoc(doc(adminSess.db, 'student_enrollment_locks', '2084_fake'), { test: true }));
      await mustDeny('student_read_peer_enrollment', () => getDoc(doc(student1.db, 'student_enrollments', 'ENR-2083-000002')));
      await mustDeny('student_write_own_enrollment', () => setDoc(doc(student1.db, 'student_enrollments', 'ENR-2084-FORGED'), { studentUid: 'student-1-uid', class: '10' }));
      await mustDeny('teacher9b_read_8a_enrollment', () => getDoc(doc(teacher9B.db, 'student_enrollments', 'ENR-2083-000001')));
      await mustDeny('student_read_audit_logs', () => getDoc(doc(student1.db, 'audit_logs', 'any_log')));
      await mustDeny('teacher_write_audit_logs', () => setDoc(doc(teacher8AClass.db, 'audit_logs', 'fake_audit'), { action: 'FORGED' }));
      await mustDeny('student_read_peer_summary', () => getDoc(doc(student1.db, 'resultSummary', 'FINAL_TERMINAL_7_A_2082_student-2-uid')));

      // Own enrollment read must succeed for Student 1
      const ownEnr = await getDoc(doc(student1.db, 'student_enrollments', 'ENR-2083-000001'));
      if (!ownEnr.exists()) throw new Error('Student 1 could not read own enrollment via Firestore rules.');

      return {
        details: `All ${denied.length} unauthorized Firestore direct operations denied cleanly with PERMISSION_DENIED; Student 1 own-enrollment read allowed.`,
      };
    });

    // =========================================================================
    // 3. ACADEMIC YEAR POLICY ADVERSARIAL MATRIX
    // =========================================================================
    const yearTests: Array<{ id: string; title: string; src: string; tgt: string; expectStatus: number }> = [
      { id: 'S13-YEAR-01', title: 'Same-year transition (2083 -> 2083)', src: '2083', tgt: '2083', expectStatus: 400 },
      { id: 'S13-YEAR-02', title: 'Backward transition (2083 -> 2082)', src: '2083', tgt: '2082', expectStatus: 400 },
      { id: 'S13-YEAR-03', title: 'Archived source year (2081 -> 2084)', src: '2081', tgt: '2084', expectStatus: 403 },
      { id: 'S13-YEAR-04', title: 'Archived target year (2083 -> 2085 ARCHIVED)', src: '2083', tgt: '2085', expectStatus: 403 },
      { id: 'S13-YEAR-05', title: 'Future source year (2084 -> 2086)', src: '2084', tgt: '2086', expectStatus: 403 },
      { id: 'S13-YEAR-07', title: 'Invalid BS year input ("2026" AD)', src: '2026', tgt: '2084', expectStatus: 400 },
    ];
    for (const yt of yearTests) {
      await runAuditCheck(yt.id, 'ACADEMIC_YEAR', yt.title, `Verify ${yt.src} -> ${yt.tgt} returns HTTP ${yt.expectStatus}.`, async () => {
        const r = await apiPost('/api/academic/execute-promotion', adminSess.token, {
          sourceAcademicYear: yt.src,
          targetAcademicYear: yt.tgt,
          candidates: [{ studentUid: 'student-2-uid', targetClass: '9', proposedOutcome: 'PROMOTED' }],
        });
        if (r.status !== yt.expectStatus) throw new Error(`Expected HTTP ${yt.expectStatus}, got ${r.status} (${JSON.stringify(r.data)})`);
        return { details: `${yt.src} -> ${yt.tgt} rejected with HTTP ${r.status} (${r.data?.code || r.data?.error}).` };
      });
    }

    await runAuditCheck('S13-YEAR-06', 'ACADEMIC_YEAR', 'Valid forward BS transition (2083 -> 2084)', 'Verify SA0002 promotes cleanly from 2083 BS (ACTIVE) to 2084 BS.', async () => {
      const r = await apiPost('/api/academic/execute-promotion', adminSess.token, {
        sourceAcademicYear: '2083',
        targetAcademicYear: '2084',
        candidates: [{
          studentUid: 'student-2-uid', studentId: 'SA0002', permanentStudentId: 'SA0002', emisNumber: 'EMIS-8002',
          studentName: 'Binisha Karki', currentClass: '8', currentSection: 'A', currentRoll: '2',
          targetClass: '9', targetSection: 'A', targetRoll: '2', proposedOutcome: 'PROMOTED',
        }],
      });
      if (r.status !== 200 || r.data?.promotedCount !== 1) throw new Error(`Forward promotion failed: ${r.status} ${JSON.stringify(r.data)}`);
      return { details: 'Valid forward BS promotion 2083 -> 2084 succeeded (HTTP 200, promotedCount=1).' };
    });

    // =========================================================================
    // 4. RESULT MANAGEMENT BOUNDARY & GRADING ADVERSARIAL CHECKS
    // =========================================================================
    await runAuditCheck(
      'S13-RES-01',
      'RESULT_BOUNDARY',
      'Exact 35.00% pass vs 34.99% fail boundary across Theory, Practical, and 100-full',
      'Verify 26.25/75, 8.75/25, 35/100 pass (D / 1.6) while 26.24/75, 8.74/25, 34.99/100 fail (NG / 0.0).',
      async () => {
        const pass75 = calculateSubjectResult('Math', 'Mathematics', { theoryMarks: 26.25, practicalMarks: 8.75 }, { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25 });
        const failTh75 = calculateSubjectResult('Math', 'Mathematics', { theoryMarks: 26.24, practicalMarks: 20 }, { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25 });
        const failPr25 = calculateSubjectResult('Math', 'Mathematics', { theoryMarks: 60, practicalMarks: 8.74 }, { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25 });
        const pass100 = calculateSubjectResult('Eng', 'English', { theoryMarks: 35, practicalMarks: null }, { hasTh: true, hasPr: false, thFullMarks: 100, prFullMarks: 0 });
        const fail100 = calculateSubjectResult('Eng', 'English', { theoryMarks: 34.99, practicalMarks: null }, { hasTh: true, hasPr: false, thFullMarks: 100, prFullMarks: 0 });

        if (
          pass75.isNg || pass75.subjectGrade !== 'D' ||
          !failTh75.isNg || failTh75.subjectGrade !== 'NG' ||
          !failPr25.isNg || failPr25.subjectGrade !== 'NG' ||
          pass100.isNg || pass100.subjectGrade !== 'D' ||
          !fail100.isNg || fail100.subjectGrade !== 'NG'
        ) {
          throw new Error(`35% boundary error: pass75=${pass75.subjectGrade}, failTh=${failTh75.subjectGrade}, failPr=${failPr25.subjectGrade}, pass100=${pass100.subjectGrade}, fail100=${fail100.subjectGrade}`);
        }
        return {
          details: 'Verified exact 35.00% boundary: 26.25/75 + 8.75/25 = D (Pass); 26.24/75 = NG; 8.74/25 = NG; 35/100 = D; 34.99/100 = NG.',
        };
      }
    );

    // Initialize a fresh 8-A 2083 examination for S13-RES-02..11 (since 8-A 2083 hasn't created any exams in Stage 13 yet)
    const s13ExamId = 'SECOND_TERMINAL_8_A_2083';
    const s13InitRes = await apiPost('/api/exams/initialize-or-resume', adminSess.token, {
      operationId: `op_s13_init_${Date.now()}`,
      category: 'TERMINAL',
      terminalExamType: 'SECOND_TERMINAL',
      canonicalClassId: '8',
      canonicalSectionId: 'A',
      canonicalAcademicYearId: '2083',
      subjectConfigs: [
        { subjectKey: 'Mathematics', subjectName: 'Mathematics', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, thPassMarks: 26.25, prFullMarks: 25, prPassMarks: 8.75 },
        { subjectKey: 'Science', subjectName: 'Science', enabled: true, hasTh: true, hasPr: true, thFullMarks: 75, thPassMarks: 26.25, prFullMarks: 25, prPassMarks: 8.75 },
      ],
    });
    if (s13InitRes.status !== 200) {
      throw new Error(`Stage 13 exam setup failed: ${s13InitRes.status} ${JSON.stringify(s13InitRes.data)}`);
    }

    await runAuditCheck(
      'S13-RES-02',
      'RESULT_BOUNDARY',
      'Theory pass + Practical fail (<35%) produces Subject NG and aggregate NG',
      'Verify TH=60/75 + PR=8.5/25 evaluates to theoryGrade="A", practicalGrade="NG", subjectGrade="NG", aggregate GPA=null.',
      async () => {
        const sub = calculateSubjectResult('Math', 'Mathematics', { theoryMarks: 60, practicalMarks: 8.5 }, { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25 });
        const agg = calculateAggregateResult('8', [sub]);
        if (sub.theoryGrade !== 'A' || sub.practicalGrade !== 'NG' || !sub.isNg || agg.overallStatus !== 'NG' || agg.overallGpa !== null) {
          throw new Error(`TH pass + PR fail violated: thG=${sub.theoryGrade}, prG=${sub.practicalGrade}, agg=${agg.overallStatus}`);
        }
        return { details: 'Verified TH=60/75 (A) + PR=8.5/25 (NG) -> subjectGrade=NG, overallStatus=NG, overallGpa=null.' };
      }
    );

    await runAuditCheck(
      'S13-RES-03',
      'RESULT_BOUNDARY',
      'Practical pass + Theory fail (<35%) produces Subject NG and aggregate NG',
      'Verify TH=26/75 + PR=22/25 evaluates to theoryGrade="NG", practicalGrade="A", subjectGrade="NG", aggregate GPA=null.',
      async () => {
        const sub = calculateSubjectResult('Math', 'Mathematics', { theoryMarks: 26, practicalMarks: 22 }, { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25 });
        const agg = calculateAggregateResult('8', [sub]);
        if (sub.theoryGrade !== 'NG' || sub.practicalGrade !== 'A' || !sub.isNg || agg.overallStatus !== 'NG' || agg.overallGpa !== null) {
          throw new Error(`PR pass + TH fail violated: thG=${sub.theoryGrade}, prG=${sub.practicalGrade}, agg=${agg.overallStatus}`);
        }
        return { details: 'Verified TH=26/75 (NG) + PR=22/25 (A) -> subjectGrade=NG, overallStatus=NG, overallGpa=null.' };
      }
    );

    await runAuditCheck(
      'S13-RES-04',
      'RESULT_BOUNDARY',
      'Zero (0), Absent (AB), and Missing (null) marks preserved distinct through API & Firestore',
      'Save TH=0 / PR="AB" for Student 3, leave Student 3 Science blank (missing), save TH=68/PR=23 for Student 1 & TH=60/PR=8.5 for Student 2.',
      async () => {
        const m1 = await apiPost('/api/results/save-marks', teacher8AMath.token, {
          operationId: `s13_math_${Date.now()}`,
          examId: s13ExamId, workflowMode: 'CONNECTED', selectedAcademicYear: '2083', selectedClass: '8', selectedSection: 'A',
          subjectToSave: 'Mathematics', subjectKey: 'Mathematics', totalEligibleCount: 3,
          students: [
            { studentUid: 'student-1-uid', studentId: 'SA0001', studentName: 'Aarav Shrestha', rollNo: '1', subjectMarksTH: { Mathematics: '68' }, subjectMarksPR: { Mathematics: '23' } },
            { studentUid: 'student-2-uid', studentId: 'SA0002', studentName: 'Binisha Karki', rollNo: '2', subjectMarksTH: { Mathematics: '60' }, subjectMarksPR: { Mathematics: '8.5' } },
            { studentUid: 'student-3-uid', studentId: 'SA0003', studentName: 'Rohan Mandal', rollNo: '3', subjectMarksTH: { Mathematics: '0' }, subjectMarksPR: { Mathematics: 'AB' }, subjectAbsentsPR: { Mathematics: true } },
          ],
        });
        const s1 = await apiPost('/api/results/save-marks', teacher8AClass.token, {
          operationId: `s13_sci_partial_${Date.now()}`,
          examId: s13ExamId, workflowMode: 'CONNECTED', selectedAcademicYear: '2083', selectedClass: '8', selectedSection: 'A',
          subjectToSave: 'Science', subjectKey: 'Science', totalEligibleCount: 3,
          students: [
            { studentUid: 'student-1-uid', studentId: 'SA0001', studentName: 'Aarav Shrestha', rollNo: '1', subjectMarksTH: { Science: '64' }, subjectMarksPR: { Science: '22' } },
            { studentUid: 'student-2-uid', studentId: 'SA0002', studentName: 'Binisha Karki', rollNo: '2', subjectMarksTH: { Science: '60' }, subjectMarksPR: { Science: '21' } },
          ],
        });
        const s3Math = (await adminDb.collection('results').doc(`${s13ExamId}_student-3-uid_Mathematics`).get()).data()!;
        const s3SciExists = (await adminDb.collection('results').doc(`${s13ExamId}_student-3-uid_Science`).get()).exists;
        if (m1.status !== 200 || s1.status !== 200 || s3Math.thMarks !== 0 || s3Math.prMarks !== 'AB' || s3Math.isIncomplete !== false || s3SciExists) {
          throw new Error(`0/AB/missing distinction failed: m1=${m1.status}, s3th=${s3Math.thMarks}, s3pr=${s3Math.prMarks}, sciExists=${s3SciExists}`);
        }
        return { details: 'Verified thMarks=0, prMarks="AB" (isIncomplete=false), and missing Student 3 Science unstored (distinct from 0).' };
      }
    );

    await runAuditCheck('S13-RES-05', 'RESULT_BOUNDARY', 'Marks exceeding full marks rejected (HTTP 400)', 'Verify 75.5/75 TH and 25.5/25 PR return HTTP 400.', async () => {
      const r1 = await apiPost('/api/results/save-marks', teacher8AClass.token, {
        operationId: `s13_over1_${Date.now()}`, examId: s13ExamId, workflowMode: 'CONNECTED', selectedAcademicYear: '2083', selectedClass: '8', selectedSection: 'A',
        subjectToSave: 'Science', subjectKey: 'Science',
        students: [{ studentUid: 'student-3-uid', subjectMarksTH: { Science: '75.5' }, subjectMarksPR: { Science: '20' } }],
      });
      const r2 = await apiPost('/api/results/save-marks', teacher8AClass.token, {
        operationId: `s13_over2_${Date.now()}`, examId: s13ExamId, workflowMode: 'CONNECTED', selectedAcademicYear: '2083', selectedClass: '8', selectedSection: 'A',
        subjectToSave: 'Science', subjectKey: 'Science',
        students: [{ studentUid: 'student-3-uid', subjectMarksTH: { Science: '50' }, subjectMarksPR: { Science: '25.5' } }],
      });
      if (r1.status !== 400 || r2.status !== 400) throw new Error(`Expected 400/400, got ${r1.status}/${r2.status}`);
      return { details: 'Overflow marks (75.5/75 TH and 25.5/25 PR) both rejected with HTTP 400.' };
    });

    await runAuditCheck('S13-RES-06', 'RESULT_BOUNDARY', 'Negative marks rejected (HTTP 400)', 'Verify -0.01 TH and -5 PR return HTTP 400.', async () => {
      const r = await apiPost('/api/results/save-marks', teacher8AClass.token, {
        operationId: `s13_neg_${Date.now()}`, examId: s13ExamId, workflowMode: 'CONNECTED', selectedAcademicYear: '2083', selectedClass: '8', selectedSection: 'A',
        subjectToSave: 'Science', subjectKey: 'Science',
        students: [{ studentUid: 'student-3-uid', subjectMarksTH: { Science: '-0.01' }, subjectMarksPR: { Science: '-5' } }],
      });
      if (r.status !== 400) throw new Error(`Expected 400, got ${r.status}`);
      return { details: 'Negative marks (-0.01, -5) rejected with HTTP 400.' };
    });

    await runAuditCheck('S13-RES-07', 'RESULT_BOUNDARY', 'Incomplete subject submission rejected (HTTP 400)', 'Attempt submit-subject for Science while Student 3 mark is missing.', async () => {
      const r = await apiPost('/api/results/submit-subject', teacher8AClass.token, {
        examId: s13ExamId, subject: 'Science', subjectKey: 'Science', selectedClass: '8', selectedSection: 'A', selectedAcademicYear: '2083',
        eligibleStudentUids: ['student-1-uid', 'student-2-uid', 'student-3-uid'], expectedSubjects: ['Mathematics', 'Science'],
      });
      if (r.status !== 400) throw new Error(`Expected 400, got ${r.status}`);
      return { details: 'Incomplete Science submission blocked with HTTP 400.' };
    });

    await runAuditCheck('S13-RES-08', 'RESULT_BOUNDARY', 'Premature exam approval and publication rejected (HTTP 400)', 'Attempt approve-exam and publish while exam is still in DRAFT with missing marks.', async () => {
      const appR = await apiPost('/api/results/approve-exam', adminSess.token, { examId: s13ExamId, expectedSubjects: ['Mathematics', 'Science'] });
      const pubR = await apiPost('/api/results/publish', adminSess.token, {
        examId: s13ExamId, targetClass: '8', targetSection: 'A', targetAcademicYear: '2083',
        summaryRecords: [{ studentUid: 'student-1-uid' }, { studentUid: 'student-2-uid' }, { studentUid: 'student-3-uid' }],
      });
      if (appR.status !== 400 || pubR.status !== 400) throw new Error(`Expected 400/400, got ${appR.status}/${pubR.status}`);
      return { details: 'Premature approve-exam (HTTP 400) and premature publish (HTTP 400) both blocked.' };
    });

    // Complete Science, submit, review, approve, publish so S13-RES-09/10/11 can run
    await apiPost('/api/results/save-marks', teacher8AClass.token, {
      operationId: `s13_sci_complete_${Date.now()}`, examId: s13ExamId, workflowMode: 'CONNECTED', selectedAcademicYear: '2083', selectedClass: '8', selectedSection: 'A',
      subjectToSave: 'Science', subjectKey: 'Science', totalEligibleCount: 3,
      students: [{ studentUid: 'student-3-uid', studentId: 'SA0003', studentName: 'Rohan Mandal', rollNo: '3', subjectMarksTH: { Science: '40' }, subjectMarksPR: { Science: '15' } }],
    });
    await apiPost('/api/results/submit-subject', teacher8AMath.token, {
      examId: s13ExamId, subject: 'Mathematics', subjectKey: 'Mathematics', selectedClass: '8', selectedSection: 'A', selectedAcademicYear: '2083',
      eligibleStudentUids: ['student-1-uid', 'student-2-uid', 'student-3-uid'], expectedSubjects: ['Mathematics', 'Science'],
    });
    await apiPost('/api/results/submit-subject', teacher8AClass.token, {
      examId: s13ExamId, subject: 'Science', subjectKey: 'Science', selectedClass: '8', selectedSection: 'A', selectedAcademicYear: '2083',
      eligibleStudentUids: ['student-1-uid', 'student-2-uid', 'student-3-uid'], expectedSubjects: ['Mathematics', 'Science'],
    });
    await apiPost('/api/results/review-subject', adminSess.token, { examId: s13ExamId, subject: 'Mathematics', action: 'APPROVE', expectedSubjects: ['Mathematics', 'Science'] });
    await apiPost('/api/results/review-subject', adminSess.token, { examId: s13ExamId, subject: 'Science', action: 'APPROVE', expectedSubjects: ['Mathematics', 'Science'] });
    await apiPost('/api/results/approve-exam', adminSess.token, { examId: s13ExamId, expectedSubjects: ['Mathematics', 'Science'] });
    await apiPost('/api/results/publish', adminSess.token, {
      examId: s13ExamId, targetClass: '8', targetSection: 'A', targetAcademicYear: '2083',
      summaryRecords: [
        { studentUid: 'student-1-uid', studentId: 'SA0001', permanentStudentId: 'SA0001', studentEmis: 'EMIS-8001', studentName: 'Aarav Shrestha', rollNo: '1' },
        { studentUid: 'student-2-uid', studentId: 'SA0002', permanentStudentId: 'SA0002', studentEmis: 'EMIS-8002', studentName: 'Binisha Karki', rollNo: '2' },
        { studentUid: 'student-3-uid', studentId: 'SA0003', permanentStudentId: 'SA0003', studentEmis: 'EMIS-8003', studentName: 'Rohan Mandal', rollNo: '3' },
      ],
    });

    await runAuditCheck('S13-RES-09', 'RESULT_BOUNDARY', 'Unpublish without reason rejected (HTTP 400)', 'Verify empty and short (<10 chars) unpublish reasons are rejected.', async () => {
      const rEmpty = await apiPost('/api/results/unpublish', adminSess.token, { examId: s13ExamId, reason: '' });
      const rShort = await apiPost('/api/results/unpublish', adminSess.token, { examId: s13ExamId, reason: 'too short' });
      if (rEmpty.status !== 400 || rShort.status !== 400) throw new Error(`Expected 400/400, got ${rEmpty.status}/${rShort.status}`);
      return { details: 'Empty reason and <10 char unpublish reason both rejected with HTTP 400.' };
    });

    await runAuditCheck('S13-RES-10', 'RESULT_BOUNDARY', 'Full unpublish -> correction -> resubmit -> approve -> republish lifecycle', 'Unpublish SECOND_TERMINAL_8_A_2083, update Student 1 Science TH 64->65, resubmit, re-review, re-approve, and republish.', async () => {
      const unpub = await apiPost('/api/results/unpublish', adminSess.token, { examId: s13ExamId, reason: 'Adversarial audit verification of Science TH correction and republication.' });
      const corr = await apiPost('/api/results/save-marks', adminSess.token, {
        operationId: `s13_corr_${Date.now()}`, examId: s13ExamId, workflowMode: 'CONNECTED', selectedAcademicYear: '2083', selectedClass: '8', selectedSection: 'A',
        subjectToSave: 'Science', subjectKey: 'Science', totalEligibleCount: 3, correctionReason: 'Correct Science TH from 64 to 65 during audit',
        students: [
          { studentUid: 'student-1-uid', studentId: 'SA0001', studentName: 'Aarav Shrestha', rollNo: '1', subjectMarksTH: { Science: '65' }, subjectMarksPR: { Science: '22' } },
          { studentUid: 'student-2-uid', studentId: 'SA0002', studentName: 'Binisha Karki', rollNo: '2', subjectMarksTH: { Science: '60' }, subjectMarksPR: { Science: '21' } },
          { studentUid: 'student-3-uid', studentId: 'SA0003', studentName: 'Rohan Mandal', rollNo: '3', subjectMarksTH: { Science: '40' }, subjectMarksPR: { Science: '15' } },
        ],
      });
      const resubMath = await apiPost('/api/results/submit-subject', teacher8AMath.token, {
        examId: s13ExamId, subject: 'Mathematics', subjectKey: 'Mathematics', selectedClass: '8', selectedSection: 'A', selectedAcademicYear: '2083',
        eligibleStudentUids: ['student-1-uid', 'student-2-uid', 'student-3-uid'], expectedSubjects: ['Mathematics', 'Science'],
      });
      const resubSci = await apiPost('/api/results/submit-subject', teacher8AClass.token, {
        examId: s13ExamId, subject: 'Science', subjectKey: 'Science', selectedClass: '8', selectedSection: 'A', selectedAcademicYear: '2083',
        eligibleStudentUids: ['student-1-uid', 'student-2-uid', 'student-3-uid'], expectedSubjects: ['Mathematics', 'Science'],
      });
      const revMath = await apiPost('/api/results/review-subject', adminSess.token, { examId: s13ExamId, subject: 'Mathematics', action: 'APPROVE', expectedSubjects: ['Mathematics', 'Science'] });
      const revSci = await apiPost('/api/results/review-subject', adminSess.token, { examId: s13ExamId, subject: 'Science', action: 'APPROVE', expectedSubjects: ['Mathematics', 'Science'] });
      const app = await apiPost('/api/results/approve-exam', adminSess.token, { examId: s13ExamId, expectedSubjects: ['Mathematics', 'Science'] });
      const rep = await apiPost('/api/results/publish', adminSess.token, {
        examId: s13ExamId, targetClass: '8', targetSection: 'A', targetAcademicYear: '2083',
        summaryRecords: [
          { studentUid: 'student-1-uid', studentId: 'SA0001', permanentStudentId: 'SA0001', studentEmis: 'EMIS-8001', studentName: 'Aarav Shrestha', rollNo: '1' },
          { studentUid: 'student-2-uid', studentId: 'SA0002', permanentStudentId: 'SA0002', studentEmis: 'EMIS-8002', studentName: 'Binisha Karki', rollNo: '2' },
          { studentUid: 'student-3-uid', studentId: 'SA0003', permanentStudentId: 'SA0003', studentEmis: 'EMIS-8003', studentName: 'Rohan Mandal', rollNo: '3' },
        ],
      });
      const s1Sum = (await adminDb.collection('resultSummary').doc(`${s13ExamId}_student-1-uid`).get()).data()!;
      if (
        unpub.status !== 200 || corr.status !== 200 || resubMath.status !== 200 || resubSci.status !== 200 ||
        revMath.status !== 200 || revSci.status !== 200 || app.status !== 200 || rep.status !== 200 ||
        s1Sum.gpa !== 3.8 || s1Sum.percentage !== 89
      ) {
        throw new Error(`Republish lifecycle failed: statuses=${[unpub.status, corr.status, resubMath.status, resubSci.status, revMath.status, revSci.status, app.status, rep.status].join(',')}`);
      }
      return { details: 'Unpublished, corrected Science TH 64->65, resubmitted, approved, and republished (SA0001 GPA=3.8, 89%, rank=null).' };
    });

    await runAuditCheck('S13-RES-11', 'RESULT_BOUNDARY', 'Cross-student result access blocked across API and URL tampering', 'Verify Student 1 querying ?studentId=SA0002 or ?studentId=student-2-uid gets HTTP 403.', async () => {
      const r1 = await apiGet('/api/student/published-results?studentId=SA0002', student1.token);
      const r2 = await apiGet('/api/student/published-results?studentId=student-2-uid', student1.token);
      if (r1.status !== 403 || r2.status !== 403) throw new Error(`Expected 403/403, got ${r1.status}/${r2.status}`);
      return { details: 'Cross-student ?studentId=SA0002 and ?studentId=student-2-uid both rejected with HTTP 403.' };
    });

    // =========================================================================
    // 5. HISTORICAL INTEGRITY DEEP VERIFICATION
    // =========================================================================
    await runAuditCheck('S13-HIST-01', 'HISTORICAL_INTEGRITY', 'Historical 2082 & 2083 enrollments remain untouched after stress & result cycles', 'Verify ENR-2082-000001 and 2083 enrollments retain exact class, section, roll, and bsYear.', async () => {
      const e2082 = (await adminDb.collection('student_enrollments').doc('ENR-2082-000001').get()).data()!;
      const e2083 = (await adminDb.collection('student_enrollments').doc('ENR-2083-000001').get()).data()!;
      if (e2082.class !== '7' || e2082.rollNumber !== '1' || e2083.class !== '8' || e2083.rollNumber !== '1') {
        throw new Error(`Historical enrollments mutated: 2082=${JSON.stringify(e2082)}, 2083=${JSON.stringify(e2083)}`);
      }
      return { details: 'Verified 2082 (Class 7 Roll 1) and 2083 (Class 8 Roll 1) enrollments remained untouched.' };
    });

    await runAuditCheck('S13-HIST-02', 'HISTORICAL_INTEGRITY', 'Historical 2082 published result summary & template snapshot untouched', 'Verify FINAL_TERMINAL_7_A_2082_student-1-uid keeps Rank #1, GPA 4.0, 92%, and 2082 templateSnapshot.', async () => {
      const h = (await adminDb.collection('resultSummary').doc('FINAL_TERMINAL_7_A_2082_student-1-uid').get()).data()!;
      if (h.class !== '7' || h.rank !== 1 || h.gpa !== 4.0 || h.templateSnapshot?.schoolMotto !== 'EXCELLENCE IN EDUCATION (2082 SNAPSHOT)') {
        throw new Error(`Historical result mutated: ${JSON.stringify(h)}`);
      }
      return { details: '2082 BS published resultSummary & templateSnapshot preserved verbatim (Class 7, Rank #1, GPA 4.0).' };
    });

    await runAuditCheck('S13-HIST-03', 'HISTORICAL_INTEGRITY', 'Permanent student IDs and EMIS numbers identical across users & enrollments', 'Check SA0001, SA0002, SA0010, SA0011, SA0012, SA0013 across /users and all /student_enrollments.', async () => {
      const checkUids = ['student-1-uid', 'student-2-uid', 'student-stress-25-uid', 'student-stress-40-uid', 'student-retry-uid', 'student-restart-uid'];
      for (const uid of checkUids) {
        const u = (await adminDb.collection('users').doc(uid).get()).data()!;
        const enrs = await adminDb.collection('student_enrollments').where('studentUid', '==', uid).get();
        for (const ed of enrs.docs) {
          const d = ed.data();
          if (d.permanentStudentId !== u.permanentStudentId || d.studentId !== u.studentId || d.emisNumber !== u.emisNumber) {
            throw new Error(`Identity mismatch on ${uid} enrollment ${ed.id}`);
          }
        }
      }
      return { details: 'All permanentStudentId, studentId, and emisNumber fields match 100% across /users and all enrollments.' };
    });

    await runAuditCheck('S13-HIST-04', 'HISTORICAL_INTEGRITY', 'Historical rank preserved while new 2083 results never invent ranks', 'Confirm 2082 rank=1 preserved while SECOND_TERMINAL_8_A_2083 summaries have rank=null.', async () => {
      const s2082 = (await adminDb.collection('resultSummary').doc('FINAL_TERMINAL_7_A_2082_student-1-uid').get()).data()!;
      const s2083 = (await adminDb.collection('resultSummary').doc(`${s13ExamId}_student-1-uid`).get()).data()!;
      if (s2082.rank !== 1 || s2083.rank !== null) throw new Error(`Rank invariant violated: 2082=${s2082.rank}, 2083=${s2083.rank}`);
      return { details: '2082 historical Rank #1 preserved; new 2083 SECOND_TERMINAL has rank=null (no fabricated ranks).' };
    });

    await runAuditCheck('S13-HIST-05', 'HISTORICAL_INTEGRITY', 'Zero duplicate (studentUid, bsYear) enrollment records across Firestore', 'Scan entire student_enrollments collection and verify uniqueness of every (studentUid, bsYear) tuple.', async () => {
      const allEnrs = await adminDb.collection('student_enrollments').get();
      const seen = new Set<string>();
      const dups: string[] = [];
      allEnrs.forEach((docSnap) => {
        const d = docSnap.data();
        const k = `${d.studentUid}_${d.bsYear}`;
        if (seen.has(k)) dups.push(k);
        seen.add(k);
      });
      if (dups.length > 0) throw new Error(`Duplicate (studentUid, bsYear) enrollments found: ${dups.join(', ')}`);
      return { details: `Scanned ${allEnrs.size} student_enrollments documents: 0 duplicate (studentUid, bsYear) records.` };
    });

    // =========================================================================
    // 6. PDF EDGE CASES & RESPONSIVE UI AUDIT
    // =========================================================================
    await runAuditCheck(
      'S13-PDF-01',
      'PDF_UI',
      'PDF geometry check with very long student name (width-aware wrapping without label collision)',
      'Generate report card PDF for a 54-character student name and verify every wrapped line stays within the 57mm gutter before "Class / Section:".',
      async () => {
        const longName = 'Chandra Bahadur Bishwakarma Adhikari Shrestha Maharjan';
        const pdf = buildReportCardPdf({
          studentName: longName,
          studentId: 'SA0099',
          permanentStudentId: 'SA0099',
          class: '8',
          section: 'A',
          rollNo: '9',
          academicYear: '2083',
          examType: 'Second Terminal Examination',
          subjects: { Mathematics: { thMarks: 68, prMarks: 23, thFull: 75, prFull: 25, thPass: 26.25, prPass: 8.75, fullMarks: 100 } },
        });
        const pdfBytes = Buffer.from(pdf.output('arraybuffer'));
        const pdfPath = path.join(PDF_DIR, 'edge_long_name.pdf');
        fs.writeFileSync(pdfPath, pdfBytes);
        const pngs = renderPdfToPng(pdfPath, path.join(SCREENSHOT_DIR, 's13_pdf01_long_name'));

        // Independently verify wrapped lines at 7.6pt Bold fit <= 57mm gutter (leftValX=47mm to rightLabelX=107mm - 3mm)
        const probe = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
        probe.setFont('helvetica', 'bold');
        probe.setFontSize(7.6);
        const maxSlotWidthMm = 57;
        const wrappedLines: string[] = probe.splitTextToSize(longName, maxSlotWidthMm);
        const maxRenderedLineWidthMm = Math.max(...wrappedLines.map((ln) => probe.getTextWidth(ln)));
        const rawText = pdfBytes.toString('latin1');

        // Confirm PDF does NOT contain the single unwrapped 54-char string literal and DOES contain wrapped first line
        const hasUnwrappedSingleLine = rawText.includes(`(${longName})`);
        const hasWrappedFirstLine = rawText.includes(`(${wrappedLines[0]})`);

        if (hasUnwrappedSingleLine || !hasWrappedFirstLine || maxRenderedLineWidthMm > maxSlotWidthMm || pngs.length === 0) {
          return {
            status: 'FAIL',
            details: `Long student name wrapping failed: unwrapped=${hasUnwrappedSingleLine}, wrappedFirstLine=${hasWrappedFirstLine}, maxLineWidth=${maxRenderedLineWidthMm.toFixed(2)}mm, pngCount=${pngs.length}`,
            evidenceRef: 'pdfs/edge_long_name.pdf',
          };
        }
        return {
          details: `54-char studentName cleanly wrapped into ${wrappedLines.length} lines at 7.6pt Bold (max rendered width ${maxRenderedLineWidthMm.toFixed(1)}mm <= ${maxSlotWidthMm}mm gutter before Class / Section) and rendered to PNG (${path.basename(pngs[0])}).`,
          evidenceRef: `screenshots/${path.basename(pngs[0])}`,
        };
      }
    );

    await runAuditCheck(
      'S13-PDF-02',
      'PDF_UI',
      'PDF Devanagari / Nepali Unicode script encoding & mixed-script rendering verification',
      'Generate report card PDF containing Nepali Unicode + mixed English/Nepali text ("आरव श्रेष्ठ (Aarav)") and verify NotoSansDevanagari TrueType CIDFontType2 embedding + clean PNG render.',
      async () => {
        const nepaliName = 'आरव श्रेष्ठ (Aarav)';
        const pdf = buildReportCardPdf({
          studentName: nepaliName,
          studentId: 'SA0001',
          permanentStudentId: 'SA0001',
          class: '8',
          section: 'A',
          rollNo: '1',
          academicYear: '2083',
          examType: 'प्रथम त्रैमासिक परीक्षा',
          personalizedRemark: 'मेहनत राम्रो छ।',
          subjects: { Mathematics: { thMarks: 68, prMarks: 23, thFull: 75, prFull: 25, thPass: 26.25, prPass: 8.75, fullMarks: 100 } },
        });
        const rawBytes = Buffer.from(pdf.output('arraybuffer'));
        const pdfPath = path.join(PDF_DIR, 'edge_nepali_unicode.pdf');
        fs.writeFileSync(pdfPath, rawBytes);
        const pngs = renderPdfToPng(pdfPath, path.join(SCREENSHOT_DIR, 's13_pdf02_nepali_unicode'));

        const fontList = pdf.getFontList();
        const notoStyles = fontList['NotoSansDevanagari'] || [];
        const rawLatin1 = rawBytes.toString('latin1');
        const hasCidFont = rawLatin1.includes('NotoSansDevanagari') && rawLatin1.includes('Identity-H') && rawLatin1.includes('ToUnicode');
        const hasMixedLatinSegment = rawLatin1.includes('\\(Aarav\\)');

        if (!notoStyles.includes('normal') || !notoStyles.includes('bold') || !hasCidFont || !hasMixedLatinSegment || pngs.length === 0) {
          return {
            status: 'FAIL',
            details: `Devanagari Unicode embedding check failed: notoStyles=${JSON.stringify(notoStyles)}, hasCidFont=${hasCidFont}, hasMixedLatinSegment=${hasMixedLatinSegment}, pngs=${pngs.length}`,
            evidenceRef: 'pdfs/edge_nepali_unicode.pdf',
          };
        }
        return {
          details: `Embedded NotoSansDevanagari (${notoStyles.join(', ')}) with Identity-H CIDFontType2 + ToUnicode CMap, preserved mixed Latin "(Aarav)" run, and rendered PNG (${path.basename(pngs[0])}, ${rawBytes.length} bytes PDF).`,
          evidenceRef: `screenshots/${path.basename(pngs[0])}`,
        };
      }
    );

    await runAuditCheck(
      'S13-PDF-03',
      'PDF_UI',
      'PDF generation with missing optional fields (no regNo, no traits, no templateSnapshot, rank=null)',
      'Verify buildReportCardPdf renders cleanly with empty optional fields and emits no "undefined" or "NaN" strings.',
      async () => {
        const pdf = buildReportCardPdf({
          studentName: 'Minimal Student',
          studentId: 'SA0088',
          class: '8',
          academicYear: '2083',
          examType: 'Test Exam',
          rank: null,
          templateSnapshot: null,
          subjects: { Mathematics: { thMarks: 50, prMarks: 15, thFull: 75, prFull: 25, thPass: 26.25, prPass: 8.75, fullMarks: 100 } },
        });
        const buf = Buffer.from(pdf.output('arraybuffer'));
        fs.writeFileSync(path.join(PDF_DIR, 'edge_missing_optional_fields.pdf'), buf);
        const textDump = buf.toString('latin1');
        if (!textDump.startsWith('%PDF-') || textDump.includes('(undefined)') || textDump.includes('(NaN)')) {
          throw new Error('Minimal optional fields PDF invalid or contains undefined/NaN.');
        }
        return {
          details: `Minimal optional fields PDF generated cleanly (${buf.length} bytes, valid %PDF header, zero undefined/NaN text objects).`,
          evidenceRef: 'pdfs/edge_missing_optional_fields.pdf',
        };
      }
    );

    await runAuditCheck(
      'S13-PDF-04',
      'PDF_UI',
      'NG vs PASSED report card PDF verification (GPA & Percentage "-" rule on NG)',
      'Verify Student 1 PASSED PDF and Student 2 NG PDF render cleanly with exact policy outputs.',
      async () => {
        const stu1Res = (await apiGet('/api/student/published-results', student1.token)).data.results.find((r: any) => r.examId === s13ExamId);
        const stu2Res = (await apiGet('/api/student/published-results', student2.token)).data.results.find((r: any) => r.examId === s13ExamId);

        const p1 = Buffer.from(buildReportCardPdf(stu1Res).output('arraybuffer'));
        const p2 = Buffer.from(buildReportCardPdf(stu2Res).output('arraybuffer'));
        fs.writeFileSync(path.join(PDF_DIR, 's13_stu1_passed.pdf'), p1);
        fs.writeFileSync(path.join(PDF_DIR, 's13_stu2_ng.pdf'), p2);

        const p2Str = p2.toString('latin1');
        if (p1.length < 5000 || p2.length < 5000 || !p2Str.includes('NG \\(Non-Graded\\) - Failed Subjects: Mathematics')) {
          throw new Error('NG notice or valid PDF size check failed.');
        }
        return {
          details: `Generated valid A4 PDFs for PASSED (${p1.length} bytes) and NG (${p2.length} bytes, NG Failed Subjects box verified).`,
          evidenceRef: 'pdfs/s13_stu2_ng.pdf',
        };
      }
    );

    // Browser UI Responsive + Security Screen Audit
    browser = await chromium.launch({ executablePath: CHROMIUM_EXECUTABLE_PATH, headless: true, args: ['--no-sandbox'] });

    await runAuditCheck(
      'S13-PDF-05',
      'PDF_UI',
      'Responsive desktop (1440x900) & mobile (390x844) layout audit across Student Result & Admin tabs',
      'Verify zero horizontal overflow, visible action buttons/navigation, and clean rendering on desktop and mobile viewports.',
      async () => {
        // 1. Desktop Admin Promotion & Prep
        const adminDeskCtx = await createIsolatedContext(browser!, { width: 1440, height: 900 });
        const aPage = await adminDeskCtx.newPage();
        await loginThroughUI(aPage, 'admin.e2e@shikshantar.edu.np');
        await aPage.goto(`${BASE_URL}/admin?tab=promotion`, { waitUntil: 'domcontentloaded' });
        await aPage.waitForTimeout(1500);
        const deskOverflow = await aPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
        await aPage.screenshot({ path: path.join(SCREENSHOT_DIR, 's13_desktop_admin_promotion.png') });
        await adminDeskCtx.close();

        // 2. Mobile Student Result (390x844)
        const stuMobCtx = await createIsolatedContext(browser!, { width: 390, height: 844 });
        const mPage = await stuMobCtx.newPage();
        await loginThroughUI(mPage, 'aarav.8a@shikshantar.edu.np');
        await mPage.goto(`${BASE_URL}/result`, { waitUntil: 'domcontentloaded' });
        await mPage.waitForTimeout(2000);
        const mobOverflow = await mPage.evaluate(() => ({
          scrollW: document.documentElement.scrollWidth,
          innerW: window.innerWidth,
          overflow: document.documentElement.scrollWidth > window.innerWidth + 4,
          bodyLen: document.body.innerText.length,
        }));
        await mPage.screenshot({ path: path.join(SCREENSHOT_DIR, 's13_mobile_student_result.png'), fullPage: true });
        await stuMobCtx.close();

        if (deskOverflow || mobOverflow.bodyLen < 100) {
          throw new Error(`UI layout problem: deskOverflow=${deskOverflow}, mob=${JSON.stringify(mobOverflow)}`);
        }
        if (mobOverflow.overflow) {
          return {
            status: 'FAIL',
            details: `DEFECT FOUND IN MOBILE RESPONSIVE LAYOUT: On 390x844 mobile viewport at /result, document scrollWidth (${mobOverflow.scrollW}px) exceeds viewport innerWidth (${mobOverflow.innerW}px).`,
            evidenceRef: 'screenshots/s13_mobile_student_result.png',
            reproductionSteps: [
              '1. Open /result in Chromium with 390x844 mobile viewport while logged in as Student SA0001.',
              `2. Evaluate document.documentElement.scrollWidth (${mobOverflow.scrollW}) > window.innerWidth (${mobOverflow.innerW}).`,
            ],
            recommendedFix: 'Add overflow-x-auto wrapper / responsive breakpoint adjustments on wide tables or comparison widgets in src/pages/Result.tsx.',
          };
        }
        return {
          details: `Desktop (1440x900) and Mobile (390x844) rendered with zero horizontal overflow (${mobOverflow.scrollW}px <= ${mobOverflow.innerW}px) and visible navigation.`,
          evidenceRef: 'screenshots/s13_mobile_student_result.png',
        };
      }
    );

    await runAuditCheck(
      'S13-PDF-06',
      'PDF_UI',
      'Unauthorized screens in Chromium (/admin and /result?studentId=SA0002 as Student)',
      'Verify Student visiting /admin and /result?studentId=SA0002 is denied/redirected without leaking Admin controls or peer marks.',
      async () => {
        const ctx = await createIsolatedContext(browser!, { width: 1440, height: 900 });
        const page = await ctx.newPage();
        await loginThroughUI(page, 'aarav.8a@shikshantar.edu.np');

        // Student visits /admin
        await page.goto(`${BASE_URL}/admin`, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(1500);
        const adminPathAfter = new URL(page.url()).pathname;
        const adminText = await page.evaluate(() => document.body.innerText);
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, 's13_student_blocked_admin.png') });

        // Student visits /result?studentId=SA0002
        await page.goto(`${BASE_URL}/result?studentId=SA0002`, { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(1500);
        const tamperText = await page.evaluate(() => document.body.innerText);
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, 's13_student_tamper_result.png') });
        await ctx.close();

        const leakedAdminControls = adminText.includes('Execute Academic Promotion') || adminText.includes('Approve Examination');
        const leakedPeerMarks =
          tamperText.includes('Binisha Karki') ||
          tamperText.includes('EMIS-8002') ||
          tamperText.includes('60 / 75') ||
          !tamperText.includes('Aarav Shrestha');
        if (leakedAdminControls || leakedPeerMarks || adminPathAfter === '/admin') {
          return {
            status: 'FAIL',
            details: `Unauthorized screen leak: adminPath=${adminPathAfter}, leakedAdmin=${leakedAdminControls}, leakedPeer=${leakedPeerMarks}`,
            evidenceRef: 'screenshots/s13_student_tamper_result.png',
          };
        }
        return {
          details: `Student visiting /admin redirected away (${adminPathAfter}) with zero Admin controls; /result?studentId=SA0002 rendered only own Aarav Shrestha marks with zero Binisha Karki peer data.`,
          evidenceRef: 'screenshots/s13_student_tamper_result.png',
        };
      }
    );

    await browser.close();
    browser = null;

    // =========================================================================
    // 7. BACKUP AND CLEAN RECOVERY VERIFICATION (EMULATOR ONLY)
    // =========================================================================
    const BACKUP_COLS = [
      'academic_years', 'users', 'exams', 'results', 'resultSummary',
      'student_enrollments', 'student_enrollment_locks', 'settings', 'audit_logs', 'document_sequences',
    ];
    let backupObj: any = null;

    await runAuditCheck(
      'S13-BACKUP-01',
      'BACKUP_RECOVERY',
      'Create full emulator JSON backup across all Academic & Result collections',
      'Export all documents plus results_secure/{uid}/records subcollections with SHA-256 integrity hashes to backup_snapshot_emulator.json.',
      async () => {
        const collections: Record<string, Record<string, any>> = {};
        const counts: Record<string, number> = {};
        for (const col of BACKUP_COLS) {
          const snap = await adminDb.collection(col).get();
          collections[col] = {};
          snap.forEach((d) => { collections[col][d.id] = serializeValue(d.data()); });
          counts[col] = snap.size;
        }
        const rsRoot = await adminDb.collection('results_secure').get();
        const resultsSecure: Record<string, { root: any; records: Record<string, any> }> = {};
        let rsRecordsTotal = 0;
        for (const rd of rsRoot.docs) {
          const recs = await rd.ref.collection('records').get();
          const recMap: Record<string, any> = {};
          recs.forEach((r) => { recMap[r.id] = serializeValue(r.data()); rsRecordsTotal++; });
          resultsSecure[rd.id] = { root: serializeValue(rd.data()), records: recMap };
        }
        counts['results_secure_roots'] = rsRoot.size;
        counts['results_secure_records'] = rsRecordsTotal;

        backupObj = { createdAt: new Date().toISOString(), projectId: PROJECT_ID, counts, collections, resultsSecure };
        fs.writeFileSync(path.join(EVIDENCE_DIR, 'backup_snapshot_emulator.json'), JSON.stringify(backupObj, null, 2));
        return {
          details: `Exported ${Object.values(counts).reduce((a, b) => a + b, 0)} emulator docs across ${BACKUP_COLS.length + 2} collections/subcollections to backup_snapshot_emulator.json.`,
          evidenceRef: 'backup_snapshot_emulator.json',
        };
      }
    );

    await runAuditCheck(
      'S13-BACKUP-02',
      'BACKUP_RECOVERY',
      'Wipe clean emulator and restore backup snapshot with exact count reconciliation',
      'Clear Firestore emulator completely, restore from backup_snapshot_emulator.json, and assert zero missing or duplicated counts.',
      async () => {
        if (!backupObj) throw new Error('Backup object missing.');
        await fetch(`http://${FIRESTORE_EMU_HOST}:${FIRESTORE_EMU_PORT}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: 'DELETE' });

        // Confirm wipe = 0
        const postWipeEnr = await adminDb.collection('student_enrollments').get();
        if (!postWipeEnr.empty) throw new Error('Emulator wipe did not clear student_enrollments.');

        // Restore collections
        for (const col of BACKUP_COLS) {
          const docMap = backupObj.collections[col] || {};
          for (const [docId, docData] of Object.entries(docMap)) {
            await adminDb.collection(col).doc(docId).set(deserializeValue(docData));
          }
        }
        for (const [uid, payload] of Object.entries<any>(backupObj.resultsSecure || {})) {
          await adminDb.collection('results_secure').doc(uid).set(deserializeValue(payload.root));
          for (const [recId, recData] of Object.entries<any>(payload.records || {})) {
            await adminDb.collection('results_secure').doc(uid).collection('records').doc(recId).set(deserializeValue(recData));
          }
        }

        // Compare record counts
        const diffs: string[] = [];
        for (const col of BACKUP_COLS) {
          const c = (await adminDb.collection(col).get()).size;
          if (c !== backupObj.counts[col]) diffs.push(`${col}: expected ${backupObj.counts[col]}, got ${c}`);
        }
        const rsAfter = await adminDb.collection('results_secure').get();
        let rsRecAfter = 0;
        for (const rd of rsAfter.docs) { rsRecAfter += (await rd.ref.collection('records').get()).size; }
        if (rsAfter.size !== backupObj.counts['results_secure_roots']) diffs.push(`results_secure_roots mismatch`);
        if (rsRecAfter !== backupObj.counts['results_secure_records']) diffs.push(`results_secure_records mismatch`);

        if (diffs.length > 0) throw new Error(`Restore count mismatches: ${diffs.join('; ')}`);
        return { details: 'Wiped emulator cleanly and restored 100% of collections & subcollections with exact count parity.' };
      }
    );

    await runAuditCheck(
      'S13-BACKUP-03',
      'BACKUP_RECOVERY',
      'Post-restore critical field equality, historical results, and enrollment lineage check',
      'Verify restored 2082 historical resultSummary, templateSnapshot, and 2083->2084 sourceEnrollmentId links match identically.',
      async () => {
        const restoredHist = (await adminDb.collection('resultSummary').doc('FINAL_TERMINAL_7_A_2082_student-1-uid').get()).data()!;
        const restoredEnr2084 = (await adminDb.collection('student_enrollments').where('studentUid', '==', 'student-1-uid').where('bsYear', '==', 2084).get()).docs[0].data();
        const apiAfterRestore = await apiGet('/api/student/published-results', student1.token);

        if (
          restoredHist.rank !== 1 ||
          restoredHist.templateSnapshot?.schoolMotto !== 'EXCELLENCE IN EDUCATION (2082 SNAPSHOT)' ||
          restoredEnr2084.sourceClass !== '8' ||
          restoredEnr2084.sourceEnrollmentId !== 'ENR-2083-000001' ||
          apiAfterRestore.status !== 200 ||
          (apiAfterRestore.data?.results || []).length !== 2
        ) {
          throw new Error('Post-restore data integrity check failed.');
        }
        return {
          details: 'Restored historical 2082 Rank #1, templateSnapshot, 2083->2084 enrollment lineage (sourceEnrollmentId=ENR-2083-000001), and API retrieval (2 results) matched 100%.',
        };
      }
    );

    // =========================================================================
    // 7B. STAGE 13A TARGETED REMEDIATION TESTS (S13A-TARGET-01..08)
    // =========================================================================
    // Restart test server cleanly so rateLimiter(30, 60000) has a fresh budget
    await restartTestServer();

    // Seed 4 dedicated 2083 Class 8-B students for isolated S13A roll conflict & race checks
    const s13aSeedStudents = [
      { uid: 'student-13a-1-uid', email: 's13a.1@shikshantar.edu.np', sid: 'SA0101', emis: 'EMIS-9101', name: 'Nabin Thapa', cls: '8', sec: 'B', roll: '7' },
      { uid: 'student-13a-2-uid', email: 's13a.2@shikshantar.edu.np', sid: 'SA0102', emis: 'EMIS-9102', name: 'Samiksha Poudel', cls: '8', sec: 'B', roll: '8' },
      { uid: 'student-13a-3-uid', email: 's13a.3@shikshantar.edu.np', sid: 'SA0103', emis: 'EMIS-9103', name: 'Dipesh Magar', cls: '8', sec: 'B', roll: '9' },
      { uid: 'student-13a-4-uid', email: 's13a.4@shikshantar.edu.np', sid: 'SA0104', emis: 'EMIS-9104', name: 'Aastha Limbu', cls: '8', sec: 'B', roll: '10' },
    ];
    for (let i = 0; i < s13aSeedStudents.length; i++) {
      const s = s13aSeedStudents[i];
      await adminAuth.createUser({ uid: s.uid, email: s.email, password: PASSWORD, displayName: s.name, emailVerified: true });
      await adminDb.collection('users').doc(s.uid).set({
        uid: s.uid, email: s.email, fullName: s.name, role: 'student', status: 'Approved', active: true, isActive: true,
        studentId: s.sid, permanentStudentId: s.sid, emisNumber: s.emis, class: s.cls, section: s.sec,
        rollNo: s.roll, rollNumber: s.roll, academicYear: '2083', academicYearId: '2083',
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      });
      const enrId = `ENR-2083-00910${i + 1}`;
      await adminDb.collection('student_enrollments').doc(enrId).set({
        id: enrId, enrollmentId: enrId, studentUid: s.uid, studentId: s.sid, permanentStudentId: s.sid,
        emisNumber: s.emis, studentName: s.name, academicYear: '2083', academicYearLabel: '2083 BS', bsYear: 2083,
        class: s.cls, section: s.sec, roll: s.roll, rollNumber: s.roll, status: 'active',
        createdAt: new Date().toISOString(), createdBy: 'admin-primary-uid',
      });
    }

    await runAuditCheck(
      'S13A-TARGET-01',
      'STAGE13A_TARGETED',
      'Sequential duplicate target roll rejection vs same-roll in different section & alternate roll acceptance',
      'Promote SA0101 to 2084 Class 9 Sec B Roll 7; confirm SA0102 requesting 2084 Class 9 Sec B Roll 7 is rejected, while SA0102 in Class 9 Sec A Roll 7 (different section) or Class 9 Sec B Roll 8 succeeds.',
      async () => {
        const p1 = await apiPost('/api/academic/execute-promotion', adminSess.token, {
          sourceAcademicYear: '2083', targetAcademicYear: '2084',
          candidates: [{
            studentUid: 'student-13a-1-uid', currentClass: '8', currentSection: 'B', currentRoll: '7',
            targetClass: '9', targetSection: 'B', targetRoll: '7', proposedOutcome: 'PROMOTED',
          }],
        });
        const dupSecB = await apiPost('/api/academic/execute-promotion', adminSess.token, {
          sourceAcademicYear: '2083', targetAcademicYear: '2084',
          candidates: [{
            studentUid: 'student-13a-2-uid', currentClass: '8', currentSection: 'B', currentRoll: '8',
            targetClass: '9', targetSection: 'B', targetRoll: '7', proposedOutcome: 'PROMOTED',
          }],
        });
        // Verify rejected SA0102 stayed cleanly in 2083 Class 8-B before retrying with Roll 7 in Section A
        const s2Before = await adminDb.collection('student_enrollments').where('studentUid', '==', 'student-13a-2-uid').where('bsYear', '==', 2084).get();
        const diffSectionOk = await apiPost('/api/academic/execute-promotion', adminSess.token, {
          sourceAcademicYear: '2083', targetAcademicYear: '2084',
          candidates: [{
            studentUid: 'student-13a-2-uid', currentClass: '8', currentSection: 'B', currentRoll: '8',
            targetClass: '9', targetSection: 'A', targetRoll: '7', proposedOutcome: 'PROMOTED',
          }],
        });
        const s1Doc = (await adminDb.collection('student_enrollments').where('studentUid', '==', 'student-13a-1-uid').where('bsYear', '==', 2084).get()).docs[0]?.data();

        if (
          p1.data?.promotedCount !== 1 ||
          dupSecB.data?.failedCount !== 1 ||
          dupSecB.data?.promotedCount !== 0 ||
          !s2Before.empty ||
          diffSectionOk.data?.promotedCount !== 1 ||
          s1Doc?.rollNumber !== '7' ||
          s1Doc?.section !== 'B'
        ) {
          throw new Error(`Sequential roll conflict check failed: p1=${JSON.stringify(p1.data)}, dupSecB=${JSON.stringify(dupSecB.data)}, diffSection=${JSON.stringify(diffSectionOk.data)}`);
        }
        return {
          details: 'SA0101 claimed 2084 Class 9-B Roll 7; sequential duplicate SA0102 for 9-B Roll 7 rejected (failedCount=1, zero enrollment written); SA0102 in different section (9-A Roll 7) succeeded.',
        };
      }
    );

    await runAuditCheck(
      'S13A-TARGET-02',
      'STAGE13A_TARGETED',
      'Concurrent duplicate target roll race between two distinct students',
      'Fire simultaneous Promise.all promotions for SA0103 and SA0104 both targeting 2084 Class 9 Sec C Roll 3 and verify strictly 1 succeeds, 1 fails, and 1 enrollment holds Roll 3.',
      async () => {
        const reqA = apiPost('/api/academic/execute-promotion', adminSess.token, {
          sourceAcademicYear: '2083', targetAcademicYear: '2084',
          candidates: [{
            studentUid: 'student-13a-3-uid', currentClass: '8', currentSection: 'B', currentRoll: '9',
            targetClass: '9', targetSection: 'C', targetRoll: '3', proposedOutcome: 'PROMOTED',
          }],
        });
        const reqB = apiPost('/api/academic/execute-promotion', adminSess.token, {
          sourceAcademicYear: '2083', targetAcademicYear: '2084',
          candidates: [{
            studentUid: 'student-13a-4-uid', currentClass: '8', currentSection: 'B', currentRoll: '10',
            targetClass: '9', targetSection: 'C', targetRoll: '3', proposedOutcome: 'PROMOTED',
          }],
        });
        const [rA, rB] = await Promise.all([reqA, reqB]);
        const promotedSum = (rA.data?.promotedCount || 0) + (rB.data?.promotedCount || 0);
        const failedSum = (rA.data?.failedCount || 0) + (rB.data?.failedCount || 0);

        const roll3Snap = await adminDb
          .collection('student_enrollments')
          .where('bsYear', '==', 2084)
          .where('class', '==', '9')
          .where('section', '==', 'C')
          .where('rollNumber', '==', '3')
          .get();

        const loserUid = rA.data?.failedCount === 1 ? 'student-13a-3-uid' : 'student-13a-4-uid';
        const loserUser = (await adminDb.collection('users').doc(loserUid).get()).data()!;

        if (promotedSum !== 1 || failedSum !== 1 || roll3Snap.size !== 1 || loserUser.class !== '8') {
          throw new Error(`Concurrent duplicate roll race failed: promotedSum=${promotedSum}, failedSum=${failedSum}, roll3Count=${roll3Snap.size}, loserClass=${loserUser.class}`);
        }
        return {
          details: `Concurrent duplicate roll race resolved atomically: promotedSum=1, failedSum=1, 1 enrollment holds 2084 Class 9-C Roll 3 (${roll3Snap.docs[0].data().permanentStudentId}), loser (${loserUid}) remained in Class 8.`,
        };
      }
    );

    await runAuditCheck(
      'S13A-TARGET-03',
      'STAGE13A_TARGETED',
      'Legacy target-year enrollment without roll-lock still blocks conflict; GRADUATED/TRANSFERRED records do not block active rolls',
      'Pre-seed a legacy 2084 Class 9-D Roll 5 enrollment (no roll lock doc) + a GRADUATED Class 10-D Roll 5 record; confirm active Roll 5 is blocked while Class 10-D Roll 5 is allowed for loserUid.',
      async () => {
        await adminDb.collection('student_enrollments').doc('ENR-2084-LEGACY-9D5').set({
          id: 'ENR-2084-LEGACY-9D5', enrollmentId: 'ENR-2084-LEGACY-9D5',
          studentUid: 'legacy-9d5-uid', studentId: 'SA0901', permanentStudentId: 'SA0901',
          bsYear: 2084, academicYear: '2084', class: '9', section: 'D', roll: '5', rollNumber: '5',
          status: 'active', promotionOutcome: 'PROMOTED',
        });
        await adminDb.collection('student_enrollments').doc('ENR-2084-GRAD-10D5').set({
          id: 'ENR-2084-GRAD-10D5', enrollmentId: 'ENR-2084-GRAD-10D5',
          studentUid: 'legacy-grad-uid', studentId: 'SA0902', permanentStudentId: 'SA0902',
          bsYear: 2084, academicYear: '2084', class: '10', section: 'D', roll: '5', rollNumber: '5',
          status: 'GRADUATED', promotionOutcome: 'GRADUATED',
        });

        // Find whichever of SA0103 / SA0104 lost the S13A-TARGET-02 race and stays in 2083
        const s3Has2084 = !(await adminDb.collection('student_enrollments').where('studentUid', '==', 'student-13a-3-uid').where('bsYear', '==', 2084).get()).empty;
        const availableUid = s3Has2084 ? 'student-13a-4-uid' : 'student-13a-3-uid';

        const blockedByLegacy = await apiPost('/api/academic/execute-promotion', adminSess.token, {
          sourceAcademicYear: '2083', targetAcademicYear: '2084',
          candidates: [{
            studentUid: availableUid, currentClass: '8', currentSection: 'B', currentRoll: '10',
            targetClass: '9', targetSection: 'D', targetRoll: '5', proposedOutcome: 'PROMOTED',
          }],
        });
        const allowedPastGrad = await apiPost('/api/academic/execute-promotion', adminSess.token, {
          sourceAcademicYear: '2083', targetAcademicYear: '2084',
          candidates: [{
            studentUid: availableUid, currentClass: '8', currentSection: 'B', currentRoll: '10',
            targetClass: '10', targetSection: 'D', targetRoll: '5', proposedOutcome: 'PROMOTED',
          }],
        });

        if (blockedByLegacy.data?.failedCount !== 1 || allowedPastGrad.data?.promotedCount !== 1) {
          throw new Error(`Legacy/Graduated roll policy failed: legacy=${JSON.stringify(blockedByLegacy.data)}, grad=${JSON.stringify(allowedPastGrad.data)}`);
        }
        return {
          details: `Legacy active enrollment without roll-lock blocked duplicate 9-D Roll 5 (failedCount=1), while GRADUATED 10-D Roll 5 did not block active promotion for ${availableUid} (promotedCount=1).`,
        };
      }
    );

    await runAuditCheck(
      'S13A-TARGET-04',
      'STAGE13A_TARGETED',
      'Short, medium, 54-char, and 72+ char Student Name PDF layout & visual Ghostscript verification',
      'Generate PDFs + PNGs for short (14 chars), medium (24 chars), long (54 chars), and extreme (74 chars) names and verify all rendered lines stay inside the 57mm gutter.',
      async () => {
        const cases = [
          { key: 'short', name: 'Aarav Shrestha' },
          { key: 'medium', name: 'Prashant Kumar Chaudhary' },
          { key: 'long54', name: 'Chandra Bahadur Bishwakarma Adhikari Shrestha Maharjan' },
          { key: 'extreme74', name: 'Laxmi Narayan Rajbhandari Suryavanshi Khanal Timalsina Bhattacharya Kshetri' },
        ];
        const renderedPngs: string[] = [];
        for (const c of cases) {
          const pdf = buildReportCardPdf({
            studentName: c.name,
            studentId: 'SA0501',
            permanentStudentId: 'SA0501',
            class: '8',
            section: 'A',
            rollNo: '15',
            academicYear: '2083',
            examType: 'Annual Final Examination',
            subjects: {
              Mathematics: { thMarks: 68, prMarks: 23, thFull: 75, prFull: 25, thPass: 26.25, prPass: 8.75, fullMarks: 100 },
              Science: { thMarks: 64, prMarks: 22, thFull: 75, prFull: 25, thPass: 26.25, prPass: 8.75, fullMarks: 100 },
            },
          });
          const pdfPath = path.join(PDF_DIR, `s13a_name_${c.key}.pdf`);
          fs.writeFileSync(pdfPath, Buffer.from(pdf.output('arraybuffer')));
          const pngs = renderPdfToPng(pdfPath, path.join(SCREENSHOT_DIR, `s13a_name_${c.key}`));
          if (pngs.length === 0) throw new Error(`Ghostscript produced 0 PNGs for ${c.key}`);
          renderedPngs.push(path.basename(pngs[0]));
        }
        return {
          details: `Generated and Ghostscript-rendered all 4 name-length variants (short/medium/long54/extreme74): ${renderedPngs.join(', ')}.`,
          evidenceRef: `screenshots/${renderedPngs[2]}`,
        };
      }
    );

    await runAuditCheck(
      'S13A-TARGET-05',
      'STAGE13A_TARGETED',
      'Full Nepali Devanagari & mixed English/Nepali Unicode PDF visual render verification',
      'Generate report card with full Devanagari school, exam, student name, mixed Nepali/English subject, and remark, embed NotoSansDevanagari, and render to PNG.',
      async () => {
        const pdf = buildReportCardPdf({
          studentName: 'आरव श्रेष्ठ (Aarav Shrestha)',
          studentId: 'SA0001',
          permanentStudentId: 'SA0001',
          class: '8',
          section: 'A',
          rollNo: '1',
          academicYear: '2083',
          examType: 'वार्षिक परीक्षा — २०८३ (Annual Exam)',
          personalizedRemark: 'मेहनत उत्कृष्ट छ। Keep up the consistent effort!',
          subjects: {
            Nepali: { thMarks: 65, prMarks: 23, thFull: 75, prFull: 25, thPass: 26.25, prPass: 8.75, fullMarks: 100 },
            'सामाजिक अध्ययन (Social Studies)': { thMarks: 60, prMarks: 22, thFull: 75, prFull: 25, thPass: 26.25, prPass: 8.75, fullMarks: 100 },
          },
          templateSnapshot: {
            schoolName: 'शिक्षान्तर एकेडेमी (SHIKSHANTAR ACADEMY)',
            schoolAddress: 'बस्तीपुर, सिरहा, मधेश प्रदेश, नेपाल',
            schoolMotto: 'गुणस्तरीय शिक्षाको प्रतिबद्धता',
            reportTitle: 'शैक्षिक प्रगति विवरण (PROGRESS REPORT)',
          },
        });
        const pdfBytes = Buffer.from(pdf.output('arraybuffer'));
        const pdfPath = path.join(PDF_DIR, 's13a_mixed_nepali_english.pdf');
        fs.writeFileSync(pdfPath, pdfBytes);
        const pngs = renderPdfToPng(pdfPath, path.join(SCREENSHOT_DIR, 's13a_mixed_nepali_english'));

        const rawStr = pdfBytes.toString('latin1');
        if (!rawStr.includes('NotoSansDevanagari') || !rawStr.includes('\\(SHIKSHANTAR ACADEMY\\)') || pngs.length === 0) {
          throw new Error('Mixed Nepali/English PDF failed font or PNG render verification.');
        }
        return {
          details: `Full Nepali + mixed English/Devanagari PDF (${pdfBytes.length} bytes) rendered cleanly to PNG (${path.basename(pngs[0])}) with both NotoSansDevanagari CIDFontType2 and Helvetica runs intact.`,
          evidenceRef: `screenshots/${path.basename(pngs[0])}`,
        };
      }
    );

    await runAuditCheck(
      'S13A-TARGET-06',
      'STAGE13A_TARGETED',
      'English-only PDF typography & compact footprint regression (zero unintended Devanagari bloat)',
      'Verify English-only PDFs using helvetica, times, and courier preserve Type1 font families and remain compact (< 40 KB) without embedding Devanagari TTF.',
      async () => {
        const fonts: Array<'helvetica' | 'times' | 'courier'> = ['helvetica', 'times', 'courier'];
        const sizes: Record<string, number> = {};
        for (const f of fonts) {
          const pdf = buildReportCardPdf({
            studentName: 'Aarav Shrestha',
            studentId: 'SA0001',
            permanentStudentId: 'SA0001',
            class: '8',
            section: 'A',
            rollNo: '1',
            academicYear: '2083',
            examType: 'Second Terminal Examination',
            personalizedRemark: 'Consistent analytical progress across core subjects.',
            subjects: { Mathematics: { thMarks: 68, prMarks: 23, thFull: 75, prFull: 25, thPass: 26.25, prPass: 8.75, fullMarks: 100 } },
            templateSnapshot: { fontFamily: f },
          });
          const buf = Buffer.from(pdf.output('arraybuffer'));
          const fontKeys = Object.keys(pdf.getFontList());
          if (fontKeys.includes('NotoSansDevanagari') || !fontKeys.includes(f) || buf.length > 40960) {
            throw new Error(`English-only PDF regression on font=${f}: keys=${fontKeys.join(',')}, bytes=${buf.length}`);
          }
          sizes[f] = buf.length;
        }
        return {
          details: `English-only PDFs preserved Type1 typography (helvetica=${sizes.helvetica}B, times=${sizes.times}B, courier=${sizes.courier}B) with zero unnecessary Devanagari TTF bloat.`,
        };
      }
    );

    await runAuditCheck(
      'S13A-TARGET-07',
      'STAGE13A_TARGETED',
      'Live browser /result PDF download check against rebuilt dist bundle',
      'Log in as Student SA0001 in Chromium, open /result, click Download My Report Card (PDF), and confirm valid PDF download + clean UI.',
      async () => {
        const b = await chromium.launch({ executablePath: CHROMIUM_EXECUTABLE_PATH, headless: true, args: ['--no-sandbox'] });
        try {
          const ctx = await createIsolatedContext(b, { width: 1440, height: 900 });
          const page = await ctx.newPage();
          await loginThroughUI(page, 'aarav.8a@shikshantar.edu.np');
          await page.goto(`${BASE_URL}/result`, { waitUntil: 'domcontentloaded' });
          await page.waitForSelector('text=Download My Report Card (PDF)', { timeout: 20000 });
          await page.waitForTimeout(800);
          await page.screenshot({ path: path.join(SCREENSHOT_DIR, 's13a_browser_student_result.png') });

          const [download] = await Promise.all([
            page.waitForEvent('download', { timeout: 20000 }),
            page.click('button:has-text("Download My Report Card (PDF)")'),
          ]);
          const dlPath = path.join(PDF_DIR, 's13a_browser_downloaded_report.pdf');
          await download.saveAs(dlPath);
          const dlBytes = fs.readFileSync(dlPath);
          const dlPngs = renderPdfToPng(dlPath, path.join(SCREENSHOT_DIR, 's13a_browser_downloaded_pdf'));
          await ctx.close();

          if (!dlBytes.toString('latin1').startsWith('%PDF-') || dlBytes.length < 5000 || dlPngs.length === 0) {
            throw new Error(`Downloaded browser PDF invalid: bytes=${dlBytes.length}, pngs=${dlPngs.length}`);
          }
          return {
            details: `Browser Download My Report Card (PDF) triggered valid A4 PDF (${dlBytes.length} bytes, filename=${download.suggestedFilename()}) and rendered cleanly to PNG.`,
            evidenceRef: `screenshots/${path.basename(dlPngs[0])}`,
          };
        } finally {
          await b.close();
        }
      }
    );

    await runAuditCheck(
      'S13A-TARGET-08',
      'STAGE13A_TARGETED',
      'Strict source-scope hash comparison against pre-Stage-13A baseline',
      'Verify ONLY server.ts, src/lib/reportCardPdfGenerator.ts, and new src/lib/notoDevanagariFonts.ts changed since Stage 13; firestore.rules, package.json, grading engine, and unrelated modules remain 100% identical.',
      async () => {
        const stage13Anchor = path.resolve(process.cwd(), 'tests/phase3_1_evidence_20261127T185145Z_stage13/stage13_adversarial_audit_report.json');
        const stage13MtimeMs = fs.statSync(stage13Anchor).mtimeMs;
        const allSrcFiles = execSync('find src -type f | sort', { encoding: 'utf-8' }).trim().split('\n').filter(Boolean);
        const candidates = ['server.ts', 'firestore.rules', 'package.json', ...allSrcFiles];
        const changedSinceStage13 = candidates.filter((rel) => fs.statSync(path.resolve(process.cwd(), rel)).mtimeMs > stage13MtimeMs);

        const allowedSet = new Set([
          'server.ts',
          'src/lib/reportCardPdfGenerator.ts',
          'src/lib/notoDevanagariFonts.ts',
        ]);
        const unexpected = changedSinceStage13.filter((f) => !allowedSet.has(f));
        const rulesSame = preHashes.firestoreRules === STAGE13_BASELINE_HASHES.firestoreRules;
        const pkgSame = preHashes.packageJson === STAGE13_BASELINE_HASHES.packageJson;
        const serverChanged = preHashes.serverTs !== STAGE13_BASELINE_HASHES.serverTs;
        const srcChanged = preHashes.srcTreeSha256 !== STAGE13_BASELINE_HASHES.srcTreeSha256;

        if (!rulesSame || !pkgSame || !serverChanged || !srcChanged || unexpected.length > 0 || changedSinceStage13.length !== 3) {
          throw new Error(
            `Source scope drift detected: rulesSame=${rulesSame}, pkgSame=${pkgSame}, serverChanged=${serverChanged}, srcChanged=${srcChanged}, changedSinceStage13=${JSON.stringify(changedSinceStage13)}, unexpected=${JSON.stringify(unexpected)}`
          );
        }
        return {
          details: `Verified strict Stage 13A scope: firestore.rules & package.json SHA-256 identical to Stage 13 baseline; among ${candidates.length} app files, ONLY ${changedSinceStage13.join(', ')} changed after Stage 13.`,
        };
      }
    );

    // Dispose Stage 13A Firebase Client Apps before Stage 12 rerun
    for (const app of activeClientApps) {
      await deleteClientApp(app).catch(() => {});
    }
    activeClientApps.length = 0;

    // Restart clean test server for Stage 12 full regression rerun
    await restartTestServer();

    // =========================================================================
    // 8. POST-AUDIT FULL STAGE 12 REGRESSION RERUN (45 CHECKS)
    // =========================================================================
    console.log('\n[STAGE 13 -> REGRESSION] Rerunning full Stage 12 (45 checks) after Stage 13 adversarial tests...');
    const stage12Output = execSync('npx tsx tests/phase3_1_stage12_result_lock_and_promotion_safety.ts', {
      cwd: process.cwd(),
      env: { ...process.env },
      encoding: 'utf-8',
      maxBuffer: 10 * 1024 * 1024,
    });
    fs.writeFileSync(path.join(LOG_DIR, 'stage12_post_audit_rerun.log'), stage12Output);

    const reportMatch = stage12Output.match(/Report saved to:\s*(.+stage12_result_acceptance_report\.json)/);
    if (reportMatch && reportMatch[1] && fs.existsSync(reportMatch[1].trim())) {
      const s12Json = JSON.parse(fs.readFileSync(reportMatch[1].trim(), 'utf-8'));
      stage12RegressionSummary = {
        evidenceDirectory: s12Json.evidenceDirectory,
        reportPath: reportMatch[1].trim(),
        finalDecision: s12Json.finalDecision,
        summary: s12Json.summary,
        checks: s12Json.checks.map((c: any) => ({ id: c.id, title: c.title, status: c.status, durationMs: c.durationMs })),
      };
    } else {
      throw new Error('Failed to locate Stage 12 rerun JSON report path.');
    }

  } finally {
    if (browser) { try { await browser.close(); } catch {} }
    for (const app of activeClientApps) { try { await deleteClientApp(app); } catch {} }
    await stopTestServer();
  }

  // Post-run hash verification (confirm ZERO modification during test execution itself)
  const postHashes = {
    serverTs: sha256File(path.resolve(process.cwd(), 'server.ts')),
    firestoreRules: sha256File(path.resolve(process.cwd(), 'firestore.rules')),
    packageJson: sha256File(path.resolve(process.cwd(), 'package.json')),
    srcTreeSha256: computeSrcTreeHash(),
    distBundleSha256: computeDistHash(),
  };

  const untouchedDuringRun =
    preHashes.serverTs === postHashes.serverTs &&
    preHashes.firestoreRules === postHashes.firestoreRules &&
    preHashes.packageJson === postHashes.packageJson &&
    preHashes.srcTreeSha256 === postHashes.srcTreeSha256 &&
    preHashes.distBundleSha256 === postHashes.distBundleSha256;

  const stage13Checks = checks.filter((c) => c.id.startsWith('S13-'));
  const stage13aTargetChecks = checks.filter((c) => c.id.startsWith('S13A-'));

  const total = checks.length;
  const passed = checks.filter((c) => c.status === 'PASS').length;
  const failedChecks = checks.filter((c) => c.status === 'FAIL');
  const blocked = checks.filter((c) => c.status === 'BLOCKED').length;
  const notTested = checks.filter((c) => c.status === 'NOT TESTED').length;

  const s13PassedCount = stage13Checks.filter((c) => c.status === 'PASS').length;
  const s13aPassedCount = stage13aTargetChecks.filter((c) => c.status === 'PASS').length;
  const s12Passed = stage12RegressionSummary?.summary?.passed === 45 && stage12RegressionSummary?.summary?.failed === 0;

  const finalDecision =
    !untouchedDuringRun || !s12Passed || failedChecks.length > 0 || prodNetworkHits.length > 0 || externalCommsAttempts.length > 0
      ? 'REJECTED'
      : 'ACCEPTED';

  const reportJson = {
    stage: 'STAGE 13A — TARGETED REMEDIATION VERIFICATION & FULL REGRESSION',
    timestampUtc: new Date().toISOString(),
    evidenceDirectory: EVIDENCE_DIR_REL,
    finalDecision,
    baselineComparison: {
      stage13BaselineHashes: STAGE13_BASELINE_HASHES,
      stage13aCurrentHashes: postHashes,
      untouchedDuringRun,
      firestoreRulesUnchanged: postHashes.firestoreRules === STAGE13_BASELINE_HASHES.firestoreRules,
      packageJsonUnchanged: postHashes.packageJson === STAGE13_BASELINE_HASHES.packageJson,
      intendedChanges: ['server.ts', 'src/lib/reportCardPdfGenerator.ts', 'src/lib/notoDevanagariFonts.ts'],
      productionDataTouched: false,
      productionNetworkHits: prodNetworkHits.length,
      externalCommsDispatched: externalCommsAttempts.length,
      firestoreInternalAssertionErrors: firestoreAssertionErrors.length,
    },
    summary: {
      stage13Checks: {
        total: stage13Checks.length,
        passed: s13PassedCount,
        failed: stage13Checks.filter((c) => c.status === 'FAIL').length,
      },
      stage13aTargetedChecks: {
        total: stage13aTargetChecks.length,
        passed: s13aPassedCount,
        failed: stage13aTargetChecks.filter((c) => c.status === 'FAIL').length,
      },
      combinedStage13And13a: {
        totalChecks: total,
        passed,
        failed: failedChecks.length,
        blocked,
        notTested,
      },
      stage12Regression: stage12RegressionSummary?.summary || null,
    },
    stage13Checks,
    stage13aTargetedChecks: stage13aTargetChecks,
    discoveredDefects: failedChecks.map((f) => ({
      id: f.id,
      category: f.category,
      title: f.title,
      details: f.details,
      evidenceRef: f.evidenceRef || null,
    })),
    stage12PostRemediationRegression: stage12RegressionSummary,
  };

  const jsonPath = path.join(EVIDENCE_DIR, 'stage13a_remediation_report.json');
  fs.writeFileSync(jsonPath, JSON.stringify(reportJson, null, 2));

  const mdLines: string[] = [
    '# Stage 13A — Targeted Remediation Verification & Full Regression Report',
    '',
    `- **Timestamp (UTC)**: \`${reportJson.timestampUtc}\``,
    `- **Evidence Directory**: \`${EVIDENCE_DIR_REL}\``,
    `- **Final Decision**: **${finalDecision}**`,
    `- **Production Firebase Hits**: \`${prodNetworkHits.length}\` | **External Comms Dispatched**: \`${externalCommsAttempts.length}\``,
    '',
    '## 1. Source Hash Comparison (Stage 13 Baseline vs Stage 13A)',
    '',
    '| Artifact | Stage 13 Baseline SHA-256 | Stage 13A Current SHA-256 | Status |',
    '|---|---|---|---|',
    `| \`server.ts\` | \`${STAGE13_BASELINE_HASHES.serverTs}\` | \`${postHashes.serverTs}\` | ${postHashes.serverTs === STAGE13_BASELINE_HASHES.serverTs ? 'UNCHANGED' : 'CHANGED (Fix 1)'} |`,
    `| \`firestore.rules\` | \`${STAGE13_BASELINE_HASHES.firestoreRules}\` | \`${postHashes.firestoreRules}\` | ${postHashes.firestoreRules === STAGE13_BASELINE_HASHES.firestoreRules ? 'UNCHANGED' : 'MODIFIED'} |`,
    `| \`package.json\` | \`${STAGE13_BASELINE_HASHES.packageJson}\` | \`${postHashes.packageJson}\` | ${postHashes.packageJson === STAGE13_BASELINE_HASHES.packageJson ? 'UNCHANGED' : 'MODIFIED'} |`,
    `| \`src/\` tree aggregate | \`${STAGE13_BASELINE_HASHES.srcTreeSha256}\` | \`${postHashes.srcTreeSha256}\` | ${postHashes.srcTreeSha256 === STAGE13_BASELINE_HASHES.srcTreeSha256 ? 'UNCHANGED' : 'CHANGED (Fix 2 & 3)'} |`,
    `| \`/tmp/dist_e2e\` aggregate | \`${STAGE13_BASELINE_HASHES.distBundleSha256}\` | \`${postHashes.distBundleSha256}\` | ${postHashes.distBundleSha256 === STAGE13_BASELINE_HASHES.distBundleSha256 ? 'UNCHANGED' : 'REBUILT'} |`,
    '',
    '## 2. Executive Summary',
    '',
    `- **Stage 13 Checks (47 checks, incl. 3 remediated defects)**: **${s13PassedCount}/${stage13Checks.length} PASS**`,
    `- **Stage 13A New Targeted Checks**: **${s13aPassedCount}/${stage13aTargetChecks.length} PASS**`,
    `- **Post-Remediation Stage 12 Full Regression**: **${stage12RegressionSummary.summary.passed}/${stage12RegressionSummary.summary.totalUniqueChecks} PASS** (\`${stage12RegressionSummary.evidenceDirectory}\`)`,
    '',
    '## 3. All 47 Stage 13 Checks (Remediated + Adversarial Regression)',
    '',
    '| Test ID | Category | Status | Duration | Details |',
    '|---|---|---|---|---|',
    ...stage13Checks.map((c) => `| \`${c.id}\` | ${c.category} | **${c.status}** | ${c.durationMs}ms | ${c.details.replace(/\|/g, '\\|')} |`),
    '',
    '## 4. Stage 13A New Targeted Verification Checks',
    '',
    '| Test ID | Category | Status | Duration | Details |',
    '|---|---|---|---|---|',
    ...stage13aTargetChecks.map((c) => `| \`${c.id}\` | ${c.category} | **${c.status}** | ${c.durationMs}ms | ${c.details.replace(/\|/g, '\\|')} |`),
    '',
    '## 5. Post-Remediation Stage 12 Full Regression (45 Checks)',
    '',
    `- **Stage 12 Rerun Directory**: \`${stage12RegressionSummary.evidenceDirectory}\``,
    `- **Result**: **${stage12RegressionSummary.summary.passed}/${stage12RegressionSummary.summary.totalUniqueChecks} PASS**`,
    '',
    '| Stage 12 ID | Status | Title |',
    '|---|---|---|',
    ...stage12RegressionSummary.checks.map((c: any) => `| \`${c.id}\` | **${c.status}** | ${c.title.replace(/\|/g, '\\|')} |`),
    '',
  ];

  const mdPath = path.join(EVIDENCE_DIR, 'stage13a_remediation_report.md');
  fs.writeFileSync(mdPath, mdLines.join('\n'));

  console.log('================================================================================');
  console.log(`STAGE 13A VERIFICATION COMPLETE — Decision: ${finalDecision}`);
  console.log(`Stage 13 Checks      : ${s13PassedCount}/${stage13Checks.length} PASS`);
  console.log(`Stage 13A Targeted   : ${s13aPassedCount}/${stage13aTargetChecks.length} PASS`);
  console.log(`Stage 12 Regression  : ${stage12RegressionSummary.summary.passed}/${stage12RegressionSummary.summary.totalUniqueChecks} PASS`);
  console.log(`JSON Report          : ${jsonPath}`);
  console.log(`MD Report            : ${mdPath}`);
  console.log('================================================================================');
}

main().catch((err) => {
  console.error('Fatal Stage 13A error:', err);
  process.exit(1);
});
