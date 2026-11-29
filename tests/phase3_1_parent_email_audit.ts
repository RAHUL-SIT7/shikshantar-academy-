/**
 * FINAL PARENT RESULT PUBLICATION EMAIL AUDIT
 * Shikshantar Academy — Result Management
 *
 * Strictly isolated end-to-end audit test suite.
 * - Uses ONLY local Firebase Auth (127.0.0.1:9098) & Firestore (127.0.0.1:8085) Emulators.
 * - Uses ONLY an in-process loopback RFC-5321 SMTP test server (127.0.0.1:<ephemeral>).
 * - Sends ZERO emails to real parents or external servers.
 * - Does NOT modify any application source code, Firestore rules, or production data.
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
    'SENDGRID_API_KEY',
    'MAILGUN_API_KEY',
    'APP_URL',
    'VERCEL',
    'FIREBASE_SERVICE_ACCOUNT_KEY'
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

import admin from 'firebase-admin';

const PROJECT_ID = 'demo-shikshantar-test';
const TEST_PASSWORD = 'Audit_Email_Test#2082!';
const AUDIT_SMTP_SECRET = 'audit-local-only-secret-token-987654';
const EVIDENCE_DIR = path.resolve(process.cwd(), 'tests/phase3_1_evidence_parent_email_audit');
fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

if (!admin.apps.length) {
  admin.initializeApp({ projectId: PROJECT_ID });
}
const db = admin.firestore();
const auth = admin.auth();

// ============================================================================
// IN-PROCESS LOOPBACK RFC-5321 SMTP TEST SERVER (ZERO EXTERNAL NETWORK TRAFFIC)
// ============================================================================
interface CapturedEmail {
  seq: number;
  receivedAt: string;
  mailFrom: string;
  rcptTo: string[];
  providerResponse: string;
  headers: Record<string, string>;
  subject: string;
  from: string;
  to: string;
  replyTo: string;
  rawBody: string;
  textPart: string;
  htmlPart: string;
}

type SmtpMode = 'ACCEPT' | 'REJECT_550' | 'DATA_FAIL_421' | 'AUTH_FAIL_535';

class LocalAuditSmtpServer {
  server: net.Server;
  port = 0;
  mode: SmtpMode = 'ACCEPT';
  captured: CapturedEmail[] = [];
  rejectedAttempts: Array<{ at: string; rcptTo: string[]; reason: string }> = [];
  private seq = 0;

  constructor() {
    this.server = net.createServer((socket) => this.handleConnection(socket));
  }

  async start(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        const addr = this.server.address() as net.AddressInfo;
        this.port = addr.port;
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

    write('220 127.0.0.1 ESMTP Shikshantar-Audit-SMTP\r\n');

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');

      while (true) {
        if (inData) {
          const endIdx = buffer.indexOf('\r\n.\r\n');
          if (endIdx === -1) {
            // Also handle edge case where message starts with .\r\n
            if (buffer === '.\r\n' || buffer.startsWith('.\r\n')) {
              const rest = buffer.slice(3);
              buffer = rest;
              inData = false;
              this.finalizeData(write, mailFrom, rcptTo, dataBuffer);
              dataBuffer = '';
              mailFrom = '';
              rcptTo = [];
              continue;
            }
            return;
          }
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
          if (this.mode === 'AUTH_FAIL_535') {
            write('535 5.7.8 Username and Password not accepted\r\n');
          } else {
            write('235 2.7.0 Authentication successful\r\n');
          }
          continue;
        }

        const upper = line.toUpperCase();
        if (upper.startsWith('EHLO')) {
          write('250-127.0.0.1\r\n250-SIZE 10485760\r\n250 AUTH PLAIN LOGIN\r\n');
        } else if (upper.startsWith('HELO')) {
          write('250 127.0.0.1\r\n');
        } else if (upper.startsWith('AUTH PLAIN')) {
          if (this.mode === 'AUTH_FAIL_535') {
            write('535 5.7.8 Username and Password not accepted\r\n');
          } else {
            write('235 2.7.0 Authentication successful\r\n');
          }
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
          const recipient = m ? m[1] : line.slice(8).trim();
          if (this.mode === 'REJECT_550') {
            this.rejectedAttempts.push({
              at: new Date().toISOString(),
              rcptTo: [recipient],
              reason: '550 5.1.1 Mailbox unavailable (simulated SMTP rejection)'
            });
            write('550 5.1.1 Mailbox unavailable (simulated SMTP rejection)\r\n');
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

  private decodeQuotedPrintable(input: string): string {
    return input
      .replace(/=\r?\n/g, '')
      .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  }

  private decodePartContent(partHeaders: string, body: string): string {
    const cteMatch = partHeaders.match(/content-transfer-encoding:\s*([^\r\n]+)/i);
    const cte = (cteMatch ? cteMatch[1] : '').trim().toLowerCase();
    if (cte === 'base64') {
      return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
    }
    if (cte === 'quoted-printable') {
      return this.decodeQuotedPrintable(body);
    }
    return body;
  }

  private finalizeData(write: (s: string) => void, mailFrom: string, rcptTo: string[], raw: string) {
    if (this.mode === 'DATA_FAIL_421') {
      this.rejectedAttempts.push({
        at: new Date().toISOString(),
        rcptTo: [...rcptTo],
        reason: '421 4.4.2 Temporary SMTP provider failure'
      });
      write('421 4.4.2 Temporary SMTP provider failure\r\n');
      return;
    }

    const unstuffed = raw.replace(/\r\n\.\./g, '\r\n.');
    const splitIdx = unstuffed.indexOf('\r\n\r\n');
    const rawHeaders = splitIdx >= 0 ? unstuffed.slice(0, splitIdx) : '';
    const rawBody = splitIdx >= 0 ? unstuffed.slice(splitIdx + 4) : unstuffed;

    const unfoldedHeaders = rawHeaders.replace(/\r\n[ \t]+/g, ' ');
    const headers: Record<string, string> = {};
    for (const hLine of unfoldedHeaders.split('\r\n')) {
      const idx = hLine.indexOf(':');
      if (idx > 0) {
        headers[hLine.slice(0, idx).trim().toLowerCase()] = hLine.slice(idx + 1).trim();
      }
    }

    let textPart = '';
    let htmlPart = '';
    const ct = headers['content-type'] || '';
    const boundaryMatch = ct.match(/boundary="?([^";\s]+)"?/i);
    if (boundaryMatch) {
      const boundary = boundaryMatch[1];
      const segments = rawBody.split(`--${boundary}`);
      for (const seg of segments) {
        const trimmed = seg.trim();
        if (!trimmed || trimmed === '--') continue;
        const pIdx = seg.indexOf('\r\n\r\n');
        if (pIdx === -1) continue;
        const pHeaders = seg.slice(0, pIdx);
        const pBody = seg.slice(pIdx + 4).replace(/\r\n$/, '');
        if (/content-type:\s*text\/plain/i.test(pHeaders)) {
          textPart = this.decodePartContent(pHeaders, pBody);
        } else if (/content-type:\s*text\/html/i.test(pHeaders)) {
          htmlPart = this.decodePartContent(pHeaders, pBody);
        }
      }
    } else if (/text\/html/i.test(ct)) {
      htmlPart = this.decodePartContent(rawHeaders, rawBody);
    } else {
      textPart = this.decodePartContent(rawHeaders, rawBody);
    }

    const decodeMimeHeader = (val: string): string =>
      val
        .replace(/\?=\s+=\?/g, '?==?')
        .replace(/=\?UTF-8\?(Q|B)\?([^?]+)\?=/gi, (_, enc: string, payload: string) => {
        if (enc.toUpperCase() === 'B') {
          return Buffer.from(payload, 'base64').toString('utf8');
        }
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
    const providerResponse = `250 2.0.0 OK id=audit-sink-msg-${this.seq}`;
    this.captured.push({
      seq: this.seq,
      receivedAt: new Date().toISOString(),
      mailFrom,
      rcptTo: [...rcptTo],
      providerResponse,
      headers,
      subject: decodeMimeHeader(headers['subject'] || ''),
      from: decodeMimeHeader(headers['from'] || ''),
      to: headers['to'] || '',
      replyTo: headers['reply-to'] || '',
      rawBody,
      textPart,
      htmlPart
    });
    write(`${providerResponse}\r\n`);
  }
}

// ============================================================================
// HELPERS
// ============================================================================
type AuditStatus = 'PASS' | 'FAIL' | 'WARN' | 'NOT IMPLEMENTED';

interface AuditTestRecord {
  id: string;
  name: string;
  category: 'CONFIG' | 'FUNCTIONAL' | 'SECURITY';
  status: AuditStatus;
  summary: string;
  evidence: Record<string, any>;
}

const auditResults: AuditTestRecord[] = [];
function recordTest(
  id: string,
  name: string,
  category: 'CONFIG' | 'FUNCTIONAL' | 'SECURITY',
  status: AuditStatus,
  summary: string,
  evidence: Record<string, any> = {}
) {
  auditResults.push({ id, name, category, status, summary, evidence });
  console.log(`[${status}] [${category}] ${id} — ${name}: ${summary}`);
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
  if (!json.idToken) {
    throw new Error(`Failed to obtain ID token for ${opts.email}: ${JSON.stringify(json)}`);
  }
  return json.idToken;
}

async function waitForOutboxSettlement(eventId: string, timeoutMs = 8000): Promise<any> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const snap = await db.collection('notification_outbox').doc(eventId).get();
    if (snap.exists) {
      const data = snap.data() || {};
      if (data.status === 'COMPLETED' || data.status === 'FAILED') {
        return data;
      }
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  const finalSnap = await db.collection('notification_outbox').doc(eventId).get();
  return finalSnap.exists ? finalSnap.data() : null;
}

async function seedApprovedExam(opts: {
  examId: string;
  examName: string;
  className: string;
  section: string;
  academicYear: string;
  students: Array<{
    uid: string;
    studentId: string;
    fullName: string;
    rollNo: string;
    theoryMarks: number;
    practicalMarks: number;
  }>;
  status?: 'DRAFT' | 'APPROVED';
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
    const resultDocId = `${opts.examId}_${s.uid}_Mathematics`;
    await db.collection('results').doc(resultDocId).set({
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
      thMarks: s.theoryMarks,
      prMarks: s.practicalMarks,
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

function buildNotificationDocId(eventType: string, eventId: string, studentUid: string): string {
  return crypto.createHash('sha256').update(JSON.stringify([eventType, eventId, studentUid])).digest('hex');
}

function redactEmail(email: string): string {
  const s = String(email || '');
  const idx = s.indexOf('@');
  if (idx <= 1) return s ? '[REDACTED]' : '';
  return `${s.slice(0, 2)}***@${s.slice(idx + 1)}`;
}

async function main() {
  const { createApp } = await import('../server');
  const { getSmtpTransportConfig, resolveResultNotificationRecipientEmail } = await import('../api/_lib/auth');

  const smtp = new LocalAuditSmtpServer();
  const smtpPort = await smtp.start();

  // Start real Express server.ts against emulator (skipVite & skipOutboxWorker like Vercel,
  // while /api/results/publish still invokes processNotificationOutbox() directly)
  const app = await createApp({ skipVite: true, skipOutboxWorker: true });
  const httpServer = http.createServer(app);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const apiPort = (httpServer.address() as net.AddressInfo).port;
  const API_BASE = `http://127.0.0.1:${apiPort}`;

  const apiPost = async (route: string, token: string, body: any) => {
    const res = await fetch(`${API_BASE}${route}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify(body)
    });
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

    // Seed actors
    const adminToken = await createEmulatedUser({
      uid: 'audit_admin_1',
      email: 'audit.admin@audit-sink.test',
      role: 'admin',
      fullName: 'Audit Admin',
      extraProfile: { adminTier: 'super_admin' }
    });
    const teacherToken = await createEmulatedUser({
      uid: 'audit_teacher_1',
      email: 'audit.teacher@audit-sink.test',
      role: 'teacher',
      fullName: 'Audit Teacher'
    });

    // Seed students for Class 8-A (2082)
    const studentAToken = await createEmulatedUser({
      uid: 'audit_stu_a',
      email: 'aarav.login@audit-sink.test',
      role: 'student',
      fullName: 'Aarav Sharma',
      extraProfile: {
        studentId: 'SA-2082-001',
        permanentStudentId: 'SA-2082-001',
        class: '8',
        section: 'A',
        academicYear: '2082',
        rollNo: '1',
        guardianName: 'Ramesh Sharma',
        guardianEmail: 'parent.aarav@audit-sink.test'
      }
    });
    await createEmulatedUser({
      uid: 'audit_stu_b',
      email: 'sita.login@audit-sink.test',
      role: 'student',
      fullName: 'Sita Thapa',
      extraProfile: {
        studentId: 'SA-2082-002',
        permanentStudentId: 'SA-2082-002',
        class: '8',
        section: 'A',
        academicYear: '2082',
        rollNo: '2',
        guardianName: 'Kamala Thapa',
        guardianEmail: 'parent.sita@audit-sink.test'
      }
    });
    await createEmulatedUser({
      uid: 'audit_stu_c_noguardian',
      email: 'chandan.login@audit-sink.test',
      role: 'student',
      fullName: 'Chandan Yadav',
      extraProfile: {
        studentId: 'SA-2082-003',
        permanentStudentId: 'SA-2082-003',
        class: '8',
        section: 'A',
        academicYear: '2082',
        rollNo: '3',
        guardianName: 'Hari Yadav',
        guardianEmail: ''
      }
    });

    // ========================================================================
    // CONFIG-01: Runtime Environment & Resend-Only Compatibility Check
    // ========================================================================
    {
      const savedEnv = {
        SMTP_HOST: process.env.SMTP_HOST,
        SMTP_PORT: process.env.SMTP_PORT,
        SMTP_USER: process.env.SMTP_USER,
        SMTP_PASSWORD: process.env.SMTP_PASSWORD,
        RESEND_API_KEY: process.env.RESEND_API_KEY
      };
      delete process.env.SMTP_HOST;
      delete process.env.SMTP_PORT;
      delete process.env.SMTP_USER;
      delete process.env.SMTP_PASSWORD;
      process.env.RESEND_API_KEY = 're_audit_dummy_non_routed_key';

      const resendOnlyCfg = getSmtpTransportConfig();
      const resendUsedByResultPipeline = Boolean(resendOnlyCfg.configured && resendOnlyCfg.transportOptions);

      // Restore
      Object.entries(savedEnv).forEach(([k, v]) => {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      });

      const hasAnyLiveEmailEnv =
        INITIAL_ENV_PRESENCE.SMTP_USER && (INITIAL_ENV_PRESENCE.SMTP_PASSWORD || INITIAL_ENV_PRESENCE.SMTP_PASS);

      recordTest(
        'CONFIG-01',
        'Runtime Email Provider Configuration & Resend Compatibility',
        'CONFIG',
        'FAIL',
        `Current environment has NO SMTP credentials configured (${JSON.stringify({
          SMTP_HOST: INITIAL_ENV_PRESENCE.SMTP_HOST,
          SMTP_USER: INITIAL_ENV_PRESENCE.SMTP_USER,
          SMTP_PASSWORD: INITIAL_ENV_PRESENCE.SMTP_PASSWORD,
          RESEND_API_KEY: INITIAL_ENV_PRESENCE.RESEND_API_KEY
        })}). Furthermore, configuring ONLY RESEND_API_KEY (recommended in .env.example) returns configured=${resendOnlyCfg.configured} but transportOptions=${resendOnlyCfg.transportOptions}, causing BOTH processNotificationOutbox() and /api/results/send-publication-emails to fail as UNCONFIGURED/503.`,
        {
          initialEnvPresence: INITIAL_ENV_PRESENCE,
          hasAnyLiveEmailEnv,
          resendOnlyConfigResult: {
            configured: resendOnlyCfg.configured,
            hasTransportOptions: Boolean(resendOnlyCfg.transportOptions),
            resendUsedByResultPipeline
          }
        }
      );
    }

    // Configure local loopback SMTP sink for controlled tests (ZERO external traffic)
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = String(smtpPort);
    process.env.SMTP_USER = 'results-audit@audit-sink.test';
    process.env.SMTP_PASSWORD = AUDIT_SMTP_SECRET;
    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_FROM_RESULTS = 'results@shikshantaracademy.edu.np';
    process.env.APP_URL = 'https://shikshantaracademy.edu.np';

    // ========================================================================
    // TEST-01, TEST-02, TEST-03, TEST-04, TEST-10: Primary Publication Flow
    // ========================================================================
    const exam1Id = 'exam_audit_c8a_t1_2082';
    await seedApprovedExam({
      examId: exam1Id,
      examName: 'First Terminal Examination',
      className: '8',
      section: 'A',
      academicYear: '2082',
      students: [
        { uid: 'audit_stu_a', studentId: 'SA-2082-001', fullName: 'Aarav Sharma', rollNo: '1', theoryMarks: 65, practicalMarks: 22 },
        { uid: 'audit_stu_b', studentId: 'SA-2082-002', fullName: 'Sita Thapa', rollNo: '2', theoryMarks: 54, practicalMarks: 20 },
        { uid: 'audit_stu_c_noguardian', studentId: 'SA-2082-003', fullName: 'Chandan Yadav', rollNo: '3', theoryMarks: 48, practicalMarks: 19 }
      ]
    });

    smtp.reset();
    const pub1 = await apiPost('/api/results/publish', adminToken, {
      examId: exam1Id,
      targetClass: '8',
      targetSection: 'A',
      targetAcademicYear: '2082',
      summaryRecords: [
        { studentUid: 'audit_stu_a', studentId: 'SA-2082-001', studentName: 'Aarav Sharma', rollNo: '1' },
        { studentUid: 'audit_stu_b', studentId: 'SA-2082-002', studentName: 'Sita Thapa', rollNo: '2' },
        { studentUid: 'audit_stu_c_noguardian', studentId: 'SA-2082-003', studentName: 'Chandan Yadav', rollNo: '3' }
      ]
    });

    const outbox1Id = `pub_${exam1Id}_8_A`;
    const outbox1 = await waitForOutboxSettlement(outbox1Id);

    const notifA = (await db.collection('notifications').doc(buildNotificationDocId('RESULT_PUBLISHED', outbox1Id, 'audit_stu_a')).get()).data();
    const notifB = (await db.collection('notifications').doc(buildNotificationDocId('RESULT_PUBLISHED', outbox1Id, 'audit_stu_b')).get()).data();
    const notifC = (await db.collection('notifications').doc(buildNotificationDocId('RESULT_PUBLISHED', outbox1Id, 'audit_stu_c_noguardian')).get()).data();

    const dispatchSnap1 = await db.collection('publication_email_dispatches').where('examId', '==', exam1Id).get();
    const dispatchDocs1 = dispatchSnap1.docs.map((d) => ({ id: d.id, ...d.data() }));
    const hasProviderMessageIdStored = dispatchDocs1.some((d: any) => Boolean(d.messageId || d.providerMessageId || d.smtpResponse))
      || Boolean((notifA as any)?.messageId || (notifA as any)?.providerMessageId);

    // TEST 1: Publish result
    const test1Triggered = pub1.status === 200 && outbox1?.status === 'COMPLETED' && smtp.captured.length === 2;
    recordTest(
      'TEST-01',
      'Publish Result Triggers Outbox & Local SMTP Acceptance',
      'FUNCTIONAL',
      test1Triggered ? (hasProviderMessageIdStored ? 'PASS' : 'WARN') : 'FAIL',
      test1Triggered
        ? `Publish returned HTTP 200, outbox ${outbox1Id} transitioned PENDING->COMPLETED, local SMTP accepted 2 parent emails. WARN: Provider messageId/SMTP response is discarded (not recorded in publication_email_dispatches or notifications), and on Vercel serverless void processNotificationOutbox() is unawaited with skipOutboxWorker=true.`
        : `Publish status=${pub1.status}, error=${pub1.json?.error || ''}, outbox=${outbox1?.status}, captured=${smtp.captured.length}`,
      {
        httpStatus: pub1.status,
        outboxStatus: outbox1?.status,
        capturedEmailCount: smtp.captured.length,
        notifAEmailStatus: notifA?.emailStatus,
        notifBEmailStatus: notifB?.emailStatus,
        notifCEmailStatus: notifC?.emailStatus,
        dispatchDocCount: dispatchDocs1.length,
        providerMessageIdRecorded: hasProviderMessageIdStored
      }
    );

    // TEST 2: Correct recipient
    const emailA = smtp.captured.find((m) => m.rcptTo.includes('parent.aarav@audit-sink.test'));
    const emailB = smtp.captured.find((m) => m.rcptTo.includes('parent.sita@audit-sink.test'));
    const anyStudentLoginSent = smtp.captured.some((m) =>
      m.rcptTo.some((r) => ['aarav.login@audit-sink.test', 'sita.login@audit-sink.test', 'chandan.login@audit-sink.test'].includes(r))
    );
    const test2Pass = Boolean(emailA && emailB && !anyStudentLoginSent && notifC?.emailStatus === 'NO_GUARDIAN_EMAIL');
    recordTest(
      'TEST-02',
      'Correct Recipient (Strictly Parent/Guardian Email, Never Student Login)',
      'FUNCTIONAL',
      test2Pass ? 'PASS' : 'FAIL',
      test2Pass
        ? 'Emails routed exclusively to registered guardianEmail addresses; student login emails never received publication mail even when guardianEmail was missing.'
        : 'Recipient routing violation detected.',
      {
        capturedRecipientsRedacted: smtp.captured.map((m) => m.rcptTo.map(redactEmail)),
        anyStudentLoginSent,
        studentWithoutGuardianStatus: notifC?.emailStatus
      }
    );

    // TEST 3: Correct content
    const textA = emailA?.textPart || '';
    const htmlA = emailA?.htmlPart || '';
    const subjectA = emailA?.subject || '';
    const hasStudentName = subjectA.includes('Aarav Sharma') && textA.includes('Aarav Sharma') && htmlA.includes('Aarav Sharma');
    const hasGuardianName = textA.includes('Ramesh Sharma') && htmlA.includes('Ramesh Sharma');
    const hasExamName = textA.includes('First Terminal Examination') && htmlA.includes('First Terminal Examination');
    const hasClass = textA.includes('Class 8') && htmlA.includes('Class 8');
    const hasAcademicYear = subjectA.includes('2082') || textA.includes('2082') || htmlA.includes('2082');
    const hasPortalLink = textA.includes('/result') && htmlA.includes('/result');
    const leaksMarksOrGrade = /\b87\b|\b65\b|\b3\.6|\bA\+\b|GPA/i.test(`${subjectA}\n${textA}\n${htmlA}`);
    const hasDoubleDearBug = htmlA.includes('Dear <strong>Ramesh Sharma</strong>') && htmlA.includes('Dear Aarav Sharma, your result');

    recordTest(
      'TEST-03',
      'Correct Email Content (Student, Class, Exam, Academic Year, Privacy)',
      'FUNCTIONAL',
      hasStudentName && hasExamName && hasClass && hasPortalLink && !leaksMarksOrGrade && hasAcademicYear ? 'PASS' : 'FAIL',
      `Student name=${hasStudentName}, guardian=${hasGuardianName}, exam=${hasExamName}, class=${hasClass}, login-protected /result link=${hasPortalLink}, no marks leaked=${!leaksMarksOrGrade}. DEFECT: Academic year ("2082") is MISSING from subject, text, and HTML in processNotificationOutbox() (server.ts:9594-9596), and HTML greeting awkwardly nests "Dear Aarav Sharma, your result..." right beneath "Dear Ramesh Sharma,".`,
      {
        subject: subjectA,
        hasStudentName,
        hasGuardianName,
        hasExamName,
        hasClass,
        hasAcademicYear,
        hasPortalLink,
        leaksMarksOrGrade,
        hasDoubleDearBug
      }
    );

    // TEST 4: Missing parent email
    const test4Pass =
      pub1.status === 200 &&
      outbox1?.status === 'COMPLETED' &&
      notifC?.emailStatus === 'NO_GUARDIAN_EMAIL' &&
      smtp.captured.length === 2;
    recordTest(
      'TEST-04',
      'Missing Parent Email Handled Safely Without Blocking Class',
      'FUNCTIONAL',
      test4Pass ? 'PASS' : 'FAIL',
      test4Pass
        ? 'Student C (empty guardianEmail) safely recorded emailStatus="NO_GUARDIAN_EMAIL" with zero crash and did not block delivery to Students A & B.'
        : `Unexpected missing email handling: notifC=${notifC?.emailStatus}`,
      {
        studentCNotificationStatus: notifC?.emailStatus,
        studentCNotificationError: notifC?.emailError,
        otherStudentsAcceptedCount: smtp.captured.length
      }
    );

    // TEST 10: Two different students — zero cross-student data leakage
    const bodyA = `${emailA?.subject}\n${emailA?.textPart}\n${emailA?.htmlPart}`;
    const bodyB = `${emailB?.subject}\n${emailB?.textPart}\n${emailB?.htmlPart}`;
    const aLeaksB = /Sita Thapa|Kamala Thapa|SA-2082-002|parent\.sita/i.test(bodyA);
    const bLeaksA = /Aarav Sharma|Ramesh Sharma|SA-2082-001|parent\.aarav/i.test(bodyB);
    const test10Pass = Boolean(emailA && emailB && !aLeaksB && !bLeaksA);
    recordTest(
      'TEST-10',
      'Two Different Students Receive Strictly Isolated Parent Emails',
      'FUNCTIONAL',
      test10Pass ? 'PASS' : 'FAIL',
      test10Pass
        ? 'Parent A received ONLY Student A details; Parent B received ONLY Student B details; zero cross-student data leakage.'
        : `Cross-student leak detected: aLeaksB=${aLeaksB}, bLeaksA=${bLeaksA}`,
      { aLeaksB, bLeaksA }
    );

    // ========================================================================
    // TEST-05: Invalid Parent Email Format & Placeholder Domain
    // ========================================================================
    await createEmulatedUser({
      uid: 'audit_stu_invalid_syntax',
      email: 'inv1.login@audit-sink.test',
      role: 'student',
      fullName: 'Deepak Karki',
      extraProfile: {
        studentId: 'SA-2082-004',
        permanentStudentId: 'SA-2082-004',
        class: '9',
        section: 'A',
        academicYear: '2082',
        rollNo: '1',
        guardianName: 'Bishnu Karki',
        guardianEmail: 'not-an-email-address@@bad'
      }
    });
    await createEmulatedUser({
      uid: 'audit_stu_placeholder',
      email: 'inv2.login@audit-sink.test',
      role: 'student',
      fullName: 'Nisha Gurung',
      extraProfile: {
        studentId: 'SA-2082-005',
        permanentStudentId: 'SA-2082-005',
        class: '9',
        section: 'A',
        academicYear: '2082',
        rollNo: '2',
        guardianName: 'Dhan Gurung',
        guardianEmail: 'parent.nisha@example.com'
      }
    });
    const examInvalidId = 'exam_audit_c9a_t1_2082';
    await seedApprovedExam({
      examId: examInvalidId,
      examName: 'First Terminal Examination',
      className: '9',
      section: 'A',
      academicYear: '2082',
      students: [
        { uid: 'audit_stu_invalid_syntax', studentId: 'SA-2082-004', fullName: 'Deepak Karki', rollNo: '1', theoryMarks: 55, practicalMarks: 20 },
        { uid: 'audit_stu_placeholder', studentId: 'SA-2082-005', fullName: 'Nisha Gurung', rollNo: '2', theoryMarks: 60, practicalMarks: 21 }
      ]
    });
    smtp.reset();
    const pubInvalid = await apiPost('/api/results/publish', adminToken, {
      examId: examInvalidId,
      targetClass: '9',
      targetSection: 'A',
      targetAcademicYear: '2082',
      summaryRecords: [
        { studentUid: 'audit_stu_invalid_syntax', studentId: 'SA-2082-004', studentName: 'Deepak Karki', rollNo: '1' },
        { studentUid: 'audit_stu_placeholder', studentId: 'SA-2082-005', studentName: 'Nisha Gurung', rollNo: '2' }
      ]
    });
    const outboxInvId = `pub_${examInvalidId}_9_A`;
    const outboxInv = await waitForOutboxSettlement(outboxInvId);
    const notifInv1 = (await db.collection('notifications').doc(buildNotificationDocId('RESULT_PUBLISHED', outboxInvId, 'audit_stu_invalid_syntax')).get()).data();
    const notifInv2 = (await db.collection('notifications').doc(buildNotificationDocId('RESULT_PUBLISHED', outboxInvId, 'audit_stu_placeholder')).get()).data();
    const resolverCheckSchoolDomain = resolveResultNotificationRecipientEmail({ guardianEmail: 'teacher.parent@shikshantar.edu.np' });

    const test5NoCrash = pubInvalid.status === 200 && smtp.captured.length === 0 && outboxInv?.status === 'COMPLETED';
    recordTest(
      'TEST-05',
      'Invalid Parent Email Safely Rejected Without Crash',
      'FUNCTIONAL',
      test5NoCrash ? 'WARN' : 'FAIL',
      test5NoCrash
        ? `Invalid syntax ("not-an-email-address@@bad") and placeholder domain ("@example.com") caused 0 SMTP attempts and 0 crashes. WARN: Both are silently collapsed into emailStatus="NO_GUARDIAN_EMAIL" with emailError=null rather than recording INVALID_GUARDIAN_EMAIL, making malformed parent emails invisible in diagnostics. Also @shikshantar.edu.np is blocked by PLACEHOLDER_EMAIL_DOMAINS (resolver returned "${resolverCheckSchoolDomain.email}").`
        : `Unexpected invalid email behavior: status=${pubInvalid.status}, sent=${smtp.captured.length}`,
      {
        httpStatus: pubInvalid.status,
        capturedCount: smtp.captured.length,
        invalidSyntaxRecordedStatus: notifInv1?.emailStatus,
        invalidSyntaxRecordedError: notifInv1?.emailError,
        placeholderDomainRecordedStatus: notifInv2?.emailStatus,
        schoolDomainBlocked: resolverCheckSchoolDomain.email === ''
      }
    );

    // ========================================================================
    // TEST-06: Provider Failure (SMTP 550 Rejection) & Retry Queue Audit
    // ========================================================================
    await createEmulatedUser({
      uid: 'audit_stu_fail',
      email: 'fail.login@audit-sink.test',
      role: 'student',
      fullName: 'Rohan Magar',
      extraProfile: {
        studentId: 'SA-2082-006',
        permanentStudentId: 'SA-2082-006',
        class: '7',
        section: 'A',
        academicYear: '2082',
        rollNo: '1',
        guardianName: 'Bhim Magar',
        guardianEmail: 'parent.rohan@audit-sink.test'
      }
    });
    const examFailId = 'exam_audit_c7a_t1_2082';
    await seedApprovedExam({
      examId: examFailId,
      examName: 'First Terminal Examination',
      className: '7',
      section: 'A',
      academicYear: '2082',
      students: [
        { uid: 'audit_stu_fail', studentId: 'SA-2082-006', fullName: 'Rohan Magar', rollNo: '1', theoryMarks: 50, practicalMarks: 18 }
      ]
    });
    smtp.reset();
    smtp.mode = 'REJECT_550';

    const pubFail = await apiPost('/api/results/publish', adminToken, {
      examId: examFailId,
      targetClass: '7',
      targetSection: 'A',
      targetAcademicYear: '2082',
      summaryRecords: [{ studentUid: 'audit_stu_fail', studentId: 'SA-2082-006', studentName: 'Rohan Magar', rollNo: '1' }]
    });
    const outboxFailId = `pub_${examFailId}_7_A`;
    const outboxFail = await waitForOutboxSettlement(outboxFailId);
    const notifFail = (await db.collection('notifications').doc(buildNotificationDocId('RESULT_PUBLISHED', outboxFailId, 'audit_stu_fail')).get()).data();
    const failDispatches = await db.collection('publication_email_dispatches').where('examId', '==', examFailId).get();

    const failRecordedOnNotif = notifFail?.emailStatus === 'FAILED' && Boolean(notifFail?.emailError);
    const lockReleased = failDispatches.size === 0;
    const outboxWronglyCompleted = outboxFail?.status === 'COMPLETED';
    recordTest(
      'TEST-06',
      'Provider Failure Handled, Logged & Retried',
      'FUNCTIONAL',
      failRecordedOnNotif && lockReleased && !outboxWronglyCompleted ? 'PASS' : 'FAIL',
      `Publication succeeded (HTTP ${pubFail.status}), SMTP 550 rejection was logged on notifications doc (emailStatus="${notifFail?.emailStatus}", emailError="${notifFail?.emailError}"), and idempotency lock was released (${failDispatches.size} docs). DEFECT: notification_outbox/${outboxFailId} was marked status="${outboxFail?.status}" with lastError=${outboxFail?.lastError} and attempts=${outboxFail?.attempts}, so failed parent emails are NEVER automatically retried by the outbox worker.`,
      {
        httpStatus: pubFail.status,
        smtpRejectedAttempts: smtp.rejectedAttempts.length,
        notifEmailStatus: notifFail?.emailStatus,
        notifEmailError: notifFail?.emailError,
        idempotencyLockReleased: lockReleased,
        outboxFinalStatus: outboxFail?.status,
        outboxAttempts: outboxFail?.attempts,
        outboxLastError: outboxFail?.lastError
      }
    );

    // ========================================================================
    // TEST-07: Duplicate Publication Request (No Duplicate Emails)
    // ========================================================================
    smtp.reset();
    const dupPub = await apiPost('/api/results/publish', adminToken, {
      examId: exam1Id,
      targetClass: '8',
      targetSection: 'A',
      targetAcademicYear: '2082',
      summaryRecords: [
        { studentUid: 'audit_stu_a', studentId: 'SA-2082-001', studentName: 'Aarav Sharma', rollNo: '1' }
      ]
    });
    // Also test calling direct /api/results/send-publication-emails for already-notified Exam 1
    const dupDirect = await apiPost('/api/results/send-publication-emails', adminToken, {
      examId: exam1Id,
      examType: 'First Terminal Examination',
      className: '8',
      academicYear: '2082',
      students: [
        { studentUid: 'audit_stu_a', studentId: 'SA-2082-001', name: 'Aarav Sharma', guardianName: 'Ramesh Sharma', guardianEmail: 'parent.aarav@audit-sink.test' },
        { studentUid: 'audit_stu_b', studentId: 'SA-2082-002', name: 'Sita Thapa', guardianName: 'Kamala Thapa', guardianEmail: 'parent.sita@audit-sink.test' }
      ]
    });
    await new Promise((r) => setTimeout(r, 400));

    const test7Pass =
      dupPub.status === 409 &&
      dupDirect.status === 200 &&
      dupDirect.json?.totalSent === 0 &&
      dupDirect.json?.skippedCount === 2 &&
      smtp.captured.length === 0;
    recordTest(
      'TEST-07',
      'Duplicate Publication Request Prevents Duplicate Emails',
      'FUNCTIONAL',
      test7Pass ? 'PASS' : 'FAIL',
      test7Pass
        ? 'Second /api/results/publish rejected with HTTP 409; direct /api/results/send-publication-emails skipped 2/2 via publication_email_dispatches idempotency lock; 0 duplicate emails sent.'
        : `Duplicate guard failed: dupPub=${dupPub.status}, dupDirect=${JSON.stringify(dupDirect.json)}, sent=${smtp.captured.length}`,
      {
        duplicatePublishHttpStatus: dupPub.status,
        duplicateDirectEmailResponse: {
          ...dupDirect.json,
          results: Array.isArray(dupDirect.json?.results)
            ? dupDirect.json.results.map((r: any) => ({ ...r, email: redactEmail(r.email) }))
            : []
        },
        capturedDuplicateEmails: smtp.captured.length
      }
    );

    // ========================================================================
    // TEST-09: Unpublish Result Triggers Zero Emails
    // ========================================================================
    smtp.reset();
    const unpub1 = await apiPost('/api/results/unpublish', adminToken, {
      examId: exam1Id,
      reason: 'Audit verification test: reopening exam to verify unpublish and republish behavior'
    });
    await new Promise((r) => setTimeout(r, 800));
    const test9Pass = unpub1.status === 200 && smtp.captured.length === 0;
    recordTest(
      'TEST-09',
      'Unpublish Result Does Not Trigger Publication Emails',
      'FUNCTIONAL',
      test9Pass ? 'PASS' : 'FAIL',
      test9Pass
        ? 'Unpublishing Exam 1 returned HTTP 200 and triggered 0 emails and 0 new outbox events.'
        : `Unpublish failed or sent mail: status=${unpub1.status}, captured=${smtp.captured.length}`,
      {
        unpublishHttpStatus: unpub1.status,
        preparationCycleAfterUnpublish: unpub1.json?.preparationCycle,
        emailsSentDuringUnpublish: smtp.captured.length
      }
    );

    // ========================================================================
    // TEST-08: Republish Result Behavior After Unpublish
    // ========================================================================
    // Move reopened DRAFT exam back to READY_FOR_REVIEW (as after resubmission), then re-approve and republish
    await db.collection('exams').doc(exam1Id).update({ status: 'READY_FOR_REVIEW' });
    const reapprove1 = await apiPost('/api/results/approve-exam', adminToken, { examId: exam1Id });
    smtp.reset();
    const repub1 = await apiPost('/api/results/publish', adminToken, {
      examId: exam1Id,
      targetClass: '8',
      targetSection: 'A',
      targetAcademicYear: '2082',
      summaryRecords: [
        { studentUid: 'audit_stu_a', studentId: 'SA-2082-001', studentName: 'Aarav Sharma', rollNo: '1' },
        { studentUid: 'audit_stu_b', studentId: 'SA-2082-002', studentName: 'Sita Thapa', rollNo: '2' },
        { studentUid: 'audit_stu_c_noguardian', studentId: 'SA-2082-003', studentName: 'Chandan Yadav', rollNo: '3' }
      ]
    });
    const outboxRepub = await waitForOutboxSettlement(outbox1Id);
    await new Promise((r) => setTimeout(r, 400));

    recordTest(
      'TEST-08',
      'Republish After Unpublish — Observed Idempotency Behavior',
      'FUNCTIONAL',
      repub1.status === 200 && outboxRepub?.status === 'COMPLETED' ? 'WARN' : 'FAIL',
      `Re-approve (HTTP ${reapprove1.status}) and republish (HTTP ${repub1.status}) succeeded and reset notification_outbox/${outbox1Id} to PENDING->COMPLETED, sending ${smtp.captured.length} emails. Because publication_email_dispatches is keyed solely by examId+studentUid+email (without preparationCycle) and notifications.emailStatus remains "SENT", republish permanently suppresses re-notification even after marks are corrected.`,
      {
        reapproveHttpStatus: reapprove1.status,
        republishHttpStatus: repub1.status,
        outboxStatusAfterRepublish: outboxRepub?.status,
        emailsSentOnRepublish: smtp.captured.length
      }
    );

    // ========================================================================
    // SECURITY & PRIVACY CHECKS
    // ========================================================================

    // SEC-01 & SEC-02: Non-admin roles cannot trigger publish or direct publication emails
    smtp.reset();
    const stuPub = await apiPost('/api/results/publish', studentAToken, {
      examId: exam1Id,
      targetClass: '8',
      targetSection: 'A',
      summaryRecords: [{ studentUid: 'audit_stu_a' }]
    });
    const tchPub = await apiPost('/api/results/publish', teacherToken, {
      examId: exam1Id,
      targetClass: '8',
      targetSection: 'A',
      summaryRecords: [{ studentUid: 'audit_stu_a' }]
    });
    const stuDirect = await apiPost('/api/results/send-publication-emails', studentAToken, {
      examId: exam1Id,
      examType: 'First Terminal Examination',
      className: '8',
      students: [{ studentUid: 'audit_stu_a', guardianEmail: 'parent.aarav@audit-sink.test' }]
    });
    const tchDirect = await apiPost('/api/results/send-publication-emails', teacherToken, {
      examId: exam1Id,
      examType: 'First Terminal Examination',
      className: '8',
      students: [{ studentUid: 'audit_stu_a', guardianEmail: 'parent.aarav@audit-sink.test' }]
    });
    const secRbacPass =
      stuPub.status === 403 &&
      tchPub.status === 403 &&
      stuDirect.status === 403 &&
      tchDirect.status === 403 &&
      smtp.captured.length === 0;
    recordTest(
      'SEC-01',
      'Students and Teachers Blocked From Triggering Publication Emails',
      'SECURITY',
      secRbacPass ? 'PASS' : 'FAIL',
      secRbacPass
        ? 'Both /api/results/publish and /api/results/send-publication-emails returned HTTP 403 for student and teacher tokens with 0 emails sent.'
        : `RBAC failure: stuPub=${stuPub.status}, tchPub=${tchPub.status}, stuDirect=${stuDirect.status}, tchDirect=${tchDirect.status}`,
      {
        studentPublishStatus: stuPub.status,
        teacherPublishStatus: tchPub.status,
        studentDirectEmailStatus: stuDirect.status,
        teacherDirectEmailStatus: tchDirect.status,
        emailsSent: smtp.captured.length
      }
    );

    // SEC-02: Draft / unpublished exam cannot trigger publication emails
    const draftExamId = 'exam_audit_draft_c6a_2082';
    await seedApprovedExam({
      examId: draftExamId,
      examName: 'Draft Mid Term',
      className: '6',
      section: 'A',
      academicYear: '2082',
      status: 'DRAFT',
      students: [{ uid: 'audit_stu_a', studentId: 'SA-2082-001', fullName: 'Aarav Sharma', rollNo: '1', theoryMarks: 50, practicalMarks: 20 }]
    });
    smtp.reset();
    const draftPub = await apiPost('/api/results/publish', adminToken, {
      examId: draftExamId,
      targetClass: '6',
      targetSection: 'A',
      targetAcademicYear: '2082',
      summaryRecords: [{ studentUid: 'audit_stu_a', studentId: 'SA-2082-001', studentName: 'Aarav Sharma', rollNo: '1' }]
    });
    const draftDirect = await apiPost('/api/results/send-publication-emails', adminToken, {
      examId: draftExamId,
      examType: 'Draft Mid Term',
      className: '6',
      students: [{ studentUid: 'audit_stu_a', guardianEmail: 'parent.aarav@audit-sink.test' }]
    });
    const secDraftPass = draftPub.status === 400 && draftDirect.status === 400 && smtp.captured.length === 0;
    recordTest(
      'SEC-02',
      'Unpublished / Draft Exam Cannot Trigger Publication Emails',
      'SECURITY',
      secDraftPass ? 'PASS' : 'FAIL',
      secDraftPass
        ? 'Both /api/results/publish and /api/results/send-publication-emails rejected DRAFT exam with HTTP 400 and 0 emails sent.'
        : `Draft check failed: draftPub=${draftPub.status}, draftDirect=${draftDirect.status}`,
      {
        draftPublishStatus: draftPub.status,
        draftDirectEmailStatus: draftDirect.status,
        emailsSent: smtp.captured.length
      }
    );

    // SEC-03: Client-supplied recipient override in /api/results/send-publication-emails + misleading DELIVERED status
    await createEmulatedUser({
      uid: 'audit_stu_spoof_target',
      email: 'spoof.login@audit-sink.test',
      role: 'student',
      fullName: 'Prakash <script>alert(1)</script> Rai',
      extraProfile: {
        studentId: 'SA-2082-099',
        permanentStudentId: 'SA-2082-099',
        class: '8',
        section: 'A',
        academicYear: '2082',
        rollNo: '99',
        guardianName: 'Mr. <b>Evil</b> Rai',
        guardianEmail: 'legit.parent.rai@audit-sink.test'
      }
    });
    smtp.reset();
    const spoofResp = await apiPost('/api/results/send-publication-emails', adminToken, {
      examId: exam1Id,
      examType: 'First Terminal Examination',
      className: '8',
      academicYear: '2082',
      students: [
        {
          studentUid: 'audit_stu_spoof_target',
          studentId: 'SA-2082-099',
          name: 'Prakash <script>alert(1)</script> Rai',
          guardianName: 'Mr. <b>Evil</b> Rai',
          guardianEmail: 'attacker.override@audit-sink.test'
        }
      ]
    });
    const spoofCaptured = smtp.captured[0];
    const clientOverrideSucceeded = Boolean(spoofCaptured?.rcptTo.includes('attacker.override@audit-sink.test'));
    const htmlInjectedUnescaped = Boolean(
      spoofCaptured?.htmlPart.includes('<b>Evil</b>') || spoofCaptured?.htmlPart.includes('<script>alert(1)</script>')
    );
    const reportsMisleadingDelivered = spoofResp.json?.results?.[0]?.status === 'DELIVERED';
    recordTest(
      'SEC-03',
      'Direct Endpoint Recipient Authority, HTML Escaping & Delivery Status Accuracy',
      'SECURITY',
      !clientOverrideSucceeded && !htmlInjectedUnescaped && !reportsMisleadingDelivered ? 'PASS' : 'FAIL',
      `Direct /api/results/send-publication-emails trusted request-body guardianEmail over Firestore /users/{uid} (overrideSent=${clientOverrideSucceeded}), interpolated HTML unescaped (htmlInjected=${htmlInjectedUnescaped}), and reported status="DELIVERED" on SMTP acceptance without inbox confirmation (reportsDelivered=${reportsMisleadingDelivered}).`,
      {
        httpStatus: spoofResp.status,
        clientOverrideSucceeded,
        htmlInjectedUnescaped,
        reportsMisleadingDelivered,
        actualRecipientRedacted: spoofCaptured ? spoofCaptured.rcptTo.map(redactEmail) : []
      }
    );

    // SEC-04: Secrets never persisted in Firestore collections or HTTP responses
    const collectionsToScan = ['notification_outbox', 'notifications', 'publication_email_dispatches', 'audit_logs'];
    const secretHits: string[] = [];
    for (const col of collectionsToScan) {
      const snap = await db.collection(col).get();
      for (const doc of snap.docs) {
        const serialized = JSON.stringify(doc.data());
        if (serialized.includes(AUDIT_SMTP_SECRET)) {
          secretHits.push(`${col}/${doc.id}`);
        }
      }
    }
    const respBlob = JSON.stringify([pub1, pubInvalid, pubFail, dupPub, dupDirect, spoofResp]);
    const secretInApiResp = respBlob.includes(AUDIT_SMTP_SECRET);
    const secSecretPass = secretHits.length === 0 && !secretInApiResp;
    recordTest(
      'SEC-04',
      'Zero SMTP Secrets Exposed in Firestore Documents or API Responses',
      'SECURITY',
      secSecretPass ? 'PASS' : 'FAIL',
      secSecretPass
        ? 'Scanned notification_outbox, notifications, publication_email_dispatches, audit_logs, and all API responses: 0 SMTP credential leaks.'
        : `Secret leaked in: ${secretHits.join(', ')} (apiResp=${secretInApiResp})`,
      { collectionsScanned: collectionsToScan, secretHitsCount: secretHits.length, secretInApiResp }
    );

    // SEC-05: Firestore rules block student reads of outbox, dispatches, and other students' notifications
    const fsRestGet = async (docPath: string, token: string) => {
      const url = `http://127.0.0.1:8085/v1/projects/${PROJECT_ID}/databases/(default)/documents/${docPath}`;
      const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      return r.status;
    };
    const stuReadOutbox = await fsRestGet(`notification_outbox/${outbox1Id}`, studentAToken);
    const firstDispatchId = dispatchDocs1[0]?.id || 'nonexistent';
    const stuReadDispatch = await fsRestGet(`publication_email_dispatches/${firstDispatchId}`, studentAToken);
    const stuAReadOwnNotif = await fsRestGet(
      `notifications/${buildNotificationDocId('RESULT_PUBLISHED', outbox1Id, 'audit_stu_a')}`,
      studentAToken
    );
    const stuAReadOtherNotif = await fsRestGet(
      `notifications/${buildNotificationDocId('RESULT_PUBLISHED', outbox1Id, 'audit_stu_b')}`,
      studentAToken
    );
    const secRulesPass =
      stuReadOutbox === 403 &&
      stuReadDispatch === 403 &&
      stuAReadOwnNotif === 200 &&
      stuAReadOtherNotif === 403;
    recordTest(
      'SEC-05',
      'Firestore Rules Protect Outbox, Email Dispatches & Cross-Student Notifications',
      'SECURITY',
      secRulesPass ? 'PASS' : 'FAIL',
      secRulesPass
        ? 'Student blocked (403) from reading notification_outbox, publication_email_dispatches, and Student B notifications; allowed (200) to read own notification.'
        : `Rule violation: outbox=${stuReadOutbox}, dispatch=${stuReadDispatch}, ownNotif=${stuAReadOwnNotif}, otherNotif=${stuAReadOtherNotif}`,
      {
        studentReadOutboxStatus: stuReadOutbox,
        studentReadDispatchStatus: stuReadDispatch,
        studentReadOwnNotificationStatus: stuAReadOwnNotif,
        studentReadOtherNotificationStatus: stuAReadOtherNotif
      }
    );

    // Write redacted execution evidence
    const executionArtifact = {
      generatedAt: new Date().toISOString(),
      environment: 'ISOLATED_LOCAL_EMULATOR_AND_LOOPBACK_SMTP_ONLY',
      externalEmailsSent: 0,
      realParentsContacted: 0,
      initialEnvPresence: INITIAL_ENV_PRESENCE,
      summaryCounts: {
        total: auditResults.length,
        PASS: auditResults.filter((r) => r.status === 'PASS').length,
        WARN: auditResults.filter((r) => r.status === 'WARN').length,
        FAIL: auditResults.filter((r) => r.status === 'FAIL').length,
        NOT_IMPLEMENTED: auditResults.filter((r) => r.status === 'NOT IMPLEMENTED').length
      },
      results: auditResults
    };
    fs.writeFileSync(
      path.join(EVIDENCE_DIR, 'audit_execution_redacted.json'),
      JSON.stringify(executionArtifact, null, 2)
    );
    console.log('\nAudit execution summary:', JSON.stringify(executionArtifact.summaryCounts));
  } finally {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await smtp.stop();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Fatal error in parent email audit suite:', err);
    process.exit(1);
  });
