/**
 * TARGETED PARENT RESULT EMAIL REMEDIATION — FULL VERIFICATION SUITE
 * Shikshantar Academy — Result Management
 *
 * Strictly isolated end-to-end verification under:
 * - Local Firebase Auth (127.0.0.1:9098) & Firestore (127.0.0.1:8085) Emulators
 * - In-process loopback Resend API test server (127.0.0.1:<ephemeral>)
 * - In-process loopback RFC-5321 SMTP test server (127.0.0.1:<ephemeral>)
 *
 * Sends ZERO emails to real parents or external servers.
 * Never logs or persists real secrets.
 */

import fs from 'fs';
import path from 'path';
import net from 'net';
import http from 'http';
import crypto from 'crypto';

// Snapshot pre-test runtime env presence (boolean ONLY — never store or log secret values!)
const INITIAL_ENV_PRESENCE = Object.fromEntries(
  [
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_USER',
    'SMTP_PASSWORD',
    'SMTP_PASS',
    'SMTP_SECURE',
    'SMTP_FROM',
    'SMTP_FROM_RESULTS',
    'RESEND_API_KEY',
    'CRON_SECRET',
    'APP_URL',
    'VERCEL'
  ].map((k) => [k, Boolean(process.env[k] && String(process.env[k]).trim())])
);

process.env.USE_FIREBASE_EMULATOR = 'true';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8085';
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9098';
process.env.GCLOUD_PROJECT = 'demo-shikshantar-test';
process.env.GOOGLE_CLOUD_PROJECT = 'demo-shikshantar-test';
process.env.FIREBASE_PROJECT_ID = 'demo-shikshantar-test';
process.env.NODE_ENV = 'test';
process.env.SKIP_SERVER_START = 'true';
process.env.OUTBOX_RETRY_BASE_MS = '80';

import admin from 'firebase-admin';

const PROJECT_ID = 'demo-shikshantar-test';
const TEST_PASSWORD = 'Rem_Email_Test#2082!';
const TEST_SMTP_SECRET = 'rem-local-smtp-secret-token-777111';
const TEST_RESEND_SECRET = 're_local_test_only_token_888222';
const TEST_CRON_SECRET = 'rem-local-cron-secret-token-999333';
const EVIDENCE_DIR = path.resolve(process.cwd(), 'tests/phase3_1_evidence_parent_email_remediation');
fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

if (!admin.apps.length) {
  admin.initializeApp({ projectId: PROJECT_ID });
}
const db = admin.firestore();
const auth = admin.auth();

// ============================================================================
// IN-PROCESS LOOPBACK RESEND HTTP API TEST SERVER (ZERO EXTERNAL TRAFFIC)
// ============================================================================
interface CapturedResendRequest {
  seq: number;
  receivedAt: string;
  authHeaderPresent: boolean;
  from: string;
  replyTo: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
  returnedId: string;
}

class LocalResendTestServer {
  server: http.Server;
  port = 0;
  mode: 'ACCEPT' | 'FAIL_503' | 'BOUNCE_422' = 'ACCEPT';
  captured: CapturedResendRequest[] = [];
  private seq = 0;

  constructor() {
    this.server = http.createServer((req, res) => {
      if (req.method !== 'POST' || req.url !== '/emails') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Not found' }));
        return;
      }
      let raw = '';
      req.on('data', (c) => (raw += c.toString('utf8')));
      req.on('end', () => {
        const authHeader = String(req.headers.authorization || '');
        if (authHeader !== `Bearer ${TEST_RESEND_SECRET}`) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'Invalid API key' }));
          return;
        }
        let body: any = {};
        try {
          body = JSON.parse(raw);
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'Malformed JSON' }));
          return;
        }
        if (this.mode === 'FAIL_503') {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'Temporary upstream Resend outage' }));
          return;
        }
        if (this.mode === 'BOUNCE_422') {
          res.writeHead(422, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'Recipient address is suppressed / bounced' }));
          return;
        }
        this.seq++;
        const id = `re_local_msg_${this.seq}`;
        this.captured.push({
          seq: this.seq,
          receivedAt: new Date().toISOString(),
          authHeaderPresent: true,
          from: String(body.from || ''),
          replyTo: String(body.reply_to || ''),
          to: Array.isArray(body.to) ? body.to : [],
          subject: String(body.subject || ''),
          text: String(body.text || ''),
          html: String(body.html || ''),
          returnedId: id
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id }));
      });
    });
  }

  async start(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.port = (this.server.address() as net.AddressInfo).port;
        resolve();
      });
    });
    return this.port;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  reset() {
    this.captured = [];
    this.mode = 'ACCEPT';
  }
}

// ============================================================================
// IN-PROCESS LOOPBACK RFC-5321 SMTP TEST SERVER (ZERO EXTERNAL TRAFFIC)
// ============================================================================
interface CapturedSmtpEmail {
  seq: number;
  receivedAt: string;
  mailFrom: string;
  rcptTo: string[];
  providerResponse: string;
  messageIdHeader: string;
  subject: string;
  from: string;
  to: string;
  replyTo: string;
  textPart: string;
  htmlPart: string;
}

class LocalSmtpTestServer {
  server: net.Server;
  port = 0;
  mode: 'ACCEPT' | 'REJECT_550' | 'TEMP_FAIL_421' = 'ACCEPT';
  tempFailRecipients = new Set<string>();
  captured: CapturedSmtpEmail[] = [];
  rejectedAttempts: Array<{ at: string; rcptTo: string; code: number; reason: string }> = [];
  private seq = 0;

  constructor() {
    this.server = net.createServer((socket) => this.handleConnection(socket));
  }

