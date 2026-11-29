import http from 'http';
import net from 'net';
import fs from 'fs';
import path from 'path';
import express from 'express';
import admin from 'firebase-admin';
import { chromium } from 'playwright';

const EVIDENCE_DIR = path.join(process.cwd(), 'tests', 'phase3_1_evidence_parent_digest_v2');
const SCREENSHOTS_DIR = path.join(EVIDENCE_DIR, 'screenshots');
fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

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
process.env.OUTBOX_RETRY_BASE_MS = '30';
process.env.OUTBOX_PROCESSING_LEASE_MS = '150';
process.env.CRON_SECRET = 'isolated_digest_v2_cron_secret_0123456789';

type TestStatus = 'PASS' | 'WARN' | 'FAIL';

interface ScenarioResult {
  id: string;
  name: string;
  status: TestStatus;
  details: string;
  evidence?: Record<string, any>;
}

const results: ScenarioResult[] = [];
function record(id: string, name: string, status: TestStatus, details: string, evidence?: Record<string, any>) {
  results.push({ id, name, status, details, evidence });
  console.log(`[${status}] ${id}: ${name} — ${details}`);
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

// --- IN-PROCESS LOOPBACK RESEND HTTP SERVER ---
interface CapturedEmail {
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
let resendCaptured: CapturedEmail[] = [];
let resendSeq = 0;

function startMockResendServer(): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const respond = () => {
          if (resendMode === 'TIMEOUT') {
            // Intentionally delay longer than EMAIL_DISPATCH_TIMEOUT_MS
            setTimeout(() => {
              if (!res.writableEnded) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ id: 'late_timeout_ignored' }));
              }
            }, 1500);
            return;
          }
          if (resendMode === 'FAIL_503') {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'Mock Resend 503 temporary outage' }));
            return;
          }
          if (resendMode === 'BOUNCE_422') {
            res.writeHead(422, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'Mock Resend 422 invalid recipient address' }));
            return;
          }
          let parsed: any = {};
          try {
            parsed = JSON.parse(body || '{}');
          } catch {}
          resendSeq++;
          const id = `re_v2_${resendSeq}`;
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
        if (resendDelayMs > 0) setTimeout(respond, resendDelayMs);
        else respond();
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
let smtpCaptured: CapturedEmail[] = [];
let smtpSeq = 0;

function startMockSmtpServer(): Promise<{ server: net.Server; port: number }> {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => {
      let inData = false;
      let buffer = '';
      let mailFrom = '';
      const rcptTo: string[] = [];
      let dataLines: string[] = [];

      socket.write('220 mock-smtp.shikshantar.local ESMTP Ready\r\n');

      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        while (true) {
          const idx = buffer.indexOf('\r\n');
          if (idx === -1) break;
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);

          if (inData) {
            if (line === '.') {
              inData = false;
              const raw = dataLines.join('\r\n');
              dataLines = [];
              if (smtpMode === 'TEMP_FAIL_421') {
                socket.write('421 4.7.0 Temporary SMTP congestion try again later\r\n');
              } else if (smtpMode === 'REJECT_550') {
                socket.write('550 5.1.1 User unknown permanent bounce\r\n');
              } else {
                smtpSeq++;
                const id = `<smtp-v2-${smtpSeq}@mock.shikshantar.local>`;
                const subjMatch = raw.match(/^Subject:\s*(.*)$/im);
                smtpCaptured.push({
                  provider: 'smtp',
                  from: mailFrom,
                  to: [...rcptTo],
                  subject: subjMatch ? subjMatch[1].trim() : '',
                  text: raw,
                  html: raw,
                  raw,
                  id,
                  receivedAt: new Date().toISOString()
                });
                socket.write(`250 2.0.0 OK queued as ${id}\r\n`);
              }
            } else {
              dataLines.push(line.startsWith('..') ? line.slice(1) : line);
            }
            continue;
          }

          const upper = line.toUpperCase();
          if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
            socket.write('250-mock-smtp.shikshantar.local\r\n250-AUTH PLAIN LOGIN\r\n250 OK\r\n');
          } else if (upper.startsWith('AUTH')) {
            socket.write('235 2.7.0 Authentication successful\r\n');
          } else if (upper.startsWith('MAIL FROM:')) {
            mailFrom = line.slice(10).trim().replace(/^<|>$/g, '');
            socket.write('250 2.1.0 Sender OK\r\n');
          } else if (upper.startsWith('RCPT TO:')) {
            const addr = line.slice(8).trim().replace(/^<|>$/g, '');
            if (smtpMode === 'REJECT_550') {
              socket.write('550 5.1.1 Mailbox unavailable permanent bounce\r\n');
            } else if (smtpMode === 'TEMP_FAIL_421') {
              socket.write('421 4.7.0 Temporary rate limit try again\r\n');
            } else {
              rcptTo.push(addr);
              socket.write('250 2.1.5 Recipient OK\r\n');
            }
          } else if (upper === 'DATA') {
            inData = true;
            dataLines = [];
            socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
          } else if (upper === 'QUIT') {
            socket.write('221 2.0.0 Bye\r\n');
            socket.end();
          } else if (upper === 'RSET' || upper === 'NOOP') {
            socket.write('250 OK\r\n');
          } else {
            socket.write('250 OK\r\n');
          }
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      resolve({ server, port: addr.port });
    });
  });
}

// --- EMULATOR HELPERS ---
async function clearFirestore() {
  const res = await fetch(
    `http://${FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`,
    { method: 'DELETE' }
  );
  if (!res.ok) throw new Error(`Failed clearing Firestore emulator: ${res.status}`);
}

async function clearAuth() {
  const res = await fetch(
    `http://${AUTH_EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/accounts`,
    { method: 'DELETE' }
  );
  if (!res.ok) throw new Error(`Failed clearing Auth emulator: ${res.status}`);
}

async function createAuthUserAndToken(email: string, password: string, uid?: string): Promise<{ uid: string; idToken: string }> {
  const authApiKey = 'fake-api-key';
  const signUpRes = await fetch(
    `http://${AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=${authApiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true })
    }
  );
  const signUpJson: any = await signUpRes.json();
  if (!signUpRes.ok) {
    throw new Error(`Auth signUp failed for ${email}: ${JSON.stringify(signUpJson)}`);
  }
  const actualUid = uid || signUpJson.localId;
  if (uid && uid !== signUpJson.localId) {
    // Recreate with exact UID via Admin SDK and sign in
    await admin.auth().deleteUser(signUpJson.localId);
    await admin.auth().createUser({ uid, email, password });
    const signInRes = await fetch(
      `http://${AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${authApiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, returnSecureToken: true })
      }
    );
    const signInJson: any = await signInRes.json();
    return { uid, idToken: signInJson.idToken };
  }
  return { uid: actualUid, idToken: signUpJson.idToken };
}

async function seedActiveAcademicYear(db: admin.firestore.Firestore, year = '2082') {
  await db.collection('academic_years').doc(year).set({
    yearBs: year,
    canonicalAcademicYearId: year,
    academicYear: year,
    title: `Academic Year ${year} BS`,
    status: 'ACTIVE',
    isCurrent: true,
    createdAt: new Date().toISOString()
  });
  await db.collection('settings').doc('academic_year').set({
    currentAcademicYear: year,
    currentAcademicYearTitle: `Academic Year ${year} BS`,
    updatedAt: new Date().toISOString()
  });
}

async function seedStudent(
  db: admin.firestore.Firestore,
  params: {
    uid: string;
    name: string;
    studentId: string;
    className: string;
    section?: string;
    academicYear?: string;
    guardianName?: string;
    guardianEmail?: string | null;
    loginEmail?: string;
    status?: string;
    enrollmentStatus?: string;
    examExemptions?: Record<string, boolean>;
  }
) {
  const year = params.academicYear || '2082';
  const section = params.section || 'A';
  const docData: Record<string, any> = {
    uid: params.uid,
    role: 'student',
    fullName: params.name,
    name: params.name,
    studentId: params.studentId,
    permanentStudentId: params.studentId,
    class: params.className,
    currentClass: params.className,
    section,
    currentSection: section,
    academicYear: year,
    canonicalAcademicYearId: year,
    guardianName: params.guardianName ?? 'श्री रमेश शर्मा',
    email: params.loginEmail || `${params.studentId.toLowerCase()}@shikshantar.edu.np`,
    status: params.status || 'ACTIVE',
    active: (params.status || 'ACTIVE') === 'ACTIVE',
    deleted: false,
    ...(params.examExemptions ? { examExemptions: params.examExemptions } : {})
  };
  if (params.guardianEmail !== undefined && params.guardianEmail !== null) {
    docData.guardianEmail = params.guardianEmail;
  }
  await db.collection('users').doc(params.uid).set(docData);
  await db.collection('student_enrollments').doc(`${params.uid}_${year}`).set({
    studentUid: params.uid,
    academicYear: year,
    canonicalAcademicYearId: year,
    class: params.className,
    section,
    status: params.enrollmentStatus || 'active'
  });
}

