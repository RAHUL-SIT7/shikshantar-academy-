/**
 * FINAL COMPREHENSIVE ADVERSARIAL AUDIT SUITE
 * Shikshantar Academy ERP — Result Management + Academic Promotion + Parent Digest V2
 *
 * Covers Phases 2, 3, 4, 5, 6, 7, 8, and 9 strictly against isolated local Firebase Emulators
 * (127.0.0.1:9098 Auth, 127.0.0.1:8085 Firestore, project demo-shikshantar-test),
 * in-process loopback Resend & RFC-5321 SMTP test mailboxes, and Playwright Chromium.
 *
 * Zero modifications to source code, existing tests, firestore.rules, package.json,
 * historical evidence, production Firebase data, or external email servers.
 */

import http from 'http';
import net from 'net';
import fs from 'fs';
import path from 'path';
import express from 'express';
import admin from 'firebase-admin';
import { chromium } from 'playwright';
import {
  calculateSubjectResult,
  calculateAggregateResult,
  validateMarkValue,
  computeMinPassMarks,
  getNepalGradePoint,
  getNepalGradeFromGpa
} from '../../src/lib/nepalGradingEngine.js';

const AUDIT_DIR = path.join(process.cwd(), 'tests', 'phase3_1_evidence_final_adversarial_audit');
const SHOTS_DIR = path.join(AUDIT_DIR, 'screenshots');
const EMAILS_DIR = path.join(AUDIT_DIR, 'emails');
fs.mkdirSync(SHOTS_DIR, { recursive: true });
fs.mkdirSync(EMAILS_DIR, { recursive: true });

const PROJECT_ID = 'demo-shikshantar-test';
const AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9098';
const FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8085';

process.env.USE_FIREBASE_EMULATOR = 'true';
process.env.NODE_ENV = 'test';
process.env.FIREBASE_AUTH_EMULATOR_HOST = AUTH_EMULATOR_HOST;
process.env.FIRESTORE_EMULATOR_HOST = FIRESTORE_EMULATOR_HOST;
process.env.GOOGLE_CLOUD_PROJECT = PROJECT_ID;
process.env.GCLOUD_PROJECT = PROJECT_ID;
process.env.FIREBASE_PROJECT_ID = PROJECT_ID;
process.env.OUTBOX_RETRY_BASE_MS = '25';
process.env.OUTBOX_PROCESSING_LEASE_MS = '120';
process.env.CRON_SECRET = 'adv_audit_cron_secret_0123456789abcdef';

type AuditStatus = 'PASS' | 'WARN' | 'FAIL';

interface AuditFinding {
  id: string;
  phase: string;
  title: string;
  status: AuditStatus;
  severity?: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';
  details: string;
  evidence?: Record<string, any>;
}

const findings: AuditFinding[] = [];
function rec(
  id: string,
  phase: string,
  title: string,
  status: AuditStatus,
  details: string,
  evidence?: Record<string, any>,
  severity?: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO'
) {
  findings.push({ id, phase, title, status, severity, details, evidence });
  console.log(`[${status}] ${id} (${phase}): ${title} — ${details}`);
}

// --- IN-PROCESS LOOPBACK RESEND HTTP SERVER ---
interface CapturedMail {
  provider: 'resend' | 'smtp';
  from: string;
  to: string[];
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
  raw?: string;
  id: string;
  receivedAt: string;
}

type ResendMode = 'ACCEPT' | 'FAIL_503' | 'TIMEOUT' | 'BOUNCE_422';
let resendMode: ResendMode = 'ACCEPT';
let resendDelayMs = 0;
let resendCaptured: CapturedMail[] = [];
let resendSeq = 0;

function startMockResend(): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const send = () => {
          if (resendMode === 'TIMEOUT') {
            setTimeout(() => {
              if (!res.writableEnded) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ id: 'late_timeout' }));
              }
            }, 1200);
            return;
          }
          if (resendMode === 'FAIL_503') {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'Mock Resend 503' }));
            return;
          }
          if (resendMode === 'BOUNCE_422') {
            res.writeHead(422, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'Mock Resend 422 permanent bounce' }));
            return;
          }
          let parsed: any = {};
          try {
            parsed = JSON.parse(body || '{}');
          } catch {}
          resendSeq++;
          const id = `re_adv_${resendSeq}`;
          resendCaptured.push({
            provider: 'resend',
            from: String(parsed.from || ''),
            to: Array.isArray(parsed.to) ? parsed.to : [String(parsed.to || '')],
            replyTo: parsed.reply_to ? String(parsed.reply_to) : undefined,
            subject: String(parsed.subject || ''),
            text: String(parsed.text || ''),
            html: String(parsed.html || ''),
            id,
            receivedAt: new Date().toISOString()
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id }));
        };
        if (resendDelayMs > 0) setTimeout(send, resendDelayMs);
        else send();
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${addr.port}/emails` });
    });
  });
}

// --- IN-PROCESS LOOPBACK RFC-5321 SMTP SERVER ---
type SmtpMode = 'ACCEPT' | 'TEMP_FAIL_421' | 'REJECT_550';
let smtpMode: SmtpMode = 'ACCEPT';
let smtpCaptured: CapturedMail[] = [];
let smtpSeq = 0;

function startMockSmtp(): Promise<{ server: net.Server; port: number }> {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => {
      let inData = false;
      let buf = '';
      let mailFrom = '';
      const rcptTo: string[] = [];
      let dataLines: string[] = [];
      socket.write('220 adv-smtp.local ESMTP\r\n');
      socket.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        while (true) {
          const idx = buf.indexOf('\r\n');
          if (idx === -1) break;
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          if (inData) {
            if (line === '.') {
              inData = false;
              const raw = dataLines.join('\r\n');
              dataLines = [];
              if (smtpMode === 'TEMP_FAIL_421') socket.write('421 4.7.0 Temp failure\r\n');
              else if (smtpMode === 'REJECT_550') socket.write('550 5.1.1 Permanent bounce\r\n');
              else {
                smtpSeq++;
                const id = `<smtp-adv-${smtpSeq}@adv-smtp.local>`;
                const subj = (raw.match(/^Subject:\s*(.*)$/im) || [])[1] || '';
                smtpCaptured.push({
                  provider: 'smtp',
                  from: mailFrom,
                  to: [...rcptTo],
                  subject: subj.trim(),
                  text: raw,
                  html: raw,
                  raw,
                  id,
                  receivedAt: new Date().toISOString()
                });
                socket.write(`250 2.0.0 OK ${id}\r\n`);
              }
            } else {
              dataLines.push(line.startsWith('..') ? line.slice(1) : line);
            }
            continue;
          }
          const u = line.toUpperCase();
          if (u.startsWith('EHLO') || u.startsWith('HELO')) socket.write('250-adv-smtp.local\r\n250-AUTH PLAIN LOGIN\r\n250 OK\r\n');
          else if (u.startsWith('AUTH')) socket.write('235 OK\r\n');
          else if (u.startsWith('MAIL FROM:')) {
            mailFrom = line.slice(10).trim().replace(/^<|>$/g, '');
            socket.write('250 OK\r\n');
          } else if (u.startsWith('RCPT TO:')) {
            const addr = line.slice(8).trim().replace(/^<|>$/g, '');
            if (smtpMode === 'REJECT_550') socket.write('550 5.1.1 Rejected\r\n');
            else if (smtpMode === 'TEMP_FAIL_421') socket.write('421 4.7.0 Temp fail\r\n');
            else {
              rcptTo.push(addr);
              socket.write('250 OK\r\n');
            }
          } else if (u === 'DATA') {
            inData = true;
            dataLines = [];
            socket.write('354 Go ahead\r\n');
          } else if (u === 'QUIT') {
            socket.write('221 Bye\r\n');
            socket.end();
          } else socket.write('250 OK\r\n');
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      resolve({ server, port: addr.port });
    });
  });
}

async function clearEmulators() {
  await fetch(`http://${FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, { method: 'DELETE' });
  await fetch(`http://${AUTH_EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/accounts`, { method: 'DELETE' });
}

async function createAuthUser(email: string, password: string, uid?: string): Promise<{ uid: string; idToken: string }> {
  const r = await fetch(`http://${AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true })
  });
  const j: any = await r.json();
  if (!r.ok) throw new Error(`Auth signUp failed (${email}): ${JSON.stringify(j)}`);
  if (uid && uid !== j.localId) {
    await admin.auth().deleteUser(j.localId);
    await admin.auth().createUser({ uid, email, password });
    const s = await fetch(`http://${AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true })
    });
    const sj: any = await s.json();
    return { uid, idToken: sj.idToken };
  }
  return { uid: j.localId, idToken: j.idToken };
}

async function api(baseUrl: string, method: string, route: string, token?: string | null, body?: any, extraHeaders?: Record<string, string>) {
  const headers: Record<string, string> = { ...(extraHeaders || {}) };
  if (body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const rawBody = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
  const res = await fetch(`${baseUrl}${route}`, { method, headers, ...(rawBody !== undefined ? { body: rawBody } : {}) });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, text, headers: Object.fromEntries(res.headers.entries()) };
}

async function seedYear(db: admin.firestore.Firestore, year = '2082', status = 'ACTIVE') {
  await db.collection('academic_years').doc(year).set({
    academicYearId: year,
    yearBs: year,
    bsYear: Number(year),
    canonicalAcademicYearId: year,
    academicYear: year,
    displayTitle: `${year} BS`,
    title: `Academic Year ${year} BS`,
    status,
    isCurrent: status === 'ACTIVE',
    createdAt: new Date().toISOString()
  });
  if (status === 'ACTIVE') {
    await db.collection('settings').doc('academic_year').set({
      currentAcademicYear: year,
      currentAcademicYearTitle: `${year} BS`,
      updatedAt: new Date().toISOString()
    });
  }
}