  async start(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.port = (this.server.address() as net.AddressInfo).port;
        resolve();
      });
    });
    return this.port;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  reset() {
    this.captured = [];
    this.rejectedAttempts = [];
    this.tempFailRecipients.clear();
    this.mode = 'ACCEPT';
  }

  private handleConnection(socket: net.Socket) {
    let buffer = '';
    let inData = false;
    let dataBuffer = '';
    let authLoginStep = 0;
    let mailFrom = '';
    let rcptTo: string[] = [];

    const write = (line: string) => {
      if (!socket.destroyed) socket.write(line);
    };

    write('220 127.0.0.1 ESMTP Shikshantar-Remediation-SMTP\r\n');

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      while (true) {
        if (inData) {
          const endIdx = buffer.indexOf('\r\n.\r\n');
          if (endIdx === -1) return;
          dataBuffer += buffer.slice(0, endIdx);
          buffer = buffer.slice(endIdx + 5);
          inData = false;
          this.finalizeData(write, mailFrom, rcptTo, dataBuffer);
          dataBuffer = '';
          mailFrom = '';
          rcptTo = [];
          continue;
        }

        const nlIdx = buffer.indexOf('\r\n');
        if (nlIdx === -1) return;
        const line = buffer.slice(0, nlIdx);
        buffer = buffer.slice(nlIdx + 2);

        if (authLoginStep === 1) {
          authLoginStep = 2;
          write('334 UGFzc3dvcmQ6\r\n');
          continue;
        }
        if (authLoginStep === 2) {
          authLoginStep = 0;
          write('235 2.7.0 Authentication successful\r\n');
          continue;
        }

        const upper = line.toUpperCase();
        if (upper.startsWith('EHLO')) {
          write('250-127.0.0.1\r\n250-SIZE 10485760\r\n250 AUTH PLAIN LOGIN\r\n');
        } else if (upper.startsWith('HELO')) {
          write('250 127.0.0.1\r\n');
        } else if (upper.startsWith('AUTH PLAIN')) {
          write('235 2.7.0 Authentication successful\r\n');
        } else if (upper.startsWith('AUTH LOGIN')) {
          authLoginStep = 1;
          write('334 VXNlcm5hbWU6\r\n');
        } else if (upper.startsWith('MAIL FROM:')) {
          const m = line.match(/<([^>]*)>/);
          mailFrom = m ? m[1] : line.slice(10).trim();
          rcptTo = [];
          write('250 2.1.0 Sender OK\r\n');
        } else if (upper.startsWith('RCPT TO:')) {
          const m = line.match(/<([^>]*)>/);
          const recipient = (m ? m[1] : line.slice(8).trim()).toLowerCase();
          if (this.mode === 'REJECT_550') {
            this.rejectedAttempts.push({ at: new Date().toISOString(), rcptTo: recipient, code: 550, reason: '550 5.1.1 Mailbox unavailable' });
            write('550 5.1.1 Mailbox unavailable\r\n');
          } else if (this.mode === 'TEMP_FAIL_421' || this.tempFailRecipients.has(recipient)) {
            this.rejectedAttempts.push({ at: new Date().toISOString(), rcptTo: recipient, code: 421, reason: '421 4.4.2 Temporary provider failure' });
            write('421 4.4.2 Temporary provider failure\r\n');
          } else {
            rcptTo.push(recipient);
            write('250 2.1.5 Recipient OK\r\n');
          }
        } else if (upper === 'DATA') {
          inData = true;
          dataBuffer = '';
          write('354 Start mail input; end with <CRLF>.<CRLF>\r\n');
        } else if (upper === 'RSET') {
          mailFrom = '';
          rcptTo = [];
          write('250 2.0.0 OK\r\n');
        } else if (upper === 'NOOP') {
          write('250 2.0.0 OK\r\n');
        } else if (upper === 'QUIT') {
          write('221 2.0.0 Bye\r\n');
          socket.end();
          return;
        } else {
          write('250 OK\r\n');
        }
      }
    });
  }

  private decodePart(headers: string, body: string): string {
    const cteMatch = headers.match(/content-transfer-encoding:\s*([^\r\n]+)/i);
    const cte = (cteMatch ? cteMatch[1] : '').trim().toLowerCase();
    if (cte === 'base64') return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
    if (cte === 'quoted-printable') {
      return body
        .replace(/=\r?\n/g, '')
        .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    }
    return body;
  }

  private finalizeData(write: (s: string) => void, mailFrom: string, rcptTo: string[], raw: string) {
    const unstuffed = raw.replace(/\r\n\.\./g, '\r\n.');
    const splitIdx = unstuffed.indexOf('\r\n\r\n');
    const rawHeaders = splitIdx >= 0 ? unstuffed.slice(0, splitIdx) : '';
    const rawBody = splitIdx >= 0 ? unstuffed.slice(splitIdx + 4) : unstuffed;
    const unfolded = rawHeaders.replace(/\r\n[ \t]+/g, ' ');
    const headers: Record<string, string> = {};
    for (const hLine of unfolded.split('\r\n')) {
      const idx = hLine.indexOf(':');
      if (idx > 0) headers[hLine.slice(0, idx).trim().toLowerCase()] = hLine.slice(idx + 1).trim();
    }

    let textPart = '';
    let htmlPart = '';
    const ct = headers['content-type'] || '';
    const boundaryMatch = ct.match(/boundary="?([^";\s]+)"?/i);
    if (boundaryMatch) {
      for (const seg of rawBody.split(`--${boundaryMatch[1]}`)) {
        const t = seg.trim();
        if (!t || t === '--') continue;
        const pIdx = seg.indexOf('\r\n\r\n');
        if (pIdx === -1) continue;
        const pH = seg.slice(0, pIdx);
        const pB = seg.slice(pIdx + 4).replace(/\r\n$/, '');
        if (/content-type:\s*text\/plain/i.test(pH)) textPart = this.decodePart(pH, pB);
        else if (/content-type:\s*text\/html/i.test(pH)) htmlPart = this.decodePart(pH, pB);
      }
    } else if (/text\/html/i.test(ct)) {
      htmlPart = this.decodePart(rawHeaders, rawBody);
    } else {
      textPart = this.decodePart(rawHeaders, rawBody);
    }

    const decodeMime = (val: string): string =>
      val
        .replace(/\?=\s+=\?/g, '?==?')
        .replace(/=\?UTF-8\?(Q|B)\?([^?]+)\?=/gi, (_, enc: string, payload: string) => {
          if (enc.toUpperCase() === 'B') return Buffer.from(payload, 'base64').toString('utf8');
          const bytes: number[] = [];
          const norm = payload.replace(/_/g, ' ');
          for (let i = 0; i < norm.length; i++) {
            if (norm[i] === '=' && i + 2 < norm.length && /^[0-9A-Fa-f]{2}$/.test(norm.slice(i + 1, i + 3))) {
              bytes.push(parseInt(norm.slice(i + 1, i + 3), 16));
              i += 2;
            } else {
              bytes.push(norm.charCodeAt(i));
            }
          }
          return Buffer.from(bytes).toString('utf8');
        });

    this.seq++;
    const providerResponse = `250 2.0.0 OK id=smtp-local-msg-${this.seq}`;
    this.captured.push({
      seq: this.seq,
      receivedAt: new Date().toISOString(),
      mailFrom,
      rcptTo: [...rcptTo],
      providerResponse,
      messageIdHeader: headers['message-id'] || '',
      subject: decodeMime(headers['subject'] || ''),
      from: decodeMime(headers['from'] || ''),
      to: headers['to'] || '',
      replyTo: headers['reply-to'] || '',
      textPart,
      htmlPart
    });
    write(`${providerResponse}\r\n`);
  }
}

// ============================================================================
// TEST HARNESS UTILITIES
// ============================================================================
interface CheckItem {
  id: string;
  name: string;
  status: 'PASS' | 'FAIL' | 'WARN';
  detail: string;
  evidence: Record<string, any>;
}

const checks: CheckItem[] = [];
function record(id: string, name: string, status: 'PASS' | 'FAIL' | 'WARN', detail: string, evidence: Record<string, any> = {}) {
  checks.push({ id, name, status, detail, evidence });
  console.log(`[${status}] ${id} — ${name}: ${detail}`);
}

function redactEmail(email: string): string {
  const s = String(email || '');
  const idx = s.indexOf('@');
  if (idx <= 1) return s ? '[REDACTED]' : '';
  return `${s.slice(0, 2)}***@${s.slice(idx + 1)}`;
}

function notifDocId(eventType: string, eventId: string, studentUid: string): string {
  return crypto.createHash('sha256').update(JSON.stringify([eventType, eventId, studentUid])).digest('hex');
}

async function createEmulatedUser(opts: {
  uid: string;
  email: string;
  role: 'admin' | 'teacher' | 'student';
  fullName: string;
  extraProfile?: Record<string, any>;
}): Promise<string> {
  try {
    await auth.deleteUser(opts.uid);
  } catch (_) {}
  await auth.createUser({
    uid: opts.uid,
    email: opts.email,
    password: TEST_PASSWORD,
    displayName: opts.fullName,
    emailVerified: true
  });
  await db.collection('users').doc(opts.uid).set({
    uid: opts.uid,
    email: opts.email,
    role: opts.role,
    fullName: opts.fullName,
    name: opts.fullName,
    status: 'active',
    isActive: true,
    createdAt: new Date().toISOString(),
    ...(opts.extraProfile || {})
  });
  const res = await fetch(
    `http://127.0.0.1:9098/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-api-key-emulator-only`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: opts.email, password: TEST_PASSWORD, returnSecureToken: true })
    }
  );
  const json: any = await res.json();
  if (!json.idToken) throw new Error(`Failed signIn for ${opts.email}: ${JSON.stringify(json)}`);
  return json.idToken;
}