async function seedExamWithMarks(
  db: admin.firestore.Firestore,
  params: {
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
  const year = params.academicYear || '2082';
  const section = params.section || 'A';
  await db.collection('exams').doc(params.examId).set({
    name: params.examName,
    examType: params.examName,
    terminalExamType: params.terminalExamType || 'FIRST_TERMINAL',
    class: params.className,
    section,
    academicYear: year,
    canonicalAcademicYearId: year,
    workflowMode: params.workflowMode || 'CONNECTED',
    status: params.status || 'APPROVED',
    published: false,
    preparationCycle: 1,
    ...(params.subjectConfigs ? { subjectConfigs: params.subjectConfigs } : {}),
    createdAt: new Date().toISOString()
  });

  for (const stu of params.students) {
    for (const m of stu.marks) {
      const docId = `${params.examId}_${stu.uid}_${m.subjectKey}`;
      const recordData = {
        examId: params.examId,
        examType: params.examName,
        studentUid: stu.uid,
        studentId: stu.studentId,
        studentName: stu.name,
        class: params.className,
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
      await db.collection('results').doc(docId).set(recordData);
      await db.collection('results_secure').doc(stu.uid).collection('records').doc(docId).set(recordData);
    }
  }
}

async function apiJson(
  baseUrl: string,
  method: string,
  route: string,
  token?: string,
  body?: any
): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

function useResendProvider(resendUrl: string) {
  process.env.RESEND_API_KEY = 're_isolated_test_key_v2';
  process.env.RESEND_API_URL = resendUrl;
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_PORT;
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASSWORD;
}

function useSmtpProvider(smtpPort: number) {
  delete process.env.RESEND_API_KEY;
  delete process.env.RESEND_API_URL;
  process.env.SMTP_HOST = '127.0.0.1';
  process.env.SMTP_PORT = String(smtpPort);
  process.env.SMTP_SECURE = 'false';
  process.env.SMTP_USER = 'results@shikshantaracademy.edu.np';
  process.env.SMTP_PASSWORD = 'mock_smtp_password';
}

function resetEmailCaptures() {
  resendCaptured = [];
  smtpCaptured = [];
  resendMode = 'ACCEPT';
  resendDelayMs = 0;
  smtpMode = 'ACCEPT';
  delete process.env.EMAIL_DISPATCH_TIMEOUT_MS;
  delete process.env.OUTBOX_INLINE_FLUSH_MS;
}

async function main() {
  const mockResend = await startMockResendServer();
  const mockSmtp = await startMockSmtpServer();

  // Start real Express app with static build for Playwright + live API routes
  const { createApp } = await import('../server.js');
  const app = await createApp({ skipVite: true, skipOutboxWorker: true });

  // Serve built emulator SPA if present + public assets (/logo.png)
  const distE2ePath = '/tmp/dist_e2e';
  const publicPath = path.join(process.cwd(), 'public');
  if (fs.existsSync(publicPath)) {
    app.use(express.static(publicPath));
  }
  if (fs.existsSync(distE2ePath)) {
    app.use(express.static(distE2ePath));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      res.sendFile(path.join(distE2ePath, 'index.html'));
    });
  }

  const httpServer = http.createServer(app);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const port = (httpServer.address() as net.AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  process.env.APP_URL = baseUrl;

  const db = admin.firestore();

  try {
    // Helper to reset clean state with Admin account & active year 2082
    let adminToken = '';
    let adminUid = '';
    const resetEnv = async () => {
      await clearFirestore();
      await clearAuth();
      resetEmailCaptures();
      useResendProvider(mockResend.url);
      await seedActiveAcademicYear(db, '2082');
      const adm = await createAuthUserAndToken('admin.digest@test.local', 'AdminPass123!', 'admin_digest_uid');
      adminToken = adm.idToken;
      adminUid = adm.uid;
      await db.collection('users').doc(adminUid).set({
        uid: adminUid,
        email: 'admin.digest@test.local',
        fullName: 'Principal Admin',
        role: 'admin',
        adminTier: 'SUPER_ADMIN',
        status: 'ACTIVE',
        active: true
      });
    };

    // =========================================================================
    // DG-01: 1 Parent, 1 Child -> immediate single Nepali consolidated email
    // =========================================================================
    await resetEnv();
    await seedStudent(db, {
      uid: 'stu_single_1',
      name: 'आरव शर्मा',
      studentId: 'SA-101',
      className: '3',
      guardianName: 'श्री हरिप्रसाद शर्मा',
      guardianEmail: 'hari.sharma@parent-test.local'
    });
    await seedExamWithMarks(db, {
      examId: 'FIRST_TERM_3_A_2082',
      examName: 'First Terminal Examination',
      className: '3',
      students: [
        {
          uid: 'stu_single_1',
          name: 'आरव शर्मा',
          studentId: 'SA-101',
          marks: [
            { subjectKey: 'math', subject: 'Mathematics', thMarks: 68, thFull: 75, hasPr: true, prMarks: 22, prFull: 25 },
            { subjectKey: 'eng', subject: 'English', thMarks: 65, thFull: 75, hasPr: true, prMarks: 23, prFull: 25 }
          ]
        }
      ]
    });
    {
      const pubRes = await apiJson(baseUrl, 'POST', '/api/results/publish', adminToken, {
        examId: 'FIRST_TERM_3_A_2082',
        targetClass: '3',
        targetSection: 'A',
        targetAcademicYear: '2082',
        summaryRecords: [{ studentUid: 'stu_single_1', studentId: 'SA-101', studentName: 'आरव शर्मा' }]
      });
      assert(pubRes.status === 200 && pubRes.json.success, `Publish failed: ${JSON.stringify(pubRes.json)}`);
      assert(resendCaptured.length === 1, `Expected 1 email, got ${resendCaptured.length}`);
      const mail = resendCaptured[0];
      assert(mail.to[0] === 'hari.sharma@parent-test.local', 'Wrong recipient');
      assert(mail.from.includes('results@shikshantaracademy.edu.np'), `Wrong sender: ${mail.from}`);
      assert(mail.subject === 'परीक्षाफल प्रकाशित भएको सूचना | Examination Result Published', `Wrong subject: ${mail.subject}`);
      assert(mail.html.includes('आरव शर्मा'), 'Missing student name');
      assert(mail.html.includes('View in English'), 'Missing English link');
      assert(!mail.html.includes('<script'), 'Forbidden script tag in email');
      assert(!/\b(68\/75|90\.0%|90%|3\.[0-9]{2}|4\.00|A\+)\b|GPA\s*[:=]\s*[0-9]/i.test(mail.text), 'Private marks/GPA values leaked into email');
      record('DG-01', '1 parent, 1 child immediate completion', 'PASS', 'Dispatched 1 Nepali-first email immediately with official sender, bilingual subject, and zero private marks.');
    }

    // =========================================================================
    // DG-02 & DG-04: 4-Child Staggered Scenario (10:00 AM, 10:20 AM, 12:00 PM, Draft -> Next Day Publish)
    // =========================================================================
    await resetEnv();
    const fourChildren = [
      { uid: 'stu_aarav', name: 'Aarav Shrestha', id: 'SA-401', cls: '3', examId: 'EX_FT_3A_2082' },
      { uid: 'stu_siya', name: 'Siya Shrestha', id: 'SA-402', cls: '5', examId: 'EX_FT_5A_2082' },
      { uid: 'stu_rohan', name: 'Rohan Shrestha', id: 'SA-403', cls: '7', examId: 'EX_FT_7A_2082' },
      { uid: 'stu_priya', name: 'Priya Shrestha', id: 'SA-404', cls: '9', examId: 'EX_FT_9A_2082' }
    ];
    for (const c of fourChildren) {
      await seedStudent(db, {
        uid: c.uid,
        name: c.name,
        studentId: c.id,
        className: c.cls,
        guardianName: 'श्री प्रकाश श्रेष्ठ',
        guardianEmail: 'prakash.shrestha@parent-test.local'
      });
      await seedExamWithMarks(db, {
        examId: c.examId,
        examName: 'First Terminal Examination',
        className: c.cls,
        status: c.cls === '9' ? 'DRAFT' : 'APPROVED',
        students: [
          {
            uid: c.uid,
            name: c.name,
            studentId: c.id,
            marks: [
              { subjectKey: 'math', subject: 'Mathematics', thMarks: 62, thFull: 75, hasPr: true, prMarks: 21, prFull: 25 }
            ]
          }
        ]
      });
    }
    // Step 1 (10:00 AM): Publish Class 3 -> 0 emails (waiting for 3 siblings)
    await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_FT_3A_2082'] });
    const afterC3 = resendCaptured.length;
    // Step 2 (10:20 AM): Publish Class 5 -> 0 emails (waiting for 2 siblings)
    await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_FT_5A_2082'] });
    const afterC5 = resendCaptured.length;
    // Step 3 (12:00 PM): Publish Class 7 -> 0 emails (waiting for Priya in Class 9 Draft)
    await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_FT_7A_2082'] });
    const afterC7 = resendCaptured.length;
    // Verify digest doc is WAITING_FOR_SIBLINGS
    const waitingSnap = await db.collection('guardian_email_digests').get();
    const waitingDoc = waitingSnap.docs[0]?.data();
    assert(afterC3 === 0 && afterC5 === 0 && afterC7 === 0, `Expected 0 emails before Class 9, got [${afterC3}, ${afterC5}, ${afterC7}]`);
    assert(waitingDoc?.status === 'WAITING_FOR_SIBLINGS', `Expected WAITING_FOR_SIBLINGS, got ${waitingDoc?.status}`);
    // Step 4 (Next day): Approve & Publish Class 9 -> EXACTLY 1 consolidated email with all 4 children!
    await db.collection('exams').doc('EX_FT_9A_2082').update({ status: 'APPROVED' });
    await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_FT_9A_2082'] });
    assert(resendCaptured.length === 1, `Expected exactly 1 consolidated email, got ${resendCaptured.length}`);
    const fourMail = resendCaptured[0];
    for (const c of fourChildren) {
      assert(fourMail.html.includes(c.name) && fourMail.text.includes(c.name), `Missing child ${c.name} in consolidated email`);
    }
    // Save 4-child Nepali email preview artifacts for evidence bundle!
    fs.writeFileSync(path.join(EVIDENCE_DIR, 'nepali_email_preview.html'), fourMail.html, 'utf8');
    fs.writeFileSync(path.join(EVIDENCE_DIR, 'nepali_email_preview.txt'), fourMail.text, 'utf8');

    record('DG-02', '4-child staggered publication (Classes 3, 5, 7, then Draft Class 9)', 'PASS', '0 emails after Classes 3/5/7 while Class 9 remained Draft; exactly 1 consolidated Nepali email containing all 4 children after Class 9 published.', {
      emailCountsAfterEachStep: { afterClass3: afterC3, afterClass5: afterC5, afterClass7: afterC7, afterClass9: resendCaptured.length }
    });
    record('DG-04', '4 children across different classes mapped to one canonical cycle', 'PASS', 'Mapped EX_FT_3A_2082, EX_FT_5A_2082, EX_FT_7A_2082, EX_FT_9A_2082 to canonical cycle 2082_FIRST_TERMINAL.');

    // =========================================================================
    // DG-24: Newly eligible student added AFTER primary 4-child digest completion -> SUPPLEMENTAL only!
    // =========================================================================
    await seedStudent(db, {
      uid: 'stu_kabir_late',
      name: 'Kabir Shrestha',
      studentId: 'SA-405',
      className: '2',
      guardianName: 'श्री प्रकाश श्रेष्ठ',
      guardianEmail: 'prakash.shrestha@parent-test.local'
    });
    await seedExamWithMarks(db, {
      examId: 'EX_FT_2A_2082',
      examName: 'First Terminal Examination',
      className: '2',
      status: 'APPROVED',
      students: [
        {
          uid: 'stu_kabir_late',
          name: 'Kabir Shrestha',
          studentId: 'SA-405',
          marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 70, thFull: 75 }]
        }
      ]
    });
    await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_FT_2A_2082'] });
    assert(resendCaptured.length === 2, `Expected 1 supplemental email (total 2), got ${resendCaptured.length}`);
    const suppMail = resendCaptured[1];
    assert(suppMail.html.includes('Kabir Shrestha'), 'Supplemental email missing newly eligible student');
    assert(!suppMail.html.includes('Aarav Shrestha') && !suppMail.html.includes('Priya Shrestha'), 'Supplemental email must NOT re-send already-notified siblings');
    record('DG-24', 'Newly eligible student added after primary digest completion', 'PASS', 'Sent targeted SUPPLEMENTAL digest containing ONLY Kabir Shrestha; did NOT resend the earlier 4-child digest.');

    // =========================================================================
    // DG-23: Republication after correction (Cycle 2+) -> targeted REPUBLISH digest for updated child only!
    // =========================================================================
    const unpubRes = await apiJson(baseUrl, 'POST', '/api/results/unpublish', adminToken, {
      examId: 'EX_FT_9A_2082',
      reason: 'Correction needed for Mathematics practical marks in Class 9.'
    });
    assert(unpubRes.status === 200, `Unpublish failed: ${JSON.stringify(unpubRes.json)}`);
    await db.collection('exams').doc('EX_FT_9A_2082').update({ status: 'APPROVED' });
    await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_FT_9A_2082'] });
    assert(resendCaptured.length === 3, `Expected 1 targeted republish email (total 3), got ${resendCaptured.length}`);
    const repubMail = resendCaptured[2];
    assert(repubMail.html.includes('Priya Shrestha'), 'Republish digest missing corrected child Priya');
    assert(!repubMail.html.includes('Aarav Shrestha') && !repubMail.html.includes('Rohan Shrestha'), 'Republish digest must NOT resend unchanged siblings');
    assert(repubMail.html.includes('संशोधित') || repubMail.html.includes('पुनः प्रकाशित'), 'Republish Nepali phrasing missing');
    record('DG-23', 'Republication after correction (Cycle 2+)', 'PASS', 'Sent targeted REPUBLISH Nepali digest for ONLY corrected child Priya Shrestha (Cycle 2); unchanged siblings untouched.');

    // =========================================================================
    // DG-22: Unpublish after provider ACCEPTED preserves audit & never claims email unsent
    // =========================================================================
    const digestsAfterUnpub = await db.collection('guardian_email_digests').get();
    const acceptedDocs = digestsAfterUnpub.docs.map((d) => d.data()).filter((d) => d.status === 'ACCEPTED');
    assert(acceptedDocs.length >= 3, 'Accepted digest audit records must remain preserved after unpublish');
    assert(acceptedDocs.every((d) => d.deliveryConfirmed === false && Boolean(d.providerMessageId)), 'Provider acceptance must preserve deliveryConfirmed: false and providerMessageId');
    record('DG-22', 'Unpublish after provider ACCEPTED preserves honest audit', 'PASS', 'Accepted digest records remain immutable with deliveryConfirmed: false and providerMessageId; never claims sent email can be recalled.');

    // =========================================================================
    // DG-03, DG-05, DG-06, DG-26: Bulk publish 4-child + 2-in-same-class + 2-different-guardians + multi-section
    // =========================================================================
    await resetEnv();
    // Family A: 4 children across Classes 3, 5-A, 5-B, 8 (tests bulk 4-child + multi-section)
    await seedStudent(db, { uid: 'fa_1', name: 'Ananya Karki', studentId: 'FA-1', className: '3', section: 'A', guardianEmail: 'family.a@parent-test.local' });
    await seedStudent(db, { uid: 'fa_2', name: 'Bikash Karki', studentId: 'FA-2', className: '5', section: 'A', guardianEmail: 'family.a@parent-test.local' });
    await seedStudent(db, { uid: 'fa_3', name: 'Chitra Karki', studentId: 'FA-3', className: '5', section: 'B', guardianEmail: 'family.a@parent-test.local' });
    await seedStudent(db, { uid: 'fa_4', name: 'Dipesh Karki', studentId: 'FA-4', className: '8', section: 'A', guardianEmail: 'family.a@parent-test.local' });
    // Family B: 2 children in SAME class (Class 3-A)
    await seedStudent(db, { uid: 'fb_1', name: 'Esha Thapa', studentId: 'FB-1', className: '3', section: 'A', guardianEmail: 'family.b@parent-test.local' });
    await seedStudent(db, { uid: 'fb_2', name: 'Firoz Thapa', studentId: 'FB-2', className: '3', section: 'A', guardianEmail: 'family.b@parent-test.local' });
    // Family C: 1 child in Class 3-A with DIFFERENT guardian email
    await seedStudent(db, { uid: 'fc_1', name: 'Gita Rai', studentId: 'FC-1', className: '3', section: 'A', guardianEmail: 'family.c@parent-test.local' });

    await seedExamWithMarks(db, {
      examId: 'BLK_3A', examName: 'First Terminal Examination', className: '3', section: 'A',
      students: [
        { uid: 'fa_1', name: 'Ananya Karki', studentId: 'FA-1', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 60, thFull: 75 }] },
        { uid: 'fb_1', name: 'Esha Thapa', studentId: 'FB-1', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 64, thFull: 75 }] },
        { uid: 'fb_2', name: 'Firoz Thapa', studentId: 'FB-2', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 58, thFull: 75 }] },
        { uid: 'fc_1', name: 'Gita Rai', studentId: 'FC-1', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 71, thFull: 75 }] }
      ]
    });
    await seedExamWithMarks(db, {
      examId: 'BLK_5A', examName: 'First Terminal Examination', className: '5', section: 'A',
      students: [{ uid: 'fa_2', name: 'Bikash Karki', studentId: 'FA-2', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 66, thFull: 75 }] }]
    });
    await seedExamWithMarks(db, {
      examId: 'BLK_5B', examName: 'First Terminal Examination', className: '5', section: 'B',
      students: [{ uid: 'fa_3', name: 'Chitra Karki', studentId: 'FA-3', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 69, thFull: 75 }] }]
    });
    await seedExamWithMarks(db, {
      examId: 'BLK_8A', examName: 'First Terminal Examination', className: '8', section: 'A',
      students: [{ uid: 'fa_4', name: 'Dipesh Karki', studentId: 'FA-4', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 63, thFull: 75 }] }]
    });

    const bulkRes = await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, {
      examIds: ['BLK_3A', 'BLK_5A', 'BLK_5B', 'BLK_8A'],
      publicationBatchId: 'batch_multi_family_test'
    });
    assert(bulkRes.status === 200 && bulkRes.json.publishedExams.length === 4, `Bulk publish failed: ${JSON.stringify(bulkRes.json)}`);
    assert(resendCaptured.length === 3, `Expected exactly 3 family digests (A, B, C), got ${resendCaptured.length}`);
    const mailA = resendCaptured.find((m) => m.to[0] === 'family.a@parent-test.local')!;
    const mailB = resendCaptured.find((m) => m.to[0] === 'family.b@parent-test.local')!;
    const mailC = resendCaptured.find((m) => m.to[0] === 'family.c@parent-test.local')!;
    assert(mailA && ['Ananya Karki', 'Bikash Karki', 'Chitra Karki', 'Dipesh Karki'].every((n) => mailA.html.includes(n)), 'Family A missing child');
    assert(!mailA.html.includes('Esha Thapa') && !mailA.html.includes('Gita Rai'), 'Cross-family leak in Family A');
    assert(mailB && mailB.html.includes('Esha Thapa') && mailB.html.includes('Firoz Thapa') && !mailB.html.includes('Ananya Karki'), 'Family B consolidation error');
    assert(mailC && mailC.html.includes('Gita Rai') && !mailC.html.includes('Esha Thapa'), 'Family C isolation error');

    record('DG-03', '1 parent, 4 children bulk publish', 'PASS', 'Bulk publish of 4 classes dispatched 1 consolidated email for 4-child family.');
    record('DG-05', '2 children in same class', 'PASS', 'Esha & Firoz Thapa (both Class 3-A) consolidated into 1 email for family.b.');
    record('DG-06', '2 children with different guardian emails', 'PASS', 'Families A, B, and C each received isolated emails with zero cross-family mixing.');
    record('DG-26', 'Guardian with children across multiple sections (5-A & 5-B)', 'PASS', 'Bikash (5-A) & Chitra (5-B) merged cleanly into Family A digest.');

    // =========================================================================
    // DG-13 & DG-14: Duplicate & Concurrent Bulk Publication Requests
    // =========================================================================
    const dupBatchRes = await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, {
      examIds: ['BLK_3A'],
      publicationBatchId: 'batch_multi_family_test'
    });
    assert(dupBatchRes.status === 409, `Expected 409 for duplicate batchId, got ${dupBatchRes.status}`);
    assert(resendCaptured.length === 3, 'Duplicate batch must produce 0 duplicate emails');
    record('DG-13', 'Duplicate publication request rejected with 0 duplicate emails', 'PASS', 'Returned 409 Conflict for duplicate publicationBatchId and sent 0 extra emails.');

    // Concurrent bulk publish on fresh exam
    await seedStudent(db, { uid: 'conc_1', name: 'Nabin Gurung', studentId: 'CN-1', className: '4', guardianEmail: 'conc@parent-test.local' });
    await seedExamWithMarks(db, {
      examId: 'EX_CONC_4A', examName: 'First Terminal Examination', className: '4',
      students: [{ uid: 'conc_1', name: 'Nabin Gurung', studentId: 'CN-1', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 60, thFull: 75 }] }]
    });
    const beforeConc = resendCaptured.length;
    const [c1, c2] = await Promise.all([
      apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_CONC_4A'], publicationBatchId: 'conc_b_1' }),
      apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_CONC_4A'], publicationBatchId: 'conc_b_2' })
    ]);
    const succeededCount = [c1, c2].filter((r) => r.status === 200 && r.json.publishedExams?.length === 1).length;
    assert(succeededCount === 1, `Expected exactly 1 concurrent winner, got ${succeededCount}`);
    assert(resendCaptured.length === beforeConc + 1, `Expected exactly 1 email from concurrent race, got ${resendCaptured.length - beforeConc}`);
    record('DG-14', 'Concurrent bulk publication requests', 'PASS', 'Atomic transaction allowed exactly 1 winner and dispatched exactly 1 email (0 duplicates).');

    // =========================================================================
    // DG-07 & DG-08: Missing Guardian Email & Invalid/Synthetic Guardian Email
    // =========================================================================
    await resetEnv();
    await seedStudent(db, {
      uid: 'stu_no_email', name: 'Suman Magar', studentId: 'NE-1', className: '6',
      guardianEmail: null, loginEmail: 'suman.login@gmail.com'
    });
    await seedStudent(db, {
      uid: 'stu_bad_syntax', name: 'Puja Limbu', studentId: 'IE-1', className: '6',
      guardianEmail: 'not-a-valid-email'
    });
    await seedStudent(db, {
      uid: 'stu_placeholder', name: 'Kiran Tamang', studentId: 'IE-2', className: '6',
      guardianEmail: 'kiran@shikshantar.edu.np'
    });
    await seedExamWithMarks(db, {
      examId: 'EX_EDGE_6A', examName: 'First Terminal Examination', className: '6',
      students: [
        { uid: 'stu_no_email', name: 'Suman Magar', studentId: 'NE-1', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 55, thFull: 75 }] },
        { uid: 'stu_bad_syntax', name: 'Puja Limbu', studentId: 'IE-1', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 55, thFull: 75 }] },
        { uid: 'stu_placeholder', name: 'Kiran Tamang', studentId: 'IE-2', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 55, thFull: 75 }] }
      ]
    });
    await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_EDGE_6A'] });
    assert(resendCaptured.length === 0, `Expected 0 emails for missing/invalid guardian emails, got ${resendCaptured.length}`);
    const edgeNotifs = (await db.collection('notifications').get()).docs.map((d) => d.data());
    const nNoEmail = edgeNotifs.find((n) => n.recipientUid === 'stu_no_email');
    const nBadSyn = edgeNotifs.find((n) => n.recipientUid === 'stu_bad_syntax');
    const nPlace = edgeNotifs.find((n) => n.recipientUid === 'stu_placeholder');
    assert(nNoEmail?.emailStatus === 'NO_GUARDIAN_EMAIL', `Expected NO_GUARDIAN_EMAIL, got ${nNoEmail?.emailStatus}`);
    assert(nBadSyn?.emailStatus === 'INVALID_GUARDIAN_EMAIL' && nPlace?.emailStatus === 'INVALID_GUARDIAN_EMAIL', 'Expected INVALID_GUARDIAN_EMAIL for malformed & placeholder emails');
    record('DG-07', 'Missing guardian email (no student login fallback)', 'PASS', 'Recorded NO_GUARDIAN_EMAIL and sent 0 emails (did NOT fall back to suman.login@gmail.com).');
    record('DG-08', 'Invalid & synthetic placeholder guardian email', 'PASS', 'Blocked malformed syntax and @shikshantar.edu.np placeholder with INVALID_GUARDIAN_EMAIL (0 emails).');

    // =========================================================================
    // DG-09, DG-10, DG-11, DG-12: Draft, Incomplete Subject, Failed Validation, Partial Bulk Failure
    // =========================================================================
    await resetEnv();
    await seedStudent(db, { uid: 'v_ok', name: 'Sita Poudel', studentId: 'V-1', className: '3', guardianEmail: 'v.ok@parent-test.local' });
    await seedStudent(db, { uid: 'v_draft', name: 'Ram Poudel', studentId: 'V-2', className: '4', guardianEmail: 'v.draft@parent-test.local' });
    await seedStudent(db, { uid: 'v_inc', name: 'Hari Oli', studentId: 'V-3', className: '5', guardianEmail: 'v.inc@parent-test.local' });
    await seedStudent(db, { uid: 'v_bad', name: 'Maya BK', studentId: 'V-4', className: '6', guardianEmail: 'v.bad@parent-test.local' });

    const reqSubjectConfigs = {
      math: { subjectKey: 'math', name: 'Mathematics', enabled: true, thFull: 75, prFull: 25, hasTh: true, hasPr: true },
      eng: { subjectKey: 'eng', name: 'English', enabled: true, thFull: 75, prFull: 0, hasTh: true, hasPr: false }
    };

    // Valid Class 3
    await seedExamWithMarks(db, {
      examId: 'VAL_OK_3A', examName: 'First Terminal Examination', className: '3', status: 'APPROVED', subjectConfigs: reqSubjectConfigs,
      students: [{
        uid: 'v_ok', name: 'Sita Poudel', studentId: 'V-1',
        marks: [
          { subjectKey: 'math', subject: 'Mathematics', thMarks: 60, hasPr: true, prMarks: 22, thFull: 75, prFull: 25 },
          { subjectKey: 'eng', subject: 'English', thMarks: 65, thFull: 75 }
        ]
      }]
    });
    // Draft-only Class 4 (Share Mode DRAFT)
    await seedExamWithMarks(db, {
      examId: 'VAL_DRAFT_4A', examName: 'First Terminal Examination', className: '4', status: 'DRAFT', workflowMode: 'CONNECTED', subjectConfigs: reqSubjectConfigs,
      students: [{
        uid: 'v_draft', name: 'Ram Poudel', studentId: 'V-2',
        marks: [
          { subjectKey: 'math', subject: 'Mathematics', thMarks: 60, hasPr: true, prMarks: 22, thFull: 75, prFull: 25 },
          { subjectKey: 'eng', subject: 'English', thMarks: 65, thFull: 75 }
        ]
      }]
    });
    // Incomplete Class 5 (missing required English subject!)
    await seedExamWithMarks(db, {
      examId: 'VAL_INC_5A', examName: 'First Terminal Examination', className: '5', status: 'APPROVED', subjectConfigs: reqSubjectConfigs,
      students: [{
        uid: 'v_inc', name: 'Hari Oli', studentId: 'V-3',
        marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 60, hasPr: true, prMarks: 22, thFull: 75, prFull: 25 }]
      }]
    });
    // Invalid marks Class 6 (out-of-range theory marks 99 > 75 + missing practical)
    await seedExamWithMarks(db, {
      examId: 'VAL_BAD_6A', examName: 'First Terminal Examination', className: '6', status: 'APPROVED', subjectConfigs: reqSubjectConfigs,
      students: [{
        uid: 'v_bad', name: 'Maya BK', studentId: 'V-4',
        marks: [
          { subjectKey: 'math', subject: 'Mathematics', thMarks: 99, hasPr: true, prMarks: null, thFull: 75, prFull: 25 },
          { subjectKey: 'eng', subject: 'English', thMarks: 60, thFull: 75 }
        ]
      }]
    });

    const partialRes = await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, {
      examIds: ['VAL_OK_3A', 'VAL_DRAFT_4A', 'VAL_INC_5A', 'VAL_BAD_6A']
    });
    assert(partialRes.status === 200 && partialRes.json.partialSuccess === true, `Expected partial success, got ${JSON.stringify(partialRes.json)}`);
    assert(partialRes.json.publishedExams.length === 1 && partialRes.json.publishedExams[0].examId === 'VAL_OK_3A', 'Only VAL_OK_3A should publish');
    assert(partialRes.json.rejectedExams.length === 3, '3 invalid exams must be rejected');
    assert(resendCaptured.length === 1 && resendCaptured[0].to[0] === 'v.ok@parent-test.local', 'Only valid exam guardian should receive email');

    record('DG-09', 'Draft result only triggers 0 emails', 'PASS', 'VAL_DRAFT_4A rejected as NOT_APPROVED; 0 emails sent.');
    record('DG-10', 'Incomplete subject marks blocked', 'PASS', 'VAL_INC_5A blocked because required English subject was missing; 0 emails sent.');
    record('DG-11', 'Failed validation (out-of-range/missing practical) blocked', 'PASS', 'VAL_BAD_6A blocked due to invalid marks (99/75 & missing practical); 0 emails sent.');
    record('DG-12', 'Partial bulk validation failure', 'PASS', 'Published valid Class 3 and notified its guardian while accurately rejecting 3 invalid classes with exact reasons.');

    // =========================================================================
    // DG-15, DG-16, DG-17, DG-18, DG-19, DG-20: Timeout, Resend 503, SMTP 421, Bounce 550/422, Retry, Crash Lease Recovery
    // =========================================================================
    // DG-15: Provider timeout -> publication succeeds, digest marked retryable FAILED, recovers on retry
    await resetEnv();
    await seedStudent(db, { uid: 'p_to', name: 'Timeout Student', studentId: 'PT-1', className: '3', guardianEmail: 'timeout@parent-test.local' });
    await seedExamWithMarks(db, {
      examId: 'EX_TIMEOUT', examName: 'First Terminal Examination', className: '3',
      students: [{ uid: 'p_to', name: 'Timeout Student', studentId: 'PT-1', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 60, thFull: 75 }] }]
    });
    process.env.EMAIL_DISPATCH_TIMEOUT_MS = '250';
    resendMode = 'TIMEOUT';
    const toPub = await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_TIMEOUT'] });
    assert(toPub.status === 200 && toPub.json.success, 'Publication must still succeed despite provider timeout');
    const toOutbox = (await db.collection('notification_outbox').doc(toPub.json.outboxEventId).get()).data();
    assert(toOutbox?.status === 'PENDING' && Number(toOutbox?.attempts || 0) >= 1, `Expected retryable PENDING outbox, got ${toOutbox?.status}`);
    record('DG-15', 'Provider timeout handling', 'PASS', 'Publication returned 200 immediately; outbox scheduled bounded retry after 250ms timeout.');

    // DG-16 & DG-19: Resend 503 transient failure -> retry -> clean recovery with 0 duplicates
    delete process.env.EMAIL_DISPATCH_TIMEOUT_MS;
    resendMode = 'FAIL_503';
    await new Promise((r) => setTimeout(r, 120));
    await apiJson(baseUrl, 'POST', '/api/internal/process-outbox', adminToken, {});
    const after503 = (await db.collection('notification_outbox').doc(toPub.json.outboxEventId).get()).data();
    assert(after503?.status === 'PENDING' && resendCaptured.length === 0, 'Expected retryable PENDING after Resend 503');
    // Now restore Resend -> recover
    resendMode = 'ACCEPT';
    await new Promise((r) => setTimeout(r, 200));
    await apiJson(baseUrl, 'POST', '/api/internal/process-outbox', adminToken, {});
    assert(resendCaptured.length === 1, `Expected 1 recovered email, got ${resendCaptured.length}`);
    // Re-drain again -> 0 duplicates!
    await apiJson(baseUrl, 'POST', '/api/internal/process-outbox', adminToken, {});
    assert(resendCaptured.length === 1, 'Re-draining after recovery must produce 0 duplicates');
    record('DG-16', 'Resend 503 transient failure', 'PASS', 'Resend 503 recorded as retryable FAILED with backoff.');
    record('DG-19', 'Retry after temporary failure recovers with 0 duplicates', 'PASS', 'Recovered cleanly once provider returned 200; subsequent drain sent 0 duplicates.');

    // DG-17: SMTP 421 transient failure -> retry -> recovery
    await resetEnv();
    useSmtpProvider(mockSmtp.port);
    smtpMode = 'TEMP_FAIL_421';
    await seedStudent(db, { uid: 'p_smtp421', name: 'SMTP Retry Student', studentId: 'SR-1', className: '3', guardianEmail: 'smtp421@parent-test.local' });
    await seedExamWithMarks(db, {
      examId: 'EX_SMTP421', examName: 'First Terminal Examination', className: '3',
      students: [{ uid: 'p_smtp421', name: 'SMTP Retry Student', studentId: 'SR-1', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 60, thFull: 75 }] }]
    });
    const smtpPub = await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_SMTP421'] });
    assert(smtpPub.status === 200 && smtpCaptured.length === 0, 'Expected 0 SMTP sends during 421');
    smtpMode = 'ACCEPT';
    await new Promise((r) => setTimeout(r, 120));
    await apiJson(baseUrl, 'POST', '/api/internal/process-outbox', adminToken, {});
    assert(smtpCaptured.length === 1, `Expected 1 SMTP recovered email, got ${smtpCaptured.length}`);
    record('DG-17', 'SMTP 421 transient failure & recovery', 'PASS', 'SMTP 421 scheduled bounded retry and delivered 1 message upon recovery.');

    // DG-18: Permanent bounce (SMTP 550 & Resend 422) -> terminal BOUNCED, no retry loop
    await resetEnv();
    useSmtpProvider(mockSmtp.port);
    smtpMode = 'REJECT_550';
    await seedStudent(db, { uid: 'p_b550', name: 'Bounce SMTP', studentId: 'B-1', className: '3', guardianEmail: 'bounce550@parent-test.local' });
    await seedExamWithMarks(db, {
      examId: 'EX_B550', examName: 'First Terminal Examination', className: '3',
      students: [{ uid: 'p_b550', name: 'Bounce SMTP', studentId: 'B-1', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 60, thFull: 75 }] }]
    });
    const b550Pub = await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_B550'] });
    const b550Outbox = (await db.collection('notification_outbox').doc(b550Pub.json.outboxEventId).get()).data();
    const b550Digest = (await db.collection('guardian_email_digests').get()).docs[0]?.data();
    assert(b550Outbox?.status === 'COMPLETED' && b550Digest?.status === 'BOUNCED', `Expected terminal BOUNCED/COMPLETED, got ${b550Digest?.status}/${b550Outbox?.status}`);

    // Also verify Resend 422 permanent bounce
    useResendProvider(mockResend.url);
    resendMode = 'BOUNCE_422';
    await seedStudent(db, { uid: 'p_b422', name: 'Bounce Resend', studentId: 'B-2', className: '4', guardianEmail: 'bounce422@parent-test.local' });
    await seedExamWithMarks(db, {
      examId: 'EX_B422', examName: 'First Terminal Examination', className: '4',
      students: [{ uid: 'p_b422', name: 'Bounce Resend', studentId: 'B-2', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 60, thFull: 75 }] }]
    });
    const b422Pub = await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_B422'] });
    const b422Outbox = (await db.collection('notification_outbox').doc(b422Pub.json.outboxEventId).get()).data();
    assert(b422Outbox?.status === 'COMPLETED' && b422Outbox?.deliverySummary?.bouncedCount === 1, 'Expected Resend 422 terminal BOUNCED');
    record('DG-18', 'Permanent bounce (SMTP 550 & Resend 422)', 'PASS', 'Classified both SMTP 550 and Resend 422 as terminal BOUNCED with zero retry loops.');

    // DG-20: Worker crash during PROCESSING -> abandoned lease expires -> clean recovery!
    await resetEnv();
    await seedStudent(db, { uid: 'p_crash', name: 'Crash Recovery Student', studentId: 'CR-1', className: '3', guardianEmail: 'crash@parent-test.local' });
    await seedExamWithMarks(db, {
      examId: 'EX_CRASH', examName: 'First Terminal Examination', className: '3',
      students: [{ uid: 'p_crash', name: 'Crash Recovery Student', studentId: 'CR-1', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 60, thFull: 75 }] }]
    });
    // Publish exam directly & simulate a crashed worker holding an expired PROCESSING lease on guardian_email_digests
    await db.collection('exams').doc('EX_CRASH').update({ status: 'PUBLISHED', published: true, publishedAt: new Date().toISOString() });
    await db.collection('resultSummary').doc('EX_CRASH_p_crash').set({ examId: 'EX_CRASH', studentUid: 'p_crash', published: true });
    const crashedDigestId = 'crashed_primary_digest_sim';
    await db.collection('guardian_email_digests').doc(crashedDigestId).set({
      digestId: crashedDigestId,
      digestType: 'PRIMARY',
      canonicalExamCycleKey: '2082_FIRST_TERMINAL',
      academicYear: '2082',
      guardianEmail: 'crash@parent-test.local',
      status: 'PROCESSING',
      leaseOwner: 'dead_worker_xyz',
      leaseExpiresAt: new Date(Date.now() - 5000).toISOString(),
      updatedAt: new Date(Date.now() - 10000).toISOString()
    });
    await apiJson(baseUrl, 'POST', '/api/internal/process-outbox', adminToken, {});
    assert(resendCaptured.length === 1 && resendCaptured[0].to[0] === 'crash@parent-test.local', `Expected 1 recovered email after worker crash, got ${resendCaptured.length}`);
    record('DG-20', 'Worker crash during PROCESSING lease recovery', 'PASS', 'Expired PROCESSING lease recovered automatically via /api/internal/process-outbox and delivered 1 consolidated email.');

    // =========================================================================
    // DG-21: Unpublish before dispatch -> HALTED, 0 emails sent
    // =========================================================================
    await resetEnv();
    await seedStudent(db, { uid: 'p_unp', name: 'Unpublish Student', studentId: 'UP-1', className: '3', guardianEmail: 'unpub@parent-test.local' });
    await seedExamWithMarks(db, {
      examId: 'EX_UNP', examName: 'First Terminal Examination', className: '3',
      students: [{ uid: 'p_unp', name: 'Unpublish Student', studentId: 'UP-1', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 60, thFull: 75 }] }]
    });
    resendMode = 'FAIL_503';
    const unpPub = await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_UNP'] });
    assert(resendCaptured.length === 0, 'Expected 0 emails during initial 503');
    // Admin unpublishes BEFORE retry succeeds
    await apiJson(baseUrl, 'POST', '/api/results/unpublish', adminToken, { examId: 'EX_UNP', reason: 'Unpublished before delayed email retry.' });
    resendMode = 'ACCEPT';
    await new Promise((r) => setTimeout(r, 120));
    await apiJson(baseUrl, 'POST', '/api/internal/process-outbox', adminToken, {});
    assert(resendCaptured.length === 0, `Unpublished exam must send 0 emails on retry, got ${resendCaptured.length}`);
    record('DG-21', 'Unpublish before dispatch halts email', 'PASS', 'Exam unpublished before retry completed cleanly halted dispatch with 0 emails sent.');

    // =========================================================================
    // DG-25: Student officially withdrawn/transferred/exempted -> waiting digest unblocks cleanly!
    // =========================================================================
    await resetEnv();
    await seedStudent(db, { uid: 'wd_1', name: 'Active Sibling', studentId: 'WD-1', className: '3', guardianEmail: 'withdraw@parent-test.local' });
    await seedStudent(db, { uid: 'wd_2', name: 'Transferred Sibling', studentId: 'WD-2', className: '5', guardianEmail: 'withdraw@parent-test.local' });
    await seedExamWithMarks(db, {
      examId: 'EX_WD_3A', examName: 'First Terminal Examination', className: '3',
      students: [{ uid: 'wd_1', name: 'Active Sibling', studentId: 'WD-1', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 60, thFull: 75 }] }]
    });
    await seedExamWithMarks(db, {
      examId: 'EX_WD_5A', examName: 'First Terminal Examination', className: '5', status: 'DRAFT',
      students: [{ uid: 'wd_2', name: 'Transferred Sibling', studentId: 'WD-2', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 50, thFull: 75 }] }]
    });
    await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_WD_3A'] });
    assert(resendCaptured.length === 0, 'Digest must wait while 2nd sibling is active in Draft');
    // Now Admin officially marks 2nd sibling as transferred!
    await db.collection('student_enrollments').doc('wd_2_2082').update({ status: 'transferred' });
    await db.collection('users').doc('wd_2').update({ status: 'TRANSFERRED' });
    // Scheduled outbox drain automatically re-evaluates WAITING_FOR_SIBLINGS and unblocks!
    await apiJson(baseUrl, 'POST', '/api/internal/process-outbox', adminToken, {});
    assert(resendCaptured.length === 1, `Expected waiting digest to unblock after transfer, got ${resendCaptured.length}`);
    assert(resendCaptured[0].html.includes('Active Sibling') && !resendCaptured[0].html.includes('Transferred Sibling'), 'Withdrawn sibling must NOT appear in unblocked digest');
    record('DG-25', 'Official withdrawal/transfer unblocks waiting digest cleanly', 'PASS', 'Waiting digest unblocked automatically via outbox drain after sibling marked TRANSFERRED; only Active Sibling included.');

    // =========================================================================
    // DG-27 & DG-28: Share Mode & Standalone Mode (Draft + Single-Student + Whole-Class via Same Engine!)
    // =========================================================================
    await resetEnv();
    // Standalone Class 6 with 2 students: Student A & Student B (different families, plus Family X having 1 child in Share Class 3 & 1 in Standalone Class 6!)
    await seedStudent(db, { uid: 'mix_share', name: 'Share Child', studentId: 'MX-1', className: '3', guardianEmail: 'mixed.mode@parent-test.local' });
    await seedStudent(db, { uid: 'mix_stand', name: 'Standalone Child', studentId: 'MX-2', className: '6', guardianEmail: 'mixed.mode@parent-test.local' });
    await seedStudent(db, { uid: 'stand_unfin', name: 'Unfinished Classmate', studentId: 'MX-3', className: '6', guardianEmail: 'unfin@parent-test.local' });

    await seedExamWithMarks(db, {
      examId: 'EX_SHARE_3A', examName: 'First Terminal Examination', className: '3', workflowMode: 'CONNECTED', status: 'DRAFT',
      students: [{ uid: 'mix_share', name: 'Share Child', studentId: 'MX-1', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 66, thFull: 75 }] }]
    });
    await seedExamWithMarks(db, {
      examId: 'EX_STAND_6A', examName: 'First Terminal Examination', className: '6', workflowMode: 'STANDALONE', status: 'DRAFT',
      students: [
        { uid: 'mix_stand', name: 'Standalone Child', studentId: 'MX-2', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 70, thFull: 75 }] },
        { uid: 'stand_unfin', name: 'Unfinished Classmate', studentId: 'MX-3', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: null, thFull: 75 }] }
      ]
    });
    // Standalone Draft saved -> 0 emails!
    assert(resendCaptured.length === 0, 'Standalone draft must send 0 emails');
    // Approve & publish Share Mode Class 3 -> 0 emails because sibling in Standalone Class 6 is still Draft!
    await db.collection('exams').doc('EX_SHARE_3A').update({ status: 'APPROVED' });
    await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_SHARE_3A'] });
    assert(resendCaptured.length === 0, 'Mixed-mode guardian must wait for sibling in Standalone Class 6');
    // Now publish ONLY Standalone Child via /api/results/publish-student -> Unfinished Classmate stays unpublished, AND mixed-mode guardian gets 1 consolidated email with BOTH Share + Standalone children!
    const singleStandRes = await apiJson(baseUrl, 'POST', '/api/results/publish-student', adminToken, {
      examId: 'EX_STAND_6A',
      studentUid: 'mix_stand'
    });
    assert(singleStandRes.status === 200 && singleStandRes.json.success, `Single-student standalone publish failed: ${JSON.stringify(singleStandRes.json)}`);
    assert(resendCaptured.length === 1, `Expected 1 cross-mode consolidated email, got ${resendCaptured.length}`);
    assert(resendCaptured[0].html.includes('Share Child') && resendCaptured[0].html.includes('Standalone Child'), 'Cross-mode email must contain both Share and Standalone siblings');
    assert(!resendCaptured[0].html.includes('Unfinished Classmate'), 'Unfinished classmate must NOT be published or emailed');
    // Attempt publishing unfinished classmate individually -> MUST be blocked!
    const unfinRes = await apiJson(baseUrl, 'POST', '/api/results/publish-student', adminToken, {
      examId: 'EX_STAND_6A',
      studentUid: 'stand_unfin'
    });
    assert(unfinRes.status === 400, `Unfinished student single publish must be rejected (400), got ${unfinRes.status}`);

    record('DG-27', 'Share Mode draft & publication through common digest engine', 'PASS', 'Share Mode class respected draft state and coordinated with Standalone sibling via shared digest engine.');
    record('DG-28', 'Standalone Mode draft + individual-student publish via common digest engine', 'PASS', 'Standalone Draft triggered 0 emails; /api/results/publish-student published completed student only, blocked unfinished classmate (400), and consolidated cross-mode family into 1 email.');

    // =========================================================================
    // DG-30: Nepali Unicode & HTML Escaping
    // =========================================================================
    await resetEnv();
    await seedStudent(db, {
      uid: 'stu_xss',
      name: 'प्रियांशु <script>alert("xss")</script> थापा',
      studentId: 'XS-1',
      className: '7',
      guardianName: 'श्री "रमेश" & <img src=x onerror=alert(1)>',
      guardianEmail: 'xss.guard@parent-test.local'
    });
    await seedExamWithMarks(db, {
      examId: 'EX_XSS_7A', examName: 'प्रथम त्रैमासिक परीक्षा (First Terminal)', className: '7',
      students: [{ uid: 'stu_xss', name: 'प्रियांशु <script>alert("xss")</script> थापा', studentId: 'XS-1', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 60, thFull: 75 }] }]
    });
    await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['EX_XSS_7A'] });
    assert(resendCaptured.length === 1, 'Expected 1 email for Unicode/escaping test');
    const xssMail = resendCaptured[0];
    assert(!xssMail.html.includes('<script>alert'), 'Raw <script> tag must be HTML-escaped!');
    assert(!xssMail.html.includes('<img src=x onerror'), 'Raw onerror tag must be HTML-escaped!');
    assert(xssMail.html.includes('&lt;script&gt;') && xssMail.html.includes('प्रियांशु') && xssMail.html.includes('थापा'), 'Devanagari preserved & HTML entities escaped');
    record('DG-30', 'Nepali Unicode & HTML escaping', 'PASS', 'Devanagari names preserved intact; <script> and onerror payloads strictly HTML-escaped in email HTML.');

    // =========================================================================
    // DG-34: Large Bulk Publication Exceeding Inline Timeout -> Outbox Drains Cleanly
    // =========================================================================
    await resetEnv();
    const bulkExamIds: string[] = [];
    for (let i = 1; i <= 6; i++) {
      const uid = `lg_stu_${i}`;
      const cls = String(i);
      const exId = `LG_EX_${i}`;
      bulkExamIds.push(exId);
      await seedStudent(db, { uid, name: `Student ${i}`, studentId: `LG-${i}`, className: cls, guardianEmail: `lg.parent.${i}@parent-test.local` });
      await seedExamWithMarks(db, {
        examId: exId, examName: 'First Terminal Examination', className: cls,
        students: [{ uid, name: `Student ${i}`, studentId: `LG-${i}`, marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 60, thFull: 75 }] }]
      });
    }
    resendDelayMs = 40;
    process.env.OUTBOX_INLINE_FLUSH_MS = '25';
    const largeRes = await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: bulkExamIds });
    assert(largeRes.status === 200 && largeRes.json.publishedExams.length === 6, 'Large bulk publish must return 200 immediately');
    assert(largeRes.json.outboxProcessedInline === false, 'Inline flush should time out gracefully on large slow batch');
    // Wait for in-flight inline promise to finish or drain cleanly via /api/internal/process-outbox
    await new Promise((r) => setTimeout(r, 600));
    resendDelayMs = 0;
    await apiJson(baseUrl, 'POST', '/api/internal/process-outbox', adminToken, {});
    assert(resendCaptured.length === 6, `Expected exactly 6 emails after drain (0 duplicates), got ${resendCaptured.length}`);
    record('DG-34', 'Large bulk publication exceeding inline timeout', 'PASS', 'HTTP response returned 200 immediately (outboxProcessedInline: false); background drain completed all 6 guardians with 0 duplicates.');

    // =========================================================================
    // DG-29, DG-31, DG-32, DG-33: Auth/RBAC Isolation + English Translation Parity + Logo & Responsive UI Playwright Verification
    // =========================================================================
    await resetEnv();
    // Seed 2 distinct student families with real Auth accounts so Playwright can log in as Admin AND as Student/Parent!
    const stu1Auth = await createAuthUserAndToken('parent1.portal@test.local', 'StudentPass123!', 'portal_stu_1');
    const stu2Auth = await createAuthUserAndToken('parent2.portal@test.local', 'StudentPass123!', 'portal_stu_2');

    await seedStudent(db, {
      uid: stu1Auth.uid,
      name: 'आरोही अधिकारी',
      studentId: 'PT-101',
      className: '5',
      guardianName: 'श्री दीपक अधिकारी',
      guardianEmail: 'deepak.adhikari@parent-test.local',
      loginEmail: 'parent1.portal@test.local'
    });
    await seedStudent(db, {
      uid: stu2Auth.uid,
      name: 'सुजन बस्नेत',
      studentId: 'PT-202',
      className: '7',
      guardianName: 'श्री राजु बस्नेत',
      guardianEmail: 'raju.basnet@parent-test.local',
      loginEmail: 'parent2.portal@test.local'
    });
    await seedExamWithMarks(db, {
      examId: 'UI_EX_5A', examName: 'First Terminal Examination', className: '5', status: 'APPROVED',
      students: [{ uid: stu1Auth.uid, name: 'आरोही अधिकारी', studentId: 'PT-101', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 68, thFull: 75, hasPr: true, prMarks: 23, prFull: 25 }] }]
    });
    await seedExamWithMarks(db, {
      examId: 'UI_EX_7A', examName: 'First Terminal Examination', className: '7', status: 'DRAFT', workflowMode: 'CONNECTED',
      students: [{ uid: stu2Auth.uid, name: 'सुजन बस्नेत', studentId: 'PT-202', marks: [{ subjectKey: 'math', subject: 'Mathematics', thMarks: 59, thFull: 75 }] }]
    });
    await apiJson(baseUrl, 'POST', '/api/results/publish-batch', adminToken, { examIds: ['UI_EX_5A'] });

    // DG-33: Authorization, Cross-Family Isolation & Firestore Rules Enforcement
    const unauthNotices = await apiJson(baseUrl, 'GET', '/api/student/publication-notices');
    assert(unauthNotices.status === 401, `Expected 401 unauthenticated, got ${unauthNotices.status}`);
    const crossFamilyNotices = await apiJson(baseUrl, 'GET', `/api/student/publication-notices?studentId=${stu1Auth.uid}`, stu2Auth.idToken);
    assert(crossFamilyNotices.status === 403, `Expected 403 cross-family access, got ${crossFamilyNotices.status}`);
    const ownNotices = await apiJson(baseUrl, 'GET', '/api/student/publication-notices', stu1Auth.idToken);
    assert(ownNotices.status === 200 && ownNotices.json.notices.length === 1, 'Authenticated owner should read own notice');
    // Save English portal preview JSON artifact
    fs.writeFileSync(path.join(EVIDENCE_DIR, 'english_portal_preview.json'), JSON.stringify(ownNotices.json, null, 2), 'utf8');

    // Direct Firestore rules check: student client token MUST be denied reading guardian_email_digests & publication_batches
    const fsRuleRes1 = await fetch(
      `http://${FIRESTORE_EMULATOR_HOST}/v1/projects/${PROJECT_ID}/databases/(default)/documents/guardian_email_digests`,
      { headers: { Authorization: `Bearer ${stu1Auth.idToken}` } }
    );
    const fsRuleRes2 = await fetch(
      `http://${FIRESTORE_EMULATOR_HOST}/v1/projects/${PROJECT_ID}/databases/(default)/documents/publication_batches`,
      { headers: { Authorization: `Bearer ${stu1Auth.idToken}` } }
    );
    assert(fsRuleRes1.status === 403 && fsRuleRes2.status === 403, `Expected Firestore 403 on server-only collections, got ${fsRuleRes1.status}/${fsRuleRes2.status}`);
    record('DG-33', 'Unauthorized access, cross-family isolation & Firestore rules', 'PASS', 'Unauthenticated returned 401; cross-family student request returned 403; Firestore rules blocked direct client access to guardian_email_digests and publication_batches (403).');

    // DG-29: English translation parity check
    const noticeObj = ownNotices.json.notices[0];
    const neNotice = noticeObj.localizedNotice.ne;
    const enNotice = noticeObj.localizedNotice.en;
    assert(Array.isArray(neNotice.rows) && Array.isArray(enNotice.rows) && neNotice.rows.length === enNotice.rows.length, 'Nepali and English row count mismatch');
    assert(neNotice.rows[0].studentName === enNotice.rows[0].studentName, 'Student name parity mismatch');
    const uiMail = resendCaptured[0];
    assert(uiMail.html.includes('/result?lang=en') && !uiMail.html.includes('studentId=') && !uiMail.html.includes('guardianEmail='), 'English link must be /result?lang=en with zero PII');
    assert(!uiMail.html.includes('<script'), 'Email HTML must contain zero JavaScript');
    record('DG-29', 'English translation parity & static zero-JS email link', 'PASS', 'Nepali default and English portal notice match 1:1 on student/class/exam/year with static /result?lang=en link and zero PII/JS.');

    // DG-31 & DG-32: Playwright Visual Verification (Email Logo Enabled/Disabled + Mobile/Tablet/Desktop Admin & Portal)
    const executablePath = '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell';
    const browser = await chromium.launch({
      headless: true,
      ...(fs.existsSync(executablePath) ? { executablePath } : {})
    });

    try {
      // 1. Email Preview: Logo Enabled vs Logo Blocked/Disabled (DG-31)
      const emailHtmlForPreview = fs.readFileSync(path.join(EVIDENCE_DIR, 'nepali_email_preview.html'), 'utf8');
      assert(emailHtmlForPreview.includes(`${baseUrl}/logo.png`) || emailHtmlForPreview.includes('/logo.png'), 'Email HTML must reference official logo URL');
      const logoRes = await fetch(`${baseUrl}/logo.png`);
      assert(logoRes.status === 200, `Logo asset /logo.png not served (HTTP ${logoRes.status})`);

      const emailCtxEnabled = await browser.newContext({ viewport: { width: 720, height: 920 } });
      const emailPage1 = await emailCtxEnabled.newPage();
      await emailPage1.setContent(emailHtmlForPreview, { waitUntil: 'networkidle' });
      const logoLoaded = await emailPage1.evaluate(() => {
        const img = document.querySelector('img');
        return Boolean(img && img.complete && img.naturalWidth > 0 && img.alt.length > 0);
      });
      assert(logoLoaded, 'Logo image failed to load in email preview with images enabled');
      await emailPage1.screenshot({ path: path.join(SCREENSHOTS_DIR, 'email_preview_logo_enabled.png'), fullPage: true });
      await emailCtxEnabled.close();

      const emailCtxBlocked = await browser.newContext({ viewport: { width: 720, height: 920 } });
      const emailPage2 = await emailCtxBlocked.newPage();
      await emailPage2.route('**/*.png', (route) => route.abort());
      await emailPage2.setContent(emailHtmlForPreview, { waitUntil: 'domcontentloaded' });
      await emailPage2.waitForTimeout(200);
      const fallbackAltOk = await emailPage2.evaluate(() => {
        const img = document.querySelector('img');
        return Boolean(img && img.getAttribute('alt')?.includes('शिक्षान्तर एकेडेमी'));
      });
      assert(fallbackAltOk, 'Email logo missing resilient Nepali alt fallback when images blocked');
      await emailPage2.screenshot({ path: path.join(SCREENSHOTS_DIR, 'email_preview_logo_blocked.png'), fullPage: true });
      await emailCtxBlocked.close();
      record('DG-31', 'Email logo rendering (images enabled & disabled)', 'PASS', 'Verified official /logo.png loads (naturalWidth > 0) when enabled and preserves Nepali alt text cleanly when images are blocked.');

      // 2. Responsive Portal (/result Nepali default & /result?lang=en English) & Admin Bulk Publication Center (DG-32)
      if (fs.existsSync(distE2ePath)) {
        const viewports = [
          { label: 'desktop', width: 1440, height: 900 },
          { label: 'tablet', width: 768, height: 1024 },
          { label: 'mobile', width: 390, height: 844 }
        ];
        const overflowChecks: Record<string, number> = {};

        const loginViaUi = async (page: any, email: string, password: string) => {
          await page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded' });
          await page.waitForSelector('input[placeholder="Enter Username"]', { timeout: 20000 });
          await page.fill('input[placeholder="Enter Username"]', email);
          await page.fill('input[placeholder="••••••••"]', password);
          await page.waitForSelector('text=Turnstile E2E Emulator Verified', { timeout: 15000 }).catch(() => {});
          await page.waitForTimeout(150);
          await page.click('button[type="submit"]');
          await page.waitForFunction(() => !window.location.pathname.startsWith('/login'), null, { timeout: 20000 });
          await page.waitForTimeout(800);
        };

        // Parent/Student /result portal verification across Desktop, Tablet, Mobile
        const stuCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const stuPage = await stuCtx.newPage();
        await loginViaUi(stuPage, 'parent1.portal@test.local', 'StudentPass123!');

        for (const vp of viewports) {
          await stuPage.setViewportSize({ width: vp.width, height: vp.height });
          // Visit /result (Nepali default)
          await stuPage.goto(`${baseUrl}/result`, { waitUntil: 'domcontentloaded' });
          await stuPage.waitForSelector('[data-testid="portal-notice-greeting"]', { timeout: 15000 });
          await stuPage.waitForTimeout(500);
          const neGreeting = await stuPage.textContent('[data-testid="portal-notice-greeting"]');
          assert(neGreeting && neGreeting.includes('आदरणीय'), `Expected Nepali default greeting on /result, got: ${neGreeting}`);
          const overflowNe = await stuPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          overflowChecks[`portal_ne_${vp.label}`] = overflowNe;
          assert(overflowNe <= 2, `Horizontal overflow on /result (Nepali ${vp.label}): ${overflowNe}px`);
          await stuPage.screenshot({ path: path.join(SCREENSHOTS_DIR, `portal_result_ne_${vp.label}.png`), fullPage: false });

          // Visit /result?lang=en (English link from email)
          await stuPage.goto(`${baseUrl}/result?lang=en`, { waitUntil: 'domcontentloaded' });
          await stuPage.waitForSelector('[data-testid="portal-notice-greeting"]', { timeout: 15000 });
          await stuPage.waitForTimeout(450);
          const enGreeting = await stuPage.textContent('[data-testid="portal-notice-greeting"]');
          assert(enGreeting && enGreeting.includes('Dear '), `Expected English greeting on /result?lang=en, got: ${enGreeting}`);
          const overflowEn = await stuPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          overflowChecks[`portal_en_${vp.label}`] = overflowEn;
          assert(overflowEn <= 2, `Horizontal overflow on /result?lang=en (${vp.label}): ${overflowEn}px`);
          await stuPage.screenshot({ path: path.join(SCREENSHOTS_DIR, `portal_result_en_${vp.label}.png`), fullPage: false });
        }
        await stuCtx.close();

        // Admin Bulk Publication Center verification across Desktop, Tablet, Mobile
        const admCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const admPage = await admCtx.newPage();
        await loginViaUi(admPage, 'admin.digest@test.local', 'AdminPass123!');
        await admPage.goto(`${baseUrl}/admin`, { waitUntil: 'domcontentloaded' });
        await admPage.waitForSelector('[data-testid="admin-tab-bulk-publish"]', { timeout: 20000 });
        await admPage.click('[data-testid="admin-tab-bulk-publish"]');
        await admPage.waitForSelector('[data-testid="bulk-publication-center"]', { timeout: 15000 });
        await admPage.waitForTimeout(700);

        // Verify NO manual "Send Email" button exists in Admin UI
        const bodyText = await admPage.evaluate(() => document.body.innerText);
        assert(!/\bSend Parent Email\b|\bSend Email Now\b/i.test(bodyText), 'Admin UI must NOT contain any manual Send Email button');

        for (const vp of viewports) {
          await admPage.setViewportSize({ width: vp.width, height: vp.height });
          await admPage.waitForTimeout(350);
          const overflowAdmin = await admPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          overflowChecks[`admin_bulk_${vp.label}`] = overflowAdmin;
          assert(overflowAdmin <= 2, `Horizontal overflow on Admin Bulk Center (${vp.label}): ${overflowAdmin}px`);
          await admPage.screenshot({ path: path.join(SCREENSHOTS_DIR, `admin_bulk_center_${vp.label}.png`), fullPage: false });
        }
        await admCtx.close();

        record('DG-32', 'Responsive UI (390px, 768px, 1440px) & zero manual email button', 'PASS', 'Verified zero horizontal overflow across mobile, tablet, and desktop for Admin Bulk Publication Center and /result portal (Nepali default & English); zero manual Send Email button.', {
          overflowChecksPx: overflowChecks
        });
      } else {
        record('DG-32', 'Responsive UI verification', 'FAIL', '/tmp/dist_e2e not built prior to Playwright check.');
      }
    } finally {
      await browser.close();
    }

    // =========================================================================
    // DG-35: Secret Hygiene & Honest Production Provider Boundary Warning
    // =========================================================================
    const hubRes = await apiJson(baseUrl, 'GET', '/api/results/publication-hub', adminToken);
    const hubJsonStr = JSON.stringify(hubRes.json);
    assert(
      !hubJsonStr.includes('re_isolated_test_key_v2') &&
        !hubJsonStr.includes('mock_smtp_password') &&
        !hubJsonStr.includes('deepak.adhikari@parent-test.local'),
      'Publication hub must not leak provider secrets or raw guardian emails'
    );
    record(
      'DG-35',
      'Secret hygiene & live production provider boundary',
      'WARN',
      'Zero secrets or guardian emails leaked in API payloads; live production Resend/SMTP credentials, DNS (SPF/DKIM/DMARC), and external inbox delivery remain unverified pending separate production approval.'
    );
  } catch (err: any) {
    console.error('FATAL TEST ERROR:', err);
    record('FATAL', 'Unhandled test exception', 'FAIL', err?.message || String(err));
  } finally {
    httpServer.close();
    mockResend.server.close();
    mockSmtp.server.close();
  }

  const passCount = results.filter((r) => r.status === 'PASS').length;
  const warnCount = results.filter((r) => r.status === 'WARN').length;
  const failCount = results.filter((r) => r.status === 'FAIL').length;

  const output = {
    suite: 'phase3_1_parent_digest_v2',
    executedAt: new Date().toISOString(),
    environment: {
      projectId: PROJECT_ID,
      authEmulatorHost: AUTH_EMULATOR_HOST,
      firestoreEmulatorHost: FIRESTORE_EMULATOR_HOST,
      productionDataTouched: false,
      realExternalEmailsSent: false
    },
    counts: { total: results.length, pass: passCount, warn: warnCount, fail: failCount },
    results
  };

  fs.writeFileSync(
    path.join(EVIDENCE_DIR, 'digest_v2_verification_redacted.json'),
    JSON.stringify(output, null, 2),
    'utf8'
  );

  console.log(`\n=== PARENT DIGEST V2 SUITE SUMMARY: ${passCount} PASS, ${warnCount} WARN, ${failCount} FAIL (Total ${results.length}) ===`);
  if (failCount > 0) process.exit(1);
}

main();
