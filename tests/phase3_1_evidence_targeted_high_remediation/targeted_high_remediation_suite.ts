/**
 * TARGETED HIGH-SEVERITY REMEDIATION VERIFICATION SUITE
 * Shikshantar Academy ERP
 *
 * Independently verifies both high-severity defect fixes from:
 *   tests/phase3_1_evidence_final_adversarial_audit/final_adversarial_audit_report.md
 *
 *   1. DEF-P4-TEACHER-NOTICE-IDOR  (GET /api/student/published-results & GET /api/student/publication-notices)
 *   2. DEF-P3-SWEEP-RETRY-STRANDED (guardian_email_digests retryable FAILED recovery, backoff, maxAttempts, concurrency, unpublish safety)
 *
 * Runs strictly against local Firebase Emulators (Auth 127.0.0.1:9098, Firestore 127.0.0.1:8085, project demo-shikshantar-test)
 * and in-process loopback Resend HTTP + RFC-5321 SMTP test mailboxes. Zero external network traffic.
 */

import http from 'http';
import net from 'net';
import fs from 'fs';
import path from 'path';
import admin from 'firebase-admin';

const EVIDENCE_DIR = path.join(process.cwd(), 'tests', 'phase3_1_evidence_targeted_high_remediation');
fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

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
process.env.OUTBOX_RETRY_BASE_MS = '20';
process.env.OUTBOX_PROCESSING_LEASE_MS = '120';
process.env.CRON_SECRET = 'remediation_verify_cron_secret_0123456789';

type CheckStatus = 'PASS' | 'FAIL';

interface CheckRecord {
  id: string;
  defect: 'DEF-P4-TEACHER-NOTICE-IDOR' | 'DEF-P3-SWEEP-RETRY-STRANDED';
  title: string;
  status: CheckStatus;
  details: string;
  evidence?: Record<string, any>;
}

const checks: CheckRecord[] = [];

function recordCheck(
  id: string,
  defect: 'DEF-P4-TEACHER-NOTICE-IDOR' | 'DEF-P3-SWEEP-RETRY-STRANDED',
  title: string,
  pass: boolean,
  details: string,
  evidence?: Record<string, any>
) {
  const status: CheckStatus = pass ? 'PASS' : 'FAIL';
  checks.push({ id, defect, title, status, details, evidence });
  console.log(`[${status}] ${id} (${defect}): ${title} — ${details}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- LOOPBACK MOCK RESEND HTTP SERVER ---
type ResendMode = 'ACCEPT' | 'FAIL_503' | 'FAIL_400_PERM' | 'BOUNCE_422';
let resendMode: ResendMode = 'ACCEPT';
let resendDelayMs = 0;
let resendCaptured: Array<{
  id: string;
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
  receivedAt: string;
}> = [];
let resendRequests = 0;

function startMockResend(): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const respond = () => {
          resendRequests++;
          if (resendMode === 'FAIL_503') {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'Mock Resend 503 transient outage' }));
            return;
          }
          if (resendMode === 'FAIL_400_PERM') {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'Mock Resend 400 permanent validation failure' }));
            return;
          }
          if (resendMode === 'BOUNCE_422') {
            res.writeHead(422, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ message: 'Mock Resend 422 recipient mailbox does not exist' }));
            return;
          }
          let parsed: any = {};
          try {
            parsed = JSON.parse(body || '{}');
          } catch {}
          const id = `re_rem_${resendCaptured.length + 1}`;
          resendCaptured.push({
            id,
            from: String(parsed.from || ''),
            to: Array.isArray(parsed.to) ? parsed.to : [String(parsed.to || '')],
            subject: String(parsed.subject || ''),
            text: String(parsed.text || ''),
            html: String(parsed.html || ''),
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

// --- LOOPBACK MOCK RFC-5321 SMTP SERVER ---
type SmtpMode = 'ACCEPT' | 'TEMP_FAIL_421' | 'REJECT_550';
let smtpMode: SmtpMode = 'ACCEPT';
let smtpCaptured: Array<{
  id: string;
  from: string;
  to: string[];
  subject: string;
  raw: string;
  receivedAt: string;
}> = [];
let smtpRequests = 0;

function startMockSmtp(): Promise<{ server: net.Server; port: number }> {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => {
      let inData = false;
      let buf = '';
      let mailFrom = '';
      const rcptTo: string[] = [];
      let dataLines: string[] = [];
      socket.write('220 rem-smtp.local ESMTP\r\n');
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
              smtpRequests++;
              const raw = dataLines.join('\r\n');
              dataLines = [];
              if (smtpMode === 'TEMP_FAIL_421') socket.write('421 4.7.0 Temp SMTP failure\r\n');
              else if (smtpMode === 'REJECT_550') socket.write('550 5.1.1 Permanent SMTP reject\r\n');
              else {
                const id = `<smtp-rem-${smtpCaptured.length + 1}@rem-smtp.local>`;
                const subj = (raw.match(/^Subject:\s*(.*)$/im) || [])[1] || '';
                smtpCaptured.push({
                  id,
                  from: mailFrom,
                  to: [...rcptTo],
                  subject: subj.trim(),
                  raw,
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
          if (u.startsWith('EHLO') || u.startsWith('HELO')) {
            socket.write('250-rem-smtp.local\r\n250-AUTH PLAIN LOGIN\r\n250 OK\r\n');
          } else if (u.startsWith('AUTH')) {
            socket.write('235 OK\r\n');
          } else if (u.startsWith('MAIL FROM:')) {
            mailFrom = line.slice(10).trim().replace(/^<|>$/g, '');
            socket.write('250 OK\r\n');
          } else if (u.startsWith('RCPT TO:')) {
            const addr = line.slice(8).trim().replace(/^<|>$/g, '');
            if (smtpMode === 'REJECT_550') {
              smtpRequests++;
              socket.write('550 5.1.1 Permanent mailbox bounce\r\n');
            } else if (smtpMode === 'TEMP_FAIL_421') {
              smtpRequests++;
              socket.write('421 4.7.0 Temporary SMTP failure\r\n');
            } else {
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

async function clearEmulators() {
  await fetch(`http://${FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`, {
    method: 'DELETE'
  });
  await fetch(`http://${AUTH_EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/accounts`, {
    method: 'DELETE'
  });
}