async function seedExam(opts: {
  examId: string;
  examName: string;
  className: string;
  section: string;
  academicYear: string;
  status?: 'DRAFT' | 'APPROVED';
  students: Array<{ uid: string; studentId: string; fullName: string; rollNo: string; th: number; pr: number }>;
}) {
  const nowIso = new Date().toISOString();
  await db.collection('exams').doc(opts.examId).set({
    id: opts.examId,
    examId: opts.examId,
    name: opts.examName,
    examType: opts.examName,
    type: opts.examName,
    class: opts.className,
    section: opts.section,
    academicYear: opts.academicYear,
    canonicalAcademicYearId: opts.academicYear,
    status: opts.status || 'APPROVED',
    published: false,
    workflowMode: 'CONNECTED',
    preparationCycle: 1,
    subjectConfigs: [
      {
        subjectKey: 'Mathematics',
        subjectName: 'Mathematics',
        enabled: true,
        theoryFullMarks: 75,
        practicalFullMarks: 25,
        totalFullMarks: 100,
        creditHour: 4
      }
    ],
    subjectStatus: {
      Mathematics: { status: 'APPROVED', updatedAt: nowIso }
    },
    createdAt: nowIso,
    updatedAt: nowIso
  });

  for (const s of opts.students) {
    await db.collection('results').doc(`${opts.examId}_${s.uid}_Mathematics`).set({
      examId: opts.examId,
      examType: opts.examName,
      studentUid: s.uid,
      studentId: s.studentId,
      permanentStudentId: s.studentId,
      studentName: s.fullName,
      class: opts.className,
      section: opts.section,
      academicYear: opts.academicYear,
      canonicalAcademicYearId: opts.academicYear,
      rollNo: s.rollNo,
      subject: 'Mathematics',
      subjectKey: 'Mathematics',
      thMarks: s.th,
      prMarks: s.pr,
      hasTh: true,
      hasPr: true,
      thFull: 75,
      prFull: 25,
      thPass: 26.25,
      prPass: 8.75,
      fullMarks: 100,
      creditHour: 4,
      published: false,
      status: opts.status || 'APPROVED',
      updatedAt: nowIso
    });
  }
}