async function seedStudent(
  db: admin.firestore.Firestore,
  p: {
    uid: string;
    name: string;
    studentId: string;
    className: string;
    section?: string;
    academicYear?: string;
    rollNo?: string;
    guardianName?: string;
    guardianEmail?: string | null;
    loginEmail?: string;
    status?: string;
    enrollmentStatus?: string;
    examExemptions?: Record<string, boolean>;
  }
) {
  const year = p.academicYear || '2082';
  const section = p.section || 'A';
  const docData: Record<string, any> = {
    uid: p.uid,
    role: 'student',
    fullName: p.name,
    name: p.name,
    studentId: p.studentId,
    permanentStudentId: p.studentId,
    class: p.className,
    currentClass: p.className,
    section,
    currentSection: section,
    rollNo: p.rollNo || '1',
    academicYear: year,
    canonicalAcademicYearId: year,
    guardianName: p.guardianName ?? 'श्री हरि शर्मा',
    email: p.loginEmail || `${p.studentId.toLowerCase()}@shikshantar.edu.np`,
    status: p.status || 'ACTIVE',
    active: (p.status || 'ACTIVE') === 'ACTIVE',
    deleted: false,
    ...(p.examExemptions ? { examExemptions: p.examExemptions } : {})
  };
  if (p.guardianEmail !== undefined && p.guardianEmail !== null) docData.guardianEmail = p.guardianEmail;
  await db.collection('users').doc(p.uid).set(docData);
  await db.collection('student_enrollments').doc(`${p.uid}_${year}`).set({
    studentUid: p.uid,
    academicYear: year,
    canonicalAcademicYearId: year,
    class: p.className,
    section,
    rollNo: p.rollNo || '1',
    status: p.enrollmentStatus || 'active',
    ...(p.examExemptions ? { examExemptions: p.examExemptions } : {})
  });
}

async function seedExam(
  db: admin.firestore.Firestore,
  p: {
    examId: string;
    examName: string;
    terminalExamType?: string;
    className: string;
    section?: string;
    academicYear?: string;
    workflowMode?: 'CONNECTED' | 'STANDALONE';
    status?: string;
    subjectConfigs?: Record<string, any>;
    students: Array<{
      uid: string;
      name: string;
      studentId: string;
      marks: Array<{
        subjectKey: string;
        subject: string;
        thMarks: number | string | null;
        prMarks?: number | string | null;
        hasPr?: boolean;
        thFull?: number;
        prFull?: number;
      }>;
    }>;
  }
) {
  const year = p.academicYear || '2082';
  const section = p.section || 'A';
  await db.collection('exams').doc(p.examId).set({
    name: p.examName,
    examType: p.examName,
    terminalExamType: p.terminalExamType || 'FIRST_TERMINAL',
    class: p.className,
    section,
    academicYear: year,
    canonicalAcademicYearId: year,
    workflowMode: p.workflowMode || 'CONNECTED',
    status: p.status || 'APPROVED',
    published: false,
    preparationCycle: 1,
    ...(p.subjectConfigs ? { subjectConfigs: p.subjectConfigs } : {}),
    createdAt: new Date().toISOString()
  });
  let batch = db.batch();
  let ops = 0;
  for (const stu of p.students) {
    for (const m of stu.marks) {
      const docId = `${p.examId}_${stu.uid}_${m.subjectKey}`;
      const recordData = {
        examId: p.examId,
        examType: p.examName,
        studentUid: stu.uid,
        studentId: stu.studentId,
        studentName: stu.name,
        class: p.className,
        section,
        academicYear: year,
        canonicalAcademicYearId: year,
        subjectKey: m.subjectKey,
        subject: m.subject,
        hasTh: true,
        hasPr: m.hasPr === true,
        thFull: m.thFull ?? 75,
        prFull: m.prFull ?? (m.hasPr ? 25 : 0),
        thMarks: m.thMarks,
        prMarks: m.prMarks ?? null,
        published: false
      };
      batch.set(db.collection('results').doc(docId), recordData);
      batch.set(db.collection('results_secure').doc(stu.uid).collection('records').doc(docId), recordData);
      ops += 2;
      if (ops >= 380) {
        await batch.commit();
        batch = db.batch();
        ops = 0;
      }
    }
  }
  if (ops > 0) await batch.commit();
}