async function createAuthUser(email: string, password: string, uid: string): Promise<{ uid: string; idToken: string }> {
  await admin.auth().createUser({ uid, email, password });
  const r = await fetch(`http://${AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true })
  });
  const j: any = await r.json();
  if (!r.ok || !j.idToken) throw new Error(`Auth signIn failed (${email}): ${JSON.stringify(j)}`);
  return { uid, idToken: j.idToken };
}

async function api(
  baseUrl: string,
  method: string,
  route: string,
  token?: string | null,
  body?: any,
  extraHeaders?: Record<string, string>
) {
  const headers: Record<string, string> = { ...(extraHeaders || {}) };
  if (body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const rawBody = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    ...(rawBody !== undefined ? { body: rawBody } : {})
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, text };
}

async function seedYear(db: admin.firestore.Firestore, year: string, status: 'ACTIVE' | 'ARCHIVED' = 'ACTIVE') {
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
    guardianEmail?: string;
    loginEmail?: string;
    status?: string;
    enrollmentStatus?: string;
  }
) {
  const year = p.academicYear || '2082';
  const section = p.section || 'A';
  await db.collection('users').doc(p.uid).set({
    uid: p.uid,
    role: 'student',
    fullName: p.name,
    name: p.name,
    studentId: p.studentId,
    permanentStudentId: p.studentId,
    class: p.className,
    section,
    academicYear: year,
    canonicalAcademicYearId: year,
    rollNo: p.rollNo || '1',
    guardianName: p.guardianName || 'Guardian',
    guardianEmail: p.guardianEmail || `${p.uid}.parent@example.edu.np`,
    email: p.loginEmail || `${p.uid}@student.shikshantar.edu.np`,
    status: p.status || 'ACTIVE',
    enrollmentStatus: p.enrollmentStatus || 'ACTIVE',
    createdAt: new Date().toISOString()
  });
  await db.collection('student_enrollments').doc(`${p.uid}_${year}`).set({
    studentUid: p.uid,
    studentId: p.studentId,
    studentName: p.name,
    class: p.className,
    className: p.className,
    section,
    academicYear: year,
    canonicalAcademicYearId: year,
    bsYear: Number(year),
    rollNo: p.rollNo || '1',
    status: p.enrollmentStatus || p.status || 'ACTIVE',
    createdAt: new Date().toISOString()
  });
}

async function seedPublishedExamAndNotice(
  db: admin.firestore.Firestore,
  p: {
    examId: string;
    examName: string;
    className: string;
    section: string;
    academicYear: string;
    studentUid: string;
    studentId: string;
    studentName: string;
    guardianName: string;
    subjects: Record<string, { obtained: number; fullMarks: number; thMarks: number; prMarks: number; thFull: number; prFull: number }>;
  }
) {
  const now = new Date().toISOString();
  const highestMarks: Record<string, number> = {};
  const classAverages: Record<string, number> = {};
  let total = 0;
  let fullTotal = 0;
  for (const [subName, m] of Object.entries(p.subjects)) {
    highestMarks[subName] = Math.min(m.fullMarks, m.obtained + 5);
    classAverages[subName] = Math.max(0, m.obtained - 4);
    total += m.obtained;
    fullTotal += m.fullMarks;
  }

  await db.collection('exams').doc(p.examId).set({
    id: p.examId,
    name: p.examName,
    examType: p.examName,
    class: p.className,
    section: p.section,
    academicYear: p.academicYear,
    canonicalAcademicYearId: p.academicYear,
    published: true,
    status: 'PUBLISHED',
    preparationCycle: 1,
    highestMarks,
    classAverages,
    publishedAt: now,
    updatedAt: now
  });

  for (const [subName, m] of Object.entries(p.subjects)) {
    const subjKey = subName.toLowerCase().replace(/[^a-z0-9]+/g, '_');
    await db
      .collection('results_secure')
      .doc(p.studentUid)
      .collection('records')
      .doc(`${p.examId}_${subjKey}`)
      .set({
        examId: p.examId,
        examType: p.examName,
        academicYear: p.academicYear,
        canonicalAcademicYearId: p.academicYear,
        class: p.className,
        section: p.section,
        studentUid: p.studentUid,
        studentName: p.studentName,
        subject: subName,
        subjectKey: subjKey,
        marks: m.obtained,
        fullMarks: m.fullMarks,
        thMarks: m.thMarks,
        prMarks: m.prMarks,
        thFull: m.thFull,
        prFull: m.prFull,
        thPass: Math.round(m.thFull * 0.35),
        prPass: Math.round(m.prFull * 0.35),
        published: true,
        updatedAt: now
      });
  }

  await db.collection('resultSummary').doc(`${p.examId}_${p.studentUid}`).set({
    examId: p.examId,
    examType: p.examName,
    examName: p.examName,
    academicYear: p.academicYear,
    canonicalAcademicYearId: p.academicYear,
    class: p.className,
    section: p.section,
    studentUid: p.studentUid,
    studentId: p.studentId,
    studentName: p.studentName,
    rollNo: '1',
    subjects: p.subjects,
    total,
    totalMarks: total,
    fullTotal,
    rank: 1,
    rankAuthorized: true,
    published: true,
    publishedAt: now
  });

  await db.collection('notifications').doc(`notif_${p.examId}_${p.studentUid}`).set({
    recipientUid: p.studentUid,
    eventType: 'RESULT_PUBLISHED',
    examId: p.examId,
    examName: p.examName,
    class: p.className,
    section: p.section,
    academicYear: p.academicYear,
    preparationCycle: 1,
    title: `Result Published — ${p.examName}`,
    guardianName: p.guardianName,
    createdAt: now,
    updatedAt: now
  });
}

async function seedDraftExamForPublish(
  db: admin.firestore.Firestore,
  p: {
    examId: string;
    examName: string;
    className: string;
    section?: string;
    academicYear?: string;
    students: Array<{ uid: string; studentId: string; name: string; marks: number }>;
  }
) {
  const year = p.academicYear || '2082';
  const section = p.section || 'A';
  const now = new Date().toISOString();
  await db.collection('exams').doc(p.examId).set({
    id: p.examId,
    name: p.examName,
    examType: p.examName,
    terminalExamType: 'FIRST_TERMINAL',
    class: p.className,
    section,
    academicYear: year,
    canonicalAcademicYearId: year,
    published: false,
    status: 'APPROVED',
    workflowMode: 'CONNECTED',
    preparationCycle: 1,
    createdAt: now,
    updatedAt: now
  });

  for (const s of p.students) {
    const docId = `${p.examId}_${s.uid}_math`;
    const recordData = {
      examId: p.examId,
      examType: p.examName,
      academicYear: year,
      canonicalAcademicYearId: year,
      class: p.className,
      section,
      studentUid: s.uid,
      studentId: s.studentId,
      studentName: s.name,
      subject: 'Mathematics',
      subjectKey: 'math',
      hasTh: true,
      hasPr: true,
      thMarks: Math.min(75, s.marks),
      prMarks: Math.max(0, s.marks - 75),
      marks: s.marks,
      thFull: 75,
      prFull: 25,
      fullMarks: 100,
      published: false,
      updatedAt: now
    };
    await db.collection('results').doc(docId).set(recordData);
    await db.collection('results_secure').doc(s.uid).collection('records').doc(docId).set(recordData);
  }
}

async function main() {
  const resendMock = await startMockResend();
  const smtpMock = await startMockSmtp();

  process.env.RESEND_API_KEY = 're_test_remediation_key';
  process.env.RESEND_API_URL = resendMock.url;
  process.env.RESEND_FROM_EMAIL = 'Shikshantar Academy <results@shikshantar.edu.np>';
  process.env.SMTP_HOST = '127.0.0.1';
  process.env.SMTP_PORT = String(smtpMock.port);
  process.env.SMTP_SECURE = 'false';
  process.env.SMTP_USER = 'results@shikshantar.edu.np';
  process.env.SMTP_PASSWORD = 'mock_smtp_password';
  process.env.SMTP_FROM_EMAIL = 'results@shikshantar.edu.np';
  process.env.APP_URL = 'http://127.0.0.1:3000';

  if (!admin.apps.length) {
    admin.initializeApp({ projectId: PROJECT_ID });
  }
  const db = admin.firestore();

  const { createApp } = await import('../../server.js');
  const app = await createApp({ skipOutboxWorker: true });
  let httpServer = http.createServer(app);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const port = (httpServer.address() as net.AddressInfo).port;
  let baseUrl = `http://127.0.0.1:${port}`;
  const cronHeaders = { Authorization: `Bearer ${process.env.CRON_SECRET}` };

  try {
    // =========================================================================
    // PART 1: FIX 1 — DEF-P4-TEACHER-NOTICE-IDOR (12 ADVERSARIAL SCENARIOS)
    // =========================================================================
    await clearEmulators();
    await seedYear(db, '2081', 'ARCHIVED');
    await seedYear(db, '2082', 'ACTIVE');

    const adminAuth = await createAuthUser('admin@rem.test', 'AdminPass123!', 'rem_admin');
    await db.collection('users').doc(adminAuth.uid).set({
      uid: adminAuth.uid,
      role: 'admin',
      fullName: 'Principal Admin',
      email: 'admin@rem.test'
    });

    // Class Teacher strictly for Class 9-B (2082)
    const ct9bAuth = await createAuthUser('ct9b@rem.test', 'TeachPass123!', 'rem_ct_9b');
    await db.collection('users').doc(ct9bAuth.uid).set({
      uid: ct9bAuth.uid,
      role: 'teacher',
      fullName: 'Class Teacher 9B',
      email: 'ct9b@rem.test',
      primaryClassTeacher: '9',
      primaryClassTeacherSection: 'B',
      primaryClassTeacherYear: '2082'
    });

    // Subject Teacher strictly for Class 9-B (2082) Nepali ONLY
    const st9bNepAuth = await createAuthUser('st9bnep@rem.test', 'TeachPass123!', 'rem_st_9b_nep');
    await db.collection('users').doc(st9bNepAuth.uid).set({
      uid: st9bNepAuth.uid,
      role: 'teacher',
      fullName: 'Nepali Teacher 9B',
      email: 'st9bnep@rem.test',
      teachingAssignments: [{ class: '9', section: 'B', academicYear: '2082', subject: 'Nepali' }],
      assignmentKeys: ['9_Nepali_B_2082']
    });

    // Student A: Class 3-A (2082) — completely unassigned to 9B teachers
    const stu3aAuth = await createAuthUser('stu3a@rem.test', 'StudPass123!', 'rem_stu_3a');
    await seedStudent(db, {
      uid: stu3aAuth.uid,
      name: 'Aarav Class3A',
      studentId: 'STU-3A-001',
      className: '3',
      section: 'A',
      academicYear: '2082',
      guardianName: 'Secret Guardian 3A'
    });
    await seedPublishedExamAndNotice(db, {
      examId: 'exam_2082_3a_t1',
      examName: 'First Terminal Examination',
      className: '3',
      section: 'A',
      academicYear: '2082',
      studentUid: stu3aAuth.uid,
      studentId: 'STU-3A-001',
      studentName: 'Aarav Class3A',
      guardianName: 'Secret Guardian 3A',
      subjects: {
        Mathematics: { obtained: 88, fullMarks: 100, thMarks: 65, prMarks: 23, thFull: 75, prFull: 25 },
        Nepali: { obtained: 82, fullMarks: 100, thMarks: 60, prMarks: 22, thFull: 75, prFull: 25 }
      }
    });

    // Student B: Class 9-B (2082) + historical Class 8-A (2081)
    const stu9bAuth = await createAuthUser('stu9b@rem.test', 'StudPass123!', 'rem_stu_9b');
    await seedStudent(db, {
      uid: stu9bAuth.uid,
      name: 'Bina Class9B',
      studentId: 'STU-9B-002',
      className: '9',
      section: 'B',
      academicYear: '2082',
      guardianName: 'Guardian 9B'
    });
    // Also add historical 2081 enrollment in Class 8-A
    await db.collection('student_enrollments').doc(`${stu9bAuth.uid}_2081`).set({
      studentUid: stu9bAuth.uid,
      studentId: 'STU-9B-002',
      studentName: 'Bina Class9B',
      class: '8',
      className: '8',
      section: 'A',
      academicYear: '2081',
      canonicalAcademicYearId: '2081',
      bsYear: 2081,
      status: 'PROMOTED'
    });
    await seedPublishedExamAndNotice(db, {
      examId: 'exam_2082_9b_t1',
      examName: 'First Terminal Examination',
      className: '9',
      section: 'B',
      academicYear: '2082',
      studentUid: stu9bAuth.uid,
      studentId: 'STU-9B-002',
      studentName: 'Bina Class9B',
      guardianName: 'Guardian 9B',
      subjects: {
        Mathematics: { obtained: 91, fullMarks: 100, thMarks: 68, prMarks: 23, thFull: 75, prFull: 25 },
        Nepali: { obtained: 79, fullMarks: 100, thMarks: 58, prMarks: 21, thFull: 75, prFull: 25 }
      }
    });
    await seedPublishedExamAndNotice(db, {
      examId: 'exam_2081_8a_final',
      examName: 'Annual Examination 2081',
      className: '8',
      section: 'A',
      academicYear: '2081',
      studentUid: stu9bAuth.uid,
      studentId: 'STU-9B-002',
      studentName: 'Bina Class9B',
      guardianName: 'Guardian 9B',
      subjects: {
        Science: { obtained: 95, fullMarks: 100, thMarks: 71, prMarks: 24, thFull: 75, prFull: 25 }
      }
    });

    // Student C: Historical Class 9-B (2081), promoted to Class 10-A (2082) — 9B-2082 teacher MUST NOT access!
    const stuHistAuth = await createAuthUser('stuhist@rem.test', 'StudPass123!', 'rem_stu_hist');
    await seedStudent(db, {
      uid: stuHistAuth.uid,
      name: 'Chitra Promoted10A',
      studentId: 'STU-10A-003',
      className: '10',
      section: 'A',
      academicYear: '2082',
      guardianName: 'Guardian Promoted10A'
    });
    await db.collection('student_enrollments').doc(`${stuHistAuth.uid}_2081`).set({
      studentUid: stuHistAuth.uid,
      studentId: 'STU-10A-003',
      studentName: 'Chitra Promoted10A',
      class: '9',
      className: '9',
      section: 'B',
      academicYear: '2081',
      canonicalAcademicYearId: '2081',
      bsYear: 2081,
      status: 'PROMOTED'
    });
    await seedPublishedExamAndNotice(db, {
      examId: 'exam_2081_9b_final',
      examName: 'Annual Examination 2081',
      className: '9',
      section: 'B',
      academicYear: '2081',
      studentUid: stuHistAuth.uid,
      studentId: 'STU-10A-003',
      studentName: 'Chitra Promoted10A',
      guardianName: 'Guardian Promoted10A',
      subjects: {
        Nepali: { obtained: 76, fullMarks: 100, thMarks: 56, prMarks: 20, thFull: 75, prFull: 25 }
      }
    });

    // Student D: Active Class 3-A (2082), PLUS spoofed/cancelled/deleted enrollment docs claiming Class 9-B (2082)
    const stuFakeEnrollAuth = await createAuthUser('stufake@rem.test', 'StudPass123!', 'rem_stu_fakeenroll');
    await seedStudent(db, {
      uid: stuFakeEnrollAuth.uid,
      name: 'Dipak FakeEnroll',
      studentId: 'STU-3A-004',
      className: '3',
      section: 'A',
      academicYear: '2082',
      guardianName: 'Guardian FakeEnroll'
    });
    await db.collection('student_enrollments').doc(`${stuFakeEnrollAuth.uid}_cancelled_9b`).set({
      studentUid: stuFakeEnrollAuth.uid,
      class: '9',
      section: 'B',
      academicYear: '2082',
      canonicalAcademicYearId: '2082',
      status: 'cancelled'
    });
    await db.collection('student_enrollments').doc(`${stuFakeEnrollAuth.uid}_deleted_9b`).set({
      studentUid: stuFakeEnrollAuth.uid,
      class: '9',
      section: 'B',
      academicYear: '2082',
      canonicalAcademicYearId: '2082',
      status: 'ACTIVE',
      deleted: true
    });
    await seedPublishedExamAndNotice(db, {
      examId: 'exam_2082_3a_t1_d',
      examName: 'First Terminal Examination',
      className: '3',
      section: 'A',
      academicYear: '2082',
      studentUid: stuFakeEnrollAuth.uid,
      studentId: 'STU-3A-004',
      studentName: 'Dipak FakeEnroll',
      guardianName: 'Guardian FakeEnroll',
      subjects: {
        Mathematics: { obtained: 70, fullMarks: 100, thMarks: 50, prMarks: 20, thFull: 75, prFull: 25 }
      }
    });

    // FIX1-01: Unassigned Teacher requests Class 3-A student published results -> 403, zero leakage
    {
      const rUid = await api(baseUrl, 'GET', `/api/student/published-results?studentId=${stu3aAuth.uid}`, ct9bAuth.idToken);
      const rSid = await api(baseUrl, 'GET', `/api/student/published-results?studentId=STU-3A-001`, ct9bAuth.idToken);
      const leaked = rUid.text.includes('Aarav') || rUid.text.includes('88') || rSid.text.includes('Aarav') || rSid.text.includes('88');
      recordCheck(
        'FIX1-01',
        'DEF-P4-TEACHER-NOTICE-IDOR',
        'Unassigned teacher blocked on /api/student/published-results',
        rUid.status === 403 && rSid.status === 403 && !leaked,
        `byUid=${rUid.status}, byStudentId=${rSid.status}, leaked=${leaked}`,
        { byUidStatus: rUid.status, bySidStatus: rSid.status, body: rUid.json }
      );
    }

    // FIX1-02: Unassigned Teacher requests Class 3-A student publication notices -> 403, zero leakage
    {
      const rUid = await api(baseUrl, 'GET', `/api/student/publication-notices?studentId=${stu3aAuth.uid}`, ct9bAuth.idToken);
      const rSid = await api(baseUrl, 'GET', `/api/student/publication-notices?studentId=STU-3A-001`, ct9bAuth.idToken);
      const leaked =
        rUid.text.includes('Aarav') ||
        rUid.text.includes('Secret Guardian') ||
        rSid.text.includes('Aarav') ||
        rSid.text.includes('Secret Guardian');
      recordCheck(
        'FIX1-02',
        'DEF-P4-TEACHER-NOTICE-IDOR',
        'Unassigned teacher blocked on /api/student/publication-notices',
        rUid.status === 403 && rSid.status === 403 && !leaked,
        `byUid=${rUid.status}, byStudentId=${rSid.status}, leaked=${leaked}`,
        { byUidStatus: rUid.status, bySidStatus: rSid.status, body: rUid.json }
      );
    }

    // FIX1-03: Assigned Class Teacher (9-B, 2082) allowed ONLY for 9-B 2082 results & notices; historical 8-A 2081 filtered out
    {
      const rRes = await api(baseUrl, 'GET', `/api/student/published-results?studentId=${stu9bAuth.uid}`, ct9bAuth.idToken);
      const rNot = await api(baseUrl, 'GET', `/api/student/publication-notices?studentId=${stu9bAuth.uid}`, ct9bAuth.idToken);
      const resExams = (rRes.json?.results || []).map((x: any) => x.examId);
      const notExams = (rNot.json?.notices || []).map((x: any) => x.examId);
      const subjs = Object.keys(rRes.json?.results?.[0]?.subjects || {}).sort();
      const ok =
        rRes.status === 200 &&
        rNot.status === 200 &&
        resExams.length === 1 &&
        resExams[0] === 'exam_2082_9b_t1' &&
        notExams.length === 1 &&
        notExams[0] === 'exam_2082_9b_t1' &&
        subjs.includes('Mathematics') &&
        subjs.includes('Nepali') &&
        !rRes.text.includes('exam_2081_8a_final') &&
        !rNot.text.includes('exam_2081_8a_final');
      recordCheck(
        'FIX1-03',
        'DEF-P4-TEACHER-NOTICE-IDOR',
        'Assigned Class Teacher sees assigned 9-B 2082 results/notices and NOT historical 8-A 2081',
        ok,
        `resStatus=${rRes.status} exams=${JSON.stringify(resExams)} subjs=${JSON.stringify(subjs)}; notStatus=${rNot.status} notices=${JSON.stringify(notExams)}`,
        { resExams, notExams, subjs }
      );
    }

    // FIX1-04: Assigned Subject Teacher (9-B, 2082, Nepali ONLY) sees ONLY Nepali marks (no Mathematics, no total/rank) & 9-B notice
    {
      const rRes = await api(baseUrl, 'GET', `/api/student/published-results?studentId=${stu9bAuth.uid}`, st9bNepAuth.idToken);
      const rNot = await api(baseUrl, 'GET', `/api/student/publication-notices?studentId=${stu9bAuth.uid}`, st9bNepAuth.idToken);
      const rec0 = rRes.json?.results?.[0];
      const subjs = Object.keys(rec0?.subjects || {});
      const hiKeys = Object.keys(rec0?.highestMarks || {});
      const avgKeys = Object.keys(rec0?.classAverages || {});
      const notExams = (rNot.json?.notices || []).map((x: any) => x.examId);
      const ok =
        rRes.status === 200 &&
        rNot.status === 200 &&
        (rRes.json?.results || []).length === 1 &&
        subjs.length === 1 &&
        subjs[0] === 'Nepali' &&
        !subjs.includes('Mathematics') &&
        !hiKeys.includes('Mathematics') &&
        !avgKeys.includes('Mathematics') &&
        rec0?.rank === null &&
        rec0?.total === undefined &&
        notExams.length === 1 &&
        notExams[0] === 'exam_2082_9b_t1';
      recordCheck(
        'FIX1-04',
        'DEF-P4-TEACHER-NOTICE-IDOR',
        'Subject Teacher sees ONLY assigned subject (Nepali) and no cross-subject marks/averages/rank',
        ok,
        `subjs=${JSON.stringify(subjs)}, hiKeys=${JSON.stringify(hiKeys)}, avgKeys=${JSON.stringify(avgKeys)}, rank=${rec0?.rank}, total=${rec0?.total}`,
        { subjs, hiKeys, avgKeys, notExams }
      );
    }

    // FIX1-05: Uniform 403 for non-existent UID vs unassigned student UID (prevents UID enumeration oracle)
    {
      const rMiss1 = await api(baseUrl, 'GET', `/api/student/published-results?studentId=unknown_uid_99999`, ct9bAuth.idToken);
      const rUnass1 = await api(baseUrl, 'GET', `/api/student/published-results?studentId=${stu3aAuth.uid}`, ct9bAuth.idToken);
      const rMiss2 = await api(baseUrl, 'GET', `/api/student/publication-notices?studentId=unknown_uid_99999`, ct9bAuth.idToken);
      const rUnass2 = await api(baseUrl, 'GET', `/api/student/publication-notices?studentId=${stu3aAuth.uid}`, ct9bAuth.idToken);
      const uniform =
        rMiss1.status === 403 &&
        rUnass1.status === 403 &&
        rMiss1.json?.error === rUnass1.json?.error &&
        rMiss2.status === 403 &&
        rUnass2.status === 403 &&
        rMiss2.json?.error === rUnass2.json?.error;
      recordCheck(
        'FIX1-05',
        'DEF-P4-TEACHER-NOTICE-IDOR',
        'Non-existent student UID returns uniform 403 identical to unassigned student (no enumeration)',
        uniform,
        `results=(${rMiss1.status}/${rUnass1.status}), notices=(${rMiss2.status}/${rUnass2.status}), sameMsg=${rMiss1.json?.error === rUnass1.json?.error}`,
        { rMiss1: rMiss1.json, rUnass1: rUnass1.json }
      );
    }

    // FIX1-06: Missing studentId as teacher (400) & malformed / path-traversal / array query params (400)
    {
      const rMissing1 = await api(baseUrl, 'GET', `/api/student/published-results`, ct9bAuth.idToken);
      const rMissing2 = await api(baseUrl, 'GET', `/api/student/publication-notices`, ct9bAuth.idToken);
      const rTrav1 = await api(baseUrl, 'GET', `/api/student/published-results?studentId=../../users/admin`, ct9bAuth.idToken);
      const rTrav2 = await api(baseUrl, 'GET', `/api/student/publication-notices?studentId=../../users/admin`, ct9bAuth.idToken);
      const rArr1 = await api(baseUrl, 'GET', `/api/student/published-results?studentId=a&studentId=b`, ct9bAuth.idToken);
      const rArr2 = await api(baseUrl, 'GET', `/api/student/publication-notices?studentId=a&studentId=b`, ct9bAuth.idToken);
      const all400 = [rMissing1, rMissing2, rTrav1, rTrav2, rArr1, rArr2].every((r) => r.status === 400);
      recordCheck(
        'FIX1-06',
        'DEF-P4-TEACHER-NOTICE-IDOR',
        'Missing or malformed/path-traversal/array studentId returns 400 on both endpoints',
        all400,
        `statuses=${[rMissing1, rMissing2, rTrav1, rTrav2, rArr1, rArr2].map((r) => r.status).join(',')}`,
        { statuses: [rMissing1.status, rMissing2.status, rTrav1.status, rTrav2.status, rArr1.status, rArr2.status] }
      );
    }

    // FIX1-07: Unauthenticated caller (no token & invalid token) -> 401 on both endpoints
    {
      const rNo1 = await api(baseUrl, 'GET', `/api/student/published-results?studentId=${stu3aAuth.uid}`);
      const rNo2 = await api(baseUrl, 'GET', `/api/student/publication-notices?studentId=${stu3aAuth.uid}`);
      const rBad1 = await api(baseUrl, 'GET', `/api/student/published-results?studentId=${stu3aAuth.uid}`, 'not.a.validtoken');
      const rBad2 = await api(baseUrl, 'GET', `/api/student/publication-notices?studentId=${stu3aAuth.uid}`, 'not.a.validtoken');
      const all401 = [rNo1, rNo2, rBad1, rBad2].every((r) => r.status === 401);
      recordCheck(
        'FIX1-07',
        'DEF-P4-TEACHER-NOTICE-IDOR',
        'Unauthenticated & forged-token requests rejected with 401 on both endpoints',
        all401,
        `statuses=${[rNo1.status, rNo2.status, rBad1.status, rBad2.status].join(',')}`
      );
    }

    // FIX1-08: Student accesses own published results & notices (including own historical exams) -> 200
    {
      const rRes = await api(baseUrl, 'GET', `/api/student/published-results`, stu9bAuth.idToken);
      const rNot = await api(baseUrl, 'GET', `/api/student/publication-notices?studentId=STU-9B-002`, stu9bAuth.idToken);
      const ok =
        rRes.status === 200 &&
        rNot.status === 200 &&
        (rRes.json?.results || []).length === 2 &&
        (rNot.json?.notices || []).length === 2;
      recordCheck(
        'FIX1-08',
        'DEF-P4-TEACHER-NOTICE-IDOR',
        'Student can read own published results & publication notices (current + historical)',
        ok,
        `resStatus=${rRes.status} count=${rRes.json?.results?.length}, notStatus=${rNot.status} count=${rNot.json?.notices?.length}`
      );
    }

    // FIX1-09: Student blocked from accessing another student's results & notices -> 403
    {
      const r1 = await api(baseUrl, 'GET', `/api/student/published-results?studentId=${stu3aAuth.uid}`, stu9bAuth.idToken);
      const r2 = await api(baseUrl, 'GET', `/api/student/published-results?studentId=STU-3A-001`, stu9bAuth.idToken);
      const r3 = await api(baseUrl, 'GET', `/api/student/publication-notices?studentId=${stu3aAuth.uid}`, stu9bAuth.idToken);
      const r4 = await api(baseUrl, 'GET', `/api/student/publication-notices?studentId=STU-3A-001`, stu9bAuth.idToken);
      const ok = [r1, r2, r3, r4].every((r) => r.status === 403);
      recordCheck(
        'FIX1-09',
        'DEF-P4-TEACHER-NOTICE-IDOR',
        'Student blocked (403) from reading another student by UID or studentId',
        ok,
        `statuses=${[r1.status, r2.status, r3.status, r4.status].join(',')}`
      );
    }

    // FIX1-10: Admin authorized access across classes, years, and subjects -> 200
    {
      const r1 = await api(baseUrl, 'GET', `/api/student/published-results?studentId=${stu9bAuth.uid}`, adminAuth.idToken);
      const r2 = await api(baseUrl, 'GET', `/api/student/publication-notices?studentId=STU-3A-001`, adminAuth.idToken);
      const ok =
        r1.status === 200 &&
        r2.status === 200 &&
        (r1.json?.results || []).length === 2 &&
        (r2.json?.notices || []).length === 1;
      recordCheck(
        'FIX1-10',
        'DEF-P4-TEACHER-NOTICE-IDOR',
        'Admin authorized across all students, classes, academic years, and subjects',
        ok,
        `stu9bResults=${r1.json?.results?.length}, stu3aNotices=${r2.json?.notices?.length}`
      );
    }

    // FIX1-11: Teacher blocked from accessing student through historical academic-year enrollment (9-B 2081 vs 9-B 2082 teacher)
    {
      const r1 = await api(baseUrl, 'GET', `/api/student/published-results?studentId=${stuHistAuth.uid}`, ct9bAuth.idToken);
      const r2 = await api(baseUrl, 'GET', `/api/student/publication-notices?studentId=${stuHistAuth.uid}`, ct9bAuth.idToken);
      const r3 = await api(baseUrl, 'GET', `/api/student/published-results?studentId=${stuHistAuth.uid}`, st9bNepAuth.idToken);
      const r4 = await api(baseUrl, 'GET', `/api/student/publication-notices?studentId=${stuHistAuth.uid}`, st9bNepAuth.idToken);
      const ok = [r1, r2, r3, r4].every((r) => r.status === 403);
      recordCheck(
        'FIX1-11',
        'DEF-P4-TEACHER-NOTICE-IDOR',
        'Teacher (9-B 2082) blocked from student whose only 9-B enrollment was historical (2081)',
        ok,
        `statuses=${[r1.status, r2.status, r3.status, r4.status].join(',')}`
      );
    }

    // FIX1-12: Teacher blocked from cancelled/deleted enrollments AND spoofed class/section/year query params
    {
      const r1 = await api(baseUrl, 'GET', `/api/student/published-results?studentId=${stuFakeEnrollAuth.uid}`, ct9bAuth.idToken);
      const r2 = await api(baseUrl, 'GET', `/api/student/publication-notices?studentId=${stuFakeEnrollAuth.uid}`, ct9bAuth.idToken);
      const r3 = await api(
        baseUrl,
        'GET',
        `/api/student/published-results?studentId=${stu3aAuth.uid}&class=9&section=B&academicYear=2082`,
        ct9bAuth.idToken
      );
      const r4 = await api(
        baseUrl,
        'GET',
        `/api/student/publication-notices?studentId=${stu3aAuth.uid}&class=9&section=B&academicYear=2082`,
        ct9bAuth.idToken
      );
      const ok = [r1, r2, r3, r4].every((r) => r.status === 403);
      recordCheck(
        'FIX1-12',
        'DEF-P4-TEACHER-NOTICE-IDOR',
        'Cancelled/deleted enrollments and spoofed class/section/year query params rejected (403)',
        ok,
        `statuses=${[r1.status, r2.status, r3.status, r4.status].join(',')}`
      );
    }

    // =========================================================================
    // PART 2: FIX 2 — DEF-P3-SWEEP-RETRY-STRANDED (12 ADVERSARIAL SCENARIOS)
    // =========================================================================
    const resetMailbox = (providerMode: 'resend_only' | 'smtp_only' | 'both' = 'resend_only') => {
      resendCaptured = [];
      smtpCaptured = [];
      resendRequests = 0;
      smtpRequests = 0;
      resendDelayMs = 0;
      resendMode = 'ACCEPT';
      smtpMode = 'ACCEPT';
      process.env.OUTBOX_RETRY_BASE_MS = '20';
      if (providerMode === 'resend_only') {
        process.env.RESEND_API_KEY = 're_test_remediation_key';
        delete process.env.SMTP_USER;
        delete process.env.SMTP_PASSWORD;
      } else if (providerMode === 'smtp_only') {
        delete process.env.RESEND_API_KEY;
        process.env.SMTP_USER = 'results@shikshantar.edu.np';
        process.env.SMTP_PASSWORD = 'mock_smtp_password';
      } else {
        process.env.RESEND_API_KEY = 're_test_remediation_key';
        process.env.SMTP_USER = 'results@shikshantar.edu.np';
        process.env.SMTP_PASSWORD = 'mock_smtp_password';
      }
    };

    const seedBaseAdminAndYear = async () => {
      await clearEmulators();
      await seedYear(db, '2082', 'ACTIVE');
      const adm = await createAuthUser('admin2@rem.test', 'AdminPass123!', 'rem_admin2');
      await db.collection('users').doc(adm.uid).set({
        uid: adm.uid,
        role: 'admin',
        fullName: 'Principal Admin',
        email: 'admin2@rem.test'
      });
      return adm;
    };

    // FIX2-01: Exact original repro — 2 siblings -> Child 1 publishes -> Child 2 TRANSFERRED -> Resend 503 -> Resend 200 -> 1 email
    {
      resetMailbox();
      const adm = await seedBaseAdminAndYear();
      const gEmail = 'family.repro@example.edu.np';
      await seedStudent(db, { uid: 'r1_c1', name: 'Aarav Repro', studentId: 'R1-01', className: '4', guardianName: 'Hari Repro', guardianEmail: gEmail });
      await seedStudent(db, { uid: 'r1_c2', name: 'Bina Repro', studentId: 'R1-02', className: '6', guardianName: 'Hari Repro', guardianEmail: gEmail });
      await seedDraftExamForPublish(db, {
        examId: 'ex_r1_c4',
        examName: 'First Terminal Examination',
        className: '4',
        students: [{ uid: 'r1_c1', studentId: 'R1-01', name: 'Aarav Repro', marks: 84 }]
      });

      const pub = await api(baseUrl, 'POST', '/api/results/publish-batch', adm.idToken, { examIds: ['ex_r1_c4'] });
      const dWaitSnap = await db.collection('guardian_email_digests').get();
      const waitingStatus = dWaitSnap.docs[0]?.data()?.status;

      // Child 2 transferred
      await db.collection('users').doc('r1_c2').set({ status: 'TRANSFERRED', enrollmentStatus: 'TRANSFERRED' }, { merge: true });
      await db.collection('student_enrollments').doc('r1_c2_2082').set({ status: 'TRANSFERRED' }, { merge: true });

      // First sweep hits Resend 503
      resendMode = 'FAIL_503';
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      const dFail = (await db.collection('guardian_email_digests').get()).docs[0]?.data() || {};

      // Resend recovers to 200 -> wait past nextRetryAt -> sweep succeeds!
      resendMode = 'ACCEPT';
      await sleep(80);
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      const dAcc = (await db.collection('guardian_email_digests').get()).docs[0]?.data() || {};

      const ok =
        pub.status === 200 &&
        waitingStatus === 'WAITING_FOR_SIBLINGS' &&
        dFail.status === 'FAILED' &&
        dFail.retryable === true &&
        dFail.attempts === 1 &&
        Boolean(dFail.nextRetryAt) &&
        dFail.deliveryConfirmed === false &&
        dAcc.status === 'ACCEPTED' &&
        dAcc.deliveryConfirmed === false &&
        dAcc.retryable === false &&
        dAcc.nextRetryAt === null &&
        resendCaptured.length === 1 &&
        resendCaptured[0].to.includes(gEmail) &&
        resendCaptured[0].text.includes('Aarav Repro') &&
        !resendCaptured[0].text.includes('Bina Repro');

      recordCheck(
        'FIX2-01',
        'DEF-P3-SWEEP-RETRY-STRANDED',
        'Original repro: sibling TRANSFERRED -> Resend 503 -> sweep retry recovers with 1 email',
        ok,
        `waiting=${waitingStatus} -> fail=(${dFail.status},retryable=${dFail.retryable},att=${dFail.attempts}) -> acc=(${dAcc.status},retryable=${dAcc.retryable},att=${dAcc.attempts}), mails=${resendCaptured.length}`,
        { waitingStatus, dFailStatus: dFail.status, dFailRetryable: dFail.retryable, dAccStatus: dAcc.status, mails: resendCaptured.length }
      );
    }

    // FIX2-02: SMTP 421 transient failure -> SMTP 250 recovery -> 1 email
    {
      resetMailbox('smtp_only');
      const adm = await seedBaseAdminAndYear();
      const gEmail = 'family.smtp421@example.edu.np';
      await seedStudent(db, { uid: 'r2_c1', name: 'Sita Smtp', studentId: 'R2-01', className: '5', guardianName: 'Ram Smtp', guardianEmail: gEmail });
      await seedDraftExamForPublish(db, {
        examId: 'ex_r2_c5',
        examName: 'Second Terminal Examination',
        className: '5',
        students: [{ uid: 'r2_c1', studentId: 'R2-01', name: 'Sita Smtp', marks: 78 }]
      });

      smtpMode = 'TEMP_FAIL_421';
      await api(baseUrl, 'POST', '/api/results/publish-batch', adm.idToken, { examIds: ['ex_r2_c5'] });
      const dFail = (await db.collection('guardian_email_digests').get()).docs[0]?.data() || {};

      smtpMode = 'ACCEPT';
      await sleep(80);
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      const dAcc = (await db.collection('guardian_email_digests').get()).docs[0]?.data() || {};

      const ok =
        dFail.status === 'FAILED' &&
        dFail.retryable === true &&
        Boolean(dFail.nextRetryAt) &&
        dAcc.status === 'ACCEPTED' &&
        dAcc.provider === 'smtp' &&
        dAcc.deliveryConfirmed === false &&
        smtpCaptured.length === 1;

      recordCheck(
        'FIX2-02',
        'DEF-P3-SWEEP-RETRY-STRANDED',
        'SMTP 421 transient failure recovers cleanly to 1 ACCEPTED email after nextRetryAt',
        ok,
        `fail=(${dFail.status},retryable=${dFail.retryable},code=${dFail.errorCode}) -> acc=(${dAcc.status},provider=${dAcc.provider}), smtpMails=${smtpCaptured.length}`
      );
    }

    // FIX2-03: Permanent SMTP 550 (BOUNCED) & Permanent Resend 400 (FAILED retryable=false) remain terminal
    {
      resetMailbox('smtp_only');
      const adm = await seedBaseAdminAndYear();
      await seedStudent(db, { uid: 'r3_c1', name: 'Bounced Child', studentId: 'R3-01', className: '5', guardianName: 'Bounce Parent', guardianEmail: 'bounce550@example.edu.np' });
      await seedDraftExamForPublish(db, {
        examId: 'ex_r3_c5',
        examName: 'First Terminal Examination',
        className: '5',
        students: [{ uid: 'r3_c1', studentId: 'R3-01', name: 'Bounced Child', marks: 75 }]
      });

      smtpMode = 'REJECT_550';
      await api(baseUrl, 'POST', '/api/results/publish-batch', adm.idToken, { examIds: ['ex_r3_c5'] });
      const d550Before = (await db.collection('guardian_email_digests').get()).docs[0]?.data() || {};
      smtpMode = 'ACCEPT';
      await sleep(80);
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      const d550After = (await db.collection('guardian_email_digests').get()).docs[0]?.data() || {};
      const smtp550Mails = smtpCaptured.length;
      const n550Snap = await db.collection('notifications').where('recipientUid', '==', 'r3_c1').get();
      const n550 = n550Snap.docs[0]?.data() || {};

      // Part B: Permanent Resend 400 non-retryable (Resend-only)
      resetMailbox('resend_only');
      const admB = await seedBaseAdminAndYear();
      await seedStudent(db, { uid: 'r3b_c1', name: 'PermFail Child', studentId: 'R3B-01', className: '5', guardianName: 'Perm Parent', guardianEmail: 'perm400@example.edu.np' });
      await seedDraftExamForPublish(db, {
        examId: 'ex_r3b_c5',
        examName: 'First Terminal Examination',
        className: '5',
        students: [{ uid: 'r3b_c1', studentId: 'R3B-01', name: 'PermFail Child', marks: 75 }]
      });
      resendMode = 'FAIL_400_PERM';
      await api(baseUrl, 'POST', '/api/results/publish-batch', admB.idToken, { examIds: ['ex_r3b_c5'] });
      const d400Before = (await db.collection('guardian_email_digests').get()).docs[0]?.data() || {};
      resendMode = 'ACCEPT';
      await sleep(80);
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      const d400After = (await db.collection('guardian_email_digests').get()).docs[0]?.data() || {};

      const n400Snap = await db.collection('notifications').where('recipientUid', '==', 'r3b_c1').get();
      const n400 = n400Snap.docs[0]?.data() || {};

      const ok =
        d550Before.status === 'BOUNCED' &&
        d550Before.retryable === false &&
        d550After.status === 'BOUNCED' &&
        d550After.attempts === d550Before.attempts &&
        smtp550Mails === 0 &&
        n550Snap.size === 1 &&
        n550.emailStatus === 'BOUNCED' &&
        n550.emailRetryable === false &&
        n550.emailDeliveryConfirmed === false &&
        d400Before.status === 'FAILED' &&
        d400Before.retryable === false &&
        d400Before.nextRetryAt === null &&
        d400After.status === 'FAILED' &&
        d400After.attempts === d400Before.attempts &&
        n400Snap.size === 1 &&
        n400.emailStatus === 'FAILED' &&
        n400.emailRetryable === false &&
        n400.emailDeliveryConfirmed === false &&
        resendCaptured.length === 0;

      recordCheck(
        'FIX2-03',
        'DEF-P3-SWEEP-RETRY-STRANDED',
        'Permanent SMTP 550 (BOUNCED) and Resend 400 (non-retryable FAILED) remain terminal on subsequent sweeps',
        ok,
        `smtp550=(${d550Before.status}->${d550After.status},att=${d550After.attempts},notifs=${n550Snap.size}:${n550.emailStatus},mails=${smtp550Mails}); resend400=(${d400Before.status},retryable=${d400Before.retryable},att=${d400After.attempts},notifs=${n400Snap.size}:${n400.emailStatus},mails=${resendCaptured.length})`
      );
    }

    // FIX2-04 & FIX2-05: Retry BEFORE nextRetryAt does NOT fire; Retry AFTER nextRetryAt DOES fire
    {
      resetMailbox();
      process.env.OUTBOX_RETRY_BASE_MS = '600'; // 2^1 * 600 = 1200ms backoff
      const adm = await seedBaseAdminAndYear();
      const gEmail = 'family.backoff@example.edu.np';
      await seedStudent(db, { uid: 'r4_c1', name: 'Backoff Child', studentId: 'R4-01', className: '4', guardianName: 'Backoff Parent', guardianEmail: gEmail });
      await seedDraftExamForPublish(db, {
        examId: 'ex_r4_c4',
        examName: 'First Terminal Examination',
        className: '4',
        students: [{ uid: 'r4_c1', studentId: 'R4-01', name: 'Backoff Child', marks: 80 }]
      });

      resendMode = 'FAIL_503';
      await api(baseUrl, 'POST', '/api/results/publish-batch', adm.idToken, { examIds: ['ex_r4_c4'] });
      const dAfterFail = (await db.collection('guardian_email_digests').get()).docs[0]?.data() || {};

      // Restore provider immediately and run sweep BEFORE nextRetryAt (~1200ms in future)
      resendMode = 'ACCEPT';
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      const dEarly = (await db.collection('guardian_email_digests').get()).docs[0]?.data() || {};
      const earlyMails = resendCaptured.length;

      recordCheck(
        'FIX2-04',
        'DEF-P3-SWEEP-RETRY-STRANDED',
        'Cron sweep BEFORE nextRetryAt respects backoff (0 emails, attempts unchanged)',
        dAfterFail.status === 'FAILED' &&
          dAfterFail.retryable === true &&
          dEarly.status === 'FAILED' &&
          dEarly.attempts === dAfterFail.attempts &&
          earlyMails === 0,
        `failAtt=${dAfterFail.attempts}, earlyAtt=${dEarly.attempts}, earlyMails=${earlyMails}, nextRetryAt=${dAfterFail.nextRetryAt}`
      );

      // Now wait past nextRetryAt and sweep again
      await sleep(1350);
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      const dDue = (await db.collection('guardian_email_digests').get()).docs[0]?.data() || {};

      recordCheck(
        'FIX2-05',
        'DEF-P3-SWEEP-RETRY-STRANDED',
        'Cron sweep AFTER nextRetryAt delivers 1 email and marks ACCEPTED',
        dDue.status === 'ACCEPTED' && dDue.attempts === dAfterFail.attempts + 1 && resendCaptured.length === 1,
        `dueStatus=${dDue.status}, dueAtt=${dDue.attempts}, mails=${resendCaptured.length}`
      );
    }

    // FIX2-06: Max attempts reached (5 consecutive transient 503s) becomes terminal FAILED (retryable: false)
    {
      resetMailbox();
      process.env.OUTBOX_RETRY_BASE_MS = '10'; // 20ms, 40ms, 80ms, 160ms, 320ms
      const adm = await seedBaseAdminAndYear();
      await seedStudent(db, { uid: 'r6_c1', name: 'MaxAtt Child', studentId: 'R6-01', className: '7', guardianName: 'MaxAtt Parent', guardianEmail: 'maxatt@example.edu.np' });
      await seedDraftExamForPublish(db, {
        examId: 'ex_r6_c7',
        examName: 'First Terminal Examination',
        className: '7',
        students: [{ uid: 'r6_c1', studentId: 'R6-01', name: 'MaxAtt Child', marks: 81 }]
      });

      resendMode = 'FAIL_503';
      await api(baseUrl, 'POST', '/api/results/publish-batch', adm.idToken, { examIds: ['ex_r6_c7'] });

      // Drive 4 more sweeps past each exponential backoff until attempt 5
      for (const waitMs of [40, 70, 130, 250]) {
        await sleep(waitMs);
        await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      }
      const dAtMax = (await db.collection('guardian_email_digests').get()).docs[0]?.data() || {};

      // Now restore Resend 200 and run 2 more sweeps — must NOT send because maxAttempts=5 exhausted!
      resendMode = 'ACCEPT';
      await sleep(400);
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      const dAfterMax = (await db.collection('guardian_email_digests').get()).docs[0]?.data() || {};

      const ok =
        dAtMax.status === 'FAILED' &&
        dAtMax.attempts === 5 &&
        dAtMax.maxAttempts === 5 &&
        dAtMax.retryable === false &&
        dAtMax.nextRetryAt === null &&
        dAfterMax.attempts === 5 &&
        resendCaptured.length === 0;

      recordCheck(
        'FIX2-06',
        'DEF-P3-SWEEP-RETRY-STRANDED',
        'Maximum retry attempts (5) terminates retries permanently even after provider recovers',
        ok,
        `atMax=(status=${dAtMax.status},att=${dAtMax.attempts}/${dAtMax.maxAttempts},retryable=${dAtMax.retryable},next=${dAtMax.nextRetryAt}), postRecoveryMails=${resendCaptured.length}`
      );
    }

    // FIX2-07: Worker crash & expired PROCESSING lease reclaimed automatically by cron sweep
    {
      resetMailbox();
      const adm = await seedBaseAdminAndYear();
      const gEmail = 'family.crash@example.edu.np';
      await seedStudent(db, { uid: 'r7_c1', name: 'Crash Child', studentId: 'R7-01', className: '4', guardianName: 'Crash Parent', guardianEmail: gEmail });
      await seedDraftExamForPublish(db, {
        examId: 'ex_r7_c4',
        examName: 'First Terminal Examination',
        className: '4',
        students: [{ uid: 'r7_c1', studentId: 'R7-01', name: 'Crash Child', marks: 88 }]
      });

      // Publish with Resend 503 first to create the deterministic digestId cleanly
      resendMode = 'FAIL_503';
      await api(baseUrl, 'POST', '/api/results/publish-batch', adm.idToken, { examIds: ['ex_r7_c4'] });
      const dDoc = (await db.collection('guardian_email_digests').get()).docs[0];
      // Simulate worker crash mid-PROCESSING with expired lease 10s ago
      await dDoc.ref.set(
        {
          status: 'PROCESSING',
          attempts: 1,
          maxAttempts: 5,
          leaseExpiresAt: new Date(Date.now() - 10000).toISOString(),
          nextRetryAt: null,
          retryable: false
        },
        { merge: true }
      );
      // Clear outbox so ONLY the digest sweep triggers recovery
      const obSnap = await db.collection('notification_outbox').get();
      for (const o of obSnap.docs) await o.ref.delete();

      resendMode = 'ACCEPT';
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      const dRecovered = (await dDoc.ref.get()).data() || {};

      const ok =
        dRecovered.status === 'ACCEPTED' &&
        dRecovered.attempts === 2 &&
        dRecovered.leaseExpiresAt === null &&
        resendCaptured.length === 1;

      recordCheck(
        'FIX2-07',
        'DEF-P3-SWEEP-RETRY-STRANDED',
        'Abandoned PROCESSING lease after worker crash is reclaimed and sends 1 email',
        ok,
        `status=${dRecovered.status}, att=${dRecovered.attempts}, lease=${dRecovered.leaseExpiresAt}, mails=${resendCaptured.length}`
      );
    }

    // FIX2-08: 5 concurrent cron workers on a due retryable FAILED digest -> EXACTLY 1 email (zero duplicates)
    {
      resetMailbox();
      const adm = await seedBaseAdminAndYear();
      const gEmail = 'family.concurrent@example.edu.np';
      await seedStudent(db, { uid: 'r8_c1', name: 'Conc Child', studentId: 'R8-01', className: '5', guardianName: 'Conc Parent', guardianEmail: gEmail });
      await seedDraftExamForPublish(db, {
        examId: 'ex_r8_c5',
        examName: 'First Terminal Examination',
        className: '5',
        students: [{ uid: 'r8_c1', studentId: 'R8-01', name: 'Conc Child', marks: 86 }]
      });

      resendMode = 'FAIL_503';
      await api(baseUrl, 'POST', '/api/results/publish-batch', adm.idToken, { examIds: ['ex_r8_c5'] });
      // Clear outbox so all 5 concurrent workers race directly on the FAILED digest sweep
      const obSnap = await db.collection('notification_outbox').get();
      for (const o of obSnap.docs) await o.ref.delete();

      await sleep(80);
      resendMode = 'ACCEPT';
      resendDelayMs = 60;
      const results = await Promise.all([
        api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders),
        api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders),
        api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders),
        api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders),
        api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders)
      ]);
      const dFinal = (await db.collection('guardian_email_digests').get()).docs[0]?.data() || {};
      const concNotifsSnap = await db.collection('notifications').where('recipientUid', '==', 'r8_c1').get();
      const concNotif = concNotifsSnap.docs[0]?.data() || {};

      const ok =
        results.every((r) => r.status === 200) &&
        dFinal.status === 'ACCEPTED' &&
        resendCaptured.length === 1 &&
        concNotifsSnap.size === 1 &&
        concNotif.emailStatus === 'ACCEPTED' &&
        concNotif.emailDeliveryConfirmed === false;

      recordCheck(
        'FIX2-08',
        'DEF-P3-SWEEP-RETRY-STRANDED',
        '5 concurrent cron sweeps on due FAILED digest send exactly 1 email & keep 1 notification doc (transactional lease lock)',
        ok,
        `httpStatuses=${results.map((r) => r.status).join(',')}, digestStatus=${dFinal.status}, notifs=${concNotifsSnap.size}:${concNotif.emailStatus}, mails=${resendCaptured.length}`
      );
    }

    // FIX2-09: Already ACCEPTED guardian digest & 3 repeated cron sweeps -> 0 additional emails & 1 notification doc
    {
      const mailsBefore = resendCaptured.length;
      const notifsBeforeSnap = await db.collection('notifications').where('recipientUid', '==', 'r8_c1').get();
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      const mailsAfter = resendCaptured.length;
      const notifsAfterSnap = await db.collection('notifications').where('recipientUid', '==', 'r8_c1').get();
      recordCheck(
        'FIX2-09',
        'DEF-P3-SWEEP-RETRY-STRANDED',
        'Repeated cron sweeps on already ACCEPTED digest send 0 additional emails & create 0 extra notifications',
        mailsBefore === 1 &&
          mailsAfter === 1 &&
          notifsBeforeSnap.size === 1 &&
          notifsAfterSnap.size === 1 &&
          notifsBeforeSnap.docs[0]?.id === notifsAfterSnap.docs[0]?.id,
        `mailsBefore=${mailsBefore}, mailsAfter=${mailsAfter}, notifsBefore=${notifsBeforeSnap.size}, notifsAfter=${notifsAfterSnap.size}`
      );
    }

    // FIX2-10: Unpublish before retry -> 0 emails sent, digest transitions to HALTED_UNPUBLISHED
    {
      resetMailbox();
      const adm = await seedBaseAdminAndYear();
      const gEmail = 'family.unpub@example.edu.np';
      await seedStudent(db, { uid: 'r10_c1', name: 'Unpub Child', studentId: 'R10-01', className: '6', guardianName: 'Unpub Parent', guardianEmail: gEmail });
      await seedDraftExamForPublish(db, {
        examId: 'ex_r10_c6',
        examName: 'First Terminal Examination',
        className: '6',
        students: [{ uid: 'r10_c1', studentId: 'R10-01', name: 'Unpub Child', marks: 77 }]
      });

      resendMode = 'FAIL_503';
      await api(baseUrl, 'POST', '/api/results/publish-batch', adm.idToken, { examIds: ['ex_r10_c6'] });
      const dBefore = (await db.collection('guardian_email_digests').get()).docs[0]?.data() || {};
      const nBeforeSnap = await db.collection('notifications').where('recipientUid', '==', 'r10_c1').get();
      const nBeforeId = nBeforeSnap.docs[0]?.id || '';

      // Admin unpublishes before retry runs
      const unpub = await api(baseUrl, 'POST', '/api/results/unpublish', adm.idToken, {
        examId: 'ex_r10_c6',
        reason: 'Correction required before parent email'
      });

      resendMode = 'ACCEPT';
      await sleep(80);
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      const dAfter = (await db.collection('guardian_email_digests').get()).docs[0]?.data() || {};
      const nAfterSnap = await db.collection('notifications').where('recipientUid', '==', 'r10_c1').get();
      const nAfterId = nAfterSnap.docs[0]?.id || '';
      const nAfter = nAfterSnap.docs[0]?.data() || {};

      const ok =
        dBefore.status === 'FAILED' &&
        dBefore.retryable === true &&
        unpub.status === 200 &&
        dAfter.status === 'HALTED_UNPUBLISHED' &&
        dAfter.retryable === false &&
        dAfter.nextRetryAt === null &&
        nBeforeSnap.size === 1 &&
        nAfterSnap.size === 1 &&
        nBeforeId === nAfterId &&
        nAfter.emailStatus === 'HALTED_UNPUBLISHED' &&
        nAfter.emailRetryable === false &&
        nAfter.emailNextRetryAt === null &&
        nAfter.deliveryConfirmed === false &&
        nAfter.emailDeliveryConfirmed === false &&
        resendCaptured.length === 0;

      recordCheck(
        'FIX2-10',
        'DEF-P3-SWEEP-RETRY-STRANDED',
        'Unpublish before retry halts dispatch (0 emails) and updates same notification doc to HALTED_UNPUBLISHED',
        ok,
        `before=${dBefore.status} -> unpub=${unpub.status} -> after=(${dAfter.status},retryable=${dAfter.retryable}), notif=${nAfter.emailStatus} sameDoc=${nBeforeId === nAfterId} count=${nAfterSnap.size}, mails=${resendCaptured.length}`
      );
    }

    // FIX2-11, FIX2-12, FIX2-13: Retry after sibling WITHDRAWN + authoritative notification record identity consistency
    {
      resetMailbox();
      const adm = await seedBaseAdminAndYear();
      const gEmail = 'family.withdrawn@example.edu.np';
      await seedStudent(db, { uid: 'r11_c1', name: 'Active Sibling', studentId: 'R11-01', className: '4', guardianName: 'Withdraw Parent', guardianEmail: gEmail });
      await seedStudent(db, { uid: 'r11_c2', name: 'Withdrawn Sibling', studentId: 'R11-02', className: '7', guardianName: 'Withdraw Parent', guardianEmail: gEmail });
      await seedDraftExamForPublish(db, {
        examId: 'ex_r11_c4',
        examName: 'First Terminal Examination',
        className: '4',
        students: [{ uid: 'r11_c1', studentId: 'R11-01', name: 'Active Sibling', marks: 90 }]
      });

      await api(baseUrl, 'POST', '/api/results/publish-batch', adm.idToken, { examIds: ['ex_r11_c4'] });
      const initNotifsSnap = await db.collection('notifications').where('recipientUid', '==', 'r11_c1').get();
      const initNotifDocId = initNotifsSnap.docs[0]?.id || '';
      const initNotifData = initNotifsSnap.docs[0]?.data() || {};

      // Withdraw sibling 2
      await db.collection('users').doc('r11_c2').set({ status: 'WITHDRAWN', enrollmentStatus: 'WITHDRAWN' }, { merge: true });
      await db.collection('student_enrollments').doc('r11_c2_2082').set({ status: 'WITHDRAWN' }, { merge: true });

      // First sweep hits 503
      resendMode = 'FAIL_503';
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      const dMid = (await db.collection('guardian_email_digests').get()).docs[0]?.data() || {};
      const failNotifsSnap = await db.collection('notifications').where('recipientUid', '==', 'r11_c1').get();
      const failNotifDocId = failNotifsSnap.docs[0]?.id || '';
      const failNotifData = failNotifsSnap.docs[0]?.data() || {};

      // Recover to 200 -> sweep after backoff
      resendMode = 'ACCEPT';
      await sleep(80);
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);

      const digestsSnap = await db.collection('guardian_email_digests').get();
      const dispatchesSnap = await db.collection('publication_email_dispatches').get();
      const notifsSnap = await db.collection('notifications').where('recipientUid', '==', 'r11_c1').get();
      const dFinal = digestsSnap.docs[0]?.data() || {};
      const disp0 = dispatchesSnap.docs[0]?.data() || {};
      const finalNotifDocId = notifsSnap.docs[0]?.id || '';
      const notif0 = notifsSnap.docs[0]?.data() || {};

      const ok11 =
        dMid.status === 'FAILED' &&
        dMid.retryable === true &&
        dFinal.status === 'ACCEPTED' &&
        resendCaptured.length === 1 &&
        resendCaptured[0].text.includes('Active Sibling') &&
        !resendCaptured[0].text.includes('Withdrawn Sibling');

      recordCheck(
        'FIX2-11',
        'DEF-P3-SWEEP-RETRY-STRANDED',
        'Retry after sibling WITHDRAWN recovers with 1 email listing only active sibling',
        ok11,
        `mid=${dMid.status} -> final=${dFinal.status}, mails=${resendCaptured.length}`
      );

      const ok12 =
        digestsSnap.size === 1 &&
        initNotifsSnap.size === 1 &&
        failNotifsSnap.size === 1 &&
        notifsSnap.size === 1 &&
        Boolean(initNotifDocId) &&
        initNotifDocId === failNotifDocId &&
        failNotifDocId === finalNotifDocId &&
        initNotifData.emailStatus === 'DIGEST_PENDING' &&
        failNotifData.emailStatus === 'FAILED' &&
        failNotifData.emailRetryable === true &&
        failNotifData.emailAttempts === 1 &&
        Boolean(failNotifData.emailNextRetryAt) &&
        failNotifData.deliveryConfirmed === false &&
        dFinal.status === 'ACCEPTED' &&
        dFinal.deliveryConfirmed === false &&
        disp0.status === 'ACCEPTED' &&
        disp0.deliveryConfirmed === false &&
        disp0.digestId === dFinal.digestId &&
        notif0.emailStatus === 'ACCEPTED' &&
        notif0.emailRetryable === false &&
        notif0.emailNextRetryAt === null &&
        notif0.deliveryConfirmed === false &&
        notif0.emailDeliveryConfirmed === false &&
        notif0.digestId === dFinal.digestId &&
        notif0.createdAt === initNotifData.createdAt &&
        resendCaptured.length === 1;

      recordCheck(
        'FIX2-12',
        'DEF-P3-SWEEP-RETRY-STRANDED',
        'Authoritative single notification doc reused across publish -> 503 FAILED -> 200 ACCEPTED (same ID, deliveryConfirmed: false)',
        ok12,
        `notifCounts=(${initNotifsSnap.size}/${failNotifsSnap.size}/${notifsSnap.size}), sameId=${initNotifDocId === failNotifDocId && failNotifDocId === finalNotifDocId}, states=(${initNotifData.emailStatus}->${failNotifData.emailStatus}[att=${failNotifData.emailAttempts},retryable=${failNotifData.emailRetryable}]->${notif0.emailStatus}), disp=${disp0.status}, deliveryConfirmed=${dFinal.deliveryConfirmed}, mails=${resendCaptured.length}`
      );

      // FIX2-13: Repeated cron sweeps never create additional notification records
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      const afterRepeatedSnap = await db.collection('notifications').where('recipientUid', '==', 'r11_c1').get();
      recordCheck(
        'FIX2-13',
        'DEF-P3-SWEEP-RETRY-STRANDED',
        'Repeated cron sweeps create 0 duplicate notification records and preserve original doc ID',
        afterRepeatedSnap.size === 1 &&
          afterRepeatedSnap.docs[0]?.id === initNotifDocId &&
          afterRepeatedSnap.docs[0]?.data()?.emailStatus === 'ACCEPTED' &&
          resendCaptured.length === 1,
        `notifCount=${afterRepeatedSnap.size}, sameId=${afterRepeatedSnap.docs[0]?.id === initNotifDocId}, mails=${resendCaptured.length}`
      );
    }

    // Refresh app instance so subsequent cases stay within the per-instance 30-req/min cron rate limit
    await new Promise<void>((r) => httpServer.close(() => r()));
    const app2 = await createApp({ skipOutboxWorker: true });
    httpServer = http.createServer(app2);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    baseUrl = `http://127.0.0.1:${(httpServer.address() as net.AddressInfo).port}`;

    // FIX2-14: Cycle-2 republication preserves Cycle-1 notification record and creates distinct Cycle-2 record
    {
      resetMailbox();
      const adm = await seedBaseAdminAndYear();
      const gEmail = 'family.cycle2@example.edu.np';
      await seedStudent(db, { uid: 'r14_c1', name: 'Cycle Two Child', studentId: 'R14-01', className: '5', guardianName: 'Cycle Parent', guardianEmail: gEmail });
      await seedDraftExamForPublish(db, {
        examId: 'ex_r14_c5',
        examName: 'First Terminal Examination',
        className: '5',
        students: [{ uid: 'r14_c1', studentId: 'R14-01', name: 'Cycle Two Child', marks: 82 }]
      });

      // Cycle 1 publish -> sweep failure -> recovery
      resendMode = 'FAIL_503';
      await api(baseUrl, 'POST', '/api/results/publish-batch', adm.idToken, { examIds: ['ex_r14_c5'] });
      resendMode = 'ACCEPT';
      await sleep(80);
      const c1Sweep = await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);
      const c1Notifs = await db.collection('notifications').where('recipientUid', '==', 'r14_c1').get();
      const c1DocId = c1Notifs.docs[0]?.id || '';
      const c1DataBefore = c1Notifs.docs[0]?.data() || {};

      // Unpublish -> re-approve -> Cycle 2 republish
      const unpubRes = await api(baseUrl, 'POST', '/api/results/unpublish', adm.idToken, {
        examId: 'ex_r14_c5',
        reason: 'Marks correction for Cycle 2 test'
      });
      await db.collection('exams').doc('ex_r14_c5').update({ status: 'APPROVED' });
      const pubC2Res = await api(baseUrl, 'POST', '/api/results/publish-batch', adm.idToken, { examIds: ['ex_r14_c5'] });

      const allNotifs = await db.collection('notifications').where('recipientUid', '==', 'r14_c1').get();
      const c1DocAfter = allNotifs.docs.find((d) => d.id === c1DocId)?.data() || {};
      const c2Doc = allNotifs.docs.find((d) => d.id !== c1DocId);
      const c2Data = c2Doc?.data() || {};

      const ok =
        c1Sweep.status === 200 &&
        c1Notifs.size === 1 &&
        c1DataBefore.preparationCycle === 1 &&
        c1DataBefore.emailStatus === 'ACCEPTED' &&
        unpubRes.status === 200 &&
        pubC2Res.status === 200 &&
        allNotifs.size === 2 &&
        c1DocAfter.preparationCycle === 1 &&
        c1DocAfter.emailStatus === 'ACCEPTED' &&
        c1DocAfter.digestId === c1DataBefore.digestId &&
        Boolean(c2Doc) &&
        c2Data.preparationCycle === 2 &&
        c2Data.emailStatus === 'ACCEPTED' &&
        resendCaptured.length === 2;

      recordCheck(
        'FIX2-14',
        'DEF-P3-SWEEP-RETRY-STRANDED',
        'Cycle-2 republication preserves Cycle-1 notification record and creates distinct Cycle-2 notification record',
        ok,
        `c1Count=${c1Notifs.size}, totalAfterC2=${allNotifs.size}, c1Status=${c1DocAfter.emailStatus}, c2Cycle=${c2Data.preparationCycle}, c2Status=${c2Data.emailStatus}, mails=${resendCaptured.length}`
      );
    }

    // FIX2-15: Multi-student isolation in same exam/cycle & across cycles (no ID collisions)
    {
      resetMailbox();
      const adm = await seedBaseAdminAndYear();
      await seedStudent(db, { uid: 'r15_s1', name: 'Student One', studentId: 'R15-01', className: '4', guardianName: 'Parent One', guardianEmail: 'p1.iso@example.edu.np' });
      await seedStudent(db, { uid: 'r15_s2', name: 'Student Two', studentId: 'R15-02', className: '4', guardianName: 'Parent Two', guardianEmail: 'p2.iso@example.edu.np' });
      await seedDraftExamForPublish(db, {
        examId: 'ex_r15_c4',
        examName: 'First Terminal Examination',
        className: '4',
        students: [
          { uid: 'r15_s1', studentId: 'R15-01', name: 'Student One', marks: 85 },
          { uid: 'r15_s2', studentId: 'R15-02', name: 'Student Two', marks: 79 }
        ]
      });

      await api(baseUrl, 'POST', '/api/results/publish-batch', adm.idToken, { examIds: ['ex_r15_c4'] });
      const n1 = await db.collection('notifications').where('recipientUid', '==', 'r15_s1').get();
      const n2 = await db.collection('notifications').where('recipientUid', '==', 'r15_s2').get();
      const id1 = n1.docs[0]?.id || '';
      const id2 = n2.docs[0]?.id || '';

      const ok =
        n1.size === 1 &&
        n2.size === 1 &&
        Boolean(id1) &&
        Boolean(id2) &&
        id1 !== id2 &&
        n1.docs[0]?.data()?.recipientUid === 'r15_s1' &&
        n2.docs[0]?.data()?.recipientUid === 'r15_s2' &&
        n1.docs[0]?.data()?.emailStatus === 'ACCEPTED' &&
        n2.docs[0]?.data()?.emailStatus === 'ACCEPTED' &&
        resendCaptured.length === 2;

      recordCheck(
        'FIX2-15',
        'DEF-P3-SWEEP-RETRY-STRANDED',
        'Multiple students in same exam/cycle maintain separate non-colliding notification doc IDs',
        ok,
        `n1=${n1.size}(${id1.slice(0, 10)}), n2=${n2.size}(${id2.slice(0, 10)}), distinct=${id1 !== id2}, mails=${resendCaptured.length}`
      );
    }

    // FIX2-16: Legacy single notification record reuse (pre-existing non-canonical doc ID updated in place across retries)
    {
      resetMailbox();
      const adm = await seedBaseAdminAndYear();
      const gEmail = 'family.legacy1@example.edu.np';
      await seedStudent(db, { uid: 'r16_c1', name: 'Legacy Single Child', studentId: 'R16-01', className: '5', guardianName: 'Legacy Parent', guardianEmail: gEmail });
      await seedDraftExamForPublish(db, {
        examId: 'ex_r16_c5',
        examName: 'First Terminal Examination',
        className: '5',
        students: [{ uid: 'r16_c1', studentId: 'R16-01', name: 'Legacy Single Child', marks: 83 }]
      });

      // Seed 1 pre-existing legacy notification document using an arbitrary historical doc ID
      const legacyDocId = 'legacy_pub_notif_single_r16';
      await db.collection('notifications').doc(legacyDocId).set({
        notificationId: legacyDocId,
        recipientUid: 'r16_c1',
        recipientRole: 'student',
        type: 'RESULT_PUBLISHED',
        eventType: 'RESULT_PUBLISHED',
        eventId: 'legacy_pub_event_001',
        initialEventId: 'legacy_pub_event_001',
        examId: 'ex_r16_c5',
        examName: 'First Terminal Examination',
        preparationCycle: 1,
        emailStatus: 'FAILED',
        emailDeliveryConfirmed: false,
        deliveryConfirmed: false,
        read: true,
        readAt: '2026-01-01T00:00:00.000Z',
        createdAt: '2026-01-01T00:00:00.000Z'
      });

      resendMode = 'FAIL_503';
      await api(baseUrl, 'POST', '/api/results/publish-batch', adm.idToken, { examIds: ['ex_r16_c5'] });
      resendMode = 'ACCEPT';
      await sleep(80);
      await api(baseUrl, 'POST', '/api/internal/process-outbox', null, undefined, cronHeaders);

      const legacySnap = await db.collection('notifications').where('recipientUid', '==', 'r16_c1').get();
      const docData = legacySnap.docs[0]?.data() || {};

      const ok =
        legacySnap.size === 1 &&
        legacySnap.docs[0]?.id === legacyDocId &&
        docData.emailStatus === 'ACCEPTED' &&
        docData.deliveryConfirmed === false &&
        docData.emailDeliveryConfirmed === false &&
        docData.read === true &&
        docData.createdAt === '2026-01-01T00:00:00.000Z' &&
        docData.initialEventId === 'legacy_pub_event_001' &&
        resendCaptured.length === 1;

      recordCheck(
        'FIX2-16',
        'DEF-P3-SWEEP-RETRY-STRANDED',
        'Legacy single notification doc is reused in place without creating duplicates and preserves audit fields',
        ok,
        `count=${legacySnap.size}, docId=${legacySnap.docs[0]?.id}, status=${docData.emailStatus}, readPreserved=${docData.read}, mails=${resendCaptured.length}`
      );
    }

    // FIX2-17: Conflicting legacy duplicate notification records detected & reported without silent arbitrary overwrite
    {
      resetMailbox();
      await seedBaseAdminAndYear();
      const gEmail = 'family.ambig@example.edu.np';
      await seedStudent(db, { uid: 'r17_c1', name: 'Ambiguous Legacy Child', studentId: 'R17-01', className: '6', guardianName: 'Ambig Parent', guardianEmail: gEmail });
      await db.collection('exams').doc('ex_r17_c6').set({
        id: 'ex_r17_c6',
        name: 'First Terminal Examination',
        examType: 'First Terminal Examination',
        terminalExamType: 'FIRST_TERMINAL',
        class: '6',
        section: 'A',
        academicYear: '2082',
        canonicalAcademicYearId: '2082',
        published: true,
        status: 'PUBLISHED',
        preparationCycle: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });

      // Seed 2 pre-existing conflicting RESULT_PUBLISHED notification docs for the same (studentUid, examId, cycle=1)
      await db.collection('notifications').doc('legacy_dup_notif_a').set({
        notificationId: 'legacy_dup_notif_a',
        recipientUid: 'r17_c1',
        type: 'RESULT_PUBLISHED',
        eventType: 'RESULT_PUBLISHED',
        examId: 'ex_r17_c6',
        preparationCycle: 1,
        emailStatus: 'FAILED',
        createdAt: '2026-01-01T00:00:00.000Z'
      });
      await db.collection('notifications').doc('legacy_dup_notif_b').set({
        notificationId: 'legacy_dup_notif_b',
        recipientUid: 'r17_c1',
        type: 'RESULT_PUBLISHED',
        eventType: 'RESULT_PUBLISHED',
        examId: 'ex_r17_c6',
        preparationCycle: 1,
        emailStatus: 'DIGEST_PENDING',
        createdAt: '2026-01-02T00:00:00.000Z'
      });

      const { processParentDigestForExams } = await import('../../api/_lib/parentDigestEngine.js');
      const engineSummary = await processParentDigestForExams({
        db,
        eventId: 'digest_sweep_ambig_check',
        eventType: 'RESULT_PUBLICATION_BATCH',
        publicationBatchId: 'batch_ambig_check',
        targetExams: [
          {
            examId: 'ex_r17_c6',
            examType: 'First Terminal Examination',
            className: '6',
            section: 'A',
            academicYear: '2082',
            preparationCycle: 1
          }
        ]
      });

      const notifsAfterSnap = await db.collection('notifications').where('recipientUid', '==', 'r17_c1').get();
      const docA = notifsAfterSnap.docs.find((d) => d.id === 'legacy_dup_notif_a')?.data() || {};
      const docB = notifsAfterSnap.docs.find((d) => d.id === 'legacy_dup_notif_b')?.data() || {};
      const auditSnap = await db
        .collection('audit_logs')
        .where('action', '==', 'AMBIGUOUS_NOTIFICATION_RECORDS_DETECTED')
        .get();
      const auditDoc = auditSnap.docs[0]?.data() || {};

      const ok =
        engineSummary.ambiguousNotificationCount === 1 &&
        engineSummary.ambiguousNotificationRecords.length === 1 &&
        engineSummary.ambiguousNotificationRecords[0].docIds.includes('legacy_dup_notif_a') &&
        engineSummary.ambiguousNotificationRecords[0].docIds.includes('legacy_dup_notif_b') &&
        notifsAfterSnap.size === 2 &&
        docA.emailStatus === 'FAILED' &&
        docB.emailStatus === 'DIGEST_PENDING' &&
        auditSnap.size >= 1 &&
        Array.isArray(auditDoc.ambiguousDocIds) &&
        auditDoc.ambiguousDocIds.length === 2;

      recordCheck(
        'FIX2-17',
        'DEF-P3-SWEEP-RETRY-STRANDED',
        'Multiple conflicting legacy notification docs detected & reported without silent arbitrary overwrite',
        ok,
        `ambigCount=${engineSummary.ambiguousNotificationCount}, notifCount=${notifsAfterSnap.size}, docA=${docA.emailStatus}, docB=${docB.emailStatus}, auditLogs=${auditSnap.size}`
      );
    }
  } finally {
    await new Promise<void>((r) => httpServer.close(() => r()));
    await new Promise<void>((r) => resendMock.server.close(() => r()));
    await new Promise<void>((r) => smtpMock.server.close(() => r()));
  }

  const passCount = checks.filter((c) => c.status === 'PASS').length;
  const failCount = checks.filter((c) => c.status === 'FAIL').length;
  const fix1Pass = checks.filter((c) => c.defect === 'DEF-P4-TEACHER-NOTICE-IDOR' && c.status === 'PASS').length;
  const fix1Total = checks.filter((c) => c.defect === 'DEF-P4-TEACHER-NOTICE-IDOR').length;
  const fix2Pass = checks.filter((c) => c.defect === 'DEF-P3-SWEEP-RETRY-STRANDED' && c.status === 'PASS').length;
  const fix2Total = checks.filter((c) => c.defect === 'DEF-P3-SWEEP-RETRY-STRANDED').length;

  const output = {
    executedAt: new Date().toISOString(),
    summary: {
      total: checks.length,
      pass: passCount,
      fail: failCount,
      fix1: { pass: fix1Pass, total: fix1Total, status: fix1Pass === fix1Total ? 'PASS' : 'FAIL' },
      fix2: { pass: fix2Pass, total: fix2Total, status: fix2Pass === fix2Total ? 'PASS' : 'FAIL' }
    },
    checks
  };

  fs.writeFileSync(
    path.join(EVIDENCE_DIR, 'targeted_high_remediation_results.json'),
    JSON.stringify(output, null, 2),
    'utf8'
  );

  console.log('\n=======================================================');
  console.log(`TARGETED HIGH-SEVERITY REMEDIATION SUITE: ${passCount}/${checks.length} PASS, ${failCount} FAIL`);
  console.log(`  DEF-P4-TEACHER-NOTICE-IDOR:  ${fix1Pass}/${fix1Total} (${output.summary.fix1.status})`);
  console.log(`  DEF-P3-SWEEP-RETRY-STRANDED: ${fix2Pass}/${fix2Total} (${output.summary.fix2.status})`);
  console.log('=======================================================');

  if (failCount > 0) process.exit(1);
}

main().catch((err) => {
  console.error('[FATAL] Remediation verification suite crashed:', err);
  process.exit(1);
});