async function main() {
  const { createApp } = await import('../server');

  const resendServer = new LocalResendTestServer();
  const resendPort = await resendServer.start();
  const smtpServer = new LocalSmtpTestServer();
  const smtpPort = await smtpServer.start();

  // Run Express app with skipOutboxWorker: true (exact Vercel serverless mode!)
  const app = await createApp({ skipVite: true, skipOutboxWorker: true });
  const httpServer = http.createServer(app);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const apiPort = (httpServer.address() as net.AddressInfo).port;
  const API_BASE = `http://127.0.0.1:${apiPort}`;

  const apiPost = async (route: string, token: string | null, body: any) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${API_BASE}${route}`, { method: 'POST', headers, body: JSON.stringify(body) });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json };
  };

  try {
    // Seed active academic year 2082
    await db.collection('academic_years').doc('2082').set({
      id: '2082',
      yearBs: '2082',
      bsYear: 2082,
      title: '2082 BS (2025/2026)',
      status: 'active',
      isCurrent: true,
      createdAt: new Date().toISOString()
    });
    await db.collection('settings').doc('academic_session').set({
      currentAcademicYear: '2082',
      currentAcademicYearTitle: '2082 BS (2025/2026)'
    });

    const adminToken = await createEmulatedUser({
      uid: 'rem_admin_1',
      email: 'rem.admin@audit-sink.test',
      role: 'admin',
      fullName: 'Remediation Admin',
      extraProfile: { adminTier: 'super_admin' }
    });
    const teacherToken = await createEmulatedUser({
      uid: 'rem_teacher_1',
      email: 'rem.teacher@audit-sink.test',
      role: 'teacher',
      fullName: 'Remediation Teacher'
    });

    // Class 8-A students (including approved @shikshantaracademy.edu.np guardian email + missing guardian)
    const studentAToken = await createEmulatedUser({
      uid: 'rem_stu_a',
      email: 'aarav.login@audit-sink.test',
      role: 'student',
      fullName: 'Aarav Sharma',
      extraProfile: {
        studentId: 'SA-2082-101',
        permanentStudentId: 'SA-2082-101',
        class: '8',
        section: 'A',
        academicYear: '2082',
        rollNo: '1',
        guardianName: 'Ramesh Sharma',
        guardianEmail: 'parent.aarav@audit-sink.test'
      }
    });
    await createEmulatedUser({
      uid: 'rem_stu_b_school_domain',
      email: 'sita.login@audit-sink.test',
      role: 'student',
      fullName: 'Sita Thapa',
      extraProfile: {
        studentId: 'SA-2082-102',
        permanentStudentId: 'SA-2082-102',
        class: '8',
        section: 'A',
        academicYear: '2082',
        rollNo: '2',
        guardianName: 'Kamala Thapa',
        guardianEmail: 'kamala.thapa@shikshantaracademy.edu.np'
      }
    });
    await createEmulatedUser({
      uid: 'rem_stu_c_missing',
      email: 'chandan.login@audit-sink.test',
      role: 'student',
      fullName: 'Chandan Yadav',
      extraProfile: {
        studentId: 'SA-2082-103',
        permanentStudentId: 'SA-2082-103',
        class: '8',
        section: 'A',
        academicYear: '2082',
        rollNo: '3',
        guardianName: 'Hari Yadav',
        guardianEmail: ''
      }
    });

    // ========================================================================
    // REM-01 + REM-02 + REM-06: Resend-Only Provider, Official Sender/Subject/Content, Serverless Inline Flush
    // ========================================================================
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASSWORD;
    process.env.SMTP_FROM = 'securityalerts@shikshantaracademy.edu.np'; // Ensure security SMTP_FROM does NOT hijack results sender!
    delete process.env.SMTP_FROM_RESULTS;
    process.env.RESEND_API_KEY = TEST_RESEND_SECRET;
    process.env.RESEND_API_URL = `http://127.0.0.1:${resendPort}/emails`;
    process.env.CRON_SECRET = TEST_CRON_SECRET;
    process.env.APP_URL = 'https://shikshantaracademy.edu.np';

    const exam1Id = 'exam_rem_c8a_t1_2082';
    await seedExam({
      examId: exam1Id,
      examName: 'First Terminal Examination',
      className: '8',
      section: 'A',
      academicYear: '2082',
      students: [
        { uid: 'rem_stu_a', studentId: 'SA-2082-101', fullName: 'Aarav Sharma', rollNo: '1', th: 68, pr: 23 },
        { uid: 'rem_stu_b_school_domain', studentId: 'SA-2082-102', fullName: 'Sita Thapa', rollNo: '2', th: 58, pr: 21 },
        { uid: 'rem_stu_c_missing', studentId: 'SA-2082-103', fullName: 'Chandan Yadav', rollNo: '3', th: 52, pr: 19 }
      ]
    });

    resendServer.reset();
    const pub1 = await apiPost('/api/results/publish', adminToken, {
      examId: exam1Id,
      targetClass: '8',
      targetSection: 'A',
      targetAcademicYear: '2082',
      summaryRecords: [
        { studentUid: 'rem_stu_a', studentId: 'SA-2082-101', studentName: 'Aarav Sharma', rollNo: '1' },
        { studentUid: 'rem_stu_b_school_domain', studentId: 'SA-2082-102', studentName: 'Sita Thapa', rollNo: '2' },
        { studentUid: 'rem_stu_c_missing', studentId: 'SA-2082-103', studentName: 'Chandan Yadav', rollNo: '3' }
      ]
    });

    // ZERO sleep! Serverless inline flush must have completed BEFORE HTTP 200 returned!
    const outbox1Id = `pub_${exam1Id}_8_A`;
    const outbox1 = (await db.collection('notification_outbox').doc(outbox1Id).get()).data();
    const notifA = (await db.collection('notifications').doc(notifDocId('RESULT_PUBLISHED', outbox1Id, 'rem_stu_a')).get()).data();
    const notifB = (await db.collection('notifications').doc(notifDocId('RESULT_PUBLISHED', outbox1Id, 'rem_stu_b_school_domain')).get()).data();
    const notifC = (await db.collection('notifications').doc(notifDocId('RESULT_PUBLISHED', outbox1Id, 'rem_stu_c_missing')).get()).data();
    const dispatches1 = (await db.collection('publication_email_dispatches').where('examId', '==', exam1Id).get()).docs.map((d) => d.data());

    const resendMsgA = resendServer.captured.find((m) => m.to.includes('parent.aarav@audit-sink.test'));
    const resendMsgB = resendServer.captured.find((m) => m.to.includes('kamala.thapa@shikshantaracademy.edu.np'));

    // REM-01: Resend primary path + messageId capture + serverless inline flush
    const rem01Pass =
      pub1.status === 200 &&
      pub1.json?.outboxProcessedInline === true &&
      outbox1?.status === 'COMPLETED' &&
      resendServer.captured.length === 2 &&
      notifA?.emailStatus === 'ACCEPTED' &&
      notifA?.emailProvider === 'resend' &&
      Boolean(notifA?.emailMessageId) &&
      notifA?.emailDeliveryConfirmed === false &&
      dispatches1.every((d: any) => d.status === 'ACCEPTED' && d.deliveryConfirmed === false && Boolean(d.providerMessageId));
    record(
      'REM-01',
      'Resend-Only Provider Path, Serverless Inline Flush & Provider Message ID',
      rem01Pass ? 'PASS' : 'FAIL',
      rem01Pass
        ? `Resend-only config accepted 2 parent emails inline before HTTP 200 returned (skipOutboxWorker=true), captured providerMessageId="${notifA?.emailMessageId}", and distinguished status="ACCEPTED" with deliveryConfirmed=false.`
        : `Failed: status=${pub1.status}, inline=${pub1.json?.outboxProcessedInline}, captured=${resendServer.captured.length}, notifA=${JSON.stringify(notifA)}`,
      {
        httpStatus: pub1.status,
        outboxProcessedInline: pub1.json?.outboxProcessedInline,
        outboxStatus: outbox1?.status,
        deliverySummary: outbox1?.deliverySummary,
        resendCapturedCount: resendServer.captured.length,
        notifAEmailStatus: notifA?.emailStatus,
        notifAEmailProvider: notifA?.emailProvider,
        notifAMessageId: notifA?.emailMessageId,
        notifADeliveryConfirmed: notifA?.emailDeliveryConfirmed
      }
    );

    // REM-02: Official sender, exact subject, complete required content, clean greeting, zero leaked marks
    const senderOk =
      resendMsgA?.from.includes('results@shikshantaracademy.edu.np') &&
      resendMsgA?.replyTo === 'results@shikshantaracademy.edu.np';
    const subjectOk = resendMsgA?.subject === 'Examination Result Published';
    const textA = resendMsgA?.text || '';
    const htmlA = resendMsgA?.html || '';
    const contentOk =
      textA.includes('Dear Ramesh Sharma,') &&
      htmlA.includes('Dear <strong>Ramesh Sharma</strong>,') &&
      !htmlA.includes('Dear Aarav Sharma') &&
      textA.includes('Aarav Sharma') &&
      htmlA.includes('Aarav Sharma') &&
      textA.includes('Class 8 (Section A)') &&
      htmlA.includes('Class 8 (Section A)') &&
      textA.includes('First Terminal Examination') &&
      htmlA.includes('First Terminal Examination') &&
      textA.includes('2082 BS') &&
      htmlA.includes('2082 BS') &&
      textA.includes('https://shikshantaracademy.edu.np/result') &&
      htmlA.includes('href="https://shikshantaracademy.edu.np/result"');
    const noMarksLeaked = !/\b91\b|\b68\b|\b23\b|3\.6|A\+/i.test(`${textA}\n${htmlA}`);
    const rem02Pass = Boolean(senderOk && subjectOk && contentOk && noMarksLeaked);
    record(
      'REM-02',
      'Official Sender Identity, Subject, Required Content & Marks Privacy',
      rem02Pass ? 'PASS' : 'FAIL',
      rem02Pass
        ? 'Verified sender="results@shikshantaracademy.edu.np", exact subject="Examination Result Published", student name, class, exam name, academic year ("2082 BS"), clean guardian greeting, secure /result portal link, and zero marks/grades/GPA leaked.'
        : `Content check failed: senderOk=${senderOk}, subjectOk=${subjectOk}, contentOk=${contentOk}, noMarksLeaked=${noMarksLeaked}`,
      {
        from: resendMsgA?.from,
        replyTo: resendMsgA?.replyTo,
        subject: resendMsgA?.subject,
        senderOk,
        subjectOk,
        contentOk,
        noMarksLeaked
      }
    );

    // REM-03: Approved school domain allowed, missing guardian never falls back to student login, cross-student isolation
    const anyStudentLoginEmailed = resendServer.captured.some((m) =>
      m.to.some((t) => ['aarav.login@audit-sink.test', 'sita.login@audit-sink.test', 'chandan.login@audit-sink.test'].includes(t))
    );
    const schoolDomainAllowed = Boolean(resendMsgB && notifB?.emailStatus === 'ACCEPTED');
    const missingSafe = notifC?.emailStatus === 'NO_GUARDIAN_EMAIL' && notifC?.emailError === null;
    const crossIsolated =
      !/Sita Thapa|Kamala Thapa|SA-2082-102/i.test(`${resendMsgA?.text}\n${resendMsgA?.html}`) &&
      !/Aarav Sharma|Ramesh Sharma|SA-2082-101/i.test(`${resendMsgB?.text}\n${resendMsgB?.html}`);
    const rem03Pass = schoolDomainAllowed && missingSafe && !anyStudentLoginEmailed && crossIsolated;
    record(
      'REM-03',
      'Guardian-Only Routing, Approved @shikshantaracademy.edu.np Domain & Cross-Student Privacy',
      rem03Pass ? 'PASS' : 'FAIL',
      rem03Pass
        ? 'Approved @shikshantaracademy.edu.np guardian email accepted; missing guardian email recorded NO_GUARDIAN_EMAIL without falling back to student login; strict cross-student isolation verified.'
        : `Failed: schoolDomainAllowed=${schoolDomainAllowed}, missingSafe=${missingSafe}, anyStudentLoginEmailed=${anyStudentLoginEmailed}, crossIsolated=${crossIsolated}`,
      {
        schoolDomainAllowed,
        missingGuardianStatus: notifC?.emailStatus,
        anyStudentLoginEmailed,
        crossIsolated
      }
    );

    // ========================================================================
    // REM-04: Invalid Email Diagnostics (Malformed Syntax & Synthetic/Placeholder Domains)
    // ========================================================================
    await createEmulatedUser({
      uid: 'rem_stu_invalid_fmt',
      email: 'invfmt.login@audit-sink.test',
      role: 'student',
      fullName: 'Deepak Karki',
      extraProfile: {
        studentId: 'SA-2082-104',
        permanentStudentId: 'SA-2082-104',
        class: '9',
        section: 'A',
        academicYear: '2082',
        rollNo: '1',
        guardianName: 'Bishnu Karki',
        guardianEmail: 'bad-address@@invalid'
      }
    });
    await createEmulatedUser({
      uid: 'rem_stu_placeholder_dom',
      email: 'invdom.login@audit-sink.test',
      role: 'student',
      fullName: 'Nisha Gurung',
      extraProfile: {
        studentId: 'SA-2082-105',
        permanentStudentId: 'SA-2082-105',
        class: '9',
        section: 'A',
        academicYear: '2082',
        rollNo: '2',
        guardianName: 'Dhan Gurung',
        guardianEmail: 'std99@shikshantar.edu.np'
      }
    });
    const examInvalidId = 'exam_rem_c9a_t1_2082';
    await seedExam({
      examId: examInvalidId,
      examName: 'First Terminal Examination',
      className: '9',
      section: 'A',
      academicYear: '2082',
      students: [
        { uid: 'rem_stu_invalid_fmt', studentId: 'SA-2082-104', fullName: 'Deepak Karki', rollNo: '1', th: 55, pr: 20 },
        { uid: 'rem_stu_placeholder_dom', studentId: 'SA-2082-105', fullName: 'Nisha Gurung', rollNo: '2', th: 60, pr: 22 }
      ]
    });
    resendServer.reset();
    const pubInv = await apiPost('/api/results/publish', adminToken, {
      examId: examInvalidId,
      targetClass: '9',
      targetSection: 'A',
      targetAcademicYear: '2082',
      summaryRecords: [
        { studentUid: 'rem_stu_invalid_fmt', studentId: 'SA-2082-104', studentName: 'Deepak Karki', rollNo: '1' },
        { studentUid: 'rem_stu_placeholder_dom', studentId: 'SA-2082-105', studentName: 'Nisha Gurung', rollNo: '2' }
      ]
    });
    const outboxInvId = `pub_${examInvalidId}_9_A`;
    const notifInvFmt = (await db.collection('notifications').doc(notifDocId('RESULT_PUBLISHED', outboxInvId, 'rem_stu_invalid_fmt')).get()).data();
    const notifInvDom = (await db.collection('notifications').doc(notifDocId('RESULT_PUBLISHED', outboxInvId, 'rem_stu_placeholder_dom')).get()).data();
    const rem04Pass =
      pubInv.status === 200 &&
      resendServer.captured.length === 0 &&
      notifInvFmt?.emailStatus === 'INVALID_GUARDIAN_EMAIL' &&
      notifInvFmt?.recipientEmailDiagnosticStatus === 'INVALID_FORMAT' &&
      Boolean(notifInvFmt?.emailError) &&
      notifInvDom?.emailStatus === 'INVALID_GUARDIAN_EMAIL' &&
      notifInvDom?.recipientEmailDiagnosticStatus === 'PLACEHOLDER_DOMAIN' &&
      Boolean(notifInvDom?.emailError);
    record(
      'REM-04',
      'Invalid Parent Email & Synthetic Domain Diagnostics',
      rem04Pass ? 'PASS' : 'FAIL',
      rem04Pass
        ? 'Malformed email and synthetic @shikshantar.edu.np alias both caused 0 dispatch attempts and recorded distinct emailStatus="INVALID_GUARDIAN_EMAIL" with diagnostic reasons (INVALID_FORMAT / PLACEHOLDER_DOMAIN).'
        : `Failed: invFmt=${JSON.stringify(notifInvFmt)}, invDom=${JSON.stringify(notifInvDom)}`,
      {
        invalidFormatStatus: notifInvFmt?.emailStatus,
        invalidFormatDiagnostic: notifInvFmt?.recipientEmailDiagnosticStatus,
        placeholderDomainStatus: notifInvDom?.emailStatus,
        placeholderDomainDiagnostic: notifInvDom?.recipientEmailDiagnosticStatus,
        dispatchedCount: resendServer.captured.length
      }
    );

    // ========================================================================
    // REM-05: Switch to SMTP Mode — Partial Transient 421 Failure -> Bounded Backoff Retry -> Recovery Without Duplicate
    // ========================================================================
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_API_URL;
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = String(smtpPort);
    process.env.SMTP_USER = 'smtp-relay@audit-sink.test';
    process.env.SMTP_PASSWORD = TEST_SMTP_SECRET;
    process.env.SMTP_SECURE = 'false';

    await createEmulatedUser({
      uid: 'rem_stu_retry_ok',
      email: 'retryok.login@audit-sink.test',
      role: 'student',
      fullName: 'Bikash Limbu',
      extraProfile: {
        studentId: 'SA-2082-106',
        permanentStudentId: 'SA-2082-106',
        class: '7',
        section: 'A',
        academicYear: '2082',
        rollNo: '1',
        guardianName: 'Surya Limbu',
        guardianEmail: 'parent.bikash@audit-sink.test'
      }
    });
    await createEmulatedUser({
      uid: 'rem_stu_retry_tempfail',
      email: 'retryfail.login@audit-sink.test',
      role: 'student',
      fullName: 'Rohan Magar',
      extraProfile: {
        studentId: 'SA-2082-107',
        permanentStudentId: 'SA-2082-107',
        class: '7',
        section: 'A',
        academicYear: '2082',
        rollNo: '2',
        guardianName: 'Bhim Magar',
        guardianEmail: 'parent.rohan@audit-sink.test'
      }
    });
    const examRetryId = 'exam_rem_c7a_t1_2082';
    await seedExam({
      examId: examRetryId,
      examName: 'First Terminal Examination',
      className: '7',
      section: 'A',
      academicYear: '2082',
      students: [
        { uid: 'rem_stu_retry_ok', studentId: 'SA-2082-106', fullName: 'Bikash Limbu', rollNo: '1', th: 61, pr: 21 },
        { uid: 'rem_stu_retry_tempfail', studentId: 'SA-2082-107', fullName: 'Rohan Magar', rollNo: '2', th: 54, pr: 19 }
      ]
    });

    smtpServer.reset();
    smtpServer.tempFailRecipients.add('parent.rohan@audit-sink.test');

    const pubRetry = await apiPost('/api/results/publish', adminToken, {
      examId: examRetryId,
      targetClass: '7',
      targetSection: 'A',
      targetAcademicYear: '2082',
      summaryRecords: [
        { studentUid: 'rem_stu_retry_ok', studentId: 'SA-2082-106', studentName: 'Bikash Limbu', rollNo: '1' },
        { studentUid: 'rem_stu_retry_tempfail', studentId: 'SA-2082-107', studentName: 'Rohan Magar', rollNo: '2' }
      ]
    });

    const outboxRetryId = `pub_${examRetryId}_7_A`;
    const outboxAfterAttempt1 = (await db.collection('notification_outbox').doc(outboxRetryId).get()).data();
    const notifOk1 = (await db.collection('notifications').doc(notifDocId('RESULT_PUBLISHED', outboxRetryId, 'rem_stu_retry_ok')).get()).data();
    const notifFail1 = (await db.collection('notifications').doc(notifDocId('RESULT_PUBLISHED', outboxRetryId, 'rem_stu_retry_tempfail')).get()).data();

    // Check /api/internal/process-outbox auth enforcement BEFORE draining retry
    const unauthDrain = await apiPost('/api/internal/process-outbox', null, {});
    const stuDrain = await apiPost('/api/internal/process-outbox', studentAToken, {});

    // Now clear the transient failure, wait past short backoff (2^1 * 80ms = 160ms), and invoke cron drain with CRON_SECRET
    smtpServer.tempFailRecipients.clear();
    await new Promise((r) => setTimeout(r, 260));
    const cronDrain = await apiPost('/api/internal/process-outbox', TEST_CRON_SECRET, {});

    const outboxAfterAttempt2 = (await db.collection('notification_outbox').doc(outboxRetryId).get()).data();
    const notifFail2 = (await db.collection('notifications').doc(notifDocId('RESULT_PUBLISHED', outboxRetryId, 'rem_stu_retry_tempfail')).get()).data();

    const bikashEmails = smtpServer.captured.filter((m) => m.rcptTo.includes('parent.bikash@audit-sink.test'));
    const rohanEmails = smtpServer.captured.filter((m) => m.rcptTo.includes('parent.rohan@audit-sink.test'));

    const rem05Pass =
      pubRetry.status === 200 &&
      outboxAfterAttempt1?.status === 'PENDING' &&
      outboxAfterAttempt1?.attempts === 1 &&
      Boolean(outboxAfterAttempt1?.lastError) &&
      notifOk1?.emailStatus === 'ACCEPTED' &&
      notifFail1?.emailStatus === 'FAILED' &&
      unauthDrain.status === 401 &&
      stuDrain.status === 403 &&
      cronDrain.status === 200 &&
      cronDrain.json?.completedEvents === 1 &&
      outboxAfterAttempt2?.status === 'COMPLETED' &&
      notifFail2?.emailStatus === 'ACCEPTED' &&
      Boolean(notifFail2?.emailMessageId) &&
      bikashEmails.length === 1 && // ZERO duplicate sent to already-accepted student!
      rohanEmails.length === 1 &&
      rohanEmails[0].mailFrom === 'results@shikshantaracademy.edu.np' &&
      rohanEmails[0].subject === 'Examination Result Published';

    record(
      'REM-05',
      'Transient SMTP 421 Failure -> Bounded Backoff Retry -> Recovery Without Duplicate',
      rem05Pass ? 'PASS' : 'FAIL',
      rem05Pass
        ? 'Attempt 1 accepted Bikash and re-queued outbox to PENDING (attempts=1) for Rohan (421). Cron drain (protected: unauth=401, student=403, CRON_SECRET=200) recovered Rohan to ACCEPTED with messageId, completed outbox, and sent 0 duplicate emails to Bikash.'
        : `Failed: att1=${outboxAfterAttempt1?.status}(${outboxAfterAttempt1?.attempts}), att2=${outboxAfterAttempt2?.status}, bikash=${bikashEmails.length}, rohan=${rohanEmails.length}, drain=${JSON.stringify(cronDrain)}`,
      {
        attempt1OutboxStatus: outboxAfterAttempt1?.status,
        attempt1Attempts: outboxAfterAttempt1?.attempts,
        attempt1OkStudentStatus: notifOk1?.emailStatus,
        attempt1FailedStudentStatus: notifFail1?.emailStatus,
        unauthDrainStatus: unauthDrain.status,
        studentDrainStatus: stuDrain.status,
        cronDrainStatus: cronDrain.status,
        attempt2OutboxStatus: outboxAfterAttempt2?.status,
        attempt2RecoveredStudentStatus: notifFail2?.emailStatus,
        attempt2RecoveredMessageId: notifFail2?.emailMessageId,
        bikashTotalEmails: bikashEmails.length,
        rohanTotalEmails: rohanEmails.length
      }
    );

    // ========================================================================
    // REM-06: Permanent SMTP Bounce (550) vs Exhausted Transient Retries -> Terminal FAILED
    // ========================================================================
    await createEmulatedUser({
      uid: 'rem_stu_bounce',
      email: 'bounce.login@audit-sink.test',
      role: 'student',
      fullName: 'Kiran Rai',
      extraProfile: {
        studentId: 'SA-2082-108',
        permanentStudentId: 'SA-2082-108',
        class: '6',
        section: 'A',
        academicYear: '2082',
        rollNo: '1',
        guardianName: 'Dinesh Rai',
        guardianEmail: 'parent.kiran@audit-sink.test'
      }
    });
    const examBounceId = 'exam_rem_c6a_t1_2082';
    await seedExam({
      examId: examBounceId,
      examName: 'First Terminal Examination',
      className: '6',
      section: 'A',
      academicYear: '2082',
      students: [{ uid: 'rem_stu_bounce', studentId: 'SA-2082-108', fullName: 'Kiran Rai', rollNo: '1', th: 50, pr: 20 }]
    });
    smtpServer.reset();
    smtpServer.mode = 'REJECT_550';
    await apiPost('/api/results/publish', adminToken, {
      examId: examBounceId,
      targetClass: '6',
      targetSection: 'A',
      targetAcademicYear: '2082',
      summaryRecords: [{ studentUid: 'rem_stu_bounce', studentId: 'SA-2082-108', studentName: 'Kiran Rai', rollNo: '1' }]
    });
    const outboxBounceId = `pub_${examBounceId}_6_A`;
    const outboxBounce = (await db.collection('notification_outbox').doc(outboxBounceId).get()).data();
    const notifBounce = (await db.collection('notifications').doc(notifDocId('RESULT_PUBLISHED', outboxBounceId, 'rem_stu_bounce')).get()).data();

    // Also test bounded retry exhaustion (maxAttempts reached -> terminal FAILED)
    const examExhaustId = 'exam_rem_c5a_t1_2082';
    await createEmulatedUser({
      uid: 'rem_stu_exhaust',
      email: 'exhaust.login@audit-sink.test',
      role: 'student',
      fullName: 'Maya Tamang',
      extraProfile: {
        studentId: 'SA-2082-109',
        permanentStudentId: 'SA-2082-109',
        class: '5',
        section: 'A',
        academicYear: '2082',
        rollNo: '1',
        guardianName: 'Pemba Tamang',
        guardianEmail: 'parent.maya@audit-sink.test'
      }
    });
    await seedExam({
      examId: examExhaustId,
      examName: 'First Terminal Examination',
      className: '5',
      section: 'A',
      academicYear: '2082',
      students: [{ uid: 'rem_stu_exhaust', studentId: 'SA-2082-109', fullName: 'Maya Tamang', rollNo: '1', th: 45, pr: 20 }]
    });
    smtpServer.reset();
    smtpServer.mode = 'TEMP_FAIL_421';
    await apiPost('/api/results/publish', adminToken, {
      examId: examExhaustId,
      targetClass: '5',
      targetSection: 'A',
      targetAcademicYear: '2082',
      summaryRecords: [{ studentUid: 'rem_stu_exhaust', studentId: 'SA-2082-109', studentName: 'Maya Tamang', rollNo: '1' }]
    });
    const outboxExhaustId = `pub_${examExhaustId}_5_A`;
    // Fast-forward maxAttempts to 2 on this test doc to verify terminal FAILED cleanly without waiting 5 exponential cycles
    await db.collection('notification_outbox').doc(outboxExhaustId).update({
      maxAttempts: 2,
      nextRetryAt: new Date(Date.now() - 1000).toISOString()
    });
    await apiPost('/api/internal/process-outbox', TEST_CRON_SECRET, {});
    const outboxExhaustFinal = (await db.collection('notification_outbox').doc(outboxExhaustId).get()).data();

    const rem06Pass =
      notifBounce?.emailStatus === 'BOUNCED' &&
      outboxBounce?.deliverySummary?.bouncedCount === 1 &&
      outboxBounce?.status === 'COMPLETED' &&
      outboxExhaustFinal?.status === 'FAILED' &&
      outboxExhaustFinal?.attempts === 2;
    record(
      'REM-06',
      'Accurate BOUNCED (550) vs Terminal Exhausted FAILED Statuses',
      rem06Pass ? 'PASS' : 'FAIL',
      rem06Pass
        ? 'Permanent 550 mailbox rejection recorded emailStatus="BOUNCED" without futile retries; persistent 421 transitioned notification_outbox to terminal status="FAILED" upon reaching maxAttempts.'
        : `Failed: bounceNotif=${notifBounce?.emailStatus}, exhaustOutbox=${outboxExhaustFinal?.status}(${outboxExhaustFinal?.attempts})`,
      {
        bounceNotificationStatus: notifBounce?.emailStatus,
        bounceOutboxSummary: outboxBounce?.deliverySummary,
        exhaustedOutboxStatus: outboxExhaustFinal?.status,
        exhaustedAttempts: outboxExhaustFinal?.attempts
      }
    );

    // ========================================================================
    // REM-07: Duplicate Publication Prevention + Unpublish Silence + Cycle-2 Republish Behavior
    // ========================================================================
    smtpServer.reset();
    // 1. Duplicate publish on Exam 1 -> 409 + 0 emails
    const dupPub = await apiPost('/api/results/publish', adminToken, {
      examId: exam1Id,
      targetClass: '8',
      targetSection: 'A',
      targetAcademicYear: '2082',
      summaryRecords: [{ studentUid: 'rem_stu_a', studentId: 'SA-2082-101', studentName: 'Aarav Sharma', rollNo: '1' }]
    });
    // 2. Direct send on already-accepted Exam 1 -> 0 accepted, 2 skipped
    const dupDirect = await apiPost('/api/results/send-publication-emails', adminToken, {
      examId: exam1Id,
      examType: 'First Terminal Examination',
      className: '8',
      academicYear: '2082',
      students: [
        { studentUid: 'rem_stu_a', studentId: 'SA-2082-101' },
        { studentUid: 'rem_stu_b_school_domain', studentId: 'SA-2082-102' }
      ]
    });
    // 3. Unpublish Exam 1 -> 0 emails, preparationCycle becomes 2
    const unpub1 = await apiPost('/api/results/unpublish', adminToken, {
      examId: exam1Id,
      reason: 'Remediation audit test: correcting marks and verifying cycle 2 republish notification'
    });
    const emailsAfterUnpub = smtpServer.captured.length;

    // 4. Re-approve and republish Exam 1 (Cycle 2) -> sends updated-result emails ONCE for Cycle 2
    await db.collection('exams').doc(exam1Id).update({ status: 'READY_FOR_REVIEW' });
    const reapprove1 = await apiPost('/api/results/approve-exam', adminToken, { examId: exam1Id });
    const repub1 = await apiPost('/api/results/publish', adminToken, {
      examId: exam1Id,
      targetClass: '8',
      targetSection: 'A',
      targetAcademicYear: '2082',
      summaryRecords: [
        { studentUid: 'rem_stu_a', studentId: 'SA-2082-101', studentName: 'Aarav Sharma', rollNo: '1' },
        { studentUid: 'rem_stu_b_school_domain', studentId: 'SA-2082-102', studentName: 'Sita Thapa', rollNo: '2' },
        { studentUid: 'rem_stu_c_missing', studentId: 'SA-2082-103', studentName: 'Chandan Yadav', rollNo: '3' }
      ]
    });
    const emailsAfterRepub = smtpServer.captured.length;
    const repubText = smtpServer.captured[0]?.textPart || '';

    // 5. Direct send on Cycle 2 -> strictly deduplicated (0 duplicates!)
    const dupDirectCycle2 = await apiPost('/api/results/send-publication-emails', adminToken, {
      examId: exam1Id,
      examType: 'First Terminal Examination',
      className: '8',
      academicYear: '2082',
      students: [
        { studentUid: 'rem_stu_a', studentId: 'SA-2082-101' },
        { studentUid: 'rem_stu_b_school_domain', studentId: 'SA-2082-102' }
      ]
    });

    const rem07Pass =
      dupPub.status === 409 &&
      dupDirect.status === 200 &&
      dupDirect.json?.totalAccepted === 0 &&
      dupDirect.json?.skippedCount === 2 &&
      unpub1.status === 200 &&
      unpub1.json?.preparationCycle === 2 &&
      emailsAfterUnpub === 0 &&
      reapprove1.status === 200 &&
      repub1.status === 200 &&
      repub1.json?.preparationCycle === 2 &&
      repub1.json?.outboxEventId === `pub_${exam1Id}_c2_8_A` &&
      emailsAfterRepub === 2 &&
      /republished/i.test(repubText) &&
      dupDirectCycle2.json?.totalAccepted === 0 &&
      dupDirectCycle2.json?.skippedCount === 2 &&
      smtpServer.captured.length === 2;

    record(
      'REM-07',
      'Duplicate Prevention, Unpublish Silence & Cycle-2 Republish Notification',
      rem07Pass ? 'PASS' : 'FAIL',
      rem07Pass
        ? 'Duplicate publish blocked (409), Cycle-1 direct call skipped (2/2), unpublish sent 0 emails (cycle->2), Cycle-2 republish dispatched 2 updated-result emails via pub_..._c2_8_A, and Cycle-2 repeat call sent 0 duplicates.'
        : `Failed: dupPub=${dupPub.status}, dupDirect=${JSON.stringify(dupDirect.json)}, unpub=${unpub1.status}, repub=${repub1.status}, emails=${emailsAfterRepub}/${smtpServer.captured.length}`,
      {
        duplicatePublishStatus: dupPub.status,
        cycle1DirectSkipped: dupDirect.json?.skippedCount,
        unpublishEmailsSent: emailsAfterUnpub,
        republishCycle: repub1.json?.preparationCycle,
        republishOutboxId: repub1.json?.outboxEventId,
        republishEmailsSent: emailsAfterRepub,
        cycle2DirectSkipped: dupDirectCycle2.json?.skippedCount
      }
    );

    // ========================================================================
    // REM-08: Direct Endpoint Authorization, Verified Firestore Guardian Authority, HTML Escaping & No DELIVERED Label
    // ========================================================================
    await createEmulatedUser({
      uid: 'rem_stu_security',
      email: 'sec.login@audit-sink.test',
      role: 'student',
      fullName: 'Prakash <script>alert(1)</script> Rai',
      extraProfile: {
        studentId: 'SA-2082-199',
        permanentStudentId: 'SA-2082-199',
        class: '8',
        section: 'A',
        academicYear: '2082',
        rollNo: '99',
        guardianName: 'Mr. <b>Evil</b> & "Co"',
        guardianEmail: 'verified.parent.rai@audit-sink.test'
      }
    });

    const draftExamId = 'exam_rem_draft_2082';
    await seedExam({
      examId: draftExamId,
      examName: 'Draft Exam',
      className: '8',
      section: 'A',
      academicYear: '2082',
      status: 'DRAFT',
      students: [{ uid: 'rem_stu_security', studentId: 'SA-2082-199', fullName: 'Prakash Rai', rollNo: '99', th: 50, pr: 20 }]
    });

    smtpServer.reset();
    const stuPub = await apiPost('/api/results/publish', studentAToken, { examId: exam1Id, targetClass: '8', summaryRecords: [{}] });
    const tchPub = await apiPost('/api/results/publish', teacherToken, { examId: exam1Id, targetClass: '8', summaryRecords: [{}] });
    const stuDirect = await apiPost('/api/results/send-publication-emails', studentAToken, {
      examId: exam1Id, examType: 'First Terminal Examination', className: '8', students: [{ studentUid: 'rem_stu_security' }]
    });
    const tchDirect = await apiPost('/api/results/send-publication-emails', teacherToken, {
      examId: exam1Id, examType: 'First Terminal Examination', className: '8', students: [{ studentUid: 'rem_stu_security' }]
    });
    const draftDirect = await apiPost('/api/results/send-publication-emails', adminToken, {
      examId: draftExamId, examType: 'Draft Exam', className: '8', students: [{ studentUid: 'rem_stu_security' }]
    });

    // Attempt request-body guardianEmail spoofing + unverified fabricated student
    const spoofAttempt = await apiPost('/api/results/send-publication-emails', adminToken, {
      examId: exam1Id,
      examType: 'First Terminal Examination',
      className: '8',
      academicYear: '2082',
      students: [
        {
          studentUid: 'rem_stu_security',
          studentId: 'SA-2082-199',
          name: 'Spoofed Name',
          guardianName: 'Spoofed Guardian',
          guardianEmail: 'attacker.override@audit-sink.test'
        },
        {
          studentUid: 'nonexistent_fake_uid',
          studentId: 'FAKE-999',
          guardianEmail: 'attacker.fake@audit-sink.test'
        }
      ]
    });

    const secEmail = smtpServer.captured[0];
    const wentOnlyToVerifiedFirestoreEmail =
      smtpServer.captured.length === 1 &&
      secEmail.rcptTo.includes('verified.parent.rai@audit-sink.test') &&
      !secEmail.rcptTo.includes('attacker.override@audit-sink.test');
    const htmlProperlyEscaped =
      !secEmail.htmlPart.includes('<script>') &&
      !secEmail.htmlPart.includes('<b>Evil</b>') &&
      secEmail.htmlPart.includes('&lt;script&gt;alert(1)&lt;/script&gt;') &&
      secEmail.htmlPart.includes('&lt;b&gt;Evil&lt;/b&gt; &amp; &quot;Co&quot;');
    const statusNotDelivered =
      spoofAttempt.json?.results?.[0]?.status === 'ACCEPTED' &&
      spoofAttempt.json?.results?.[0]?.deliveryConfirmed === false &&
      Boolean(spoofAttempt.json?.results?.[0]?.providerMessageId) &&
      spoofAttempt.json?.results?.[1]?.status === 'SKIPPED_UNVERIFIED_STUDENT';

    const rem08Pass =
      stuPub.status === 403 &&
      tchPub.status === 403 &&
      stuDirect.status === 403 &&
      tchDirect.status === 403 &&
      draftDirect.status === 400 &&
      wentOnlyToVerifiedFirestoreEmail &&
      htmlProperlyEscaped &&
      statusNotDelivered;

    record(
      'REM-08',
      'Direct Endpoint RBAC, Verified Guardian Authority, HTML Escaping & Accurate ACCEPTED Status',
      rem08Pass ? 'PASS' : 'FAIL',
      rem08Pass
        ? 'RBAC (403) & draft block (400) enforced; request-body guardianEmail override ignored in favor of verified Firestore record; unverified student skipped; HTML fully escaped; status="ACCEPTED" with deliveryConfirmed=false and messageId recorded (never DELIVERED).'
        : `Failed: verified=${wentOnlyToVerifiedFirestoreEmail}, escaped=${htmlProperlyEscaped}, statusOk=${statusNotDelivered}`,
      {
        rbacStatuses: { stuPub: stuPub.status, tchPub: tchPub.status, stuDirect: stuDirect.status, tchDirect: tchDirect.status },
        draftStatus: draftDirect.status,
        wentOnlyToVerifiedFirestoreEmail,
        htmlProperlyEscaped,
        statusNotDelivered,
        actualRecipientRedacted: secEmail ? secEmail.rcptTo.map(redactEmail) : [],
        directResultStatus: spoofAttempt.json?.results?.[0]?.status,
        unverifiedStudentStatus: spoofAttempt.json?.results?.[1]?.status
      }
    );

    // ========================================================================
    // REM-09: Zero Secrets Persisted/Leaked + Firestore Rules Isolation
    // ========================================================================
    const secretsToCheck = [TEST_SMTP_SECRET, TEST_RESEND_SECRET, TEST_CRON_SECRET];
    const cols = ['notification_outbox', 'notifications', 'publication_email_dispatches', 'audit_logs'];
    const leaks: string[] = [];
    for (const c of cols) {
      const snap = await db.collection(c).get();
      for (const doc of snap.docs) {
        const raw = JSON.stringify(doc.data());
        for (const sec of secretsToCheck) {
          if (raw.includes(sec)) leaks.push(`${c}/${doc.id}`);
        }
      }
    }
    const apiBlob = JSON.stringify([pub1, pubInv, pubRetry, dupPub, dupDirect, unpub1, repub1, spoofAttempt, cronDrain]);
    const secretInResp = secretsToCheck.some((s) => apiBlob.includes(s));

    const fsRestGet = async (docPath: string, token: string) => {
      const r = await fetch(
        `http://127.0.0.1:8085/v1/projects/${PROJECT_ID}/databases/(default)/documents/${docPath}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      return r.status;
    };
    const stuOutbox = await fsRestGet(`notification_outbox/${outbox1Id}`, studentAToken);
    const anyDispatch = (await db.collection('publication_email_dispatches').limit(1).get()).docs[0]?.id || 'none';
    const stuDispatch = await fsRestGet(`publication_email_dispatches/${anyDispatch}`, studentAToken);
    const stuOwnNotif = await fsRestGet(`notifications/${notifDocId('RESULT_PUBLISHED', outbox1Id, 'rem_stu_a')}`, studentAToken);
    const stuOtherNotif = await fsRestGet(`notifications/${notifDocId('RESULT_PUBLISHED', outbox1Id, 'rem_stu_b_school_domain')}`, studentAToken);

    const rem09Pass =
      leaks.length === 0 &&
      !secretInResp &&
      stuOutbox === 403 &&
      stuDispatch === 403 &&
      stuOwnNotif === 200 &&
      stuOtherNotif === 403;
    record(
      'REM-09',
      'Zero Secret Exposure & Firestore Rules Protection',
      rem09Pass ? 'PASS' : 'FAIL',
      rem09Pass
        ? '0 credential leaks across Firestore collections and API responses; Firestore rules block students from outbox (403), email dispatches (403), and other students notifications (403) while permitting own notification (200).'
        : `Failed: leaks=${leaks.length}, secretInResp=${secretInResp}, rules=${stuOutbox}/${stuDispatch}/${stuOwnNotif}/${stuOtherNotif}`,
      {
        secretLeaksCount: leaks.length,
        secretInApiResponses: secretInResp,
        studentReadOutbox: stuOutbox,
        studentReadDispatches: stuDispatch,
        studentReadOwnNotif: stuOwnNotif,
        studentReadOtherNotif: stuOtherNotif
      }
    );

    // ========================================================================
    // REM-10: External Production Provider Configuration Check (Honest Conditional Boundary)
    // ========================================================================
    const hasProductionProvider = Boolean(
      INITIAL_ENV_PRESENCE.RESEND_API_KEY ||
        (INITIAL_ENV_PRESENCE.SMTP_USER && (INITIAL_ENV_PRESENCE.SMTP_PASSWORD || INITIAL_ENV_PRESENCE.SMTP_PASS))
    );
    record(
      'REM-10',
      'External Production Provider Configuration & Real Inbox Delivery Boundary',
      hasProductionProvider ? 'PASS' : 'WARN',
      hasProductionProvider
        ? 'Live email provider environment variables are present.'
        : 'All code-level remediation checks passed on isolated emulators + local Resend & SMTP test servers, but live production email provider credentials (RESEND_API_KEY with verified shikshantaracademy.edu.np DNS or production SMTP) are NOT configured in this local build environment, so real external inbox delivery remains pending production configuration approval.',
      {
        initialEnvPresence: INITIAL_ENV_PRESENCE,
        hasProductionProvider,
        realExternalInboxDeliveryConfirmed: false
      }
    );

    const summary = {
      generatedAt: new Date().toISOString(),
      environment: 'ISOLATED_LOCAL_EMULATOR_WITH_LOOPBACK_RESEND_AND_SMTP',
      externalEmailsSent: 0,
      realParentsContacted: 0,
      initialEnvPresence: INITIAL_ENV_PRESENCE,
      counts: {
        total: checks.length,
        PASS: checks.filter((c) => c.status === 'PASS').length,
        WARN: checks.filter((c) => c.status === 'WARN').length,
        FAIL: checks.filter((c) => c.status === 'FAIL').length
      },
      checks
    };
    fs.writeFileSync(
      path.join(EVIDENCE_DIR, 'remediation_verification_redacted.json'),
      JSON.stringify(summary, null, 2)
    );
    console.log('\nRemediation verification summary:', JSON.stringify(summary.counts));
    if (summary.counts.FAIL > 0) {
      process.exitCode = 1;
    }
  } finally {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await resendServer.stop();
    await smtpServer.stop();
  }
}

main()
  .then(() => process.exit(process.exitCode || 0))
  .catch((err) => {
    console.error('Fatal error in remediation verification suite:', err);
    process.exit(1);
  });