async function main() {
  const mockResend = await startMockResend();
  const mockSmtp = await startMockSmtp();

  const { createApp } = await import('../../server.js');
  const app = await createApp({ skipVite: true, skipOutboxWorker: true });

  const distE2ePath = '/tmp/dist_e2e';
  const publicPath = path.join(process.cwd(), 'public');
  if (fs.existsSync(publicPath)) app.use(express.static(publicPath));
  if (fs.existsSync(distE2ePath)) {
    app.use(express.static(distE2ePath));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      res.sendFile(path.join(distE2ePath, 'index.html'));
    });
  }

  const httpServer = http.createServer(app);
  await new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', r));
  const port = (httpServer.address() as net.AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  process.env.APP_URL = baseUrl;

  const db = admin.firestore();

  const useResend = () => {
    process.env.RESEND_API_KEY = 're_adv_audit_test_secret_token';
    process.env.RESEND_API_URL = mockResend.url;
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASSWORD;
  };
  const useSmtp = () => {
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_API_URL;
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = String(mockSmtp.port);
    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_USER = 'results@shikshantaracademy.edu.np';
    process.env.SMTP_PASSWORD = 'adv_mock_smtp_secret_token';
  };
  const resetMails = () => {
    resendCaptured = [];
    smtpCaptured = [];
    resendMode = 'ACCEPT';
    resendDelayMs = 0;
    smtpMode = 'ACCEPT';
    delete process.env.EMAIL_DISPATCH_TIMEOUT_MS;
    delete process.env.OUTBOX_INLINE_FLUSH_MS;
  };

  let adminToken = '';
  let adminUid = '';
  let teacherAssignedToken = '';
  let teacherUnassignedToken = '';
  let student1Token = '';
  let student2Token = '';
  let noRoleToken = '';
  let suspendedAdminToken = '';

  const resetBase = async () => {
    await clearEmulators();
    resetMails();
    useResend();
    await seedYear(db, '2082', 'ACTIVE');
    await seedYear(db, '2081', 'ARCHIVED');

    const adm = await createAuthUser('admin.adv@test.local', 'AdvPass123!', 'adv_admin');
    adminToken = adm.idToken;
    adminUid = adm.uid;
    await db.collection('users').doc(adminUid).set({
      uid: adminUid, email: 'admin.adv@test.local', fullName: 'Audit Admin',
      role: 'admin', adminTier: 'primary', status: 'ACTIVE', active: true
    });

    const t1 = await createAuthUser('teacher.assigned@test.local', 'AdvPass123!', 'adv_teacher_a');
    teacherAssignedToken = t1.idToken;
    await db.collection('users').doc(t1.uid).set({
      uid: t1.uid, email: 'teacher.assigned@test.local', fullName: 'Assigned Teacher 3A',
      role: 'teacher', status: 'ACTIVE', active: true,
      isClassTeacher: true, classTeacherOf: { class: '3', section: 'A', academicYear: '2082' },
      assignments: [{ class: '3', section: 'A', academicYear: '2082', subjects: ['Mathematics', 'English'] }]
    });

    const t2 = await createAuthUser('teacher.unassigned@test.local', 'AdvPass123!', 'adv_teacher_unassigned');
    teacherUnassignedToken = t2.idToken;
    await db.collection('users').doc(t2.uid).set({
      uid: t2.uid, email: 'teacher.unassigned@test.local', fullName: 'Unassigned Teacher 9B',
      role: 'teacher', status: 'ACTIVE', active: true,
      assignments: [{ class: '9', section: 'B', subjects: ['Nepali'] }]
    });

    const s1 = await createAuthUser('student1.adv@test.local', 'AdvPass123!', 'adv_stu_1');
    student1Token = s1.idToken;
    const s2 = await createAuthUser('student2.adv@test.local', 'AdvPass123!', 'adv_stu_2');
    student2Token = s2.idToken;

    const nr = await createAuthUser('norole.adv@test.local', 'AdvPass123!', 'adv_norole');
    noRoleToken = nr.idToken;
    await db.collection('users').doc(nr.uid).set({
      uid: nr.uid, email: 'norole.adv@test.local', fullName: 'No Role User', status: 'ACTIVE', active: true
    });

    const susp = await createAuthUser('suspended.admin@test.local', 'AdvPass123!', 'adv_susp_admin');
    suspendedAdminToken = susp.idToken;
    await db.collection('users').doc(susp.uid).set({
      uid: susp.uid, email: 'suspended.admin@test.local', fullName: 'Suspended Admin',
      role: 'admin', status: 'SUSPENDED', active: false
    });
  };

  const stressMetrics: Record<string, any> = {};

  try {
    // =========================================================================
    // PHASE 5 — NEPAL CDC GRADING ENGINE BOUNDARY & PROPERTY-BASED AUDIT
    // =========================================================================
    {
      const pm75 = computeMinPassMarks(75);
      const pm25 = computeMinPassMarks(25);
      const pm100 = computeMinPassMarks(100);
      const exact35Th = calculateSubjectResult('math', 'Mathematics', { theoryMarks: 26.25, practicalMarks: 8.75 }, { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25 });
      const below35Th = calculateSubjectResult('math', 'Mathematics', { theoryMarks: 26.24, practicalMarks: 20 }, { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25 });
      const below35Pr = calculateSubjectResult('math', 'Mathematics', { theoryMarks: 70, practicalMarks: 8.74 }, { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25 });
      const above35 = calculateSubjectResult('math', 'Mathematics', { theoryMarks: 26.26, practicalMarks: 8.76 }, { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25 });
      const zeroMarks = calculateSubjectResult('eng', 'English', { theoryMarks: 0, practicalMarks: null }, { hasTh: true, hasPr: false, thFullMarks: 100, prFullMarks: 0 });
      const abMarks = calculateSubjectResult('sci', 'Science', { theoryMarks: 'AB', practicalMarks: 20, isAbsentTheory: true }, { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25 });
      const missingMarks = calculateSubjectResult('soc', 'Social', { theoryMarks: null, practicalMarks: 20 }, { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25 });
      const missingPr = calculateSubjectResult('comp', 'Computer', { theoryMarks: 50, practicalMarks: null }, { hasTh: true, hasPr: true, thFullMarks: 50, prFullMarks: 50 });

      const negVal = validateMarkValue(-0.01, 75, false, true);
      const overVal = validateMarkValue(75.01, 75, false, true);
      const nanVal = validateMarkValue('abc', 75, false, true);

      // Grade boundary checks (90, 80, 70, 60, 50, 40, 35, 34.99)
      const boundaryExpect: Array<[number, string, number]> = [
        [100, 'A+', 4.0], [90, 'A+', 4.0], [89.99, 'A', 3.6], [80, 'A', 3.6],
        [79.99, 'B+', 3.2], [70, 'B+', 3.2], [69.99, 'B', 2.8], [60, 'B', 2.8],
        [59.99, 'C+', 2.4], [50, 'C+', 2.4], [49.99, 'C', 2.0], [40, 'C', 2.0],
        [39.99, 'D', 1.6], [35, 'D', 1.6], [34.99, 'NG', 0.0], [0, 'NG', 0.0]
      ];
      const boundaryMismatches = boundaryExpect.filter(([pct, expG, expGp]) => {
        const g = getNepalGradePoint(pct);
        return g.grade !== expG || g.gradePoint !== expGp;
      });

      // Multi-NG & Strict NG Option A aggregate check
      const aggMultiNg = calculateAggregateResult('8', [below35Th, below35Pr, abMarks, above35]);
      const aggIncomplete = calculateAggregateResult('8', [above35, missingMarks]);
      const aggPass = calculateAggregateResult('8', [
        calculateSubjectResult('math', 'Mathematics', { theoryMarks: 70, practicalMarks: 23 }, { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25 }),
        calculateSubjectResult('eng', 'English', { theoryMarks: 60, practicalMarks: 20 }, { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25 })
      ]);

      // Property-based test: 200 randomized valid/boundary marks
      let propFailures = 0;
      for (let i = 0; i < 200; i++) {
        const th = Math.round(((i * 37) % 7501)) / 100; // 0.00..75.00
        const pr = Math.round(((i * 19) % 2501)) / 100; // 0.00..25.00
        const out = calculateSubjectResult('p', 'PropSubj', { theoryMarks: th, practicalMarks: pr }, { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25 });
        const expectedNg = th < 26.25 || pr < 8.75;
        if (out.isNg !== expectedNg) propFailures++;
        if (out.isIncomplete || out.isInvalid) propFailures++;
      }

      const ok =
        pm75 === 26.25 && pm25 === 8.75 && pm100 === 35 &&
        !exact35Th.isNg && exact35Th.subjectGrade === 'D' &&
        below35Th.isNg && below35Pr.isNg && !above35.isNg &&
        zeroMarks.isNg && !zeroMarks.isIncomplete &&
        abMarks.isNg && abMarks.theoryMarks === 'AB' &&
        missingMarks.isIncomplete && missingPr.isIncomplete &&
        !negVal.valid && !overVal.valid && !nanVal.valid &&
        boundaryMismatches.length === 0 &&
        aggMultiNg.isNg && aggMultiNg.overallGpa === null && aggMultiNg.gpaDisplayText === '-' && aggMultiNg.failedSubjects.length === 3 &&
        aggIncomplete.isIncomplete && aggIncomplete.overallGpa === null &&
        aggPass.overallStatus === 'PASSED' && aggPass.overallGpa === 3.8 && getNepalGradeFromGpa(3.8) === 'A+' &&
        propFailures === 0;

      rec(
        'P5-GRADING',
        'Phase 5',
        'Nepal CDC 35% boundary, component independence, NG/AB/0/missing, invalid marks & 200-case property test',
        ok ? 'PASS' : 'FAIL',
        ok
          ? 'All 16 grade boundaries, 35% TH/PR independence (26.25/75, 8.75/25), strict NG Option A, AB vs 0 vs missing, negative/over-full rejection, and 200 randomized property checks passed.'
          : `Grading mismatch: boundaryMismatches=${boundaryMismatches.length}, propFailures=${propFailures}`,
        { pm75, pm25, pm100, exact35Grade: exact35Th.subjectGrade, aggPassGpa: aggPass.overallGpa, aggMultiNgFailed: aggMultiNg.failedSubjects.length, propFailures }
      );
    }

    // =========================================================================
    // PHASE 2 — RESULT MANAGEMENT WORKFLOWS (Share/Standalone, Draft, Publish, Unpublish, Republish, Isolation)
    // =========================================================================
    await resetBase();
    await seedStudent(db, { uid: 'adv_stu_1', name: 'Aarav Karki', studentId: 'ADV-101', className: '3', rollNo: '1', guardianEmail: 'parent1@adv.local', loginEmail: 'student1.adv@test.local' });
    await seedStudent(db, { uid: 'adv_stu_2', name: 'Sita Gurung', studentId: 'ADV-102', className: '3', rollNo: '2', guardianEmail: 'parent2@adv.local', loginEmail: 'student2.adv@test.local' });

    // 2.1 Share Mode draft init, save marks, submit, review, approve, publish, unpublish, republish
    const initShare = await api(baseUrl, 'POST', '/api/exams/initialize-or-resume', adminToken, {
      operationId: 'adv_init_share_3a_2082',
      category: 'TERMINAL',
      terminalExamType: 'FIRST_TERMINAL',
      canonicalClassId: '3',
      canonicalSectionId: 'A',
      canonicalAcademicYearId: '2082'
    });
    const shareExamId = initShare.json?.examId || 'FIRST_TERMINAL_3_A_2082';
    // Verify draft creation emits 0 emails
    const saveDraftRes = await api(baseUrl, 'POST', '/api/results/save-marks', teacherAssignedToken, {
      operationId: 'adv_save_math_3a_2082',
      examId: shareExamId,
      selectedClass: '3',
      selectedSection: 'A',
      selectedAcademicYear: '2082',
      subjectToSave: 'Mathematics',
      subjectKey: 'Mathematics',
      workflowMode: 'CONNECTED',
      students: [
        { studentUid: 'adv_stu_1', studentId: 'ADV-101', studentName: 'Aarav Karki', thMarks: 68, prMarks: 22, hasTh: true, hasPr: true, thFull: 75, prFull: 25 },
        { studentUid: 'adv_stu_2', studentId: 'ADV-102', studentName: 'Sita Gurung', thMarks: 60, prMarks: 20, hasTh: true, hasPr: true, thFull: 75, prFull: 25 }
      ]
    });
    const submitSubjRes = await api(baseUrl, 'POST', '/api/results/submit-subject', teacherAssignedToken, {
      examId: shareExamId,
      subject: 'Mathematics',
      subjectKey: 'Mathematics',
      selectedClass: '3',
      selectedSection: 'A',
      selectedAcademicYear: '2082',
      eligibleStudentUids: ['adv_stu_1', 'adv_stu_2']
    });
    // Try publishing while still DRAFT/IN_PROGRESS (must fail!)
    const earlyPub = await api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: [shareExamId] });
    // Teacher unauthorized publish & unpublish must be 403
    const teacherPub = await api(baseUrl, 'POST', '/api/results/publish-batch', teacherAssignedToken, { examIds: [shareExamId] });
    const teacherUnpub = await api(baseUrl, 'POST', '/api/results/unpublish', teacherAssignedToken, { examId: shareExamId, reason: 'Unauthorized teacher attempt to unpublish.' });

    rec(
      'P2-SHARE-WORKFLOW',
      'Phase 2',
      'Share Mode draft save, subject submit, premature publish block & RBAC block',
      initShare.status === 200 && saveDraftRes.status === 200 && submitSubjRes.status === 200 && resendCaptured.length === 0 &&
        earlyPub.json?.publishedExams?.length === 0 && teacherPub.status === 403 && teacherUnpub.status === 403
        ? 'PASS' : 'FAIL',
      `init=${initShare.status}, saveDraft=${saveDraftRes.status}, submit=${submitSubjRes.status}, emailsOnDraft=${resendCaptured.length}, earlyPubRejected=${earlyPub.json?.rejectedExams?.length}, teacherPub=${teacherPub.status}, teacherUnpub=${teacherUnpub.status}`,
      { shareExamId, initErr: initShare.json?.error, saveErr: saveDraftRes.json?.error, submitErr: submitSubjRes.json?.error, earlyPubReject: earlyPub.json?.rejectedExams?.[0] }
    );

    // 2.2 Standalone single-student publish -> unpublish -> verify unpublished cleanly & Cycle-2 republish works!
    await seedStudent(db, { uid: 'st_single_a', name: 'Bimal Rai', studentId: 'ST-1', className: '6', guardianEmail: 'bimal.p@adv.local' });
    await seedStudent(db, { uid: 'st_single_b', name: 'Rina Rai', studentId: 'ST-2', className: '6', guardianEmail: 'rina.p@adv.local' });
    await seedExam(db, {
      examId: 'STAND_6A_2082', examName: 'First Terminal Examination', className: '6', workflowMode: 'STANDALONE', status: 'DRAFT',
      students: [
        { uid: 'st_single_a', name: 'Bimal Rai', studentId: 'ST-1', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 65, thFull: 75 }] },
        { uid: 'st_single_b', name: 'Rina Rai', studentId: 'ST-2', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: null, thFull: 75 }] }
      ]
    });
    const pubStu1 = await api(baseUrl, 'POST', '/api/results/publish-student', adminToken, { examId: 'STAND_6A_2082', studentUid: 'st_single_a' });
    const pubStu1Dup = await api(baseUrl, 'POST', '/api/results/publish-student', adminToken, { examId: 'STAND_6A_2082', studentUid: 'st_single_a' });
    const pubStu2Inc = await api(baseUrl, 'POST', '/api/results/publish-student', adminToken, { examId: 'STAND_6A_2082', studentUid: 'st_single_b' });
    const unpubPartial = await api(baseUrl, 'POST', '/api/results/unpublish', adminToken, { examId: 'STAND_6A_2082', reason: 'Testing unpublish of partial standalone exam.' });
    const examAfterPartialUnpub = (await db.collection('exams').doc('STAND_6A_2082').get()).data();
    const pubStu1Cycle2 = await api(baseUrl, 'POST', '/api/results/publish-student', adminToken, { examId: 'STAND_6A_2082', studentUid: 'st_single_a' });

    rec(
      'P2-STANDALONE-PARTIAL-CYCLE',
      'Phase 2',
      'Standalone individual publish, duplicate 409, unfinished 400, unpublish & Cycle-2 republish',
      pubStu1.status === 200 && pubStu1Dup.status === 409 && pubStu2Inc.status === 400 &&
        unpubPartial.status === 200 && pubStu1Cycle2.status === 200 && resendCaptured.length === 2
        ? 'PASS' : 'FAIL',
      `pub1=${pubStu1.status}, dup=${pubStu1Dup.status}, incomplete=${pubStu2Inc.status}, unpub=${unpubPartial.status}, cycle2=${pubStu1Cycle2.status}, emails=${resendCaptured.length}, stalePublishedStudentUidsAfterUnpub=${JSON.stringify(examAfterPartialUnpub?.publishedStudentUids || [])}`,
      { stalePublishedStudentUids: examAfterPartialUnpub?.publishedStudentUids || [] }
    );

    // Check if unpublish left stale publishedStudentUids on exam doc
    if (Array.isArray(examAfterPartialUnpub?.publishedStudentUids) && examAfterPartialUnpub.publishedStudentUids.length > 0) {
      rec(
        'DEF-P2-STALE-PARTIAL-UIDS',
        'Phase 2',
        'Unpublish on partialPublished exam does not clear exams.publishedStudentUids array',
        'WARN',
        `After /api/results/unpublish on STAND_6A_2082, published=false and partialPublished=false, but publishedStudentUids still contained ${JSON.stringify(examAfterPartialUnpub.publishedStudentUids)}. Cycle-2 republish still worked because resultSummary.published & preparationCycle were checked.`,
        { publishedStudentUids: examAfterPartialUnpub.publishedStudentUids },
        'LOW'
      );
    }

    // 2.3 Student access to own published results vs cross-student access
    await db.collection('exams').doc(shareExamId).update({ status: 'APPROVED' });
    await api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: [shareExamId] });
    const ownRes = await api(baseUrl, 'GET', '/api/student/published-results', student1Token);
    const crossRes = await api(baseUrl, 'GET', '/api/student/published-results?studentId=adv_stu_2', student1Token);
    const ownNotice = await api(baseUrl, 'GET', '/api/student/publication-notices', student1Token);
    const crossNotice = await api(baseUrl, 'GET', '/api/student/publication-notices?studentId=adv_stu_2', student1Token);
    const auditLogsSnap = await db.collection('audit_logs').get();
    rec(
      'P2-STUDENT-ACCESS-AND-HISTORY',
      'Phase 2',
      'Student own access (200), cross-student isolation (403) & publication audit history',
      ownRes.status === 200 && crossRes.status === 403 && ownNotice.status === 200 && crossNotice.status === 403 && auditLogsSnap.size > 0
        ? 'PASS' : 'FAIL',
      `ownRes=${ownRes.status}, crossRes=${crossRes.status}, ownNotice=${ownNotice.status}, crossNotice=${crossNotice.status}, auditLogs=${auditLogsSnap.size}`
    );

    // =========================================================================
    // PHASE 3 — PARENT DIGEST ADVERSARIAL TESTING (10 children, Exemption, Sweep-Transient-503 Bug Probe, Concurrent Workers)
    // =========================================================================
    await resetBase();

    // 3.1 One guardian with TEN (10) children across Classes 1–10 and multiple sections!
    const tenExamIds: string[] = [];
    for (let i = 1; i <= 10; i++) {
      const cls = String(i);
      const sec = i % 2 === 0 ? 'B' : 'A';
      const uid = `ten_child_${i}`;
      const exId = `EX_TEN_${cls}_${sec}_2082`;
      tenExamIds.push(exId);
      await seedStudent(db, {
        uid, name: `Child${i} Adhikari`, studentId: `TEN-${i}`, className: cls, section: sec,
        guardianName: 'श्री नारायण अधिकारी', guardianEmail: 'ten.children@adv.local'
      });
      await seedExam(db, {
        examId: exId, examName: 'First Terminal Examination', className: cls, section: sec,
        students: [{ uid, name: `Child${i} Adhikari`, studentId: `TEN-${i}`, marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 60, thFull: 75 }] }]
      });
    }
    // Publish first 9 staggered (in 3 batches of 3) -> MUST send 0 emails!
    await api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: tenExamIds.slice(0, 3) });
    const after3 = resendCaptured.length;
    await api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: tenExamIds.slice(3, 6) });
    const after6 = resendCaptured.length;
    await api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: tenExamIds.slice(6, 9) });
    const after9 = resendCaptured.length;
    // Publish 10th -> MUST send EXACTLY 1 consolidated email with ALL 10 children!
    await api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: [tenExamIds[9]] });
    const after10 = resendCaptured.length;
    const tenMail = resendCaptured[0];
    const allTenPresent = Boolean(tenMail && Array.from({ length: 10 }, (_, idx) => `Child${idx + 1} Adhikari`).every((n) => tenMail.html.includes(n) && tenMail.text.includes(n)));
    if (tenMail) {
      fs.writeFileSync(path.join(EMAILS_DIR, 'ten_child_digest_preview.html'), tenMail.html, 'utf8');
      fs.writeFileSync(path.join(EMAILS_DIR, 'ten_child_digest_preview.txt'), tenMail.text, 'utf8');
    }
    rec(
      'P3-TEN-CHILDREN',
      'Phase 3',
      '1 guardian with 10 children across Classes 1-10 (Sec A & B) staggered publication',
      after3 === 0 && after6 === 0 && after9 === 0 && after10 === 1 && allTenPresent ? 'PASS' : 'FAIL',
      `emailsAfter=[3:${after3}, 6:${after6}, 9:${after9}, 10:${after10}], all10Present=${allTenPresent}`
    );

    // 3.2 Official Exam-Cycle Exemption (examExemptions['2082_FIRST_TERMINAL'] = true) & Official Withdrawal unblock!
    await resetBase();
    await seedStudent(db, { uid: 'ex_active', name: 'Active Child', studentId: 'EX-1', className: '3', guardianEmail: 'exempt.fam@adv.local' });
    await seedStudent(db, { uid: 'ex_exempt', name: 'Exempt Child', studentId: 'EX-2', className: '5', guardianEmail: 'exempt.fam@adv.local' });
    await seedStudent(db, { uid: 'ex_withdrawn', name: 'Withdrawn Child', studentId: 'EX-3', className: '7', guardianEmail: 'exempt.fam@adv.local' });
    await seedExam(db, {
      examId: 'EX_EXEMPT_3A', examName: 'First Terminal Examination', className: '3',
      students: [{ uid: 'ex_active', name: 'Active Child', studentId: 'EX-1', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 60, thFull: 75 }] }]
    });
    await api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_EXEMPT_3A'] });
    const heldBeforeExemption = resendCaptured.length;
    // Mark ex_exempt as exempt for 2082_FIRST_TERMINAL and ex_withdrawn as WITHDRAWN
    await db.collection('users').doc('ex_exempt').update({ examExemptions: { '2082_FIRST_TERMINAL': true } });
    await db.collection('student_enrollments').doc('ex_withdrawn_2082').update({ status: 'withdrawn' });
    await db.collection('users').doc('ex_withdrawn').update({ status: 'WITHDRAWN' });
    // Trigger cron drain -> should unblock cleanly!
    await api(baseUrl, 'POST', '/api/internal/process-outbox', process.env.CRON_SECRET, {});
    const afterExemptionUnblock = resendCaptured.length;
    const exemptMail = resendCaptured[0];
    const onlyActiveIncluded = Boolean(exemptMail && exemptMail.html.includes('Active Child') && !exemptMail.html.includes('Exempt Child') && !exemptMail.html.includes('Withdrawn Child'));
    rec(
      'P3-EXEMPTION-AND-WITHDRAWAL',
      'Phase 3',
      'Official examExemptions[cycleKey] + WITHDRAWN status unblocks WAITING_FOR_SIBLINGS',
      heldBeforeExemption === 0 && afterExemptionUnblock === 1 && onlyActiveIncluded ? 'PASS' : 'FAIL',
      `before=${heldBeforeExemption}, afterUnblock=${afterExemptionUnblock}, onlyActiveIncluded=${onlyActiveIncluded}`
    );

    // 3.3 ADVERSARIAL BUG PROBE: Waiting-digest sweep encounters transient Resend 503 during unblock!
    // Hypothesis: parentDigestEngine.ts writes status='FAILED' WITHOUT retryable=true, so subsequent cron sweeps never retry it!
    await resetBase();
    await seedStudent(db, { uid: 'sw_act', name: 'Sweep Active', studentId: 'SW-1', className: '3', guardianEmail: 'sweep.fail@adv.local' });
    await seedStudent(db, { uid: 'sw_tr', name: 'Sweep Transferred', studentId: 'SW-2', className: '5', guardianEmail: 'sweep.fail@adv.local' });
    await seedExam(db, {
      examId: 'EX_SW_3A', examName: 'First Terminal Examination', className: '3',
      students: [{ uid: 'sw_act', name: 'Sweep Active', studentId: 'SW-1', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 60, thFull: 75 }] }]
    });
    await api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_SW_3A'] });
    // Sibling transfers -> now waiting digest is eligible to unblock via cron sweep
    await db.collection('student_enrollments').doc('sw_tr_2082').update({ status: 'transferred' });
    await db.collection('users').doc('sw_tr').update({ status: 'TRANSFERRED' });
    // Transient Resend 503 during the unblock sweep!
    resendMode = 'FAIL_503';
    await api(baseUrl, 'POST', '/api/internal/process-outbox', process.env.CRON_SECRET, {});
    const digestAfter503 = (await db.collection('guardian_email_digests').get()).docs[0]?.data();
    // Provider recovers -> run 2 subsequent cron sweeps!
    resendMode = 'ACCEPT';
    await new Promise((r) => setTimeout(r, 150));
    await api(baseUrl, 'POST', '/api/internal/process-outbox', process.env.CRON_SECRET, {});
    await new Promise((r) => setTimeout(r, 150));
    await api(baseUrl, 'POST', '/api/internal/process-outbox', process.env.CRON_SECRET, {});
    const recoveredEmails = resendCaptured.length;
    const digestAfterRecoveryAttempt = (await db.collection('guardian_email_digests').get()).docs[0]?.data();

    rec(
      'DEF-P3-SWEEP-RETRY-STRANDED',
      'Phase 3',
      'Waiting-digest unblock encountering transient 503 recovers on subsequent cron sweeps',
      recoveredEmails === 1 ? 'PASS' : 'FAIL',
      recoveredEmails === 1
        ? 'Unblocked digest recovered cleanly after transient 503.'
        : `CONFIRMED DEFECT: Waiting digest unblocked during transient Resend 503 transitioned to status="${digestAfter503?.status}" with retryable=${digestAfter503?.retryable} (missing retryable:true). After provider recovery and 2 cron sweeps, recoveredEmails=${recoveredEmails} (permanently stranded in FAILED!).`,
      {
        digestStatusAfter503: digestAfter503?.status,
        digestRetryableField: digestAfter503?.retryable ?? null,
        digestFinalStatus: digestAfterRecoveryAttempt?.status,
        recoveredEmails
      },
      recoveredEmails === 1 ? 'INFO' : 'HIGH'
    );

    // 3.4 ADVERSARIAL CONCURRENT WORKERS: 5 simultaneous cron workers racing on the same pending digest + repeated cron execution!
    await resetBase();
    await seedStudent(db, { uid: 'cw_1', name: 'Worker Race Child', studentId: 'CW-1', className: '3', guardianEmail: 'worker.race@adv.local' });
    await seedExam(db, {
      examId: 'EX_CW_3A', examName: 'First Terminal Examination', className: '3',
      students: [{ uid: 'cw_1', name: 'Worker Race Child', studentId: 'CW-1', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 60, thFull: 75 }] }]
    });
    // Fail initial inline send with 503 so outbox stays PENDING
    resendMode = 'FAIL_503';
    await api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_CW_3A'] });
    // Restore provider with 80ms latency & launch 5 concurrent cron workers simultaneously!
    resendMode = 'ACCEPT';
    resendDelayMs = 80;
    await new Promise((r) => setTimeout(r, 100));
    const workerRuns = await Promise.all([
      api(baseUrl, 'POST', '/api/internal/process-outbox', process.env.CRON_SECRET, {}),
      api(baseUrl, 'POST', '/api/internal/process-outbox', process.env.CRON_SECRET, {}),
      api(baseUrl, 'POST', '/api/internal/process-outbox', process.env.CRON_SECRET, {}),
      api(baseUrl, 'POST', '/api/internal/process-outbox', process.env.CRON_SECRET, {}),
      api(baseUrl, 'POST', '/api/internal/process-outbox', process.env.CRON_SECRET, {})
    ]);
    // Plus 3 repeated sequential cron executions
    await api(baseUrl, 'POST', '/api/internal/process-outbox', process.env.CRON_SECRET, {});
    await api(baseUrl, 'POST', '/api/internal/process-outbox', process.env.CRON_SECRET, {});
    await api(baseUrl, 'POST', '/api/internal/process-outbox', process.env.CRON_SECRET, {});

    rec(
      'P3-CONCURRENT-WORKERS',
      'Phase 3',
      '5 simultaneous outbox workers + 3 repeated cron executions produce exactly 1 email',
      resendCaptured.length === 1 && workerRuns.every((r) => r.status === 200) ? 'PASS' : 'FAIL',
      `workerStatuses=[${workerRuns.map((r) => r.status).join(',')}], emailsDispatched=${resendCaptured.length}`
    );

    // 3.5 ADVERSARIAL CONCURRENT MULTI-CLASS PUBLISH FOR SAME 2-CHILD GUARDIAN!
    await resetBase();
    await seedStudent(db, { uid: 'mc_1', name: 'MultiClass Sibling 1', studentId: 'MC-1', className: '3', guardianEmail: 'multiclass.race@adv.local' });
    await seedStudent(db, { uid: 'mc_2', name: 'MultiClass Sibling 2', studentId: 'MC-2', className: '5', guardianEmail: 'multiclass.race@adv.local' });
    await seedExam(db, {
      examId: 'EX_MC_3A', examName: 'First Terminal Examination', className: '3',
      students: [{ uid: 'mc_1', name: 'MultiClass Sibling 1', studentId: 'MC-1', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 60, thFull: 75 }] }]
    });
    await seedExam(db, {
      examId: 'EX_MC_5A', examName: 'First Terminal Examination', className: '5',
      students: [{ uid: 'mc_2', name: 'MultiClass Sibling 2', studentId: 'MC-2', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 65, thFull: 75 }] }]
    });
    resendDelayMs = 60;
    const [mcPub1, mcPub2] = await Promise.all([
      api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_MC_3A'] }),
      api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_MC_5A'] })
    ]);
    // Run one cron sweep to settle any digest that saw the other class just before commit
    resendDelayMs = 0;
    await api(baseUrl, 'POST', '/api/internal/process-outbox', process.env.CRON_SECRET, {});
    const mcMails = resendCaptured.filter((m) => m.to[0] === 'multiclass.race@adv.local');
    const mcHasBoth = mcMails.length === 1 && mcMails[0].html.includes('MultiClass Sibling 1') && mcMails[0].html.includes('MultiClass Sibling 2');
    rec(
      'P3-CONCURRENT-MULTI-CLASS-SIBLINGS',
      'Phase 3',
      'Concurrent multi-class publish for same 2-child guardian produces 1 consolidated email with both children',
      mcPub1.status === 200 && mcPub2.status === 200 && mcHasBoth ? 'PASS' : 'FAIL',
      `statuses=[${mcPub1.status},${mcPub2.status}], emailsCount=${mcMails.length}, hasBoth=${mcHasBoth}`
    );

    // =========================================================================
    // PHASE 4 — SECURITY AUDIT (Auth Bypass, Role Escalation, Teacher IDOR, Path Traversal, Body Override, CORS, Rate Limit, Cron Secret)
    // =========================================================================
    await resetBase();
    await seedStudent(db, { uid: 'adv_stu_1', name: 'Security Target Child', studentId: 'SEC-101', className: '3', guardianName: 'श्री सुरक्षा अभिभावक', guardianEmail: 'sec.parent@adv.local', loginEmail: 'student1.adv@test.local' });
    await seedExam(db, {
      examId: 'EX_SEC_3A', examName: 'First Terminal Examination', className: '3',
      students: [{ uid: 'adv_stu_1', name: 'Security Target Child', studentId: 'SEC-101', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 70, thFull: 75 }] }]
    });
    await api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_SEC_3A'] });

    // 4.1 Auth bypass, malformed token, expired/fake JWT, missing role, suspended admin
    const noAuth = await api(baseUrl, 'GET', '/api/results/publication-hub');
    const fakeTok = await api(baseUrl, 'GET', '/api/results/publication-hub', 'mock_token_admin_bypass');
    const malformedJwt = await api(baseUrl, 'GET', '/api/results/publication-hub', 'eyJhbGciOiJub25lIn0.eyJ1aWQiOiJhZHZfYWRtaW4ifQ.');
    const noRoleAdm = await api(baseUrl, 'POST', '/api/results/publish-batch', noRoleToken, { examIds: ['EX_SEC_3A'] });
    const suspAdm = await api(baseUrl, 'POST', '/api/results/publish-batch', suspendedAdminToken, { examIds: ['EX_SEC_3A'] });
    const stuPromote = await api(baseUrl, 'POST', '/api/academic/execute-promotion', student1Token, { sourceAcademicYear: '2082', targetAcademicYear: '2083', candidates: [{ studentUid: 'adv_stu_1' }] });
    const teacherPromote = await api(baseUrl, 'POST', '/api/academic/execute-promotion', teacherAssignedToken, { sourceAcademicYear: '2082', targetAcademicYear: '2083', candidates: [{ studentUid: 'adv_stu_1' }] });

    rec(
      'P4-AUTH-AND-RBAC',
      'Phase 4',
      'Authentication bypass, alg:none JWT, missing role, suspended admin & unauthorized promotion blocked',
      noAuth.status === 401 && fakeTok.status === 401 && malformedJwt.status === 401 &&
        noRoleAdm.status === 403 && suspAdm.status === 403 && stuPromote.status === 403 && teacherPromote.status === 403
        ? 'PASS' : 'FAIL',
      `noAuth=${noAuth.status}, mockTok=${fakeTok.status}, algNone=${malformedJwt.status}, noRole=${noRoleAdm.status}, suspendedAdmin=${suspAdm.status}, stuPromote=${stuPromote.status}, teacherPromote=${teacherPromote.status}`
    );

    // 4.2 ADVERSARIAL IDOR PROBE: Unassigned Class 9-B Teacher reads Class 3-A student's publication notices!
    const unassignedTeacherNoticeIdor = await api(baseUrl, 'GET', '/api/student/publication-notices?studentId=adv_stu_1', teacherUnassignedToken);
    const unassignedTeacherResultsIdor = await api(baseUrl, 'GET', '/api/student/published-results?studentId=adv_stu_1', teacherUnassignedToken);
    rec(
      'DEF-P4-TEACHER-NOTICE-IDOR',
      'Phase 4',
      'Unassigned Teacher (Class 9-B) blocked from reading Class 3-A student notices & results',
      unassignedTeacherNoticeIdor.status === 403 && unassignedTeacherResultsIdor.status === 403 ? 'PASS' : 'FAIL',
      unassignedTeacherNoticeIdor.status === 200
        ? `CONFIRMED SECURITY FINDING: Unassigned Class 9-B teacher received HTTP ${unassignedTeacherNoticeIdor.status} on GET /api/student/publication-notices?studentId=adv_stu_1 (returned ${unassignedTeacherNoticeIdor.json?.notices?.length} notice(s) including guardian greeting "${unassignedTeacherNoticeIdor.json?.notices?.[0]?.localizedNotice?.ne?.greeting || ''}"); /api/student/published-results returned HTTP ${unassignedTeacherResultsIdor.status}.`
        : `Blocked cleanly: notices=${unassignedTeacherNoticeIdor.status}, results=${unassignedTeacherResultsIdor.status}`,
      {
        noticesStatus: unassignedTeacherNoticeIdor.status,
        noticesCount: unassignedTeacherNoticeIdor.json?.notices?.length ?? 0,
        publishedResultsStatus: unassignedTeacherResultsIdor.status
      },
      unassignedTeacherNoticeIdor.status === 200 ? 'MEDIUM' : 'INFO'
    );

    // 4.3 Request-body guardianEmail override attempt on /api/results/send-publication-emails
    resendCaptured = [];
    const overrideRes = await api(baseUrl, 'POST', '/api/results/send-publication-emails', adminToken, {
      examId: 'EX_SEC_3A', examType: 'First Terminal Examination', className: '3', academicYear: '2082',
      students: [{ studentUid: 'adv_stu_1', studentId: 'SEC-101', guardianEmail: 'attacker@evil.test', email: 'attacker@evil.test' }]
    });
    const sentToAttacker = resendCaptured.some((m) => m.to.includes('attacker@evil.test'));
    rec(
      'P4-BODY-EMAIL-OVERRIDE',
      'Phase 4',
      'Request-body guardianEmail override rejected (uses Firestore guardian record only)',
      !sentToAttacker && overrideRes.status === 200 && overrideRes.json?.skippedCount === 1 ? 'PASS' : 'FAIL',
      `status=${overrideRes.status}, skipped=${overrideRes.json?.skippedCount}, sentToAttacker=${sentToAttacker}`
    );

    // 4.4 Path traversal, NoSQL object injection & malicious Unicode (RTL override + XSS)
    const ptPublish = await api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['../../users/adv_admin'] });
    const ptUnpub = await api(baseUrl, 'POST', '/api/results/unpublish', adminToken, { examId: '../../users/adv_admin', reason: 'Path traversal probe with enough length' });
    const ptSingle = await api(baseUrl, 'POST', '/api/results/publish-student', adminToken, { examId: '../../users/adv_admin', studentUid: '../adv_admin' });
    const nosqlObj = await api(baseUrl, 'POST', '/api/results/unpublish', adminToken, { examId: { $gt: '' }, reason: 'NoSQL object injection test reason' });
    const has500OnPathTraversal = [ptPublish.status, ptUnpub.status, ptSingle.status, nosqlObj.status].some((s) => s >= 500);
    rec(
      has500OnPathTraversal ? 'DEF-P4-PATH-TRAVERSAL-500' : 'P4-PATH-TRAVERSAL-NOSQL',
      'Phase 4',
      'Path traversal (../../) & NoSQL object ({$gt}) inputs cleanly rejected with 4xx (not 500)',
      !has500OnPathTraversal ? 'PASS' : 'WARN',
      `publishBatch=${ptPublish.status}, unpublish=${ptUnpub.status}, publishStudent=${ptSingle.status}, nosqlObj=${nosqlObj.status}`,
      { ptPublish: ptPublish.status, ptUnpub: ptUnpub.status, ptSingle: ptSingle.status, nosqlObj: nosqlObj.status },
      has500OnPathTraversal ? 'LOW' : 'INFO'
    );

    // 4.5 CRON_SECRET timing-safe auth (missing, wrong-length, same-length wrong, correct)
    const cronMissing = await api(baseUrl, 'POST', '/api/internal/process-outbox', null, {});
    const cronShort = await api(baseUrl, 'POST', '/api/internal/process-outbox', 'short', {});
    const cronSameLenWrong = await api(baseUrl, 'POST', '/api/internal/process-outbox', 'adv_audit_cron_secret_0123456789abcde0', {});
    const cronValid = await api(baseUrl, 'POST', '/api/internal/process-outbox', process.env.CRON_SECRET, {});
    rec(
      'P4-CRON-SECRET',
      'Phase 4',
      'CRON_SECRET enforcement (missing, wrong-length, wrong same-length -> 401; valid -> 200)',
      cronMissing.status === 401 && cronShort.status === 401 && cronSameLenWrong.status === 401 && cronValid.status === 200 ? 'PASS' : 'FAIL',
      `missing=${cronMissing.status}, short=${cronShort.status}, wrongSameLen=${cronSameLenWrong.status}, valid=${cronValid.status}`
    );

    // 4.6 Direct Firestore rules check for ALL server-only collections + client write denial
    const serverOnlyCols = ['guardian_email_digests', 'publication_batches', 'notification_outbox', 'publication_email_dispatches', 'audit_logs'];
    const fsStatuses: Record<string, number> = {};
    for (const col of serverOnlyCols) {
      const r = await fetch(`http://${FIRESTORE_EMULATOR_HOST}/v1/projects/${PROJECT_ID}/databases/(default)/documents/${col}`, {
        headers: { Authorization: `Bearer ${student1Token}` }
      });
      fsStatuses[col] = r.status;
    }
    const clientWriteResult = await fetch(
      `http://${FIRESTORE_EMULATOR_HOST}/v1/projects/${PROJECT_ID}/databases/(default)/documents/resultSummary/EX_SEC_3A_adv_stu_1`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${student1Token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: { gpa: { doubleValue: 4.0 } } })
      }
    );
    const allServerOnlyBlocked = Object.values(fsStatuses).every((s) => s === 403) && clientWriteResult.status === 403;
    rec(
      'P4-FIRESTORE-RULES-SERVER-ONLY',
      'Phase 4',
      'Direct Firestore client reads on server-only collections & client resultSummary tampering blocked (403)',
      allServerOnlyBlocked ? 'PASS' : 'FAIL',
      `reads=${JSON.stringify(fsStatuses)}, resultSummaryWrite=${clientWriteResult.status}`
    );

    // 4.7 CORS origin check (evil domain vs evil.vercel.app wildcard subdomain!)
    const corsEvil = await api(baseUrl, 'GET', '/api/health', null, undefined, { Origin: 'https://evil-attacker.com' });
    const corsEvilVercel = await api(baseUrl, 'GET', '/api/health', null, undefined, { Origin: 'https://evil-attacker.vercel.app' });
    rec(
      corsEvilVercel.headers['access-control-allow-origin'] ? 'DEF-P4-CORS-SUBDOMAIN-WILDCARD' : 'P4-CORS-ORIGIN',
      'Phase 4',
      'CORS rejects untrusted external origins (evil.com and arbitrary *.vercel.app / *.run.app)',
      !corsEvil.headers['access-control-allow-origin'] && !corsEvilVercel.headers['access-control-allow-origin'] ? 'PASS' : 'WARN',
      `evil.com ACAO=${corsEvil.headers['access-control-allow-origin'] || 'none'}; evil-attacker.vercel.app ACAO=${corsEvilVercel.headers['access-control-allow-origin'] || 'none'}`,
      { evilComAcao: corsEvil.headers['access-control-allow-origin'] || null, evilVercelAcao: corsEvilVercel.headers['access-control-allow-origin'] || null },
      corsEvilVercel.headers['access-control-allow-origin'] ? 'LOW' : 'INFO'
    );

    // 4.8 Rate limiter verification (burst 22 calls to /api/results/unpublish which has rateLimiter(20, 60000))
    const burstStatuses: number[] = [];
    for (let i = 0; i < 23; i++) {
      const r = await api(baseUrl, 'POST', '/api/results/unpublish', adminToken, { examId: 'NON_EXISTENT', reason: 'short' });
      burstStatuses.push(r.status);
    }
    const got429 = burstStatuses.includes(429);
    rec(
      'P4-RATE-LIMIT',
      'Phase 4',
      'Rate limiter enforces HTTP 429 on /api/results/unpublish burst (>20 req/min)',
      got429 ? 'PASS' : 'WARN',
      `23-request burst yielded ${burstStatuses.filter((s) => s === 429).length} HTTP 429 responses (first 429 at req #${burstStatuses.indexOf(429) + 1}).`
    );

    // =========================================================================
    // PHASE 6 — API & DATA INTEGRITY FUZZING (Malformed JSON, Missing/Wrong Types, Oversized Payload)
    // =========================================================================
    {
      const badJson = await api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, '{"examIds": [broken', { 'Content-Type': 'application/json' });
      const missingFields = await api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, {});
      const wrongTypes = await api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: 'not_an_array', publicationBatchId: 12345 });
      const emptyStrings = await api(baseUrl, 'POST', '/api/results/publish-student', adminToken, { examId: '', studentUid: '' });
      const overLimit51 = await api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: Array.from({ length: 51 }, (_, i) => `EX_${i}`) });
      const hugePayload = await api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['A'.repeat(200000)] });
      const ok = badJson.status === 400 && missingFields.status === 400 && wrongTypes.status === 400 && emptyStrings.status === 400 && overLimit51.status === 400 && hugePayload.status === 400;
      rec(
        'P6-API-FUZZING',
        'Phase 6',
        'API fuzzing (malformed JSON, missing/wrong types, empty strings, >50 batch cap, 200KB ID) cleanly rejected with 400',
        ok ? 'PASS' : 'FAIL',
        `badJson=${badJson.status}, missing=${missingFields.status}, wrongTypes=${wrongTypes.status}, empty=${emptyStrings.status}, over51=${overLimit51.status}, huge=${hugePayload.status}`
      );
    }

    // =========================================================================
    // PHASE 7 — PROGRESSIVE STRESS & CONCURRENCY BENCHMARK (10, 50, 100, 300 students!)
    // =========================================================================
    for (const scale of [10, 50, 100, 300]) {
      await resetBase();
      const numClasses = scale <= 10 ? 2 : scale <= 50 ? 5 : 10;
      const studentsPerClass = scale / numClasses;
      // Realistic family distribution: every 2 students share a guardian across different classes!
      const uniqueGuardians = Math.ceil(scale / 2);
      const examIds: string[] = [];
      const classStudentLists: Map<number, any[]> = new Map();
      for (let c = 1; c <= numClasses; c++) classStudentLists.set(c, []);

      let userBatch = db.batch();
      let uOps = 0;
      for (let i = 0; i < scale; i++) {
        const clsNum = (i % numClasses) + 1;
        const gIdx = i % uniqueGuardians;
        const uid = `st_${scale}_${i}`;
        const sid = `S${scale}-${i}`;
        const gEmail = `guardian.${gIdx}@stress-${scale}.local`;
        const stuDoc = {
          uid, role: 'student', fullName: `Stress Student ${i}`, name: `Stress Student ${i}`,
          studentId: sid, permanentStudentId: sid, class: String(clsNum), currentClass: String(clsNum),
          section: 'A', currentSection: 'A', rollNo: String(Math.floor(i / numClasses) + 1),
          academicYear: '2082', canonicalAcademicYearId: '2082',
          guardianName: `Guardian ${gIdx}`, guardianEmail: gEmail,
          email: `s${i}@shikshantar.edu.np`, status: 'ACTIVE', active: true, deleted: false
        };
        userBatch.set(db.collection('users').doc(uid), stuDoc);
        userBatch.set(db.collection('student_enrollments').doc(`${uid}_2082`), {
          studentUid: uid, academicYear: '2082', canonicalAcademicYearId: '2082', class: String(clsNum), section: 'A', status: 'active'
        });
        uOps += 2;
        if (uOps >= 380) {
          await userBatch.commit();
          userBatch = db.batch();
          uOps = 0;
        }
        classStudentLists.get(clsNum)!.push({
          uid, name: `Stress Student ${i}`, studentId: sid,
          marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 60, thFull: 75, hasPr: true, prMarks: 22, prFull: 25 }]
        });
      }
      if (uOps > 0) await userBatch.commit();

      for (let c = 1; c <= numClasses; c++) {
        const exId = `STRESS_${scale}_C${c}_A_2082`;
        examIds.push(exId);
        await seedExam(db, {
          examId: exId, examName: 'First Terminal Examination', className: String(c), section: 'A',
          students: classStudentLists.get(c)!
        });
      }

      process.env.OUTBOX_INLINE_FLUSH_MS = '15000';
      const t0 = Date.now();
      const pubRes = await api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds });
      // Drain if inline timed out
      let drainCount = 0;
      if (!pubRes.json?.outboxProcessedInline) {
        await new Promise((r) => setTimeout(r, 400));
        await api(baseUrl, 'POST', '/api/internal/process-outbox', process.env.CRON_SECRET, {});
        drainCount++;
      }
      const durationMs = Date.now() - t0;
      const recipientCounts = new Map<string, number>();
      for (const m of resendCaptured) {
        const to = m.to[0];
        recipientCounts.set(to, (recipientCounts.get(to) || 0) + 1);
      }
      const duplicateCount = Array.from(recipientCounts.values()).filter((n) => n > 1).reduce((a, b) => a + (b - 1), 0);
      const missingCount = Math.max(0, uniqueGuardians - recipientCounts.size);
      const memMb = Math.round(process.memoryUsage().rss / (1024 * 1024));

      stressMetrics[`scale_${scale}`] = {
        students: scale,
        classes: numClasses,
        uniqueGuardians,
        httpStatus: pubRes.status,
        publishedStudents: pubRes.json?.totalPublishedStudents,
        outboxProcessedInline: pubRes.json?.outboxProcessedInline,
        drainCalls: drainCount,
        emailsDispatched: resendCaptured.length,
        duplicateCount,
        missingCount,
        durationMs,
        rssMemoryMb: memMb
      };
      rec(
        `P7-STRESS-${scale}`,
        'Phase 7',
        `Stress test: ${scale} students across ${numClasses} classes (${uniqueGuardians} guardians)`,
        pubRes.status === 200 && duplicateCount === 0 && missingCount === 0 && pubRes.json?.totalPublishedStudents === scale ? 'PASS' : 'FAIL',
        `published=${pubRes.json?.totalPublishedStudents}/${scale}, digests=${resendCaptured.length}/${uniqueGuardians}, duplicates=${duplicateCount}, missing=${missingCount}, duration=${durationMs}ms, rss=${memMb}MB`,
        stressMetrics[`scale_${scale}`]
      );
    }

    // =========================================================================
    // PHASE 8 & PHASE 9 — PLAYWRIGHT 5-VIEWPORT UI/ACCESSIBILITY/LONG-DEVANAGARI/SLOW-NETWORK + EMAIL AUDIT
    // =========================================================================
    await resetBase();
    const longDevanagariName = 'श्रीमती प्रियांशुबाला विश्वकर्मा-अधिकारी (अतिरिक्त लामो नाम परीक्षण)';
    const longExamName = 'प्रथम त्रैमासिक मूल्याङ्कन परीक्षा — शैक्षिक सत्र २०८२ (First Terminal Examination)';
    const uiStu = await createAuthUser('ui.longname@test.local', 'AdvPass123!', 'ui_stu_long');
    await seedStudent(db, {
      uid: uiStu.uid,
      name: longDevanagariName,
      studentId: 'UI-LONG-01',
      className: '10',
      section: 'A',
      guardianName: 'श्री रामबहादुर विश्वकर्मा-अधिकारी',
      guardianEmail: 'longname.parent@adv.local',
      loginEmail: 'ui.longname@test.local'
    });
    await seedExam(db, {
      examId: 'EX_UI_10A_2082',
      examName: longExamName,
      className: '10',
      section: 'A',
      students: [
        {
          uid: uiStu.uid,
          name: longDevanagariName,
          studentId: 'UI-LONG-01',
          marks: [
            { subjectKey: 'math', subject: 'Mathematics', thMarks: 72, thFull: 75, hasPr: true, prMarks: 24, prFull: 25 },
            { subjectKey: 'sci', subject: 'Science', thMarks: 68, thFull: 75, hasPr: true, prMarks: 23, prFull: 25 }
          ]
        }
      ]
    });
    // Also test SMTP MIME raw email output in Phase 9
    useSmtp();
    await api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_UI_10A_2082'] });
    const smtpMail = smtpCaptured[0];
    // And capture Resend HTML/Text for Phase 9 email preview
    useResend();
    await seedStudent(db, {
      uid: 'ui_stu_p9',
      name: 'आरोही <script>alert(1)</script> श्रेष्ठ',
      studentId: 'UI-P9-02',
      className: '4',
      guardianName: 'श्री "दीपक" & <img src=x onerror=alert(1)> श्रेष्ठ',
      guardianEmail: 'p9.parent@adv.local'
    });
    await seedExam(db, {
      examId: 'EX_P9_4A_2082',
      examName: 'First Terminal Examination',
      className: '4',
      students: [{ uid: 'ui_stu_p9', name: 'आरोही <script>alert(1)</script> श्रेष्ठ', studentId: 'UI-P9-02', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 65, thFull: 75, hasPr: true, prMarks: 22, prFull: 25 }] }]
    });
    await api(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_P9_4A_2082'] });
    const p9Mail = resendCaptured[0];
    if (p9Mail) {
      fs.writeFileSync(path.join(EMAILS_DIR, 'xss_escaped_nepali_email.html'), p9Mail.html, 'utf8');
      fs.writeFileSync(path.join(EMAILS_DIR, 'xss_escaped_nepali_email.txt'), p9Mail.text, 'utf8');
    }

    // Phase 9 comprehensive checks
    const p9Ok = Boolean(
      smtpMail && smtpMail.from === 'results@shikshantaracademy.edu.np' &&
      p9Mail &&
      p9Mail.from.includes('results@shikshantaracademy.edu.np') &&
      p9Mail.replyTo === 'results@shikshantaracademy.edu.np' &&
      p9Mail.subject === 'परीक्षाफल प्रकाशित भएको सूचना | Examination Result Published' &&
      p9Mail.html.includes('/logo.png') &&
      p9Mail.html.includes('शिक्षान्तर एकेडेमी') &&
      p9Mail.html.includes('बस्तिपुर, कर्जन्हा–०५, सिरहा, नेपाल') &&
      p9Mail.html.includes('आदरणीय अभिभावकज्यू') &&
      p9Mail.html.includes('२०८२') &&
      p9Mail.html.includes('/result?lang=en') &&
      !p9Mail.html.includes('p9.parent@adv.local') &&
      !p9Mail.html.includes('<script>alert') &&
      !p9Mail.html.includes('<img src=x onerror') &&
      p9Mail.html.includes('&lt;script&gt;') &&
      !/\b(65\/75|87\.0%|87%|3\.[0-9]{2}|4\.00|A\+)\b/.test(p9Mail.text) &&
      p9Mail.text.includes('शिक्षान्तर एकेडेमी') &&
      p9Mail.text.includes('/result')
    );
    rec(
      'P9-EMAIL-CONTENT-PRIVACY',
      'Phase 9',
      'Official sender, logo, school address, Nepali greeting, bilingual subject, escaping, zero marks/PII & SMTP/Resend parity',
      p9Ok ? 'PASS' : 'FAIL',
      `smtpFrom=${smtpMail?.from}, resendFrom=${p9Mail?.from}, subjectOk=${p9Mail?.subject?.includes('Examination Result Published')}, xssEscaped=${p9Mail?.html?.includes('&lt;script&gt;')}, noPiiInUrl=${!p9Mail?.html?.includes('p9.parent@adv.local')}`
    );

    // Phase 8 Playwright 5-viewport audit (unset mock RESEND_API_KEY so login-security alerts make zero outbound calls)
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_API_URL;
    const executablePath = '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell';
    const browser = await chromium.launch({ headless: true, ...(fs.existsSync(executablePath) ? { executablePath } : {}) });
    try {
      const viewports = [
        { label: 'desktop_1440x900', width: 1440, height: 900 },
        { label: 'laptop_1280x800', width: 1280, height: 800 },
        { label: 'tablet_768x1024', width: 768, height: 1024 },
        { label: 'mobile_390x844', width: 390, height: 844 },
        { label: 'small_mobile_360x800', width: 360, height: 800 }
      ];

      const loginUi = async (page: any, email: string, password: string) => {
        // Intercept Cloudflare Turnstile script so headless tests never depend on external network
        await page.route('https://challenges.cloudflare.com/turnstile/**', (route: any) => {
          route.fulfill({
            status: 200,
            contentType: 'application/javascript',
            body: `window.turnstile = { render: (el, opts) => { setTimeout(() => opts.callback && opts.callback('mock_adv_turnstile_tok'), 30); return 'w1'; }, reset: () => {}, remove: () => {} };`
          });
        });
        await page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('input[placeholder="Enter Username"]', { timeout: 20000 });
        await page.fill('input[placeholder="Enter Username"]', email);
        await page.fill('input[placeholder="••••••••"]', password);
        await page.waitForTimeout(250);
        await page.click('button[type="submit"]');
        await page.waitForFunction(() => !window.location.pathname.startsWith('/login'), null, { timeout: 20000 });
        await page.waitForTimeout(700);
      };

      const overflowMap: Record<string, number> = {};
      const overlapObservations: string[] = [];
      const a11yChecks: Record<string, any> = {};

      // 8.1 Student /result portal across all 5 viewports (with extreme long Devanagari name + long exam label + refresh + slow network)
      const stuCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const stuPage = await stuCtx.newPage();
      await loginUi(stuPage, 'ui.longname@test.local', 'AdvPass123!');

      for (const vp of viewports) {
        await stuPage.setViewportSize({ width: vp.width, height: vp.height });
        await stuPage.goto(`${baseUrl}/result`, { waitUntil: 'domcontentloaded' });
        await stuPage.waitForSelector('[data-testid="portal-notice-greeting"]', { timeout: 15000 });
        await stuPage.waitForTimeout(400);
        const ovNe = await stuPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        overflowMap[`portal_ne_${vp.label}`] = ovNe;
        await stuPage.screenshot({ path: path.join(SHOTS_DIR, `portal_ne_${vp.label}.png`) });

        if (vp.label === 'mobile_390x844' || vp.label === 'small_mobile_360x800' || vp.label === 'desktop_1440x900') {
          await stuPage.goto(`${baseUrl}/result?lang=en`, { waitUntil: 'domcontentloaded' });
          await stuPage.waitForSelector('[data-testid="portal-notice-greeting"]', { timeout: 15000 });
          await stuPage.waitForTimeout(350);
          const ovEn = await stuPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          overflowMap[`portal_en_${vp.label}`] = ovEn;
          await stuPage.screenshot({ path: path.join(SHOTS_DIR, `portal_en_${vp.label}.png`) });
        }
      }

      // Keyboard focus & ARIA label check + browser refresh persistence
      await stuPage.setViewportSize({ width: 1280, height: 800 });
      await stuPage.reload({ waitUntil: 'domcontentloaded' });
      await stuPage.waitForSelector('[data-testid="portal-notice-greeting"]', { timeout: 15000 });
      await stuPage.keyboard.press('Tab');
      await stuPage.keyboard.press('Tab');
      const a11yInfo = await stuPage.evaluate(() => {
        const active = document.activeElement;
        const buttons = Array.from(document.querySelectorAll('button'));
        const unlabeledButtons = buttons.filter((b) => !b.textContent?.trim() && !b.getAttribute('aria-label') && !b.getAttribute('title')).length;
        const imgs = Array.from(document.querySelectorAll('img'));
        const missingAltImgs = imgs.filter((img) => !img.getAttribute('alt')?.trim()).length;
        return { activeTag: active?.tagName || 'NONE', totalButtons: buttons.length, unlabeledButtons, missingAltImgs };
      });
      a11yChecks.portal = a11yInfo;

      // Slow network throttling test (CDP)
      const cdp = await stuCtx.newCDPSession(stuPage);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 350, downloadThroughput: 600 * 1024, uploadThroughput: 250 * 1024 });
      await stuPage.goto(`${baseUrl}/result`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await stuPage.waitForSelector('[data-testid="portal-notice-greeting"]', { timeout: 35000 });
      const slowNetOk = Boolean(await stuPage.textContent('[data-testid="portal-notice-greeting"]'));
      a11yChecks.slowNetworkPortalLoaded = slowNetOk;
      await stuCtx.close();

      // 8.2 Admin Bulk Publication Center across all 5 viewports + explicit floating-control overlap check!
      const admCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const admPage = await admCtx.newPage();
      await loginUi(admPage, 'admin.adv@test.local', 'AdvPass123!');
      await admPage.goto(`${baseUrl}/admin`, { waitUntil: 'domcontentloaded' });
      await admPage.waitForSelector('[data-testid="admin-tab-bulk-publish"]', { timeout: 20000 });
      await admPage.click('[data-testid="admin-tab-bulk-publish"]');
      await admPage.waitForSelector('[data-testid="bulk-publication-center"]', { timeout: 15000 });
      await admPage.waitForTimeout(500);

      for (const vp of viewports) {
        await admPage.setViewportSize({ width: vp.width, height: vp.height });
        await admPage.waitForTimeout(300);
        const ovAdm = await admPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        overflowMap[`admin_bulk_${vp.label}`] = ovAdm;

        // Check bounding-box intersection between fixed floating controls (e.g., Calculator / Chat) and interactive inputs/headings
        const overlapInfo = await admPage.evaluate(() => {
          const fixedBtns = Array.from(document.querySelectorAll('button, a')).filter((el) => {
            const st = window.getComputedStyle(el);
            return st.position === 'fixed' && el.getBoundingClientRect().width > 0;
          });
          const targets = Array.from(document.querySelectorAll('[data-testid="bulk-publication-center"] input, [data-testid="bulk-publication-center"] select, [data-testid="bulk-publication-center"] button, [data-testid="bulk-publication-center"] h2'));
          const hits: string[] = [];
          for (const fb of fixedBtns) {
            const fr = fb.getBoundingClientRect();
            for (const t of targets) {
              const tr = t.getBoundingClientRect();
              const intersects = !(fr.right <= tr.left || fr.left >= tr.right || fr.bottom <= tr.top || fr.top >= tr.bottom);
              if (intersects) {
                hits.push(`${(fb.textContent || 'fixed').trim()} overlaps ${t.tagName}("${(t.textContent || t.getAttribute('placeholder') || '').trim().slice(0, 30)}")`);
              }
            }
          }
          return hits;
        });
        if (overlapInfo.length > 0) overlapObservations.push(`${vp.label}: ${overlapInfo.join('; ')}`);
        await admPage.screenshot({ path: path.join(SHOTS_DIR, `admin_bulk_${vp.label}.png`) });
      }
      await admCtx.close();

      // 8.3 Email logo enabled vs blocked screenshots
      const tenHtml = fs.readFileSync(path.join(EMAILS_DIR, 'ten_child_digest_preview.html'), 'utf8');
      const eCtx1 = await browser.newContext({ viewport: { width: 720, height: 1100 } });
      const ep1 = await eCtx1.newPage();
      await ep1.setContent(tenHtml, { waitUntil: 'networkidle' });
      const logoOk = await ep1.evaluate(() => {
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
      const altOk = await ep2.evaluate(() => Boolean(document.querySelector('img')?.getAttribute('alt')?.includes('शिक्षान्तर एकेडेमी')));
      await ep2.screenshot({ path: path.join(SHOTS_DIR, 'email_10child_logo_blocked.png'), fullPage: true });
      await eCtx2.close();

      const maxOverflow = Math.max(...Object.values(overflowMap));
      rec(
        'P8-RESPONSIVE-5-VIEWPORTS',
        'Phase 8',
        '5-viewport responsiveness (1440/1280/768/390/360), long Devanagari names, slow network, refresh & logo fallback',
        maxOverflow <= 2 && logoOk && altOk && slowNetOk ? 'PASS' : 'FAIL',
        `maxHorizontalOverflow=${maxOverflow}px across ${Object.keys(overflowMap).length} viewport captures; logoEnabled=${logoOk}, logoBlockedAlt=${altOk}, slowNetwork=${slowNetOk}, unlabeledButtons=${a11yInfo.unlabeledButtons}, missingAltImgs=${a11yInfo.missingAltImgs}`,
        { overflowMap, a11yChecks, overlapObservations }
      );

      if (overlapObservations.length > 0) {
        rec(
          'DEF-P8-FLOATING-OVERLAP',
          'Phase 8',
          'Fixed floating widget (Calculator / Chat) overlaps underlying Bulk Publication Center controls',
          'WARN',
          `Detected fixed-element overlap: ${overlapObservations.join(' | ')}`,
          { overlapObservations },
          'LOW'
        );
      }
    } finally {
      await browser.close();
    }
  } catch (err: any) {
    console.error('FATAL ADVERSARIAL AUDIT ERROR:', err);
    rec('FATAL', 'Runtime', 'Unhandled exception in adversarial runner', 'FAIL', err?.message || String(err), { stack: err?.stack?.slice(0, 600) }, 'HIGH');
  } finally {
    httpServer.close();
    mockResend.server.close();
    mockSmtp.server.close();
  }

  const summary = {
    executedAt: new Date().toISOString(),
    environment: {
      projectId: PROJECT_ID,
      authEmulatorHost: AUTH_EMULATOR_HOST,
      firestoreEmulatorHost: FIRESTORE_EMULATOR_HOST,
      productionDataTouched: false,
      realExternalEmailsSent: false
    },
    counts: {
      total: findings.length,
      pass: findings.filter((f) => f.status === 'PASS').length,
      warn: findings.filter((f) => f.status === 'WARN').length,
      fail: findings.filter((f) => f.status === 'FAIL').length
    },
    stressMetrics,
    findings
  };

  fs.writeFileSync(path.join(AUDIT_DIR, 'adversarial_audit_results.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log(`\n=== ADVERSARIAL AUDIT SUITE SUMMARY: ${summary.counts.pass} PASS, ${summary.counts.warn} WARN, ${summary.counts.fail} FAIL (Total ${summary.counts.total}) ===`);
}

main();
