import express, { Request, Response, NextFunction } from 'express';
import path from 'path';
import fs from 'fs';
import nodemailer from 'nodemailer';
import admin from 'firebase-admin';
import { getApps, getApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

import {
  BOOTSTRAP_OWNER_EMAIL,
  isUserProfileInactive,
  createSignedChallenge,
  verifyChallengeResponse,
  issueSignedVerificationToken,
  consumeVerificationToken,
  verifyTurnstileToken,
  getEffectiveNowMs,
  getSmtpTransportConfig,
  isSmtpAuthError,
  resolveResultNotificationRecipientEmail,
  buildResultPublicationEmailContent,
  buildParentResultDigestEmailContent,
  dispatchResultPublicationEmail,
  OFFICIAL_RESULTS_SENDER_EMAIL,
  OFFICIAL_SCHOOL_NAME_NE,
  OFFICIAL_SCHOOL_NAME_EN,
  OFFICIAL_SCHOOL_ADDRESS_NE,
  OFFICIAL_SCHOOL_ADDRESS_EN,
  resolveOfficialEmailLogoUrl,
  resolveCanonicalExamCycleKey,
  getFirebaseAdminCredential,
  isFirestoreCredentialUnavailableError,
  hasValidFirebaseIdTokenFormat,
  isAllowedOriginUrl,
  isStrictStagingAuthEnforced,
  assertStrictStagingTokenClaims
} from './api/_lib/auth.js';
import {
  processParentDigestForExams,
  extractCanonicalYear,
  sha256Hex,
  NON_ELIGIBLE_STUDENT_STATUSES,
  NON_ELIGIBLE_ENROLLMENT_STATUSES
} from './api/_lib/parentDigestEngine.js';
import {
  hybridGetDoc,
  hybridSetDoc,
  hybridQueryEq,
  hashOtpKeyed,
  issueSessionSeal,
  verifySessionSeal,
  issueSignedTrustToken,
  verifySignedTrustToken,
  issueSignedOtpChallengeToken,
  verifySignedOtpChallengeToken,
  resolveTrustedDeviceDocId,
  isAdminCredentialError,
  shouldSkipAdminFirestore,
  markAdminCredentialsUnavailable
} from './api/_lib/firestoreRest.js';
import {
  hashApprovalPin,
  verifyApprovalPin,
  validateApprovalPinFormat,
  computeServerApprovalPayloadHash,
  generateSingleUseApprovalToken,
  hashApprovalToken,
  validateBoundApprovalConsumption,
  formatPermanentStudentLedgerId,
  parsePermanentStudentLedgerSequence,
  DEFAULT_APPROVAL_TOKEN_TTL_MS,
  DEFAULT_MAX_PIN_FAILURES,
  DEFAULT_PIN_LOCKOUT_MS
} from './api/_lib/feeGovernanceCrypto.js';
import {
  computeMultiBillReversals,
  computeMultiFeeReversals,
  computeTransactionNetCash
} from './api/_lib/feeReversalAllocator.js';
import {
  formatBSDate,
  formatBSDateYMD,
  getBSYearMonthDate,
  NEPALI_MONTHS
} from './src/lib/nepaliDate.js';

function parseCookieHeader(req: Request): Record<string, string> {
  const rawCookieHeader = String(req.headers.cookie || '');
  const parsed: Record<string, string> = {};
  if (!rawCookieHeader) return parsed;
  rawCookieHeader.split(';').forEach((part) => {
    const eqIdx = part.indexOf('=');
    if (eqIdx > 0) {
      const k = part.slice(0, eqIdx).trim();
      const v = part.slice(eqIdx + 1).trim();
      if (k) {
        try {
          parsed[k] = decodeURIComponent(v);
        } catch {
          parsed[k] = v;
        }
      }
    }
  });
  return parsed;
}

type StatelessOtpAttemptEntry = { attempts: number; locked: boolean; used?: boolean; expiresAtMs: number };
const OTP_ATTEMPTS_CACHE_FILE = path.join('/tmp', 'shikshantar_stateless_otp_attempts.json');

class PersistentOtpAttemptStore extends Map<string, StatelessOtpAttemptEntry> {
  constructor() {
    super();
    this.hydrateFromDisk();
  }

  private hydrateFromDisk() {
    try {
      if (!fs.existsSync(OTP_ATTEMPTS_CACHE_FILE)) return;
      const raw = fs.readFileSync(OTP_ATTEMPTS_CACHE_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      const now = Date.now();
      if (parsed && typeof parsed === 'object') {
        for (const [key, val] of Object.entries(parsed)) {
          const entry = val as StatelessOtpAttemptEntry;
          if (entry && typeof entry.expiresAtMs === 'number' && entry.expiresAtMs > now) {
            super.set(key, entry);
          }
        }
      }
    } catch {
      // Ignore corrupt or missing cache file
    }
  }

  private persistToDisk() {
    try {
      const now = Date.now();
      const serializable: Record<string, StatelessOtpAttemptEntry> = {};
      for (const [key, val] of super.entries()) {
        if (val && val.expiresAtMs > now) {
          serializable[key] = val;
        }
      }
      fs.writeFileSync(OTP_ATTEMPTS_CACHE_FILE, JSON.stringify(serializable), { mode: 0o600 });
    } catch {
      // Non-fatal if /tmp write fails
    }
  }

  override set(key: string, value: StatelessOtpAttemptEntry): this {
    super.set(key, value);
    this.persistToDisk();
    return this;
  }

  override delete(key: string): boolean {
    const existed = super.delete(key);
    if (existed) this.persistToDisk();
    return existed;
  }
}

const statelessOtpAttempts = new PersistentOtpAttemptStore();

function getRealClientIp(req: Request): string {
  const cfIp = req.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) return cfIp.trim();
  const vercelIp = req.headers['x-vercel-forwarded-for'];
  if (typeof vercelIp === 'string' && vercelIp.trim()) return vercelIp.split(',')[0].trim();
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0].trim();
  return req.ip || req.socket.remoteAddress || '127.0.0.1';
}

async function syncUserSessionState(
  db: FirebaseFirestore.Firestore,
  idToken: string,
  uid: string,
  opts: {
    addSessionId?: string;
    removeSessionId?: string;
    replaceActiveSessions?: string[];
    enforceDeviceVerification?: boolean;
  }
): Promise<void> {
  if (shouldSkipAdminFirestore()) {
    if (opts.enforceDeviceVerification) {
      try {
        await hybridSetDoc(db, idToken, 'users', uid, { deviceVerificationEnforced: true }, { merge: true });
      } catch (restErr: any) {
        console.warn('[SECURITY] Could not persist deviceVerificationEnforced via REST:', restErr?.message || restErr);
      }
    }
    return;
  }

  const adminPayload: Record<string, any> = {};
  if (opts.replaceActiveSessions) {
    adminPayload.activeSessions = opts.replaceActiveSessions;
  } else if (opts.addSessionId) {
    adminPayload.activeSessions = FieldValue.arrayUnion(opts.addSessionId);
  } else if (opts.removeSessionId) {
    adminPayload.activeSessions = FieldValue.arrayRemove(opts.removeSessionId);
  }
  if (opts.enforceDeviceVerification) {
    adminPayload.deviceVerificationEnforced = true;
  }
  if (Object.keys(adminPayload).length === 0) return;

  try {
    await db.collection('users').doc(uid).set(adminPayload, { merge: true });
  } catch (err: any) {
    if (!isAdminCredentialError(err)) throw err;
    markAdminCredentialsUnavailable();
    // In Firestore REST mode, only persist deviceVerificationEnforced (activeSessions is tracked in user_sessions)
    if (opts.enforceDeviceVerification) {
      try {
        await hybridSetDoc(db, idToken, 'users', uid, { deviceVerificationEnforced: true }, { merge: true });
      } catch (restErr: any) {
        console.warn('[SECURITY] Could not persist deviceVerificationEnforced via REST:', restErr?.message || restErr);
      }
    }
  }
}

const PROTECTED_PRODUCTION_PROJECT_ID = 'project-4b410c97-a152-49e7-940';
const PROTECTED_PRODUCTION_DATABASE_ID = 'ai-studio-2507c181-4e37-4730-b71a-25b639c27e22';

function extractServerServiceAccountProjectId(): string {
  const rawServiceAccount = String(
    process.env.FIREBASE_SERVICE_ACCOUNT_KEY || process.env.GOOGLE_SERVICE_ACCOUNT_KEY || ''
  ).trim();
  if (!rawServiceAccount) return '';
  try {
    const jsonText = rawServiceAccount.startsWith('{')
      ? rawServiceAccount
      : Buffer.from(rawServiceAccount, 'base64').toString('utf8');
    const parsed = JSON.parse(jsonText);
    if (parsed && typeof parsed === 'object' && typeof parsed.project_id === 'string') {
      return parsed.project_id.trim();
    }
  } catch {
    // Ignore malformed service account JSON
  }
  return '';
}

function loadServerFirebaseConfig(): { projectId: string; firestoreDatabaseId: string } {
  if (process.env.USE_FIREBASE_EMULATOR === 'true' && process.env.GCLOUD_PROJECT) {
    return {
      projectId: String(process.env.GCLOUD_PROJECT).trim(),
      firestoreDatabaseId: '(default)'
    };
  }

  const explicitEnvProjectId = String(
    process.env.FIREBASE_PROJECT_ID ||
    process.env.STAGING_FIREBASE_PROJECT_ID ||
    extractServerServiceAccountProjectId() ||
    ''
  ).trim();
  const explicitEnvDatabaseId = String(process.env.FIREBASE_DATABASE_ID || process.env.STAGING_FIREBASE_DATABASE_ID || '').trim();

  if (process.env.REQUIRE_ISOLATED_STAGING === 'true') {
    if (!explicitEnvProjectId) {
      throw new Error('FATAL_STAGING_GUARD: REQUIRE_ISOLATED_STAGING=true but FIREBASE_PROJECT_ID is not set. Refusing to fall back to production.');
    }
    if (explicitEnvProjectId === PROTECTED_PRODUCTION_PROJECT_ID) {
      throw new Error(`FATAL_STAGING_GUARD: FIREBASE_PROJECT_ID (${explicitEnvProjectId}) matches protected production project!`);
    }
    if (explicitEnvDatabaseId === PROTECTED_PRODUCTION_DATABASE_ID) {
      throw new Error(`FATAL_STAGING_GUARD: FIREBASE_DATABASE_ID (${explicitEnvDatabaseId}) matches protected production database!`);
    }
    return {
      projectId: explicitEnvProjectId,
      firestoreDatabaseId: explicitEnvDatabaseId || '(default)'
    };
  }

  if (explicitEnvProjectId) {
    return {
      projectId: explicitEnvProjectId,
      firestoreDatabaseId: explicitEnvDatabaseId || '(default)'
    };
  }

  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(configPath)) {
      return JSON.parse(fs.readFileSync(configPath, 'utf8'));
    }
  } catch {
    // Fallback to environment variables
  }
  return {
    projectId: process.env.VITE_FIREBASE_PROJECT_ID || PROTECTED_PRODUCTION_PROJECT_ID,
    firestoreDatabaseId: process.env.VITE_FIREBASE_DATABASE_ID || PROTECTED_PRODUCTION_DATABASE_ID
  };
}

const firebaseConfig = loadServerFirebaseConfig();

export function getAdminApp() {
  if (getApps().length > 0) return getApp();
  const credential = getFirebaseAdminCredential();
  return initializeApp(
    credential
      ? { credential, projectId: firebaseConfig.projectId }
      : { projectId: firebaseConfig.projectId }
  );
}

export async function verifyServerIdTokenWithBridge(token: string, checkRevoked: boolean): Promise<admin.auth.DecodedIdToken> {
  const activeCfg = loadServerFirebaseConfig();
  const strictStaging = isStrictStagingAuthEnforced(activeCfg.projectId);
  if (strictStaging) {
    try {
      const parts = token.split('.');
      if (parts.length === 3) {
        const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
        if (claims?.aud || claims?.iss) {
          assertStrictStagingTokenClaims(claims, activeCfg.projectId);
        }
      }
    } catch (claimErr: any) {
      if (String(claimErr?.message || '').startsWith('STAGING_AUTH_')) {
        throw claimErr;
      }
    }
  }
  const mainApp = getAdminApp();
  try {
    const decoded = await getAuth(mainApp).verifyIdToken(token, checkRevoked);
    if (strictStaging) {
      assertStrictStagingTokenClaims(decoded, activeCfg.projectId);
    }
    return decoded;
  } catch (err: any) {
    if (strictStaging || process.env.REQUIRE_ISOLATED_STAGING === 'true') {
      throw err;
    }
    const msg = String(err?.message || err || '');
    const isAudMismatch =
      msg.includes('incorrect "aud" (audience) claim') ||
      msg.includes('incorrect "iss" (issuer) claim') ||
      err?.code === 'auth/argument-error';
    const isEmulator = process.env.USE_FIREBASE_EMULATOR === 'true' || Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST);
    if (isAudMismatch && !isEmulator && activeCfg.projectId !== PROTECTED_PRODUCTION_PROJECT_ID) {
      let bridgeApp = getApps().find((a) => a?.name === 'server-applet-oauth-jwt-verifier');
      if (!bridgeApp) {
        bridgeApp = initializeApp({ projectId: PROTECTED_PRODUCTION_PROJECT_ID }, 'server-applet-oauth-jwt-verifier');
      }
      return await getAuth(bridgeApp).verifyIdToken(token, false);
    }
    throw err;
  }
}

export function getAdminDb() {
  const app = getAdminApp();
  const activeCfg = loadServerFirebaseConfig();
  const isEmulator = process.env.USE_FIREBASE_EMULATOR === 'true' || Boolean(process.env.FIRESTORE_EMULATOR_HOST);
  const databaseId = isEmulator ? '(default)' : (activeCfg.firestoreDatabaseId || '(default)');
  return databaseId && databaseId !== '(default)' ? getFirestore(app, databaseId) : getFirestore(app);
}

import crypto from 'crypto';
import {
  normalizeTerminalExamType,
  buildCanonicalExamId,
  getCanonicalSection,
  validateSubjectConfigItem,
  parseAndValidateAcademicYear,
  CANONICAL_TERMINAL_EXAMS,
  getTerminalAvailability,
  computeSubjectWorkflowStatus,
  filterEligibleStudentsFromRaw
} from './src/lib/resultPreparationEngine.js';
import {
  calculateSubjectResult,
  calculateAggregateResult,
  validateMarkValue,
  computeMinPassMarks,
  isValidSchoolClass
} from './src/lib/nepalGradingEngine.js';
import { resolveStudentRemark } from './src/lib/studentRemarksEngine.js';
import { normalizeClass, getClassConfiguredSubjects, resolveSubjectTeachersForClass, generateAssignmentKey } from './src/lib/teacherAssignmentEngine.js';
import { buildStructuredBackupBundle } from './src/lib/backupExportEngine.js';
import {
  resolveGoogleSheetsServiceAccount,
  extractGoogleResourceId,
  pushBackupSnapshotViaServiceAccount,
  GoogleSheetsBackupError
} from './api/_lib/googleSheetsServiceAccount.js';

try {
  if (process.env.USE_FIREBASE_EMULATOR === 'true') {
    if (!process.env.FIRESTORE_EMULATOR_HOST) {
      process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8085';
    }
    if (!process.env.FIREBASE_AUTH_EMULATOR_HOST) {
      process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9098';
    }
  } else {
    delete process.env.FIRESTORE_EMULATOR_HOST;
    delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
  }
  delete process.env.GOOGLE_CLOUD_QUOTA_PROJECT;
  if (!admin.apps.length) {
    const credential = getFirebaseAdminCredential();
    admin.initializeApp(
      credential
        ? { credential, projectId: firebaseConfig.projectId }
        : { projectId: firebaseConfig.projectId }
    );
  }
  console.log('Firebase Admin initialized successfully.');
} catch (error) {
  console.error('Failed to initialize Firebase Admin:', error);
}

/**
 * Canonical Academic Year Identifier Resolver (Gap 1 Hardened)
 * - Identifies canonical academicYearId in Exams, Secure Results, and Enrollment records.
 * - Enforces exact canonical matching: studentYear === examYear.
 * - Legacy compatibility uses explicit, tested normalization (extracts valid 4-digit BS year, e.g. 2083 from "2083 BS" or "2083–2084 B.S.").
 * - Missing, ambiguous, or invalid identifiers fail closed (returns null).
 */
export function resolveCanonicalAcademicYearId(data: any): string | null {
  if (!data || typeof data !== 'object') return null;

  // 1. Direct canonical academicYearId field
  const rawId = data.academicYearId ?? data.targetAcademicYearId;
  if (typeof rawId === 'string' && rawId.trim()) {
    const clean = rawId.trim();
    const match = clean.match(/^(\d{4})/);
    return match ? match[1] : clean;
  }

  // 2. Numeric bsYear from student_enrollments
  if (typeof data.bsYear === 'number' && data.bsYear >= 2000 && data.bsYear <= 2200) {
    return String(data.bsYear);
  }

  // 3. Explicit legacy normalization rule for academicYear or session
  const legacyVal = data.academicYear ?? data.classAssignedYear ?? data.session;
  if (typeof legacyVal === 'string' && legacyVal.trim()) {
    const clean = legacyVal.trim();
    const match = clean.match(/^(20\d{2})/);
    if (match) return match[1];
  }

  // Fail closed if ambiguous or unresolvable
  return null;
}

export interface ServerCaller {
  uid: string;
  email: string;
  emailVerified: boolean;
  role: 'admin' | 'teacher' | 'student' | 'guest';
  adminTier: 'primary' | 'secondary' | '';
  userData: Record<string, any>;
  rawToken: string;
}

function isStrictClassTeacherAuthorized(
  userData: Record<string, any>,
  targetClass: string,
  targetSection: string,
  targetAcademicYear: string
): boolean {
  const pctClass = userData.primaryClassTeacher ? normalizeClass(String(userData.primaryClassTeacher)).trim().toLowerCase() : '';
  const pctSec = String(userData.primaryClassTeacherSection || '').trim();
  const pctYearRaw = String(userData.primaryClassTeacherYear || '').trim();
  if (!pctClass || !pctSec || !pctYearRaw) {
    return false;
  }

  const normTargetClass = normalizeClass(String(targetClass || '')).trim().toLowerCase();
  if (!normTargetClass || pctClass !== normTargetClass) {
    return false;
  }

  const parsedTeacherYear = parseAndValidateAcademicYear(pctYearRaw) || pctYearRaw;
  const parsedTargetYear = parseAndValidateAcademicYear(targetAcademicYear) || String(targetAcademicYear || '').trim();
  if (!parsedTargetYear || parsedTeacherYear !== parsedTargetYear) {
    return false;
  }

  const pctSecLower = pctSec.toLowerCase();
  const targetSecLower = String(targetSection || 'A').trim().toLowerCase();
  return pctSecLower === 'all' || pctSecLower === targetSecLower;
}

function isStrictSubjectTeacherAuthorized(
  userData: Record<string, any>,
  targetClass: string,
  targetSection: string,
  targetAcademicYear: string,
  subjectKeyOrName?: string
): boolean {
  const normTargetClass = normalizeClass(String(targetClass || '')).trim();
  const compactTargetClass = normTargetClass.replace(/\s+/g, '');
  const cleanSection = String(targetSection || 'A').trim() || 'A';
  const parsedYear = parseAndValidateAcademicYear(targetAcademicYear) || String(targetAcademicYear || '').trim();
  if (!normTargetClass || !parsedYear) return false;

  const assignments = Array.isArray(userData.teachingAssignments) ? userData.teachingAssignments : [];
  const assignmentMatch = assignments.some((a: any) => {
    const aCls = normalizeClass(String(a?.class || a?.className || '')).trim().toLowerCase();
    const aSec = String(a?.section || '').trim().toLowerCase();
    const aYear = parseAndValidateAcademicYear(String(a?.academicYear || '')) || String(a?.academicYear || '').trim();
    if (!aCls || !aSec || !aYear) return false;
    if (aCls !== normTargetClass.toLowerCase()) return false;
    if (aYear !== parsedYear) return false;
    if (aSec !== 'all' && aSec !== cleanSection.toLowerCase()) return false;
    if (subjectKeyOrName) {
      const targetSubj = String(subjectKeyOrName).trim().toLowerCase();
      const targetSubjCompact = targetSubj.replace(/[^a-z0-9_.-]/g, '');
      const aSubj = String(a?.subject || a?.subjectKey || '').trim().toLowerCase();
      const aSubjCompact = aSubj.replace(/[^a-z0-9_.-]/g, '');
      return aSubj === targetSubj || aSubjCompact === targetSubjCompact;
    }
    return true;
  });

  if (assignmentMatch) return true;

  const assignmentKeys: string[] = Array.isArray(userData.assignmentKeys) ? userData.assignmentKeys : [];
  if (assignmentKeys.length === 0) return false;

  if (subjectKeyOrName) {
    const cleanKey = String(subjectKeyOrName).replace(/[^a-zA-Z0-9_.-]/g, '');
    const candidateKeys = [
      `${normTargetClass}_${cleanKey}_${cleanSection}_${parsedYear}`.toLowerCase(),
      `${normTargetClass}_${cleanKey}_All_${parsedYear}`.toLowerCase(),
      `${compactTargetClass}_${cleanKey}_${cleanSection}_${parsedYear}`.toLowerCase(),
      `${compactTargetClass}_${cleanKey}_All_${parsedYear}`.toLowerCase(),
      generateAssignmentKey(normTargetClass, cleanKey, cleanSection, parsedYear).toLowerCase(),
      generateAssignmentKey(normTargetClass, cleanKey, 'All', parsedYear).toLowerCase()
    ];
    return assignmentKeys.some(k => candidateKeys.includes(String(k).toLowerCase()));
  }

  return assignmentKeys.some(k => {
    const parts = String(k).split('_');
    if (parts.length < 4) return false;
    const kYear = parts[parts.length - 1];
    const kSec = parts[parts.length - 2].toLowerCase();
    const kCls = parts[0].toLowerCase();
    return (kCls === normTargetClass.toLowerCase() || kCls === compactTargetClass.toLowerCase()) &&
      (kSec === 'all' || kSec === cleanSection.toLowerCase()) &&
      kYear === parsedYear;
  });
}

function isLegacyOrStrictClassTeacherAuthorized(
  userData: Record<string, any>,
  targetClass: string,
  targetSection: string,
  targetAcademicYear: string
): boolean {
  if (isStrictClassTeacherAuthorized(userData, targetClass, targetSection, targetAcademicYear)) {
    return true;
  }
  const normTargetClass = normalizeClass(String(targetClass || '')).trim().toLowerCase();
  const parsedTargetYear = parseAndValidateAcademicYear(targetAcademicYear) || String(targetAcademicYear || '').trim();
  const targetSecLower = String(targetSection || 'A').trim().toLowerCase();
  if (!normTargetClass) return false;

  if (userData.isClassTeacher === true) {
    const legClass = normalizeClass(String(userData.classTeacherClass || userData.class || '')).trim().toLowerCase();
    if (!legClass || legClass !== normTargetClass) return false;
    const legYearRaw = String(userData.classTeacherYear || userData.primaryClassTeacherYear || '').trim();
    if (legYearRaw) {
      const parsedLegYear = parseAndValidateAcademicYear(legYearRaw) || legYearRaw;
      if (parsedTargetYear && parsedLegYear !== parsedTargetYear) return false;
    }
    const legSec = String(userData.classTeacherSection || userData.section || '').trim().toLowerCase();
    if (legSec && legSec !== 'all' && legSec !== targetSecLower) return false;
    return true;
  }
  return false;
}

function resolveTeacherMatchedAssignmentsForExam(
  userData: Record<string, any>,
  normClass: string,
  normSec: string,
  normYear: string
): { matched: boolean; isClassTeacher: boolean; subjects: string[] } {
  const isClassTeacher = isLegacyOrStrictClassTeacherAuthorized(userData, normClass, normSec, normYear);
  const normTargetClassLower = normalizeClass(normClass).trim().toLowerCase();
  const compactTargetClassLower = normTargetClassLower.replace(/\s+/g, '');
  const cleanSectionLower = String(normSec || 'A').trim().toLowerCase();
  const parsedTargetYear = parseAndValidateAcademicYear(normYear) || String(normYear || '').trim();

  const subjectSet = new Set<string>();

  const teachingAssignments = Array.isArray(userData.teachingAssignments) ? userData.teachingAssignments : [];
  for (const a of teachingAssignments) {
    const aCls = normalizeClass(String(a?.class || a?.className || '')).trim().toLowerCase();
    const aSec = String(a?.section || '').trim().toLowerCase();
    const aYear = parseAndValidateAcademicYear(String(a?.academicYear || '')) || String(a?.academicYear || '').trim();
    if (aCls === normTargetClassLower && aYear === parsedTargetYear && (aSec === 'all' || aSec === cleanSectionLower)) {
      const subjName = String(a?.subject || a?.subjectName || a?.subjectKey || '').trim();
      if (subjName) subjectSet.add(subjName);
    }
  }

  const subjectAssignments = Array.isArray(userData.subjectAssignments) ? userData.subjectAssignments : [];
  for (const a of subjectAssignments) {
    const aCls = normalizeClass(String(a?.class || a?.className || '')).trim().toLowerCase();
    const aSec = String(a?.section || 'All').trim().toLowerCase();
    const aYearRaw = String(a?.academicYear || '').trim();
    const aYear = aYearRaw ? (parseAndValidateAcademicYear(aYearRaw) || aYearRaw) : '';
    if (
      aCls === normTargetClassLower &&
      (!aYear || aYear === parsedTargetYear) &&
      (aSec === 'all' || aSec === cleanSectionLower)
    ) {
      const subjName = String(a?.subject || a?.subjectName || a?.subjectKey || '').trim();
      if (subjName) subjectSet.add(subjName);
    }
  }

  const assignmentKeys: string[] = Array.isArray(userData.assignmentKeys) ? userData.assignmentKeys : [];
  for (const k of assignmentKeys) {
    const parts = String(k).split('_');
    if (parts.length < 4) continue;
    const kYear = parts[parts.length - 1];
    const kSec = parts[parts.length - 2].toLowerCase();
    const kCls = parts[0].toLowerCase();
    const kSubj = parts.slice(1, parts.length - 2).join(' ').trim();
    if (
      (kCls === normTargetClassLower || kCls === compactTargetClassLower) &&
      (kSec === 'all' || kSec === cleanSectionLower) &&
      kYear === parsedTargetYear
    ) {
      if (kSubj) subjectSet.add(kSubj);
    }
  }

  // Fallback legacy check only if no modern teachingAssignments/assignmentKeys exist
  if (
    teachingAssignments.length === 0 &&
    assignmentKeys.length === 0 &&
    Array.isArray(userData.assignedClasses) &&
    userData.assignedClasses.some((c: any) => normalizeClass(String(c || '')).trim().toLowerCase() === normTargetClassLower)
  ) {
    const legacySubjects = Array.isArray(userData.assignedSubjects) ? userData.assignedSubjects : [];
    legacySubjects.forEach((s: any) => {
      const cleanS = String(s || '').trim();
      if (cleanS) subjectSet.add(cleanS);
    });
    if (subjectSet.size === 0 && !isClassTeacher) {
      subjectSet.add('Assigned Class Subject');
    }
  }

  const hasSubjectMatch =
    subjectSet.size > 0 ||
    isStrictSubjectTeacherAuthorized(userData, normClass, normSec, normYear);

  return {
    matched: isClassTeacher || hasSubjectMatch,
    isClassTeacher,
    subjects: Array.from(subjectSet)
  };
}

async function notifyTeachersOfExamInitialization(
  db: FirebaseFirestore.Firestore,
  params: {
    examId: string;
    examTitle: string;
    normClass: string;
    normSec: string;
    normYear: string;
    initiatorUid: string;
    initiatorName: string;
    initiatorRole: string;
    preparationCycle?: number;
  }
): Promise<{ notifiedCount: number; teacherUids: string[]; sentExternal: number }> {
  const {
    examId,
    examTitle,
    normClass,
    normSec,
    normYear,
    initiatorUid,
    initiatorName,
    initiatorRole,
    preparationCycle = 1
  } = params;

  const teachersSnap = await db
    .collection('users')
    .where('role', 'in', ['teacher', 'class_teacher'])
    .get();

  const notifiedUids: string[] = [];
  let sentExternal = 0;
  const nowIso = new Date().toISOString();
  const sectionLabel = normSec && normSec.toLowerCase() !== 'all' ? ` (Section ${normSec})` : '';
  const initiatorLabel = initiatorRole === 'admin' ? `Admin (${initiatorName})` : `Class Teacher (${initiatorName})`;

  // External emails deferred by policy unless explicitly enabled; portal bell delivers immediately.
  const sendOptionalTeacherInitEmail = process.env.ENABLE_TEACHER_INIT_EMAIL === 'true';
  const smtpConfig = sendOptionalTeacherInitEmail
    ? getSmtpTransportConfig()
    : { configured: false, user: '', fromResults: '', fromSecurity: '', fromGeneral: '', transportOptions: null };
  const transporter = smtpConfig.configured && smtpConfig.transportOptions
    ? nodemailer.createTransport(smtpConfig.transportOptions as any)
    : null;

  for (const tDoc of teachersSnap.docs) {
    const tData = tDoc.data() || {};
    if (tDoc.id === initiatorUid) continue;
    if (tData.isDeleted === true || isUserProfileInactive(tData)) continue;

    const assignment = resolveTeacherMatchedAssignmentsForExam(tData, normClass, normSec, normYear);
    if (!assignment.matched) continue;

    const notificationId = crypto
      .createHash('sha256')
      .update(JSON.stringify(['RESULT_PREP_REQUIRED', examId, preparationCycle, tDoc.id]))
      .digest('hex');

    const notifRef = db.collection('notifications').doc(notificationId);
    const existingNotifSnap = await notifRef.get();
    if (existingNotifSnap.exists) {
      notifiedUids.push(tDoc.id);
      continue;
    }

    const roleDetailParts: string[] = [];
    if (assignment.subjects.length > 0) {
      roleDetailParts.push(`Subjects: ${assignment.subjects.join(', ')}`);
    } else if (assignment.isClassTeacher) {
      roleDetailParts.push('Role: Class Teacher');
    }

    const detailSuffix = roleDetailParts.length > 0 ? ` [${roleDetailParts.join(' | ')}]` : '';
    const title = `Result Preparation Opened — ${examTitle} (Class ${normClass}${normSec && normSec.toLowerCase() !== 'all' ? `-${normSec}` : ''})`;
    const message = `${initiatorLabel} opened ${examTitle} for Class ${normClass}${sectionLabel} (${normYear} BS, Cycle ${preparationCycle}). Please prepare and submit marks for your assigned subjects.${detailSuffix}`;

    let emailStatus = 'DEFERRED_BY_POLICY';
    if (sendOptionalTeacherInitEmail && transporter) {
      const teacherEmail = String(tData.email || '').trim();
      if (teacherEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(teacherEmail)) {
        try {
          await transporter.sendMail({
            from: `"Shikshantar Academy Portal" <${smtpConfig.fromGeneral}>`,
            replyTo: smtpConfig.fromGeneral,
            to: teacherEmail,
            subject: title,
            text: message
          });
          emailStatus = 'SENT';
          sentExternal++;
        } catch {
          emailStatus = 'FAILED';
        }
      }
    }

    await notifRef.set({
      notificationId,
      recipientUid: tDoc.id,
      recipientRole: 'teacher',
      type: 'RESULT_PREP_REQUIRED',
      eventType: 'RESULT_PREP_REQUIRED',
      eventId: examId,
      examId,
      preparationCycle,
      title,
      message,
      link: `/admin?tab=prep&examId=${encodeURIComponent(examId)}`,
      classId: normClass,
      sectionId: normSec || 'A',
      academicYearId: normYear,
      academicYear: normYear,
      metadata: {
        examTitle,
        subjects: assignment.subjects,
        isClassTeacher: assignment.isClassTeacher,
        preparationCycle,
        initiatedByUid: initiatorUid,
        initiatedByName: initiatorName,
        initiatedByRole: initiatorRole
      },
      read: false,
      readAt: null,
      emailStatus,
      createdAt: nowIso,
      updatedAt: nowIso
    });

    notifiedUids.push(tDoc.id);
  }

  return {
    notifiedCount: notifiedUids.length,
    teacherUids: notifiedUids,
    sentExternal
  };
}

async function notifyAdminsIfAllSubjectsReady(
  db: FirebaseFirestore.Firestore,
  params: { examId: string; expectedSubjects?: string[] }
): Promise<{ ready: boolean; notifiedCount: number; pendingSubjects: string[] }> {
  const { examId, expectedSubjects } = params;
  const examSnap = await db.collection('exams').doc(examId).get();
  if (!examSnap.exists) {
    return { ready: false, notifiedCount: 0, pendingSubjects: [] };
  }

  const examData = examSnap.data() || {};
  if (examData.published === true || examData.status === 'PUBLISHED') {
    return { ready: false, notifiedCount: 0, pendingSubjects: [] };
  }

  const normClass = normalizeClass(String(examData.canonicalClassId || examData.class || '')).trim();
  const normSec = getCanonicalSection(examData.canonicalSectionId || examData.section || 'A');
  const rawYear = String(examData.canonicalAcademicYearId || examData.academicYear || '').trim();
  const normYear = parseAndValidateAcademicYear(rawYear) || rawYear;
  const preparationCycle = Number(examData.preparationCycle || 1);
  const examTitle = String(examData.name || examData.examType || 'Examination').trim();

  // Resolve configured enabled subjects authoritatively
  let configuredSubjects: string[] = [];
  if (Array.isArray(examData.subjectConfigs) && examData.subjectConfigs.length > 0) {
    configuredSubjects = examData.subjectConfigs
      .filter((sc: any) => sc.enabled !== false)
      .map((sc: any) => String(sc.subjectName || sc.subjectKey || '').trim())
      .filter(Boolean);
  } else {
    try {
      const customSnap = await db.collection('custom_subjects').get();
      const customList: any[] = customSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}) }));
      configuredSubjects = getClassConfiguredSubjects(normClass, customList);
    } catch {
      configuredSubjects = [];
    }
    if (configuredSubjects.length === 0 && Array.isArray(expectedSubjects) && expectedSubjects.length > 0) {
      configuredSubjects = expectedSubjects.map(s => String(s || '').trim()).filter(Boolean);
    }
  }

  if (configuredSubjects.length === 0) {
    return { ready: false, notifiedCount: 0, pendingSubjects: [] };
  }

  // Resolve eligible student UIDs
  const yearPolicy = normYear ? await resolveAcademicYearPolicy(db, normYear) : { currentAcademicYear: '2083' };
  const [enrollSnap, usersSnap, resultsSnap] = await Promise.all([
    db.collection('student_enrollments').get(),
    db.collection('users').where('role', '==', 'student').get(),
    db.collection('results').where('examId', '==', examId).get()
  ]);

  const eligible = filterEligibleStudentsFromRaw({
    academicYear: normYear || '2083',
    currentAcademicYear: yearPolicy.currentAcademicYear,
    className: normClass,
    section: normSec,
    enrollmentDocs: enrollSnap.docs.map(d => ({ id: d.id, data: d.data() })),
    userDocs: usersSnap.docs.map(d => ({ id: d.id, data: d.data() }))
  });

  const targetUids: string[] = (eligible.students || []).map((s: any) => s.studentUid).filter(Boolean);
  const resultIndex = new Map<string, any>();
  for (const rDoc of resultsSnap.docs) {
    const rd = rDoc.data() || {};
    const uid = String(rd.studentUid || rd.studentId || '').trim();
    const sKey = String(rd.subject || rd.subjectKey || '').trim().toLowerCase();
    if (uid && sKey) {
      resultIndex.set(`${uid}::${sKey}`, rd);
    }
  }

  const subjectStatusMap = examData.subjectStatus || {};
  const pendingSubjects: string[] = [];

  for (const subj of configuredSubjects) {
    const statusEntry = subjectStatusMap[subj] || Object.entries(subjectStatusMap).find(([k]) => k.trim().toLowerCase() === subj.toLowerCase())?.[1];
    const wfStatus = String((statusEntry as any)?.status || 'NOT_STARTED').toUpperCase();
    const isSubmittedState = wfStatus === 'SUBMITTED' || wfStatus === 'RESUBMITTED' || wfStatus === 'APPROVED';

    if (!isSubmittedState) {
      pendingSubjects.push(subj);
      continue;
    }

    if (targetUids.length === 0) {
      pendingSubjects.push(subj);
      continue;
    }

    const subjLower = subj.toLowerCase();
    const subjCompact = subj.replace(/\s+/g, '').toLowerCase();
    let allStudentsComplete = true;
    for (const uid of targetUids) {
      const rd = resultIndex.get(`${uid}::${subjLower}`) || resultIndex.get(`${uid}::${subjCompact}`);
      if (!rd || rd.isIncomplete === true) {
        allStudentsComplete = false;
        break;
      }
      const hasTh = rd.hasTh !== false && (rd.thFull === undefined || Number(rd.thFull) > 0);
      const hasPr = rd.hasPr === true && Number(rd.prFull || 0) > 0;
      const thValid = !hasTh || (rd.thMarks !== null && rd.thMarks !== undefined && rd.thMarks !== '');
      const prValid = !hasPr || (rd.prMarks !== null && rd.prMarks !== undefined && rd.prMarks !== '');
      if (!thValid || !prValid) {
        allStudentsComplete = false;
        break;
      }
    }

    if (!allStudentsComplete) {
      pendingSubjects.push(subj);
    }
  }

  if (pendingSubjects.length > 0) {
    return { ready: false, notifiedCount: 0, pendingSubjects };
  }

  // All configured subjects are submitted with complete persisted marks -> Notify Admins idempotently (NEVER auto-publish!)
  const adminsSnap = await db
    .collection('users')
    .where('role', 'in', ['admin', 'ADMIN', 'Admin', 'super_admin', 'superadmin'])
    .get();

  const nowIso = new Date().toISOString();
  const secLabel = normSec && normSec.toLowerCase() !== 'all' ? `-${normSec}` : '';
  const title = 'Class Result Ready to Publish';
  const message = `All ${configuredSubjects.length} subjects for ${examTitle} (Class ${normClass}${secLabel}, ${normYear} BS) have complete submitted marks. Ready for Admin review and explicit publication.`;
  let notifiedCount = 0;

  for (const adminDoc of adminsSnap.docs) {
    const aData = adminDoc.data() || {};
    if (aData.isDeleted === true || isUserProfileInactive(aData)) continue;

    const notificationId = crypto
      .createHash('sha256')
      .update(JSON.stringify(['CLASS_RESULT_READY', examId, preparationCycle, adminDoc.id]))
      .digest('hex');

    const notifRef = db.collection('notifications').doc(notificationId);
    const existing = await notifRef.get();
    if (existing.exists) {
      notifiedCount++;
      continue;
    }

    await notifRef.set({
      notificationId,
      recipientUid: adminDoc.id,
      recipientRole: 'admin',
      type: 'CLASS_RESULT_READY',
      eventType: 'CLASS_RESULT_READY',
      eventId: examId,
      examId,
      preparationCycle,
      title,
      message,
      link: `/admin?tab=prep&examId=${encodeURIComponent(examId)}`,
      classId: normClass,
      sectionId: normSec || 'A',
      academicYearId: normYear,
      academicYear: normYear,
      metadata: {
        examTitle,
        subjectCount: configuredSubjects.length,
        studentCount: targetUids.length,
        preparationCycle,
        autoPublished: false
      },
      read: false,
      readAt: null,
      emailStatus: 'DEFERRED_BY_POLICY',
      createdAt: nowIso,
      updatedAt: nowIso
    });
    notifiedCount++;
  }

  return { ready: true, notifiedCount, pendingSubjects: [] };
}

interface AcademicYearPolicyResult {
  currentAcademicYear: string;
  currentAcademicYearTitle: string;
  currentBsYear: number;
  requestedYear: string;
  requestedBsYear: number;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  isCurrent: boolean;
  isFuture: boolean;
  isArchived: boolean;
  isInactive: boolean;
  canMutate: boolean;
  blockReason: string | null;
}

async function resolveAcademicYearPolicy(
  db: FirebaseFirestore.Firestore,
  requestedYearRaw: string
): Promise<AcademicYearPolicyResult> {
  const normRequested = parseAndValidateAcademicYear(requestedYearRaw) || String(requestedYearRaw || '').trim();
  let currentAcademicYear = '2083';
  let currentAcademicYearTitle = '2083 BS';
  let currentBsYear = 2083;
  let matchedDoc: Record<string, any> | null = null;

  try {
    const yearsSnap = await db.collection('academic_years').get();
    if (!yearsSnap.empty) {
      const docs: Array<Record<string, any>> = yearsSnap.docs.map(d => ({ id: d.id, ...(d.data() as Record<string, any>) }));
      const currentDoc =
        docs.find(d => d.isCurrent === true) ||
        docs.filter(d => String(d.status || '').toUpperCase() === 'ACTIVE').sort((a, b) => Number(b.bsYear || b.id) - Number(a.bsYear || a.id))[0];
      if (currentDoc) {
        const parsedCur = parseAndValidateAcademicYear(String(currentDoc.academicYearId || currentDoc.id || currentDoc.bsYear || '2083')) || '2083';
        currentAcademicYear = parsedCur;
        currentBsYear = Number(currentDoc.bsYear) || parseInt(parsedCur, 10) || 2083;
        currentAcademicYearTitle = String(currentDoc.displayTitle || `${parsedCur} BS`);
      }
      matchedDoc = docs.find(d => {
        const dYear = parseAndValidateAcademicYear(String(d.academicYearId || d.id || d.bsYear || ''));
        return dYear === normRequested;
      }) || null;
    }
  } catch (err) {
    console.warn('[ACADEMIC_YEAR] Could not read academic_years collection, defaulting current year to 2083 BS:', err);
  }

  const requestedBsYear = parseInt(normRequested, 10) || currentBsYear;
  const isCurrent = normRequested === currentAcademicYear;
  const isFuture = requestedBsYear > currentBsYear;
  const rawStatus = String(matchedDoc?.status || '').toUpperCase();
  const status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED' =
    rawStatus === 'ARCHIVED'
      ? 'ARCHIVED'
      : rawStatus === 'INACTIVE' || isFuture
      ? 'INACTIVE'
      : rawStatus === 'ACTIVE'
      ? 'ACTIVE'
      : isCurrent
      ? 'ACTIVE'
      : 'ARCHIVED';

  const isArchived = status === 'ARCHIVED';
  const isInactive = status === 'INACTIVE';
  const canMutate = status === 'ACTIVE' && !isFuture;

  let blockReason: string | null = null;
  if (isFuture || isInactive) {
    blockReason = `Academic Year ${normRequested} BS is not active yet. The current academic year is ${currentAcademicYearTitle}. Please select ${currentAcademicYearTitle} to enter or manage results.`;
  } else if (isArchived) {
    blockReason = `Academic Year ${normRequested} BS is archived (read-only). Please select the current academic year (${currentAcademicYearTitle}) to modify results.`;
  }

  return {
    currentAcademicYear,
    currentAcademicYearTitle,
    currentBsYear,
    requestedYear: normRequested,
    requestedBsYear,
    status,
    isCurrent,
    isFuture,
    isArchived,
    isInactive,
    canMutate,
    blockReason
  };
}

export async function createApp(options?: {
  skipVite?: boolean;
  skipOutboxWorker?: boolean;
  injectedDb?: any;
  mockAuthResolver?: (req: Request) => ServerCaller | null;
  mockAuthAdmin?: {
    getUserByEmail: (email: string) => Promise<any>;
    createUser: (data: any) => Promise<{ uid: string }>;
    deleteUser?: (uid: string) => Promise<void>;
  };
}) {
  const app = express();
  const isTestInjectionActive = process.env.NODE_ENV === 'test' || process.env.ALLOW_TEST_INJECTION === '1';
  const resolveServerDb = () => (isTestInjectionActive && options?.injectedDb ? options.injectedDb : getAdminDb());
  const resolveServerAuthAdmin = () => (isTestInjectionActive && options?.mockAuthAdmin ? options.mockAuthAdmin : admin.auth());

  app.disable('x-powered-by');

  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
    }
    next();
  });

  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin && isAllowedOriginUrl(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Operation-ID, X-Shikshantar-Session-Id, X-Shikshantar-Device-Token');
    }
    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    next();
  });

  app.use(express.json({ limit: '1mb' }));

  const rateLimitMap = new Map<string, { count: number; resetTime: number }>();

  function rateLimiter(limit: number, windowMs: number) {
    return (req: Request, res: Response, next: NextFunction) => {
      const ip = getRealClientIp(req);
      const key = `${req.path}_${ip}`;
      const now = Date.now();
      if (rateLimitMap.size > 2000) {
        for (const [k, v] of rateLimitMap.entries()) {
          if (now > v.resetTime) rateLimitMap.delete(k);
        }
      }
      const entry = rateLimitMap.get(key);

      if (!entry || now > entry.resetTime) {
        rateLimitMap.set(key, { count: 1, resetTime: now + windowMs });
        return next();
      }

      if (entry.count >= limit) {
        return res.status(429).json({
          error: 'Too many requests. Rate limit exceeded. Please try again later.',
          retryAfterMs: entry.resetTime - now,
        });
      }

      entry.count++;
      next();
    };
  }

  async function verifyUserAuth(
    req: Request,
    res: Response,
    authOptions?: { allowPendingDeviceVerification?: boolean }
  ): Promise<ServerCaller | null> {
    if (isTestInjectionActive && options?.mockAuthResolver) {
      const injectedCaller = options.mockAuthResolver(req);
      if (!injectedCaller) {
        res.status(401).json({ error: 'Unauthorized: Test auth resolver rejected request.' });
        return null;
      }
      if (isUserProfileInactive(injectedCaller.userData || {})) {
        res.status(403).json({ error: 'Forbidden: User account is inactive, pending, or deleted.' });
        return null;
      }
      return injectedCaller;
    }

    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: "Unauthorized: Missing or malformed Authorization header. Expected 'Bearer <token>'." });
      return null;
    }

    const token = authHeader.split('Bearer ')[1]?.trim();
    if (!token || !hasValidFirebaseIdTokenFormat(token)) {
      res.status(401).json({ error: 'Unauthorized: Invalid, expired, or malformed authentication token.' });
      return null;
    }

    let decoded: admin.auth.DecodedIdToken;
    if (shouldSkipAdminFirestore()) {
      try {
        decoded = await verifyServerIdTokenWithBridge(token, false);
      } catch {
        res.status(401).json({
          error: 'Unauthorized: Invalid, expired, or malformed authentication token.'
        });
        return null;
      }
    } else {
      try {
        decoded = await verifyServerIdTokenWithBridge(token, true);
      } catch (err: any) {
        const msg = String(err?.message || err || '');
        const isHostProjectIamLookupError =
          isFirestoreCredentialUnavailableError(err) ||
          isAdminCredentialError(err) ||
          msg.includes('USER_PROJECT_DENIED') ||
          msg.includes('SERVICE_DISABLED') ||
          msg.includes('accessNotConfigured') ||
          msg.includes('serviceusage.services.use') ||
          msg.includes('identitytoolkit.googleapis.com');

        if (isHostProjectIamLookupError) {
          if ((isFirestoreCredentialUnavailableError(err) || isAdminCredentialError(err)) && !extractServerServiceAccountProjectId()) {
            markAdminCredentialsUnavailable();
          }
          try {
            decoded = await verifyServerIdTokenWithBridge(token, false);
          } catch {
            res.status(401).json({
              error: 'Unauthorized: Invalid, expired, or malformed authentication token.'
            });
            return null;
          }
        } else {
          const isRevoked = err?.code === 'auth/id-token-revoked';
          res.status(401).json({
            error: isRevoked
              ? 'Unauthorized: Session token has been revoked. Please sign in again.'
              : 'Unauthorized: Invalid, expired, or malformed authentication token.'
          });
          return null;
        }
      }
    }

    const db = getAdminDb();
    const userDoc = await hybridGetDoc(db, token, 'users', decoded.uid);
    const emailLower = (decoded.email || '').trim().toLowerCase();
    const isVerifiedBootstrapOwner = emailLower === BOOTSTRAP_OWNER_EMAIL && decoded.email_verified === true;

    if (!userDoc.exists) {
      if (isVerifiedBootstrapOwner) {
        return {
          uid: decoded.uid,
          email: decoded.email || BOOTSTRAP_OWNER_EMAIL,
          emailVerified: true,
          role: 'admin',
          adminTier: 'primary',
          userData: {
            email: decoded.email || BOOTSTRAP_OWNER_EMAIL,
            role: 'admin',
            adminTier: 'primary',
            active: true,
            status: 'approved'
          },
          rawToken: token
        };
      }
      res.status(403).json({ error: 'Forbidden: Authoritative user profile does not exist.' });
      return null;
    }

    const userData = userDoc.data || {};
    if (isUserProfileInactive(userData)) {
      res.status(403).json({ error: 'Forbidden: User account is inactive, pending, or deleted.' });
      return null;
    }

    const rawRole = String(userData.role || '').trim().toLowerCase();
    let role: ServerCaller['role'] | '' = '';
    if (rawRole === 'admin') role = 'admin';
    else if (rawRole === 'teacher' || rawRole === 'class_teacher') role = 'teacher';
    else if (rawRole === 'student') role = 'student';
    else if (rawRole === 'guest') role = 'guest';

    if (!role && isVerifiedBootstrapOwner) {
      role = 'admin';
    }

    if (!role) {
      res.status(403).json({ error: 'Forbidden: User account lacks a valid authoritative role.' });
      return null;
    }

    let adminTier: ServerCaller['adminTier'] = '';
    if (role === 'admin') {
      const rawTier = String(userData.adminTier || '').trim().toLowerCase();
      if (rawTier === 'primary' || isVerifiedBootstrapOwner) {
        adminTier = 'primary';
      } else {
        adminTier = 'secondary';
      }
    }

    if (!authOptions?.allowPendingDeviceVerification && (role === 'admin' || role === 'teacher' || role === 'student')) {
      const parsedCookies = parseCookieHeader(req);
      const reqSessionId = String(req.headers['x-shikshantar-session-id'] || parsedCookies.shikshantar_sid || '').trim();
      const reqDeviceToken = String(req.headers['x-shikshantar-device-token'] || parsedCookies.shikshantar_dt || '').trim();
      const nowMs = Date.now();
      let sessionVerified = false;

      if (reqSessionId) {
        const sDoc = await hybridGetDoc(db, token, 'user_sessions', reqSessionId);
        if (sDoc.exists) {
          const sData = sDoc.data || {};
          if (sData.userUid === decoded.uid) {
            if (sData.status === 'PENDING_VERIFICATION') {
              res.status(403).json({
                error: 'Device verification required. Please enter the 6-digit security code sent to your email.',
                code: 'DEVICE_VERIFICATION_REQUIRED'
              });
              return null;
            }
            if (sData.status === 'REVOKED' || sData.status === 'LOGGED_OUT') {
              res.status(401).json({
                error: 'Your session has been ended or revoked. Please sign in again.',
                code: 'SESSION_REVOKED',
                revoked: true
              });
              return null;
            }
            if (sData.status === 'ACTIVE') {
              const sealValid = verifySessionSeal(decoded.uid, reqSessionId, sData.sessionSeal);
              // In REST mode (no Admin SDK) when device verification is enforced, require unforgeable server sessionSeal
              if (sealValid || !userData.deviceVerificationEnforced || (!sDoc.viaRest && !sData.sessionSeal)) {
                sessionVerified = true;
              }
            }
          }
        }
      }

      if (!sessionVerified && userData.deviceVerificationEnforced === true) {
        let trustedTokenValid = false;
        if (reqDeviceToken) {
          const signedPayload = verifySignedTrustToken(reqDeviceToken, decoded.uid, nowMs);
          if (signedPayload) {
            const trustDoc = await hybridGetDoc(db, token, 'trusted_devices', signedPayload.did);
            if (trustDoc.exists) {
              const tData = trustDoc.data || {};
              if (
                tData.userUid === decoded.uid &&
                tData.revoked !== true &&
                Number(tData.expiresAtMs || 0) > nowMs
              ) {
                trustedTokenValid = true;
              }
            } else {
              // Signed token is cryptographically valid and has not been revoked in Firestore
              trustedTokenValid = true;
            }
          } else {
            const trustDocId = resolveTrustedDeviceDocId(decoded.uid, reqDeviceToken);
            const trustDoc = await hybridGetDoc(db, token, 'trusted_devices', trustDocId);
            if (trustDoc.exists && !trustDoc.viaRest) {
              const tData = trustDoc.data || {};
              if (
                tData.userUid === decoded.uid &&
                tData.revoked !== true &&
                tData.signedTrust !== true &&
                Number(tData.expiresAtMs || 0) > nowMs
              ) {
                trustedTokenValid = true;
              }
            }
          }
        }

        if (!trustedTokenValid) {
          res.status(403).json({
            error: 'Device verification required. Please complete the 6-digit email verification code.',
            code: 'DEVICE_VERIFICATION_REQUIRED'
          });
          return null;
        }
      }
    }

    return {
      uid: decoded.uid,
      email: decoded.email || userData.email || '',
      emailVerified: decoded.email_verified === true,
      role,
      adminTier,
      userData,
      rawToken: token
    };
  }

  async function requireAdminAuth(req: Request, res: Response): Promise<ServerCaller | null> {
    const caller = await verifyUserAuth(req, res);
    if (!caller) return null;
    if (caller.role !== 'admin') {
      res.status(403).json({ error: 'Forbidden: Administrative privileges required.' });
      return null;
    }
    return caller;
  }

  async function recordServerAuditLog(entry: {
    actorUid: string;
    actorEmail?: string;
    actorName?: string;
    actorRole: string;
    adminTier?: string;
    targetUid?: string;
    targetId?: string;
    targetType?: string;
    targetName?: string;
    studentUid?: string;
    studentId?: string;
    studentName?: string;
    studentClass?: string;
    academicYear?: string;
    enrollmentId?: string;
    previousValue?: string;
    newValue?: string;
    beforeState?: any;
    afterState?: any;
    action: string;
    result: string;
    reason?: string;
    category?: string;
    includeLedger?: boolean;
  }) {
    const now = new Date();
    const timestamp = now.toISOString();
    console.log(
      `[SECURITY AUDIT] ${timestamp} | Actor: ${entry.actorUid} (${entry.actorEmail || 'no-email'}) [${entry.actorRole}] | Action: ${entry.action} | Target: ${entry.targetName || entry.targetUid || entry.targetId || 'system'} | Result: ${entry.result} | Reason: ${entry.reason || 'N/A'}`
    );

    const hasInjectedDb = Boolean(isTestInjectionActive && options?.injectedDb);
    if (!hasInjectedDb && shouldSkipAdminFirestore()) {
      return;
    }

    try {
      const db = resolveServerDb();
      const resolvedTargetName = entry.targetName || entry.studentName || '';
      const logPayload: Record<string, any> = {
        actionType: entry.action,
        action: entry.action,
        category: entry.category || 'security',
        actorUid: entry.actorUid,
        adminUid: entry.actorUid,
        actorEmail: entry.actorEmail || '',
        adminEmail: entry.actorEmail || '',
        actorName: entry.actorName || entry.actorEmail || 'Administrator',
        adminName: entry.actorName || entry.actorEmail || 'Administrator',
        actorRole: entry.actorRole,
        adminTier: entry.adminTier || '',
        targetType: entry.targetType || '',
        targetUid: entry.targetUid || '',
        targetId: entry.targetId || entry.targetUid || '',
        targetName: resolvedTargetName,
        studentUid: entry.studentUid || entry.targetUid || '',
        studentId: entry.studentId || '',
        studentName: resolvedTargetName || 'System Target',
        studentClass: entry.studentClass || '-',
        academicYear: entry.academicYear || '',
        enrollmentId: entry.enrollmentId || '',
        previousValue: entry.previousValue !== undefined ? String(entry.previousValue) : 'N/A',
        newValue: entry.newValue !== undefined ? String(entry.newValue) : 'N/A',
        beforeState: entry.beforeState !== undefined ? entry.beforeState : null,
        afterState: entry.afterState !== undefined ? entry.afterState : null,
        result: entry.result,
        reason: entry.reason || '',
        timestamp: FieldValue.serverTimestamp(),
        createdAt: FieldValue.serverTimestamp(),
        timestampStr: timestamp,
        date: timestamp.split('T')[0],
      };
      await db.collection('audit_logs').add(logPayload);
      if (entry.includeLedger) {
        await db.collection('ledger_audit_logs').add(logPayload);
      }
    } catch {
      // Suppress audit log write error in background
    }
  }

  // Public non-secret client config (provides runtime Turnstile Site Key and read-only server project diagnostics)
  app.get('/api/auth/public-config', rateLimiter(120, 60000), (_req: Request, res: Response) => {
    const publicSiteKey = String(process.env.VITE_TURNSTILE_SITE_KEY || process.env.TURNSTILE_SITE_KEY || '')
      .trim()
      .replace(/^["']|["']$/g, '')
      .trim();
    const activeCfg = loadServerFirebaseConfig();
    const strictStaging = isStrictStagingAuthEnforced(activeCfg.projectId);
    return res.status(200).json({
      turnstileSiteKey: publicSiteKey,
      activeFirebaseProjectId: activeCfg.projectId,
      activeFirestoreDatabaseId: activeCfg.firestoreDatabaseId || '(default)',
      stagingIsolated: activeCfg.projectId !== PROTECTED_PRODUCTION_PROJECT_ID,
      crossProjectTokenBridgeDisabled: strictStaging,
      strictStagingTokenVerification: strictStaging,
      expectedAuthDomain: activeCfg.projectId !== PROTECTED_PRODUCTION_PROJECT_ID
        ? `${activeCfg.projectId}.firebaseapp.com`
        : `${PROTECTED_PRODUCTION_PROJECT_ID}.firebaseapp.com`
    });
  });

  // Server-Side Signed CAPTCHA Challenge & Verification Endpoint
  app.get('/api/auth/verify-captcha', rateLimiter(60, 60000), async (_req: Request, res: Response) => {
    try {
      const challenge = createSignedChallenge();
      return res.status(200).json({ success: true, ...challenge });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || 'Unable to generate security challenge.' });
    }
  });

  app.post(['/api/auth/verify-captcha', '/api/auth/verify-turnstile'], rateLimiter(45, 60000), async (req: Request, res: Response) => {
    try {
      const { turnstileToken, action, challengeToken, answer } = req.body || {};
      const db = getAdminDb();
      const nowMs = getEffectiveNowMs(req);
      const forwarded = req.headers['x-forwarded-for'];
      const remoteIp = typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : (req.ip || req.socket.remoteAddress || '127.0.0.1');

      if (turnstileToken) {
        const tsRes = await verifyTurnstileToken(db, String(turnstileToken), remoteIp, action ? String(action) : undefined, nowMs);
        if (!tsRes.valid || !tsRes.verificationToken) {
          return res.status(tsRes.statusCode || 400).json({
            success: false,
            error: tsRes.error || 'Cloudflare Turnstile verification rejected. Please try again.'
          });
        }
        return res.json({
          success: true,
          verificationToken: tsRes.verificationToken,
          verifiedAt: new Date(nowMs).toISOString()
        });
      }

      if (!challengeToken || typeof challengeToken !== 'string') {
        return res.status(400).json({ success: false, error: 'Missing Turnstile token or CAPTCHA challenge token. Please request a fresh challenge.' });
      }

      const check = verifyChallengeResponse(challengeToken, answer);
      if (!check.valid || !check.challengeId) {
        return res.status(400).json({ success: false, error: check.error || 'CAPTCHA verification failed.' });
      }

      const challengeRef = db.collection('used_captcha_challenges').doc(`chal_${check.challengeId}`);
      const claimed = await db.runTransaction(async (txn) => {
        const snap = await txn.get(challengeRef);
        if (snap.exists) return false;
        txn.set(challengeRef, { kind: 'challenge', usedAtMs: nowMs, usedAt: new Date(nowMs).toISOString() });
        return true;
      });

      if (!claimed) {
        return res.status(409).json({ success: false, error: 'Security challenge already consumed. Please solve a fresh challenge.' });
      }

      return res.json({
        success: true,
        verificationToken: issueSignedVerificationToken(check.challengeId, 'challenge', nowMs),
        verifiedAt: new Date(nowMs).toISOString()
      });
    } catch (error) {
      console.error('[SECURITY] Error during server captcha verification:', error);
      return res.status(500).json({
        success: false,
        error: 'Security verification error. Please try again.'
      });
    }
  });

  // Durable Server-Side Login Brute-Force Cooldown & Precheck (4 failed attempts -> 5m -> 15m -> 30m -> 60m progressive cooldown)
  const LOGIN_MAX_FAILED_ATTEMPTS = 4;
  const LOGIN_IP_LOCK_THRESHOLD = 40; // Higher IP threshold avoids blocking shared school Wi-Fi
  const LOGIN_COOLDOWN_TIERS_MS = [
    5 * 60 * 1000,   // Tier 1: 5 minutes after 4 consecutive failures
    15 * 60 * 1000,  // Tier 2: 15 minutes
    30 * 60 * 1000,  // Tier 3: 30 minutes
    60 * 60 * 1000   // Tier 4+: max 60 minutes (never permanent lockout)
  ];

  const memoryLoginLimits = new Map<string, Record<string, any>>();

  app.post('/api/auth/login-precheck', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const { identifier, verificationToken, turnstileToken, action } = req.body || {};
      const normIdentifier = String(identifier || '').trim().toLowerCase();
      if (!normIdentifier) {
        return res.status(400).json({ allowed: false, error: 'Account identifier is required.' });
      }

      const db = getAdminDb();
      const nowMs = getEffectiveNowMs(req);
      const clientIp = getRealClientIp(req);

      const acctKey = `login_acct_${crypto.createHash('sha256').update(normIdentifier).digest('hex').slice(0, 32)}`;
      const ipKey = `login_ip_${crypto.createHash('sha256').update(clientIp).digest('hex').slice(0, 32)}`;

      let acctData: Record<string, any> = {};
      let ipData: Record<string, any> = {};
      if (shouldSkipAdminFirestore()) {
        acctData = memoryLoginLimits.get(acctKey) || {};
        ipData = memoryLoginLimits.get(ipKey) || {};
      } else {
        try {
          const [acctSnap, ipSnap] = await Promise.all([
            db.collection('security_rate_limits').doc(acctKey).get(),
            db.collection('security_rate_limits').doc(ipKey).get()
          ]);
          acctData = acctSnap.exists ? (acctSnap.data() || {}) : {};
          ipData = ipSnap.exists ? (ipSnap.data() || {}) : {};
        } catch (dbErr) {
          if (isFirestoreCredentialUnavailableError(dbErr)) {
            markAdminCredentialsUnavailable();
            acctData = memoryLoginLimits.get(acctKey) || {};
            ipData = memoryLoginLimits.get(ipKey) || {};
          } else {
            throw dbErr;
          }
        }
      }

      const acctLockedUntil = Number(acctData.lockedUntilMs || 0);
      const ipLockedUntil = Number(ipData.lockedUntilMs || 0);
      const activeLockUntil = Math.max(acctLockedUntil, ipLockedUntil);

      if (activeLockUntil > nowMs) {
        const retryAfterSeconds = Math.ceil((activeLockUntil - nowMs) / 1000);
        return res.status(429).json({
          allowed: false,
          locked: true,
          retryAfterSeconds,
          lockedUntil: new Date(activeLockUntil).toISOString(),
          consecutiveFailures: Number(acctData.consecutiveFailures || LOGIN_MAX_FAILED_ATTEMPTS),
          maxAttempts: LOGIN_MAX_FAILED_ATTEMPTS,
          error: `Account temporarily locked after ${LOGIN_MAX_FAILED_ATTEMPTS} failed sign-in attempts. Please wait ${Math.ceil(retryAfterSeconds / 60)} minute(s) (${retryAfterSeconds}s) before trying again.`
        });
      }

      // Fail-closed: Cloudflare Turnstile / verification token is strictly required on every login attempt
      const tokenToConsume = turnstileToken || verificationToken;
      if (!tokenToConsume || !String(tokenToConsume).trim()) {
        return res.status(400).json({
          allowed: false,
          error: 'Cloudflare Turnstile security verification is required before signing in.'
        });
      }

      const expectedAction = typeof action === 'string' && action.trim() ? action.trim() : 'login';
      const check = await consumeVerificationToken(db, String(tokenToConsume), nowMs, clientIp, expectedAction);
      if (!check.valid) {
        return res.status(check.statusCode || 400).json({
          allowed: false,
          error: check.error || 'Cloudflare Turnstile verification failed. Please verify again.'
        });
      }

      return res.json({
        allowed: true,
        locked: false,
        consecutiveFailures: Number(acctData.consecutiveFailures || 0),
        remainingAttemptsBeforeCooldown: Math.max(0, LOGIN_MAX_FAILED_ATTEMPTS - Number(acctData.consecutiveFailures || 0)),
        maxAttempts: LOGIN_MAX_FAILED_ATTEMPTS
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/auth/login-precheck:', err);
      return res.status(500).json({ allowed: false, error: 'Unable to complete login security check.' });
    }
  });

  app.post('/api/auth/login-attempt', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const { identifier, outcome, success } = req.body || {};
      const normIdentifier = String(identifier || '').trim().toLowerCase();
      const normOutcome = outcome
        ? String(outcome).trim().toUpperCase()
        : (typeof success === 'boolean' ? (success ? 'SUCCESS' : 'FAILURE') : '');
      if (!normIdentifier || (normOutcome !== 'FAILURE' && normOutcome !== 'SUCCESS')) {
        return res.status(400).json({ error: 'Missing required identifier or valid outcome (FAILURE | SUCCESS).' });
      }

      const db = getAdminDb();
      const nowMs = getEffectiveNowMs(req);
      const clientIp = getRealClientIp(req);

      const acctKey = `login_acct_${crypto.createHash('sha256').update(normIdentifier).digest('hex').slice(0, 32)}`;
      const ipKey = `login_ip_${crypto.createHash('sha256').update(clientIp).digest('hex').slice(0, 32)}`;
      const acctRef = db.collection('security_rate_limits').doc(acctKey);
      const ipRef = db.collection('security_rate_limits').doc(ipKey);

      if (normOutcome === 'SUCCESS') {
        // Security requirement: ONLY reset consecutive failure counter when caller presents a valid Firebase ID token
        const caller = await verifyUserAuth(req, res, { allowPendingDeviceVerification: true });
        if (!caller) return;

        let lockResult = { locked: false, lockedUntilMs: 0 };
        const applyMemoryReset = () => {
          const acctData = memoryLoginLimits.get(acctKey) || {};
          const curAcctLocked = Number(acctData.lockedUntilMs || 0);
          if (curAcctLocked > nowMs) {
            return { locked: true, lockedUntilMs: curAcctLocked };
          }
          memoryLoginLimits.set(acctKey, {
            identifierHash: acctKey,
            consecutiveFailures: 0,
            cooldownTier: 0,
            lockedUntilMs: 0,
            lastSuccessAtMs: nowMs
          });
          return { locked: false, lockedUntilMs: 0 };
        };

        if (shouldSkipAdminFirestore()) {
          lockResult = applyMemoryReset();
        } else {
          try {
            lockResult = await db.runTransaction(async (txn) => {
              const acctSnap = await txn.get(acctRef);
              const acctData = acctSnap.exists ? (acctSnap.data() || {}) : {};
              const curAcctLocked = Number(acctData.lockedUntilMs || 0);
              if (curAcctLocked > nowMs) {
                return {
                  locked: true,
                  lockedUntilMs: curAcctLocked
                };
              }

              txn.set(acctRef, {
                identifierHash: acctKey,
                consecutiveFailures: 0,
                cooldownTier: 0,
                lockedUntilMs: 0,
                lastSuccessAtMs: nowMs,
                updatedAt: new Date(nowMs).toISOString()
              }, { merge: true });
              return { locked: false, lockedUntilMs: 0 };
            });
          } catch (dbErr) {
            if (isFirestoreCredentialUnavailableError(dbErr)) {
              markAdminCredentialsUnavailable();
              lockResult = applyMemoryReset();
            } else {
              throw dbErr;
            }
          }
        }

        if (lockResult.locked) {
          const retryAfterSeconds = Math.ceil((lockResult.lockedUntilMs - nowMs) / 1000);
          return res.status(423).json({
            success: false,
            locked: true,
            retryAfterSeconds,
            lockedUntil: new Date(lockResult.lockedUntilMs).toISOString(),
            error: `Account is temporarily locked for ${Math.ceil(retryAfterSeconds / 60)} minute(s). Please wait until the cooldown ends.`
          });
        }

        return res.json({
          success: true,
          locked: false,
          consecutiveFailures: 0,
          remainingAttemptsBeforeCooldown: LOGIN_MAX_FAILED_ATTEMPTS,
          maxAttempts: LOGIN_MAX_FAILED_ATTEMPTS
        });
      }

      // Record failed password attempt atomically
      const computeNextLock = (acctData: Record<string, any>, ipData: Record<string, any>) => {
        const curAcctLocked = Number(acctData.lockedUntilMs || 0);
        if (curAcctLocked > nowMs) {
          return {
            alreadyLocked: true,
            locked: true,
            justLocked: false,
            cooldownTier: Number(acctData.cooldownTier || 1),
            consecutiveFailures: Number(acctData.consecutiveFailures || LOGIN_MAX_FAILED_ATTEMPTS),
            lockedUntilMs: curAcctLocked,
            ipFailures: Number(ipData.consecutiveFailures || 0),
            ipLockedUntilMs: Number(ipData.lockedUntilMs || 0)
          };
        }

        const prevFailures = curAcctLocked > 0 && curAcctLocked <= nowMs
          ? Math.max(LOGIN_MAX_FAILED_ATTEMPTS - 1, Number(acctData.consecutiveFailures || 0))
          : Number(acctData.consecutiveFailures || 0);
        const nextFailures = prevFailures + 1;
        let nextTier = Number(acctData.cooldownTier || 0);
        let lockedUntilMs = 0;
        let justLocked = false;

        if (nextFailures >= LOGIN_MAX_FAILED_ATTEMPTS) {
          const tierIdx = Math.min(nextTier, LOGIN_COOLDOWN_TIERS_MS.length - 1);
          const cooldownDurationMs = LOGIN_COOLDOWN_TIERS_MS[tierIdx];
          lockedUntilMs = nowMs + cooldownDurationMs;
          nextTier = nextTier + 1;
          justLocked = true;
        }

        const prevIpLocked = Number(ipData.lockedUntilMs || 0);
        const ipFailures = prevIpLocked > 0 && prevIpLocked <= nowMs ? 1 : Number(ipData.consecutiveFailures || 0) + 1;
        const ipLockedUntilMs = ipFailures >= LOGIN_IP_LOCK_THRESHOLD
          ? nowMs + LOGIN_COOLDOWN_TIERS_MS[0]
          : (prevIpLocked > nowMs ? prevIpLocked : 0);

        return {
          alreadyLocked: false,
          locked: lockedUntilMs > nowMs,
          justLocked,
          cooldownTier: nextTier,
          consecutiveFailures: nextFailures,
          lockedUntilMs,
          ipFailures,
          ipLockedUntilMs
        };
      };

      let lockStatus: { locked: boolean; justLocked: boolean; cooldownTier: number; consecutiveFailures: number; lockedUntilMs: number };
      const applyMemoryFailure = () => {
        const acctData = memoryLoginLimits.get(acctKey) || {};
        const ipData = memoryLoginLimits.get(ipKey) || {};
        const calc = computeNextLock(acctData, ipData);
        if (!calc.alreadyLocked) {
          memoryLoginLimits.set(acctKey, {
            identifierHash: acctKey,
            consecutiveFailures: calc.consecutiveFailures,
            cooldownTier: calc.cooldownTier,
            lockedUntilMs: calc.lockedUntilMs,
            lastFailureAtMs: nowMs
          });
          memoryLoginLimits.set(ipKey, {
            ipHash: ipKey,
            consecutiveFailures: calc.ipFailures,
            lockedUntilMs: calc.ipLockedUntilMs,
            lastFailureAtMs: nowMs
          });
        }
        return calc;
      };

      if (shouldSkipAdminFirestore()) {
        lockStatus = applyMemoryFailure();
      } else {
        try {
          lockStatus = await db.runTransaction(async (txn) => {
            const [acctSnap, ipSnap] = await Promise.all([txn.get(acctRef), txn.get(ipRef)]);
            const acctData = acctSnap.exists ? (acctSnap.data() || {}) : {};
            const ipData = ipSnap.exists ? (ipSnap.data() || {}) : {};
            const calc = computeNextLock(acctData, ipData);
            if (calc.alreadyLocked) return calc;

            txn.set(acctRef, {
              identifierHash: acctKey,
              consecutiveFailures: calc.consecutiveFailures,
              cooldownTier: calc.cooldownTier,
              lockedUntilMs: calc.lockedUntilMs,
              lastFailureAtMs: nowMs,
              updatedAt: new Date(nowMs).toISOString()
            }, { merge: true });

            txn.set(ipRef, {
              ipHash: ipKey,
              consecutiveFailures: calc.ipFailures,
              lockedUntilMs: calc.ipLockedUntilMs,
              lastFailureAtMs: nowMs,
              updatedAt: new Date(nowMs).toISOString()
            }, { merge: true });

            return calc;
          });
        } catch (dbErr) {
          if (isFirestoreCredentialUnavailableError(dbErr)) {
            markAdminCredentialsUnavailable();
            lockStatus = applyMemoryFailure();
          } else {
            throw dbErr;
          }
        }
      }

      if (lockStatus.locked) {
        const retryAfterSeconds = Math.ceil((lockStatus.lockedUntilMs - nowMs) / 1000);
        const cooldownMinutes = Math.ceil(retryAfterSeconds / 60);
        if (lockStatus.justLocked) {
          recordServerAuditLog({
            actorUid: 'anonymous',
            actorEmail: normIdentifier,
            actorName: normIdentifier,
            actorRole: 'anonymous',
            targetId: acctKey,
            action: 'LOGIN_ACCOUNT_LOCKED',
            result: 'LOCKED',
            reason: `Account temporarily locked for ${cooldownMinutes} minute(s) (tier ${lockStatus.cooldownTier}) after ${lockStatus.consecutiveFailures} failed attempts from IP ${clientIp}`
          }).catch(() => {});
        }
        return res.status(429).json({
          success: true,
          locked: true,
          consecutiveFailures: lockStatus.consecutiveFailures,
          remainingAttemptsBeforeCooldown: 0,
          maxAttempts: LOGIN_MAX_FAILED_ATTEMPTS,
          cooldownTier: lockStatus.cooldownTier,
          retryAfterSeconds,
          lockedUntil: new Date(lockStatus.lockedUntilMs).toISOString(),
          error: `Account temporarily locked for ${cooldownMinutes} minute(s) due to ${LOGIN_MAX_FAILED_ATTEMPTS} consecutive failed password attempts.`
        });
      }

      return res.json({
        success: true,
        locked: false,
        consecutiveFailures: lockStatus.consecutiveFailures,
        remainingAttemptsBeforeCooldown: Math.max(0, LOGIN_MAX_FAILED_ATTEMPTS - lockStatus.consecutiveFailures),
        maxAttempts: LOGIN_MAX_FAILED_ATTEMPTS
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/auth/login-attempt:', err);
      return res.status(500).json({ error: 'Failed to record login attempt.' });
    }
  });

  // Server-Side Password Reset / Forgot Password Endpoint (Max 2 requests per account in any rolling 5-minute window)
  const PASSWORD_RESET_WINDOW_MS = 5 * 60 * 1000;
  const PASSWORD_RESET_MAX_PER_ACCOUNT = 2;
  const PASSWORD_RESET_MAX_PER_IP = 10;

  app.post('/api/auth/password-reset', rateLimiter(30, 60000), async (req: Request, res: Response) => {
    try {
      const { email, identifier, verificationToken, turnstileToken } = req.body || {};
      const rawTarget = String(email || identifier || '').trim().toLowerCase();
      if (!rawTarget) {
        return res.status(400).json({ error: 'Please provide your registered email or account ID.' });
      }

      const db = getAdminDb();
      const nowMs = getEffectiveNowMs(req);
      const clientIp = getRealClientIp(req);

      const tokenToConsume = turnstileToken || verificationToken;
      if (!tokenToConsume || !String(tokenToConsume).trim()) {
        return res.status(400).json({ error: 'Security verification (Cloudflare Turnstile) is required to request a password reset.' });
      }

      const captchaCheck = await consumeVerificationToken(db, String(tokenToConsume), nowMs, clientIp, 'password_reset');
      if (!captchaCheck.valid) {
        return res.status(captchaCheck.statusCode || 400).json({ error: captchaCheck.error || 'Security verification failed.' });
      }

      const acctKey = `pwdreset_acct_${crypto.createHash('sha256').update(rawTarget).digest('hex').slice(0, 32)}`;
      const ipKey = `pwdreset_ip_${crypto.createHash('sha256').update(clientIp).digest('hex').slice(0, 32)}`;
      const acctRef = db.collection('security_rate_limits').doc(acctKey);
      const ipRef = db.collection('security_rate_limits').doc(ipKey);

      const evaluateResetRate = (acctData: Record<string, any>, ipData: Record<string, any>) => {
        const windowStartMs = nowMs - PASSWORD_RESET_WINDOW_MS;
        const acctTimestamps: number[] = Array.isArray(acctData.timestamps)
          ? acctData.timestamps.map(Number).filter((ts: number) => ts > windowStartMs)
          : [];
        const ipTimestamps: number[] = Array.isArray(ipData.timestamps)
          ? ipData.timestamps.map(Number).filter((ts: number) => ts > windowStartMs)
          : [];

        if (acctTimestamps.length >= PASSWORD_RESET_MAX_PER_ACCOUNT) {
          const oldestInWindow = Math.min(...acctTimestamps);
          const retryAfterMs = Math.max(1000, (oldestInWindow + PASSWORD_RESET_WINDOW_MS) - nowMs);
          return { allowed: false as const, retryAfterSeconds: Math.ceil(retryAfterMs / 1000), acctTimestamps, ipTimestamps };
        }
        if (ipTimestamps.length >= PASSWORD_RESET_MAX_PER_IP) {
          const oldestIpInWindow = Math.min(...ipTimestamps);
          const retryAfterMs = Math.max(1000, (oldestIpInWindow + PASSWORD_RESET_WINDOW_MS) - nowMs);
          return { allowed: false as const, retryAfterSeconds: Math.ceil(retryAfterMs / 1000), acctTimestamps, ipTimestamps };
        }
        return {
          allowed: true as const,
          retryAfterSeconds: 0,
          acctTimestamps: [...acctTimestamps, nowMs],
          ipTimestamps: [...ipTimestamps, nowMs]
        };
      };

      let rateCheck: { allowed: boolean; retryAfterSeconds?: number; requestsInWindow?: number };
      const applyMemoryResetRate = () => {
        const calc = evaluateResetRate(memoryLoginLimits.get(acctKey) || {}, memoryLoginLimits.get(ipKey) || {});
        if (!calc.allowed) return { allowed: false, retryAfterSeconds: calc.retryAfterSeconds };
        memoryLoginLimits.set(acctKey, { key: acctKey, type: 'password_reset_account', timestamps: calc.acctTimestamps });
        memoryLoginLimits.set(ipKey, { key: ipKey, type: 'password_reset_ip', timestamps: calc.ipTimestamps });
        return { allowed: true, requestsInWindow: calc.acctTimestamps.length };
      };

      if (shouldSkipAdminFirestore()) {
        rateCheck = applyMemoryResetRate();
      } else {
        try {
          rateCheck = await db.runTransaction(async (txn) => {
            const [acctSnap, ipSnap] = await Promise.all([txn.get(acctRef), txn.get(ipRef)]);
            const calc = evaluateResetRate(
              acctSnap.exists ? (acctSnap.data() || {}) : {},
              ipSnap.exists ? (ipSnap.data() || {}) : {}
            );
            if (!calc.allowed) {
              return { allowed: false, retryAfterSeconds: calc.retryAfterSeconds };
            }
            txn.set(acctRef, {
              key: acctKey,
              type: 'password_reset_account',
              timestamps: calc.acctTimestamps,
              updatedAt: new Date(nowMs).toISOString()
            }, { merge: true });
            txn.set(ipRef, {
              key: ipKey,
              type: 'password_reset_ip',
              timestamps: calc.ipTimestamps,
              updatedAt: new Date(nowMs).toISOString()
            }, { merge: true });
            return { allowed: true, requestsInWindow: calc.acctTimestamps.length };
          });
        } catch (dbErr) {
          if (isFirestoreCredentialUnavailableError(dbErr)) {
            markAdminCredentialsUnavailable();
            rateCheck = applyMemoryResetRate();
          } else {
            throw dbErr;
          }
        }
      }

      if (!rateCheck.allowed) {
        return res.status(429).json({
          success: false,
          retryAfterSeconds: rateCheck.retryAfterSeconds,
          error: `Password reset limit reached (maximum 2 requests per 5 minutes). Please wait ${rateCheck.retryAfterSeconds} seconds before trying again.`
        });
      }

      // Trigger password reset link dispatch safely without leaking whether the account exists.
      // Synthetic @shikshantar.edu.np student addresses do NOT have real inboxes: route only to a
      // verified non-synthetic guardian/recovery email when Admin Firestore is available, and NEVER
      // trigger duplicate client+server emails.
      const genericResetMessage =
        'If an account is registered with those details, password reset instructions have been sent. Student accounts without a linked guardian recovery email should contact the school administration office for assistance.';

      const isSyntheticTarget = !rawTarget.includes('@') || rawTarget.endsWith('@shikshantar.edu.np');
      const normalizedLoginEmail = rawTarget.includes('@')
        ? rawTarget
        : `${rawTarget}@shikshantar.edu.np`;

      const isDeliverableRecoveryEmail = (candidate: unknown): candidate is string => {
        const clean = String(candidate || '').trim().toLowerCase();
        return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) && !clean.endsWith('@shikshantar.edu.np');
      };

      let serverDispatched = false;
      let allowClientFallback = false;

      if (isSyntheticTarget) {
        // Never allow client fallback to email a non-existent @shikshantar.edu.np address
        serverDispatched = true;
        allowClientFallback = false;
        if (!shouldSkipAdminFirestore()) {
          try {
            const studentSnap = await db
              .collection('users')
              .where('email', '==', normalizedLoginEmail)
              .limit(1)
              .get();
            if (!studentSnap.empty) {
              const studentData = studentSnap.docs[0].data() || {};
              const recoveryEmail = isDeliverableRecoveryEmail(studentData.guardianEmail)
                ? String(studentData.guardianEmail).trim().toLowerCase()
                : isDeliverableRecoveryEmail(studentData.recoveryEmail)
                  ? String(studentData.recoveryEmail).trim().toLowerCase()
                  : '';
              if (recoveryEmail) {
                const resetLink = await admin.auth().generatePasswordResetLink(normalizedLoginEmail);
                if (resetLink) {
                  await dispatchSecurityEmail({
                    toEmail: recoveryEmail,
                    subject: 'Shikshantar Academy – Student Portal Password Reset',
                    textBody: `Shikshantar Academy\nKarjanha Municipality, Bastipur-05, Siraha, Nepal\n\nA password reset was requested for the student portal account linked to your guardian contact.\nReset link: ${resetLink}\n\nNo password is ever sent via email. If you did not request this, safely ignore this message.\nSupport: +977 9709867048 | https://shikshantaracademy.edu.np`,
                    htmlBody: `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;background:#ffffff;"><div style="background:#0a2540;padding:20px 24px;border-bottom:3px solid #f1c40f;"><table style="width:100%;border-collapse:collapse;"><tr><td style="width:52px;vertical-align:middle;"><img src="https://shikshantaracademy.edu.np/logo.png" alt="Shikshantar Academy" width="44" height="44" style="display:block;width:44px;height:44px;object-fit:contain;background:#ffffff;border-radius:10px;padding:4px;" /></td><td style="padding-left:12px;vertical-align:middle;"><div style="font-size:16px;font-weight:800;color:#ffffff;letter-spacing:0.4px;">SHIKSHANTAR ACADEMY</div><div style="font-size:11px;color:#cbd5e1;margin-top:2px;">Karjanha Municipality, Bastipur-05, Siraha, Nepal</div></td></tr></table></div><div style="padding:24px;"><h2 style="margin:0 0 10px 0;font-size:18px;color:#0f172a;">Student Account Password Reset</h2><p style="font-size:14px;color:#475569;line-height:1.55;">A password reset was requested for the Shikshantar Academy Student Portal account linked to your guardian recovery email. Click below to choose a new password:</p><p style="margin:22px 0;text-align:center;"><a href="${escapeHtml(resetLink)}" style="display:inline-block;padding:12px 26px;background:#0a2540;color:#ffffff;text-decoration:none;border-radius:10px;font-weight:700;font-size:14px;">Reset Password</a></p><p style="font-size:12px;color:#64748b;line-height:1.5;">If you did not request this password reset, you can safely ignore this email.</p><div style="margin-top:18px;padding-top:14px;border-top:1px solid #f1f5f9;font-size:11px;color:#64748b;text-align:center;line-height:1.6;"><strong style="color:#0a2540;">Shikshantar Academy</strong> &bull; Karjanha Municipality, Bastipur-05, Siraha, Nepal<br/>Phone: +977 9709867048, +977 9807790805 &bull; shikshantaracademy.edu.np</div></div></div>`,
                    logPrefix: 'PASSWORD RESET (STUDENT RECOVERY)'
                  }).catch(() => {});
                }
              }
            }
          } catch {
            // Intentionally swallow errors to avoid account enumeration
          }
        }
      } else if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawTarget)) {
        if (!shouldSkipAdminFirestore()) {
          serverDispatched = true;
          allowClientFallback = false;
          try {
            const resetLink = await admin.auth().generatePasswordResetLink(rawTarget);
            if (resetLink) {
              await dispatchSecurityEmail({
                toEmail: rawTarget,
                subject: 'Shikshantar Academy – Password Reset Request',
                textBody: `Shikshantar Academy\nKarjanha Municipality, Bastipur-05, Siraha, Nepal\n\nA password reset was requested for your account.\nReset link: ${resetLink}\n\nIf you did not request this, safely ignore this email.\nSupport: +977 9709867048 | https://shikshantaracademy.edu.np`,
                htmlBody: `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;background:#ffffff;"><div style="background:#0a2540;padding:20px 24px;border-bottom:3px solid #f1c40f;"><table style="width:100%;border-collapse:collapse;"><tr><td style="width:52px;vertical-align:middle;"><img src="https://shikshantaracademy.edu.np/logo.png" alt="Shikshantar Academy" width="44" height="44" style="display:block;width:44px;height:44px;object-fit:contain;background:#ffffff;border-radius:10px;padding:4px;" /></td><td style="padding-left:12px;vertical-align:middle;"><div style="font-size:16px;font-weight:800;color:#ffffff;letter-spacing:0.4px;">SHIKSHANTAR ACADEMY</div><div style="font-size:11px;color:#cbd5e1;margin-top:2px;">Karjanha Municipality, Bastipur-05, Siraha, Nepal</div></td></tr></table></div><div style="padding:24px;"><h2 style="margin:0 0 10px 0;font-size:18px;color:#0f172a;">Password Reset Request</h2><p style="font-size:14px;color:#475569;line-height:1.55;">A password reset was requested for your Shikshantar Academy Portal account. Click below to choose a new password:</p><p style="margin:22px 0;text-align:center;"><a href="${escapeHtml(resetLink)}" style="display:inline-block;padding:12px 26px;background:#0a2540;color:#ffffff;text-decoration:none;border-radius:10px;font-weight:700;font-size:14px;">Reset Password</a></p><p style="font-size:12px;color:#64748b;line-height:1.5;">If you did not request this password reset, you can safely ignore this email.</p><div style="margin-top:18px;padding-top:14px;border-top:1px solid #f1f5f9;font-size:11px;color:#64748b;text-align:center;line-height:1.6;"><strong style="color:#0a2540;">Shikshantar Academy</strong> &bull; Karjanha Municipality, Bastipur-05, Siraha, Nepal<br/>Phone: +977 9709867048, +977 9807790805 &bull; shikshantaracademy.edu.np</div></div></div>`,
                logPrefix: 'PASSWORD RESET'
              }).catch(() => {});
            }
          } catch {
            // Intentionally swallow user-not-found or Firebase errors so response is identical
          }
        } else {
          // Serverless environment without Firebase Admin credentials: delegate single email dispatch to Firebase Auth client SDK
          serverDispatched = false;
          allowClientFallback = true;
        }
      }

      return res.json({
        success: true,
        serverDispatched,
        allowClientFallback,
        message: genericResetMessage
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/auth/password-reset:', err);
      return res.status(500).json({ error: 'Unable to process password reset request at this time.' });
    }
  });

  // Constrained School Administrative Inbox Notification Route (NO open SMTP relay!)
  // Public callers may ONLY deliver validated contact/admission/enquiry/alumni submissions to the
  // configured school administrative inbox. Any external recipient strictly requires verified Admin auth.
  app.post('/api/public/dispatch-email', rateLimiter(10, 60000), async (req: Request, res: Response) => {
    try {
      const { templateParams, toEmail, turnstileToken } = req.body || {};
      if (!templateParams || typeof templateParams !== 'object' || Array.isArray(templateParams)) {
        return res.status(400).json({ success: false, error: 'Missing or invalid email notification payload.' });
      }

      const sanitizeHeader = (val: unknown, maxLen: number) =>
        String(val ?? '')
          .replace(/[\r\n\0]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, maxLen);

      const schoolAdminInbox = String(
        process.env.ADMIN_NOTIFICATION_EMAIL || 'academyshikshantar@gmail.com'
      )
        .trim()
        .toLowerCase();

      const requestedToRaw = String(toEmail ?? templateParams.to_email ?? '').trim().toLowerCase();
      const isRequestingExternalRecipient =
        Boolean(requestedToRaw) && requestedToRaw !== schoolAdminInbox;

      let finalRecipient = schoolAdminInbox;

      if (isRequestingExternalRecipient) {
        // Strictly block anonymous/non-admin callers from sending to any external recipient
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
          return res.status(403).json({
            success: false,
            error: 'Forbidden: Public form notifications may only be delivered to the official school inbox.'
          });
        }
        const adminUser = await requireAdminAuth(req, res);
        if (!adminUser) return;
        const cleanExternal = sanitizeHeader(requestedToRaw, 254);
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanExternal)) {
          return res.status(400).json({ success: false, error: 'Invalid recipient email address.' });
        }
        finalRecipient = cleanExternal;
      } else {
        // Public workflow: validate allowed notification type and optional Turnstile token
        const allowedPublicTypes = new Set(['ADMISSION', 'ENQUIRY', 'ALUMNI', 'CONTACT']);
        const rawType = sanitizeHeader(templateParams.type || '', 40).toUpperCase();
        if (!allowedPublicTypes.has(rawType)) {
          return res.status(400).json({
            success: false,
            error: 'Invalid notification type for public submission.'
          });
        }

        if (turnstileToken && String(turnstileToken).trim()) {
          const db = getAdminDb();
          const nowMs = getEffectiveNowMs(req);
          const clientIp = getRealClientIp(req);
          const captchaCheck = await consumeVerificationToken(
            db,
            String(turnstileToken),
            nowMs,
            clientIp,
            'public_contact'
          );
          if (!captchaCheck.valid) {
            return res.status(captchaCheck.statusCode || 400).json({
              success: false,
              error: captchaCheck.error || 'Security verification failed.'
            });
          }
        }
      }

      const rawSubject = String(templateParams.subject || 'Notification from Shikshantar Academy');
      const rawMessage = String(templateParams.message || '');
      if (rawMessage.length > 4000 || rawSubject.length > 250) {
        return res.status(400).json({
          success: false,
          error: 'Message or subject exceeds maximum permitted length.'
        });
      }
      if (
        /[\r\n\0]/.test(String(toEmail || '')) ||
        /[\r\n\0]/.test(String(templateParams.to_email || '')) ||
        /[\r\n\0]/.test(rawSubject)
      ) {
        return res.status(400).json({
          success: false,
          error: 'Invalid characters detected in email header fields.'
        });
      }

      const cleanSubject = sanitizeHeader(rawSubject, 180);
      const cleanMessage = rawMessage.replace(/\0/g, '').trim().slice(0, 4000);
      if (!cleanMessage) {
        return res.status(400).json({ success: false, error: 'Notification message body cannot be empty.' });
      }

      const smtpConfig = getSmtpTransportConfig();

      if (smtpConfig.resendApiKey) {
        try {
          const fromGeneral = smtpConfig.fromGeneral || 'info@shikshantaracademy.edu.np';
          const resendResp = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${smtpConfig.resendApiKey}`
            },
            body: JSON.stringify({
              from: `Shikshantar Academy <${fromGeneral}>`,
              to: [finalRecipient],
              subject: cleanSubject,
              text: cleanMessage
            })
          });
          if (resendResp.ok) {
            return res.json({ success: true, isConfigured: true, message: 'Notification delivered to school administration.' });
          }
        } catch {
          // Fall through to SMTP fallback if configured
        }
      }

      if (smtpConfig.configured && smtpConfig.transportOptions && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(finalRecipient)) {
        try {
          const transporter = nodemailer.createTransport(smtpConfig.transportOptions as any);
          await transporter.sendMail({
            from: `"Shikshantar Academy" <${smtpConfig.fromGeneral}>`,
            replyTo: smtpConfig.fromGeneral,
            to: finalRecipient,
            subject: cleanSubject,
            text: cleanMessage
          });
          return res.json({ success: true, isConfigured: true, message: 'Notification delivered to school administration.' });
        } catch {
          return res.status(502).json({ success: false, isConfigured: true, message: 'Server email dispatch failed safely.' });
        }
      }

      return res.json({
        success: true,
        isConfigured: false,
        message: 'Notification recorded on server (external email delivery not configured).'
      });
    } catch {
      return res.status(500).json({ success: false, error: 'Failed to process email dispatch.' });
    }
  });

  // Birthday Wishes Route (Admin-only, no fake SMTP/success)
  app.post('/api/birthday/send-wishes', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const { email, role, name } = req.body || {};
      if (!email || !role || !name) {
        return res.status(400).json({ error: 'Missing user details to send birthday wishes.' });
      }

      const cleanEmail = String(email).trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        return res.status(400).json({ error: 'Invalid recipient email address.' });
      }

      const smtpConfig = getSmtpTransportConfig();
      if (!smtpConfig.configured || !smtpConfig.transportOptions) {
        return res.status(503).json({
          success: false,
          error: 'Email delivery service (SMTP) is not configured on the server.',
          code: 'SMTP_NOT_CONFIGURED'
        });
      }

      const transporter = nodemailer.createTransport(smtpConfig.transportOptions as any);

      let subject = '';
      let htmlBody = '';
      const safeName = String(name).replace(/[<>]/g, '');

      if (role === 'student') {
        subject = `Happy Birthday, ${safeName}! - Shikshantar Academy`;
        htmlBody = `<div style="font-family: sans-serif; padding: 20px; color: #333;"><h2 style="color: #4f46e5;">Happy Birthday, ${safeName}!</h2><p>We hope your special day brings you happiness and success.</p><p>From,<br><strong>Shikshantar Academy | Siraha</strong></p></div>`;
      } else if (role === 'teacher') {
        subject = `Wishing You a Happy Birthday, ${safeName}! - Shikshantar Academy`;
        htmlBody = `<div style="font-family: sans-serif; padding: 20px; color: #333;"><h2 style="color: #4f46e5;">Warmest Birthday Wishes, ${safeName}!</h2><p>Thank you for your dedication and hard work in shaping the future.</p><p>Warm regards,<br><strong>Shikshantar Academy Administration</strong></p></div>`;
      } else {
        subject = `Happy Birthday, ${safeName}! - Shikshantar Academy`;
        htmlBody = `<div style="font-family: sans-serif; padding: 20px; color: #333;"><h2 style="color: #4f46e5;">Happy Birthday, ${safeName}!</h2><p>Wishing you health and a wonderful year ahead.</p><p><strong>- Shikshantar Academy Administration</strong></p></div>`;
      }

      await transporter.sendMail({
        from: `"Shikshantar Academy" <${smtpConfig.fromGeneral}>`,
        replyTo: smtpConfig.fromGeneral,
        to: cleanEmail,
        subject,
        html: htmlBody
      });

      return res.json({ success: true, message: 'Birthday wish sent successfully!' });
    } catch (error) {
      console.error('Birthday Error:', error);
      return res.status(500).json({ error: 'Failed to send birthday wishes.' });
    }
  });

  // Idempotency cache for published emails
  const sentResultPublicationEmails = new Set<string>();

  // Result Publication Email Notification Route (Admin-only, Published exam required, Verified Firestore Guardian Email ONLY)
  app.post('/api/results/send-publication-emails', rateLimiter(30, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const { examId, examType, className, academicYear, students } = req.body || {};
      if (!examId || !examType || !className || !Array.isArray(students) || students.length === 0) {
        return res.status(400).json({ error: 'Missing required parameters (examId, examType, className, students array).' });
      }

      const db = getAdminDb();
      const examSnap = await db.collection('exams').doc(String(examId)).get();
      if (!examSnap.exists) {
        return res.status(404).json({ error: 'Examination record not found.' });
      }
      const examData = examSnap.data() || {};
      if (examData.published !== true && examData.status !== 'PUBLISHED') {
        return res.status(400).json({ error: 'Publication notifications can only be sent after the examination is officially published.' });
      }

      const smtpConfig = getSmtpTransportConfig();
      if (!smtpConfig.configured) {
        return res.status(503).json({
          success: false,
          error: 'Email delivery provider is not configured on the server (set RESEND_API_KEY or SMTP_USER + SMTP_PASSWORD).',
          code: 'EMAIL_PROVIDER_NOT_CONFIGURED'
        });
      }

      const reusableSmtpTransporter = smtpConfig.transportOptions
        ? nodemailer.createTransport(smtpConfig.transportOptions as any)
        : undefined;

      const preparationCycle = Math.max(1, Number(examData.preparationCycle || 1));
      const cycleSegment = preparationCycle > 1 ? `_c${preparationCycle}` : '';
      const canonicalAcademicYear = String(
        examData.canonicalAcademicYearId || examData.academicYear || academicYear || ''
      ).trim();
      const canonicalClassName = String(examData.class || className || '').trim();
      const canonicalSection = String(examData.section || '').trim();
      const canonicalExamName = String(examData.name || examData.examType || examType || 'Examination').trim();

      let acceptedCount = 0;
      let skippedCount = 0;
      let bouncedCount = 0;
      let failedCount = 0;
      const resultsSummary: any[] = [];

      for (const std of students) {
        const rawStudentUid = String(std?.studentUid || '').trim();
        const rawStudentId = String(std?.studentId || '').trim();

        // Strictly load authoritative student/guardian profile from Firestore — NEVER trust request-body emails.
        let verifiedUserUid = rawStudentUid;
        let verifiedUserData: Record<string, any> | null = null;

        if (verifiedUserUid) {
          try {
            const userSnap = await db.collection('users').doc(verifiedUserUid).get();
            if (userSnap.exists) {
              verifiedUserData = userSnap.data() || {};
            }
          } catch (_) {}
        }

        if (!verifiedUserData && rawStudentId) {
          try {
            const byPerm = await db.collection('users').where('permanentStudentId', '==', rawStudentId).limit(1).get();
            if (!byPerm.empty) {
              verifiedUserUid = byPerm.docs[0].id;
              verifiedUserData = byPerm.docs[0].data() || {};
            } else {
              const bySid = await db.collection('users').where('studentId', '==', rawStudentId).limit(1).get();
              if (!bySid.empty) {
                verifiedUserUid = bySid.docs[0].id;
                verifiedUserData = bySid.docs[0].data() || {};
              }
            }
          } catch (_) {}
        }

        const studentIdentifier = String(
          verifiedUserData?.permanentStudentId || verifiedUserData?.studentId || rawStudentId || verifiedUserUid || ''
        ).trim();

        if (!verifiedUserData || verifiedUserData.deleted === true || isUserProfileInactive(verifiedUserData)) {
          skippedCount++;
          resultsSummary.push({
            studentId: studentIdentifier,
            email: '',
            status: 'SKIPPED_UNVERIFIED_STUDENT',
            reason: 'No active verified student record found in Firestore.'
          });
          continue;
        }

        const studentName = String(verifiedUserData.fullName || verifiedUserData.name || 'Student').trim();
        const guardianName = String(
          verifiedUserData.guardianName || verifiedUserData.fatherName || verifiedUserData.motherName || 'Parent / Guardian'
        ).trim();

        const resolved = resolveResultNotificationRecipientEmail(verifiedUserData);
        const targetEmail = resolved.email;

        if (!targetEmail) {
          skippedCount++;
          const skipStatus =
            resolved.diagnosticStatus === 'INVALID_FORMAT' || resolved.diagnosticStatus === 'PLACEHOLDER_DOMAIN'
              ? 'SKIPPED_INVALID_GUARDIAN_EMAIL'
              : 'SKIPPED_NO_GUARDIAN_EMAIL';
          resultsSummary.push({
            studentId: studentIdentifier,
            email: '',
            status: skipStatus,
            diagnosticStatus: resolved.diagnosticStatus,
            reason: resolved.diagnosticReason || 'No registered guardian email address.'
          });
          continue;
        }

        const idempotencyKey = `${examId}${cycleSegment}_${studentIdentifier || targetEmail}_${targetEmail}`;
        const cleanKey = idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, '_');
        const uidKey = verifiedUserUid
          ? `${examId}${cycleSegment}_${verifiedUserUid}_${targetEmail}`.replace(/[^a-zA-Z0-9_-]/g, '_')
          : '';

        if (sentResultPublicationEmails.has(idempotencyKey) || (uidKey && sentResultPublicationEmails.has(uidKey))) {
          skippedCount++;
          resultsSummary.push({
            studentId: studentIdentifier,
            email: targetEmail,
            source: 'guardian',
            status: 'SKIPPED_ALREADY_ACCEPTED'
          });
          continue;
        }

        const dispatchRef = db.collection('publication_email_dispatches').doc(cleanKey);
        const uidDispatchRef = (uidKey && uidKey !== cleanKey)
          ? db.collection('publication_email_dispatches').doc(uidKey)
          : null;

        const claimPayload = {
          examId: String(examId),
          preparationCycle,
          studentUid: verifiedUserUid || '',
          studentIdentifier,
          recipientEmail: targetEmail,
          recipientSource: 'guardian',
          guardianEmail: targetEmail,
          guardianName,
          studentName,
          className: canonicalClassName,
          academicYear: canonicalAcademicYear,
          dispatchedByUid: adminUser.uid,
          senderEmail: smtpConfig.fromResults || OFFICIAL_RESULTS_SENDER_EMAIL,
          status: 'SENDING',
          deliveryConfirmed: false,
          claimedAt: new Date().toISOString()
        };

        try {
          if (uidDispatchRef) {
            const existingUidSnap = await uidDispatchRef.get();
            if (existingUidSnap.exists) {
              const existingStatus = String(existingUidSnap.data()?.status || '');
              if (existingStatus === 'ACCEPTED' || existingStatus === 'SENT' || existingStatus === 'SENDING') {
                sentResultPublicationEmails.add(idempotencyKey);
                sentResultPublicationEmails.add(uidKey);
                skippedCount++;
                resultsSummary.push({
                  studentId: studentIdentifier,
                  email: targetEmail,
                  source: 'guardian',
                  status: 'SKIPPED_ALREADY_ACCEPTED'
                });
                continue;
              }
            }
          }
          await dispatchRef.create(claimPayload);
        } catch (claimErr: any) {
          if (claimErr?.code === 6 || String(claimErr?.message || '').toLowerCase().includes('already exists')) {
            sentResultPublicationEmails.add(idempotencyKey);
            if (uidKey) sentResultPublicationEmails.add(uidKey);
            skippedCount++;
            resultsSummary.push({
              studentId: studentIdentifier,
              email: targetEmail,
              source: 'guardian',
              status: 'SKIPPED_ALREADY_ACCEPTED'
            });
            continue;
          }
          throw claimErr;
        }

        const emailContent = buildResultPublicationEmailContent({
          studentName,
          guardianName,
          className: canonicalClassName,
          section: canonicalSection,
          examName: canonicalExamName,
          academicYear: canonicalAcademicYear,
          preparationCycle
        });

        const dispatchOutcome = await dispatchResultPublicationEmail({
          toEmail: targetEmail,
          subject: emailContent.subject,
          text: emailContent.text,
          html: emailContent.html,
          smtpTransporter: reusableSmtpTransporter
        });

        if (dispatchOutcome.ok) {
          sentResultPublicationEmails.add(idempotencyKey);
          if (uidKey) sentResultPublicationEmails.add(uidKey);
          acceptedCount++;
          const acceptedAt = new Date().toISOString();
          const acceptedPayload = {
            ...claimPayload,
            status: 'ACCEPTED',
            deliveryConfirmed: false,
            provider: dispatchOutcome.provider,
            senderEmail: dispatchOutcome.senderEmail,
            providerMessageId: dispatchOutcome.providerMessageId,
            providerResponse: dispatchOutcome.providerResponse,
            acceptedAt,
            sentAt: acceptedAt
          };
          await dispatchRef.set(acceptedPayload, { merge: true });
          if (uidDispatchRef) {
            await uidDispatchRef.set(acceptedPayload, { merge: true });
          }
          resultsSummary.push({
            studentId: studentIdentifier,
            email: targetEmail,
            source: 'guardian',
            status: 'ACCEPTED',
            deliveryConfirmed: false,
            provider: dispatchOutcome.provider,
            providerMessageId: dispatchOutcome.providerMessageId
          });
        } else if (dispatchOutcome.status === 'BOUNCED') {
          await dispatchRef.delete().catch(() => {});
          bouncedCount++;
          resultsSummary.push({
            studentId: studentIdentifier,
            email: targetEmail,
            source: 'guardian',
            status: 'BOUNCED',
            deliveryConfirmed: false,
            provider: dispatchOutcome.provider,
            errorCode: dispatchOutcome.errorCode,
            error: dispatchOutcome.error
          });
        } else {
          await dispatchRef.delete().catch(() => {});
          failedCount++;
          resultsSummary.push({
            studentId: studentIdentifier,
            email: targetEmail,
            source: 'guardian',
            status: dispatchOutcome.status,
            deliveryConfirmed: false,
            provider: dispatchOutcome.provider,
            errorCode: dispatchOutcome.errorCode,
            error: dispatchOutcome.error
          });
        }
      }

      return res.json({
        success: true,
        examId,
        preparationCycle,
        totalAccepted: acceptedCount,
        totalSent: acceptedCount,
        skippedCount,
        bouncedCount,
        failedCount,
        deliveryConfirmed: false,
        results: resultsSummary
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/results/send-publication-emails:', err);
      return res.status(500).json({ error: 'Internal server error while processing publication emails: ' + err.message });
    }
  });

  // Trusted Endpoint 1: Initialize or Resume Examination Setup
  app.post('/api/exams/initialize-or-resume', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res);
      if (!authUser) return;

      const {
        category,
        terminalExamType,
        testDisplayName,
        canonicalClassId,
        canonicalSectionId,
        canonicalAcademicYearId,
        subjectConfigs,
        examId: requestedExamId
      } = req.body;

      const headerOpId = (req.headers['x-operation-id'] as string || '').trim();
      const bodyOpId = (req.body?.operationId || '').trim();

      if (headerOpId && bodyOpId && headerOpId !== bodyOpId) {
        return res.status(400).json({ error: 'Mismatched X-Operation-ID header and operationId in body.' });
      }

      const operationId = headerOpId || bodyOpId;
      if (!operationId) {
        return res.status(400).json({ error: 'Missing required operationId parameter for idempotency.' });
      }

      const normCategory = String(category || '').trim().toUpperCase();
      if (normCategory !== 'TERMINAL' && normCategory !== 'TEST') {
        return res.status(400).json({ error: 'Invalid category. Must be TERMINAL or TEST.' });
      }

      let normTerminalType: string | null = null;
      if (normCategory === 'TERMINAL') {
        normTerminalType = normalizeTerminalExamType(terminalExamType);
        if (!normTerminalType) {
          return res.status(400).json({ error: 'Invalid or missing terminalExamType. Permitted values: FIRST_TERMINAL, SECOND_TERMINAL, THIRD_TERMINAL, FINAL_TERMINAL.' });
        }
      }

      let normTestName: string | null = null;
      if (normCategory === 'TEST') {
        normTestName = String(testDisplayName || '').trim();
        if (!normTestName) {
          return res.status(400).json({ error: 'Missing required testDisplayName for TEST category.' });
        }
      }

      if (!canonicalClassId) {
        return res.status(400).json({ error: 'Missing required canonicalClassId.' });
      }

      const normClass = normalizeClass(String(canonicalClassId));
      const normSec = (canonicalSectionId && String(canonicalSectionId).trim().toLowerCase() !== 'all')
        ? String(canonicalSectionId).trim().toUpperCase()
        : 'A';

      const parsedYear = parseAndValidateAcademicYear(canonicalAcademicYearId);
      const normYear = parsedYear || String(canonicalAcademicYearId || '2083').trim();

      const dbForPolicy = getAdminDb();
      const yearPolicy = await resolveAcademicYearPolicy(dbForPolicy, normYear);
      if (!yearPolicy.canMutate) {
        return res.status(403).json({
          error: yearPolicy.blockReason || `Academic Year ${normYear} BS is not active.`,
          code: 'ACADEMIC_YEAR_NOT_ACTIVE',
          currentAcademicYear: yearPolicy.currentAcademicYear,
          currentAcademicYearTitle: yearPolicy.currentAcademicYearTitle
        });
      }

      // Validate subjectConfigs if provided
      const validatedConfigs: any[] = [];
      if (Array.isArray(subjectConfigs)) {
        for (const item of subjectConfigs) {
          const valResult = validateSubjectConfigItem(item);
          if (!valResult.isValid) {
            return res.status(400).json({ error: valResult.error || 'Invalid subject configuration.' });
          }
          validatedConfigs.push(item);
        }
      }

      // Authoritative Role & 4D Class Teacher Check
      const isAdmin = authUser.role === 'admin';
      let isAuthorized = isAdmin;
      if (!isAdmin && authUser.role === 'teacher') {
        isAuthorized = isStrictClassTeacherAuthorized(authUser.userData, normClass, normSec, normYear);
      }

      if (!isAuthorized) {
        return res.status(403).json({ error: 'Forbidden: You are not authorized as Admin or exact 4D Class Teacher for this class, section, and academic year.' });
      }

      // Calculate Payload Fingerprint for Idempotency
      const canonicalConfigs = Array.isArray(subjectConfigs)
        ? subjectConfigs.map(item => ({
            subjectKey: String(item.subjectKey || item.subjectName || '').trim().toLowerCase(),
            subjectName: String(item.subjectName || item.subjectKey || '').trim(),
            enabled: item.enabled !== false,
            hasTh: item.hasTh === true,
            hasPr: item.hasPr === true,
            thFullMarks: item.hasTh === true ? Number(item.thFullMarks ?? item.theoryFullMarks ?? 0) : 0,
            thPassMarks: item.hasTh === true ? Number(item.thPassMarks ?? item.theoryPassMarks ?? 0) : 0,
            prFullMarks: item.hasPr === true ? Number(item.prFullMarks ?? item.practicalFullMarks ?? 0) : 0,
            prPassMarks: item.hasPr === true ? Number(item.prPassMarks ?? item.practicalPassMarks ?? 0) : 0,
            customSubjectId: item.customSubjectId ? String(item.customSubjectId).trim() : null
          })).sort((a, b) => a.subjectKey.localeCompare(b.subjectKey))
        : [];

      const fingerprintPayload = {
        category: normCategory,
        terminalExamType: normTerminalType,
        testDisplayName: normTestName,
        canonicalClassId: normClass,
        canonicalSectionId: normSec,
        canonicalAcademicYearId: normYear,
        subjectConfigs: canonicalConfigs
      };
      const payloadFingerprint = crypto.createHash('sha256').update(JSON.stringify(fingerprintPayload)).digest('hex');

      const db = getAdminDb();

      const txnResult: any = await db.runTransaction(async (transaction) => {
        // Read 1: Idempotency Key Document
        const idempotencyRef = db.collection('exam_idempotency_keys').doc(operationId);
        const idempotencySnap = await transaction.get(idempotencyRef);

        if (idempotencySnap.exists) {
          const keyData = idempotencySnap.data() || {};
          if (keyData.createdBy && keyData.createdBy !== authUser.uid) {
            return {
              statusCode: 403,
              error: 'Forbidden: Operation ID is owned by another authenticated actor.'
            };
          }
          if (keyData.fingerprint !== payloadFingerprint) {
            return {
              statusCode: 400,
              error: `Conflict: operationId "${operationId}" was already processed with a different payload.`
            };
          }
          if (keyData.examId) {
            const existingExamDoc = await transaction.get(db.collection('exams').doc(keyData.examId));
            if (existingExamDoc.exists) {
              return {
                statusCode: 200,
                exam: existingExamDoc.data(),
                resumed: true,
                isRetry: true
              };
            }
          }
        }

        // Determine displayTitle first for consistent audit and conflict messages
        let displayTitle = '';
        if (normCategory === 'TERMINAL') {
          switch (normTerminalType) {
            case 'FIRST_TERMINAL': displayTitle = 'First Terminal Examination'; break;
            case 'SECOND_TERMINAL': displayTitle = 'Second Terminal Examination'; break;
            case 'THIRD_TERMINAL': displayTitle = 'Third Terminal Examination'; break;
            case 'FINAL_TERMINAL': displayTitle = 'Final Terminal Examination'; break;
            default: displayTitle = normTerminalType || 'Terminal Examination';
          }
        } else {
          displayTitle = normTestName!;
        }

        // Determine target examId & enforce Category / Terminal publication policies
        let targetExamId = '';
        if (normCategory === 'TERMINAL') {
          targetExamId = buildCanonicalExamId(normTerminalType!, normClass, normSec, normYear, { category: 'TERMINAL' });
          const examRef = db.collection('exams').doc(targetExamId);
          let examSnap = await transaction.get(examRef);

          // Legacy FINAL compatibility check:
          // If targetExamId (FINAL_TERMINAL_...) does not exist, check if legacy FINAL_... exists!
          let resolvedExamDocId = targetExamId;
          if (!examSnap.exists && normTerminalType === 'FINAL_TERMINAL') {
            const legacyFinalId = `FINAL_${normClass}_${normSec}_${normYear}`;
            const legacySnap = await transaction.get(db.collection('exams').doc(legacyFinalId));
            if (legacySnap.exists) {
              examSnap = legacySnap;
              resolvedExamDocId = legacyFinalId;
            }
          }

          if (examSnap.exists) {
            const existingData = examSnap.data() || {};
            const isPublished = Boolean(existingData.published === true || existingData.status === 'PUBLISHED');
            if (isPublished) {
              return {
                statusCode: 409,
                error: `Terminal examination "${displayTitle}" for Class ${normClass} Section ${normSec} in Academic Year ${normYear} has already been published and is permanently locked. Re-initialization or duplicate creation is prohibited.`
              };
            }
            if (existingData.workflowMode === 'STANDALONE') {
              return {
                statusCode: 409,
                error: `Workflow Mode Conflict: "${displayTitle}" for Class ${normClass} Section ${normSec} (${normYear}) already exists as a STANDALONE Direct Manual Entry draft. Connected and Standalone workflows cannot be silently merged.`
              };
            }
            // Existing DRAFT or READY_FOR_REVIEW exam found -> Resume cleanly without creating a second exam
            transaction.set(idempotencyRef, {
              examId: resolvedExamDocId,
              fingerprint: payloadFingerprint,
              createdAt: new Date().toISOString(),
              createdBy: authUser.uid
            });
            return {
              statusCode: 200,
              exam: existingData,
              resumed: true,
              isRetry: false
            };
          }

          // Check if all four terminals are already published for this year + class + section
          let publishedTerminalsCount = 0;
          for (const t of CANONICAL_TERMINAL_EXAMS) {
            const tId = buildCanonicalExamId(t.id, normClass, normSec, normYear, { category: 'TERMINAL' });
            let tDocSnap = await transaction.get(db.collection('exams').doc(tId));
            if (!tDocSnap.exists && t.id === 'FINAL_TERMINAL') {
              const legacyTId = `FINAL_${normClass}_${normSec}_${normYear}`;
              const legSnap = await transaction.get(db.collection('exams').doc(legacyTId));
              if (legSnap.exists) {
                tDocSnap = legSnap;
              }
            }
            if (tDocSnap.exists) {
              const td = tDocSnap.data() || {};
              if (td.published === true || td.status === 'PUBLISHED') {
                publishedTerminalsCount++;
              }
            }
          }
          if (publishedTerminalsCount >= 4) {
            return {
              statusCode: 409,
              error: `All four Terminal examinations have already been published for Class ${normClass} Section ${normSec} in Academic Year ${normYear}. No additional Terminal examinations can be initialized.`
            };
          }
        } else if (requestedExamId) {
          targetExamId = String(requestedExamId).trim();
          const examRef = db.collection('exams').doc(targetExamId);
          const examSnap = await transaction.get(examRef);
          if (examSnap.exists) {
            const existingData = examSnap.data() || {};
            transaction.set(idempotencyRef, {
              examId: targetExamId,
              fingerprint: payloadFingerprint,
              createdAt: new Date().toISOString(),
              createdBy: authUser.uid
            });
            return {
              statusCode: 200,
              exam: existingData,
              resumed: true,
              isRetry: false
            };
          }
        } else {
          // TEST category: generate unique instanceId with atomic collision detection
          const sanitizedSlug = normTestName!.replace(/[^a-zA-Z0-9_]/g, '_').toUpperCase();
          let uniqueFound = false;
          for (let attempt = 0; attempt < 5; attempt++) {
            const instanceId = crypto.randomBytes(4).toString('hex');
            const candidateId = `TEST_${sanitizedSlug}_${normClass}_${normSec}_${normYear}_${instanceId}`;
            const checkSnap = await transaction.get(db.collection('exams').doc(candidateId));
            if (!checkSnap.exists) {
              targetExamId = candidateId;
              uniqueFound = true;
              break;
            }
          }
          if (!uniqueFound) {
            targetExamId = `TEST_${sanitizedSlug}_${normClass}_${normSec}_${normYear}_${Date.now()}`;
          }
        }

        const examRef = db.collection('exams').doc(targetExamId);

        const newExamRecord = {
          id: targetExamId,
          examId: targetExamId,
          workflowMode: 'CONNECTED',
          category: normCategory,
          terminalExamType: normTerminalType,
          testDisplayName: normTestName,
          name: displayTitle,
          canonicalClassId: normClass,
          canonicalSectionId: normSec,
          canonicalAcademicYearId: normYear,
          class: normClass,
          section: normSec,
          academicYear: normYear,
          selectedClass: normClass,
          selectedSection: normSec,
          selectedAcademicYear: normYear,
          published: false,
          status: 'DRAFT',
          preparationCycle: 1,
          configVersion: 1,
          subjectConfigs: validatedConfigs,
          subjectStatus: {},
          createdAt: new Date().toISOString(),
          createdBy: authUser.uid,
          createdByUid: authUser.uid,
          updatedAt: new Date().toISOString(),
          updatedBy: authUser.uid
        };

        transaction.set(examRef, newExamRecord);
        transaction.set(idempotencyRef, {
          examId: targetExamId,
          fingerprint: payloadFingerprint,
          createdAt: new Date().toISOString(),
          createdBy: authUser.uid
        });

        const auditRef = db.collection('exam_audit_logs').doc();
        transaction.set(auditRef, {
          examId: targetExamId,
          action: normCategory === 'TERMINAL' ? 'INITIALIZE_TERMINAL' : 'INITIALIZE_TEST',
          performedBy: authUser.uid,
          performedAt: new Date().toISOString(),
          details: { category: normCategory, terminalExamType: normTerminalType, class: normClass, section: normSec, year: normYear }
        });

        return {
          statusCode: 200,
          exam: newExamRecord,
          resumed: false,
          isRetry: false
        };
      });

      if (txnResult.error) {
        return res.status(txnResult.statusCode || 400).json({ error: txnResult.error });
      }

      let teacherNotificationsSent = 0;
      if (txnResult.exam?.id && txnResult.exam?.published !== true && txnResult.exam?.status !== 'PUBLISHED') {
        try {
          const notifResult = await notifyTeachersOfExamInitialization(db, {
            examId: String(txnResult.exam.id),
            examTitle: String(txnResult.exam.name || 'Examination'),
            normClass,
            normSec,
            normYear,
            initiatorUid: authUser.uid,
            initiatorName: String(authUser.userData?.fullName || authUser.userData?.name || authUser.email || 'Coordinator'),
            initiatorRole: authUser.role,
            preparationCycle: Number(txnResult.exam?.preparationCycle || 1)
          });
          teacherNotificationsSent = notifResult.notifiedCount;
        } catch (notifErr: any) {
          console.warn('[TEACHER INIT NOTIF] Failed during initialize-or-resume:', notifErr?.message || notifErr);
        }
      }

      return res.status(200).json({
        ...txnResult,
        teacherNotificationsSent
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/exams/initialize-or-resume:', err);
      return res.status(500).json({ error: 'Internal server error while initializing or resuming examination: ' + err.message });
    }
  });

  // Trusted Endpoint 1B: Dispatch In-Portal Bell + App/PWA Notifications to Assigned Teachers When Exam Is Initialized/Reopened
  app.post('/api/exams/notify-teachers-initialized', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res);
      if (!authUser) return;

      const { examId } = req.body || {};
      const cleanExamId = String(examId || '').trim();
      if (!cleanExamId) {
        return res.status(400).json({ error: 'Missing required examId parameter.' });
      }

      const db = getAdminDb();
      const examSnap = await db.collection('exams').doc(cleanExamId).get();
      if (!examSnap.exists) {
        return res.status(404).json({ error: 'Examination record not found.' });
      }

      const examData = examSnap.data() || {};
      if (examData.published === true || examData.status === 'PUBLISHED') {
        return res.json({ success: true, examId: cleanExamId, notifiedCount: 0, teacherUids: [], skippedReason: 'ALREADY_PUBLISHED' });
      }
      const normClass = normalizeClass(String(examData.canonicalClassId || examData.class || req.body?.className || ''));
      const normSec = String(examData.canonicalSectionId || examData.section || req.body?.section || 'A').trim() || 'A';
      const rawYear = String(examData.canonicalAcademicYearId || examData.academicYear || req.body?.academicYear || '').trim();
      const normYear = parseAndValidateAcademicYear(rawYear) || rawYear;
      const examTitle = String(examData.name || examData.type || examData.examType || 'Examination').trim();
      const preparationCycle = Number(examData.preparationCycle || 1);

      if (!normClass || !normYear) {
        return res.status(400).json({ error: 'Examination metadata incomplete (missing class or academicYear).' });
      }

      const isAdmin = authUser.role === 'admin';
      const isAuthorizedClassTeacher =
        authUser.role === 'teacher' &&
        isLegacyOrStrictClassTeacherAuthorized(authUser.userData, normClass, normSec, normYear);

      if (!isAdmin && !isAuthorizedClassTeacher) {
        return res.status(403).json({
          error: 'Forbidden: Only Administrators or the authorized Class Teacher for this class, section, and academic year can notify subject teachers.'
        });
      }

      const notifResult = await notifyTeachersOfExamInitialization(db, {
        examId: cleanExamId,
        examTitle,
        normClass,
        normSec,
        normYear,
        initiatorUid: authUser.uid,
        initiatorName: String(authUser.userData?.fullName || authUser.userData?.name || authUser.email || 'Coordinator'),
        initiatorRole: isAdmin ? 'admin' : 'teacher',
        preparationCycle
      });

      return res.json({
        success: true,
        examId: cleanExamId,
        preparationCycle,
        notifiedCount: notifResult.notifiedCount,
        teacherUids: notifResult.teacherUids,
        sentExternal: notifResult.sentExternal
      });
    } catch (err: any) {
      console.error('[TEACHER INIT NOTIF] Error in /api/exams/notify-teachers-initialized:', err);
      return res.status(500).json({ error: 'Internal server error notifying teachers: ' + err.message });
    }
  });

  // Trusted Endpoint 2: Update Subject Configuration Concurrency-Safe
  app.post('/api/exams/update-subject-config', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res);
      if (!authUser) return;

      const {
        operationId,
        examId,
        expectedVersion,
        subjectConfigs,
        confirmImpact,
        impactToken
      } = req.body;

      if (!operationId || typeof operationId !== 'string' || !operationId.trim()) {
        return res.status(400).json({ error: 'Missing required operationId parameter for idempotency.' });
      }
      if (!examId || typeof examId !== 'string') {
        return res.status(400).json({ error: 'Missing required examId.' });
      }
      if (expectedVersion === undefined || expectedVersion === null || isNaN(Number(expectedVersion))) {
        return res.status(400).json({ error: 'Missing or invalid expectedVersion for optimistic concurrency control.' });
      }
      if (!Array.isArray(subjectConfigs)) {
        return res.status(400).json({ error: 'Missing or invalid subjectConfigs array.' });
      }

      // Validate each subject config item
      for (const item of subjectConfigs) {
        const valRes = validateSubjectConfigItem(item);
        if (!valRes.isValid) {
          return res.status(400).json({ error: valRes.error || 'Invalid subject configuration item.' });
        }
      }

      const db = getAdminDb();

      const isAdmin = authUser.role === 'admin';

      // Read parent exam doc outside txn first for authorization verification
      const examRef = db.collection('exams').doc(examId);
      const preExamSnap = await examRef.get();
      if (!preExamSnap.exists) {
        return res.status(404).json({ error: 'Parent examination document not found.' });
      }
      const preExamData = preExamSnap.data() || {};
      if (preExamData.status === 'PUBLISHED' || preExamData.published === true) {
        return res.status(400).json({ error: 'REJECTED: Cannot update subject configuration for a PUBLISHED examination. Published exams are read-only.' });
      }

      if (!isAdmin) {
        const targetClass = preExamData.canonicalClassId || preExamData.class || preExamData.selectedClass || '';
        const targetSec = preExamData.canonicalSectionId || preExamData.section || preExamData.selectedSection || 'A';
        const targetYear = resolveCanonicalAcademicYearId(preExamData) || '';
        if (authUser.role !== 'teacher' || !isStrictClassTeacherAuthorized(authUser.userData, targetClass, targetSec, targetYear)) {
          return res.status(403).json({ error: 'Forbidden: Only Administrators or exact 4D Class Teachers can update subject configurations.' });
        }
      }

      // Compute canonical configuration fingerprint
      const canonicalConfigs = subjectConfigs.map(item => ({
        subjectKey: String(item.subjectKey || item.subjectName || '').trim().toLowerCase(),
        subjectName: String(item.subjectName || item.subjectKey || '').trim(),
        enabled: item.enabled !== false,
        hasTh: item.hasTh === true,
        hasPr: item.hasPr === true,
        thFullMarks: item.hasTh === true ? Number(item.thFullMarks ?? item.theoryFullMarks ?? 0) : 0,
        thPassMarks: item.hasTh === true ? Number(item.thPassMarks ?? item.theoryPassMarks ?? 0) : 0,
        prFullMarks: item.hasPr === true ? Number(item.prFullMarks ?? item.practicalFullMarks ?? 0) : 0,
        prPassMarks: item.hasPr === true ? Number(item.prPassMarks ?? item.practicalPassMarks ?? 0) : 0,
        customSubjectId: item.customSubjectId ? String(item.customSubjectId).trim() : null
      })).sort((a, b) => a.subjectKey.localeCompare(b.subjectKey));

      const configFingerprint = crypto.createHash('sha256').update(JSON.stringify(canonicalConfigs)).digest('hex');

      // Check existing marks impact
      const existingRecordsSnap = await db.collectionGroup('records').where('examId', '==', examId).limit(500).get();
      const affectedSubjectsSet = new Set<string>();
      const affectedStudentsSet = new Set<string>();

      if (!existingRecordsSnap.empty) {
        // Map new configs by subjectKey or subjectName
        const newConfigMap = new Map<string, any>();
        for (const cfg of subjectConfigs) {
          if (cfg.subjectKey) newConfigMap.set(cfg.subjectKey.toLowerCase(), cfg);
          if (cfg.subjectName) newConfigMap.set(cfg.subjectName.toLowerCase(), cfg);
        }

        for (const recordDoc of existingRecordsSnap.docs) {
          const rec = recordDoc.data() || {};
          const subjKey = (rec.subjectKey || rec.subjectName || '').toLowerCase();
          const studentUid = rec.studentUid || rec.studentId || recordDoc.id;

          const newCfg = newConfigMap.get(subjKey);
          if (!newCfg || newCfg.enabled === false) {
            affectedSubjectsSet.add(rec.subjectName || rec.subjectKey || subjKey);
            affectedStudentsSet.add(studentUid);
          } else {
            const hasThMarks = rec.thMarks !== undefined && rec.thMarks !== null && rec.thMarks !== '';
            const hasPrMarks = rec.prMarks !== undefined && rec.prMarks !== null && rec.prMarks !== '';

            if (hasThMarks && newCfg.hasTh === false) {
              affectedSubjectsSet.add(rec.subjectName || rec.subjectKey || subjKey);
              affectedStudentsSet.add(studentUid);
            }
            if (hasPrMarks && newCfg.hasPr === false) {
              affectedSubjectsSet.add(rec.subjectName || rec.subjectKey || subjKey);
              affectedStudentsSet.add(studentUid);
            }
            if (hasThMarks && typeof rec.thMarks === 'number' && newCfg.thFullMarks && rec.thMarks > newCfg.thFullMarks) {
              affectedSubjectsSet.add(rec.subjectName || rec.subjectKey || subjKey);
              affectedStudentsSet.add(studentUid);
            }
            if (hasPrMarks && typeof rec.prMarks === 'number' && newCfg.prFullMarks && rec.prMarks > newCfg.prFullMarks) {
              affectedSubjectsSet.add(rec.subjectName || rec.subjectKey || subjKey);
              affectedStudentsSet.add(studentUid);
            }
          }
        }
      }

      const affectedSubjects = Array.from(affectedSubjectsSet).sort();
      const hasImpact = affectedSubjects.length > 0;

      const isProdEnv = process.env.NODE_ENV === 'production';
      let IMPACT_SECRET = (process.env.IMPACT_TOKEN_SECRET || '').trim();
      if (!IMPACT_SECRET) {
        if (isProdEnv) {
          return res.status(500).json({ error: 'Server configuration error: IMPACT_TOKEN_SECRET environment variable is missing in production.' });
        }
        IMPACT_SECRET = 'dev_impact_secret_shikshantar_2083_key_for_testing_only';
      }

      let parsedToken: any = null;

      if (hasImpact) {
        const issuedAt = Date.now();
        const expiresAt = issuedAt + 15 * 60 * 1000; // 15-minute TTL

        const rawMessage = `${authUser.uid}:${examId}:${expectedVersion}:${configFingerprint}:${affectedSubjects.join(',')}:${issuedAt}:${expiresAt}`;
        const tokenSignature = crypto.createHmac('sha256', IMPACT_SECRET).update(rawMessage).digest('hex');

        const generatedImpactToken = Buffer.from(JSON.stringify({
          actorUid: authUser.uid,
          examId,
          expectedVersion: Number(expectedVersion),
          configFingerprint,
          affectedSubjects: affectedSubjects.join(','),
          issuedAt,
          expiresAt,
          signature: tokenSignature
        })).toString('base64url');

        if (!confirmImpact) {
          return res.status(422).json({
            requiresConfirmation: true,
            impactToken: generatedImpactToken,
            affectedSubjects,
            affectedStudentsCount: affectedStudentsSet.size,
            message: 'Updating subject configuration affects existing student marks. Confirmation required.'
          });
        }

        if (!impactToken || typeof impactToken !== 'string') {
          return res.status(409).json({ error: 'Missing or invalid impact confirmation token. Please re-confirm impact.' });
        }

        try {
          const decoded = Buffer.from(impactToken, 'base64url').toString('utf8');
          parsedToken = JSON.parse(decoded);
        } catch (_) {
          return res.status(409).json({ error: 'Malformed impact confirmation token format.' });
        }

        if (!parsedToken || typeof parsedToken !== 'object') {
          return res.status(409).json({ error: 'Invalid impact confirmation token structure.' });
        }

        // Verify cryptographic signature
        const expectedRaw = `${parsedToken.actorUid}:${parsedToken.examId}:${parsedToken.expectedVersion}:${parsedToken.configFingerprint}:${parsedToken.affectedSubjects}:${parsedToken.issuedAt}:${parsedToken.expiresAt}`;
        const recomputedSig = crypto.createHmac('sha256', IMPACT_SECRET).update(expectedRaw).digest('hex');
        if (parsedToken.signature !== recomputedSig) {
          return res.status(409).json({ error: 'Invalid impact confirmation token signature.' });
        }

        // Verify cryptographic bindings
        if (parsedToken.actorUid !== authUser.uid) {
          return res.status(409).json({ error: 'Conflict: Impact token was issued for a different user UID.' });
        }
        if (parsedToken.examId !== examId) {
          return res.status(409).json({ error: 'Conflict: Impact token was issued for a different exam ID.' });
        }
        if (Number(parsedToken.expectedVersion) !== Number(expectedVersion)) {
          return res.status(409).json({ error: 'Conflict: Impact token is stale due to configuration version change.' });
        }
        if (parsedToken.configFingerprint !== configFingerprint) {
          return res.status(409).json({ error: 'Conflict: Impact token is invalid because proposed subject configuration payload changed.' });
        }
        if (parsedToken.affectedSubjects !== affectedSubjects.join(',')) {
          return res.status(409).json({ error: 'Conflict: Impact token affected subjects mismatch.' });
        }
        if (Date.now() > parsedToken.expiresAt) {
          return res.status(409).json({ error: 'Conflict: Impact confirmation token has expired. Please re-confirm impact.' });
        }
      }

      // Execute update inside transaction
      const txnResult: any = await db.runTransaction(async (transaction) => {
        // Idempotency check
        const opRef = db.collection('exam_idempotency_keys').doc(operationId);
        const opSnap = await transaction.get(opRef);
        if (opSnap.exists) {
          const opData = opSnap.data() || {};
          if (opData.createdBy && opData.createdBy !== authUser.uid) {
            return { statusCode: 403, error: 'Forbidden: Operation ID is owned by another authenticated actor.' };
          }
          return {
            statusCode: 200,
            success: true,
            examId: opData.examId || examId,
            configVersion: opData.configVersion || expectedVersion + 1,
            subjectConfigs: opData.subjectConfigs || subjectConfigs,
            idempotentReplay: true
          };
        }

        // Token Replay Prevention Check
        let usedTokenRef: any = null;
        if (hasImpact && parsedToken && parsedToken.signature) {
          usedTokenRef = db.collection('used_impact_tokens').doc(parsedToken.signature);
          const usedTokenSnap: any = await transaction.get(usedTokenRef);
          if (usedTokenSnap.exists) {
            return { statusCode: 409, error: 'Conflict: Impact confirmation token has already been used and cannot be replayed.' };
          }
        }

        const examSnapTxn = await transaction.get(examRef);
        if (!examSnapTxn.exists) {
          return { statusCode: 404, error: 'Parent examination document not found.' };
        }
        const examData = examSnapTxn.data() || {};

        if (examData.status === 'PUBLISHED') {
          return { statusCode: 400, error: 'REJECTED: Cannot update subject configuration for a PUBLISHED examination. Published exams are read-only.' };
        }

        const currentVersion = Number(examData.configVersion || 1);
        if (Number(expectedVersion) !== currentVersion) {
          return {
            statusCode: 409,
            error: `CONFLICT: Configuration version mismatch. Expected version ${expectedVersion}, but current database version is ${currentVersion}. Please reload latest configuration.`
          };
        }

        const newVersion = currentVersion + 1;
        if (usedTokenRef) {
          transaction.set(usedTokenRef, {
            usedBy: authUser.uid,
            examId,
            usedAt: new Date().toISOString()
          });
        }

        transaction.update(examRef, {
          subjectConfigs,
          configVersion: newVersion,
          updatedAt: new Date().toISOString(),
          updatedBy: authUser.uid
        });

        transaction.set(opRef, {
          examId,
          configVersion: newVersion,
          subjectConfigs,
          createdAt: new Date().toISOString(),
          createdBy: authUser.uid
        });

        const auditRef = db.collection('exam_audit_logs').doc();
        transaction.set(auditRef, {
          examId,
          action: 'UPDATE_SUBJECT_CONFIG',
          performedBy: authUser.uid,
          performedAt: new Date().toISOString(),
          details: { previousVersion: currentVersion, newVersion, impactConfirmed: hasImpact }
        });

        return {
          statusCode: 200,
          success: true,
          examId,
          configVersion: newVersion,
          subjectConfigs
        };
      });

      if (txnResult.error) {
        return res.status(txnResult.statusCode || 400).json({ error: txnResult.error });
      }

      return res.status(200).json(txnResult);
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/exams/update-subject-config:', err);
      return res.status(500).json({ error: 'Internal server error while updating subject configuration: ' + err.message });
    }
  });

  // Trusted Endpoint: Terminal Availability & Four-Terminal Lock Status (Authenticated Admin/Teacher)
  app.get('/api/exams/terminal-availability', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res);
      if (!authUser) return;
      if (authUser.role !== 'admin' && authUser.role !== 'teacher') {
        return res.status(403).json({ error: 'Forbidden: Terminal availability is restricted to Administrators and Teachers.' });
      }

      const rawClassQuery = (req.query.className || req.query.class) as string;
      const { academicYear, section } = req.query;
      if (!academicYear || !rawClassQuery) {
        return res.status(400).json({ error: 'Missing required query parameters (academicYear, className).' });
      }

      const parsedYear = parseAndValidateAcademicYear(academicYear as string);
      const normYear = parsedYear || String(academicYear).trim();
      const normClass = normalizeClass(rawClassQuery).trim();
      const rawSec = String(section || '').replace(/^Section\s+/i, '').trim();
      const normSec = (rawSec && rawSec.toLowerCase() !== 'all') ? rawSec.toUpperCase() : 'A';

      if (authUser.role === 'teacher') {
        const canAccess =
          isStrictClassTeacherAuthorized(authUser.userData, normClass, normSec, normYear) ||
          isStrictSubjectTeacherAuthorized(authUser.userData, normClass, normSec, normYear);
        if (!canAccess) {
          return res.status(403).json({ error: 'Forbidden: You are not assigned to this class, section, and academic year.' });
        }
      }

      const db = getAdminDb();
      const terminalIds = CANONICAL_TERMINAL_EXAMS.map(t =>
        buildCanonicalExamId(t.id, normClass, normSec, normYear, { category: 'TERMINAL' })
      );

      const docs = await Promise.all(terminalIds.map(id => db.collection('exams').doc(id).get()));
      const existingExams = docs.filter(d => d.exists).map(d => ({ id: d.id, ...d.data() }));

      // Also check legacy FINAL doc if FINAL_TERMINAL was not found
      const finalTerminalId = buildCanonicalExamId('FINAL_TERMINAL', normClass, normSec, normYear, { category: 'TERMINAL' });
      const hasFinalTerminal = existingExams.some(e => e.id === finalTerminalId);
      if (!hasFinalTerminal) {
        const legacyFinalId = `FINAL_${normClass}_${normSec}_${normYear}`;
        const legacyDoc = await db.collection('exams').doc(legacyFinalId).get();
        if (legacyDoc.exists) {
          existingExams.push({ id: legacyDoc.id, ...legacyDoc.data() });
        }
      }

      const availability = getTerminalAvailability({
        academicYear: normYear,
        className: normClass,
        section: normSec,
        existingExams
      });

      return res.json({ success: true, ...availability });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/exams/terminal-availability:', err);
      return res.status(500).json({ error: 'Internal server error while checking terminal availability: ' + err.message });
    }
  });

  // Trusted Endpoint: Authorized Eligible Student Roster (Admin or 4D Class/Subject Teacher)
  app.get('/api/exams/authorized-roster', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res);
      if (!authUser) return;
      if (authUser.role !== 'admin' && authUser.role !== 'teacher') {
        return res.status(403).json({ error: 'Forbidden: Student roster access is restricted to Administrators and Teachers.' });
      }

      const rawClassQuery = (req.query.className || req.query.class || '') as string;
      const rawYearQuery = (req.query.academicYear || '') as string;
      const rawSectionQuery = (req.query.section || 'All') as string;
      const subjectQuery = (req.query.subject || '') as string;

      if (!rawClassQuery || !rawYearQuery) {
        return res.status(400).json({ error: 'Missing required query parameters (academicYear, className).' });
      }

      const normYear = parseAndValidateAcademicYear(rawYearQuery) || String(rawYearQuery).trim();
      const normClass = normalizeClass(rawClassQuery).trim();
      const cleanSection = String(rawSectionQuery || 'All').replace(/^Section\s+/i, '').trim() || 'All';

      if (authUser.role === 'teacher') {
        const isClassTeacher = isStrictClassTeacherAuthorized(authUser.userData, normClass, cleanSection, normYear);
        const isSubjectTeacher = isStrictSubjectTeacherAuthorized(authUser.userData, normClass, cleanSection, normYear, subjectQuery || undefined);
        if (!isClassTeacher && !isSubjectTeacher) {
          return res.status(403).json({ error: 'Forbidden: You are not authorized to access the roster for this class, section, and academic year.' });
        }
      }

      const db = getAdminDb();
      const yearPolicy = await resolveAcademicYearPolicy(db, normYear);

      if (yearPolicy.isFuture || yearPolicy.isInactive) {
        return res.json({
          success: true,
          students: [],
          excludedCount: 0,
          academicYearPolicy: yearPolicy
        });
      }

      const [enrollSnap, usersSnap] = await Promise.all([
        db.collection('student_enrollments').get(),
        db.collection('users').where('role', '==', 'student').get()
      ]);

      const rawEnrollments = enrollSnap.docs.map(d => ({ id: d.id, data: d.data() }));
      const rawUsers = usersSnap.docs.map(d => ({ id: d.id, data: d.data() }));

      const eligible = filterEligibleStudentsFromRaw({
        academicYear: normYear,
        currentAcademicYear: yearPolicy.currentAcademicYear,
        className: normClass,
        section: cleanSection,
        enrollmentDocs: rawEnrollments,
        userDocs: rawUsers
      });

      const isAdmin = authUser.role === 'admin';
      const sanitizedStudents = eligible.students.map((s: any) => ({
        studentUid: s.studentUid,
        studentId: s.permanentStudentId || s.studentId || s.studentUid,
        permanentStudentId: s.permanentStudentId || s.studentId || s.studentUid,
        registrationNo: s.registrationNo || '',
        studentEmis: s.studentEmis || '',
        studentName: s.studentName || 'Student',
        rollNo: s.rollNo || '',
        class: normClass,
        section: s.section || cleanSection,
        academicYear: normYear,
        hasComputer: s.hasComputer,
        computer: s.computer,
        active: s.active !== false,
        status: s.status || 'approved',
        ...(isAdmin ? {
          email: s.email || '',
          guardianEmail: s.guardianEmail || '',
          guardianName: s.guardianName || ''
        } : {})
      }));

      return res.json({
        success: true,
        students: sanitizedStudents,
        excludedCount: eligible.excludedStudents?.length || 0,
        academicYearPolicy: yearPolicy
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/exams/authorized-roster:', err);
      return res.status(500).json({ error: 'Internal server error while fetching authorized student roster: ' + err.message });
    }
  });

  // Trusted Endpoint: Examination Progress Monitoring
  app.get('/api/exams/progress-monitoring', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res);
      if (!authUser) return;

      const db = getAdminDb();
      const callerData = authUser.userData;
      const isAdmin = authUser.role === 'admin';
      const isTeacher = authUser.role === 'teacher';

      if (!isAdmin && !isTeacher) {
        return res.status(403).json({ error: 'Forbidden: Progress monitoring is restricted to Administrators and Teachers.' });
      }

      const { academicYear, className, section, category, status } = req.query;

      // 1. Fetch all teachers for subject teacher resolution
      const teachersSnap = await db.collection('users').where('role', '==', 'teacher').get();
      const allTeachers = teachersSnap.docs.map(d => ({ id: d.id, ...d.data() }));

      // 2. Fetch all custom subjects for accurate subject lists
      const customSubjSnap = await db.collection('custom_subjects').get();
      const customSubjectsList: any[] = customSubjSnap.docs.map(d => ({ id: d.id, ...d.data() }));

      // 3. Query exams
      const examsSnap = await db.collection('exams').get();
      let allExams: any[] = examsSnap.docs.map(d => ({ id: d.id, ...d.data() }));

      // Apply query filters
      if (academicYear) {
        const targetYear = parseAndValidateAcademicYear(academicYear as string) || String(academicYear).trim();
        allExams = allExams.filter((ex: any) => {
          const exYear = parseAndValidateAcademicYear(ex.canonicalAcademicYearId || ex.academicYear || ex.selectedAcademicYear || '');
          return exYear === targetYear;
        });
      }

      if (className) {
        const targetClass = normalizeClass(className as string).trim().toLowerCase();
        allExams = allExams.filter((ex: any) => {
          const exCls = normalizeClass(ex.canonicalClassId || ex.class || ex.selectedClass || '').trim().toLowerCase();
          return exCls === targetClass;
        });
      }

      if (section && String(section).trim().toLowerCase() !== 'all') {
        const targetSec = String(section).trim().toUpperCase();
        allExams = allExams.filter((ex: any) => {
          const exSec = String(ex.canonicalSectionId || ex.section || ex.selectedSection || 'A').trim().toUpperCase();
          return exSec === targetSec;
        });
      }

      if (category) {
        const targetCat = String(category).trim().toUpperCase();
        allExams = allExams.filter((ex: any) => String(ex.category || 'TERMINAL').toUpperCase() === targetCat);
      }

      if (status) {
        const targetStatus = String(status).trim().toUpperCase();
        allExams = allExams.filter((ex: any) => {
          const isPub = Boolean(ex.published === true || ex.status === 'PUBLISHED');
          const st = isPub ? 'PUBLISHED' : String(ex.status || 'DRAFT').toUpperCase();
          return st === targetStatus;
        });
      }

      // If Teacher (not Admin), restrict exams strictly to 4D Class Teacher or 4D Subject Teacher
      if (!isAdmin) {
        allExams = allExams.filter((ex: any) => {
          const exCls = normalizeClass(ex.canonicalClassId || ex.class || ex.selectedClass || '').trim();
          const exSec = String(ex.canonicalSectionId || ex.section || ex.selectedSection || 'A').trim();
          const exYear = parseAndValidateAcademicYear(ex.canonicalAcademicYearId || ex.academicYear || ex.selectedAcademicYear || '') || '';
          if (!exYear) return false;
          return isStrictClassTeacherAuthorized(callerData, exCls, exSec, exYear) ||
            isStrictSubjectTeacherAuthorized(callerData, exCls, exSec, exYear);
        });
      }

      // 4. Cache roster students per year_class_section
      const rosterCache: Record<string, any[]> = {};
      const enrollmentsSnap = await db.collection('student_enrollments').get();
      const rawEnrollments = enrollmentsSnap.docs.map(d => ({ id: d.id, data: d.data() }));

      const usersSnap = await db.collection('users').where('role', '==', 'student').get();
      const rawUsers = usersSnap.docs.map(d => ({ id: d.id, data: d.data() }));

      // 5. Build detailed monitoring records for each examination
      const monitoredExams: any[] = [];

      for (const ex of allExams) {
        const exId = ex.id || ex.examId;
        const exCls = normalizeClass(ex.canonicalClassId || ex.class || ex.selectedClass || '').trim();
        const exSec = String(ex.canonicalSectionId || ex.section || ex.selectedSection || 'A').trim().toUpperCase();
        const exYear = parseAndValidateAcademicYear(ex.canonicalAcademicYearId || ex.academicYear || ex.selectedAcademicYear || '') || '2083';

        // Load roster
        const cacheKey = `${exYear}_${exCls}_${exSec}`;
        if (!rosterCache[cacheKey]) {
          const rosterRes = filterEligibleStudentsFromRaw({
            academicYear: exYear,
            className: exCls,
            section: exSec,
            enrollmentDocs: rawEnrollments,
            userDocs: rawUsers
          });
          rosterCache[cacheKey] = rosterRes.students;
        }
        const enrolledRoster = rosterCache[cacheKey] || [];
        const eligibleCount = enrolledRoster.length;

        // Determine configured subjects
        let subjectsToInspect: string[] = [];
        const subjectConfigsMap: Record<string, any> = {};

        if (Array.isArray(ex.subjectConfigs) && ex.subjectConfigs.length > 0) {
          ex.subjectConfigs.forEach((sc: any) => {
            const sName = sc.subjectName || sc.subjectKey;
            if (sc.enabled !== false && sName) {
              subjectsToInspect.push(sName);
              subjectConfigsMap[sName] = sc;
            }
          });
        }

        if (subjectsToInspect.length === 0) {
          subjectsToInspect = getClassConfiguredSubjects(exCls, customSubjectsList);
          subjectsToInspect.forEach(sName => {
            subjectConfigsMap[sName] = { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25 };
          });
        }

        // Resolve teachers
        const teacherResolutions = resolveSubjectTeachersForClass(
          exCls,
          subjectsToInspect,
          allTeachers,
          exSec,
          exYear
        );

        // Fetch persisted marks from results collection for this exam
        const examResultsSnap = await db.collection('results').where('examId', '==', exId).get();
        const resultsBySubject: Record<string, Set<string>> = {};
        const lastSavedBySubject: Record<string, string> = {};

        examResultsSnap.forEach(d => {
          const r = d.data();
          const subj = r.subject;
          if (!subj) return;

          // Check if valid entered mark: numeric or 'AB'
          const hasTh = r.thMarks !== null && r.thMarks !== undefined && (typeof r.thMarks === 'number' || r.thMarks === 'AB');
          const hasPr = r.prMarks !== null && r.prMarks !== undefined && (typeof r.prMarks === 'number' || r.prMarks === 'AB');
          const hasTotal = r.marks !== null && r.marks !== undefined && (typeof r.marks === 'number' || r.marks === 'AB');

          if (hasTh || hasPr || hasTotal) {
            const sUid = r.studentUid || r.studentId;
            if (sUid) {
              if (!resultsBySubject[subj]) resultsBySubject[subj] = new Set();
              resultsBySubject[subj].add(sUid);
            }
          }

          if (r.updatedAt || r.createdAt) {
            const curSaved = lastSavedBySubject[subj];
            const recTime = r.updatedAt || r.createdAt;
            if (!curSaved || recTime > curSaved) {
              lastSavedBySubject[subj] = recTime;
            }
          }
        });

        // Compute subject progress and summary metrics
        let unassignedCount = 0;
        let notStartedCount = 0;
        let partiallyFilledCount = 0;
        let marksCompleteCount = 0;
        let submittedCount = 0;
        let correctionRequestedCount = 0;
        let approvedCount = 0;

        const subjectProgressItems: any[] = [];

        let totalEnteredMarks = 0;
        for (const subj of subjectsToInspect) {
          const resolution = teacherResolutions[subj];
          const isUnassigned = resolution?.status === 'UNASSIGNED';
          if (isUnassigned) unassignedCount++;

          const enteredUids = resultsBySubject[subj] || new Set();
          const enteredCount = enteredUids.size;
          totalEnteredMarks += enteredCount;
          const progressPercent = eligibleCount > 0 ? Math.min(100, Math.round((enteredCount / eligibleCount) * 100)) : 0;
          const lastSaved = ex.subjectStatus?.[subj]?.lastSavedAt || lastSavedBySubject[subj] || null;

          // Derive workflow status
          let subjStatus: string = 'NOT_STARTED';
          const correction = ex.correctionsRequested?.[subj];
          const explicitStatus = ex.subjectStatus?.[subj]?.status;

          if (isUnassigned) {
            subjStatus = 'UNASSIGNED';
          } else if (correction && !correction.resolved) {
            subjStatus = 'CORRECTION_REQUESTED';
            correctionRequestedCount++;
          } else if (explicitStatus === 'APPROVED') {
            subjStatus = 'APPROVED';
            approvedCount++;
          } else if (explicitStatus === 'SUBMITTED') {
            subjStatus = 'SUBMITTED';
            submittedCount++;
          } else if (eligibleCount > 0 && enteredCount >= eligibleCount) {
            subjStatus = 'MARKS_COMPLETE';
            marksCompleteCount++;
          } else if (enteredCount > 0) {
            subjStatus = 'PARTIALLY_FILLED';
            partiallyFilledCount++;
          } else {
            subjStatus = 'NOT_STARTED';
            notStartedCount++;
          }

          const assignedTeacherName = resolution?.status === 'ASSIGNED' ? resolution.teacherName : 'Unassigned';

          subjectProgressItems.push({
            subject: subj,
            subjectKey: subj,
            subjectName: subj,
            assignedTeacher: resolution?.status === 'ASSIGNED' ? resolution.teacherName : 'UNASSIGNED',
            assignedTeacherName,
            isUnassigned,
            eligibleStudentsCount: eligibleCount,
            enteredStudentsCount: enteredCount,
            progressPercentage: progressPercent,
            completionPercent: progressPercent,
            status: subjStatus,
            workflowStatus: subjStatus,
            lastSavedAt: lastSaved
          });
        }

        const totalSlots = eligibleCount * subjectsToInspect.length;
        const overallPercent = totalSlots > 0 ? Math.min(100, Math.round((totalEnteredMarks / totalSlots) * 100)) : 0;
        const isPub = Boolean(ex.published === true || ex.status === 'PUBLISHED');
        const parentStatus = isPub ? 'PUBLISHED' : (ex.status || 'DRAFT');
        const resolvedExamName = String(ex.name || ex.type || ex.terminalExamType || ex.testDisplayName || exId).trim();

        monitoredExams.push({
          id: exId,
          examId: exId,
          name: resolvedExamName,
          examName: resolvedExamName,
          examType: String(ex.type || resolvedExamName).trim(),
          academicYear: exYear,
          category: ex.category || 'TERMINAL',
          terminalExamType: ex.terminalExamType || null,
          testDisplayName: ex.testDisplayName || null,
          class: exCls,
          section: exSec,
          status: parentStatus,
          published: isPub,
          publishedAt: ex.publishedAt || null,
          createdAt: ex.createdAt || null,
          updatedAt: ex.updatedAt || null,
          subjectCount: subjectsToInspect.length,
          eligibleStudentsCount: eligibleCount,
          totalEligibleStudents: eligibleCount,
          totalEnteredMarks,
          totalSlots,
          overallPercent,
          progressSummary: {
            totalConfiguredSubjects: subjectsToInspect.length,
            unassignedSubjectsCount: unassignedCount,
            notStartedCount,
            partiallyFilledCount,
            marksCompleteCount,
            submittedCount,
            correctionRequestedCount,
            approvedCount
          },
          subjectProgress: subjectProgressItems,
          subjects: subjectProgressItems
        });
      }

      // Sort exams descending by createdAt / id
      monitoredExams.sort((a, b) => {
        const tA = a.createdAt || '';
        const tB = b.createdAt || '';
        if (tA && tB) return tB.localeCompare(tA);
        return b.id.localeCompare(a.id);
      });

      return res.json({
        success: true,
        totalExaminations: monitoredExams.length,
        examinations: monitoredExams
      });
    } catch (err: any) {
      if (err?.code === 7 || err?.message?.includes('PERMISSION_DENIED') || err?.message?.includes('Missing or insufficient permissions')) {
        console.warn(`[SECURITY] Progress monitoring denied by Firestore IAM for project ${firebaseConfig.projectId}. Service account requires Cloud Datastore User role.`);
        return res.status(403).json({ error: 'Permission denied accessing Firestore database. Service account IAM role grant required.' });
      }
      console.error('[SECURITY] Error in /api/exams/progress-monitoring:', err);
      return res.status(500).json({ error: 'Internal server error while retrieving progress monitoring: ' + err.message });
    }
  });

  // Delete Draft / Unpublished Initialized Examination (Primary Admin ONLY; Published Exams Blocked)
  app.post('/api/exams/delete-draft', rateLimiter(20, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      if (adminUser.adminTier !== 'primary') {
        return res.status(403).json({
          error: 'Forbidden: Only Primary Admin (1° Admin) can delete initialized draft examinations.'
        });
      }

      const { examId, reason } = req.body || {};
      const cleanExamId = String(examId || '').trim();
      if (!cleanExamId) {
        return res.status(400).json({ error: 'Missing required parameter: examId.' });
      }

      const db = getAdminDb();
      const examRef = db.collection('exams').doc(cleanExamId);
      const examSnap = await examRef.get();
      if (!examSnap.exists) {
        return res.status(404).json({ error: 'Examination draft not found.' });
      }

      const examData = examSnap.data() || {};
      if (examData.published === true || String(examData.status || '').toUpperCase() === 'PUBLISHED') {
        return res.status(409).json({
          error: 'Published examinations cannot be deleted as drafts. Unpublish first or use Manage Results.'
        });
      }

      // Collect unpublished draft result rows and concurrency version docs tied to this examId
      const [resultsSnap, versionsSnap] = await Promise.all([
        db.collection('results').where('examId', '==', cleanExamId).get(),
        db.collection('student_subject_versions').where('examId', '==', cleanExamId).get()
      ]);

      const refsToDelete: FirebaseFirestore.DocumentReference[] = [];
      let publishedResultConflict = false;
      resultsSnap.forEach((docSnap) => {
        const rd = docSnap.data() || {};
        if (rd.published === true) {
          publishedResultConflict = true;
          return;
        }
        refsToDelete.push(docSnap.ref);
      });

      if (publishedResultConflict) {
        return res.status(409).json({
          error: 'Cannot delete draft: one or more result records for this exam are already marked published.'
        });
      }

      versionsSnap.forEach((docSnap) => {
        refsToDelete.push(docSnap.ref);
      });
      refsToDelete.push(examRef);

      const BATCH_LIMIT = 400;
      for (let i = 0; i < refsToDelete.length; i += BATCH_LIMIT) {
        const batch = db.batch();
        const chunk = refsToDelete.slice(i, i + BATCH_LIMIT);
        chunk.forEach((ref) => batch.delete(ref));
        await batch.commit();
      }

      const cleanReason = String(reason || '').trim() || 'Primary Admin cleaned up unpublished draft examination.';
      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.userData?.name || 'Primary Admin',
        actorRole: 'admin',
        adminTier: adminUser.adminTier,
        targetUid: cleanExamId,
        action: 'EXAM_DRAFT_DELETED',
        result: 'SUCCESS',
        reason: `${cleanReason} (Exam: ${examData.name || cleanExamId}, Class ${examData.class || '-'}-${examData.section || 'A'}, Year ${examData.academicYear || '-'}, removed ${resultsSnap.size} draft mark rows)`
      });

      return res.json({
        success: true,
        examId: cleanExamId,
        deletedDraftResultRows: resultsSnap.size,
        deletedVersionRows: versionsSnap.size,
        message: `Draft examination "${examData.name || cleanExamId}" deleted cleanly.`
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/exams/delete-draft:', err);
      return res.status(500).json({ error: 'Failed to delete draft examination: ' + err.message });
    }
  });

  // Trusted Result Save Endpoint
  app.post('/api/results/save-marks', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res);
      if (!authUser) return;

      const {
        operationId,
        examId,
        examType: rawExamType,
        examInstanceId: rawExamInstanceId,
        category: rawExamCategory,
        selectedClass,
        selectedSection,
        selectedAcademicYear,
        subjectToSave,
        subjectKey,
        customSubjectId,
        correctionReason,
        students,
        expectedVersion,
        forceOverwrite,
        forceOverwriteConfirmed,
        workflowMode: rawWorkflowMode,
        totalEligibleCount
      } = req.body;

      if (!operationId || typeof operationId !== 'string' || !operationId.trim()) {
        return res.status(400).json({ error: 'Missing required operationId parameter for idempotency.' });
      }
      if (!examId || !selectedClass || !subjectToSave || !Array.isArray(students) || students.length === 0) {
        return res.status(400).json({ error: 'Missing required parameters (examId, selectedClass, subjectToSave, students array).' });
      }
      if (!isValidSchoolClass(String(selectedClass))) {
        return res.status(400).json({
          error: `Unsupported class "${selectedClass}". Shikshantar Academy supports Play Group (PG) through Grade 10 only.`
        });
      }
      if (students.length > 100) {
        return res.status(400).json({ error: 'Payload exceeds maximum allowed limit of 100 students per transaction.' });
      }

      const requestedWorkflowMode: 'STANDALONE' | 'CONNECTED' | null =
        rawWorkflowMode === 'STANDALONE' || rawWorkflowMode === 'CONNECTED' ? rawWorkflowMode : null;

      // Enforce Owner Policy #4: Force Overwrite requires explicit confirmation + audit reason
      if (forceOverwrite === true) {
        const cleanOverwriteReason = String(correctionReason || '').trim();
        if (forceOverwriteConfirmed !== true || cleanOverwriteReason.length < 5) {
          return res.status(400).json({
            error: 'Force overwrite requires explicit confirmation (forceOverwriteConfirmed: true) and a clear audit reason (minimum 5 characters).'
          });
        }
      }

      // Check duplicate student UIDs
      const studentUids = students.map((s: any) => s.studentUid || s.uid).filter(Boolean);
      if (studentUids.length !== students.length || new Set(studentUids).size !== studentUids.length) {
        return res.status(400).json({ error: 'Duplicate or missing student UIDs in save request payload.' });
      }

      // Calculate SHA-256 fingerprint for idempotency validation
      const normClass = String(selectedClass).replace(/^Class\s+/i, '').trim().toLowerCase();
      const normSec = String(selectedSection || 'All').trim().toLowerCase();
      const normYr = String(selectedAcademicYear || '').trim();
      const normSubj = String(subjectToSave).trim().toLowerCase();
      const normKey = String(subjectKey || subjectToSave.replace(/[^a-zA-Z0-9_.-]/g, '')).toLowerCase();

      const normalizedStudents = students.map((s: any) => {
        const uid = s.studentUid || s.uid;
        const th = s.subjectMarksTH?.[subjectToSave];
        const pr = s.subjectMarksPR?.[subjectToSave];
        const isThAbs = Boolean(s.subjectAbsentsTH?.[subjectToSave]);
        const isPrAbs = Boolean(s.subjectAbsentsPR?.[subjectToSave]);
        return {
          uid,
          th: th !== undefined && th !== '' && th !== null ? String(th).trim() : null,
          pr: pr !== undefined && pr !== '' && pr !== null ? String(pr).trim() : null,
          isThAbs,
          isPrAbs
        };
      }).sort((a: any, b: any) => a.uid.localeCompare(b.uid));

      const canonicalPayload = {
        actorUid: authUser.uid,
        examId,
        workflowMode: requestedWorkflowMode,
        class: normClass,
        section: normSec,
        academicYear: normYr,
        subjectToSave: normSubj,
        subjectKey: normKey,
        customSubjectId: customSubjectId || null,
        reason: String(correctionReason || '').trim(),
        students: normalizedStudents
      };

      // Authoritative Role & 4D Class/Subject Teacher Authorization Check (MUST run before any DB/version reads!)
      const callerData = authUser.userData;
      const callerRole = authUser.role;

      if (callerRole !== 'admin' && callerRole !== 'teacher') {
        return res.status(403).json({ error: 'Forbidden: Only Administrators and authorized Teachers can save marks.' });
      }

      const rawNormClass = normalizeClass(String(selectedClass)).trim();
      const rawNormSection = (selectedSection || 'All').trim();
      const cleanCanonicalSection = getCanonicalSection(selectedSection);
      const rawNormYear = parseAndValidateAcademicYear(selectedAcademicYear || '') || String(selectedAcademicYear || '').trim();

      if (rawNormYear) {
        const yearPolicy = await resolveAcademicYearPolicy(getAdminDb(), rawNormYear);
        if (!yearPolicy.canMutate) {
          return res.status(403).json({
            error: yearPolicy.blockReason || `Academic Year ${rawNormYear} BS is not active.`,
            code: 'ACADEMIC_YEAR_NOT_ACTIVE',
            currentAcademicYear: yearPolicy.currentAcademicYear,
            currentAcademicYearTitle: yearPolicy.currentAcademicYearTitle
          });
        }
      }

      if (callerRole !== 'admin') {
        const isClassTeacher = isStrictClassTeacherAuthorized(callerData, rawNormClass, cleanCanonicalSection, rawNormYear);
        const isSubjectTeacher =
          isStrictSubjectTeacherAuthorized(callerData, rawNormClass, cleanCanonicalSection, rawNormYear, subjectToSave) ||
          isStrictSubjectTeacherAuthorized(callerData, rawNormClass, cleanCanonicalSection, rawNormYear, subjectKey || normKey);

        if (!isClassTeacher && !isSubjectTeacher) {
          return res.status(403).json({ error: 'Forbidden: You are not authorized to save marks for this class, section, academic year, and subject.' });
        }
      }

      const currentFingerprint = crypto.createHash('sha256').update(JSON.stringify(canonicalPayload)).digest('hex');

      const db = getAdminDb();

      const txnResult: any = await db.runTransaction(async (transaction) => {
        // ============================================================
        // READ PHASE — ALL transaction.get() CALLS MUST OCCUR HERE
        // ============================================================

        // Read 1: Idempotency Record
        const opRef = db.collection('processed_operations').doc(operationId);
        const opSnap = await transaction.get(opRef);

        if (opSnap.exists) {
          const opData = opSnap.data() || {};
          if (opData.actorUid !== authUser.uid) {
            return { statusCode: 403, error: 'Forbidden: Operation ID is owned by another authenticated actor.' };
          }
          if (opData.requestFingerprint !== currentFingerprint) {
            return { statusCode: 409, error: 'Conflict: Operation ID was previously committed with a different request payload.' };
          }
          return {
            statusCode: 200,
            data: {
              success: true,
              savedCount: opData.savedCount,
              examStatus: opData.examStatus,
              subjectWorkflowStatus: opData.subjectWorkflowStatus || 'PARTIALLY_FILLED',
              updatedVersions: opData.updatedVersions || {},
              idempotentReplay: true
            }
          };
        }

        // Read 1.5: Record-Level Student-Subject Versions for Optimistic Concurrency Control
        const recordConflicts: any[] = [];
        const recordVersionMap = new Map<string, { ref: FirebaseFirestore.DocumentReference; currentVersion: number }>();

        for (const std of students) {
          const studentUid = std.studentUid || std.uid;
          const canonicalTuple = JSON.stringify([examId, studentUid, normKey]);
          const versionDocKey = crypto.createHash('sha256').update(canonicalTuple).digest('hex');
          const verRef = db.collection('student_subject_versions').doc(versionDocKey);
          const verSnap = await transaction.get(verRef);

          let currentVersion = 0;
          if (verSnap.exists) {
            currentVersion = verSnap.data()?.version || 0;
          } else {
            const subDocId = `${examId}_${studentUid}_${subjectKey || normKey}`;
            const secureRef = db.collection('results_secure').doc(studentUid).collection('records').doc(subDocId);
            const secureSnap = await transaction.get(secureRef);
            const hasExistingMarks = secureSnap.exists && (secureSnap.data()?.marks !== undefined || secureSnap.data()?.thMarks !== undefined);
            currentVersion = hasExistingMarks ? 1 : 0;
          }

          recordVersionMap.set(studentUid, { ref: verRef, currentVersion });

          const clientExpectedVersion = std.expectedVersion !== undefined ? Number(std.expectedVersion) : (expectedVersion !== undefined ? Number(expectedVersion) : currentVersion);
          const isInitialVersionBootstrap = !verSnap.exists && (clientExpectedVersion === 0 || clientExpectedVersion === 1);

          if (!forceOverwrite && !isInitialVersionBootstrap && clientExpectedVersion !== currentVersion && currentVersion > 0) {
            recordConflicts.push({
              studentUid,
              serverVersion: currentVersion,
              clientVersion: clientExpectedVersion
            });
          }
        }

        if (recordConflicts.length > 0) {
          return {
            statusCode: 409,
            error: `Conflict: Marks for one or more students in ${subjectToSave} have been modified by another user.`,
            conflicts: recordConflicts
          };
        }

        // Read 3: Parent Exam (Auto-create deferred to WRITE phase — NEVER write during read phase!)
        let examRef = db.collection('exams').doc(examId);
        let examSnap = await transaction.get(examRef);

        if (!examSnap.exists && examId.startsWith('FINAL_TERMINAL_')) {
          const legacyFinalId = examId.replace(/^FINAL_TERMINAL_/, 'FINAL_');
          const legacySnap = await transaction.get(db.collection('exams').doc(legacyFinalId));
          if (legacySnap.exists) {
            examRef = db.collection('exams').doc(legacyFinalId);
            examSnap = legacySnap;
          }
        }

        let currentExamStatus = 'DRAFT';
        let examData: any = examSnap.exists ? (examSnap.data() || {}) : null;
        let autoExamDataToCreate: any = null;

        if (!examSnap.exists) {
          // Connected workflow requires explicit initialization via SharedExamSetup; Standalone may auto-create its draft
          if (requestedWorkflowMode === 'CONNECTED') {
            return {
              statusCode: 404,
              error: 'Connected examination has not been initialized yet. Please initialize it through Examination Management (SharedExamSetup) first.'
            };
          }

          const isTestExam =
            String(rawExamCategory || '').toUpperCase() === 'TEST' ||
            examId.toUpperCase().startsWith('TEST_');

          if (!isTestExam) {
            // Check four-terminal publication lock before auto-initialization (TEST exams are exempt)
            let publishedTerminalsCount = 0;
            for (const t of CANONICAL_TERMINAL_EXAMS) {
              const tId = buildCanonicalExamId(t.id, rawNormClass, cleanCanonicalSection, rawNormYear, { category: 'TERMINAL' });
              let tDocSnap = await transaction.get(db.collection('exams').doc(tId));
              if (!tDocSnap.exists && t.id === 'FINAL_TERMINAL') {
                const legacyTId = `FINAL_${rawNormClass}_${cleanCanonicalSection}_${rawNormYear}`;
                const legSnap = await transaction.get(db.collection('exams').doc(legacyTId));
                if (legSnap.exists) tDocSnap = legSnap;
              }
              if (tDocSnap.exists) {
                const td = tDocSnap.data() || {};
                if (td.published === true || td.status === 'PUBLISHED') {
                  publishedTerminalsCount++;
                }
              }
            }
            if (publishedTerminalsCount >= 4) {
              return {
                statusCode: 409,
                error: `All four Terminal examinations have already been published for Class ${rawNormClass} Section ${cleanCanonicalSection} in Academic Year ${rawNormYear}. Cannot create or update examination.`
              };
            }
          }

          const normTermType = isTestExam ? null : (normalizeTerminalExamType(examId) || 'FIRST_TERMINAL');
          const cleanDisplayExamType = String(rawExamType || '').trim();
          const displayTitle = isTestExam
            ? (cleanDisplayExamType || examId.replace(/^TEST_/i, '').replace(/_/g, ' '))
            : (CANONICAL_TERMINAL_EXAMS.find(t => t.id === normTermType)?.name || 'Terminal Examination');

          autoExamDataToCreate = {
            id: examId,
            examId,
            examInstanceId: isTestExam ? (String(rawExamInstanceId || '').trim() || examId) : null,
            workflowMode: requestedWorkflowMode || 'STANDALONE',
            name: displayTitle,
            examType: displayTitle,
            type: normTermType || 'TEST',
            terminalExamType: normTermType,
            category: isTestExam ? 'TEST' : 'TERMINAL',
            class: rawNormClass,
            canonicalClassId: rawNormClass,
            section: cleanCanonicalSection,
            canonicalSectionId: cleanCanonicalSection,
            academicYear: rawNormYear,
            canonicalAcademicYearId: rawNormYear,
            published: false,
            status: 'DRAFT',
            createdAt: new Date().toISOString(),
            createdByUid: authUser.uid,
            subjectStatus: {}
          };
          currentExamStatus = 'DRAFT';
        } else {
          examData = examSnap.data() || {};
          if (examData.published === true || examData.status === 'PUBLISHED') {
            return { statusCode: 400, error: 'Cannot update published exam. Published results are immutable.' };
          }
          if (examData.status === 'APPROVED' && callerRole !== 'admin') {
            return { statusCode: 403, error: 'Cannot modify marks after examination has been approved by Admin.' };
          }
          // Enforce strict workflow mode isolation (Standalone vs Connected cannot be silently mixed)
          if (examData.workflowMode && requestedWorkflowMode && examData.workflowMode !== requestedWorkflowMode) {
            return {
              statusCode: 409,
              error: `Workflow Mode Conflict: This examination is configured for ${examData.workflowMode} mode and cannot be overwritten from ${requestedWorkflowMode} mode.`
            };
          }
          const existingSubjStatus = examData?.subjectStatus?.[subjectToSave]?.status;
          if (existingSubjStatus === 'APPROVED' && callerRole !== 'admin') {
            return {
              statusCode: 403,
              error: `Subject "${subjectToSave}" has already been approved by Admin. Request Admin correction before editing.`
            };
          }
          currentExamStatus = examData.status || 'DRAFT';
        }

        // Read 4: Custom Subject & Configuration Authority
        let customSubDoc: any = null;
        if (customSubjectId) {
          const csubRef = db.collection('custom_subjects').doc(customSubjectId);
          const csubSnap = await transaction.get(csubRef);
          if (!csubSnap.exists || csubSnap.data()?.status !== 'ACTIVE') {
            return { statusCode: 400, error: 'Custom subject is invalid, not found, or inactive.' };
          }
          customSubDoc = csubSnap.data() || {};
        }

        // Read 5: Existing Student Result Documents
        const existingDocMap = new Map<string, any>();
        for (const std of students) {
          const studentUid = std.studentUid || std.uid;
          const subDocId = `${examId}_${studentUid}_${subjectKey || subjectToSave.replace(/\s+/g, '')}`;
          const secureRef = db.collection('results_secure').doc(studentUid).collection('records').doc(subDocId);
          const secureSnap = await transaction.get(secureRef);
          if (secureSnap.exists) {
            existingDocMap.set(studentUid, secureSnap.data());
          }
        }

        // ============================================================
        // IN-MEMORY RESOLUTION & CANONICAL NEPAL CDC VALIDATION PHASE
        // ============================================================
        let configuredSubjectItem: any = null;
        if (examData && Array.isArray(examData.subjectConfigs)) {
          configuredSubjectItem = examData.subjectConfigs.find((sc: any) => {
            const scName = String(sc?.subjectName || '').trim().toLowerCase();
            const scKey = String(sc?.subjectKey || '').trim().toLowerCase();
            return scName === normSubj || scKey === normKey || scKey === normSubj;
          });
        }

        let historicalSnapshot: { thFull: number; prFull: number; thPass: number; prPass: number; hasTh: boolean; hasPr: boolean } | null = null;
        for (const existingDoc of existingDocMap.values()) {
          if (existingDoc && typeof existingDoc.thFull === 'number' && typeof existingDoc.prFull === 'number') {
            historicalSnapshot = {
              thFull: existingDoc.thFull,
              prFull: existingDoc.prFull,
              hasTh: existingDoc.thFull > 0,
              hasPr: existingDoc.prFull > 0,
              thPass: typeof existingDoc.thPass === 'number' ? existingDoc.thPass : computeMinPassMarks(existingDoc.thFull),
              prPass: typeof existingDoc.prPass === 'number' ? existingDoc.prPass : computeMinPassMarks(existingDoc.prFull)
            };
            break;
          }
        }

        let thFull = 75;
        let prFull = 25;
        let thPass = computeMinPassMarks(75);
        let prPass = computeMinPassMarks(25);
        let hasTh = true;
        let hasPr = true;

        if (configuredSubjectItem) {
          hasTh = configuredSubjectItem.hasTh !== false && Number(configuredSubjectItem.thFullMarks ?? configuredSubjectItem.theoryFullMarks ?? 75) > 0;
          hasPr = configuredSubjectItem.hasPr === true && Number(configuredSubjectItem.prFullMarks ?? configuredSubjectItem.practicalFullMarks ?? 0) > 0;
          thFull = hasTh ? Number(configuredSubjectItem.thFullMarks ?? configuredSubjectItem.theoryFullMarks ?? 75) : 0;
          prFull = hasPr ? Number(configuredSubjectItem.prFullMarks ?? configuredSubjectItem.practicalFullMarks ?? 25) : 0;
          thPass = hasTh ? Number(configuredSubjectItem.thPassMarks ?? configuredSubjectItem.theoryPassMarks ?? computeMinPassMarks(thFull)) : 0;
          prPass = hasPr ? Number(configuredSubjectItem.prPassMarks ?? configuredSubjectItem.practicalPassMarks ?? computeMinPassMarks(prFull)) : 0;
        } else if (historicalSnapshot) {
          hasTh = historicalSnapshot.hasTh;
          hasPr = historicalSnapshot.hasPr;
          thFull = historicalSnapshot.thFull;
          prFull = historicalSnapshot.prFull;
          thPass = historicalSnapshot.thPass;
          prPass = historicalSnapshot.prPass;
        } else if (customSubDoc) {
          const customNameNorm = String(customSubDoc.name || '').trim().toLowerCase();
          const customNormName = String(customSubDoc.normalizedName || '').trim().toLowerCase();
          if (customNameNorm !== normSubj && customNormName !== normSubj && customSubDoc.id !== customSubjectId) {
            return { statusCode: 400, error: 'Subject identity mismatch: Given subject does not match custom subject definition.' };
          }
          const targetClassNorm = String(customSubDoc.targetClass || 'All').replace(/^Class\s+/i, '').trim().toLowerCase();
          if (targetClassNorm !== 'all' && targetClassNorm !== rawNormClass.toLowerCase()) {
            return { statusCode: 400, error: `Custom subject "${customSubDoc.name}" is not applicable to Class ${rawNormClass}.` };
          }
          hasTh = customSubDoc.hasTh !== false && (typeof customSubDoc.thFullMarks === 'number' ? customSubDoc.thFullMarks > 0 : true);
          hasPr = customSubDoc.hasPr === true && typeof customSubDoc.prFullMarks === 'number' && customSubDoc.prFullMarks > 0;
          thFull = hasTh ? (typeof customSubDoc.thFullMarks === 'number' ? customSubDoc.thFullMarks : 75) : 0;
          prFull = hasPr ? (typeof customSubDoc.prFullMarks === 'number' ? customSubDoc.prFullMarks : 25) : 0;
          thPass = hasTh ? (typeof customSubDoc.thPassMarks === 'number' ? customSubDoc.thPassMarks : computeMinPassMarks(thFull)) : 0;
          prPass = hasPr ? (typeof customSubDoc.prPassMarks === 'number' ? customSubDoc.prPassMarks : computeMinPassMarks(prFull)) : 0;
        } else {
          // Standard Curriculum Subject Verification (Play Group – Grade 10 only)
          const CLASS_CURRICULUM: Record<string, string[]> = {
            'play group': ['English', 'Nepali', 'Mathematics', 'Drawing', 'Rhymes'],
            'pg': ['English', 'Nepali', 'Mathematics', 'Drawing', 'Rhymes'],
            'nursery': ['English', 'Nepali', 'Mathematics', 'Drawing', 'Rhymes'],
            'lkg': ['English', 'Nepali', 'Mathematics', 'Drawing', 'Rhymes'],
            'ukg': ['English', 'Nepali', 'Mathematics', 'Drawing', 'Rhymes'],
            '1': ['English', 'Nepali', 'Mathematics', 'Science', 'Social Studies', 'Computer', 'GK'],
            '2': ['English', 'Nepali', 'Mathematics', 'Science', 'Social Studies', 'Computer', 'GK'],
            '3': ['English', 'Nepali', 'Mathematics', 'Science', 'Social Studies', 'Computer', 'GK'],
            '4': ['English', 'Nepali', 'Mathematics', 'Science', 'Social Studies', 'Computer', 'GK', 'Moral Science'],
            '5': ['English', 'Nepali', 'Mathematics', 'Science', 'Social Studies', 'Computer', 'GK', 'Moral Science'],
            '6': ['English', 'Nepali', 'Mathematics', 'Science', 'Social Studies', 'Computer', 'GK', 'Moral Science', 'Opt. Math'],
            '7': ['English', 'Nepali', 'Mathematics', 'Science', 'Social Studies', 'Computer', 'GK', 'Moral Science', 'Opt. Math'],
            '8': ['English', 'Nepali', 'Mathematics', 'Science', 'Social Studies', 'Computer', 'GK', 'Moral Science', 'Opt. Math', 'HPE'],
            '9': ['English', 'Nepali', 'Mathematics', 'Science', 'Social Studies', 'Opt. Math', 'Computer', 'HPE'],
            '10': ['English', 'Nepali', 'Mathematics', 'Science', 'Social Studies', 'Opt. Math', 'Computer', 'HPE']
          };

          const CANONICAL_KEYS: Record<string, string> = {
            'mathematics': 'Mathematics',
            'math': 'Mathematics',
            'science': 'Science',
            'english': 'English',
            'nepali': 'Nepali',
            'social studies': 'SocialStudies',
            'social': 'SocialStudies',
            'computer': 'Computer',
            'hpe': 'HPE',
            'opt. math': 'Opt.Math',
            'opt math': 'Opt.Math',
            'opt.math': 'Opt.Math',
            'opt ii': 'Computer',
            'moral science': 'MoralScience',
            'gk': 'GK',
            'general knowledge': 'GK',
            'drawing': 'Drawing',
            'rhymes': 'Rhymes'
          };

          const validSubjects = CLASS_CURRICULUM[rawNormClass.toLowerCase()];
          if (!validSubjects) {
            return { statusCode: 400, error: `Unresolved or invalid curriculum configuration for class "${rawNormClass}". Only Play Group through Grade 10 are permitted.` };
          }
          const canonKey = CANONICAL_KEYS[normSubj];
          const isMatch = validSubjects.some(s =>
            s.toLowerCase() === normSubj || (canonKey && CANONICAL_KEYS[s.toLowerCase()] === canonKey)
          );
          if (!isMatch) {
            return { statusCode: 400, error: `Subject "${subjectToSave}" is not in the authoritative curriculum for Class ${rawNormClass}.` };
          }
          // Default 75/25 with exact 35% Nepal CDC pass marks (26.25 & 8.75)
          hasTh = true;
          hasPr = true;
          thFull = 75;
          prFull = 25;
          thPass = computeMinPassMarks(75);
          prPass = computeMinPassMarks(25);
        }

        let requiresCorrectionReason = false;
        const studentWritePayloads: any[] = [];
        const auditLogPayloads: any[] = [];
        let savedCount = 0;
        let completeStudentsInBatch = 0;

        for (const std of students) {
          const studentUid = std.studentUid || std.uid;
          const thMark = std.subjectMarksTH?.[subjectToSave];
          const prMark = std.subjectMarksPR?.[subjectToSave];
          const isThAbs = Boolean(std.subjectAbsentsTH?.[subjectToSave]);
          const isPrAbs = Boolean(std.subjectAbsentsPR?.[subjectToSave]);

          // Canonical 5-state validation shared identically with Frontend
          const thVal = validateMarkValue(thMark, thFull, isThAbs, hasTh);
          if (!thVal.valid) {
            return { statusCode: 400, error: `Student ${studentUid} (${subjectToSave} Theory): ${thVal.error}` };
          }
          const prVal = validateMarkValue(prMark, prFull, isPrAbs, hasPr);
          if (!prVal.valid) {
            return { statusCode: 400, error: `Student ${studentUid} (${subjectToSave} Practical): ${prVal.error}` };
          }

          const subDocId = `${examId}_${studentUid}_${subjectKey || subjectToSave.replace(/\s+/g, '')}`;
          const existingRecord = existingDocMap.get(studentUid);
          const hasExistingRecord = Boolean(existingRecord && (existingRecord.marks !== undefined || existingRecord.thMarks !== undefined));

          const thEntered = !hasTh || thVal.kind === 'NUMBER' || thVal.kind === 'AB';
          const prEntered = !hasPr || prVal.kind === 'NUMBER' || prVal.kind === 'AB';
          if (thEntered && prEntered) {
            completeStudentsInBatch++;
          }

          // Preserve missing marks distinct from zero: if both are missing and no existing record, skip write
          if (thVal.kind === 'MISSING' && (prVal.kind === 'MISSING' || prVal.kind === 'NOT_APPLICABLE') && !hasExistingRecord) {
            continue;
          }

          const numTh: number | 'AB' | null = thVal.value;
          const numPr: number | 'AB' | null = hasPr ? prVal.value : null;

          // Authoritative Nepal CDC subject grade calculation
          const graded = calculateSubjectResult(
            subjectKey || subjectToSave.replace(/\s+/g, ''),
            subjectToSave,
            {
              theoryMarks: numTh,
              practicalMarks: numPr,
              isAbsentTheory: numTh === 'AB',
              isAbsentPractical: numPr === 'AB'
            },
            {
              hasTh,
              hasPr,
              thFullMarks: thFull,
              thPassMarks: thPass,
              prFullMarks: prFull,
              prPassMarks: prPass
            }
          );

          const obtainedTotal: number | 'AB' | null =
            graded.isIncomplete
              ? null
              : (numTh === 'AB' && (!hasPr || numPr === 'AB') ? 'AB' : graded.totalObtainedMarks);

          let isCorrection = false;
          if (hasExistingRecord) {
            const prevTh = existingRecord.thMarks ?? null;
            const prevPr = existingRecord.prMarks ?? null;
            const prevTotal = existingRecord.marks ?? null;

            if (prevTh !== numTh || prevPr !== numPr || prevTotal !== obtainedTotal) {
              isCorrection = true;
              requiresCorrectionReason = true;
            }
          }

          const resultPayload = {
            studentUid,
            studentId: std.studentId || std.permanentStudentId || '',
            permanentStudentId: std.permanentStudentId || std.studentId || '',
            studentEmis: std.studentEmis || '',
            examId,
            workflowMode: examData?.workflowMode || requestedWorkflowMode || 'STANDALONE',
            subject: subjectToSave,
            subjectKey: subjectKey || subjectToSave.replace(/\s+/g, ''),
            customSubjectId: customSubjectId || null,
            marks: obtainedTotal,
            fullMarks: thFull + prFull,
            thMarks: numTh,
            prMarks: numPr,
            hasTh,
            hasPr,
            thFull,
            prFull,
            thPass,
            prPass,
            theoryGrade: graded.theoryGrade,
            practicalGrade: graded.practicalGrade,
            subjectGrade: graded.subjectGrade,
            subjectGradePoint: graded.subjectGradePoint,
            isNg: graded.isNg,
            isIncomplete: graded.isIncomplete,
            failureReasons: graded.failureReasons,
            class: rawNormClass,
            section: cleanCanonicalSection,
            academicYear: rawNormYear,
            rollNo: std.rollNo || '',
            published: false,
            updatedAt: new Date().toISOString()
          };

          studentWritePayloads.push({
            studentUid,
            subDocId,
            resultPayload,
            studentName: std.studentName || ''
          });

          const actionType = forceOverwrite ? 'FORCE_OVERWRITE' : (isCorrection ? 'MARK_CORRECTION' : 'MARK_ENTRY');
          const now = new Date();
          const auditDocId = `AUDIT_${operationId}_${studentUid}_${subjectKey || subjectToSave.replace(/\s+/g, '')}`;

          const prevThStr = existingRecord ? (existingRecord.thMarks !== undefined && existingRecord.thMarks !== null ? String(existingRecord.thMarks) : 'MISSING') : 'N/A';
          const prevPrStr = existingRecord ? (existingRecord.prMarks !== undefined && existingRecord.prMarks !== null ? String(existingRecord.prMarks) : (hasPr ? 'MISSING' : 'N/A')) : 'N/A';
          const prevTotStr = existingRecord ? (existingRecord.marks !== undefined && existingRecord.marks !== null ? String(existingRecord.marks) : 'MISSING') : 'N/A';
          const prevSummary = existingRecord ? `TH: ${prevThStr}, PR: ${prevPrStr} (Total: ${prevTotStr})` : 'N/A';
          const newSummary = `TH: ${numTh ?? 'MISSING'}, PR: ${hasPr ? (numPr ?? 'MISSING') : 'N/A'} (Total: ${obtainedTotal ?? 'MISSING'}, Grade: ${graded.subjectGrade})`;

          const actorName = callerData.fullName || callerData.name || authUser.email || 'Teacher';

          const auditPayload = {
            id: auditDocId,
            auditLogId: auditDocId,
            operationId,
            actionType,
            action: actionType,
            category: 'academic',
            targetType: 'result',
            targetId: subDocId,
            studentUid,
            studentId: std.studentId || std.permanentStudentId || '',
            studentName: std.studentName || 'Student',
            studentClass: rawNormClass,
            examId,
            subject: subjectToSave,
            subjectKey: subjectKey || subjectToSave.replace(/\s+/g, ''),
            class: rawNormClass,
            section: cleanCanonicalSection,
            academicYear: rawNormYear,
            beforeState: existingRecord ? { thMarks: existingRecord.thMarks ?? null, prMarks: existingRecord.prMarks ?? null, total: existingRecord.marks ?? null } : null,
            afterState: { thMarks: numTh, prMarks: numPr, total: obtainedTotal, subjectGrade: graded.subjectGrade },
            previousValue: prevSummary,
            newValue: newSummary,
            previousAbsentStatus: { th: existingRecord?.thMarks === 'AB', pr: existingRecord?.prMarks === 'AB' },
            newAbsentStatus: { th: numTh === 'AB', pr: numPr === 'AB' },
            reason: (correctionReason || (isCorrection ? '' : 'Initial Mark Entry')).trim(),
            actorUid: authUser.uid,
            adminUid: authUser.uid,
            actorName,
            adminName: actorName,
            actorRole: callerRole,
            adminEmail: authUser.email || '',
            timestamp: FieldValue.serverTimestamp(),
            timestampStr: now.toISOString(),
            date: now.toISOString().split('T')[0]
          };

          auditLogPayloads.push({ auditDocId, auditPayload });
          savedCount++;
        }

        const isAdmin = String(callerRole) === 'admin' || String(callerRole) === 'super_admin' || String(callerRole) === 'superadmin' || callerData.admin === true || (authUser as any).admin === true;
        let effectiveReason = (correctionReason || '').trim();
        if (requiresCorrectionReason && (!effectiveReason || effectiveReason.length < 5)) {
          effectiveReason = isAdmin ? 'Administrative mark entry update' : 'Mark entry update';
        } else if (effectiveReason && effectiveReason.length > 500) {
          effectiveReason = effectiveReason.slice(0, 500);
        }

        for (const item of auditLogPayloads) {
          if (item.auditPayload.actionType === 'MARK_CORRECTION' || item.auditPayload.actionType === 'FORCE_OVERWRITE') {
            item.auditPayload.reason = effectiveReason;
          }
        }

        // Compute canonical subject workflow state on Save (NEVER auto-submits!)
        const currentSubjData = examData?.subjectStatus?.[subjectToSave] || {};
        const prevSubjWorkflowStatus = currentSubjData.status || 'NOT_STARTED';
        const expectedTotal = typeof totalEligibleCount === 'number' && totalEligibleCount > 0 ? totalEligibleCount : students.length;
        let nextSubjectWorkflowStatus = prevSubjWorkflowStatus;
        if (prevSubjWorkflowStatus === 'CORRECTION_REQUESTED') {
          nextSubjectWorkflowStatus = 'CORRECTION_REQUESTED'; // Must be explicitly resubmitted
        } else if (completeStudentsInBatch === 0 && savedCount === 0) {
          nextSubjectWorkflowStatus = 'NOT_STARTED';
        } else if (completeStudentsInBatch >= expectedTotal && students.length >= expectedTotal) {
          nextSubjectWorkflowStatus = 'MARKS_COMPLETE';
        } else {
          nextSubjectWorkflowStatus = 'PARTIALLY_FILLED';
        }

        // ============================================================
        // WRITE PHASE — ALL WRITES EXECUTE STRICTLY AFTER ALL READS
        // ============================================================
        const updatedVersions: Record<string, number> = {};

        for (const item of studentWritePayloads) {
          const resultDocRef = db.collection('results').doc(item.subDocId);
          const secureDocRef = db.collection('results_secure').doc(item.studentUid).collection('records').doc(item.subDocId);
          const rootSecureRef = db.collection('results_secure').doc(item.studentUid);

          transaction.set(resultDocRef, item.resultPayload, { merge: true });
          transaction.set(secureDocRef, item.resultPayload, { merge: true });
          transaction.set(rootSecureRef, {
            studentUid: item.studentUid,
            studentId: item.resultPayload.studentId,
            permanentStudentId: item.resultPayload.permanentStudentId,
            studentName: item.studentName,
            class: rawNormClass,
            section: cleanCanonicalSection,
            updatedAt: new Date().toISOString()
          }, { merge: true });

          const canonicalTuple = JSON.stringify([examId, item.studentUid, normKey]);
          const versionDocKey = crypto.createHash('sha256').update(canonicalTuple).digest('hex');
          const verRef = db.collection('student_subject_versions').doc(versionDocKey);
          const recInfo = recordVersionMap.get(item.studentUid);
          const curVer = recInfo ? recInfo.currentVersion : 0;
          const newVer = curVer + 1;
          updatedVersions[item.studentUid] = newVer;
          transaction.set(verRef, {
            examId,
            studentUid: item.studentUid,
            subjectKey: normKey,
            version: newVer,
            updatedAt: new Date().toISOString(),
            updatedBy: authUser.email
          }, { merge: true });
        }

        for (const auditItem of auditLogPayloads) {
          const auditRef = db.collection('audit_logs').doc(auditItem.auditDocId);
          const finalAudit = {
            ...auditItem.auditPayload,
            reason: auditItem.auditPayload.reason || effectiveReason || 'Mark Entry'
          };
          transaction.set(auditRef, finalAudit, { merge: true });
        }

        const newStatus = currentExamStatus === 'NOT STARTED' || currentExamStatus === 'IN PROGRESS' ? 'DRAFT' : currentExamStatus;
        const subjectStatusUpdate: any = {
          ...currentSubjData,
          status: nextSubjectWorkflowStatus,
          enteredCount: completeStudentsInBatch,
          totalCount: expectedTotal,
          lastSavedAt: new Date().toISOString(),
          lastSavedBy: authUser.email,
          lastSavedByUid: authUser.uid
        };

        if (autoExamDataToCreate) {
          // Single atomic create+subjectStatus write in WRITE phase (fixes Firestore read-after-write error!)
          transaction.set(examRef, {
            ...autoExamDataToCreate,
            status: newStatus,
            published: false,
            subjectStatus: {
              [subjectToSave]: subjectStatusUpdate
            },
            updatedAt: new Date().toISOString(),
            updatedBy: authUser.email,
            updatedByUid: authUser.uid
          }, { merge: true });
        } else {
          transaction.update(examRef, {
            [`subjectStatus.${subjectToSave}`]: subjectStatusUpdate,
            status: newStatus,
            published: false,
            updatedAt: new Date().toISOString(),
            updatedBy: authUser.email,
            updatedByUid: authUser.uid
          });
        }

        // Record Operation Idempotency
        transaction.set(opRef, {
          operationId,
          actorUid: authUser.uid,
          requestFingerprint: currentFingerprint,
          savedCount,
          examStatus: newStatus,
          subjectWorkflowStatus: nextSubjectWorkflowStatus,
          updatedVersions,
          committedAt: new Date().toISOString()
        });

        return {
          statusCode: 200,
          data: {
            success: true,
            savedCount,
            examStatus: newStatus,
            subjectWorkflowStatus: nextSubjectWorkflowStatus,
            updatedVersions
          }
        };
      });

      if (txnResult.error) {
        return res.status(txnResult.statusCode || 400).json({ error: txnResult.error, ...(txnResult.conflicts ? { conflicts: txnResult.conflicts } : {}) });
      }
      return res.status(txnResult.statusCode || 200).json(txnResult.data);
    } catch (err: any) {
      if (err?.code === 7 || err?.message?.includes('PERMISSION_DENIED') || err?.message?.includes('Missing or insufficient permissions')) {
        console.warn(`[SECURITY] Save marks denied by Firestore IAM for project ${firebaseConfig.projectId}.`);
        return res.status(403).json({
          error: 'Permission denied accessing Firestore database. Ensure the backend service account has the Cloud Datastore User IAM role on your Firebase project.'
        });
      }
      console.error('[SECURITY] Error in /api/results/save-marks:', err);
      return res.status(500).json({ error: 'Internal error saving marks: ' + err.message });
    }
  });

  // Trusted Explicit Subject Submission Endpoint (Separate from Save Draft!)
  app.post('/api/results/submit-subject', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res);
      if (!authUser) return;

      const { examId, subject, subjectKey, selectedClass, selectedSection, selectedAcademicYear, eligibleStudentUids, expectedSubjects } = req.body || {};
      if (!examId || !subject || !selectedClass) {
        return res.status(400).json({ error: 'Missing required parameters (examId, subject, selectedClass).' });
      }

      const rawNormClass = normalizeClass(String(selectedClass)).trim();
      const cleanCanonicalSection = getCanonicalSection(selectedSection);
      const rawNormYear = parseAndValidateAcademicYear(selectedAcademicYear || '') || String(selectedAcademicYear || '').trim();
      const normSubjKey = String(subjectKey || subject.replace(/\s+/g, '')).trim();

      if (authUser.role !== 'admin') {
        if (authUser.role !== 'teacher') {
          return res.status(403).json({ error: 'Forbidden: Only Administrators and authorized Teachers can submit subject marks.' });
        }
        const isClassTeacher = isStrictClassTeacherAuthorized(authUser.userData, rawNormClass, cleanCanonicalSection, rawNormYear);
        const isSubjectTeacher =
          isStrictSubjectTeacherAuthorized(authUser.userData, rawNormClass, cleanCanonicalSection, rawNormYear, subject) ||
          isStrictSubjectTeacherAuthorized(authUser.userData, rawNormClass, cleanCanonicalSection, rawNormYear, normSubjKey);
        if (!isClassTeacher && !isSubjectTeacher) {
          return res.status(403).json({ error: 'Forbidden: You are not authorized to submit marks for this class and subject.' });
        }
      }

      const db = getAdminDb();
      if (rawNormYear) {
        const yearPolicy = await resolveAcademicYearPolicy(db, rawNormYear);
        if (!yearPolicy.canMutate) {
          return res.status(403).json({
            error: yearPolicy.blockReason || `Academic Year ${rawNormYear} BS is not active.`,
            code: 'ACADEMIC_YEAR_NOT_ACTIVE',
            currentAcademicYear: yearPolicy.currentAcademicYear,
            currentAcademicYearTitle: yearPolicy.currentAcademicYearTitle
          });
        }
      }
      const examRef = db.collection('exams').doc(examId);

      // Verify persisted marks completeness BEFORE transaction
      const studentUidList: string[] = Array.isArray(eligibleStudentUids) ? eligibleStudentUids.filter(Boolean) : [];
      if (studentUidList.length === 0) {
        return res.status(400).json({ error: 'Cannot submit subject: No eligible students provided.' });
      }

      const missingStudents: string[] = [];
      for (const sUid of studentUidList) {
        const subDocId = `${examId}_${sUid}_${normSubjKey}`;
        const recSnap = await db.collection('results_secure').doc(sUid).collection('records').doc(subDocId).get();
        if (!recSnap.exists) {
          missingStudents.push(sUid);
          continue;
        }
        const rd = recSnap.data() || {};
        const hasTh = rd.hasTh !== false && (rd.thFull === undefined || rd.thFull > 0);
        const hasPr = rd.hasPr === true && Number(rd.prFull || 0) > 0;
        const thOk = !hasTh || (rd.thMarks !== null && rd.thMarks !== undefined && rd.thMarks !== '');
        const prOk = !hasPr || (rd.prMarks !== null && rd.prMarks !== undefined && rd.prMarks !== '');
        if (!thOk || !prOk || rd.isIncomplete === true) {
          missingStudents.push(sUid);
        }
      }

      if (missingStudents.length > 0) {
        return res.status(400).json({
          error: `Cannot submit ${subject}: ${missingStudents.length} eligible student(s) still have missing marks. Please enter numeric marks (including 0) or mark AB, save draft, and then submit.`,
          missingStudentUids: missingStudents
        });
      }

      let fallbackConfiguredSubjects: string[] = Array.isArray(expectedSubjects)
        ? expectedSubjects.map((s: any) => String(s || '').trim()).filter(Boolean)
        : [];
      if (fallbackConfiguredSubjects.length === 0) {
        try {
          const customSnap = await db.collection('custom_subjects').get();
          const customList: any[] = customSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}) }));
          fallbackConfiguredSubjects = getClassConfiguredSubjects(rawNormClass, customList);
        } catch {
          fallbackConfiguredSubjects = [];
        }
      }

      const txnResult: any = await db.runTransaction(async (transaction) => {
        const examSnap = await transaction.get(examRef);
        if (!examSnap.exists) {
          return { statusCode: 404, error: 'Examination document not found. Please save draft marks first.' };
        }
        const examData = examSnap.data() || {};
        if (examData.published === true || examData.status === 'PUBLISHED') {
          return { statusCode: 400, error: 'Cannot submit marks for a published examination.' };
        }
        if (examData.status === 'APPROVED') {
          return { statusCode: 400, error: 'Examination is already approved.' };
        }

        const existingSubj = examData.subjectStatus?.[subject] || {};
        const prevState = existingSubj.status || 'MARKS_COMPLETE';
        const nextSubjState = prevState === 'CORRECTION_REQUESTED' ? 'RESUBMITTED' : 'SUBMITTED';
        const nowIso = new Date().toISOString();

        const updatedSubjectStatusMap = {
          ...(examData.subjectStatus || {}),
          [subject]: {
            ...existingSubj,
            status: nextSubjState,
            enteredCount: studentUidList.length,
            totalCount: studentUidList.length,
            submittedAt: nowIso,
            submittedBy: authUser.email,
            submittedByUid: authUser.uid
          }
        };

        // Determine configured subject list to check if entire exam is READY_FOR_REVIEW
        const configuredSubjectNames: string[] = Array.isArray(examData.subjectConfigs) && examData.subjectConfigs.length > 0
          ? examData.subjectConfigs.filter((sc: any) => sc.enabled !== false).map((sc: any) => sc.subjectName || sc.subjectKey)
          : (fallbackConfiguredSubjects.length > 0 ? fallbackConfiguredSubjects : Object.keys(updatedSubjectStatusMap));

        const allReady = configuredSubjectNames.length > 0 && configuredSubjectNames.every((sName) => {
          const st = updatedSubjectStatusMap[sName]?.status;
          return st === 'SUBMITTED' || st === 'RESUBMITTED' || st === 'APPROVED';
        });

        const nextExamStatus = allReady ? 'READY_FOR_REVIEW' : 'DRAFT';
        const updates: Record<string, any> = {
          [`subjectStatus.${subject}`]: updatedSubjectStatusMap[subject],
          status: nextExamStatus,
          updatedAt: nowIso,
          updatedBy: authUser.email,
          updatedByUid: authUser.uid
        };

        if (prevState === 'CORRECTION_REQUESTED' && examData.correctionsRequested?.[subject]) {
          updates[`correctionsRequested.${subject}.resolved`] = true;
          updates[`correctionsRequested.${subject}.resolvedAt`] = nowIso;
          updates[`correctionsRequested.${subject}.resolvedByUid`] = authUser.uid;
        }

        transaction.update(examRef, updates);
        return {
          statusCode: 200,
          data: {
            success: true,
            subject,
            subjectStatus: nextSubjState,
            examStatus: nextExamStatus,
            submittedAt: nowIso
          }
        };
      });

      if (txnResult.error) {
        return res.status(txnResult.statusCode || 400).json({ error: txnResult.error });
      }

      await recordServerAuditLog({
        actorUid: authUser.uid,
        actorEmail: authUser.email,
        actorName: authUser.userData?.fullName || authUser.email,
        actorRole: authUser.role,
        targetId: `${examId}_${normSubjKey}`,
        action: txnResult.data.subjectStatus === 'RESUBMITTED' ? 'SUBJECT_RESUBMITTED' : 'SUBJECT_SUBMITTED',
        category: 'academic',
        result: 'SUCCESS',
        reason: `${txnResult.data.subjectStatus} marks for ${subject} (${studentUidList.length} students) in exam ${examId}`
      });

      const readyNotify = await notifyAdminsIfAllSubjectsReady(db, {
        examId,
        expectedSubjects: Array.isArray(expectedSubjects) ? expectedSubjects : undefined
      });

      return res.json({
        ...txnResult.data,
        readyToPublishNotified: readyNotify.ready,
        adminNotificationsSent: readyNotify.notifiedCount,
        pendingSubjects: readyNotify.pendingSubjects
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/results/submit-subject:', err);
      return res.status(500).json({ error: 'Internal server error submitting subject marks: ' + err.message });
    }
  });

  // Trusted Admin Subject Review Endpoint (Approve Subject or Request Correction)
  app.post('/api/results/review-subject', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const { examId, subject, action, note, expectedSubjects } = req.body || {};
      const normAction = String(action || '').trim().toUpperCase();
      if (!examId || !subject || (normAction !== 'APPROVE' && normAction !== 'REQUEST_CORRECTION')) {
        return res.status(400).json({ error: 'Missing required parameters: examId, subject, and action (APPROVE | REQUEST_CORRECTION).' });
      }

      const cleanNote = String(note || '').trim();
      if (normAction === 'REQUEST_CORRECTION' && cleanNote.length < 5) {
        return res.status(400).json({ error: 'A clear correction note (minimum 5 characters) is required when requesting correction.' });
      }

      const db = getAdminDb();
      const examRef = db.collection('exams').doc(examId);

      let fallbackConfiguredSubjects: string[] = Array.isArray(expectedSubjects)
        ? expectedSubjects.map((s: any) => String(s || '').trim()).filter(Boolean)
        : [];
      if (fallbackConfiguredSubjects.length === 0) {
        try {
          const examPre = await examRef.get();
          const preClass = normalizeClass(String(examPre.data()?.canonicalClassId || examPre.data()?.class || '')).trim();
          if (preClass) {
            const customSnap = await db.collection('custom_subjects').get();
            const customList: any[] = customSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}) }));
            fallbackConfiguredSubjects = getClassConfiguredSubjects(preClass, customList);
          }
        } catch {
          fallbackConfiguredSubjects = [];
        }
      }

      const txnResult: any = await db.runTransaction(async (transaction) => {
        const examSnap = await transaction.get(examRef);
        if (!examSnap.exists) {
          return { statusCode: 404, error: 'Examination document not found.' };
        }
        const examData = examSnap.data() || {};
        if (examData.published === true || examData.status === 'PUBLISHED') {
          return { statusCode: 400, error: 'Cannot review subjects of a published examination.' };
        }

        const existingSubj = examData.subjectStatus?.[subject] || {};
        const nowIso = new Date().toISOString();

        if (normAction === 'APPROVE') {
          if (existingSubj.status !== 'SUBMITTED' && existingSubj.status !== 'RESUBMITTED' && existingSubj.status !== 'MARKS_COMPLETE' && existingSubj.status !== 'APPROVED') {
            return {
              statusCode: 400,
              error: `Subject "${subject}" must be SUBMITTED or RESUBMITTED before approval (current status: ${existingSubj.status || 'NOT_STARTED'}).`
            };
          }
          const updatedSubj = {
            ...existingSubj,
            status: 'APPROVED',
            approvedAt: nowIso,
            approvedBy: adminUser.email,
            approvedByUid: adminUser.uid
          };
          const updatedMap = { ...(examData.subjectStatus || {}), [subject]: updatedSubj };
          const configuredSubjectNames: string[] = Array.isArray(examData.subjectConfigs) && examData.subjectConfigs.length > 0
            ? examData.subjectConfigs.filter((sc: any) => sc.enabled !== false).map((sc: any) => sc.subjectName || sc.subjectKey)
            : (fallbackConfiguredSubjects.length > 0 ? fallbackConfiguredSubjects : Object.keys(updatedMap));

          const allReadyOrApproved = configuredSubjectNames.length > 0 && configuredSubjectNames.every((sName) => {
            const st = updatedMap[sName]?.status;
            return st === 'SUBMITTED' || st === 'RESUBMITTED' || st === 'APPROVED';
          });
          const nextExamStatus = allReadyOrApproved ? 'READY_FOR_REVIEW' : (examData.status || 'DRAFT');

          transaction.update(examRef, {
            [`subjectStatus.${subject}`]: updatedSubj,
            status: nextExamStatus,
            updatedAt: nowIso,
            updatedBy: adminUser.email,
            updatedByUid: adminUser.uid
          });

          return {
            statusCode: 200,
            data: { success: true, subject, subjectStatus: 'APPROVED', examStatus: nextExamStatus }
          };
        } else {
          // REQUEST_CORRECTION
          const updatedSubj = {
            ...existingSubj,
            status: 'CORRECTION_REQUESTED',
            correctionRequestedAt: nowIso,
            correctionRequestedBy: adminUser.email,
            correctionNote: cleanNote
          };
          transaction.update(examRef, {
            [`subjectStatus.${subject}`]: updatedSubj,
            [`correctionsRequested.${subject}`]: {
              requestedBy: adminUser.userData?.fullName || adminUser.email,
              requestedByUid: adminUser.uid,
              note: cleanNote,
              requestedAt: nowIso,
              resolved: false
            },
            status: 'DRAFT',
            updatedAt: nowIso,
            updatedBy: adminUser.email,
            updatedByUid: adminUser.uid
          });

          return {
            statusCode: 200,
            data: { success: true, subject, subjectStatus: 'CORRECTION_REQUESTED', examStatus: 'DRAFT' }
          };
        }
      });

      if (txnResult.error) {
        return res.status(txnResult.statusCode || 400).json({ error: txnResult.error });
      }

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetId: `${examId}_${subject}`,
        action: normAction === 'APPROVE' ? 'SUBJECT_APPROVED' : 'CORRECTION_REQUESTED',
        category: 'academic',
        result: 'SUCCESS',
        reason: normAction === 'APPROVE'
          ? `Approved subject ${subject} for exam ${examId}`
          : `Requested correction for ${subject} in exam ${examId}: ${cleanNote}`
      });

      const readyNotify = await notifyAdminsIfAllSubjectsReady(db, {
        examId,
        expectedSubjects: Array.isArray(expectedSubjects) ? expectedSubjects : undefined
      });

      return res.json({
        ...txnResult.data,
        readyToPublishNotified: readyNotify.ready,
        adminNotificationsSent: readyNotify.notifiedCount,
        pendingSubjects: readyNotify.pendingSubjects
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/results/review-subject:', err);
      return res.status(500).json({ error: 'Internal server error reviewing subject: ' + err.message });
    }
  });

  // Trusted Admin Examination Approval Endpoint (Separate from Publication!)
  app.post('/api/results/approve-exam', rateLimiter(30, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const { examId, expectedSubjects } = req.body || {};
      if (!examId) {
        return res.status(400).json({ error: 'Missing required examId.' });
      }

      const db = getAdminDb();
      const examRef = db.collection('exams').doc(examId);

      const txnResult: any = await db.runTransaction(async (transaction) => {
        const examSnap = await transaction.get(examRef);
        if (!examSnap.exists) {
          return { statusCode: 404, error: 'Examination document not found.' };
        }
        const examData = examSnap.data() || {};
        if (examData.published === true || examData.status === 'PUBLISHED') {
          return { statusCode: 409, error: 'Examination is already published.' };
        }
        if (examData.status !== 'READY_FOR_REVIEW' && examData.status !== 'READY FOR REVIEW') {
          return {
            statusCode: 400,
            error: `Examination must be in READY_FOR_REVIEW status before approval (current status: ${examData.status || 'DRAFT'}). Ensure all subjects are submitted.`
          };
        }

        const subjectStatusMap = examData.subjectStatus || {};
        const configuredSubjectNames: string[] = Array.isArray(examData.subjectConfigs) && examData.subjectConfigs.length > 0
          ? examData.subjectConfigs.filter((sc: any) => sc.enabled !== false).map((sc: any) => sc.subjectName || sc.subjectKey)
          : (Array.isArray(expectedSubjects) && expectedSubjects.length > 0 ? expectedSubjects : Object.keys(subjectStatusMap));

        const unapprovedSubjects = configuredSubjectNames.filter((sName) => {
          const st = subjectStatusMap[sName]?.status;
          // In CONNECTED mode every subject must be explicitly APPROVED; in STANDALONE mode SUBMITTED/APPROVED is accepted
          if (examData.workflowMode === 'CONNECTED') {
            return st !== 'APPROVED';
          }
          return st !== 'APPROVED' && st !== 'SUBMITTED' && st !== 'RESUBMITTED';
        });

        if (unapprovedSubjects.length > 0) {
          return {
            statusCode: 400,
            error: `Cannot approve examination: The following subjects are not yet approved: ${unapprovedSubjects.join(', ')}.`
          };
        }

        const nowIso = new Date().toISOString();
        transaction.update(examRef, {
          status: 'APPROVED',
          published: false, // Approval MUST NOT automatically publish!
          approvedAt: nowIso,
          approvedBy: adminUser.email,
          approvedByUid: adminUser.uid,
          updatedAt: nowIso,
          updatedBy: adminUser.email,
          updatedByUid: adminUser.uid
        });

        return { statusCode: 200, data: { success: true, examId, status: 'APPROVED', approvedAt: nowIso } };
      });

      if (txnResult.error) {
        return res.status(txnResult.statusCode || 400).json({ error: txnResult.error });
      }

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetId: examId,
        action: 'EXAM_APPROVED',
        category: 'academic',
        result: 'SUCCESS',
        reason: `Explicitly approved examination ${examId} (awaiting separate Admin publication)`
      });

      return res.json(txnResult.data);
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/results/approve-exam:', err);
      return res.status(500).json({ error: 'Internal server error approving examination: ' + err.message });
    }
  });

  // Trusted Result Publish Endpoint (Admin-only, Server-Authoritative Nepal CDC Recalculation, No New Ranks)
  app.post('/api/results/publish', rateLimiter(30, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const { examId, targetClass, targetSection, targetAcademicYear, summaryRecords } = req.body || {};
      if (!examId || !targetClass || !Array.isArray(summaryRecords) || summaryRecords.length === 0) {
        return res.status(400).json({ error: 'Missing required parameters (examId, targetClass, summaryRecords).' });
      }

      const normClass = normalizeClass(String(targetClass)).trim();
      const cleanSection = getCanonicalSection(targetSection);
      const db = getAdminDb();
      const examRef = db.collection('exams').doc(examId);
      const examSnap = await examRef.get();
      if (!examSnap.exists) {
        return res.status(404).json({ error: 'Parent exam document not found.' });
      }
      const examData = examSnap.data() || {};
      const publishYear = parseAndValidateAcademicYear(
        String(examData.canonicalAcademicYearId || examData.academicYear || targetAcademicYear || '')
      );
      if (publishYear) {
        const yearPolicy = await resolveAcademicYearPolicy(db, publishYear);
        if (!yearPolicy.canMutate) {
          return res.status(403).json({
            error: yearPolicy.blockReason || `Academic Year ${publishYear} BS is not active.`,
            code: 'ACADEMIC_YEAR_NOT_ACTIVE',
            currentAcademicYear: yearPolicy.currentAcademicYear,
            currentAcademicYearTitle: yearPolicy.currentAcademicYearTitle
          });
        }
      }
      if (examData.published === true || examData.status === 'PUBLISHED') {
        return res.status(409).json({ error: 'Examination has already been published. Duplicate publication is prohibited.' });
      }
      if (examData.status !== 'APPROVED') {
        return res.status(400).json({
          error: `Exam must be explicitly APPROVED by Admin before publication (current status: ${examData.status || 'DRAFT'}). Approval and Publication are separate actions.`
        });
      }

      // Fetch active template snapshot to preserve immutable historical rendering
      let templateSnapshot: any = null;
      try {
        const tplSnap = await db.collection('settings').doc('result_template').get();
        if (tplSnap.exists) {
          templateSnapshot = tplSnap.data();
        }
      } catch (_) {}

      // Server-Authoritative Recalculation from Persisted Firestore Records (NEVER trust client grades/GPA/totals!)
      const resultsSnap = await db.collection('results').where('examId', '==', examId).get();
      const studentRecordsMap = new Map<string, any[]>();
      for (const docSnap of resultsSnap.docs) {
        const rd = docSnap.data();
        const sUid = rd.studentUid;
        if (!sUid) continue;
        if (!studentRecordsMap.has(sUid)) studentRecordsMap.set(sUid, []);
        studentRecordsMap.get(sUid)!.push(rd);
      }

      const authoritativeSummaries: any[] = [];
      const incompleteErrors: string[] = [];

      for (const clientSummary of summaryRecords) {
        const studentUid = clientSummary.studentUid || clientSummary.studentId;
        if (!studentUid) continue;

        const persistedDocs = studentRecordsMap.get(studentUid) || [];
        if (persistedDocs.length === 0) {
          incompleteErrors.push(`Student ${clientSummary.studentName || studentUid} has no persisted subject mark records.`);
          continue;
        }

        const subjectOutputs = persistedDocs.map((rd) =>
          calculateSubjectResult(
            rd.subjectKey || rd.subject,
            rd.subject || rd.subjectKey,
            {
              theoryMarks: rd.thMarks ?? null,
              practicalMarks: rd.prMarks ?? null,
              isAbsentTheory: rd.thMarks === 'AB',
              isAbsentPractical: rd.prMarks === 'AB'
            },
            {
              hasTh: rd.hasTh !== false && (rd.thFull === undefined || rd.thFull > 0),
              hasPr: rd.hasPr === true && Number(rd.prFull || 0) > 0,
              thFullMarks: Number(rd.thFull ?? 75),
              thPassMarks: Number(rd.thPass ?? computeMinPassMarks(rd.thFull ?? 75)),
              prFullMarks: Number(rd.prFull ?? 0),
              prPassMarks: Number(rd.prPass ?? computeMinPassMarks(rd.prFull ?? 0))
            }
          )
        );

        const aggregate = calculateAggregateResult(normClass, subjectOutputs);
        if (aggregate.isIncomplete) {
          incompleteErrors.push(
            `Student ${clientSummary.studentName || studentUid} has missing marks in: ${aggregate.incompleteSubjects.join(', ')}.`
          );
          continue;
        }

        const subjectsSnapshot: Record<string, any> = {};
        for (const so of subjectOutputs) {
          subjectsSnapshot[so.subjectName] = {
            thMarks: so.theoryMarks,
            prMarks: so.practicalMarks,
            thFull: so.thFullMarks,
            prFull: so.prFullMarks,
            fullMarks: so.totalFullMarks,
            obtained: so.totalObtainedMarks,
            theoryGrade: so.theoryGrade,
            practicalGrade: so.practicalGrade,
            subjectGrade: so.subjectGrade,
            subjectGradePoint: so.subjectGradePoint,
            isNg: so.isNg,
            failureReasons: so.failureReasons
          };
        }

        const rawCustomRemark =
          (typeof clientSummary.personalizedRemark === 'string' && clientSummary.personalizedRemark.trim()) ||
          (typeof clientSummary.classTeacherRemark === 'string' && clientSummary.classTeacherRemark.trim()) ||
          (typeof clientSummary.remarks === 'string' && clientSummary.remarks.trim()) ||
          '';
        const resolvedRemark = resolveStudentRemark(rawCustomRemark, {
          isComplete: !aggregate.isIncomplete,
          evaluatedSubjectCount: subjectOutputs.length,
          overallStatus: aggregate.overallStatus,
          aggregatePercentage: aggregate.isNg ? null : aggregate.aggregatePercentage,
          aggregateGpa: aggregate.overallGpa,
          failedSubjects: aggregate.failedSubjects,
        });

        let resolvedRegNo = String(clientSummary.registrationNo || persistedDocs.find((pd: any) => pd.registrationNo)?.registrationNo || '').trim();
        if (!resolvedRegNo) {
          try {
            const uSnap = await db.collection('users').doc(studentUid).get();
            if (uSnap.exists) resolvedRegNo = String(uSnap.data()?.registrationNo || '').trim();
            if (!resolvedRegNo) {
              const sSnap = await db.collection('students').doc(studentUid).get();
              if (sSnap.exists) resolvedRegNo = String(sSnap.data()?.registrationNo || '').trim();
            }
          } catch (_) {}
        }

        authoritativeSummaries.push({
          studentUid,
          studentId: clientSummary.studentId || clientSummary.permanentStudentId || '',
          permanentStudentId: clientSummary.permanentStudentId || clientSummary.studentId || '',
          registrationNo: resolvedRegNo,
          studentEmis: clientSummary.studentEmis || '',
          studentName: clientSummary.studentName || '',
          rollNo: clientSummary.rollNo || clientSummary.rollNumberSnapshot || '',
          rollNumberSnapshot: clientSummary.rollNo || clientSummary.rollNumberSnapshot || '',
          totalMarks: aggregate.totalObtainedMarks,
          total: aggregate.totalObtainedMarks,
          fullTotal: aggregate.totalFullMarks,
          // Owner Policy 1A: Do not calculate or expose overall percentage when any subject is NG
          percentage: aggregate.isNg ? null : aggregate.aggregatePercentage,
          gpa: aggregate.overallGpa, // Strictly null when ANY subject is NG
          gpaDisplayText: aggregate.gpaDisplayText, // '-' when NG
          grade: aggregate.overallGrade,
          resultStatus: aggregate.overallStatus,
          overallStatus: aggregate.overallStatus,
          isNg: aggregate.isNg,
          failedSubjects: aggregate.failedSubjects,
          // Ranking Policy: NEVER compute or fabricate new ranks
          rank: null,
          isHistoricalSnapshot: false,
          attendance: clientSummary.attendance || 0,
          personalizedRemark: resolvedRemark,
          remarks: resolvedRemark,
          classTeacherRemark: resolvedRemark,
          subjects: subjectsSnapshot,
          templateSnapshot
        });
      }

      if (incompleteErrors.length > 0) {
        return res.status(400).json({
          error: `Publication blocked due to incomplete marks (${incompleteErrors.length} issue(s)): ${incompleteErrors.slice(0, 3).join(' | ')}`
        });
      }

      const publishedAtIso = new Date().toISOString();

      // Atomic status check and update to prevent concurrent duplicate publication
      const txnResult: any = await db.runTransaction(async (transaction) => {
        const examSnapTxn = await transaction.get(examRef);
        const currentExamData = examSnapTxn.data() || {};

        if (currentExamData.status === 'PUBLISHED' || currentExamData.published === true) {
          return { statusCode: 409, error: 'Examination has already been published. Duplicate publication is prohibited.' };
        }
        if (currentExamData.status !== 'APPROVED') {
          return { statusCode: 400, error: 'Examination must remain in APPROVED state during publication.' };
        }

        transaction.update(examRef, {
          status: 'PUBLISHED',
          published: true,
          publishedAt: publishedAtIso,
          publishedBy: adminUser.email,
          publishedByUid: adminUser.uid,
          templateSnapshot
        });

        return { statusCode: 200, data: currentExamData };
      });

      if (txnResult.error) {
        return res.status(txnResult.statusCode).json({ error: txnResult.error });
      }

      const publishedExamData = txnResult.data;

      // Phase 1: Stage child resultSummary, results, AND results_secure records to published: true
      let batch = db.batch();
      let opCount = 0;

      const commitIfFull = async () => {
        if (opCount >= 400) {
          await batch.commit();
          batch = db.batch();
          opCount = 0;
        }
      };

      for (const summary of authoritativeSummaries) {
        const summaryDocId = `${examId}_${summary.studentUid}`;
        const summaryRef = db.collection('resultSummary').doc(summaryDocId);

        batch.set(summaryRef, {
          examId,
          examType: publishedExamData.name || publishedExamData.examType || publishedExamData.terminalExamType || 'Examination',
          workflowMode: publishedExamData.workflowMode || 'CONNECTED',
          ...summary,
          class: normClass,
          section: cleanSection,
          academicYear: targetAcademicYear || publishedExamData.academicYear || '',
          published: true,
          publishedAt: publishedAtIso
        }, { merge: true });
        opCount++;
        await commitIfFull();
      }

      for (const docSnap of resultsSnap.docs) {
        const rd = docSnap.data();
        batch.update(docSnap.ref, { published: true, publishedAt: publishedAtIso });
        opCount++;
        await commitIfFull();

        // CRITICAL FIX: Also publish student's results_secure/{studentUid}/records/{docId} so Student Dashboard sees published marks!
        if (rd.studentUid) {
          const secureDocRef = db.collection('results_secure').doc(rd.studentUid).collection('records').doc(docSnap.id);
          batch.set(secureDocRef, { published: true, publishedAt: publishedAtIso }, { merge: true });
          opCount++;
          await commitIfFull();
        }
      }

      // Phase 2: Create durable outbox notification event (scoped by preparationCycle for republish support)
      const publicationBatchId =
        typeof req.body?.publicationBatchId === 'string' && /^[a-zA-Z0-9_-]{4,80}$/.test(req.body.publicationBatchId.trim())
          ? req.body.publicationBatchId.trim()
          : `batch_${crypto.randomUUID()}`;
      const preparationCycle = Math.max(1, Number(publishedExamData.preparationCycle || 1));
      const outboxEventId =
        preparationCycle > 1
          ? `pub_${examId}_c${preparationCycle}_${normClass}_${cleanSection}`
          : `pub_${examId}_${normClass}_${cleanSection}`;
      const outboxRef = db.collection('notification_outbox').doc(outboxEventId);
      const canonicalExamYearId = resolveCanonicalAcademicYearId(publishedExamData) || resolveCanonicalAcademicYearId({ academicYear: targetAcademicYear }) || targetAcademicYear || '';

      batch.update(examRef, { publicationBatchId });
      opCount++;

      batch.set(outboxRef, {
        eventId: outboxEventId,
        eventType: 'RESULT_PUBLISHED',
        payload: {
          examId,
          examType: publishedExamData.name || publishedExamData.examType || 'Examination',
          className: normClass,
          section: cleanSection,
          academicYearId: canonicalExamYearId,
          academicYear: canonicalExamYearId,
          preparationCycle,
          publicationBatchId
        },
        status: 'PENDING',
        attempts: 0,
        maxAttempts: 5,
        nextRetryAt: publishedAtIso,
        createdAt: publishedAtIso,
        updatedAt: publishedAtIso,
        lastError: null
      });
      opCount++;

      if (opCount > 0) {
        await batch.commit();
      }

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetId: examId,
        action: 'EXAM_PUBLISHED',
        category: 'academic',
        result: 'SUCCESS',
        reason: `Officially published results for Class ${normClass} (${examId}, cycle ${preparationCycle}) by Admin (${authoritativeSummaries.length} students, server-verified Nepal CDC grades)`
      });

      // Bounded inline outbox flush ensures serverless runtimes (e.g. Vercel with skipOutboxWorker=true)
      // complete notification dispatch before response freeze without losing pending outbox events.
      const isLocalTestEnv = process.env.NODE_ENV === 'test' || process.env.USE_FIREBASE_EMULATOR === 'true';
      const minInlineMs = isLocalTestEnv ? 20 : 1000;
      const inlineTimeoutMs = Math.max(minInlineMs, Math.min(15000, Number(process.env.OUTBOX_INLINE_FLUSH_MS || 8000)));
      let outboxProcessedInline = false;
      try {
        let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
        const resultFlag = await Promise.race([
          processNotificationOutbox({ targetEventId: outboxEventId }).then(() => 'DONE'),
          new Promise<string>((resolve) => {
            timeoutHandle = setTimeout(() => resolve('TIMEOUT'), inlineTimeoutMs);
          })
        ]);
        if (timeoutHandle) clearTimeout(timeoutHandle);
        outboxProcessedInline = resultFlag === 'DONE';
      } catch (outboxErr: any) {
        console.warn('[OUTBOX] Inline publish flush warning:', outboxErr?.message || outboxErr);
      }

      return res.json({
        success: true,
        publishedCount: authoritativeSummaries.length,
        publishedAt: publishedAtIso,
        preparationCycle,
        publicationBatchId,
        outboxEventId,
        outboxProcessedInline,
        message: 'Class results published successfully.'
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/results/publish:', err);
      return res.status(500).json({ error: 'Internal server error publishing results: ' + err.message });
    }
  });

  // --- HELPER: Server-Authoritative Exam Completeness & Nepal CDC Validator (Share + Standalone Bulk/Single Publish) ---
  async function validateExamForAuthoritativePublish(params: {
    db: admin.firestore.Firestore;
    examId: string;
    examData: Record<string, any>;
    templateSnapshot: any;
    targetStudentUids?: string[];
    allowStandaloneDirectApproval?: boolean;
  }): Promise<
    | {
        ok: true;
        normClass: string;
        cleanSection: string;
        canonicalExamYearId: string;
        examName: string;
        workflowMode: string;
        preparationCycle: number;
        authoritativeSummaries: any[];
        resultsDocs: admin.firestore.QueryDocumentSnapshot[];
      }
    | {
        ok: false;
        statusCode: number;
        error: string;
        code: string;
        incompleteErrors?: string[];
      }
  > {
    const { db, examId, examData, templateSnapshot, targetStudentUids, allowStandaloneDirectApproval } = params;
    const workflowMode = String(examData.workflowMode || 'CONNECTED').trim().toUpperCase();
    const normClass = normalizeClass(String(examData.class || examData.targetClass || '')).trim();
    const cleanSection = getCanonicalSection(examData.section || examData.targetSection || 'A');
    const canonicalExamYearId =
      resolveCanonicalAcademicYearId(examData) || extractCanonicalYear(examData) || '';
    const examName = String(examData.name || examData.examType || examData.terminalExamType || 'Examination').trim();
    const preparationCycle = Math.max(1, Number(examData.preparationCycle || 1));

    if (!normClass) {
      return { ok: false, statusCode: 400, code: 'MISSING_CLASS', error: `Exam ${examId} is missing class metadata.` };
    }

    const publishYear = parseAndValidateAcademicYear(canonicalExamYearId);
    if (publishYear) {
      const yearPolicy = await resolveAcademicYearPolicy(db, publishYear);
      if (!yearPolicy.canMutate) {
        return {
          ok: false,
          statusCode: 403,
          code: 'ACADEMIC_YEAR_NOT_ACTIVE',
          error: yearPolicy.blockReason || `Academic Year ${publishYear} BS is not active.`
        };
      }
    }

    if (!targetStudentUids || targetStudentUids.length === 0) {
      if (examData.published === true || examData.status === 'PUBLISHED') {
        return {
          ok: false,
          statusCode: 409,
          code: 'ALREADY_PUBLISHED',
          error: 'Examination has already been published. Duplicate publication is prohibited.'
        };
      }
      const rawStatus = String(examData.status || 'DRAFT').trim().toUpperCase();
      if (rawStatus !== 'APPROVED') {
        const canAutoApproveStandalone =
          workflowMode === 'STANDALONE' &&
          allowStandaloneDirectApproval === true &&
          (rawStatus === 'READY_FOR_REVIEW' || rawStatus === 'DRAFT');
        if (!canAutoApproveStandalone) {
          return {
            ok: false,
            statusCode: 400,
            code: 'NOT_APPROVED',
            error: `Exam must be explicitly APPROVED before publication (current status: ${rawStatus}, mode: ${workflowMode}).`
          };
        }
      }
    } else {
      // Single-student publish: permitted for Standalone exams or already-approved exams
      const rawStatus = String(examData.status || 'DRAFT').trim().toUpperCase();
      if (workflowMode !== 'STANDALONE' && rawStatus !== 'APPROVED') {
        return {
          ok: false,
          statusCode: 400,
          code: 'SINGLE_PUBLISH_REQUIRES_STANDALONE_OR_APPROVED',
          error: `Single-student publication requires Standalone mode or an APPROVED examination (current status: ${rawStatus}, mode: ${workflowMode}).`
        };
      }
    }

    const [resultsSnap, usersSnap, enrollmentsSnap] = await Promise.all([
      db.collection('results').where('examId', '==', examId).get(),
      db.collection('users').where('role', '==', 'student').get(),
      db.collection('student_enrollments').get()
    ]);

    const studentRecordsMap = new Map<string, admin.firestore.QueryDocumentSnapshot[]>();
    for (const docSnap of resultsSnap.docs) {
      const rd = docSnap.data();
      const sUid = String(rd.studentUid || '').trim();
      if (!sUid) continue;
      if (!studentRecordsMap.has(sUid)) studentRecordsMap.set(sUid, []);
      studentRecordsMap.get(sUid)!.push(docSnap);
    }

    const enrollmentsByUid = new Map<string, Record<string, any>[]>();
    for (const eDoc of enrollmentsSnap.docs) {
      const ed = eDoc.data() || {};
      const uid = String(ed.studentUid || '').trim();
      if (!uid) continue;
      if (!enrollmentsByUid.has(uid)) enrollmentsByUid.set(uid, []);
      enrollmentsByUid.get(uid)!.push(ed);
    }

    const studentsByUid = new Map<string, Record<string, any>>();
    for (const uDoc of usersSnap.docs) {
      studentsByUid.set(uDoc.id, { uid: uDoc.id, ...(uDoc.data() || {}) });
    }

    const isAllSection = cleanSection.toLowerCase() === 'all';
    const normClassLower = normClass.toLowerCase();
    const normSecLower = cleanSection.toLowerCase();
    const cycleKey = resolveCanonicalExamCycleKey({
      academicYear: canonicalExamYearId,
      examName: examData.name,
      examType: examData.examType,
      terminalExamType: examData.terminalExamType,
      category: examData.category
    });

    const isEligibleEnrolledForExam = (studentUid: string, uData: Record<string, any>): boolean => {
      if (!uData || uData.deleted === true || uData.active === false) return false;
      const uStatus = String(uData.status || '').trim().toUpperCase();
      if (uStatus && NON_ELIGIBLE_STUDENT_STATUSES.has(uStatus)) return false;
      if (uData.examExemptions && uData.examExemptions[cycleKey] === true) return false;

      const enrs = (enrollmentsByUid.get(studentUid) || []).filter(
        (e) => !canonicalExamYearId || extractCanonicalYear(e) === canonicalExamYearId
      );
      if (enrs.length > 0) {
        const activeEnr = enrs.find((e) => {
          const st = String(e.status || 'active').trim().toLowerCase();
          if (NON_ELIGIBLE_ENROLLMENT_STATUSES.has(st)) return false;
          if (e.examExemptions && e.examExemptions[cycleKey] === true) return false;
          const eCls = normalizeClass(String(e.class || e.targetClass || '')).trim().toLowerCase();
          const eSec = getCanonicalSection(e.section || e.targetSection || 'A').toLowerCase();
          return eCls === normClassLower && (isAllSection || eSec === normSecLower);
        });
        return Boolean(activeEnr);
      }

      const uYear = extractCanonicalYear(uData);
      if (canonicalExamYearId && uYear && uYear !== canonicalExamYearId) return false;
      const uCls = normalizeClass(String(uData.class || uData.currentClass || '')).trim().toLowerCase();
      const uSec = getCanonicalSection(uData.section || uData.currentSection || 'A').toLowerCase();
      return uCls === normClassLower && (isAllSection || uSec === normSecLower);
    };

    const resolvedTargetUids = new Set<string>();
    if (Array.isArray(targetStudentUids) && targetStudentUids.length > 0) {
      for (const uid of targetStudentUids) {
        if (uid && String(uid).trim()) resolvedTargetUids.add(String(uid).trim());
      }
    } else {
      for (const [uid, uData] of studentsByUid.entries()) {
        if (isEligibleEnrolledForExam(uid, uData)) {
          resolvedTargetUids.add(uid);
        }
      }
      // Also include any active students who already have persisted marks in this exam
      for (const uid of studentRecordsMap.keys()) {
        const uData = studentsByUid.get(uid);
        if (!uData) {
          resolvedTargetUids.add(uid);
          continue;
        }
        const uStatus = String(uData.status || '').trim().toUpperCase();
        if (uData.deleted === true || uData.active === false || (uStatus && NON_ELIGIBLE_STUDENT_STATUSES.has(uStatus))) {
          continue;
        }
        resolvedTargetUids.add(uid);
      }
    }

    if (resolvedTargetUids.size === 0) {
      return {
        ok: false,
        statusCode: 400,
        code: 'NO_ELIGIBLE_STUDENTS',
        error: `No eligible enrolled students found for ${examName} (Class ${normClass}).`
      };
    }

    // Collect required enabled subjects from examData.subjectConfigs when configured
    const requiredSubjects: Array<{ key: string; name: string; thFull: number; prFull: number; hasTh: boolean; hasPr: boolean }> = [];
    if (examData.subjectConfigs && typeof examData.subjectConfigs === 'object') {
      for (const [sKey, cfg] of Object.entries<any>(examData.subjectConfigs)) {
        if (!cfg || cfg.enabled === false) continue;
        const thFull = Number(cfg.thFull ?? cfg.thFullMarks ?? 75);
        const prFull = Number(cfg.prFull ?? cfg.prFullMarks ?? 0);
        requiredSubjects.push({
          key: String(cfg.subjectKey || sKey).trim(),
          name: String(cfg.name || cfg.subject || sKey).trim(),
          thFull,
          prFull,
          hasTh: cfg.hasTh !== false && thFull > 0,
          hasPr: (cfg.hasPr === true || prFull > 0) && prFull > 0
        });
      }
    }

    const authoritativeSummaries: any[] = [];
    const incompleteErrors: string[] = [];
    const matchedResultsDocs: admin.firestore.QueryDocumentSnapshot[] = [];

    for (const studentUid of resolvedTargetUids) {
      const uData = studentsByUid.get(studentUid) || {};
      const studentName = String(uData.fullName || uData.name || studentUid).trim();
      const persistedDocSnaps = studentRecordsMap.get(studentUid) || [];
      const persistedDocs = persistedDocSnaps.map((d) => d.data() || {});

      if (persistedDocs.length === 0) {
        incompleteErrors.push(`Student ${studentName} has no persisted subject mark records.`);
        continue;
      }

      // Verify every required enabled subject in examData.subjectConfigs has a persisted record
      if (requiredSubjects.length > 0) {
        const presentKeys = new Set<string>();
        for (const rd of persistedDocs) {
          if (rd.subjectKey) presentKeys.add(String(rd.subjectKey).trim().toLowerCase());
          if (rd.subject) presentKeys.add(String(rd.subject).trim().toLowerCase());
        }
        const missingSubjs = requiredSubjects.filter(
          (reqSubj) =>
            !presentKeys.has(reqSubj.key.toLowerCase()) && !presentKeys.has(reqSubj.name.toLowerCase())
        );
        if (missingSubjs.length > 0) {
          incompleteErrors.push(
            `Student ${studentName} is missing required subject(s): ${missingSubjs.map((s) => s.name).join(', ')}.`
          );
          continue;
        }
      }

      const subjectOutputs = persistedDocs.map((rd) =>
        calculateSubjectResult(
          rd.subjectKey || rd.subject,
          rd.subject || rd.subjectKey,
          {
            theoryMarks: rd.thMarks ?? null,
            practicalMarks: rd.prMarks ?? null,
            isAbsentTheory: rd.thMarks === 'AB',
            isAbsentPractical: rd.prMarks === 'AB'
          },
          {
            hasTh: rd.hasTh !== false && (rd.thFull === undefined || Number(rd.thFull) > 0),
            hasPr: rd.hasPr === true && Number(rd.prFull || 0) > 0,
            thFullMarks: Number(rd.thFull ?? 75),
            thPassMarks: Number(rd.thPass ?? computeMinPassMarks(rd.thFull ?? 75)),
            prFullMarks: Number(rd.prFull ?? 0),
            prPassMarks: Number(rd.prPass ?? computeMinPassMarks(rd.prFull ?? 0))
          }
        )
      );

      // Guard against out-of-range marks (negative or exceeding full marks)
      const invalidRangeSubjects = persistedDocs.filter((rd) => {
        const thFull = Number(rd.thFull ?? 75);
        const prFull = Number(rd.prFull ?? 0);
        const thVal = rd.thMarks !== 'AB' && rd.thMarks !== null && rd.thMarks !== undefined && rd.thMarks !== '' ? Number(rd.thMarks) : null;
        const prVal = rd.prMarks !== 'AB' && rd.prMarks !== null && rd.prMarks !== undefined && rd.prMarks !== '' ? Number(rd.prMarks) : null;
        if (thVal !== null && (Number.isNaN(thVal) || thVal < 0 || thVal > thFull)) return true;
        if (prVal !== null && rd.hasPr === true && (Number.isNaN(prVal) || prVal < 0 || prVal > prFull)) return true;
        return false;
      });
      if (invalidRangeSubjects.length > 0) {
        incompleteErrors.push(
          `Student ${studentName} has invalid out-of-range marks in: ${invalidRangeSubjects.map((r) => r.subject || r.subjectKey).join(', ')}.`
        );
        continue;
      }

      const aggregate = calculateAggregateResult(normClass, subjectOutputs);
      if (aggregate.isIncomplete) {
        incompleteErrors.push(
          `Student ${studentName} has incomplete marks in: ${aggregate.incompleteSubjects.join(', ')}.`
        );
        continue;
      }

      const subjectsSnapshot: Record<string, any> = {};
      for (const so of subjectOutputs) {
        subjectsSnapshot[so.subjectName] = {
          thMarks: so.theoryMarks,
          prMarks: so.practicalMarks,
          thFull: so.thFullMarks,
          prFull: so.prFullMarks,
          fullMarks: so.totalFullMarks,
          obtained: so.totalObtainedMarks,
          theoryGrade: so.theoryGrade,
          practicalGrade: so.practicalGrade,
          subjectGrade: so.subjectGrade,
          subjectGradePoint: so.subjectGradePoint,
          isNg: so.isNg,
          failureReasons: so.failureReasons
        };
      }

      const resolvedRemark = resolveStudentRemark('', {
        isComplete: !aggregate.isIncomplete,
        evaluatedSubjectCount: subjectOutputs.length,
        overallStatus: aggregate.overallStatus,
        aggregatePercentage: aggregate.isNg ? null : aggregate.aggregatePercentage,
        aggregateGpa: aggregate.overallGpa,
        failedSubjects: aggregate.failedSubjects
      });

      matchedResultsDocs.push(...persistedDocSnaps);
      authoritativeSummaries.push({
        studentUid,
        studentId: String(uData.studentId || uData.permanentStudentId || '').trim(),
        permanentStudentId: String(uData.permanentStudentId || uData.studentId || '').trim(),
        registrationNo: String(uData.registrationNo || persistedDocs.find((pd: any) => pd.registrationNo)?.registrationNo || '').trim(),
        studentEmis: String(uData.studentEmis || '').trim(),
        studentName,
        rollNo: String(uData.rollNo || '').trim(),
        rollNumberSnapshot: String(uData.rollNo || '').trim(),
        totalMarks: aggregate.totalObtainedMarks,
        total: aggregate.totalObtainedMarks,
        fullTotal: aggregate.totalFullMarks,
        percentage: aggregate.isNg ? null : aggregate.aggregatePercentage,
        gpa: aggregate.overallGpa,
        gpaDisplayText: aggregate.gpaDisplayText,
        grade: aggregate.overallGrade,
        resultStatus: aggregate.overallStatus,
        overallStatus: aggregate.overallStatus,
        isNg: aggregate.isNg,
        failedSubjects: aggregate.failedSubjects,
        rank: null,
        isHistoricalSnapshot: false,
        attendance: Number(uData.attendance || 0),
        personalizedRemark: resolvedRemark,
        remarks: resolvedRemark,
        classTeacherRemark: resolvedRemark,
        subjects: subjectsSnapshot,
        templateSnapshot
      });
    }

    if (incompleteErrors.length > 0) {
      return {
        ok: false,
        statusCode: 400,
        code: 'INCOMPLETE_OR_INVALID_MARKS',
        error: `Publication blocked due to validation/completeness issues (${incompleteErrors.length}): ${incompleteErrors.slice(0, 3).join(' | ')}`,
        incompleteErrors
      };
    }

    return {
      ok: true,
      normClass,
      cleanSection,
      canonicalExamYearId,
      examName,
      workflowMode,
      preparationCycle,
      authoritativeSummaries,
      resultsDocs: matchedResultsDocs
    };
  }

  // --- ADMIN-ONLY BULK RESULT PUBLICATION ENDPOINT (Share Mode + Standalone Mode, Multi-Class Atomic) ---
  app.post('/api/results/publish-batch', rateLimiter(30, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const rawExamIds = Array.isArray(req.body?.examIds) ? req.body.examIds : [];
      const uniqueExamIds: string[] = Array.from(
        new Set(
          rawExamIds
            .map((id: any) => String(id || '').trim())
            .filter((id: string) => id.length > 0 && id.length <= 140)
        )
      );
      if (uniqueExamIds.length === 0) {
        return res.status(400).json({ error: 'Select at least one examination to publish.' });
      }
      if (uniqueExamIds.length > 50) {
        return res.status(400).json({ error: 'Bulk publication is limited to 50 examinations per batch.' });
      }

      const autoApproveStandalone = req.body?.autoApproveStandalone === true;
      const publicationBatchId =
        typeof req.body?.publicationBatchId === 'string' && /^[a-zA-Z0-9_-]{4,80}$/.test(req.body.publicationBatchId.trim())
          ? req.body.publicationBatchId.trim()
          : `batch_${crypto.randomUUID()}`;

      const db = getAdminDb();
      const batchDocRef = db.collection('publication_batches').doc(publicationBatchId);
      const startedAtIso = new Date().toISOString();

      // Atomic idempotency claim on publicationBatchId to block concurrent duplicate bulk requests
      const batchClaim = await db.runTransaction(async (txn) => {
        const snap = await txn.get(batchDocRef);
        if (snap.exists) {
          return { duplicate: true, existing: snap.data() || {} };
        }
        txn.create(batchDocRef, {
          publicationBatchId,
          status: 'IN_PROGRESS',
          requestedExamIds: uniqueExamIds,
          createdBy: adminUser.email,
          createdByUid: adminUser.uid,
          createdAt: startedAtIso,
          updatedAt: startedAtIso
        });
        return { duplicate: false };
      });

      if (batchClaim.duplicate) {
        return res.status(409).json({
          error: 'Duplicate bulk publication request for this publicationBatchId.',
          duplicate: true,
          publicationBatchId
        });
      }

      let templateSnapshot: any = null;
      try {
        const tplSnap = await db.collection('settings').doc('result_template').get();
        if (tplSnap.exists) templateSnapshot = tplSnap.data();
      } catch (_) {}

      const publishedExams: Array<{
        examId: string;
        examName: string;
        className: string;
        section: string;
        academicYear: string;
        workflowMode: string;
        preparationCycle: number;
        publishedStudentCount: number;
        publishedAt: string;
      }> = [];
      const rejectedExams: Array<{
        examId: string;
        examName: string;
        className: string;
        section: string;
        code: string;
        statusCode: number;
        reason: string;
      }> = [];

      for (const examId of uniqueExamIds) {
        const examRef = db.collection('exams').doc(examId);
        const examSnap = await examRef.get();
        if (!examSnap.exists) {
          rejectedExams.push({
            examId,
            examName: examId,
            className: '',
            section: '',
            code: 'NOT_FOUND',
            statusCode: 404,
            reason: 'Parent exam document not found.'
          });
          continue;
        }
        const examData = examSnap.data() || {};
        const validation = await validateExamForAuthoritativePublish({
          db,
          examId,
          examData,
          templateSnapshot,
          allowStandaloneDirectApproval: autoApproveStandalone
        });

        if (validation.ok === false) {
          rejectedExams.push({
            examId,
            examName: String(examData.name || examData.examType || examId),
            className: String(examData.class || examData.targetClass || ''),
            section: String(examData.section || examData.targetSection || 'A'),
            code: validation.code,
            statusCode: validation.statusCode,
            reason: validation.error
          });
          continue;
        }

        const publishedAtIso = new Date().toISOString();
        const txnOutcome: any = await db.runTransaction(async (txn) => {
          const freshSnap = await txn.get(examRef);
          const cur = freshSnap.data() || {};
          if (cur.status === 'PUBLISHED' || cur.published === true) {
            return { ok: false, statusCode: 409, code: 'ALREADY_PUBLISHED', error: 'Examination was already published by another concurrent request.' };
          }
          const curStatus = String(cur.status || 'DRAFT').toUpperCase();
          const curMode = String(cur.workflowMode || 'CONNECTED').toUpperCase();
          const canCommit =
            curStatus === 'APPROVED' ||
            (curMode === 'STANDALONE' && autoApproveStandalone && (curStatus === 'READY_FOR_REVIEW' || curStatus === 'DRAFT'));
          if (!canCommit) {
            return { ok: false, statusCode: 400, code: 'NOT_APPROVED', error: `Examination status changed to ${curStatus} before commit.` };
          }
          txn.update(examRef, {
            status: 'PUBLISHED',
            published: true,
            partialPublished: false,
            publishedAt: publishedAtIso,
            publishedBy: adminUser.email,
            publishedByUid: adminUser.uid,
            publicationBatchId,
            templateSnapshot,
            updatedAt: publishedAtIso
          });
          return { ok: true, data: cur };
        });

        if (!txnOutcome.ok) {
          rejectedExams.push({
            examId,
            examName: validation.examName,
            className: validation.normClass,
            section: validation.cleanSection,
            code: txnOutcome.code,
            statusCode: txnOutcome.statusCode,
            reason: txnOutcome.error
          });
          continue;
        }

        let writeBatch = db.batch();
        let opCount = 0;
        const commitIfFull = async () => {
          if (opCount >= 400) {
            await writeBatch.commit();
            writeBatch = db.batch();
            opCount = 0;
          }
        };

        for (const summary of validation.authoritativeSummaries) {
          const summaryRef = db.collection('resultSummary').doc(`${examId}_${summary.studentUid}`);
          writeBatch.set(
            summaryRef,
            {
              examId,
              examType: validation.examName,
              workflowMode: validation.workflowMode,
              ...summary,
              class: validation.normClass,
              section: validation.cleanSection,
              academicYear: validation.canonicalExamYearId,
              published: true,
              publishedAt: publishedAtIso,
              publicationBatchId
            },
            { merge: true }
          );
          opCount++;
          await commitIfFull();
        }

        for (const docSnap of validation.resultsDocs) {
          const rd = docSnap.data();
          writeBatch.update(docSnap.ref, { published: true, publishedAt: publishedAtIso });
          opCount++;
          await commitIfFull();
          if (rd.studentUid) {
            const secureRef = db.collection('results_secure').doc(rd.studentUid).collection('records').doc(docSnap.id);
            writeBatch.set(secureRef, { published: true, publishedAt: publishedAtIso }, { merge: true });
            opCount++;
            await commitIfFull();
          }
        }
        if (opCount > 0) await writeBatch.commit();

        publishedExams.push({
          examId,
          examName: validation.examName,
          className: validation.normClass,
          section: validation.cleanSection,
          academicYear: validation.canonicalExamYearId,
          workflowMode: validation.workflowMode,
          preparationCycle: validation.preparationCycle,
          publishedStudentCount: validation.authoritativeSummaries.length,
          publishedAt: publishedAtIso
        });
      }

      const completedAtIso = new Date().toISOString();
      if (publishedExams.length === 0) {
        await batchDocRef.set(
          {
            status: 'REJECTED',
            publishedExams: [],
            rejectedExams,
            totalPublishedStudents: 0,
            updatedAt: completedAtIso
          },
          { merge: true }
        );
        return res.status(400).json({
          success: false,
          publicationBatchId,
          publishedExams: [],
          rejectedExams,
          error: `None of the ${uniqueExamIds.length} selected examination(s) could be published. Review validation details.`
        });
      }

      const outboxEventId = `batch_${publicationBatchId}`;
      const totalPublishedStudents = publishedExams.reduce((acc, e) => acc + e.publishedStudentCount, 0);

      await db.collection('notification_outbox').doc(outboxEventId).set({
        eventId: outboxEventId,
        eventType: 'RESULT_PUBLICATION_BATCH',
        payload: {
          publicationBatchId,
          items: publishedExams.map((pe) => ({
            examId: pe.examId,
            examType: pe.examName,
            className: pe.className,
            section: pe.section,
            academicYear: pe.academicYear,
            preparationCycle: pe.preparationCycle
          }))
        },
        status: 'PENDING',
        attempts: 0,
        maxAttempts: 5,
        nextRetryAt: completedAtIso,
        createdAt: completedAtIso,
        updatedAt: completedAtIso,
        lastError: null
      });

      const batchStatus = rejectedExams.length > 0 ? 'PARTIAL_SUCCESS' : 'COMPLETED';
      await batchDocRef.set(
        {
          status: batchStatus,
          outboxEventId,
          publishedExams,
          rejectedExams,
          totalPublishedStudents,
          completedAt: completedAtIso,
          updatedAt: completedAtIso
        },
        { merge: true }
      );

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetId: publicationBatchId,
        action: 'EXAM_BATCH_PUBLISHED',
        category: 'academic',
        result: rejectedExams.length > 0 ? 'PARTIAL' : 'SUCCESS',
        reason: `Bulk published ${publishedExams.length}/${uniqueExamIds.length} exam(s) (${totalPublishedStudents} students) in batch ${publicationBatchId}`
      });

      // Bounded inline outbox flush (never delays or fails HTTP publication response on slow/failing email provider)
      const isLocalTestEnv = process.env.NODE_ENV === 'test' || process.env.USE_FIREBASE_EMULATOR === 'true';
      const minInlineMs = isLocalTestEnv ? 20 : 1000;
      const inlineTimeoutMs = Math.max(minInlineMs, Math.min(15000, Number(process.env.OUTBOX_INLINE_FLUSH_MS || 8000)));
      let outboxProcessedInline = false;
      try {
        let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
        const flag = await Promise.race([
          processNotificationOutbox({ targetEventId: outboxEventId }).then(() => 'DONE'),
          new Promise<string>((resolve) => {
            timeoutHandle = setTimeout(() => resolve('TIMEOUT'), inlineTimeoutMs);
          })
        ]);
        if (timeoutHandle) clearTimeout(timeoutHandle);
        outboxProcessedInline = flag === 'DONE';
      } catch (outboxErr: any) {
        console.warn('[OUTBOX] Inline batch publish flush warning:', outboxErr?.message || outboxErr);
      }

      return res.json({
        success: true,
        partialSuccess: rejectedExams.length > 0,
        status: batchStatus,
        publicationBatchId,
        outboxEventId,
        outboxProcessedInline,
        totalPublishedStudents,
        publishedExams,
        rejectedExams,
        message:
          rejectedExams.length > 0
            ? `Published ${publishedExams.length} examination(s); ${rejectedExams.length} rejected due to validation.`
            : `Published all ${publishedExams.length} examination(s) successfully.`
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/results/publish-batch:', err);
      return res.status(500).json({ error: 'Internal server error during bulk publication: ' + err.message });
    }
  });

  // --- ADMIN-ONLY STANDALONE SINGLE-STUDENT RESULT PUBLICATION ENDPOINT (Same Common Digest Engine) ---
  app.post('/api/results/publish-student', rateLimiter(30, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const examId = String(req.body?.examId || '').trim();
      const studentUid = String(req.body?.studentUid || '').trim();
      if (!examId || !studentUid) {
        return res.status(400).json({ error: 'Missing required parameters (examId, studentUid).' });
      }

      const db = getAdminDb();
      const examRef = db.collection('exams').doc(examId);
      const examSnap = await examRef.get();
      if (!examSnap.exists) {
        return res.status(404).json({ error: 'Parent exam document not found.' });
      }
      const examData = examSnap.data() || {};

      let templateSnapshot: any = null;
      try {
        const tplSnap = await db.collection('settings').doc('result_template').get();
        if (tplSnap.exists) templateSnapshot = tplSnap.data();
      } catch (_) {}

      const validation = await validateExamForAuthoritativePublish({
        db,
        examId,
        examData,
        templateSnapshot,
        targetStudentUids: [studentUid],
        allowStandaloneDirectApproval: true
      });

      if (validation.ok === false) {
        return res.status(validation.statusCode).json({ error: validation.error, code: validation.code });
      }

      const summary = validation.authoritativeSummaries[0];
      if (!summary) {
        return res.status(400).json({ error: 'Unable to compute authoritative result for this student.' });
      }

      const summaryRef = db.collection('resultSummary').doc(`${examId}_${studentUid}`);
      const publishedAtIso = new Date().toISOString();
      const publicationBatchId =
        typeof req.body?.publicationBatchId === 'string' && /^[a-zA-Z0-9_-]{4,80}$/.test(req.body.publicationBatchId.trim())
          ? req.body.publicationBatchId.trim()
          : `batch_${crypto.randomUUID()}`;

      // Atomic duplicate guard per student & preparationCycle
      const txnGuard = await db.runTransaction(async (txn) => {
        const existingSummary = await txn.get(summaryRef);
        const existingData = existingSummary.exists ? existingSummary.data() || {} : {};
        if (
          existingData.published === true &&
          Number(existingData.preparationCycle || 1) >= validation.preparationCycle
        ) {
          return { duplicate: true };
        }
        txn.set(
          summaryRef,
          {
            examId,
            examType: validation.examName,
            workflowMode: validation.workflowMode,
            ...summary,
            class: validation.normClass,
            section: validation.cleanSection,
            academicYear: validation.canonicalExamYearId,
            preparationCycle: validation.preparationCycle,
            published: true,
            publishedAt: publishedAtIso,
            publicationBatchId
          },
          { merge: true }
        );
        txn.update(examRef, {
          partialPublished: true,
          publishedStudentUids: FieldValue.arrayUnion(studentUid),
          lastPartialPublishedAt: publishedAtIso,
          updatedAt: publishedAtIso
        });
        return { duplicate: false };
      });

      if (txnGuard.duplicate) {
        return res.status(409).json({
          error: 'This student result has already been published for the current examination cycle.'
        });
      }

      const writeBatch = db.batch();
      for (const docSnap of validation.resultsDocs) {
        writeBatch.update(docSnap.ref, { published: true, publishedAt: publishedAtIso });
        const secureRef = db.collection('results_secure').doc(studentUid).collection('records').doc(docSnap.id);
        writeBatch.set(secureRef, { published: true, publishedAt: publishedAtIso }, { merge: true });
      }

      const outboxEventId = `pub_stu_${examId}_c${validation.preparationCycle}_${studentUid}`.replace(/[^a-zA-Z0-9_-]/g, '_');
      writeBatch.set(db.collection('notification_outbox').doc(outboxEventId), {
        eventId: outboxEventId,
        eventType: 'RESULT_PUBLICATION_BATCH',
        payload: {
          publicationBatchId,
          items: [
            {
              examId,
              examType: validation.examName,
              className: validation.normClass,
              section: validation.cleanSection,
              academicYear: validation.canonicalExamYearId,
              preparationCycle: validation.preparationCycle,
              studentUids: [studentUid]
            }
          ]
        },
        status: 'PENDING',
        attempts: 0,
        maxAttempts: 5,
        nextRetryAt: publishedAtIso,
        createdAt: publishedAtIso,
        updatedAt: publishedAtIso,
        lastError: null
      });
      await writeBatch.commit();

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetId: `${examId}_${studentUid}`,
        action: 'STUDENT_RESULT_PUBLISHED',
        category: 'academic',
        result: 'SUCCESS',
        reason: `Published individual Standalone result for ${summary.studentName} (${examId}, cycle ${validation.preparationCycle})`
      });

      const isLocalTestEnv = process.env.NODE_ENV === 'test' || process.env.USE_FIREBASE_EMULATOR === 'true';
      const minInlineMs = isLocalTestEnv ? 20 : 1000;
      const inlineTimeoutMs = Math.max(minInlineMs, Math.min(15000, Number(process.env.OUTBOX_INLINE_FLUSH_MS || 8000)));
      let outboxProcessedInline = false;
      try {
        let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
        const flag = await Promise.race([
          processNotificationOutbox({ targetEventId: outboxEventId }).then(() => 'DONE'),
          new Promise<string>((resolve) => {
            timeoutHandle = setTimeout(() => resolve('TIMEOUT'), inlineTimeoutMs);
          })
        ]);
        if (timeoutHandle) clearTimeout(timeoutHandle);
        outboxProcessedInline = flag === 'DONE';
      } catch (outboxErr: any) {
        console.warn('[OUTBOX] Inline single-student publish flush warning:', outboxErr?.message || outboxErr);
      }

      return res.json({
        success: true,
        examId,
        studentUid,
        studentName: summary.studentName,
        publicationBatchId,
        outboxEventId,
        outboxProcessedInline,
        publishedAt: publishedAtIso,
        message: 'Student result published successfully.'
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/results/publish-student:', err);
      return res.status(500).json({ error: 'Internal server error publishing student result: ' + err.message });
    }
  });

  // --- ADMIN-ONLY BULK PUBLICATION & DIGEST HUB OVERVIEW ---
  app.get('/api/results/publication-hub', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const db = getAdminDb();
      const [examsSnap, resultsSnap, usersSnap, batchesSnap, digestsSnap] = await Promise.all([
        db.collection('exams').get(),
        db.collection('results').get(),
        db.collection('users').where('role', '==', 'student').get(),
        db.collection('publication_batches').get(),
        db.collection('guardian_email_digests').get()
      ]);

      const resultsByExam = new Map<string, Map<string, any[]>>();
      for (const rDoc of resultsSnap.docs) {
        const rd = rDoc.data() || {};
        const eid = String(rd.examId || '').trim();
        const suid = String(rd.studentUid || '').trim();
        if (!eid || !suid) continue;
        if (!resultsByExam.has(eid)) resultsByExam.set(eid, new Map());
        const stuMap = resultsByExam.get(eid)!;
        if (!stuMap.has(suid)) stuMap.set(suid, []);
        stuMap.get(suid)!.push(rd);
      }

      const activeStudents = usersSnap.docs
        .map((d) => ({ uid: d.id, ...(d.data() || {}) } as Record<string, any>))
        .filter((u) => {
          if (u.deleted === true || u.active === false) return false;
          const st = String(u.status || '').trim().toUpperCase();
          return !st || !NON_ELIGIBLE_STUDENT_STATUSES.has(st);
        });

      const examItems: any[] = [];
      const academicYearSet = new Set<string>();

      for (const eDoc of examsSnap.docs) {
        const ed = eDoc.data() || {};
        const examId = eDoc.id;
        const normClass = normalizeClass(String(ed.class || ed.targetClass || '')).trim();
        const cleanSection = getCanonicalSection(ed.section || ed.targetSection || 'A');
        const year = resolveCanonicalAcademicYearId(ed) || extractCanonicalYear(ed) || '';
        if (year) academicYearSet.add(year);
        const workflowMode = String(ed.workflowMode || 'CONNECTED').trim().toUpperCase();
        const rawStatus = String(ed.status || 'DRAFT').trim().toUpperCase();
        const isPublished = ed.published === true || rawStatus === 'PUBLISHED';
        const isPartial = !isPublished && ed.partialPublished === true;

        const isAllSec = cleanSection.toLowerCase() === 'all';
        const classStudents = activeStudents.filter((u) => {
          const uCls = normalizeClass(String(u.class || u.currentClass || '')).trim().toLowerCase();
          const uSec = getCanonicalSection(u.section || u.currentSection || 'A').toLowerCase();
          const uYear = extractCanonicalYear(u);
          if (year && uYear && uYear !== year) return false;
          return uCls === normClass.toLowerCase() && (isAllSec || uSec === cleanSection.toLowerCase());
        });

        const stuMarksMap = resultsByExam.get(examId) || new Map<string, any[]>();
        const enabledConfigs =
          ed.subjectConfigs && typeof ed.subjectConfigs === 'object'
            ? Object.entries<any>(ed.subjectConfigs).filter(([, cfg]) => cfg && cfg.enabled !== false)
            : [];

        const targetUids = new Set<string>([...classStudents.map((s) => s.uid), ...stuMarksMap.keys()]);
        let completeStudents = 0;
        let incompleteStudents = 0;

        for (const uid of targetUids) {
          const docs = stuMarksMap.get(uid) || [];
          if (docs.length === 0) {
            incompleteStudents++;
            continue;
          }
          if (enabledConfigs.length > 0) {
            const keys = new Set<string>();
            for (const rd of docs) {
              if (rd.subjectKey) keys.add(String(rd.subjectKey).trim().toLowerCase());
              if (rd.subject) keys.add(String(rd.subject).trim().toLowerCase());
            }
            const missingAny = enabledConfigs.some(([k, cfg]) => {
              const nm = String(cfg.name || cfg.subject || k).trim().toLowerCase();
              return !keys.has(String(cfg.subjectKey || k).trim().toLowerCase()) && !keys.has(nm);
            });
            if (missingAny) {
              incompleteStudents++;
              continue;
            }
          }
          const outputs = docs.map((rd) =>
            calculateSubjectResult(
              rd.subjectKey || rd.subject,
              rd.subject || rd.subjectKey,
              {
                theoryMarks: rd.thMarks ?? null,
                practicalMarks: rd.prMarks ?? null,
                isAbsentTheory: rd.thMarks === 'AB',
                isAbsentPractical: rd.prMarks === 'AB'
              },
              {
                hasTh: rd.hasTh !== false && (rd.thFull === undefined || Number(rd.thFull) > 0),
                hasPr: rd.hasPr === true && Number(rd.prFull || 0) > 0,
                thFullMarks: Number(rd.thFull ?? 75),
                thPassMarks: Number(rd.thPass ?? computeMinPassMarks(rd.thFull ?? 75)),
                prFullMarks: Number(rd.prFull ?? 0),
                prPassMarks: Number(rd.prPass ?? computeMinPassMarks(rd.prFull ?? 0))
              }
            )
          );
          const agg = calculateAggregateResult(normClass, outputs);
          if (agg.isIncomplete) incompleteStudents++;
          else completeStudents++;
        }

        let readinessStatus: 'PUBLISHED' | 'READY' | 'PARTIAL_PUBLISHED' | 'DRAFT' | 'INCOMPLETE' = 'DRAFT';
        let validationReason = '';

        if (isPublished) {
          readinessStatus = 'PUBLISHED';
        } else if (targetUids.size === 0) {
          readinessStatus = 'INCOMPLETE';
          validationReason = 'No enrolled students or mark sheets found.';
        } else if (incompleteStudents > 0) {
          readinessStatus = isPartial ? 'PARTIAL_PUBLISHED' : 'INCOMPLETE';
          validationReason = `${incompleteStudents} of ${targetUids.size} student(s) have missing or incomplete marks.`;
        } else if (rawStatus === 'APPROVED' || workflowMode === 'STANDALONE') {
          readinessStatus = 'READY';
        } else {
          readinessStatus = 'DRAFT';
          validationReason = `Requires Admin Approval before publication (current status: ${rawStatus}).`;
        }

        examItems.push({
          examId,
          examName: String(ed.name || ed.examType || ed.terminalExamType || examId).trim(),
          className: normClass,
          section: cleanSection,
          academicYear: year,
          workflowMode,
          rawStatus,
          readinessStatus,
          canBulkPublish: readinessStatus === 'READY',
          validationReason,
          canonicalExamCycleKey: resolveCanonicalExamCycleKey({
            academicYear: year,
            examName: ed.name,
            examType: ed.examType,
            terminalExamType: ed.terminalExamType,
            category: ed.category
          }),
          preparationCycle: Math.max(1, Number(ed.preparationCycle || 1)),
          totalStudents: targetUids.size,
          completeStudents,
          incompleteStudents,
          publishedAt: ed.publishedAt || null
        });
      }

      examItems.sort((a, b) => {
        const order: Record<string, number> = { READY: 0, PARTIAL_PUBLISHED: 1, DRAFT: 2, INCOMPLETE: 3, PUBLISHED: 4 };
        const diff = (order[a.readinessStatus] ?? 9) - (order[b.readinessStatus] ?? 9);
        if (diff !== 0) return diff;
        return a.className.localeCompare(b.className, undefined, { numeric: true });
      });

      const digestStats = {
        totalDigests: 0,
        waitingForSiblings: 0,
        processing: 0,
        accepted: 0,
        failed: 0,
        bounced: 0,
        unconfigured: 0,
        haltedUnpublished: 0
      };
      for (const dDoc of digestsSnap.docs) {
        const dd = dDoc.data() || {};
        digestStats.totalDigests++;
        const st = String(dd.status || '').toUpperCase();
        if (st === 'WAITING_FOR_SIBLINGS') digestStats.waitingForSiblings++;
        else if (st === 'PROCESSING') digestStats.processing++;
        else if (st === 'ACCEPTED') digestStats.accepted++;
        else if (st === 'FAILED') digestStats.failed++;
        else if (st === 'BOUNCED') digestStats.bounced++;
        else if (st === 'UNCONFIGURED') digestStats.unconfigured++;
        else if (st === 'HALTED_UNPUBLISHED') digestStats.haltedUnpublished++;
      }

      const batches = batchesSnap.docs
        .map((d) => {
          const b = d.data() || {};
          return {
            publicationBatchId: d.id,
            status: b.status || 'UNKNOWN',
            createdAt: b.createdAt || null,
            completedAt: b.completedAt || null,
            publishedCount: Array.isArray(b.publishedExams) ? b.publishedExams.length : 0,
            rejectedCount: Array.isArray(b.rejectedExams) ? b.rejectedExams.length : 0,
            totalPublishedStudents: Number(b.totalPublishedStudents || 0),
            digestSummary: b.digestSummary || null
          };
        })
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
        .slice(0, 20);

      return res.json({
        success: true,
        exams: examItems,
        batches,
        digestStats,
        academicYears: Array.from(academicYearSet).sort().reverse()
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/results/publication-hub:', err);
      return res.status(500).json({ error: 'Failed to load publication hub: ' + err.message });
    }
  });

  // Trusted Admin-Only Unpublish / Reopen Endpoint (Owner Policy #5: Mandatory Audit Reason)
  app.post('/api/results/unpublish', rateLimiter(20, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const { examId, reason } = req.body || {};
      const cleanReason = String(reason || '').trim();
      if (!examId || cleanReason.length < 10) {
        return res.status(400).json({
          error: 'Unpublishing a published examination requires examId and a detailed audit reason (minimum 10 characters).'
        });
      }

      const db = getAdminDb();
      const examRef = db.collection('exams').doc(examId);
      const nowIso = new Date().toISOString();

      const txnResult: any = await db.runTransaction(async (transaction) => {
        const examSnap = await transaction.get(examRef);
        if (!examSnap.exists) {
          return { statusCode: 404, error: 'Examination document not found.' };
        }
        const examData = examSnap.data() || {};
        if (examData.published !== true && examData.status !== 'PUBLISHED' && examData.partialPublished !== true) {
          return { statusCode: 400, error: 'Examination is not currently published.' };
        }

        const nextPreparationCycle = Number(examData.preparationCycle || 1) + 1;
        transaction.update(examRef, {
          status: 'DRAFT',
          published: false,
          partialPublished: false,
          preparationCycle: nextPreparationCycle,
          unpublishedAt: nowIso,
          unpublishedBy: adminUser.email,
          unpublishedByUid: adminUser.uid,
          unpublishReason: cleanReason,
          updatedAt: nowIso,
          updatedBy: adminUser.email,
          updatedByUid: adminUser.uid
        });
        return { statusCode: 200, data: { ...examData, preparationCycle: nextPreparationCycle } };
      });

      if (txnResult.error) {
        return res.status(txnResult.statusCode || 400).json({ error: txnResult.error });
      }

      const examMeta = txnResult.data || {};
      const examLabel = String(examMeta.name || examMeta.type || examMeta.examType || examId);
      const examClass = String(examMeta.class || '');
      const examSection = String(examMeta.section || 'A');
      const examYear = String(examMeta.academicYear || '');
      const prevExamStatus = String(examMeta.status || (examMeta.published ? 'PUBLISHED' : 'UNKNOWN'));

      // Revert published flag and status on resultSummary, results, and results_secure immediately
      let batch = db.batch();
      let opCount = 0;
      const updatedSummaryIds = new Set<string>();
      const commitIfFull = async () => {
        if (opCount >= 400) {
          await batch.commit();
          batch = db.batch();
          opCount = 0;
        }
      };

      const summariesSnap = await db.collection('resultSummary').where('examId', '==', examId).get();
      for (const sDoc of summariesSnap.docs) {
        updatedSummaryIds.add(sDoc.id);
        batch.update(sDoc.ref, { published: false, status: 'DRAFT', unpublishedAt: nowIso });
        opCount++;
        await commitIfFull();
      }

      // Sweep any legacy resultSummary docs that share the exact same class + examType + academicYear
      if (examClass && examLabel) {
        try {
          const fallbackSummaries = await db
            .collection('resultSummary')
            .where('class', '==', examClass)
            .where('published', '==', true)
            .get();
          for (const sDoc of fallbackSummaries.docs) {
            if (updatedSummaryIds.has(sDoc.id)) continue;
            const sd = sDoc.data() || {};
            const sameExam =
              String(sd.examId || '') === examId ||
              (String(sd.examType || '').toLowerCase() === examLabel.toLowerCase() &&
                (!examYear || !sd.academicYear || String(sd.academicYear) === examYear) &&
                (!sd.section || String(sd.section).toUpperCase() === examSection.toUpperCase()));
            if (sameExam) {
              updatedSummaryIds.add(sDoc.id);
              batch.update(sDoc.ref, { published: false, status: 'DRAFT', unpublishedAt: nowIso });
              opCount++;
              await commitIfFull();
            }
          }
        } catch (sweepErr) {
          console.warn('[UNPUBLISH] Fallback summary sweep skipped:', sweepErr);
        }
      }

      const resultsSnap = await db.collection('results').where('examId', '==', examId).get();
      for (const rDoc of resultsSnap.docs) {
        const rd = rDoc.data();
        batch.update(rDoc.ref, { published: false, status: 'DRAFT', unpublishedAt: nowIso });
        opCount++;
        await commitIfFull();

        if (rd.studentUid) {
          const secureRef = db.collection('results_secure').doc(rd.studentUid).collection('records').doc(rDoc.id);
          batch.set(secureRef, { published: false, status: 'DRAFT', unpublishedAt: nowIso }, { merge: true });
          opCount++;
          await commitIfFull();
        }
      }

      if (opCount > 0) {
        await batch.commit();
      }

      const targetDisplayName = `${examLabel}${examClass ? ` — Class ${examClass} (${examSection})` : ''}${examYear ? ` • ${examYear} BS` : ''}`;

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'examination',
        targetId: examId,
        targetName: targetDisplayName,
        studentName: targetDisplayName,
        studentClass: examClass || '-',
        academicYear: examYear,
        previousValue: `${prevExamStatus} (Locked & Visible to Students)`,
        newValue: 'DRAFT (Unpublished & Reopened for Corrections)',
        beforeState: {
          examId,
          status: prevExamStatus,
          published: true,
          publishedAt: examMeta.publishedAt || null,
        },
        afterState: {
          examId,
          status: 'DRAFT',
          published: false,
          unpublishedAt: nowIso,
          unpublishReason: cleanReason,
          revertedSummaries: updatedSummaryIds.size,
          revertedResults: resultsSnap.size,
        },
        action: 'EXAM_UNPUBLISHED',
        category: 'academic',
        result: 'SUCCESS',
        reason: `Unpublished & reopened ${targetDisplayName} by Admin. Audit reason: ${cleanReason}`
      });

      return res.json({
        success: true,
        examId,
        status: 'DRAFT',
        published: false,
        preparationCycle: Number(examMeta.preparationCycle || 2),
        revertedSummaries: updatedSummaryIds.size,
        revertedResults: resultsSnap.size,
        unpublishedAt: nowIso,
        message: 'Examination has been unpublished and reopened for editing.'
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/results/unpublish:', err);
      return res.status(500).json({ error: 'Internal server error unpublishing examination: ' + err.message });
    }
  });

  // Trusted Endpoint: Scoped Published Results Read for Authenticated Students, Parents, Teachers, and Admins (C2)
  function validateStudentQueryParam(rawQuery: any): { valid: boolean; value: string } {
    if (rawQuery === undefined || rawQuery === null || rawQuery === '') {
      return { valid: true, value: '' };
    }
    if (typeof rawQuery !== 'string') {
      return { valid: false, value: '' };
    }
    const v = rawQuery.trim();
    if (!v) return { valid: true, value: '' };
    if (v.length > 128 || v.includes('/') || v.includes('\\') || v.includes('..') || /[\x00-\x1f\x7f\s]/.test(v)) {
      return { valid: false, value: '' };
    }
    if (!/^[a-zA-Z0-9_.@:-]+$/.test(v)) {
      return { valid: false, value: '' };
    }
    return { valid: true, value: v };
  }

  async function resolvePortalStudentAccess(
    db: admin.firestore.Firestore,
    authUser: ServerCaller,
    requestedQuery: string,
    endpointKind: 'results' | 'notices'
  ): Promise<
    | { ok: true; targetUid: string | null; resolvedProfile: Record<string, any> }
    | { ok: false; status: number; error: string }
  > {
    if (authUser.role === 'student') {
      const children: any[] = Array.isArray(authUser.userData?.children) ? authUser.userData.children : [];
      const ownIdentifiers = new Set(
        [
          authUser.uid,
          authUser.userData?.studentId,
          authUser.userData?.permanentStudentId
        ]
          .filter(Boolean)
          .map((v: any) => String(v).trim())
      );

      if (!requestedQuery || ownIdentifiers.has(requestedQuery)) {
        return { ok: true, targetUid: authUser.uid, resolvedProfile: authUser.userData || {} };
      }

      const matchedChild = children.find(
        (c: any) =>
          String(c?.studentUid || '').trim() === requestedQuery ||
          String(c?.studentId || '').trim() === requestedQuery
      );
      if (!matchedChild) {
        return {
          ok: false,
          status: 403,
          error:
            endpointKind === 'results'
              ? 'Forbidden: Students may only access their own published results.'
              : 'Forbidden: Students and guardians may only access publication notices for their own linked student record.'
        };
      }
      if (matchedChild.studentUid) {
        const childUid = String(matchedChild.studentUid).trim();
        const childSnap = await db.collection('users').doc(childUid).get();
        return {
          ok: true,
          targetUid: childUid,
          resolvedProfile: childSnap.exists ? childSnap.data() || {} : {}
        };
      }
      const childUserSnap = await db.collection('users').where('studentId', '==', requestedQuery).limit(1).get();
      if (childUserSnap.empty) {
        return { ok: true, targetUid: null, resolvedProfile: {} };
      }
      return {
        ok: true,
        targetUid: childUserSnap.docs[0].id,
        resolvedProfile: childUserSnap.docs[0].data() || {}
      };
    }

    if (authUser.role !== 'admin' && authUser.role !== 'teacher') {
      return { ok: false, status: 403, error: 'Forbidden: Unsupported role.' };
    }

    if (!requestedQuery) {
      if (authUser.role === 'teacher') {
        return { ok: false, status: 400, error: 'Missing required studentId parameter.' };
      }
      return { ok: true, targetUid: authUser.uid, resolvedProfile: authUser.userData || {} };
    }

    // Authoritative student lookup in Firestore (never trust client query string as proof of authorization)
    let resolvedUid: string | null = null;
    let resolvedProfile: Record<string, any> = {};

    const directSnap = await db.collection('users').doc(requestedQuery).get();
    if (directSnap.exists && String(directSnap.data()?.role || '').toLowerCase() === 'student') {
      resolvedUid = directSnap.id;
      resolvedProfile = directSnap.data() || {};
    } else {
      const byIdSnap = await db.collection('users').where('studentId', '==', requestedQuery).where('role', '==', 'student').limit(1).get();
      if (!byIdSnap.empty) {
        resolvedUid = byIdSnap.docs[0].id;
        resolvedProfile = byIdSnap.docs[0].data() || {};
      } else {
        const byPermSnap = await db.collection('users').where('permanentStudentId', '==', requestedQuery).where('role', '==', 'student').limit(1).get();
        if (!byPermSnap.empty) {
          resolvedUid = byPermSnap.docs[0].id;
          resolvedProfile = byPermSnap.docs[0].data() || {};
        } else {
          const byRollSnap = await db.collection('users').where('rollNo', '==', requestedQuery).where('role', '==', 'student').limit(1).get();
          if (!byRollSnap.empty) {
            resolvedUid = byRollSnap.docs[0].id;
            resolvedProfile = byRollSnap.docs[0].data() || {};
          }
        }
      }
    }

    if (authUser.role === 'admin') {
      return { ok: true, targetUid: resolvedUid, resolvedProfile };
    }

    // Strict server-side Teacher authorization check against authoritative student enrollments & profile
    // Never leak student existence to unauthorized teachers (uniform 403 Forbidden)
    if (!resolvedUid) {
      return {
        ok: false,
        status: 403,
        error: 'Forbidden: You are not authorized to access this student record.'
      };
    }

    const INVALID_ENROLLMENT_STATUSES = new Set(['deleted', 'cancelled', 'canceled', 'invalid', 'rejected', 'draft']);
    const enrollmentSnap = await db.collection('student_enrollments').where('studentUid', '==', resolvedUid).get();
    const authoritativeScopes: Array<{ className: string; section: string; academicYear: string }> = [];

    for (const eDoc of enrollmentSnap.docs) {
      const ed = eDoc.data() || {};
      if (ed.deleted === true) continue;
      if (String(ed.studentUid || '').trim() !== resolvedUid) continue;
      const st = String(ed.status || '').trim().toLowerCase();
      if (st && INVALID_ENROLLMENT_STATUSES.has(st)) continue;
      const eClass = normalizeClass(String(ed.class || ed.className || '')).trim();
      const eSec = String(ed.section || 'A').trim() || 'A';
      const eYear =
        parseAndValidateAcademicYear(String(ed.canonicalAcademicYearId || ed.academicYear || ed.bsYear || '')) ||
        String(ed.canonicalAcademicYearId || ed.academicYear || ed.bsYear || '').trim();
      if (eClass && eYear) {
        authoritativeScopes.push({ className: eClass, section: eSec, academicYear: eYear });
      }
    }

    // Include authoritative user profile scope when enrollment docs are absent or alongside current enrollment
    if (resolvedProfile.deleted !== true) {
      const pClass = normalizeClass(String(resolvedProfile.class || resolvedProfile.currentClass || '')).trim();
      const pSec = String(resolvedProfile.section || resolvedProfile.currentSection || 'A').trim() || 'A';
      const pYear =
        parseAndValidateAcademicYear(String(resolvedProfile.canonicalAcademicYearId || resolvedProfile.academicYear || '')) ||
        String(resolvedProfile.canonicalAcademicYearId || resolvedProfile.academicYear || '').trim();
      if (pClass && pYear) {
        authoritativeScopes.push({ className: pClass, section: pSec, academicYear: pYear });
      }
    }

    const teacherAuthorizedForAnyScope = authoritativeScopes.some(
      (scope) =>
        isStrictClassTeacherAuthorized(authUser.userData, scope.className, scope.section, scope.academicYear) ||
        isStrictSubjectTeacherAuthorized(authUser.userData, scope.className, scope.section, scope.academicYear)
    );

    if (!teacherAuthorizedForAnyScope) {
      return {
        ok: false,
        status: 403,
        error: 'Forbidden: You are not authorized to access this student record.'
      };
    }

    return { ok: true, targetUid: resolvedUid, resolvedProfile };
  }

  app.get('/api/student/published-results', rateLimiter(120, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res);
      if (!authUser) return;

      const parsedQuery = validateStudentQueryParam(req.query.studentId);
      if (!parsedQuery.valid) {
        return res.status(400).json({ error: 'Invalid studentId query parameter format.' });
      }

      const db = getAdminDb();
      const access = await resolvePortalStudentAccess(db, authUser, parsedQuery.value, 'results');
      if (access.ok === false) {
        return res.status(access.status).json({ error: access.error });
      }
      if (!access.targetUid) {
        return res.json({ success: true, targetUid: null, results: [], activeTemplate: null });
      }

      const targetUid = access.targetUid;
      const resolvedProfile = access.resolvedProfile;

      const [examsSnap, secureSnap, summarySnap, activeTplSnap] = await Promise.all([
        db.collection('exams').get(),
        db.collection('results_secure').doc(targetUid).collection('records').where('published', '==', true).get(),
        db.collection('resultSummary').where('studentUid', '==', targetUid).where('published', '==', true).get(),
        db.collection('settings').doc('result_template').get()
      ]);

      const examMap = new Map<string, any>();
      for (const eDoc of examsSnap.docs) {
        examMap.set(eDoc.id, { id: eDoc.id, ...(eDoc.data() || {}) });
      }

      const isPublishedExamAllowed = (examId: string) => {
        const ex = examMap.get(examId);
        if (!ex) return true; // Synthetic standalone/unit summary docs with no parent exam doc remain readable if published === true
        if (ex.published === true && ex.status === 'PUBLISHED') return true;
        if (ex.partialPublished === true && String(ex.status || '').toUpperCase() !== 'UNPUBLISHED') return true;
        return false;
      };

      const isTeacherAllowedForExam = (exClass: string, exSec: string, exYear: string) => {
        if (authUser.role !== 'teacher') return true;
        if (!exClass || !exYear) return false;
        return (
          isStrictClassTeacherAuthorized(authUser.userData, exClass, exSec, exYear) ||
          isStrictSubjectTeacherAuthorized(authUser.userData, exClass, exSec, exYear)
        );
      };

      const isTeacherAllowedForSubject = (exClass: string, exSec: string, exYear: string, subjectNameOrKey: string) => {
        if (authUser.role !== 'teacher') return true;
        if (isStrictClassTeacherAuthorized(authUser.userData, exClass, exSec, exYear)) return true;
        return isStrictSubjectTeacherAuthorized(authUser.userData, exClass, exSec, exYear, subjectNameOrKey);
      };

      const recordsByExam: Record<string, any> = {};
      for (const rDoc of secureSnap.docs) {
        const d = rDoc.data() || {};
        const eid = String(d.examId || `${d.subjectKey || 'exam'}_${d.academicYear || ''}`);
        if (!isPublishedExamAllowed(eid)) continue;
        const exMeta = examMap.get(eid);
        const exCls = String(exMeta?.class || d.class || resolvedProfile?.class || '');
        const exSec = String(exMeta?.section || d.section || resolvedProfile?.section || 'A');
        const exYr = String(exMeta?.canonicalAcademicYearId || exMeta?.academicYear || d.canonicalAcademicYearId || d.academicYear || '');
        if (!isTeacherAllowedForExam(exCls, exSec, exYr)) continue;
        const subjLabel = String(d.subject || d.subjectKey || '').trim();
        if (!isTeacherAllowedForSubject(exCls, exSec, exYr, subjLabel) && !isTeacherAllowedForSubject(exCls, exSec, exYr, String(d.subjectKey || ''))) {
          continue;
        }

        if (!recordsByExam[eid]) {
          recordsByExam[eid] = {
            examId: eid,
            examType: d.examType || exMeta?.name || exMeta?.examType || eid.split('_')[0].replace(/_/g, ' '),
            academicYear: exYr,
            class: exCls,
            section: exSec,
            studentName: d.studentName || resolvedProfile?.fullName || '',
            rollNo: d.rollNo || d.rollNumberSnapshot || resolvedProfile?.rollNo || '',
            registrationNo: d.registrationNo || resolvedProfile?.registrationNo || '',
            subjects: {}
          };
        }
        recordsByExam[eid].subjects[d.subject] = {
          fullMarks: d.fullMarks || ((Number(d.thFull || 0) + Number(d.prFull || 0)) || 100),
          obtained: d.marks,
          thMarks: d.thMarks,
          prMarks: d.prMarks,
          thFull: d.thFull,
          prFull: d.prFull,
          thPass: d.thPass,
          prPass: d.prPass
        };
      }

      const summaryMap = new Map<string, any>();
      for (const sDoc of summarySnap.docs) {
        const sd = sDoc.data() || {};
        const eid = String(sd.examId || '').trim();
        if (!eid || !isPublishedExamAllowed(eid)) continue;
        const exMeta = examMap.get(eid);
        const exCls = String(exMeta?.class || sd.class || '');
        const exSec = String(exMeta?.section || sd.section || 'A');
        const exYr = String(exMeta?.canonicalAcademicYearId || exMeta?.academicYear || sd.canonicalAcademicYearId || sd.academicYear || '');
        if (!isTeacherAllowedForExam(exCls, exSec, exYr)) continue;
        summaryMap.set(eid, sd);

        if (!recordsByExam[eid] && sd.subjects && typeof sd.subjects === 'object') {
          const filteredSubjects: Record<string, any> = {};
          for (const [subjName, subjVal] of Object.entries<any>(sd.subjects)) {
            if (isTeacherAllowedForSubject(exCls, exSec, exYr, subjName)) {
              filteredSubjects[subjName] = subjVal;
            }
          }
          if (Object.keys(filteredSubjects).length > 0 || authUser.role !== 'teacher') {
            recordsByExam[eid] = {
              examId: eid,
              examType: sd.examType || sd.examName || exMeta?.name || 'Examination',
              academicYear: exYr,
              class: exCls,
              section: exSec,
              studentName: sd.studentName || resolvedProfile?.fullName || '',
              rollNo: sd.rollNo || sd.rollNumberSnapshot || sd.roll || resolvedProfile?.rollNo || '',
              registrationNo: sd.registrationNo || resolvedProfile?.registrationNo || '',
              subjects: authUser.role === 'teacher' ? filteredSubjects : sd.subjects
            };
          }
        }
      }

      const resultsPayload = Object.values(recordsByExam).map((rec: any) => {
        const exMeta = examMap.get(rec.examId) || {};
        const sDoc = summaryMap.get(rec.examId) || {};
        const isSubjectOnlyTeacher =
          authUser.role === 'teacher' &&
          !isStrictClassTeacherAuthorized(authUser.userData, rec.class, rec.section, rec.academicYear);
        const rawHighestMarks = exMeta.highestMarks || sDoc.highestMarks || {};
        const rawClassAverages = exMeta.classAverages || sDoc.classAverages || {};
        const allowedSubjectNames = new Set(Object.keys(rec.subjects || {}));
        const scopedHighestMarks = isSubjectOnlyTeacher
          ? Object.fromEntries(Object.entries(rawHighestMarks).filter(([k]) => allowedSubjectNames.has(k)))
          : rawHighestMarks;
        const scopedClassAverages = isSubjectOnlyTeacher
          ? Object.fromEntries(Object.entries(rawClassAverages).filter(([k]) => allowedSubjectNames.has(k)))
          : rawClassAverages;
        return {
          ...rec,
          studentUid: targetUid,
          studentId: sDoc.studentId || resolvedProfile?.studentId || targetUid,
          permanentStudentId: sDoc.permanentStudentId || resolvedProfile?.permanentStudentId || targetUid,
          registrationNo: sDoc.registrationNo || rec.registrationNo || resolvedProfile?.registrationNo || '',
          studentEmis: sDoc.studentEmis || '',
          studentName: sDoc.studentName || rec.studentName || resolvedProfile?.fullName || 'Student',
          rollNo: rec.rollNo || sDoc.rollNo || sDoc.roll || '',
          rollNumberSnapshot: rec.rollNo || sDoc.rollNumberSnapshot || sDoc.rollNo || '',
          examType: sDoc.examType || rec.examType,
          highestMarks: scopedHighestMarks,
          classAverages: scopedClassAverages,
          rank: isSubjectOnlyTeacher
            ? null
            : Number(sDoc.rank) > 0 && sDoc.rankAuthorized !== false
            ? Number(sDoc.rank)
            : null,
          rankAuthorized: isSubjectOnlyTeacher ? false : sDoc.rankAuthorized,
          isHistoricalSnapshot: Boolean(sDoc.isHistoricalSnapshot || exMeta.isHistoricalSnapshot),
          published: true,
          publishedAt: sDoc.publishedAt || exMeta.publishedAt || null,
          personalizedRemark: sDoc.personalizedRemark || sDoc.teacherRemark || sDoc.classTeacherRemark || sDoc.remarks || '',
          classTeacherRemark: sDoc.personalizedRemark || sDoc.teacherRemark || sDoc.classTeacherRemark || sDoc.remarks || '',
          templateSnapshot: sDoc.templateSnapshot || exMeta.templateSnapshot || null,
          total: isSubjectOnlyTeacher ? undefined : sDoc.total ?? sDoc.totalMarks,
          totalMarks: isSubjectOnlyTeacher ? undefined : sDoc.totalMarks ?? sDoc.total,
          fullTotal: isSubjectOnlyTeacher ? undefined : sDoc.fullTotal ?? sDoc.totalFullMarks
        };
      });

      return res.json({
        success: true,
        targetUid,
        results: resultsPayload,
        activeTemplate: activeTplSnap.exists ? activeTplSnap.data() : null
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/student/published-results:', err);
      return res.status(500).json({ error: 'Internal server error fetching published results: ' + err.message });
    }
  });

  // Trusted Endpoint: Authenticated Bilingual (Nepali Default + English) Publication Notices for /result Portal
  app.get('/api/student/publication-notices', rateLimiter(120, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res);
      if (!authUser) return;

      const parsedQuery = validateStudentQueryParam(req.query.studentId);
      if (!parsedQuery.valid) {
        return res.status(400).json({ error: 'Invalid studentId query parameter format.' });
      }

      const db = getAdminDb();
      const access = await resolvePortalStudentAccess(db, authUser, parsedQuery.value, 'notices');
      if (access.ok === false) {
        return res.status(access.status).json({ error: access.error });
      }
      if (!access.targetUid) {
        return res.json({
          success: true,
          school: {
            nameNe: OFFICIAL_SCHOOL_NAME_NE,
            nameEn: OFFICIAL_SCHOOL_NAME_EN,
            addressNe: OFFICIAL_SCHOOL_ADDRESS_NE,
            addressEn: OFFICIAL_SCHOOL_ADDRESS_EN,
            logoUrl: '/logo.png'
          },
          defaultLang: 'ne',
          notices: []
        });
      }

      const targetUid = access.targetUid;

      const [notifSnap, examsSnap, userSnap] = await Promise.all([
        db.collection('notifications').where('recipientUid', '==', targetUid).get(),
        db.collection('exams').get(),
        db.collection('users').doc(targetUid).get()
      ]);

      const examMap = new Map<string, Record<string, any>>();
      for (const eDoc of examsSnap.docs) {
        examMap.set(eDoc.id, { id: eDoc.id, ...(eDoc.data() || {}) });
      }
      const studentData = userSnap.exists ? userSnap.data() || {} : {};
      const defaultStudentName = String(studentData.fullName || studentData.name || 'Student').trim();
      const defaultGuardianName = String(studentData.guardianName || studentData.fatherName || studentData.motherName || 'अभिभावकज्यू').trim();

      const notices: any[] = [];
      for (const nDoc of notifSnap.docs) {
        const nd = nDoc.data() || {};
        const nType = String(nd.eventType || nd.type || '');
        if (nType !== 'RESULT_PUBLISHED' && nType !== 'RESULT_PUBLICATION_BATCH') continue;
        const exId = String(nd.examId || '').trim();
        const ex = exId ? examMap.get(exId) : undefined;
        if (ex && ex.published !== true && ex.status !== 'PUBLISHED' && ex.partialPublished !== true) {
          continue;
        }

        const className = String(ex?.class || nd.class || '').trim();
        const section = String(ex?.section || nd.section || 'A').trim();
        const academicYear = String(ex?.canonicalAcademicYearId || ex?.academicYear || nd.academicYear || nd.academicYearId || '').trim();

        // Enforce strict per-notice class/section/academic-year scope for teachers
        if (authUser.role === 'teacher') {
          const allowedNotice =
            Boolean(className && academicYear) &&
            (isStrictClassTeacherAuthorized(authUser.userData, className, section, academicYear) ||
              isStrictSubjectTeacherAuthorized(authUser.userData, className, section, academicYear));
          if (!allowedNotice) continue;
        }

        const examName = String(nd.examName || String(nd.title || '').replace(/^Result Published\s*[—-]\s*/i, '') || 'Examination').trim();
        const preparationCycle = Math.max(1, Number(nd.preparationCycle || 1));
        const digestType = (nd.digestType || (preparationCycle > 1 ? 'REPUBLISH' : 'PRIMARY')) as 'PRIMARY' | 'SUPPLEMENTAL' | 'REPUBLISH';

        let localizedNotice = nd.localizedNotice;
        if (!localizedNotice || !localizedNotice.ne || !localizedNotice.en) {
          const built = buildParentResultDigestEmailContent({
            guardianName: defaultGuardianName,
            digestType,
            children: [
              {
                studentName: defaultStudentName,
                className,
                section,
                examName,
                academicYear,
                preparationCycle
              }
            ]
          });
          localizedNotice = {
            ne: built.nepaliNotice,
            en: built.englishNotice
          };
        }

        notices.push({
          notificationId: nDoc.id,
          examId: exId || null,
          studentName: defaultStudentName,
          examName,
          className,
          section,
          academicYear,
          preparationCycle,
          digestType,
          publishedAt: nd.updatedAt || nd.createdAt || null,
          localizedNotice
        });
      }

      notices.sort((a, b) => String(b.publishedAt || '').localeCompare(String(a.publishedAt || '')));

      return res.json({
        success: true,
        targetUid,
        school: {
          nameNe: OFFICIAL_SCHOOL_NAME_NE,
          nameEn: OFFICIAL_SCHOOL_NAME_EN,
          addressNe: OFFICIAL_SCHOOL_ADDRESS_NE,
          addressEn: OFFICIAL_SCHOOL_ADDRESS_EN,
          logoUrl: '/logo.png'
        },
        defaultLang: 'ne',
        notices
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/student/publication-notices:', err);
      return res.status(500).json({ error: 'Internal server error retrieving publication notices.' });
    }
  });

  // Trusted Endpoint: Scoped Teacher / Admin Dashboard Exams, Summaries & Results (C3)
  app.get('/api/teacher/dashboard-results', rateLimiter(90, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res);
      if (!authUser) return;

      if (authUser.role !== 'admin' && authUser.role !== 'teacher') {
        return res.status(403).json({ error: 'Forbidden: Only Administrators and Teachers can access dashboard results.' });
      }

      const db = getAdminDb();
      const [examsSnap, summariesSnap, resultsSnap] = await Promise.all([
        db.collection('exams').get(),
        db.collection('resultSummary').get(),
        db.collection('results').get()
      ]);

      const allExams: any[] = examsSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}) }));

      if (authUser.role === 'admin') {
        return res.json({
          success: true,
          exams: allExams,
          summaries: summariesSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}) })),
          results: resultsSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}) })),
          allowedClasses: null
        });
      }

      const authorizedExamMeta = new Map<string, { isClassTeacher: boolean; subjectsLower: Set<string> }>();
      const scopedExams: any[] = [];
      const classSet = new Set<string>();

      for (const ex of allExams) {
        const cls = normalizeClass(String(ex.canonicalClassId || ex.class || '')).trim();
        const sec = String(ex.canonicalSectionId || ex.section || 'A').trim() || 'A';
        const yr = parseAndValidateAcademicYear(String(ex.canonicalAcademicYearId || ex.academicYear || '')) || String(ex.academicYear || '');
        if (!cls) continue;

        const match = resolveTeacherMatchedAssignmentsForExam(authUser.userData, cls, sec, yr);
        if (!match.matched) continue;

        scopedExams.push(ex);
        classSet.add(cls);
        authorizedExamMeta.set(ex.id, {
          isClassTeacher: match.isClassTeacher,
          subjectsLower: new Set(match.subjects.map(s => s.trim().toLowerCase()))
        });
      }

      if (authUser.userData?.primaryClassTeacher) {
        classSet.add(normalizeClass(String(authUser.userData.primaryClassTeacher)).trim());
      }
      if (Array.isArray(authUser.userData?.assignedClasses)) {
        authUser.userData.assignedClasses.forEach((c: any) => {
          const nc = normalizeClass(String(c || '')).trim();
          if (nc) classSet.add(nc);
        });
      }
      if (Array.isArray(authUser.userData?.teachingAssignments)) {
        authUser.userData.teachingAssignments.forEach((a: any) => {
          const nc = normalizeClass(String(a?.class || '')).trim();
          if (nc) classSet.add(nc);
        });
      }

      const scopedSummaries = summariesSnap.docs
        .map(d => ({ id: d.id, ...(d.data() || {}) }))
        .filter((s: any) => authorizedExamMeta.has(String(s.examId || '')));

      const scopedResults = resultsSnap.docs
        .map(d => ({ id: d.id, ...(d.data() || {}) }))
        .filter((r: any) => {
          const meta = authorizedExamMeta.get(String(r.examId || ''));
          if (!meta) return false;
          if (meta.isClassTeacher) return true;
          const rSubj = String(r.subject || r.subjectKey || '').trim().toLowerCase();
          return meta.subjectsLower.has(rSubj) || meta.subjectsLower.has('assigned class subject');
        });

      return res.json({
        success: true,
        exams: scopedExams,
        summaries: scopedSummaries,
        results: scopedResults,
        allowedClasses: Array.from(classSet)
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/teacher/dashboard-results:', err);
      return res.status(500).json({ error: 'Internal server error fetching dashboard results: ' + err.message });
    }
  });

  // Trusted Admin-Only Draft Result Delete Endpoint (Refuses published records; replaces legacy client writeBatch)
  app.post('/api/results/delete-draft', rateLimiter(20, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const { examId, studentUid, scope, reason } = req.body || {};
      if (!examId || typeof examId !== 'string') {
        return res.status(400).json({ error: 'Missing required examId.' });
      }
      const cleanScope = scope === 'single' ? 'single' : 'exam';
      if (cleanScope === 'single' && !studentUid) {
        return res.status(400).json({ error: 'Missing studentUid for single-student draft deletion.' });
      }

      const db = getAdminDb();
      const examRef = db.collection('exams').doc(examId);
      const examSnap = await examRef.get();
      if (examSnap.exists) {
        const examData = examSnap.data() || {};
        if (examData.published === true || examData.status === 'PUBLISHED') {
          return res.status(403).json({
            error: 'Published examination records are immutable and cannot be deleted. Unpublish the examination first with an audit reason.'
          });
        }
      }

      let batch = db.batch();
      let opCount = 0;
      const commitIfFull = async () => {
        if (opCount >= 400) {
          await batch.commit();
          batch = db.batch();
          opCount = 0;
        }
      };

      if (cleanScope === 'single') {
        const summaryRef = db.collection('resultSummary').doc(`${examId}_${studentUid}`);
        const summarySnap = await summaryRef.get();
        if (summarySnap.exists && summarySnap.data()?.published === true) {
          return res.status(403).json({ error: 'Published student result cannot be deleted. Unpublish first.' });
        }
        batch.delete(summaryRef);
        opCount++;

        const resultsSnap = await db.collection('results')
          .where('examId', '==', examId)
          .where('studentUid', '==', studentUid)
          .get();
        for (const rDoc of resultsSnap.docs) {
          if (rDoc.data()?.published === true) {
            return res.status(403).json({ error: 'Published student mark record cannot be deleted. Unpublish first.' });
          }
          batch.delete(rDoc.ref);
          opCount++;
          await commitIfFull();
        }

        const secureSnap = await db.collection('results_secure').doc(String(studentUid)).collection('records')
          .where('examId', '==', examId)
          .get();
        for (const sDoc of secureSnap.docs) {
          batch.delete(sDoc.ref);
          opCount++;
          await commitIfFull();
        }
      } else {
        const summarySnap = await db.collection('resultSummary').where('examId', '==', examId).get();
        for (const sDoc of summarySnap.docs) {
          if (sDoc.data()?.published === true) {
            return res.status(403).json({ error: 'Exam contains published summary records. Unpublish first.' });
          }
          batch.delete(sDoc.ref);
          opCount++;
          await commitIfFull();
        }

        const resultsSnap = await db.collection('results').where('examId', '==', examId).get();
        const affectedUids = new Set<string>();
        for (const rDoc of resultsSnap.docs) {
          const rd = rDoc.data();
          if (rd?.published === true) {
            return res.status(403).json({ error: 'Exam contains published mark records. Unpublish first.' });
          }
          if (rd?.studentUid) affectedUids.add(String(rd.studentUid));
          batch.delete(rDoc.ref);
          opCount++;
          await commitIfFull();
        }

        for (const uid of affectedUids) {
          const secureSnap = await db.collection('results_secure').doc(uid).collection('records')
            .where('examId', '==', examId)
            .get();
          for (const sDoc of secureSnap.docs) {
            batch.delete(sDoc.ref);
            opCount++;
            await commitIfFull();
          }
        }

        if (examSnap.exists) {
          batch.delete(examRef);
          opCount++;
        }
      }

      if (opCount > 0) {
        await batch.commit();
      }

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: cleanScope === 'single' ? 'student_result_draft' : 'examination_draft',
        targetId: cleanScope === 'single' ? `${examId}_${studentUid}` : examId,
        action: 'DRAFT_RESULT_DELETED',
        category: 'academic',
        result: 'SUCCESS',
        reason: String(reason || '').trim() || `Admin deleted unpublished ${cleanScope} draft for ${examId}`
      });

      return res.json({ success: true, examId, scope: cleanScope });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/results/delete-draft:', err);
      return res.status(500).json({ error: 'Internal server error deleting draft results: ' + err.message });
    }
  });

  // Trusted Admin-Only Report Card Template Activation Endpoint (with authoritative server audit log)
  app.post('/api/templates/activate', rateLimiter(20, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const { template } = req.body || {};
      if (!template || typeof template !== 'object') {
        return res.status(400).json({ error: 'Missing template configuration payload.' });
      }

      const db = getAdminDb();
      const tplRef = db.collection('settings').doc('result_template');
      const existingSnap = await tplRef.get();
      const prevVersion = existingSnap.exists ? Number(existingSnap.data()?.versionNumber || 1) : Number(template.versionNumber || 1);
      const nextVersionNum = prevVersion + 1;
      const nowIso = new Date().toISOString();

      const activeTemplate = {
        ...template,
        versionNumber: nextVersionNum,
        versionName: `v${nextVersionNum}.0 Official Template`,
        isActive: true,
        updatedAt: nowIso,
        updatedBy: adminUser.userData?.fullName || adminUser.email,
        updatedByUid: adminUser.uid
      };

      await tplRef.set(activeTemplate);
      await db.collection('template_versions').add({
        ...activeTemplate,
        isDraft: false
      });

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'result_template',
        targetId: 'settings/result_template',
        previousValue: `v${prevVersion}.0`,
        newValue: activeTemplate.versionName,
        action: 'TEMPLATE_ACTIVATED',
        category: 'academic',
        result: 'SUCCESS',
        reason: `Admin activated report card template ${activeTemplate.versionName} (historical published snapshots remain immutable)`
      });

      return res.json({ success: true, template: activeTemplate });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/templates/activate:', err);
      return res.status(500).json({ error: 'Failed to activate template: ' + err.message });
    }
  });

  // Trusted Admin-Only Academic Promotion Execution Endpoint
  // Atomically records year-specific enrollments, preserves source-year snapshots, updates active student profiles, and logs full audit diffs
  app.post('/api/academic/execute-promotion', rateLimiter(30, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const { sourceAcademicYear, targetAcademicYear, candidates } = req.body || {};
      const parseBsYearNum = (val: unknown): number => {
        const match = String(val || '').match(/\b(20[4-9][0-9])\b/);
        return match ? parseInt(match[1], 10) : 0;
      };

      const sourceBsYear = parseBsYearNum(sourceAcademicYear);
      const targetBsYear = parseBsYearNum(targetAcademicYear);

      if (!sourceBsYear || !targetBsYear) {
        return res.status(400).json({
          error: 'Valid Bikram Sambat (B.S.) source and target academic years are required (e.g., 2083 and 2084).'
        });
      }
      if (targetBsYear !== sourceBsYear + 1) {
        return res.status(400).json({
          error:
            targetBsYear === sourceBsYear
              ? `Source year (${sourceBsYear} BS) and Target year (${targetBsYear} BS) cannot be the same.`
              : targetBsYear < sourceBsYear
              ? `Backward academic year promotion from ${sourceBsYear} BS to ${targetBsYear} BS is prohibited.`
              : `Invalid academic year jump (${sourceBsYear} BS → ${targetBsYear} BS). Academic promotion can only advance by +1 academic year (${sourceBsYear} BS → ${sourceBsYear + 1} BS).`,
          code: 'INVALID_YEAR_TRANSITION',
        });
      }
      if (!Array.isArray(candidates) || candidates.length === 0) {
        return res.status(400).json({ error: 'At least one student candidate is required for promotion.' });
      }
      if (candidates.length > 250) {
        return res.status(400).json({ error: 'Maximum 250 students per promotion batch.' });
      }

      const db = getAdminDb();
      const nowIso = new Date().toISOString();
      const canonicalSourceYear = String(sourceBsYear);
      const canonicalTargetYear = String(targetBsYear);
      const actorName = adminUser.userData?.fullName || adminUser.email || 'Administrator';

      // Enforce Academic Year policy: source academic year must be ACTIVE and non-archived/non-future
      const sourceYearPolicy = await resolveAcademicYearPolicy(db, canonicalSourceYear);
      if (!sourceYearPolicy.canMutate) {
        return res.status(403).json({
          error:
            sourceYearPolicy.blockReason ||
            `Source academic year ${canonicalSourceYear} BS is ${sourceYearPolicy.status} and cannot be used for academic promotion.`,
          code: 'ACADEMIC_YEAR_NOT_ACTIVE',
          sourceYearStatus: sourceYearPolicy.status,
        });
      }

      // Reject explicitly archived target academic year; allow INACTIVE/newly provisioned future target year
      const targetYearRef = db.collection('academic_years').doc(canonicalTargetYear);
      const targetYearSnap = await targetYearRef.get();
      if (targetYearSnap.exists && String(targetYearSnap.data()?.status || '').toUpperCase() === 'ARCHIVED') {
        return res.status(403).json({
          error: `Target academic year ${canonicalTargetYear} BS is ARCHIVED and cannot receive promotions.`,
          code: 'TARGET_YEAR_ARCHIVED',
        });
      }
      if (!targetYearSnap.exists) {
        await targetYearRef.set({
          academicYearId: canonicalTargetYear,
          bsYear: targetBsYear,
          displayTitle: `${targetBsYear} BS`,
          isCurrent: false,
          status: 'INACTIVE',
          createdAt: nowIso,
          createdBy: adminUser.email || adminUser.uid,
          updatedAt: nowIso,
        });
      }

      // Pre-validate roll conflicts within this batch for active outcomes
      const batchRollMap = new Map<string, string>();
      for (const c of candidates) {
        const outcome = String(c.proposedOutcome || 'PROMOTED').toUpperCase();
        if (outcome === 'TRANSFERRED' || outcome === 'GRADUATED' || outcome === 'INACTIVE') continue;
        const cleanRoll = String(c.targetRoll || '').trim();
        if (!cleanRoll) continue;
        const tClass = outcome === 'RETAINED' ? String(c.currentClass || '').trim() : String(c.targetClass || '').trim();
        const tSec = String(c.targetSection || 'A').trim().toUpperCase() || 'A';
        const key = `${tClass.replace(/^Class\s+/i, '').toLowerCase()}_${tSec}_${cleanRoll}`;
        if (batchRollMap.has(key)) {
          return res.status(400).json({
            error: `Duplicate target Roll No. "${cleanRoll}" in Class ${tClass} (Sec ${tSec}) assigned to both "${batchRollMap.get(key)}" and "${c.studentName || c.studentUid}".`
          });
        }
        batchRollMap.set(key, String(c.studentName || c.studentUid));
      }

      const result = {
        totalSelected: candidates.length,
        promotedCount: 0,
        retainedCount: 0,
        transferredCount: 0,
        graduatedCount: 0,
        skippedCount: 0,
        failedCount: 0,
        errors: [] as { studentUid: string; studentName: string; error: string }[],
        details: [] as {
          studentUid: string;
          studentName: string;
          outcome: string;
          enrollmentId?: string;
          status: 'SUCCESS' | 'SKIPPED' | 'FAILED';
          message: string;
        }[],
      };

      const validOutcomes = new Set(['PROMOTED', 'RETAINED', 'TRANSFERRED', 'GRADUATED', 'INACTIVE']);
      const CANONICAL_SERVER_CLASSES = [
        'play group',
        'nursery',
        'lkg',
        'ukg',
        '1',
        '2',
        '3',
        '4',
        '5',
        '6',
        '7',
        '8',
        '9',
        '10',
      ];
      const normalizeClassKeyServer = (val: unknown): string => {
        const raw = String(val || '').replace(/^Class\s+/i, '').trim().toLowerCase();
        if (raw === 'playgroup' || raw === 'pg') return 'play group';
        return raw;
      };
      const class8IndexServer = CANONICAL_SERVER_CLASSES.indexOf('8');

      // Baseline counts used ONLY if sequence counter documents do not yet exist (never for idempotency)
      const [baselineTargetEnrSnap, baselineSourceEnrSnap] = await Promise.all([
        db.collection('student_enrollments').where('bsYear', '==', targetBsYear).select().get(),
        db.collection('student_enrollments').where('bsYear', '==', sourceBsYear).select().get(),
      ]);
      const initialTargetCount = baselineTargetEnrSnap.size;
      const initialSourceCount = baselineSourceEnrSnap.size;

      const seqRef = db.collection('document_sequences').doc(`SEQ_ENR_${targetBsYear}`);
      const sourceSeqRef = db.collection('document_sequences').doc(`SEQ_ENR_${sourceBsYear}`);

      for (const candidate of candidates) {
        const studentUid = String(candidate.studentUid || '').trim();
        const fallbackName = String(candidate.studentName || studentUid || 'Student');
        const outcome = validOutcomes.has(String(candidate.proposedOutcome || '').toUpperCase())
          ? String(candidate.proposedOutcome).toUpperCase()
          : 'PROMOTED';

        if (!studentUid) {
          result.failedCount++;
          result.errors.push({ studentUid: '', studentName: fallbackName, error: 'Missing studentUid.' });
          result.details.push({ studentUid: '', studentName: fallbackName, outcome, status: 'FAILED', message: 'Missing studentUid.' });
          continue;
        }

        try {
          const userRef = db.collection('users').doc(studentUid);
          const targetLockRef = db.collection('student_enrollment_locks').doc(`${targetBsYear}_${studentUid}`);

          const txnOut = await db.runTransaction(async (tx) => {
            const userSnap = await tx.get(userRef);
            if (!userSnap.exists) {
              throw new Error(`Student record ${studentUid} not found.`);
            }
            const userData = userSnap.data() || {};
            if (userData.deleted === true || String(userData.status || '').toUpperCase() === 'DELETED') {
              throw new Error(`Cannot promote deleted student account (${fallbackName}).`);
            }
            const normalizedRole = String(userData.role || '').trim().toLowerCase();
            if (normalizedRole !== 'student') {
              throw new Error(`Account ${studentUid} has role "${normalizedRole || 'unknown'}" and cannot be promoted as a student.`);
            }

            const studentName = String(userData.fullName || userData.name || fallbackName);
            const permanentStudentId = String(userData.permanentStudentId || userData.studentId || candidate.studentId || studentUid);
            const emisNumber = String(userData.emisNumber || userData.studentEmis || candidate.emisNumber || '');
            const prevClass = String(userData.class || candidate.currentClass || '').replace(/^Class\s+/i, '').trim();
            const prevSection = String(userData.section || candidate.currentSection || 'A').trim().toUpperCase() || 'A';
            const prevRoll = String(userData.rollNumber || userData.rollNo || candidate.currentRoll || '').trim();

            let enrStatus = 'promoted';
            let targetClass = String(candidate.targetClass || '').replace(/^Class\s+/i, '').trim();
            const targetSection = String(candidate.targetSection || prevSection || 'A').trim().toUpperCase() || 'A';
            let targetRoll = String(candidate.targetRoll ?? '').trim();

            const prevClassKey = normalizeClassKeyServer(prevClass);
            const targetClassKey = normalizeClassKeyServer(targetClass);
            const prevIdx = CANONICAL_SERVER_CLASSES.indexOf(prevClassKey);
            const targetIdx = CANONICAL_SERVER_CLASSES.indexOf(targetClassKey);

            if (outcome === 'RETAINED') {
              enrStatus = 'retained';
              targetClass = prevClass;
            } else if (outcome === 'TRANSFERRED') {
              enrStatus = 'transferred';
              targetClass = targetClass || prevClass;
              targetRoll = '';
            } else if (outcome === 'GRADUATED') {
              if (prevClassKey !== '10') {
                throw new Error(
                  `Class ${prevClass} students cannot be marked as GRADUATED (Alumni). Only Class 10 students can graduate.`
                );
              }
              enrStatus = 'graduated';
              targetClass = 'Graduated';
              targetRoll = '';
            } else if (outcome === 'INACTIVE') {
              enrStatus = 'inactive';
              targetClass = targetClass || prevClass;
              targetRoll = '';
            } else {
              enrStatus = 'promoted';
              if (!targetClass) {
                throw new Error(`Target class is required to promote ${studentName}.`);
              }
              if (/^graduated/i.test(targetClass)) {
                throw new Error(
                  prevClassKey === '10'
                    ? `Target class "Graduated" for ${studentName} requires the GRADUATED outcome.`
                    : `Class ${prevClass} students cannot be graduated to Alumni. Only Class 10 students can graduate.`
                );
              }
              if (prevClassKey === '10') {
                throw new Error(
                  `Class 10 is the final school class; ${studentName} must use GRADUATED or RETAINED instead of PROMOTED.`
                );
              }
              if (prevIdx === -1 || targetIdx === -1) {
                throw new Error(`Invalid class transition from Class ${prevClass} to Class ${targetClass}.`);
              }
              if (targetIdx <= prevIdx) {
                throw new Error(
                  `Cannot promote ${studentName} from Class ${prevClass} to Class ${targetClass}. Target class must be higher than current class.`
                );
              }
              if (prevIdx < class8IndexServer && targetIdx > class8IndexServer) {
                throw new Error(
                  `Class jump from Class ${prevClass} to Class ${targetClass} is prohibited. Students cannot enter Class 9 or Class 10 without passing Class 8.`
                );
              }
              if (prevClassKey === '8' && targetClassKey !== '9') {
                throw new Error(`Class 8 students can only be promoted to Class 9 (not Class ${targetClass}).`);
              }
              if (prevClassKey === '9' && targetClassKey !== '10') {
                throw new Error(`Class 9 students can only be promoted to Class 10 (not Class ${targetClass}).`);
              }
            }

            // Transaction-internal reads: deterministic lock document + enrollment queries BEFORE any writes
            const targetQuery = db
              .collection('student_enrollments')
              .where('studentUid', '==', studentUid)
              .where('bsYear', '==', targetBsYear)
              .limit(1);
            const sourceQuery = db
              .collection('student_enrollments')
              .where('studentUid', '==', studentUid)
              .where('bsYear', '==', sourceBsYear)
              .limit(1);

            const [targetLockSnap, targetQuerySnap, sourceQuerySnap] = await Promise.all([
              tx.get(targetLockRef),
              tx.get(targetQuery),
              tx.get(sourceQuery),
            ]);

            // Idempotent & concurrency-safe exit: if target enrollment or deterministic lock already exists, skip with ZERO mutations
            if (targetLockSnap.exists || !targetQuerySnap.empty) {
              const existingTargetDoc = !targetQuerySnap.empty ? targetQuerySnap.docs[0] : null;
              const existingTargetData = existingTargetDoc?.data() || targetLockSnap.data() || {};
              return {
                alreadyExists: true,
                studentName,
                permanentStudentId,
                enrollmentId: String(existingTargetDoc?.id || existingTargetData.enrollmentId || ''),
                prevClass: String(existingTargetData.sourceClass || prevClass),
                prevSection: String(existingTargetData.sourceSection || prevSection),
                prevRoll: String(existingTargetData.sourceRoll || prevRoll),
                targetClass: String(existingTargetData.class || targetClass),
                targetSection: String(existingTargetData.section || targetSection),
                targetRoll: String(existingTargetData.rollNumber || existingTargetData.roll || targetRoll),
              };
            }

            const existingSourceDoc = !sourceQuerySnap.empty ? sourceQuerySnap.docs[0] : null;
            const enforceTargetRollUniqueness = Boolean(
              targetRoll && (outcome === 'PROMOTED' || outcome === 'RETAINED')
            );
            const normTargetClassKey = targetClass.replace(/^Class\s+/i, '').trim().toLowerCase();
            const rollLockId = `${targetBsYear}_${encodeURIComponent(normTargetClassKey)}_${encodeURIComponent(targetSection)}_${encodeURIComponent(targetRoll)}`;
            const rollLockRef = db.collection('student_enrollment_roll_locks').doc(rollLockId);

            // Read roll-claim lock, existing target-year enrollments, and sequence docs inside transaction BEFORE any writes
            const [rollLockSnap, existingTargetYearSnap, seqSnap, sSeqSnap] = await Promise.all([
              enforceTargetRollUniqueness ? tx.get(rollLockRef) : Promise.resolve(null),
              enforceTargetRollUniqueness
                ? tx.get(db.collection('student_enrollments').where('bsYear', '==', targetBsYear))
                : Promise.resolve(null),
              tx.get(seqRef),
              existingSourceDoc ? Promise.resolve(null) : tx.get(sourceSeqRef),
            ]);

            if (enforceTargetRollUniqueness) {
              if (rollLockSnap && rollLockSnap.exists && rollLockSnap.data()?.studentUid !== studentUid) {
                const holder = String(rollLockSnap.data()?.studentName || rollLockSnap.data()?.studentUid || 'another student');
                throw new Error(
                  `Duplicate target Roll No. "${targetRoll}" in ${targetBsYear} BS Class ${targetClass} (Sec ${targetSection}) is already assigned to ${holder}.`
                );
              }
              if (existingTargetYearSnap) {
                for (const docSnap of existingTargetYearSnap.docs) {
                  const d = docSnap.data() || {};
                  if (d.studentUid === studentUid) continue;
                  const dOutcome = String(d.promotionOutcome || d.status || '').toUpperCase();
                  if (dOutcome === 'TRANSFERRED' || dOutcome === 'GRADUATED' || dOutcome === 'INACTIVE') continue;
                  const dClass = String(d.class || '').replace(/^Class\s+/i, '').trim().toLowerCase();
                  const dSec = String(d.section || 'A').trim().toUpperCase() || 'A';
                  const dRoll = String(d.rollNumber ?? d.roll ?? '').trim();
                  if (dClass === normTargetClassKey && dSec === targetSection && dRoll === targetRoll) {
                    const holder = String(d.studentName || d.studentUid || 'another student');
                    throw new Error(
                      `Duplicate target Roll No. "${targetRoll}" in ${targetBsYear} BS Class ${targetClass} (Sec ${targetSection}) is already assigned to ${holder}.`
                    );
                  }
                }
              }
            }

            const nextSeqNum = Number(seqSnap.exists ? seqSnap.data()?.lastIssuedSequence || 0 : initialTargetCount) + 1;
            const enrollmentId = `ENR-${targetBsYear}-${String(nextSeqNum).padStart(6, '0')}`;

            let sourceSnapshotId = existingSourceDoc?.id || '';
            let nextSourceSeq = 0;
            if (!sourceSnapshotId) {
              nextSourceSeq = Number(sSeqSnap?.exists ? sSeqSnap.data()?.lastIssuedSequence || 0 : initialSourceCount) + 1;
              sourceSnapshotId = `ENR-${sourceBsYear}-${String(nextSourceSeq).padStart(6, '0')}`;
            }

            // 0. Create deterministic per-student-per-year concurrency lock
            tx.create(targetLockRef, {
              studentUid,
              bsYear: targetBsYear,
              academicYear: canonicalTargetYear,
              enrollmentId,
              createdAt: nowIso,
              createdBy: adminUser.uid,
            });

            // 0b. Claim deterministic (targetBsYear, class, section, roll) lock atomically
            if (enforceTargetRollUniqueness) {
              const rollClaimPayload = {
                studentUid,
                studentName,
                bsYear: targetBsYear,
                academicYear: canonicalTargetYear,
                class: targetClass,
                normalizedClass: normTargetClassKey,
                section: targetSection,
                rollNumber: targetRoll,
                enrollmentId,
                updatedAt: nowIso,
              };
              if (!rollLockSnap || !rollLockSnap.exists) {
                tx.create(rollLockRef, { ...rollClaimPayload, createdAt: nowIso });
              } else {
                tx.set(rollLockRef, rollClaimPayload, { merge: true });
              }
            }

            // 1. Preserve immutable source-year enrollment snapshot if missing (or mark outcome on existing source enrollment)
            if (!existingSourceDoc) {
              tx.set(db.collection('student_enrollments').doc(sourceSnapshotId), {
                id: sourceSnapshotId,
                enrollmentId: sourceSnapshotId,
                studentUid,
                studentId: permanentStudentId,
                permanentStudentId,
                emisNumber,
                studentName,
                academicYear: canonicalSourceYear,
                academicYearLabel: `${sourceBsYear} BS`,
                bsYear: sourceBsYear,
                class: prevClass,
                section: prevSection,
                roll: prevRoll,
                rollNumber: prevRoll,
                status: enrStatus,
                promotionOutcome: outcome,
                enrolledAt: FieldValue.serverTimestamp(),
                createdAt: nowIso,
                createdBy: adminUser.uid,
                createdByName: actorName,
                updatedAt: nowIso,
                updatedBy: adminUser.uid,
              });
              tx.set(sourceSeqRef, {
                prefix: 'ENR',
                bsYear: sourceBsYear,
                lastIssuedSequence: nextSourceSeq,
                lastIssuedId: sourceSnapshotId,
                updatedAt: FieldValue.serverTimestamp(),
              }, { merge: true });
            } else {
              tx.set(existingSourceDoc.ref, {
                status: enrStatus,
                promotionOutcome: outcome,
                updatedAt: nowIso,
                updatedBy: adminUser.uid,
              }, { merge: true });
            }

            // 2. Write new target-year enrollment record
            const targetEnrRef = db.collection('student_enrollments').doc(enrollmentId);
            tx.set(targetEnrRef, {
              id: enrollmentId,
              enrollmentId,
              studentUid,
              studentId: permanentStudentId,
              permanentStudentId,
              emisNumber,
              studentName,
              academicYear: canonicalTargetYear,
              academicYearLabel: `${targetBsYear} BS`,
              bsYear: targetBsYear,
              class: targetClass,
              section: targetSection,
              roll: targetRoll,
              rollNumber: targetRoll,
              status: outcome === 'PROMOTED' || outcome === 'RETAINED' ? 'active' : enrStatus,
              promotionOutcome: outcome,
              sourceEnrollmentId: sourceSnapshotId,
              sourceAcademicYear: canonicalSourceYear,
              sourceClass: prevClass,
              sourceSection: prevSection,
              sourceRoll: prevRoll,
              enrolledAt: FieldValue.serverTimestamp(),
              createdAt: nowIso,
              createdBy: adminUser.uid,
              createdByName: actorName,
              updatedAt: nowIso,
              updatedBy: adminUser.uid,
            });

            tx.set(seqRef, {
              prefix: 'ENR',
              bsYear: targetBsYear,
              lastIssuedSequence: nextSeqNum,
              lastIssuedId: enrollmentId,
              updatedAt: FieldValue.serverTimestamp(),
            }, { merge: true });

            // 3. Update active user profile while preserving permanent STU-ID & EMIS
            const userUpdates: Record<string, any> = {
              academicYear: canonicalTargetYear,
              academicYearId: canonicalTargetYear,
              classAssignedYear: canonicalTargetYear,
              lastPromotedAt: nowIso,
              lastPromotedBy: adminUser.email || adminUser.uid,
              lastPromotionOutcome: outcome,
              lastPromotionFromClass: prevClass,
              lastPromotionFromYear: canonicalSourceYear,
              updatedAt: nowIso,
              updatedBy: adminUser.uid,
            };

            if (outcome === 'PROMOTED' || outcome === 'RETAINED') {
              userUpdates.class = targetClass;
              userUpdates.section = targetSection;
              userUpdates.rollNumber = targetRoll;
              userUpdates.rollNo = targetRoll;
              userUpdates.academicStatus = 'ACTIVE';
            } else if (outcome === 'TRANSFERRED') {
              userUpdates.academicStatus = 'TRANSFERRED';
            } else if (outcome === 'GRADUATED') {
              userUpdates.class = 'Graduated';
              userUpdates.academicStatus = 'GRADUATED';
              userUpdates.isAlumni = true;
            } else if (outcome === 'INACTIVE') {
              userUpdates.academicStatus = 'INACTIVE';
            }

            tx.update(userRef, userUpdates);

            return {
              alreadyExists: false,
              studentName,
              permanentStudentId,
              enrollmentId,
              prevClass,
              prevSection,
              prevRoll,
              targetClass,
              targetSection,
              targetRoll,
            };
          });

          if (txnOut.alreadyExists) {
            result.skippedCount++;
            result.details.push({
              studentUid,
              studentName: txnOut.studentName,
              outcome,
              enrollmentId: txnOut.enrollmentId,
              status: 'SKIPPED',
              message: `${txnOut.studentName} already has a ${targetBsYear} BS enrollment (${txnOut.enrollmentId}); skipped without modifying existing records.`,
            });
            continue;
          }

          if (outcome === 'PROMOTED') result.promotedCount++;
          else if (outcome === 'RETAINED') result.retainedCount++;
          else if (outcome === 'TRANSFERRED') result.transferredCount++;
          else if (outcome === 'GRADUATED') result.graduatedCount++;
          else result.skippedCount++;

          const summaryMsg = `${txnOut.studentName} -> ${outcome} (${txnOut.targetClass}${txnOut.targetRoll ? `, Sec ${txnOut.targetSection}, Roll ${txnOut.targetRoll}` : ''})`;
          result.details.push({
            studentUid,
            studentName: txnOut.studentName,
            outcome,
            enrollmentId: txnOut.enrollmentId,
            status: 'SUCCESS',
            message: summaryMsg,
          });

          const actionTypeMap: Record<string, string> = {
            PROMOTED: 'STUDENT_PROMOTED',
            RETAINED: 'STUDENT_RETAINED',
            TRANSFERRED: 'STUDENT_TRANSFERRED',
            GRADUATED: 'STUDENT_GRADUATED',
            INACTIVE: 'STUDENT_MARKED_INACTIVE',
          };

          await recordServerAuditLog({
            actorUid: adminUser.uid,
            actorEmail: adminUser.email,
            actorName,
            actorRole: adminUser.role,
            adminTier: adminUser.adminTier,
            targetType: 'student_enrollment',
            targetUid: studentUid,
            targetId: txnOut.enrollmentId,
            targetName: txnOut.studentName,
            studentUid,
            studentId: txnOut.permanentStudentId,
            studentName: txnOut.studentName,
            studentClass: txnOut.targetClass,
            academicYear: canonicalTargetYear,
            enrollmentId: txnOut.enrollmentId,
            previousValue: `${sourceBsYear} BS: Class ${txnOut.prevClass} (Sec ${txnOut.prevSection}) Roll ${txnOut.prevRoll || '-'}`,
            newValue: `${targetBsYear} BS: ${outcome} -> Class ${txnOut.targetClass} (Sec ${txnOut.targetSection}) Roll ${txnOut.targetRoll || '-'}`,
            beforeState: {
              academicYear: canonicalSourceYear,
              class: txnOut.prevClass,
              section: txnOut.prevSection,
              roll: txnOut.prevRoll,
            },
            afterState: {
              academicYear: canonicalTargetYear,
              class: txnOut.targetClass,
              section: txnOut.targetSection,
              roll: txnOut.targetRoll,
              outcome,
              enrollmentId: txnOut.enrollmentId,
            },
            action: actionTypeMap[outcome] || 'STUDENT_PROMOTED',
            category: 'academic',
            result: 'SUCCESS',
            reason: `Admin executed ${outcome} for ${txnOut.studentName} (${txnOut.permanentStudentId}) from ${sourceBsYear} BS to ${targetBsYear} BS.`,
          });
        } catch (studentErr: any) {
          console.error(`[PROMOTION] Error processing ${studentUid}:`, studentErr);
          result.failedCount++;
          const msg = studentErr?.message || 'Promotion failed for student.';
          result.errors.push({ studentUid, studentName: fallbackName, error: msg });
          result.details.push({ studentUid, studentName: fallbackName, outcome, status: 'FAILED', message: msg });
        }
      }

      return res.json({
        success: result.failedCount < result.totalSelected,
        ...result,
      });
    } catch (err: any) {
      console.error('[PROMOTION] Error in /api/academic/execute-promotion:', err);
      return res.status(500).json({ error: 'Internal server error executing academic promotion: ' + err.message });
    }
  });

  // Disabled payment gateways (cash-only)
  app.all(['/api/payment/esewa', '/api/payment/esewa/*', '/api/payment/khalti', '/api/payment/khalti/*'], (_req: Request, res: Response) => {
    res.status(501).json({
      error: 'Online payment gateways are disabled. Shikshantar Academy is currently cash-only.',
      code: 'CASH_ONLY_INSTITUTION',
      status: 501,
    });
  });

  // Trusted Audit Log Endpoint (Authenticated Admin/Teacher; derives actor identity authoritatively)
  app.post('/api/audit/log', rateLimiter(120, 60000), async (req: Request, res: Response) => {
    try {
      const caller = await verifyUserAuth(req, res);
      if (!caller) return;
      if (caller.role !== 'admin' && caller.role !== 'teacher') {
        return res.status(403).json({ error: 'Forbidden: Audit log creation is restricted to Administrators and Teachers.' });
      }

      const body = req.body || {};
      const actionType = String(body.actionType || body.action || '').trim();
      const reason = String(body.reason || '').trim();
      if (!actionType || !reason) {
        return res.status(400).json({ error: 'Missing required actionType or reason for audit log.' });
      }

      const db = getAdminDb();
      const now = new Date();
      const timestampIso = now.toISOString();
      const opId = String(body.operationId || body.correlationId || `OP_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`).replace(/[^a-zA-Z0-9_.-]/g, '_');

      const actorName = caller.userData?.fullName || caller.userData?.name || caller.email.split('@')[0] || 'User';
      const entry = {
        id: opId,
        auditLogId: opId,
        timestamp: FieldValue.serverTimestamp(),
        createdAt: FieldValue.serverTimestamp(),
        timestampStr: `${now.toLocaleDateString()} ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`,
        date: timestampIso.split('T')[0],
        dateBS: String(body.dateBS || ''),
        category: String(body.category || 'system'),
        action: String(body.action || actionType),
        actionType,
        targetType: String(body.targetType || 'system'),
        targetId: String(body.targetId || ''),
        transactionId: String(body.transactionId || ''),
        receipt: String(body.receipt || 'N/A'),
        receiptNo: String(body.receiptNo || body.receipt || 'N/A'),
        paymentGroupId: String(body.paymentGroupId || ''),
        studentId: String(body.studentId || ''),
        studentUid: String(body.studentUid || ''),
        studentEmis: String(body.studentEmis || ''),
        studentName: String(body.studentName || ''),
        studentClass: String(body.studentClass || '-'),
        academicYear: String(body.academicYear || ''),
        enrollmentId: String(body.enrollmentId || ''),
        beforeState: body.beforeState ?? null,
        afterState: body.afterState ?? null,
        previousValue: String(body.previousValue || 'N/A'),
        newValue: String(body.newValue || 'N/A'),
        reason,
        result: String(body.result || 'SUCCESS'),
        operationId: opId,
        correlationId: String(body.correlationId || opId),
        // Authoritative server-verified actor fields (cannot be spoofed by client)
        actorUid: caller.uid,
        adminUid: caller.uid,
        actorName,
        adminName: actorName,
        actorEmail: caller.email,
        adminEmail: caller.email,
        actorRole: caller.role,
        adminTier: caller.adminTier,
        meta: typeof body.meta === 'object' && body.meta ? body.meta : {}
      };

      await db.collection('audit_logs').doc(opId).set(entry, { merge: true });
      if (body.includeLedger === true && caller.role === 'admin') {
        await db.collection('ledger_audit_logs').doc(opId).set(entry, { merge: true });
      }

      return res.json({ success: true, auditLogId: opId });
    } catch (err: any) {
      console.error('[SECURITY] Error writing authoritative audit log:', err);
      return res.status(500).json({ error: 'Failed to record authoritative audit log.' });
    }
  });

  // Trusted Admin User Creation Route (replaces secondaryApp/secondaryAuth client hack)
  app.post('/api/users/create', rateLimiter(20, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const body = req.body || {};
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const fullName = String(body.fullName || '').trim();
      const role = String(body.role || '').trim().toLowerCase();
      const requestedTier = String(body.adminTier || 'secondary').trim().toLowerCase();

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Please provide a valid email address.' });
      }
      if (!password || password.length < 6) {
        return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
      }
      if (!fullName) {
        return res.status(400).json({ error: 'Full name is required.' });
      }
      if (!['student', 'teacher', 'admin', 'guest'].includes(role)) {
        return res.status(400).json({ error: 'Invalid role specified.' });
      }
      if (role === 'admin' && adminUser.adminTier !== 'primary') {
        return res.status(403).json({ error: 'Forbidden: Only Primary Administrators can create Administrator accounts.' });
      }

      const db = resolveServerDb();
      const authAdmin = resolveServerAuthAdmin();

      // Pre-creation Concession / Scholarship Threshold Enforcement (Phase 2)
      const requestedScholarshipStatus = String(body.scholarshipStatus || 'Not Provided').trim();
      const requestedScholarshipAmount = requestedScholarshipStatus === 'Provided'
        ? Math.max(0, Math.round(Number(body.scholarshipAmount || 0)))
        : 0;
      const approvalRequestIdCreate = String(body.approvalRequestId || '').trim();
      const approvalTokenCreate = String(body.approvalToken || '').trim();

      if (role === 'student' && requestedScholarshipStatus === 'Provided' && requestedScholarshipAmount > 0) {
        const policySnap = await db.collection('settings').doc('fee_policy').get();
        const policy = { ...DEFAULT_SERVER_FEE_POLICY, ...(policySnap.exists ? policySnap.data() : {}) };
        const threshold = Math.max(0, Math.round(Number(policy.concessionApprovalThreshold ?? 500)));
        if (requestedScholarshipAmount > threshold && adminUser.adminTier !== 'primary') {
          if (!approvalRequestIdCreate || !approvalTokenCreate) {
            return res.status(403).json({
              code: 'PRIMARY_APPROVAL_REQUIRED',
              error: `Scholarship of NPR ${requestedScholarshipAmount.toLocaleString()} exceeds threshold (NPR ${threshold.toLocaleString()}). Only Primary Admin or a valid Primary Admin approval token may authorize it.`
            });
          }
          const reqRef = db.collection('fee_approval_requests').doc(approvalRequestIdCreate);
          const tokenCheck = await db.runTransaction(async (tx) => {
            const reqSnap = await tx.get(reqRef);
            if (!reqSnap.exists) {
              return { ok: false, status: 404, code: 'APPROVAL_NOT_FOUND', error: 'Primary Admin approval request not found.' };
            }
            const rec = reqSnap.data() as any;
            const check = validateBoundApprovalConsumption({
              record: rec,
              rawToken: approvalTokenCreate,
              operationType: 'CONCESSION_ABOVE_THRESHOLD',
              studentId: String(rec.studentId || email),
              amount: requestedScholarshipAmount,
              targetId: String(rec.targetId || email),
              payloadHash: computeServerApprovalPayloadHash({
                operationType: 'CONCESSION_ABOVE_THRESHOLD',
                studentId: String(rec.studentId || email),
                amount: requestedScholarshipAmount,
                targetId: String(rec.targetId || email),
                extra: {}
              }),
              nowMs: Date.now()
            });
            if (!check.valid) {
              return { ok: false, status: 403, code: check.code, error: check.error || 'Primary Admin approval token rejected.' };
            }
            const nowMs = Date.now();
            tx.set(reqRef, {
              status: 'EXECUTED',
              consumedAtMs: nowMs,
              consumedAtIso: new Date(nowMs).toISOString(),
              consumedByUid: adminUser.uid,
              consumedByEmail: adminUser.email,
              updatedAt: FieldValue.serverTimestamp()
            }, { merge: true });
            return { ok: true };
          });
          if (!tokenCheck.ok) {
            return res.status((tokenCheck as any).status || 403).json({
              code: (tokenCheck as any).code,
              error: (tokenCheck as any).error
            });
          }
        }
      }

      // For staff (teacher/admin), strictly reject duplicate email.
      // For students, siblings from the same parent may share the same Parent/Guardian Email in Firestore,
      // while Firebase Auth receives a unique institutional authEmail if the parent email is already in use.
      let emailAlreadyInAuth = false;
      const existingUsers = await db.collection('users').where('email', '==', email).limit(1).get();
      if (!existingUsers.empty && role !== 'student') {
        return res.status(409).json({ error: 'An account with this email already exists in the user registry.' });
      }

      try {
        await authAdmin.getUserByEmail(email);
        if (role !== 'student') {
          return res.status(409).json({ error: 'This email address is already registered in Firebase Authentication.' });
        }
        emailAlreadyInAuth = true;
      } catch (lookupErr: any) {
        if (lookupErr?.code !== 'auth/user-not-found') {
          throw lookupErr;
        }
      }

      // Check EMIS uniqueness for students if provided
      const cleanEmis = String(body.emisNumber || '').trim();
      if (role === 'student' && cleanEmis) {
        const [e1, e2] = await Promise.all([
          db.collection('users').where('emisNumber', '==', cleanEmis).limit(1).get(),
          db.collection('users').where('studentEmis', '==', cleanEmis).limit(1).get()
        ]);
        if (!e1.empty || !e2.empty) {
          return res.status(409).json({ error: `EMIS number "${cleanEmis}" is already assigned to another student.` });
        }
      }

      const formatServerLifetimeSeq = (seqInput: number): string => {
        const seq = Math.max(1, Math.floor(Number(seqInput) || 1));
        if (seq <= 999999) return String(seq).padStart(6, '0');
        const p2 = seq - 1000000;
        const p2Cap = 26 * 99999;
        if (p2 < p2Cap) {
          const letter = String.fromCharCode(65 + Math.floor(p2 / 99999));
          return `${letter}${String((p2 % 99999) + 1).padStart(5, '0')}`;
        }
        const p3 = p2 - p2Cap;
        const p3Cap = 26 * 26 * 9999;
        if (p3 < p3Cap) {
          const pairIdx = Math.floor(p3 / 9999);
          const l1 = String.fromCharCode(65 + Math.floor(pairIdx / 26));
          const l2 = String.fromCharCode(65 + (pairIdx % 26));
          return `${l1}${l2}${String((p3 % 9999) + 1).padStart(4, '0')}`;
        }
        return seq.toString(36).toUpperCase().padStart(6, '0').slice(-6);
      };

      const normalizeIncomingId = (raw: string): string => {
        const t = String(raw || '').trim();
        const m = t.match(/^(STU|TCH|ADM)[-_]+([A-Z0-9]{4,8})$/i);
        return m ? `${m[1].toUpperCase()}${m[2].toUpperCase()}` : t.toUpperCase();
      };

      // Generate authoritative sequential ID on server
      // For students, ALWAYS allocate from the unified canonical SEQ_STUDENT counter (never trust client-computed next IDs)
      const requestedLegacyId = normalizeIncomingId(String(body.permanentId || '').trim());
      let permanentId = '';
      if (role === 'student') {
        const canonicalSeqRef = db.collection('document_sequences').doc('SEQ_STUDENT');
        const legacySeqRef = db.collection('document_sequences').doc('PERMANENT_STUDENT_ID');
        const createSeqRef = db.collection('document_sequences').doc('student_id');

        const [canonicalPreSnap, legacyPreSnap, createPreSnap] = await Promise.all([
          canonicalSeqRef.get(),
          legacySeqRef.get(),
          createSeqRef.get()
        ]);
        let scannedMaxSeq = 0;
        if (!canonicalPreSnap.exists && !legacyPreSnap.exists && !createPreSnap.exists) {
          const existingStudents = await db.collection('users').where('role', '==', 'student').get();
          existingStudents.forEach((docSnap: any) => {
            const d = docSnap.data() || {};
            const parsed = Math.max(
              parsePermanentStudentLedgerSequence(d.permanentStudentId),
              parsePermanentStudentLedgerSequence(d.studentId)
            );
            if (parsed > scannedMaxSeq) scannedMaxSeq = parsed;
          });
        }

        permanentId = await db.runTransaction(async (txn) => {
          const [cSnap, lSnap, sSnap] = await Promise.all([
            txn.get(canonicalSeqRef),
            txn.get(legacySeqRef),
            txn.get(createSeqRef)
          ]);
          const cData = cSnap.exists ? cSnap.data() || {} : {};
          const lData = lSnap.exists ? lSnap.data() || {} : {};
          const sData = sSnap.exists ? sSnap.data() || {} : {};
          const currentSeq = Math.max(
            scannedMaxSeq,
            Number(cData.lastIssuedSequence || 0),
            Number(cData.lastNumber || 0),
            Number(cData.current || 0),
            Number(lData.lastIssuedSequence || 0),
            Number(lData.lastNumber || 0),
            Number(sData.lastNumber || 0),
            Number(sData.current || 0)
          );
          const nextNum = currentSeq + 1;
          const assignedId = formatPermanentStudentLedgerId(nextNum);
          const seqUpdate = {
            docType: 'PERMANENT_STUDENT_ID',
            prefix: 'STU',
            current: nextNum,
            lastIssuedSequence: nextNum,
            lastNumber: nextNum,
            lastAssignedId: assignedId,
            updatedAtIso: new Date().toISOString(),
            updatedAt: FieldValue.serverTimestamp()
          };
          txn.set(canonicalSeqRef, seqUpdate, { merge: true });
          txn.set(legacySeqRef, seqUpdate, { merge: true });
          txn.set(createSeqRef, seqUpdate, { merge: true });
          return assignedId;
        });
      } else if (role === 'teacher' || role === 'admin') {
        permanentId = requestedLegacyId;
        if (!permanentId) {
          const seqType = role === 'teacher' ? 'teacher_id' : 'admin_id';
          const prefix = role === 'teacher' ? 'TCH' : 'ADM';
          permanentId = await db.runTransaction(async (txn) => {
            const seqRef = db.collection('document_sequences').doc(seqType);
            const seqSnap = await txn.get(seqRef);
            const nextNum = (seqSnap.exists ? Number(seqSnap.data()?.lastNumber || 0) : 0) + 1;
            txn.set(seqRef, { lastNumber: nextNum, updatedAt: new Date().toISOString() }, { merge: true });
            return `${prefix}${formatServerLifetimeSeq(nextNum)}`;
          });
        }
      }

      const firebaseAuthEmail =
        role === 'student' && emailAlreadyInAuth
          ? `${(permanentId || `stu_${Date.now()}`).toLowerCase().replace(/[^a-z0-9._-]/g, '')}@shikshantar.edu.np`
          : email;

      const authRecord = await authAdmin.createUser({
        email: firebaseAuthEmail,
        password,
        displayName: fullName,
        emailVerified: true
      });

      const uid = authRecord.uid;
      const nowIso = new Date().toISOString();
      const profilePayload: Record<string, any> = {
        uid,
        email,
        authEmail: firebaseAuthEmail,
        fullName,
        role,
        active: true,
        status: 'approved',
        deleted: false,
        adminIssuedPassword: password,
        passwordIssuedAt: nowIso,
        createdAt: nowIso,
        createdByUid: adminUser.uid
      };
      if (role === 'student') {
        profilePayload.guardianEmail = email;
        profilePayload.parentEmail = email;
      }

      if (body.dob) profilePayload.dob = String(body.dob);
      if (body.dobBs) profilePayload.dobBs = String(body.dobBs);
      if (body.phone) profilePayload.phone = String(body.phone);
      if (body.address) profilePayload.address = String(body.address);

      if (role === 'admin') {
        profilePayload.adminTier = requestedTier === 'primary' && adminUser.adminTier === 'primary' ? 'primary' : 'secondary';
        profilePayload.adminId = permanentId;
        profilePayload.permanentAdminId = permanentId;
        profilePayload.staffId = permanentId;
      } else if (role === 'student') {
        profilePayload.permanentStudentId = permanentId;
        profilePayload.studentId = permanentId;
        profilePayload.permanentStudentIdImmutable = true;
        profilePayload.permanentStudentIdAssignedAtIso = nowIso;
        profilePayload.permanentStudentIdAssignedByUid = adminUser.uid;
        profilePayload.emisNumber = cleanEmis;
        profilePayload.studentEmis = cleanEmis;
        profilePayload.class = String(body.class || '');
        profilePayload.section = String(body.section || 'A');
        profilePayload.rollNumber = String(body.rollNumber || '');
        profilePayload.rollNo = String(body.rollNumber || '');
        profilePayload.classAssignedYear = String(body.academicYear || '2083');
        profilePayload.linkedTeacherId = String(body.linkedTeacherId || '');
        profilePayload.guardianName = String(body.guardianName || '');
        if (body.guardianEmail) profilePayload.guardianEmail = String(body.guardianEmail).trim().toLowerCase();
        if (body.fatherName) profilePayload.fatherName = String(body.fatherName);
        if (body.motherName) profilePayload.motherName = String(body.motherName);
        if (body.caste) profilePayload.caste = String(body.caste);
        if (body.disability) profilePayload.disability = String(body.disability);
        if (body.gender) profilePayload.gender = String(body.gender);
        profilePayload.hasTransportation = String(body.hasTransportation || 'No');
        profilePayload.transportRoute = String(body.transportRoute || '');
        profilePayload.transportFee = profilePayload.hasTransportation === 'Yes' ? Number(body.transportFee || 0) : 0;
        profilePayload.hasComputer = String(body.hasComputer || 'No');
        profilePayload.computerFee = profilePayload.hasComputer === 'Yes' ? Number(body.computerFee || 0) : 0;
        profilePayload.scholarshipStatus = requestedScholarshipStatus;
        profilePayload.scholarshipAmount = requestedScholarshipAmount;
        profilePayload.tuitionScholarshipNPR = requestedScholarshipAmount;
      } else if (role === 'teacher') {
        profilePayload.permanentTeacherId = permanentId;
        profilePayload.teacherId = permanentId;
        profilePayload.staffId = permanentId;
        profilePayload.primaryClassTeacher = String(body.primaryClassTeacher || body.class || '');
        profilePayload.primaryClassTeacherSection = String(body.primaryClassTeacherSection || '');
        profilePayload.primaryClassTeacherYear = String(body.primaryClassTeacherYear || '');
        profilePayload.class = profilePayload.primaryClassTeacher;
        profilePayload.mainSubject = String(body.mainSubject || '');
        profilePayload.specialization = profilePayload.mainSubject;
        profilePayload.qualification = String(body.qualification || '');
        profilePayload.designation = String(body.designation || 'Teacher / Faculty');
        profilePayload.department = String(body.department || 'Academics');
        profilePayload.teachingAssignments = Array.isArray(body.teachingAssignments) ? body.teachingAssignments : [];
        profilePayload.assignmentKeys = Array.isArray(body.assignmentKeys) ? body.assignmentKeys : [];
        profilePayload.assignedClasses = Array.isArray(body.assignedClasses) ? body.assignedClasses : [];
        profilePayload.assignedSubjects = Array.isArray(body.assignedSubjects) ? body.assignedSubjects : [];
      }

      try {
        await db.collection('users').doc(uid).set(profilePayload);
      } catch (fsErr) {
        if (authAdmin.deleteUser) {
          await authAdmin.deleteUser(uid).catch(() => {});
        }
        throw fsErr;
      }

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetUid: uid,
        targetId: permanentId || uid,
        action: 'USER_CREATED',
        category: 'security',
        result: 'SUCCESS',
        reason: `Admin created ${role} account (${email})`
      });

      return res.status(201).json({
        success: true,
        uid,
        permanentId,
        user: profilePayload
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/users/create:', err);
      return res.status(500).json({ error: err?.message || 'Failed to create user account.' });
    }
  });

  // Resolve Permanent User ID (STU000001, TCH000001, ADM000001) to Firebase Auth email for Login
  app.post('/api/auth/resolve-identifier', rateLimiter(25, 60000), async (req: Request, res: Response) => {
    try {
      const rawId = String(req.body?.identifier || '').replace(/[\r\n\0]/g, '').trim();
      if (!rawId || rawId.length > 120) {
        return res.status(400).json({ error: 'Valid identifier is required.' });
      }
      if (rawId.includes('@')) {
        return res.json({ authEmail: rawId.toLowerCase() });
      }

      const db = getAdminDb();
      const upperId = rawId.toUpperCase();
      const lowerId = rawId.toLowerCase();

      // Build candidate variants (both dash-free STU000001 and legacy dashed STU-000001)
      const candidateVariants = new Set<string>([upperId, rawId]);
      const prefixMatch = upperId.match(/^(STU|TCH|ADM)[-_]?([A-Z0-9]{4,8})$/i);
      if (prefixMatch) {
        const p = prefixMatch[1].toUpperCase();
        const code = prefixMatch[2].toUpperCase();
        candidateVariants.add(`${p}${code}`);
        candidateVariants.add(`${p}-${code}`);
      }

      if (!shouldSkipAdminFirestore()) {
        try {
          const fieldsToCheck = [
            'permanentStudentId',
            'studentId',
            'permanentTeacherId',
            'teacherId',
            'permanentAdminId',
            'adminId',
            'staffId'
          ];

          for (const field of fieldsToCheck) {
            for (const candidate of candidateVariants) {
              const snap = await db.collection('users').where(field, '==', candidate).limit(1).get();
              if (!snap.empty) {
                const u = snap.docs[0].data();
                const resolved = String(u.authEmail || u.email || '').trim().toLowerCase();
                if (resolved && resolved.includes('@')) {
                  return res.json({ authEmail: resolved });
                }
              }
            }
          }

          // Fallback for Primary Bootstrap Admin if ADM000001 or ADM-000001 is entered
          if (upperId === 'ADM000001' || upperId === 'ADM-000001' || upperId === 'SAA0001') {
            return res.json({ authEmail: BOOTSTRAP_OWNER_EMAIL });
          }
        } catch (dbErr) {
          if (isFirestoreCredentialUnavailableError(dbErr)) {
            markAdminCredentialsUnavailable();
          }
        }
      }

      return res.json({ authEmail: `${lowerId}@shikshantar.edu.np` });
    } catch (err: any) {
      return res.json({ authEmail: `${String(req.body?.identifier || '').replace(/[\r\n\0]/g, '').trim().toLowerCase()}@shikshantar.edu.np` });
    }
  });

  // Admin 1-Click Set/Reset Secure System Password (auto-syncs across merged sibling accounts)
  app.post('/api/users/admin-set-password', rateLimiter(30, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const targetUid = String(req.body?.targetUid || '').trim();
      const newPassword = String(req.body?.newPassword || '');

      if (!targetUid) {
        return res.status(400).json({ error: 'Target user UID is required.' });
      }
      if (!newPassword || newPassword.length < 8) {
        return res.status(400).json({ error: 'Password must be at least 8 characters long.' });
      }

      const db = getAdminDb();
      const targetDoc = await db.collection('users').doc(targetUid).get();
      if (!targetDoc.exists) {
        return res.status(404).json({ error: 'User profile not found.' });
      }

      const targetData = targetDoc.data() || {};
      if (targetData.role === 'admin' && adminUser.adminTier !== 'primary' && targetUid !== adminUser.uid) {
        return res.status(403).json({ error: 'Only Primary Administrators can reset another Administrator password.' });
      }

      // Collect all UIDs to update (target + any linked sibling accounts in the same Family Group)
      const uidsToUpdate = new Set<string>([targetUid]);
      if (Array.isArray(targetData.linkedSiblingUids)) {
        targetData.linkedSiblingUids.forEach((id: any) => {
          if (typeof id === 'string' && id.trim()) uidsToUpdate.add(id.trim());
        });
      }
      if (targetData.familyId) {
        const famSnap = await db.collection('users').where('familyId', '==', targetData.familyId).get();
        famSnap.forEach(d => uidsToUpdate.add(d.id));
      }

      const nowIso = new Date().toISOString();
      let syncedCount = 0;

      for (const uid of Array.from(uidsToUpdate)) {
        try {
          await admin.auth().updateUser(uid, { password: newPassword });
        } catch (authErr: any) {
          console.warn(`[PASSWORD SYNC] Auth update warning for ${uid}:`, authErr?.message);
        }
        await db.collection('users').doc(uid).set(
          {
            adminIssuedPassword: newPassword,
            passwordIssuedAt: nowIso,
            passwordUpdatedAt: nowIso,
            passwordSetByAdminAt: nowIso,
            passwordSetByAdminUid: adminUser.uid
          },
          { merge: true }
        );
        syncedCount++;
      }

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetUid,
        targetId: targetData.permanentStudentId || targetData.permanentTeacherId || targetData.permanentAdminId || targetUid,
        action: 'ADMIN_PASSWORD_RESET',
        category: 'security',
        result: 'SUCCESS',
        reason: `Admin set new system password for ${targetData.fullName || targetUid} (synced across ${syncedCount} account(s)).`
      });

      return res.json({
        success: true,
        syncedSiblingCount: syncedCount,
        message:
          syncedCount > 1
            ? `Password updated and synchronized across all ${syncedCount} linked sibling accounts.`
            : 'Password updated successfully.'
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/users/admin-set-password:', err);
      return res.status(500).json({ error: err?.message || 'Failed to update password.' });
    }
  });

  // Admin Sibling Account Merge ("Mobile Banking Style" Multi-Child Linked Login)
  app.post('/api/users/merge-siblings', rateLimiter(20, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const rawUids: string[] = Array.isArray(req.body?.studentUids)
        ? Array.from(new Set(req.body.studentUids.map((x: any) => String(x || '').trim()).filter(Boolean)))
        : [];
      const primaryStudentUid = String(req.body?.primaryStudentUid || rawUids[0] || '').trim();
      const sharedPassword = String(req.body?.sharedPassword || '').trim();
      const guardianNameInput = String(req.body?.guardianName || '').trim();
      const guardianPhoneInput = String(req.body?.guardianPhone || '').trim();
      const guardianEmailInput = String(req.body?.guardianEmail || '').trim().toLowerCase();

      if (rawUids.length < 2) {
        return res.status(400).json({ error: 'Please select at least 2 existing student accounts to merge.' });
      }
      if (!sharedPassword || sharedPassword.length < 8) {
        return res.status(400).json({ error: 'A strong shared family password (minimum 8 characters) is required.' });
      }

      const db = getAdminDb();
      const studentDocs: Array<{ uid: string; data: Record<string, any> }> = [];
      let existingFamilyId = '';

      for (const uid of rawUids) {
        const snap = await db.collection('users').doc(uid).get();
        if (!snap.exists) {
          return res.status(404).json({ error: `Student account (${uid}) does not exist in the system.` });
        }
        const d = snap.data() || {};
        if (String(d.role || '').toLowerCase() !== 'student') {
          return res.status(400).json({ error: `Account ${d.fullName || uid} is not a student account.` });
        }
        if (d.familyId && !existingFamilyId) {
          existingFamilyId = String(d.familyId);
        }
        studentDocs.push({ uid, data: d });
      }

      // Authoritative Server-Side Validation: Parent/Guardian Name + Parent/Guardian Email MUST match across all selected students
      const extractGName = (d: Record<string, any>) =>
        String(d.guardianName || d.fatherName || '').trim();
      const extractGEmail = (d: Record<string, any>) =>
        String(d.guardianEmail || d.parentEmail || d.email || '').trim().toLowerCase();

      const baseDoc = studentDocs[0];
      const baseGName = extractGName(baseDoc.data);
      const baseGNameNorm = baseGName.toLowerCase().replace(/\s+/g, ' ');
      const baseGEmailNorm = extractGEmail(baseDoc.data);

      for (const s of studentDocs) {
        const gName = extractGName(s.data);
        const gNameNorm = gName.toLowerCase().replace(/\s+/g, ' ');
        const gEmailNorm = extractGEmail(s.data);
        const stuLabel = `${s.data.fullName || s.data.name || 'Student'} (${s.data.permanentStudentId || s.data.studentId || s.uid})`;

        if (!gName || gNameNorm === 'not specified') {
          return res.status(400).json({
            error: `Cannot merge: Parent / Guardian Name is missing for ${stuLabel}. Both Parent Name and Parent Email must match across all sibling accounts.`
          });
        }
        if (!gEmailNorm || !gEmailNorm.includes('@')) {
          return res.status(400).json({
            error: `Cannot merge: Parent / Guardian Email is missing for ${stuLabel}. Both Parent Name and Parent Email must match across all sibling accounts.`
          });
        }
        if (gNameNorm !== baseGNameNorm || gEmailNorm !== baseGEmailNorm) {
          return res.status(400).json({
            error: `Parent Name / Parent Email Mismatch: "${baseDoc.data.fullName || 'Student 1'}" (Guardian: "${baseGName}", Email: "${baseGEmailNorm}") and "${s.data.fullName || 'Student'}" (Guardian: "${gName}", Email: "${gEmailNorm}") do not match. Only siblings sharing the exact same Parent Name and Parent Email can be merged.`
          });
        }
      }

      const familyId = existingFamilyId || `FAM-2083-${Date.now().toString().slice(-4)}`;
      const primaryDoc = studentDocs.find(s => s.uid === primaryStudentUid) || studentDocs[0];
      const primaryStudentId =
        primaryDoc.data.permanentStudentId || primaryDoc.data.studentId || `STU${primaryDoc.uid.slice(0, 6).toUpperCase()}`;

      const resolvedGuardianName =
        guardianNameInput ||
        primaryDoc.data.guardianName ||
        primaryDoc.data.fatherName ||
        'Parent / Guardian';
      const resolvedGuardianPhone =
        guardianPhoneInput ||
        primaryDoc.data.parentPhone ||
        primaryDoc.data.phone ||
        '';
      const resolvedGuardianEmail =
        guardianEmailInput ||
        primaryDoc.data.parentEmail ||
        primaryDoc.data.guardianEmail ||
        '';

      const childrenPayload = studentDocs.map(s => ({
        uid: s.uid,
        studentId: s.data.permanentStudentId || s.data.studentId || s.uid,
        permanentStudentId: s.data.permanentStudentId || s.data.studentId || s.uid,
        name: s.data.fullName || s.data.name || 'Student',
        studentClass: String(s.data.class || ''),
        class: String(s.data.class || ''),
        section: String(s.data.section || 'A'),
        rollNumber: String(s.data.rollNumber || s.data.rollNo || ''),
        academicStatus: String(s.data.academicStatus || 'ACTIVE')
      }));

      const nowIso = new Date().toISOString();
      let passwordSyncedInAuth = true;

      for (const s of studentDocs) {
        try {
          await admin.auth().updateUser(s.uid, { password: sharedPassword });
        } catch (authErr: any) {
          console.warn(`[MERGE SIBLINGS] Auth password sync warning for ${s.uid}:`, authErr?.message);
          passwordSyncedInAuth = false;
        }

        const updatePayload: Record<string, any> = {
          familyId,
          familyGroupId: familyId,
          isSiblingMerged: true,
          primaryLoginStudentId: primaryStudentId,
          primaryLoginStudentUid: primaryDoc.uid,
          linkedSiblingUids: rawUids,
          children: childrenPayload,
          guardianName: resolvedGuardianName,
          adminIssuedPassword: sharedPassword,
          passwordIssuedAt: nowIso,
          passwordUpdatedAt: nowIso,
          siblingMergedAt: nowIso,
          siblingMergedBy: adminUser.uid
        };
        if (resolvedGuardianPhone) {
          updatePayload.parentPhone = resolvedGuardianPhone;
          if (!s.data.phone) updatePayload.phone = resolvedGuardianPhone;
        }
        if (resolvedGuardianEmail) {
          updatePayload.parentEmail = resolvedGuardianEmail;
          updatePayload.guardianEmail = resolvedGuardianEmail;
        }

        await db.collection('users').doc(s.uid).set(updatePayload, { merge: true });
      }

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetUid: primaryDoc.uid,
        targetId: familyId,
        action: 'SIBLING_ACCOUNTS_MERGED',
        category: 'security',
        result: 'SUCCESS',
        reason: `Admin merged ${studentDocs.length} sibling accounts into Family Group ${familyId} (Primary Login ID: ${primaryStudentId}).`
      });

      return res.json({
        success: true,
        familyId,
        primaryStudentId,
        sharedPassword,
        mergedCount: studentDocs.length,
        passwordSyncedInAuth,
        message: `Successfully merged ${studentDocs.length} sibling accounts under Family ID ${familyId}. Primary Login Username: ${primaryStudentId}`
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/users/merge-siblings:', err);
      return res.status(500).json({ error: err?.message || 'Failed to merge sibling accounts.' });
    }
  });

  // Bulk & Individual Fee Bill Notification & Reminder Emails in Bilingual Nepali + English (Auto-consolidates Siblings per Parent Email)
  app.post('/api/fees/send-bill-reminders', rateLimiter(30, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const rawItems: any[] = Array.isArray(req.body?.items) ? req.body.items : [];
      const mode: 'bill_generated' | 'fee_reminder' =
        req.body?.mode === 'bill_generated' ? 'bill_generated' : 'fee_reminder';
      const rawPortalUrl = String(req.body?.portalUrl || '').trim();
      const hostHeader = String(req.get('host') || 'shikshantaracademy.edu.np').replace(/[^\w.:-]/g, '');
      const protocol = req.protocol === 'http' && (hostHeader.startsWith('localhost') || hostHeader.startsWith('127.0.0.1')) ? 'http' : 'https';
      const defaultPortalUrl = `${protocol}://${hostHeader}/login`;
      let portalLoginUrl = defaultPortalUrl;
      if (rawPortalUrl) {
        try {
          const parsedPortal = new URL(rawPortalUrl);
          if (isAllowedOriginUrl(parsedPortal.origin)) {
            portalLoginUrl = `${parsedPortal.origin}/login`;
          }
        } catch {
          portalLoginUrl = defaultPortalUrl;
        }
      }

      const escapeHtmlEmail = (val: unknown): string =>
        String(val ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');

      const sanitizeHeaderLine = (val: unknown): string =>
        String(val ?? '')
          .replace(/[\r\n\0]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 220);

      if (rawItems.length === 0) {
        return res.status(400).json({ error: 'No student bill or reminder items provided.' });
      }
      if (rawItems.length > 500) {
        return res.status(400).json({ error: 'Batch size exceeds maximum limit of 500 students per request.' });
      }

      const normalizeStuId = (raw: string): string => {
        const t = String(raw || '').trim();
        const m = t.match(/^(STU|TCH|ADM)[-_]*([A-Z0-9]{4,8})$/i);
        return m ? `${m[1].toUpperCase()}${m[2].toUpperCase()}` : t.toUpperCase();
      };

      // Group items by recipient parent email so siblings of the same parent receive ONE consolidated email
      const parentGroups = new Map<
        string,
        {
          guardianEmail: string;
          guardianName: string;
          guardianPhone: string;
          children: Array<{
            studentId: string;
            studentName: string;
            studentClass: string;
            rollNumber: string;
            billNo: string;
            billingPeriod: string;
            amountDue: number;
          }>;
        }
      >();

      let skippedNoEmailCount = 0;

      for (const item of rawItems) {
        const email = String(item.guardianEmail || item.parentEmail || item.email || '')
          .trim()
          .toLowerCase();
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.endsWith('@shikshantar.test')) {
          skippedNoEmailCount++;
          continue;
        }

        const studentId = normalizeStuId(item.studentId || item.permanentStudentId || 'STU000001');
        const studentName = String(item.studentName || item.name || 'Student').trim();
        const studentClass = String(item.studentClass || item.class || '-').trim();
        const rollNumber = String(item.rollNumber || item.rollNo || '-').trim();
        const billNo = String(item.billNo || '').trim();
        const billingPeriod = String(item.billingPeriod || 'Current Academic Period').trim();
        const amountDue = Math.max(0, Number(item.amountDue ?? item.totalAmount ?? item.due ?? 0));
        const guardianName = String(item.guardianName || item.fatherName || 'अभिभावकज्यू / Parent').trim();
        const guardianPhone = String(item.guardianPhone || item.phone || '').trim();

        const existingGroup = parentGroups.get(email);
        if (existingGroup) {
          existingGroup.children.push({
            studentId,
            studentName,
            studentClass,
            rollNumber,
            billNo,
            billingPeriod,
            amountDue
          });
        } else {
          parentGroups.set(email, {
            guardianEmail: email,
            guardianName,
            guardianPhone,
            children: [
              {
                studentId,
                studentName,
                studentClass,
                rollNumber,
                billNo,
                billingPeriod,
                amountDue
              }
            ]
          });
        }
      }

      if (parentGroups.size === 0) {
        return res.status(400).json({
          error:
            'No valid Parent / Guardian email addresses found for the selected students. Please ensure parent email addresses are saved in User Management.'
        });
      }

      let sentEmailsCount = 0;
      let totalStudentsCovered = 0;
      let anySimulated = false;

      for (const [, group] of parentGroups.entries()) {
        const isMultiChild = group.children.length > 1;
        const totalFamilyDue = group.children.reduce((sum, c) => sum + c.amountDue, 0);
        const primaryChild = group.children[0];

        const subject = sanitizeHeaderLine(
          mode === 'bill_generated'
            ? isMultiChild
              ? `विद्यालय शुल्क बिल जारी जानकारी (Family Fee Bill Generated: ${group.children.length} Children) | Shikshantar Academy`
              : `विद्यालय शुल्क बिल जारी जानकारी (Fee Bill Generated) — ${primaryChild.studentName} (${primaryChild.studentId}) | Shikshantar Academy`
            : isMultiChild
            ? `बाँकी शुल्क भुक्तानी सम्झना (Family Fee Reminder: ${group.children.length} Children) | Shikshantar Academy`
            : `बाँकी शुल्क भुक्तानी सम्झना (Fee Payment Reminder) — ${primaryChild.studentName} (${primaryChild.studentId}) | Shikshantar Academy`
        );

        const nepaliIntro =
          mode === 'bill_generated'
            ? `शिक्षान्तर एकेडेमी (Shikshantar Academy, Karjanha-03, Siraha) बाट तपाईंको ${
                isMultiChild ? 'नानी/बाबुहरूको' : 'नानी/बाबुको'
              } विद्यालय शुल्क बिल जारी भएको जानकारी गराउँदछौं।`
            : `शिक्षान्तर एकेडेमी (Shikshantar Academy, Karjanha-03, Siraha) बाट तपाईंको ${
                isMultiChild ? 'नानी/बाबुहरूको' : 'नानी/बाबुको'
              } बाँकी विद्यालय शुल्क समयमै भुक्तानी गरिदिनुहुन हार्दिक अनुरोध गर्दछौं।`;

        const englishIntro =
          mode === 'bill_generated'
            ? `This is an official notification from Shikshantar Academy that the school fee bill has been generated. Please find the summary below and log in to the Student Portal to view the full itemized bill.`
            : `This is a gentle reminder from Shikshantar Academy regarding the pending school fee balance below. You can view the complete itemized fee statement on the Student Portal.`;

        const childrenTextRows = group.children
          .map(
            (c, idx) =>
              `${idx + 1}. ${c.studentName} | Student Login ID: ${c.studentId} | Class ${c.studentClass} (Roll: ${c.rollNumber}) | Period: ${c.billingPeriod}${
                c.billNo ? ` [Bill #${c.billNo}]` : ''
              } | Amount: NRs. ${c.amountDue.toLocaleString()}`
          )
          .join('\n');

        const textBody = [
          `नमस्कार आदरणीय अभिभावकज्यू (${group.guardianName}),`,
          ``,
          nepaliIntro,
          englishIntro,
          ``,
          `--------------------------------------------------`,
          `विद्यार्थी तथा शुल्क विवरण (STUDENT & FEE SUMMARY):`,
          childrenTextRows,
          `--------------------------------------------------`,
          `कुल तिर्नुपर्ने रकम (Total Payable Amount): NRs. ${totalFamilyDue.toLocaleString()}`,
          ``,
          `पूरा बिल हेर्नको लागि पोर्टल लिङ्क (Student Portal Link):`,
          portalLoginUrl,
          `(लगइन युजरनेम / Login Username: ${primaryChild.studentId})`,
          ``,
          `धन्यवाद / Warm Regards,`,
          `लेखा शाखा (Accounts Department)`,
          `Shikshantar Academy, Karjanha-03, Bastipur, Siraha`
        ].join('\n');

        const childrenHtmlRows = group.children
          .map(
            (c) => `
              <tr>
                <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;font-weight:700;color:#0f172a;">${escapeHtmlEmail(c.studentName)}</td>
                <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;font-family:monospace;font-weight:800;color:#1d4ed8;">${escapeHtmlEmail(c.studentId)}</td>
                <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#334155;">Class ${escapeHtmlEmail(c.studentClass)} (Roll ${escapeHtmlEmail(c.rollNumber)})</td>
                <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#475569;">${escapeHtmlEmail(c.billingPeriod)}${
              c.billNo ? `<br/><span style="font-size:11px;color:#64748b;">Bill #${escapeHtmlEmail(c.billNo)}</span>` : ''
            }</td>
                <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:800;color:#0f172a;">NRs. ${c.amountDue.toLocaleString()}</td>
              </tr>`
          )
          .join('');

        const safePortalHref = escapeHtmlEmail(portalLoginUrl);

        const htmlBody = `
          <div style="font-family:'Segoe UI',Arial,sans-serif;max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
            <div style="background:linear-gradient(135deg,#1B4F72,#0f172a);color:#ffffff;padding:24px;">
              <div style="font-size:11px;letter-spacing:1.5px;text-transform:uppercase;color:#93c5fd;font-weight:700;">Shikshantar Academy • Karjanha-03, Siraha</div>
              <h2 style="margin:6px 0 0;font-size:20px;font-weight:800;">${
                mode === 'bill_generated'
                  ? 'विद्यालय शुल्क बिल जारी जानकारी (Fee Bill Generated)'
                  : 'बाँकी शुल्क भुक्तानी सम्झना (Fee Payment Reminder)'
              }</h2>
            </div>
            <div style="padding:24px;color:#1e293b;line-height:1.6;">
              <p style="margin:0 0 12px;font-size:15px;font-weight:700;color:#0f172a;">
                नमस्कार आदरणीय अभिभावकज्यू (${escapeHtmlEmail(group.guardianName)}),
              </p>
              <p style="margin:0 0 10px;font-size:14px;color:#334155;">${escapeHtmlEmail(nepaliIntro)}</p>
              <p style="margin:0 0 18px;font-size:13px;color:#475569;">${escapeHtmlEmail(englishIntro)}</p>

              <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:18px;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;">
                <thead>
                  <tr style="background:#f8fafc;text-align:left;color:#475569;font-size:11px;text-transform:uppercase;">
                    <th style="padding:10px 12px;border-bottom:1px solid #e2e8f0;">विद्यार्थी (Student)</th>
                    <th style="padding:10px 12px;border-bottom:1px solid #e2e8f0;">लगइन आईडी (ID)</th>
                    <th style="padding:10px 12px;border-bottom:1px solid #e2e8f0;">कक्षा (Class)</th>
                    <th style="padding:10px 12px;border-bottom:1px solid #e2e8f0;">अवधि (Period)</th>
                    <th style="padding:10px 12px;border-bottom:1px solid #e2e8f0;text-align:right;">रकम (Amount)</th>
                  </tr>
                </thead>
                <tbody>
                  ${childrenHtmlRows}
                </tbody>
                <tfoot>
                  <tr style="background:#eff6ff;">
                    <td colspan="4" style="padding:12px;font-weight:800;color:#1e3a8a;text-align:right;">
                      कुल तिर्नुपर्ने रकम (Total Payable Amount):
                    </td>
                    <td style="padding:12px;font-weight:900;color:#1d4ed8;text-align:right;font-size:15px;">
                      NRs. ${totalFamilyDue.toLocaleString()}
                    </td>
                  </tr>
                </tfoot>
              </table>

              <div style="background:#f8fafc;border:1px solid #cbd5e1;border-radius:12px;padding:16px;margin-bottom:20px;">
                <div style="font-size:13px;font-weight:700;color:#0f172a;margin-bottom:6px;">
                  पोर्टलबाट पूरा बिल हेर्ने तरिका (How to View Full Itemized Bill Online):
                </div>
                <div style="font-size:12.5px;color:#334155;">
                  तलको बटनमा क्लिक गरी विद्यार्थीको स्थायी लगइन आईडी (Permanent Student ID: <strong style="font-family:monospace;color:#1d4ed8;">${escapeHtmlEmail(primaryChild.studentId)}</strong>) प्रयोग गरेर लगइन गर्नुहोस् र पूरा बिल विवरण हेर्नुहोस्।
                </div>
                <div style="margin-top:14px;">
                  <a href="${safePortalHref}" target="_blank" rel="noopener noreferrer" style="display:inline-block;background:#1B4F72;color:#ffffff;text-decoration:none;font-weight:700;font-size:13px;padding:10px 20px;border-radius:10px;">
                    पूरा बिल हेर्नुहोस् / View Full Bill on Portal →
                  </a>
                </div>
              </div>

              <p style="margin:0;font-size:12px;color:#64748b;">
                धन्यवाद / Warm Regards,<br/>
                <strong>लेखा शाखा (Accounts Department)</strong><br/>
                Shikshantar Academy, Karjanha-03, Bastipur, Siraha
              </p>
            </div>
          </div>
        `;

        const smtpConfig = getSmtpTransportConfig();
        if (smtpConfig.configured && smtpConfig.transportOptions) {
          const transporter = nodemailer.createTransport(smtpConfig.transportOptions as any);
          await transporter.sendMail({
            from: `"Shikshantar Academy Accounts" <${smtpConfig.fromGeneral}>`,
            replyTo: smtpConfig.fromGeneral,
            to: group.guardianEmail,
            subject,
            text: textBody,
            html: htmlBody
          });
          sentEmailsCount++;
          totalStudentsCovered += group.children.length;
        } else {
          console.log(`[FEE_EMAIL_SIMULATED] To: ${group.guardianEmail} | Subject: ${subject}`);
          sentEmailsCount++;
          totalStudentsCovered += group.children.length;
          anySimulated = true;
        }
      }

      return res.json({
        success: true,
        sentCount: sentEmailsCount,
        sentEmailsCount,
        totalStudentsCovered,
        skippedNoEmailCount,
        simulated: anySimulated,
        message: `Successfully sent ${sentEmailsCount} bilingual Nepali/English email(s) covering ${totalStudentsCovered} student(s)${
          skippedNoEmailCount > 0 ? ` (${skippedNoEmailCount} skipped due to missing parent email)` : ''
        }.`
      });
    } catch (err: any) {
      console.error('[FEE EMAIL] Error in /api/fees/send-bill-reminders:', err);
      return res.status(500).json({ error: err?.message || 'Failed to dispatch fee bill emails.' });
    }
  });

  // Admin Unmerge / Unlink a Student from a Family Group
  app.post('/api/users/unmerge-sibling', rateLimiter(20, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const studentUid = String(req.body?.studentUid || '').trim();
      if (!studentUid) {
        return res.status(400).json({ error: 'Student UID is required.' });
      }

      const db = getAdminDb();
      const targetSnap = await db.collection('users').doc(studentUid).get();
      if (!targetSnap.exists) {
        return res.status(404).json({ error: 'Student profile not found.' });
      }

      const targetData = targetSnap.data() || {};
      const familyId = String(targetData.familyId || '').trim();

      // Remove family merge fields from this student
      await db.collection('users').doc(studentUid).set(
        {
          familyId: FieldValue.delete(),
          familyGroupId: FieldValue.delete(),
          isSiblingMerged: false,
          primaryLoginStudentId: FieldValue.delete(),
          primaryLoginStudentUid: FieldValue.delete(),
          linkedSiblingUids: FieldValue.delete(),
          children: FieldValue.delete(),
          updatedAt: new Date().toISOString()
        },
        { merge: true }
      );

      // Update remaining members of that familyId
      if (familyId) {
        const remainingSnap = await db.collection('users').where('familyId', '==', familyId).get();
        const remainingDocs = remainingSnap.docs.filter(d => d.id !== studentUid);

        if (remainingDocs.length <= 1) {
          // Only 1 child left -> dissolve the merge group cleanly
          for (const rem of remainingDocs) {
            await db.collection('users').doc(rem.id).set(
              {
                familyId: FieldValue.delete(),
                familyGroupId: FieldValue.delete(),
                isSiblingMerged: false,
                primaryLoginStudentId: FieldValue.delete(),
                primaryLoginStudentUid: FieldValue.delete(),
                linkedSiblingUids: FieldValue.delete(),
                children: FieldValue.delete()
              },
              { merge: true }
            );
          }
        } else {
          const newUids = remainingDocs.map(d => d.id);
          const newPrimary = remainingDocs[0];
          const newPrimaryId = newPrimary.data().permanentStudentId || newPrimary.data().studentId || newPrimary.id;
          const newChildren = remainingDocs.map(d => {
            const u = d.data();
            return {
              uid: d.id,
              studentId: u.permanentStudentId || u.studentId || d.id,
              permanentStudentId: u.permanentStudentId || u.studentId || d.id,
              name: u.fullName || u.name || 'Student',
              studentClass: String(u.class || ''),
              class: String(u.class || ''),
              section: String(u.section || 'A'),
              rollNumber: String(u.rollNumber || u.rollNo || ''),
              academicStatus: String(u.academicStatus || 'ACTIVE')
            };
          });

          for (const rem of remainingDocs) {
            await db.collection('users').doc(rem.id).set(
              {
                primaryLoginStudentId: newPrimaryId,
                primaryLoginStudentUid: newPrimary.id,
                linkedSiblingUids: newUids,
                children: newChildren
              },
              { merge: true }
            );
          }
        }
      }

      return res.json({
        success: true,
        message: 'Student account unlinked from sibling group successfully.'
      });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/users/unmerge-sibling:', err);
      return res.status(500).json({ error: err?.message || 'Failed to unlink student account.' });
    }
  });

  // Public Form Submissions (Server-side CAPTCHA Verification & Sanitization)
  app.post('/api/public/submit-admission', rateLimiter(10, 60000), async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const { verificationToken, formData: submittedForm } = body;
      const db = getAdminDb();

      const captchaCheck = await consumeVerificationToken(db, verificationToken);
      if (!captchaCheck.valid) {
        return res.status(400).json({ error: captchaCheck.error || 'CAPTCHA verification required.' });
      }

      const payloadSource = (submittedForm && typeof submittedForm === 'object') ? submittedForm : body;
      const sanitized: Record<string, any> = {};
      for (const [k, v] of Object.entries(payloadSource)) {
        if (['verificationToken', 'status', 'submittedAt', 'approved', 'reviewedBy', 'trackingId'].includes(k)) continue;
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          sanitized[k] = typeof v === 'string' ? v.trim().slice(0, 1000) : v;
        }
      }

      if (!sanitized.studentName && !sanitized.fullName) {
        return res.status(400).json({ error: 'Student name is required.' });
      }

      const currentBSYear = new Date().getFullYear() + 57;
      const trackingId = `SA-${currentBSYear}-${Date.now().toString().slice(-6)}`;

      const docRef = await db.collection('admissions').add({
        ...sanitized,
        trackingId,
        status: 'Pending',
        submittedAt: FieldValue.serverTimestamp(),
        submittedAtIso: new Date().toISOString()
      });

      return res.status(201).json({ success: true, id: docRef.id, trackingId });
    } catch (err: any) {
      console.error('[PUBLIC SUBMIT] Error submitting admission:', err);
      return res.status(500).json({ error: 'Failed to submit admission application.' });
    }
  });

  app.post('/api/public/submit-enquiry', rateLimiter(10, 60000), async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const { verificationToken } = body;
      const db = getAdminDb();

      const captchaCheck = await consumeVerificationToken(db, verificationToken);
      if (!captchaCheck.valid) {
        return res.status(400).json({ error: captchaCheck.error || 'CAPTCHA verification required.' });
      }

      const name = String(body.name || '').trim().slice(0, 200);
      const phone = String(body.phone || '').trim().slice(0, 40);
      const email = String(body.email || '').trim().slice(0, 200);
      const grade = String(body.grade || 'General Enquiry').trim().slice(0, 100);
      const message = String(body.message || '').trim().slice(0, 2000);
      const studentName = String(body.studentName || '').trim().slice(0, 200);

      if (!name || !phone || (!message && !studentName)) {
        return res.status(400).json({ error: 'Name, phone, and enquiry details are required.' });
      }

      const refId = `ENQ-${Date.now().toString().slice(-6)}`;
      const docRef = await db.collection('contact_enquiries').add({
        name,
        studentName,
        phone,
        email: email || 'N/A',
        grade,
        message,
        rawMessage: String(body.rawMessage || message).trim().slice(0, 2000),
        refId,
        status: 'unread',
        createdAt: new Date().toISOString(),
        submittedAt: FieldValue.serverTimestamp()
      });

      return res.status(201).json({ success: true, id: docRef.id, refId });
    } catch (err: any) {
      console.error('[PUBLIC SUBMIT] Error submitting enquiry:', err);
      return res.status(500).json({ error: 'Failed to submit contact enquiry.' });
    }
  });

  app.post('/api/public/submit-alumni', rateLimiter(10, 60000), async (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const { verificationToken } = body;
      const db = getAdminDb();

      const captchaCheck = await consumeVerificationToken(db, verificationToken);
      if (!captchaCheck.valid) {
        return res.status(400).json({ error: captchaCheck.error || 'CAPTCHA verification required.' });
      }

      const name = String(body.name || '').trim().slice(0, 200);
      const batch = String(body.batch || 'SEE Batch 2082').trim().slice(0, 100);
      const currentStatus = String(body.currentStatus || '').trim().slice(0, 200);
      const organization = String(body.organization || '').trim().slice(0, 200);

      if (!name || !currentStatus || !organization) {
        return res.status(400).json({ error: 'Name, current status, and organization are required.' });
      }

      const docRef = await db.collection('alumni_submissions').add({
        name,
        graduationYear: `${batch} Alumni`,
        batch,
        class: 'Class 10',
        seeBand: String(body.seeBand || '3.80 GPA').trim().slice(0, 50),
        currentStatus,
        organization,
        degree: String(body.degree || '').trim().slice(0, 200),
        location: String(body.location || '').trim().slice(0, 200),
        quote: String(body.quote || '').trim().slice(0, 1500),
        achievement: String(body.achievement || '').trim().slice(0, 300),
        category: String(body.category || 'Technology').trim().slice(0, 80),
        photo: null,
        featured: false,
        isGuestRecommended: true,
        status: 'pending',
        createdAt: new Date().toISOString()
      });

      return res.status(201).json({ success: true, id: docRef.id });
    } catch (err: any) {
      console.error('[PUBLIC SUBMIT] Error submitting alumni story:', err);
      return res.status(500).json({ error: 'Failed to submit alumni story.' });
    }
  });

  async function isTargetUserAdmin(targetUid: string): Promise<boolean> {
    const db = getAdminDb();
    try {
      const targetSnap = await db.collection('users').doc(targetUid).get();
      if (targetSnap.exists && String(targetSnap.data()?.role || '').trim().toLowerCase() === 'admin') {
        return true;
      }
    } catch (_) {}
    try {
      const targetAuthUser = await admin.auth().getUser(targetUid);
      const customClaims = targetAuthUser.customClaims || {};
      if (customClaims.role === 'admin' || customClaims.admin === true || (targetAuthUser.email || '').toLowerCase() === BOOTSTRAP_OWNER_EMAIL) {
        return true;
      }
    } catch (_) {}
    return false;
  }

  // Delete single user auth
  app.post('/api/users/delete-auth', rateLimiter(30, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const { uid } = req.body || {};
      if (!uid || typeof uid !== 'string' || !uid.trim()) {
        return res.status(400).json({ error: 'Missing or invalid target uid.' });
      }

      const targetUid = uid.trim();
      if (targetUid === adminUser.uid) {
        await recordServerAuditLog({
          actorUid: adminUser.uid,
          actorEmail: adminUser.email,
          actorRole: adminUser.role,
          adminTier: adminUser.adminTier,
          targetUid,
          action: 'USER_AUTH_DELETE_SELF_ATTEMPT',
          result: 'REJECTED',
          reason: 'Self-deletion prohibited',
          includeLedger: true
        });
        return res.status(400).json({ error: 'Administrators cannot delete their own authentication account.' });
      }

      // Check BOTH Firestore users/{uid}.role AND Auth customClaims for Secondary Admin protection
      if (adminUser.adminTier === 'secondary' && await isTargetUserAdmin(targetUid)) {
        return res.status(403).json({ error: 'Secondary administrators cannot delete other administrators.' });
      }

      try {
        await admin.auth().deleteUser(targetUid);
        await recordServerAuditLog({
          actorUid: adminUser.uid,
          actorEmail: adminUser.email,
          actorRole: adminUser.role,
          adminTier: adminUser.adminTier,
          targetUid,
          action: 'USER_AUTH_DELETED',
          result: 'SUCCESS',
          reason: 'Admin deleted user authentication account',
          includeLedger: true
        });
        return res.json({ success: true, message: 'User authentication record deleted successfully.' });
      } catch (authError: any) {
        if (authError.code === 'auth/user-not-found') {
          await recordServerAuditLog({
            actorUid: adminUser.uid,
            actorEmail: adminUser.email,
            actorRole: adminUser.role,
            adminTier: adminUser.adminTier,
            targetUid,
            action: 'USER_AUTH_DELETE_ATTEMPT',
            result: 'NOT_FOUND',
            reason: 'User auth account already deleted or does not exist',
            includeLedger: true
          });
          return res.json({ success: true, message: 'User authentication record already deleted.' });
        }
        await recordServerAuditLog({
          actorUid: adminUser.uid,
          actorEmail: adminUser.email,
          actorRole: adminUser.role,
          adminTier: adminUser.adminTier,
          targetUid,
          action: 'USER_AUTH_DELETE_FAILED',
          result: 'FAILED',
          reason: authError?.message || 'Firebase Auth deleteUser failure',
          includeLedger: true
        });
        return res.status(500).json({
          error: `Failed to delete Firebase Authentication record: ${authError?.message || 'Authentication service error'}`,
          code: authError?.code || 'AUTH_DELETION_FAILED'
        });
      }
    } catch (error) {
      console.error('[SECURITY] Unexpected error in /api/users/delete-auth:', error);
      return res.status(500).json({ error: 'Internal server error during account deletion.' });
    }
  });

  // Bulk delete user auth
  app.post('/api/users/delete-auth-bulk', rateLimiter(10, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const { uids } = req.body || {};
      if (!uids || !Array.isArray(uids) || uids.length === 0 || uids.some((u: any) => typeof u !== 'string' || !u.trim())) {
        return res.status(400).json({ error: 'Missing or invalid uids array. Must be a non-empty array of strings.' });
      }

      const targetUids = uids.map((u: string) => u.trim()).filter((u: string) => u !== adminUser.uid);

      const results = await Promise.all(
        targetUids.map(async (uid: string) => {
          if (adminUser.adminTier === 'secondary' && await isTargetUserAdmin(uid)) {
            await recordServerAuditLog({
              actorUid: adminUser.uid,
              actorEmail: adminUser.email,
              actorRole: adminUser.role,
              adminTier: adminUser.adminTier,
              targetUid: uid,
              action: 'BULK_USER_AUTH_DELETE_FORBIDDEN',
              result: 'REJECTED',
              reason: 'Secondary admin attempted to delete administrator in bulk',
              includeLedger: true
            });
            return { uid, status: 'forbidden', error: 'Secondary administrators cannot delete administrators.' };
          }
          try {
            await admin.auth().deleteUser(uid);
            await recordServerAuditLog({
              actorUid: adminUser.uid,
              actorEmail: adminUser.email,
              actorRole: adminUser.role,
              adminTier: adminUser.adminTier,
              targetUid: uid,
              action: 'BULK_USER_AUTH_DELETED',
              result: 'SUCCESS',
              reason: 'Admin bulk deleted user auth account',
              includeLedger: true
            });
            return { uid, status: 'deleted' };
          } catch (authError: any) {
            if (authError.code === 'auth/user-not-found') {
              await recordServerAuditLog({
                actorUid: adminUser.uid,
                actorEmail: adminUser.email,
                actorRole: adminUser.role,
                adminTier: adminUser.adminTier,
                targetUid: uid,
                action: 'BULK_USER_AUTH_DELETE_ATTEMPT',
                result: 'NOT_FOUND',
                reason: 'User auth account already deleted or does not exist',
                includeLedger: true
              });
              return { uid, status: 'already_deleted' };
            }
            await recordServerAuditLog({
              actorUid: adminUser.uid,
              actorEmail: adminUser.email,
              actorRole: adminUser.role,
              adminTier: adminUser.adminTier,
              targetUid: uid,
              action: 'BULK_USER_AUTH_DELETE_FAILED',
              result: 'FAILED',
              reason: authError?.message || 'Firebase Auth bulk delete failure',
              includeLedger: true
            });
            return { uid, status: 'failed', error: authError?.message || 'Authentication service error' };
          }
        })
      );

      return res.json({ success: results.every(r => r.status === 'deleted' || r.status === 'already_deleted'), results });
    } catch (error) {
      console.error('[SECURITY] Unexpected error in /api/users/delete-auth-bulk:', error);
      return res.status(500).json({ error: 'Internal server error during bulk account deletion.' });
    }
  });

  // ==========================================
  // LOGIN SECURITY & SESSION MANAGEMENT
  // ==========================================

  function toFirestoreValue(val: any): any {
    if (val === null || val === undefined) return { nullValue: null };
    if (typeof val === 'string') return { stringValue: val };
    if (typeof val === 'boolean') return { booleanValue: val };
    if (typeof val === 'number') {
      return Number.isInteger(val) ? { integerValue: val.toString() } : { doubleValue: val };
    }
    if (Array.isArray(val)) {
      return { arrayValue: { values: val.map(toFirestoreValue) } };
    }
    if (typeof val === 'object') {
      const fields: Record<string, any> = {};
      for (const [k, v] of Object.entries(val)) {
        fields[k] = toFirestoreValue(v);
      }
      return { mapValue: { fields } };
    }
    return { stringValue: String(val) };
  }

  function fromFirestoreValue(val: any): any {
    if (!val) return null;
    if ('stringValue' in val) return val.stringValue;
    if ('booleanValue' in val) return val.booleanValue;
    if ('integerValue' in val) return parseInt(val.integerValue, 10);
    if ('doubleValue' in val) return val.doubleValue;
    if ('timestampValue' in val) return val.timestampValue;
    if ('nullValue' in val) return null;
    if ('arrayValue' in val) return (val.arrayValue.values || []).map(fromFirestoreValue);
    if ('mapValue' in val) {
      const obj: Record<string, any> = {};
      for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
        obj[k] = fromFirestoreValue(v);
      }
      return obj;
    }
    return null;
  }

  function fromFirestoreDoc(doc: any): any {
    if (!doc || !doc.fields) return null;
    const data: Record<string, any> = {};
    for (const [k, v] of Object.entries(doc.fields)) {
      data[k] = fromFirestoreValue(v);
    }
    return data;
  }

  function toFirestoreFields(data: Record<string, any>): Record<string, any> {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(data)) {
      fields[k] = toFirestoreValue(v);
    }
    return fields;
  }

  function isDeliverableRealEmail(email: string): boolean {
    const clean = String(email || '').trim().toLowerCase();
    if (!clean || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return false;
    // Exclude synthetic student username aliases (e.g. std101@shikshantar.edu.np) that have no real mailbox
    if (clean.endsWith('@shikshantar.edu.np')) return false;
    return true;
  }

  function parseDeviceDetails(userAgent: string, clientBrowser?: unknown) {
    const ua = userAgent || '';
    let browser = 'Browser';
    let os = 'Unknown OS';
    let deviceType = 'Unknown Device';
    let deviceName = 'Unknown Device';

    const allowedClientBrowsers = new Set([
      'Brave',
      'Chrome',
      'Safari',
      'Firefox',
      'Edge',
      'Microsoft Edge',
      'Opera',
      'Vivaldi',
      'Samsung Internet',
      'Arc'
    ]);
    const cleanClientBrowser = typeof clientBrowser === 'string' ? clientBrowser.trim() : '';

    if (cleanClientBrowser && allowedClientBrowsers.has(cleanClientBrowser)) {
      browser = cleanClientBrowser === 'Microsoft Edge' ? 'Edge' : cleanClientBrowser;
    } else if (ua.includes('Edg/')) browser = 'Edge';
    else if (ua.includes('OPR/') || ua.includes('Opera/')) browser = 'Opera';
    else if (ua.includes('Vivaldi/')) browser = 'Vivaldi';
    else if (ua.includes('SamsungBrowser/')) browser = 'Samsung Internet';
    else if (ua.includes('Chrome/')) browser = 'Chrome';
    else if (ua.includes('Safari/') && !ua.includes('Chrome/')) browser = 'Safari';
    else if (ua.includes('Firefox/')) browser = 'Firefox';
    else if (ua.includes('MSIE') || ua.includes('Trident/')) browser = 'Internet Explorer';

    if (ua.includes('Windows') || ua.includes('Win32') || ua.includes('Win64')) os = 'Windows';
    else if (ua.includes('iPhone') || ua.includes('iPad') || ua.includes('iPod')) os = 'iOS';
    else if (ua.includes('Macintosh') || ua.includes('Mac OS X')) os = 'macOS';
    else if (ua.includes('Android')) os = 'Android';
    else if (ua.includes('Linux')) os = 'Linux';

    if (ua.includes('iPhone')) {
      deviceType = 'iPhone';
      deviceName = 'iPhone / iOS';
    } else if (ua.includes('iPad')) {
      deviceType = 'iPad';
      deviceName = 'iPad / iOS';
    } else if (ua.includes('Android')) {
      deviceType = ua.includes('Mobile') ? 'Android Phone' : 'Android Device';
      deviceName = `${deviceType} / Android`;
    } else if (os === 'macOS') {
      deviceType = 'MacBook';
      deviceName = 'MacBook / macOS';
    } else if (os === 'Windows') {
      deviceType = 'Windows PC';
      deviceName = 'Windows PC / Windows';
    } else if (os === 'Linux') {
      deviceType = 'Desktop';
      deviceName = 'Linux PC / Linux';
    } else {
      deviceType = 'Desktop';
      deviceName = 'Desktop Device';
    }

    return { browser, os, deviceType, deviceName, compositeName: `${browser} on ${os}` };
  }

  async function resolveApproximateLocation(ip: string, req?: Request): Promise<string> {
    // 0ms instant geolocation on Vercel Edge / Proxy headers
    if (req?.headers) {
      const rawCity = String(req.headers['x-vercel-ip-city'] || '').trim();
      const rawRegion = String(req.headers['x-vercel-ip-country-region'] || '').trim();
      const rawCountry = String(req.headers['x-vercel-ip-country'] || '').trim();
      if (rawCity || rawCountry) {
        const safeDecode = (s: string) => {
          try {
            return decodeURIComponent(s);
          } catch {
            return s;
          }
        };
        const parts = [safeDecode(rawCity), safeDecode(rawRegion), safeDecode(rawCountry)].filter(Boolean);
        if (parts.length > 0) {
          return parts.join(', ');
        }
      }
    }

    if (!ip || ip === '127.0.0.1' || ip === '::1' || ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('172.16.') || ip === 'localhost') {
      return 'Location unavailable';
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 900);
      const res = await fetch(`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,country,regionName,city`, {
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      if (res.ok) {
        const data = await res.json();
        if (data.status === 'success') {
          const parts = [data.city, data.regionName, data.country].filter(Boolean);
          if (parts.length > 0) {
            return parts.join(', ');
          }
        }
      }
    } catch {}

    return 'Location unavailable';
  }

  async function sendLoginAlertEmail(details: {
    toEmail: string;
    userName: string;
    deviceName: string;
    browser: string;
    operatingSystem: string;
    approximateLocation: string;
    ipAddress: string;
    dateTimeStr: string;
  }) {
    const subject = 'Shikshantar Academy – New Sign-In Detected';

    const textBody = [
      'SHIKSHANTAR ACADEMY',
      'Karjanha Municipality, Bastipur-05, Siraha, Nepal',
      'Phone: +977 9709867048, +977 9807790805 | Web: https://shikshantaracademy.edu.np',
      '',
      'New sign-in detected on your account.',
      '',
      `Account: ${details.userName}`,
      `Device: ${details.deviceName}`,
      `Browser: ${details.browser}`,
      `Operating System: ${details.operatingSystem}`,
      `Approximate Location: ${details.approximateLocation}`,
      `IP Address: ${details.ipAddress}`,
      `Date & Time: ${details.dateTimeStr}`,
      '',
      'If this was not you, open Login Activity in your profile and revoke the unfamiliar session immediately.',
      '',
      'Portal: https://shikshantaracademy.edu.np/'
    ].join('\n');

    const safeName = escapeHtml(details.userName);
    const safeDevice = escapeHtml(details.deviceName);
    const safeBrowser = escapeHtml(details.browser);
    const safeOs = escapeHtml(details.operatingSystem);
    const safeLocation = escapeHtml(details.approximateLocation);
    const safeIp = escapeHtml(details.ipAddress);
    const safeTime = escapeHtml(details.dateTimeStr);

    const htmlBody = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 560px; margin: 0 auto; color: #1e293b; background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden;">
        <div style="background: #0a2540; padding: 20px 24px; border-bottom: 3px solid #f1c40f;">
          <table style="width: 100%; border-collapse: collapse;">
            <tr>
              <td style="width: 52px; vertical-align: middle;">
                <img src="https://shikshantaracademy.edu.np/logo.png" alt="Shikshantar Academy Logo" width="44" height="44" style="display: block; width: 44px; height: 44px; object-fit: contain; background: #ffffff; border-radius: 10px; padding: 4px;" />
              </td>
              <td style="padding-left: 12px; vertical-align: middle;">
                <div style="font-size: 16px; font-weight: 800; color: #ffffff; letter-spacing: 0.4px;">SHIKSHANTAR ACADEMY</div>
                <div style="font-size: 11px; color: #cbd5e1; margin-top: 2px;">Karjanha Municipality, Bastipur-05, Siraha, Nepal &bull; Account Security</div>
              </td>
            </tr>
          </table>
        </div>

        <div style="padding: 24px;">
          <h2 style="margin: 0 0 8px 0; font-size: 18px; font-weight: 700; color: #0f172a;">New sign-in detected</h2>
          <p style="font-size: 14px; color: #475569; margin: 0 0 18px 0; line-height: 1.55;">
            A sign-in to your Shikshantar Academy Portal account was recorded with the following details:
          </p>

          <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px 16px; margin-bottom: 18px; font-size: 13px;">
            <table style="width: 100%; border-collapse: collapse;">
              <tr><td style="padding: 5px 0; color: #64748b; width: 40%;">Account</td><td style="padding: 5px 0; font-weight: 700; color: #0f172a;">${safeName}</td></tr>
              <tr><td style="padding: 5px 0; color: #64748b;">Device</td><td style="padding: 5px 0; font-weight: 600; color: #0f172a;">${safeDevice}</td></tr>
              <tr><td style="padding: 5px 0; color: #64748b;">Browser &amp; OS</td><td style="padding: 5px 0; font-weight: 600; color: #0f172a;">${safeBrowser} &bull; ${safeOs}</td></tr>
              <tr><td style="padding: 5px 0; color: #64748b;">Approx. Location</td><td style="padding: 5px 0; font-weight: 600; color: #0f172a;">${safeLocation}</td></tr>
              <tr><td style="padding: 5px 0; color: #64748b;">IP Address</td><td style="padding: 5px 0; font-family: 'SFMono-Regular', Consolas, monospace; font-weight: 600; color: #0f172a;">${safeIp}</td></tr>
              <tr><td style="padding: 5px 0; color: #64748b;">Date &amp; Time</td><td style="padding: 5px 0; font-weight: 600; color: #0f172a;">${safeTime}</td></tr>
            </table>
          </div>

          <p style="font-size: 13px; color: #475569; margin: 0 0 18px 0; line-height: 1.5;">
            If this was not you, open <strong>Login Activity</strong> in your profile and revoke the unfamiliar session immediately.
          </p>

          <div style="margin: 20px 0; text-align: center;">
            <a href="https://shikshantaracademy.edu.np/" target="_blank" rel="noopener noreferrer" style="display: inline-block; background-color: #0a2540; color: #ffffff; padding: 11px 24px; font-size: 13px; font-weight: 700; text-decoration: none; border-radius: 9px;">
              Open Shikshantar Academy Portal
            </a>
          </div>

          <div style="padding-top: 16px; border-top: 1px solid #f1f5f9; font-size: 11px; color: #64748b; text-align: center; line-height: 1.65;">
            <strong style="color: #0a2540;">Shikshantar Academy</strong><br />
            Karjanha Municipality, Bastipur-05, Siraha, Nepal<br />
            Phone: +977 9709867048, +977 9807790805 &bull; Email: academyshikshantar@gmail.com<br />
            <a href="https://shikshantaracademy.edu.np" style="color: #0a2540; text-decoration: none;">shikshantaracademy.edu.np</a>
          </div>
        </div>
      </div>
    `;

    return dispatchSecurityEmail({
      toEmail: details.toEmail,
      subject,
      textBody,
      htmlBody,
      logPrefix: 'LOGIN SECURITY'
    });
  }

  function maskEmailAddress(email: string): string {
    const clean = String(email || '').trim();
    const parts = clean.split('@');
    if (parts.length !== 2) return clean;
    const [local, domain] = parts;
    if (local.length <= 2) return `${local[0] || '*'}***@${domain}`;
    return `${local.slice(0, 2)}${'*'.repeat(Math.min(6, Math.max(2, local.length - 3)))}${local.slice(-1)}@${domain}`;
  }

  function normalizeLocationKey(location: string): string {
    const norm = String(location || '').trim().toLowerCase();
    if (!norm || norm === 'unknown location' || norm === 'local network' || norm === 'localhost' || norm === 'unknown') {
      return '';
    }
    return norm.replace(/\s+/g, ' ');
  }

  const COUNTRY_ALIASES: Record<string, string> = {
    in: 'india',
    ind: 'india',
    np: 'nepal',
    npl: 'nepal',
    us: 'united states',
    usa: 'united states',
    'united states of america': 'united states',
    gb: 'united kingdom',
    uk: 'united kingdom',
    gbr: 'united kingdom',
    'great britain': 'united kingdom',
    ae: 'united arab emirates',
    are: 'united arab emirates',
    uae: 'united arab emirates',
    kr: 'south korea',
    kor: 'south korea',
    'republic of korea': 'south korea',
    'korea, republic of': 'south korea'
  };

  let regionDisplayNames: Intl.DisplayNames | null = null;
  try {
    regionDisplayNames = new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    regionDisplayNames = null;
  }

  function extractCanonicalCountry(location: string): string {
    const norm = normalizeLocationKey(location);
    if (!norm) return '';
    const segments = norm
      .split(',')
      .map((s) => s.trim().replace(/\.+$/, ''))
      .filter(Boolean);
    if (segments.length === 0) return '';
    const rawCountry = segments[segments.length - 1];
    if (COUNTRY_ALIASES[rawCountry]) return COUNTRY_ALIASES[rawCountry];
    if (/^[a-z]{2}$/.test(rawCountry) && regionDisplayNames) {
      try {
        const resolved = regionDisplayNames.of(rawCountry.toUpperCase());
        if (resolved) {
          const resolvedNorm = resolved.trim().toLowerCase();
          return COUNTRY_ALIASES[resolvedNorm] || resolvedNorm;
        }
      } catch {
        // Fallback to rawCountry
      }
    }
    return rawCountry;
  }

  /**
   * Returns true only when an already cryptographically-verified trusted browser
   * jumps across countries (preventing false NEW_LOCATION OTP prompts caused by
   * normal ISP IP/city rotation within the same country, e.g. Pune -> Mumbai).
   */
  function isMaterialLocationChange(savedLoc: string, currentLoc: string): boolean {
    const savedCountry = extractCanonicalCountry(savedLoc);
    const currentCountry = extractCanonicalCountry(currentLoc);
    if (!savedCountry || !currentCountry) return false;
    return savedCountry !== currentCountry;
  }

  function buildTrustedDeviceDocId(uid: string, rawToken: string): string {
    return resolveTrustedDeviceDocId(uid, rawToken);
  }

  function hashDeviceOtp(otp: string, salt: string): string {
    return crypto.createHash('sha256').update(`${salt}:${otp}`).digest('hex');
  }

  function escapeHtml(val: unknown): string {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  async function dispatchSecurityEmail(params: {
    toEmail: string;
    subject: string;
    textBody: string;
    htmlBody: string;
    bypassCooldown?: boolean;
    logPrefix: string;
  }): Promise<{
    success: boolean;
    simulated?: boolean;
    authFailed?: boolean;
    senderEmail: string;
    errorCode?: string;
    errorHint?: string;
    error?: string;
  }> {
    const smtpConfig = getSmtpTransportConfig();

    // 1. Prefer Resend HTTPS API when RESEND_API_KEY is configured (sends authentically from securityalerts@shikshantaracademy.edu.np in ~150ms)
    if (smtpConfig.resendApiKey) {
      const officialFrom = smtpConfig.fromSecurity || 'securityalerts@shikshantaracademy.edu.np';
      try {
        const controller = new AbortController();
        const tid = setTimeout(() => controller.abort(), 8000);
        const rRes = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${smtpConfig.resendApiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            from: `Shikshantar Academy Security <${officialFrom}>`,
            reply_to: officialFrom,
            to: [params.toEmail],
            subject: params.subject,
            text: params.textBody,
            html: params.htmlBody
          }),
          signal: controller.signal
        });
        clearTimeout(tid);
        if (rRes.ok) {
          console.log(`[${params.logPrefix}] Sent via Resend (${officialFrom}) to ${maskEmailAddress(params.toEmail)}`);
          return { success: true, senderEmail: officialFrom };
        }
        const errBody = await rRes.text().catch(() => '');
        console.error(`[${params.logPrefix}] Resend API rejected (${rRes.status}):`, errBody.slice(0, 240));
        // Fall through to SMTP if SMTP is also configured
        if (!smtpConfig.transportOptions) {
          return {
            success: false,
            senderEmail: officialFrom,
            errorCode: `RESEND_${rRes.status}`,
            errorHint: 'Email provider rejected the sender domain or API key. Verify RESEND_API_KEY and domain DNS records.'
          };
        }
      } catch (resendErr: any) {
        console.error(`[${params.logPrefix}] Resend request error:`, resendErr?.message || resendErr);
        if (!smtpConfig.transportOptions) {
          return {
            success: false,
            senderEmail: officialFrom,
            errorCode: 'RESEND_NETWORK',
            errorHint: 'Could not reach the email delivery service. Please click Resend Code.'
          };
        }
      }
    }

    // 2. Nodemailer SMTP transport (with automatic Gmail port 465 <-> 587 TLS retry)
    const smtpSender = smtpConfig.fromSecurity || smtpConfig.user || 'securityalerts@shikshantaracademy.edu.np';
    const isGmailSmtp = smtpConfig.host.toLowerCase().includes('gmail');
    const smtpFromAddr = isGmailSmtp ? (smtpConfig.user || smtpSender) : smtpSender;
    if (!smtpConfig.configured || !smtpConfig.transportOptions) {
      console.log(`[${params.logPrefix} SIMULATED] Mail for ${maskEmailAddress(params.toEmail)} from ${smtpSender}`);
      return { success: true, simulated: true, senderEmail: smtpSender };
    }

    const smtpCredFingerprint = crypto
      .createHash('sha256')
      .update(`${smtpConfig.host}|${smtpConfig.port}|${smtpConfig.user}|${String(smtpConfig.transportOptions?.auth?.pass || '')}`)
      .digest('hex')
      .slice(0, 16);
    const cooldownState = (sendLoginAlertEmail as any)._authCooldownState as
      | { fingerprint: string; untilMs: number }
      | undefined;

    if (
      !params.bypassCooldown &&
      cooldownState &&
      cooldownState.fingerprint === smtpCredFingerprint &&
      cooldownState.untilMs > Date.now()
    ) {
      return {
        success: false,
        simulated: false,
        authFailed: true,
        senderEmail: smtpFromAddr,
        errorCode: 'SMTP_AUTH_FAILED',
        errorHint: 'Mail server rejected SMTP_USER / SMTP_PASSWORD. Configure RESEND_API_KEY or update SMTP_USER and a valid 16-character Google App Password (SMTP_PASSWORD) in Settings / Environment Variables.'
      };
    }

    const sendWithOptions = async (opts: Record<string, any>, fromAddr: string) => {
      const transporter = nodemailer.createTransport(opts as any);
      await transporter.sendMail({
        from: `"Shikshantar Academy Security" <${fromAddr}>`,
        replyTo: smtpSender,
        to: params.toEmail,
        subject: params.subject,
        text: params.textBody,
        html: params.htmlBody
      });
    };

    try {
      await sendWithOptions(smtpConfig.transportOptions, smtpFromAddr);
      (sendLoginAlertEmail as any)._authCooldownState = undefined;
      console.log(`[${params.logPrefix}] Sent via SMTP (${smtpFromAddr}) to ${maskEmailAddress(params.toEmail)}`);
      return { success: true, senderEmail: smtpFromAddr };
    } catch (firstErr: any) {
      const errMsg = String(firstErr?.message || '');
      const isAuth = isSmtpAuthError(firstErr);

      // If Gmail/SMTP failed on TLS/port (not auth), immediately retry on alternate TLS port (465 <-> 587)
      if (!isAuth && isGmailSmtp) {
        const altPort = smtpConfig.port === 465 ? 587 : 465;
        const altSecure = altPort === 465;
        const altOpts = {
          ...smtpConfig.transportOptions,
          port: altPort,
          secure: altSecure,
          ...(altPort === 587 ? { requireTLS: true } : { requireTLS: undefined })
        };
        try {
          await sendWithOptions(altOpts, smtpFromAddr);
          (sendLoginAlertEmail as any)._authCooldownState = undefined;
          console.log(`[${params.logPrefix}] Sent via SMTP fallback port ${altPort} to ${maskEmailAddress(params.toEmail)}`);
          return { success: true, senderEmail: smtpFromAddr };
        } catch (retryErr: any) {
          console.warn(`[${params.logPrefix}] SMTP fallback port ${altPort} failed:`, retryErr?.code || retryErr?.message);
          firstErr = retryErr;
        }
      }

      if (isSmtpAuthError(firstErr)) {
        (sendLoginAlertEmail as any)._authCooldownState = {
          fingerprint: smtpCredFingerprint,
          untilMs: Date.now() + 2 * 60 * 1000
        };
        console.info(`[${params.logPrefix}] Outbound SMTP credentials not accepted by mail provider. Update RESEND_API_KEY or SMTP_PASSWORD in Settings.`);
        return {
          success: false,
          authFailed: true,
          senderEmail: smtpFromAddr,
          errorCode: 'SMTP_AUTH_FAILED',
          errorHint: 'Mail server rejected SMTP login credentials. Configure RESEND_API_KEY or set a fresh 16-character Google App Password for SMTP_PASSWORD in Settings / Environment Variables.',
          error: 'SMTP credentials rejected by mail provider.'
        };
      }

      const code = String(firstErr?.code || 'SMTP_ERROR');
      console.info(`[${params.logPrefix}] Outbound SMTP delivery deferred (${code}).`);
      return {
        success: false,
        senderEmail: smtpFromAddr,
        errorCode: code,
        errorHint: `Email server could not deliver the code (${code}). Please click Resend Code or check mail settings.`,
        error: errMsg || 'Failed to dispatch verification email.'
      };
    }
  }

  async function sendDeviceVerificationOtpEmail(details: {
    toEmail: string;
    userName: string;
    otpCode: string;
    reasonLabel: string;
    deviceName: string;
    browser: string;
    operatingSystem: string;
    approximateLocation: string;
    ipAddress: string;
    dateTimeStr: string;
    expiresMinutes: number;
    bypassCooldown?: boolean;
  }): Promise<{
    success: boolean;
    simulated?: boolean;
    authFailed?: boolean;
    senderEmail: string;
    errorCode?: string;
    errorHint?: string;
    error?: any;
  }> {
    const subject = 'Shikshantar Academy – Sign-In Verification Code';
    const textBody = [
      `SHIKSHANTAR ACADEMY`,
      `Karjanha Municipality, Bastipur-05, Siraha, Nepal`,
      `Phone: +977 9709867048, +977 9807790805 | Web: https://shikshantaracademy.edu.np`,
      '',
      `Dear ${details.userName},`,
      '',
      `A sign-in attempt to your Shikshantar Academy Portal account was detected from a ${details.reasonLabel}.`,
      `Use the 6-digit verification code below to confirm this device:`,
      '',
      `Verification Code: ${details.otpCode}`,
      `Expires in: ${details.expiresMinutes} minutes (Single use only)`,
      '',
      `Device: ${details.deviceName}`,
      `Browser: ${details.browser}`,
      `Operating System: ${details.operatingSystem}`,
      `Approximate Location: ${details.approximateLocation}`,
      `IP Address: ${details.ipAddress}`,
      `Date & Time: ${details.dateTimeStr}`,
      '',
      `If you did NOT attempt this sign-in, DO NOT share this code with anyone and change your password immediately.`,
      '',
      `Shikshantar Academy Security Team`,
      `Karjanha Municipality, Bastipur-05, Siraha, Nepal`,
      `Support: +977 9709867048 | academyshikshantar@gmail.com | https://shikshantaracademy.edu.np`
    ].join('\n');

    const safeName = escapeHtml(details.userName);
    const safeReason = escapeHtml(details.reasonLabel);
    const safeDevice = escapeHtml(details.deviceName);
    const safeBrowser = escapeHtml(details.browser);
    const safeOs = escapeHtml(details.operatingSystem);
    const safeLocation = escapeHtml(details.approximateLocation);
    const safeIp = escapeHtml(details.ipAddress);
    const safeTime = escapeHtml(details.dateTimeStr);
    const cleanOtp = escapeHtml(details.otpCode);

    const htmlBody = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 560px; margin: 0 auto; color: #1e293b; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden; background: #ffffff;">
        <div style="background: #0a2540; padding: 20px 24px; border-bottom: 3px solid #f1c40f;">
          <table style="width: 100%; border-collapse: collapse;">
            <tr>
              <td style="width: 54px; vertical-align: middle;">
                <img src="https://shikshantaracademy.edu.np/logo.png" alt="Shikshantar Academy Logo" width="46" height="46" style="display: block; width: 46px; height: 46px; object-fit: contain; background: #ffffff; border-radius: 10px; padding: 4px;" />
              </td>
              <td style="padding-left: 14px; vertical-align: middle;">
                <div style="font-size: 16px; font-weight: 800; color: #ffffff; letter-spacing: 0.4px; line-height: 1.2;">SHIKSHANTAR ACADEMY</div>
                <div style="font-size: 11px; color: #cbd5e1; margin-top: 3px; line-height: 1.35;">Karjanha Municipality, Bastipur-05, Siraha, Nepal</div>
                <div style="font-size: 10px; color: #f1c40f; margin-top: 2px; font-weight: 600; letter-spacing: 0.5px; text-transform: uppercase;">Official Account Security Verification</div>
              </td>
            </tr>
          </table>
        </div>

        <div style="padding: 24px;">
          <h2 style="margin: 0 0 10px 0; font-size: 18px; font-weight: 700; color: #0f172a;">Confirm your sign-in, ${safeName}</h2>
          <p style="font-size: 14px; color: #475569; margin: 0 0 18px 0; line-height: 1.55;">
            We detected a sign-in attempt to your Shikshantar Academy account from a <strong>${safeReason}</strong>. Enter the 6-digit security code below to continue:
          </p>

          <div style="background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 12px; padding: 20px 18px; text-align: center; margin-bottom: 18px;">
            <div style="font-size: 11px; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 10px;">One-Time Security Code</div>
            <div style="display: inline-block; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 10px 22px; font-size: 32px; font-weight: 800; color: #0a2540; letter-spacing: 8px; padding-left: 30px; font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace; user-select: all; -webkit-user-select: all; cursor: pointer;">${cleanOtp}</div>
            <div style="font-size: 11px; color: #0a2540; font-weight: 600; margin-top: 10px;">Click or tap the code above to select all 6 digits &amp; copy</div>
            <div style="font-size: 11px; color: #64748b; margin-top: 4px;">Valid for ${details.expiresMinutes} minutes &bull; Single use only</div>
          </div>

          <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px 16px; margin-bottom: 18px; font-size: 13px;">
            <table style="width: 100%; border-collapse: collapse;">
              <tr><td style="padding: 4px 0; color: #64748b; width: 42%;">Device</td><td style="padding: 4px 0; font-weight: 600; color: #0f172a;">${safeDevice}</td></tr>
              <tr><td style="padding: 4px 0; color: #64748b;">Browser &amp; OS</td><td style="padding: 4px 0; font-weight: 600; color: #0f172a;">${safeBrowser} &bull; ${safeOs}</td></tr>
              <tr><td style="padding: 4px 0; color: #64748b;">Approx. Location</td><td style="padding: 4px 0; font-weight: 600; color: #0f172a;">${safeLocation}</td></tr>
              <tr><td style="padding: 4px 0; color: #64748b;">IP Address</td><td style="padding: 4px 0; font-family: 'SFMono-Regular', Consolas, monospace; font-weight: 600; color: #0f172a;">${safeIp}</td></tr>
              <tr><td style="padding: 4px 0; color: #64748b;">Date &amp; Time</td><td style="padding: 4px 0; font-weight: 600; color: #0f172a;">${safeTime}</td></tr>
            </table>
          </div>

          <p style="font-size: 12px; color: #b91c1c; background: #fef2f2; border: 1px solid #fecaca; border-radius: 8px; padding: 10px 12px; margin: 0 0 18px 0; line-height: 1.5;">
            <strong>Didn't try to sign in?</strong> Ignore this email — the sign-in is blocked without this code. Never share this code with anyone, including school staff, and update your password immediately.
          </p>

          <div style="padding-top: 16px; border-top: 1px solid #e2e8f0; font-size: 11px; color: #64748b; text-align: center; line-height: 1.65;">
            <strong style="color: #0a2540;">Shikshantar Academy</strong><br />
            Karjanha Municipality, Bastipur-05, Siraha, Nepal<br />
            Phone: +977 9709867048, +977 9807790805<br />
            Email: academyshikshantar@gmail.com &bull; <a href="https://shikshantaracademy.edu.np" style="color: #0a2540; text-decoration: none;">shikshantaracademy.edu.np</a>
          </div>
        </div>
      </div>
    `;

    return dispatchSecurityEmail({
      toEmail: details.toEmail,
      subject,
      textBody,
      htmlBody,
      bypassCooldown: details.bypassCooldown,
      logPrefix: 'DEVICE OTP'
    });
  }

  // 1. Record Login Event with Risk-Based Device Trust & New Browser/Location OTP Gate
  app.post('/api/auth/record-login', rateLimiter(30, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res, { allowPendingDeviceVerification: true });
      if (!authUser) return;

      const { sessionId, loginEventId, deviceTrustToken, clientBrowser } = req.body || {};
      if (!sessionId || typeof sessionId !== 'string' || !sessionId.trim()) {
        return res.status(400).json({ error: 'Missing or invalid sessionId.' });
      }

      const parsedCookies = parseCookieHeader(req);
      const cleanSessionId = sessionId.trim();
      const cleanLoginEventId = (typeof loginEventId === 'string' && loginEventId.trim())
        ? loginEventId.trim()
        : `login_${authUser.uid}_${Date.now()}`;
      const incomingTrustToken = (
        typeof deviceTrustToken === 'string' && deviceTrustToken.trim()
          ? deviceTrustToken.trim()
          : String(req.headers['x-shikshantar-device-token'] || parsedCookies.shikshantar_dt || '').trim()
      );

      const db = getAdminDb();
      const nowMs = getEffectiveNowMs(req);
      const normEmail = String(authUser.email || '').trim().toLowerCase();
      if (normEmail && !shouldSkipAdminFirestore()) {
        try {
          const acctKey = `login_acct_${crypto.createHash('sha256').update(normEmail).digest('hex').slice(0, 32)}`;
          const acctSnap = await db.collection('security_rate_limits').doc(acctKey).get();
          const lockedUntilMs = Number(acctSnap.data()?.lockedUntilMs || 0);
          if (lockedUntilMs > nowMs) {
            const retryAfterSeconds = Math.ceil((lockedUntilMs - nowMs) / 1000);
            return res.status(423).json({
              error: `Account is temporarily locked for ${Math.ceil(retryAfterSeconds / 60)} minute(s). Please wait before signing in.`,
              locked: true,
              retryAfterSeconds,
              lockedUntil: new Date(lockedUntilMs).toISOString()
            });
          }
        } catch (lockErr: any) {
          if (!isAdminCredentialError(lockErr)) throw lockErr;
          markAdminCredentialsUnavailable();
        }
      }

      const userData = authUser.userData || {};
      const userName = userData.fullName || userData.name || authUser.email.split('@')[0];
      const userRole = authUser.role;
      const activeSessions: string[] = Array.isArray(userData.activeSessions) ? [...userData.activeSessions] : [];
      // Enforce 6-digit email OTP on unrecognized devices for ALL accounts with a real deliverable email
      const requiresDeviceOtp =
        (userRole === 'admin' || userRole === 'teacher' || userRole === 'student') &&
        isDeliverableRealEmail(authUser.email);

      const sessionDoc = await hybridGetDoc(db, authUser.rawToken, 'user_sessions', cleanSessionId);
      const existingSession: any = sessionDoc.exists ? sessionDoc.data : null;

      if (existingSession && existingSession.userUid && existingSession.userUid !== authUser.uid) {
        return res.status(403).json({ error: 'Forbidden: Session identifier belongs to another user.' });
      }
      if (existingSession && existingSession.status === 'REVOKED') {
        return res.status(401).json({ error: 'Session has been revoked. Please sign in again.', revoked: true });
      }

      const now = new Date();
      const nowIso = now.toISOString();
      const ua = req.headers['user-agent'] || '';
      const device = parseDeviceDetails(ua, clientBrowser);
      const forwarded = req.headers['x-forwarded-for'];
      const ip = typeof forwarded === 'string'
        ? forwarded.split(',')[0].trim()
        : (req.socket.remoteAddress || req.ip || '127.0.0.1');
      const location = await resolveApproximateLocation(ip, req);
      const dateTimeFormatted = now.toLocaleDateString('en-US', {
        timeZone: 'Asia/Kathmandu',
        day: 'numeric',
        month: 'long',
        year: 'numeric'
      }) + ', ' + now.toLocaleTimeString('en-US', {
        timeZone: 'Asia/Kathmandu',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
      }) + ' NPT';
      const smtpConfig = getSmtpTransportConfig();
      const isSecureReq = req.secure || req.headers['x-forwarded-proto'] === 'https';
      const cookieOpts = {
        httpOnly: true,
        path: '/api',
        sameSite: (isSecureReq ? 'none' : 'lax') as 'none' | 'lax',
        secure: isSecureReq,
        maxAge: 30 * 24 * 60 * 60 * 1000
      };
      const currentSessionSeal = issueSessionSeal(authUser.uid, cleanSessionId);

      // A. Existing ACTIVE session refresh -> touch lastActiveAt only (ZERO duplicate emails!)
      const existingSessionSealValid = existingSession && (
        verifySessionSeal(authUser.uid, cleanSessionId, existingSession.sessionSeal) ||
        !requiresDeviceOtp ||
        (!sessionDoc.viaRest && !existingSession.sessionSeal)
      );
      if (existingSession && existingSession.status === 'ACTIVE' && existingSessionSealValid) {
        if (!activeSessions.includes(cleanSessionId)) {
          await syncUserSessionState(db, authUser.rawToken, authUser.uid, {
            addSessionId: cleanSessionId
          });
        }
        await hybridSetDoc(
          db,
          authUser.rawToken,
          'user_sessions',
          cleanSessionId,
          {
            userUid: authUser.uid,
            status: 'ACTIVE',
            sessionSeal: existingSession.sessionSeal || currentSessionSeal,
            lastActiveAt: nowIso,
            updatedAt: nowIso
          },
          { merge: true }
        );
        res.cookie('shikshantar_sid', cleanSessionId, cookieOpts);
        return res.json({
          success: true,
          alreadyProcessed: true,
          requiresDeviceVerification: false,
          sessionId: cleanSessionId,
          session: { ...existingSession, lastActiveAt: nowIso, updatedAt: nowIso }
        });
      }

      // B. Existing PENDING_VERIFICATION session refresh -> reuse active challenge without spamming new OTPs
      if (existingSession && existingSession.status === 'PENDING_VERIFICATION' && requiresDeviceOtp) {
        let activeChallenge: any = null;
        let reusedChallengeToken = '';
        if (!shouldSkipAdminFirestore()) {
          try {
            const challengeSnap = await db.collection('device_verification_challenges').doc(cleanSessionId).get();
            const ch = challengeSnap.exists ? challengeSnap.data() : null;
            if (ch && ch.status === 'PENDING' && Number(ch.expiresAtMs || 0) > nowMs) {
              activeChallenge = ch;
              reusedChallengeToken = issueSignedOtpChallengeToken({
                uid: authUser.uid,
                sid: cleanSessionId,
                h: String(ch.otpHash || ''),
                s: String(ch.otpSalt || ''),
                r: String(ch.reason || existingSession.verificationReason || 'NEW_BROWSER_OR_DEVICE'),
                b: String(ch.browser || existingSession.browser || device.browser),
                o: String(ch.os || existingSession.operatingSystem || device.os),
                d: String(ch.deviceName || existingSession.deviceName || device.deviceName),
                loc: String(ch.location || existingSession.approximateLocation || location),
                ip: String(ch.ipAddress || existingSession.ipAddress || ip),
                rc: Number(ch.resendCount || 0),
                ls: Number(ch.lastSentAtMs || nowMs),
                exp: Number(ch.expiresAtMs || nowMs + 600000),
                ed: ch.emailDispatched === true,
                sn: ch.smtpNotConfigured === true
              });
            }
          } catch (chErr: any) {
            if (!isAdminCredentialError(chErr)) throw chErr;
            markAdminCredentialsUnavailable();
          }
        }

        if (!activeChallenge && parsedCookies.shikshantar_otp_ch) {
          const parsedSignedCh = verifySignedOtpChallengeToken(
            parsedCookies.shikshantar_otp_ch,
            authUser.uid,
            cleanSessionId
          );
          if (parsedSignedCh && Number(parsedSignedCh.exp || 0) > nowMs) {
            const attemptKey = `${authUser.uid}:${cleanSessionId}:${parsedSignedCh.s}`;
            const attemptState = statelessOtpAttempts.get(attemptKey);
            if (!attemptState?.locked) {
              activeChallenge = {
                reason: parsedSignedCh.r,
                expiresAtMs: parsedSignedCh.exp,
                lastSentAtMs: parsedSignedCh.ls,
                emailDispatched: parsedSignedCh.ed,
                smtpNotConfigured: parsedSignedCh.sn
              };
              reusedChallengeToken = parsedCookies.shikshantar_otp_ch;
            }
          }
        }

        if (activeChallenge) {
          const remainingSec = Math.max(1, Math.ceil((Number(activeChallenge.expiresAtMs) - nowMs) / 1000));
          const cooldownLeft =
            activeChallenge.emailDispatched === true
              ? Math.max(0, Math.ceil(((Number(activeChallenge.lastSentAtMs || 0) + 60000) - nowMs) / 1000))
              : 0;
          return res.json({
            success: true,
            requiresDeviceVerification: true,
            sessionId: cleanSessionId,
            verification: {
              sessionId: cleanSessionId,
              maskedEmail: maskEmailAddress(authUser.email),
              senderEmail: smtpConfig.fromSecurity || 'securityalerts@shikshantaracademy.edu.np',
              reason: activeChallenge.reason || existingSession.verificationReason || 'NEW_BROWSER_OR_DEVICE',
              browser: existingSession.browser || device.browser,
              os: existingSession.operatingSystem || device.os,
              deviceName: existingSession.deviceName || device.deviceName,
              location: existingSession.approximateLocation || location,
              ipAddress: existingSession.ipAddress || ip,
              expiresInSeconds: remainingSec,
              resendCooldownSeconds: cooldownLeft,
              emailDispatched: activeChallenge.emailDispatched === true,
              smtpNotConfigured: activeChallenge.smtpNotConfigured === true,
              challengeToken: reusedChallengeToken || undefined
            }
          });
        }
      }

      // C. Evaluate Trusted Devices for this user
      const TRUST_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
      const trustedQuery = await hybridQueryEq(
        db,
        authUser.rawToken,
        'trusted_devices',
        'userUid',
        authUser.uid
      );
      const activeTrustedDocs = trustedQuery.docs.filter((d) => {
        const data = d.data || {};
        return data.revoked !== true && Number(data.expiresAtMs || 0) > nowMs;
      });
      // Once a user has EVER been enrolled (even if all trusted devices were later revoked or expired),
      // NEVER auto-trust a new device without passing 6-digit OTP verification!
      const hasPriorEnrollment =
        userData.deviceVerificationEnforced === true ||
        trustedQuery.docs.length > 0;

      const currentLocKey = normalizeLocationKey(location);
      let matchedTrustDocId: string | null = null;
      let locationDriftTrustDocId: string | null = null;
      let upgradedTrustToken: string | null = null;
      let verificationReason: 'NEW_BROWSER_OR_DEVICE' | 'NEW_LOCATION' | 'DEVICE_MISMATCH' | null = null;

      if (activeTrustedDocs.length === 0 && !hasPriorEnrollment) {
        // First trusted device ever -> register automatically as Trusted Device #1
        const issuedFirst = issueSignedTrustToken({
          uid: authUser.uid,
          browser: device.browser,
          os: device.os,
          locationKey: currentLocKey,
          nowMs,
          ttlMs: TRUST_TTL_MS
        });
        const firstTrustToken = issuedFirst.token;
        const firstTrustDocId = issuedFirst.deviceId;
        await hybridSetDoc(db, authUser.rawToken, 'trusted_devices', firstTrustDocId, {
          userUid: authUser.uid,
          email: authUser.email,
          role: userRole,
          browser: device.browser,
          os: device.os,
          deviceName: device.deviceName,
          lastLocation: location,
          lastIp: ip,
          revoked: false,
          signedTrust: true,
          createdAt: nowIso,
          lastUsedAt: nowIso,
          expiresAtMs: nowMs + TRUST_TTL_MS
        });

        await syncUserSessionState(db, authUser.rawToken, authUser.uid, {
          addSessionId: cleanSessionId,
          enforceDeviceVerification: requiresDeviceOtp
        });

        let emailResult: { success: boolean; simulated?: boolean; error?: any } = { success: false, error: 'Email skipped' };
        if (authUser.email) {
          emailResult = await sendLoginAlertEmail({
            toEmail: authUser.email,
            userName,
            deviceName: device.deviceName,
            browser: device.browser,
            operatingSystem: device.os,
            approximateLocation: location,
            ipAddress: ip,
            dateTimeStr: dateTimeFormatted
          });
        }

        const realEmailSent = emailResult.success === true && emailResult.simulated !== true;
        const sessionData = {
          sessionId: cleanSessionId,
          userUid: authUser.uid,
          loginEventId: cleanLoginEventId,
          email: authUser.email,
          userName,
          role: userRole,
          loginAt: existingSession?.loginAt || nowIso,
          lastActiveAt: nowIso,
          revokedAt: null,
          logoutAt: null,
          status: 'ACTIVE',
          sessionSeal: currentSessionSeal,
          ipAddress: ip,
          approximateLocation: location,
          userAgent: ua,
          deviceType: device.deviceType,
          deviceName: device.deviceName,
          browser: device.browser,
          operatingSystem: (device as any).operatingSystem || device.os,
          compositeName: device.compositeName,
          trustedDeviceRegistered: true,
          emailSent: realEmailSent,
          emailSentAt: realEmailSent ? nowIso : null,
          createdAt: existingSession?.createdAt || nowIso,
          updatedAt: nowIso
        };
        await hybridSetDoc(db, authUser.rawToken, 'user_sessions', cleanSessionId, sessionData, { merge: true });

        await recordServerAuditLog({
          actorUid: authUser.uid,
          actorEmail: authUser.email,
          actorName: userName,
          actorRole: userRole,
          adminTier: authUser.adminTier,
          targetUid: authUser.uid,
          action: 'TRUSTED_DEVICE_REGISTERED',
          result: 'SUCCESS',
          reason: `First trusted device registered: ${device.compositeName} (${location}, IP: ${ip})`
        });

        res.cookie('shikshantar_sid', cleanSessionId, cookieOpts);
        res.cookie('shikshantar_dt', firstTrustToken, cookieOpts);

        return res.json({
          success: true,
          requiresDeviceVerification: false,
          trustedDeviceRegistered: true,
          deviceTrustToken: firstTrustToken,
          sessionId: cleanSessionId,
          session: sessionData
        });
      }

      // Check if incoming token cryptographically matches an active trusted device
      if (incomingTrustToken) {
        const signedTrust = verifySignedTrustToken(incomingTrustToken, authUser.uid, nowMs);
        if (signedTrust) {
          const candidateDoc = activeTrustedDocs.find((d) => d.id === signedTrust.did);
          if (candidateDoc) {
            const tData = candidateDoc.data || {};
            const browserOsMatch =
              String(tData.browser || signedTrust.b || '') === String(device.browser || '') &&
              String(tData.os || signedTrust.o || '') === String(device.os || '');
            const savedLocKey = normalizeLocationKey(String(tData.lastLocation || signedTrust.l || ''));
            const locationChanged = isMaterialLocationChange(savedLocKey, currentLocKey);

            if (!browserOsMatch) {
              verificationReason = 'DEVICE_MISMATCH';
            } else if (locationChanged) {
              verificationReason = 'NEW_LOCATION';
              locationDriftTrustDocId = candidateDoc.id;
            } else {
              matchedTrustDocId = candidateDoc.id;
            }
          } else {
            verificationReason = 'NEW_BROWSER_OR_DEVICE';
          }
        } else if (!trustedQuery.viaRest) {
          // Legacy unsigned token only honored when verified by Admin SDK (never forged via REST)
          const legacyDocId = buildTrustedDeviceDocId(authUser.uid, incomingTrustToken);
          const candidateDoc = activeTrustedDocs.find((d) => d.id === legacyDocId);
          if (candidateDoc && candidateDoc.data?.signedTrust !== true) {
            const tData = candidateDoc.data || {};
            const browserOsMatch =
              String(tData.browser || '') === String(device.browser || '') &&
              String(tData.os || '') === String(device.os || '');
            const savedLocKey = normalizeLocationKey(String(tData.lastLocation || ''));
            const locationChanged = isMaterialLocationChange(savedLocKey, currentLocKey);

            if (!browserOsMatch) {
              verificationReason = 'DEVICE_MISMATCH';
            } else if (locationChanged) {
              verificationReason = 'NEW_LOCATION';
              locationDriftTrustDocId = candidateDoc.id;
              upgradedTrustToken = issueSignedTrustToken({
                uid: authUser.uid,
                deviceId: candidateDoc.id,
                browser: device.browser,
                os: device.os,
                locationKey: currentLocKey,
                nowMs,
                ttlMs: TRUST_TTL_MS
              }).token;
            } else {
              matchedTrustDocId = candidateDoc.id;
              upgradedTrustToken = issueSignedTrustToken({
                uid: authUser.uid,
                deviceId: candidateDoc.id,
                browser: device.browser,
                os: device.os,
                locationKey: currentLocKey,
                nowMs,
                ttlMs: TRUST_TTL_MS
              }).token;
            }
          } else {
            verificationReason = 'NEW_BROWSER_OR_DEVICE';
          }
        } else {
          verificationReason = 'NEW_BROWSER_OR_DEVICE';
        }
      } else {
        verificationReason = 'NEW_BROWSER_OR_DEVICE';
      }

      // D. Known trusted browser + matching location -> instant sign-in, ZERO email spam
      if (matchedTrustDocId) {
        await hybridSetDoc(
          db,
          authUser.rawToken,
          'trusted_devices',
          matchedTrustDocId,
          {
            userUid: authUser.uid,
            lastUsedAt: nowIso,
            lastIp: ip,
            signedTrust: true,
            ...(currentLocKey ? { lastLocation: location } : {}),
            expiresAtMs: nowMs + TRUST_TTL_MS
          },
          { merge: true }
        );

        await syncUserSessionState(db, authUser.rawToken, authUser.uid, {
          addSessionId: cleanSessionId,
          enforceDeviceVerification: requiresDeviceOtp
        });

        const sessionData = {
          sessionId: cleanSessionId,
          userUid: authUser.uid,
          loginEventId: cleanLoginEventId,
          email: authUser.email,
          userName,
          role: userRole,
          loginAt: existingSession?.loginAt || nowIso,
          lastActiveAt: nowIso,
          revokedAt: null,
          logoutAt: null,
          status: 'ACTIVE',
          sessionSeal: currentSessionSeal,
          ipAddress: ip,
          approximateLocation: location,
          userAgent: ua,
          deviceType: device.deviceType,
          deviceName: device.deviceName,
          browser: device.browser,
          operatingSystem: (device as any).operatingSystem || device.os,
          compositeName: device.compositeName,
          trustedDeviceMatched: true,
          emailSent: false,
          emailSentAt: null,
          createdAt: existingSession?.createdAt || nowIso,
          updatedAt: nowIso
        };
        await hybridSetDoc(db, authUser.rawToken, 'user_sessions', cleanSessionId, sessionData, { merge: true });

        await recordServerAuditLog({
          actorUid: authUser.uid,
          actorEmail: authUser.email,
          actorName: userName,
          actorRole: userRole,
          adminTier: authUser.adminTier,
          targetUid: authUser.uid,
          action: 'USER_LOGIN',
          result: 'SUCCESS',
          reason: `Trusted device sign-in from ${device.compositeName} (${location}, IP: ${ip})`
        });

        const finalTrustToken = upgradedTrustToken || incomingTrustToken;
        res.cookie('shikshantar_sid', cleanSessionId, cookieOpts);
        if (finalTrustToken) {
          res.cookie('shikshantar_dt', finalTrustToken, cookieOpts);
        }

        return res.json({
          success: true,
          requiresDeviceVerification: false,
          trustedDeviceMatched: true,
          ...(upgradedTrustToken ? { deviceTrustToken: upgradedTrustToken } : {}),
          sessionId: cleanSessionId,
          session: sessionData
        });
      }

      // E. Unrecognized Browser/Device or New Location
      const finalReason = verificationReason || 'NEW_BROWSER_OR_DEVICE';
      if (requiresDeviceOtp && authUser.email) {
        const otpCode = crypto.randomInt(100000, 1000000).toString();
        const otpSalt = crypto.randomBytes(16).toString('hex');
        const otpHash = hashOtpKeyed(otpCode, otpSalt);
        const expiresMinutes = 10;
        const expiresAtMs = nowMs + expiresMinutes * 60 * 1000;
        const reasonLabel =
          finalReason === 'NEW_LOCATION'
            ? `new location (${location})`
            : finalReason === 'DEVICE_MISMATCH'
              ? 'different browser or device profile'
              : 'new browser or unrecognized device';

        // Run PENDING_VERIFICATION session save and OTP email dispatch in parallel for sub-second speed
        const [, otpEmailResult] = await Promise.all([
          hybridSetDoc(
            db,
            authUser.rawToken,
            'user_sessions',
            cleanSessionId,
            {
              sessionId: cleanSessionId,
              userUid: authUser.uid,
              loginEventId: cleanLoginEventId,
              email: authUser.email,
              userName,
              role: userRole,
              loginAt: existingSession?.loginAt || nowIso,
              lastActiveAt: nowIso,
              revokedAt: null,
              logoutAt: null,
              status: 'PENDING_VERIFICATION',
              sessionSeal: null,
              verificationReason: finalReason,
              ipAddress: ip,
              approximateLocation: location,
              userAgent: ua,
              deviceType: device.deviceType,
              deviceName: device.deviceName,
              browser: device.browser,
              operatingSystem: (device as any).operatingSystem || device.os,
              compositeName: device.compositeName,
              emailSent: false,
              createdAt: existingSession?.createdAt || nowIso,
              updatedAt: nowIso
            },
            { merge: true }
          ),
          sendDeviceVerificationOtpEmail({
            toEmail: authUser.email,
            userName,
            otpCode,
            reasonLabel,
            deviceName: device.deviceName,
            browser: device.browser,
            operatingSystem: device.os,
            approximateLocation: location,
            ipAddress: ip,
            dateTimeStr: dateTimeFormatted,
            expiresMinutes
          })
        ]);

        const realOtpDispatched = otpEmailResult.success === true && otpEmailResult.simulated !== true;
        const smtpNotConfigured = otpEmailResult.simulated === true;

        // Trusted-Device Continuity Fallback:
        // If this browser ALREADY holds a valid, unexpired, non-revoked server-verified trusted device token
        // matching the exact browser & OS, and ONLY the resolved geolocation country drifted (NEW_LOCATION),
        // do NOT lock the user out when outbound mail transport itself fails (SMTP_AUTH_FAILED / unconfigured).
        // Unrecognized devices (NEW_BROWSER_OR_DEVICE) and DEVICE_MISMATCH remain strictly fail-closed.
        if (
          !realOtpDispatched &&
          finalReason === 'NEW_LOCATION' &&
          locationDriftTrustDocId &&
          (otpEmailResult.authFailed === true || smtpNotConfigured)
        ) {
          await hybridSetDoc(
            db,
            authUser.rawToken,
            'trusted_devices',
            locationDriftTrustDocId,
            {
              userUid: authUser.uid,
              lastUsedAt: nowIso,
              lastIp: ip,
              signedTrust: true,
              ...(currentLocKey ? { lastLocation: location } : {}),
              expiresAtMs: nowMs + TRUST_TTL_MS
            },
            { merge: true }
          );

          await syncUserSessionState(db, authUser.rawToken, authUser.uid, {
            addSessionId: cleanSessionId,
            enforceDeviceVerification: requiresDeviceOtp
          });

          const continuitySessionData = {
            sessionId: cleanSessionId,
            userUid: authUser.uid,
            loginEventId: cleanLoginEventId,
            email: authUser.email,
            userName,
            role: userRole,
            loginAt: existingSession?.loginAt || nowIso,
            lastActiveAt: nowIso,
            revokedAt: null,
            logoutAt: null,
            status: 'ACTIVE',
            sessionSeal: currentSessionSeal,
            ipAddress: ip,
            approximateLocation: location,
            userAgent: ua,
            deviceType: device.deviceType,
            deviceName: device.deviceName,
            browser: device.browser,
            operatingSystem: (device as any).operatingSystem || device.os,
            compositeName: device.compositeName,
            trustedDeviceMatched: true,
            locationDriftContinuity: true,
            emailSent: false,
            emailSentAt: null,
            createdAt: existingSession?.createdAt || nowIso,
            updatedAt: nowIso
          };
          await hybridSetDoc(db, authUser.rawToken, 'user_sessions', cleanSessionId, continuitySessionData, { merge: true });

          await recordServerAuditLog({
            actorUid: authUser.uid,
            actorEmail: authUser.email,
            actorName: userName,
            actorRole: userRole,
            adminTier: authUser.adminTier,
            targetUid: authUser.uid,
            action: 'USER_LOGIN',
            result: 'SUCCESS',
            reason: `Trusted device sign-in across new location (${location}, IP: ${ip}) — outbound mail deferred (${smtpNotConfigured ? 'mail_unconfigured' : 'mail_auth_required'})`
          });

          const refreshedTrustToken = issueSignedTrustToken({
            uid: authUser.uid,
            deviceId: locationDriftTrustDocId,
            browser: device.browser,
            os: device.os,
            locationKey: currentLocKey,
            nowMs,
            ttlMs: TRUST_TTL_MS
          }).token;
          res.cookie('shikshantar_sid', cleanSessionId, cookieOpts);
          res.cookie('shikshantar_dt', refreshedTrustToken, cookieOpts);

          return res.json({
            success: true,
            requiresDeviceVerification: false,
            trustedDeviceMatched: true,
            deviceTrustToken: refreshedTrustToken,
            sessionId: cleanSessionId,
            session: continuitySessionData
          });
        }

        const effectiveLastSentAtMs = realOtpDispatched ? nowMs : nowMs - 55000;
        const effectiveResendCooldownSec = realOtpDispatched ? 60 : 5;

        const signedChallengeToken = issueSignedOtpChallengeToken({
          uid: authUser.uid,
          sid: cleanSessionId,
          h: otpHash,
          s: otpSalt,
          r: finalReason,
          b: device.browser,
          o: device.os,
          d: device.deviceName,
          loc: location,
          ip,
          rc: 0,
          ls: effectiveLastSentAtMs,
          exp: expiresAtMs,
          ed: realOtpDispatched,
          sn: smtpNotConfigured
        });

        if (!shouldSkipAdminFirestore()) {
          try {
            await db.collection('device_verification_challenges').doc(cleanSessionId).set({
              sessionId: cleanSessionId,
              userUid: authUser.uid,
              email: authUser.email,
              role: userRole,
              reason: finalReason,
              otpHash,
              otpSalt,
              hashVersion: 'hmac_v1',
              attempts: 0,
              maxAttempts: 5,
              resendCount: 0,
              maxResends: 5,
              status: 'PENDING',
              browser: device.browser,
              os: device.os,
              deviceName: device.deviceName,
              location,
              ipAddress: ip,
              emailDispatched: realOtpDispatched,
              smtpNotConfigured,
              lastSentAtMs: effectiveLastSentAtMs,
              expiresAtMs,
              createdAt: nowIso,
              updatedAt: nowIso
            });
          } catch (chWriteErr: any) {
            if (!isAdminCredentialError(chWriteErr)) throw chWriteErr;
            markAdminCredentialsUnavailable();
          }
        }

        res.cookie('shikshantar_otp_ch', signedChallengeToken, {
          httpOnly: true,
          path: '/api',
          sameSite: isSecureReq ? 'none' : 'lax',
          secure: isSecureReq,
          maxAge: expiresMinutes * 60 * 1000
        });

        await recordServerAuditLog({
          actorUid: authUser.uid,
          actorEmail: authUser.email,
          actorName: userName,
          actorRole: userRole,
          adminTier: authUser.adminTier,
          targetUid: authUser.uid,
          action: 'SUSPICIOUS_LOGIN_OTP_SENT',
          result: realOtpDispatched ? 'SUCCESS' : 'FAILED',
          reason: `New-device OTP required (${finalReason}) for ${device.compositeName} (${location}, IP: ${ip})${smtpNotConfigured ? ' [SMTP not configured in this environment]' : otpEmailResult.errorCode ? ` [${otpEmailResult.errorCode}]` : ''}`
        });

        return res.json({
          success: true,
          requiresDeviceVerification: true,
          sessionId: cleanSessionId,
          verification: {
            sessionId: cleanSessionId,
            maskedEmail: maskEmailAddress(authUser.email),
            senderEmail: otpEmailResult.senderEmail || smtpConfig.fromSecurity || 'securityalerts@shikshantaracademy.edu.np',
            reason: finalReason,
            browser: device.browser,
            os: device.os,
            deviceName: device.deviceName,
            location,
            ipAddress: ip,
            expiresInSeconds: expiresMinutes * 60,
            resendCooldownSeconds: effectiveResendCooldownSec,
            emailDispatched: realOtpDispatched,
            smtpNotConfigured,
            emailAuthFailed: otpEmailResult.authFailed === true,
            emailErrorHint: realOtpDispatched || smtpNotConfigured ? undefined : otpEmailResult.errorHint,
            challengeToken: signedChallengeToken
          }
        });
      }

      // F. Student without deliverable email / Guest on a new device -> register device & send alert if applicable
      const issuedFallback = issueSignedTrustToken({
        uid: authUser.uid,
        browser: device.browser,
        os: device.os,
        locationKey: currentLocKey,
        nowMs,
        ttlMs: TRUST_TTL_MS
      });
      const newDeviceToken = issuedFallback.token;
      const newTrustDocId = issuedFallback.deviceId;
      await hybridSetDoc(db, authUser.rawToken, 'trusted_devices', newTrustDocId, {
        userUid: authUser.uid,
        email: authUser.email,
        role: userRole,
        browser: device.browser,
        os: device.os,
        deviceName: device.deviceName,
        lastLocation: location,
        lastIp: ip,
        revoked: false,
        signedTrust: true,
        createdAt: nowIso,
        lastUsedAt: nowIso,
        expiresAtMs: nowMs + TRUST_TTL_MS
      });

      await syncUserSessionState(db, authUser.rawToken, authUser.uid, {
        addSessionId: cleanSessionId
      });

      let emailResult: { success: boolean; simulated?: boolean; error?: any } = { success: false, error: 'Email skipped' };
      if (authUser.email) {
        emailResult = await sendLoginAlertEmail({
          toEmail: authUser.email,
          userName,
          deviceName: device.deviceName,
          browser: device.browser,
          operatingSystem: device.os,
          approximateLocation: location,
          ipAddress: ip,
          dateTimeStr: dateTimeFormatted
        });
      }

      const realEmailSent = emailResult.success === true && emailResult.simulated !== true;
      const sessionData = {
        sessionId: cleanSessionId,
        userUid: authUser.uid,
        loginEventId: cleanLoginEventId,
        email: authUser.email,
        userName,
        role: userRole,
        loginAt: existingSession?.loginAt || nowIso,
        lastActiveAt: nowIso,
        revokedAt: null,
        logoutAt: null,
        status: 'ACTIVE',
        sessionSeal: currentSessionSeal,
        ipAddress: ip,
        approximateLocation: location,
        userAgent: ua,
        deviceType: device.deviceType,
        deviceName: device.deviceName,
        browser: device.browser,
        operatingSystem: (device as any).operatingSystem || device.os,
        compositeName: device.compositeName,
        emailSent: realEmailSent,
        emailSentAt: realEmailSent ? nowIso : null,
        createdAt: existingSession?.createdAt || nowIso,
        updatedAt: nowIso
      };

      await hybridSetDoc(db, authUser.rawToken, 'user_sessions', cleanSessionId, sessionData, { merge: true });

      await recordServerAuditLog({
        actorUid: authUser.uid,
        actorEmail: authUser.email,
        actorName: userName,
        actorRole: userRole,
        adminTier: authUser.adminTier,
        targetUid: authUser.uid,
        action: 'USER_LOGIN',
        result: 'SUCCESS',
        reason: `New-device sign-in alert sent for ${device.compositeName} (${location}, IP: ${ip})`
      });

      res.cookie('shikshantar_sid', cleanSessionId, cookieOpts);
      res.cookie('shikshantar_dt', newDeviceToken, cookieOpts);

      return res.json({
        success: true,
        requiresDeviceVerification: false,
        deviceTrustToken: newDeviceToken,
        sessionId: cleanSessionId,
        session: sessionData
      });
    } catch (err: any) {
      console.error('[SECURITY] Error recording login event:', err);
      return res.status(500).json({ error: 'Failed to record login event.' });
    }
  });

  // 1b. Verify 6-Digit New Browser / New Location Email OTP (All Roles)
  app.post('/api/auth/verify-device-otp', rateLimiter(20, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res, { allowPendingDeviceVerification: true });
      if (!authUser) return;

      const parsedCookies = parseCookieHeader(req);
      const { sessionId, code, trustDevice = true, challengeToken } = req.body || {};
      const cleanSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
      const cleanCode = String(code || '').replace(/\s+/g, '').trim();
      const rawChallengeToken = String(
        (typeof challengeToken === 'string' && challengeToken.trim()) ||
        parsedCookies.shikshantar_otp_ch ||
        ''
      ).trim();

      if (!cleanSessionId) {
        return res.status(400).json({ error: 'Missing sessionId.' });
      }
      if (!/^\d{6}$/.test(cleanCode)) {
        return res.status(400).json({ error: 'Please enter the exact 6-digit verification code.' });
      }

      const db = getAdminDb();
      const nowMs = getEffectiveNowMs(req);
      const nowIso = new Date().toISOString();

      let adminChallengeRef: FirebaseFirestore.DocumentReference | null = null;
      let ch: Record<string, any> | null = null;
      let usingStatelessChallenge = false;

      if (!shouldSkipAdminFirestore()) {
        try {
          const challengeRef = db.collection('device_verification_challenges').doc(cleanSessionId);
          const challengeSnap = await challengeRef.get();
          if (challengeSnap.exists) {
            adminChallengeRef = challengeRef;
            ch = challengeSnap.data() || {};
          }
        } catch (chErr: any) {
          if (!isAdminCredentialError(chErr)) throw chErr;
          markAdminCredentialsUnavailable();
        }
      }

      if (!ch && rawChallengeToken) {
        const signedCh = verifySignedOtpChallengeToken(rawChallengeToken, authUser.uid, cleanSessionId);
        if (signedCh) {
          usingStatelessChallenge = true;
          ch = {
            userUid: signedCh.uid,
            sessionId: signedCh.sid,
            otpHash: signedCh.h,
            otpSalt: signedCh.s,
            hashVersion: 'hmac_v1',
            reason: signedCh.r,
            browser: signedCh.b,
            os: signedCh.o,
            deviceName: signedCh.d,
            location: signedCh.loc,
            ipAddress: signedCh.ip,
            expiresAtMs: signedCh.exp,
            maxAttempts: 5,
            status: 'PENDING'
          };
        }
      }

      if (!ch) {
        return res.status(404).json({ error: 'Verification challenge not found. Please sign in again.' });
      }

      if (ch.userUid !== authUser.uid) {
        return res.status(403).json({ error: 'Forbidden: Verification challenge belongs to another account.' });
      }

      const attemptKey = `${authUser.uid}:${cleanSessionId}:${String(ch.otpSalt || '')}`;
      if (statelessOtpAttempts.size > 1000) {
        for (const [k, st] of statelessOtpAttempts.entries()) {
          if (st.expiresAtMs <= nowMs) statelessOtpAttempts.delete(k);
        }
      }
      const statelessState = statelessOtpAttempts.get(attemptKey);
      if (ch.status === 'LOCKED' || statelessState?.locked) {
        return res.status(429).json({
          error: 'Too many invalid code attempts. This sign-in challenge is locked. Please request a new code or sign in again.',
          locked: true
        });
      }
      if (ch.status === 'VERIFIED' || statelessState?.used) {
        return res.status(409).json({
          error: 'This verification code has already been used. Please request a new code if needed.',
          used: true
        });
      }
      if (Number(ch.expiresAtMs || 0) <= nowMs) {
        if (adminChallengeRef) {
          await adminChallengeRef.set({ status: 'EXPIRED', updatedAt: nowIso }, { merge: true }).catch(() => {});
        }
        return res.status(410).json({
          error: 'Verification code has expired. Click "Resend Code" to receive a fresh 6-digit code.',
          expired: true
        });
      }

      const expectedHash = String(ch.otpHash || '');
      const salt = String(ch.otpSalt || '');
      const candidateKeyed = hashOtpKeyed(cleanCode, salt);
      const candidateLegacy = hashDeviceOtp(cleanCode, salt);

      const safeHexEq = (a: string, b: string) => {
        const bufA = Buffer.from(a, 'hex');
        const bufB = Buffer.from(b, 'hex');
        return bufA.length > 0 && bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
      };
      const matched =
        safeHexEq(expectedHash, candidateKeyed) ||
        (!usingStatelessChallenge && ch.hashVersion !== 'hmac_v1' && safeHexEq(expectedHash, candidateLegacy));

      if (!matched) {
        const currentAttempts = Math.max(Number(ch.attempts || 0), Number(statelessState?.attempts || 0));
        const nextAttempts = currentAttempts + 1;
        const maxAttempts = Number(ch.maxAttempts || 5);
        const remainingAttempts = Math.max(0, maxAttempts - nextAttempts);

        statelessOtpAttempts.set(attemptKey, {
          attempts: nextAttempts,
          locked: nextAttempts >= maxAttempts,
          expiresAtMs: Number(ch.expiresAtMs || nowMs + 600000)
        });

        if (nextAttempts >= maxAttempts) {
          if (adminChallengeRef) {
            await adminChallengeRef.set({
              attempts: nextAttempts,
              status: 'LOCKED',
              updatedAt: nowIso
            }, { merge: true }).catch(() => {});
          }

          await recordServerAuditLog({
            actorUid: authUser.uid,
            actorEmail: authUser.email,
            actorRole: authUser.role,
            adminTier: authUser.adminTier,
            targetUid: authUser.uid,
            action: 'SUSPICIOUS_LOGIN_OTP_LOCKED',
            result: 'BLOCKED',
            reason: `Device OTP locked after ${nextAttempts} failed attempts from ${ch.deviceName || 'device'} (${ch.location || 'Unknown'}, IP: ${ch.ipAddress || 'unknown'})`
          });

          return res.status(429).json({
            error: 'Maximum verification attempts exceeded. Please request a new code or sign out.',
            locked: true,
            remainingAttempts: 0
          });
        }

        if (adminChallengeRef) {
          await adminChallengeRef.set({ attempts: nextAttempts, updatedAt: nowIso }, { merge: true }).catch(() => {});
        }
        return res.status(400).json({
          error: `Incorrect verification code. ${remainingAttempts} attempt${remainingAttempts === 1 ? '' : 's'} remaining.`,
          remainingAttempts
        });
      }

      // OTP Verified -> mark single-use immediately, activate session with server-signed sessionSeal
      statelessOtpAttempts.set(attemptKey, {
        attempts: 0,
        locked: false,
        used: true,
        expiresAtMs: Number(ch.expiresAtMs || nowMs + 600000)
      });
      if (adminChallengeRef) {
        await adminChallengeRef.set({
          status: 'VERIFIED',
          verifiedAt: nowIso,
          updatedAt: nowIso
        }, { merge: true }).catch(() => {});
      }

      const verifiedSeal = issueSessionSeal(authUser.uid, cleanSessionId);
      await hybridSetDoc(
        db,
        authUser.rawToken,
        'user_sessions',
        cleanSessionId,
        {
          sessionId: cleanSessionId,
          userUid: authUser.uid,
          status: 'ACTIVE',
          sessionSeal: verifiedSeal,
          verifiedAt: nowIso,
          lastActiveAt: nowIso,
          updatedAt: nowIso
        },
        { merge: true }
      );

      await syncUserSessionState(db, authUser.rawToken, authUser.uid, {
        addSessionId: cleanSessionId,
        enforceDeviceVerification: true
      });

      let issuedTrustToken: string | null = null;
      if (trustDevice !== false) {
        const TRUST_TTL_MS = 30 * 24 * 60 * 60 * 1000;
        const issued = issueSignedTrustToken({
          uid: authUser.uid,
          browser: String(ch.browser || 'Unknown Browser'),
          os: String(ch.os || 'Unknown OS'),
          locationKey: normalizeLocationKey(String(ch.location || '')),
          nowMs,
          ttlMs: TRUST_TTL_MS
        });
        issuedTrustToken = issued.token;
        await hybridSetDoc(db, authUser.rawToken, 'trusted_devices', issued.deviceId, {
          userUid: authUser.uid,
          email: authUser.email,
          role: authUser.role,
          browser: ch.browser || 'Unknown Browser',
          os: ch.os || 'Unknown OS',
          deviceName: ch.deviceName || 'Device',
          lastLocation: ch.location || 'Unknown Location',
          lastIp: ch.ipAddress || '',
          revoked: false,
          signedTrust: true,
          createdAt: nowIso,
          lastUsedAt: nowIso,
          expiresAtMs: nowMs + TRUST_TTL_MS
        });
      }

      await recordServerAuditLog({
        actorUid: authUser.uid,
        actorEmail: authUser.email,
        actorRole: authUser.role,
        adminTier: authUser.adminTier,
        targetUid: authUser.uid,
        action: 'NEW_DEVICE_LOGIN_VERIFIED',
        result: 'SUCCESS',
        reason: `Verified new device via 6-digit email OTP (${ch.deviceName || 'device'}, ${ch.location || 'Unknown'}, trusted30d=${Boolean(issuedTrustToken)})`
      });

      const isSecureReq = req.secure || req.headers['x-forwarded-proto'] === 'https';
      const cookieOpts = {
        httpOnly: true,
        path: '/api',
        sameSite: (isSecureReq ? 'none' : 'lax') as 'none' | 'lax',
        secure: isSecureReq,
        maxAge: 30 * 24 * 60 * 60 * 1000
      };
      res.clearCookie('shikshantar_otp_ch', {
        httpOnly: true,
        path: '/api',
        sameSite: isSecureReq ? 'none' : 'lax',
        secure: isSecureReq
      });
      res.cookie('shikshantar_sid', cleanSessionId, cookieOpts);
      if (issuedTrustToken) {
        res.cookie('shikshantar_dt', issuedTrustToken, cookieOpts);
      }

      return res.json({
        success: true,
        verified: true,
        deviceTrustToken: issuedTrustToken
      });
    } catch (err: any) {
      console.error('[SECURITY] Error verifying device OTP:', err);
      return res.status(500).json({ error: 'Failed to verify security code. Please try again.' });
    }
  });

  // 1c. Resend 6-Digit New Browser / New Location Email OTP (60s Cooldown, Max 5 Resends)
  app.post('/api/auth/resend-device-otp', rateLimiter(10, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res, { allowPendingDeviceVerification: true });
      if (!authUser) return;

      const parsedCookies = parseCookieHeader(req);
      const { sessionId, challengeToken } = req.body || {};
      const cleanSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
      const rawChallengeToken = String(
        (typeof challengeToken === 'string' && challengeToken.trim()) ||
        parsedCookies.shikshantar_otp_ch ||
        ''
      ).trim();

      if (!cleanSessionId) {
        return res.status(400).json({ error: 'Missing sessionId.' });
      }

      const db = getAdminDb();
      const nowMs = getEffectiveNowMs(req);
      const nowIso = new Date().toISOString();

      let adminChallengeRef: FirebaseFirestore.DocumentReference | null = null;
      let ch: Record<string, any> | null = null;

      if (!shouldSkipAdminFirestore()) {
        try {
          const challengeRef = db.collection('device_verification_challenges').doc(cleanSessionId);
          const challengeSnap = await challengeRef.get();
          if (challengeSnap.exists) {
            adminChallengeRef = challengeRef;
            ch = challengeSnap.data() || {};
          }
        } catch (chErr: any) {
          if (!isAdminCredentialError(chErr)) throw chErr;
          markAdminCredentialsUnavailable();
        }
      }

      if (!ch && rawChallengeToken) {
        const signedCh = verifySignedOtpChallengeToken(rawChallengeToken, authUser.uid, cleanSessionId);
        if (signedCh) {
          ch = {
            userUid: signedCh.uid,
            sessionId: signedCh.sid,
            reason: signedCh.r,
            browser: signedCh.b,
            os: signedCh.o,
            deviceName: signedCh.d,
            location: signedCh.loc,
            ipAddress: signedCh.ip,
            resendCount: signedCh.rc,
            maxResends: 5,
            lastSentAtMs: signedCh.ls,
            status: 'PENDING'
          };
        }
      }

      if (!ch) {
        const sessDoc = await hybridGetDoc(db, authUser.rawToken, 'user_sessions', cleanSessionId);
        if (sessDoc.exists && sessDoc.data?.userUid === authUser.uid && sessDoc.data?.status === 'PENDING_VERIFICATION') {
          const s = sessDoc.data;
          ch = {
            userUid: authUser.uid,
            sessionId: cleanSessionId,
            reason: s.verificationReason || 'NEW_BROWSER_OR_DEVICE',
            browser: s.browser || 'Browser',
            os: s.operatingSystem || 'OS',
            deviceName: s.deviceName || 'Device',
            location: s.approximateLocation || 'Unknown Location',
            ipAddress: s.ipAddress || '',
            resendCount: 0,
            maxResends: 5,
            lastSentAtMs: 0,
            status: 'PENDING'
          };
        }
      }

      if (!ch) {
        return res.status(404).json({ error: 'Verification session not found. Please sign in again.' });
      }
      if (ch.userUid !== authUser.uid) {
        return res.status(403).json({ error: 'Forbidden: Challenge does not belong to your account.' });
      }
      if (ch.status === 'VERIFIED') {
        return res.json({ success: true, alreadyVerified: true });
      }

      const lastSentAtMs = Number(ch.lastSentAtMs || 0);
      const cooldownLeftMs = (lastSentAtMs + 60000) - nowMs;
      if (cooldownLeftMs > 0) {
        const retryAfterSeconds = Math.ceil(cooldownLeftMs / 1000);
        return res.status(429).json({
          error: `Please wait ${retryAfterSeconds} seconds before requesting another code.`,
          retryAfterSeconds
        });
      }

      const resendCount = Number(ch.resendCount || 0);
      const maxResends = Number(ch.maxResends || 5);
      if (resendCount >= maxResends) {
        return res.status(429).json({
          error: 'Maximum resend limit reached for this session. Please sign out and sign in again.'
        });
      }

      const otpCode = crypto.randomInt(100000, 1000000).toString();
      const otpSalt = crypto.randomBytes(16).toString('hex');
      const otpHash = hashOtpKeyed(otpCode, otpSalt);
      const expiresMinutes = 10;
      const expiresAtMs = nowMs + expiresMinutes * 60 * 1000;
      const userData = authUser.userData || {};
      const userName = userData.fullName || userData.name || authUser.email.split('@')[0];
      const now = new Date();
      const dateTimeFormatted = now.toLocaleDateString('en-US', {
        timeZone: 'Asia/Kathmandu',
        day: 'numeric',
        month: 'long',
        year: 'numeric'
      }) + ', ' + now.toLocaleTimeString('en-US', {
        timeZone: 'Asia/Kathmandu',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
      }) + ' NPT';
      const reasonLabel =
        ch.reason === 'NEW_LOCATION'
          ? `new location (${ch.location || 'Unknown Location'})`
          : ch.reason === 'DEVICE_MISMATCH'
            ? 'different browser or device profile'
            : 'new browser or unrecognized device';

      const emailResult = await sendDeviceVerificationOtpEmail({
        toEmail: authUser.email,
        userName,
        otpCode,
        reasonLabel,
        deviceName: ch.deviceName || 'Device',
        browser: ch.browser || 'Browser',
        operatingSystem: ch.os || 'OS',
        approximateLocation: ch.location || 'Unknown Location',
        ipAddress: ch.ipAddress || '',
        dateTimeStr: dateTimeFormatted,
        expiresMinutes,
        bypassCooldown: true
      });

      const realOtpDispatched = emailResult.success === true && emailResult.simulated !== true;
      const smtpNotConfigured = emailResult.simulated === true;
      const nextResendCount = realOtpDispatched ? resendCount + 1 : resendCount;
      const effectiveLastSentAtMs = realOtpDispatched ? nowMs : nowMs - 55000;
      const effectiveResendCooldownSec = realOtpDispatched ? 60 : 5;

      const nextChallengeToken = issueSignedOtpChallengeToken({
        uid: authUser.uid,
        sid: cleanSessionId,
        h: otpHash,
        s: otpSalt,
        r: String(ch.reason || 'NEW_BROWSER_OR_DEVICE'),
        b: String(ch.browser || 'Browser'),
        o: String(ch.os || 'OS'),
        d: String(ch.deviceName || 'Device'),
        loc: String(ch.location || 'Unknown Location'),
        ip: String(ch.ipAddress || ''),
        rc: nextResendCount,
        ls: effectiveLastSentAtMs,
        exp: expiresAtMs,
        ed: realOtpDispatched,
        sn: smtpNotConfigured
      });

      if (adminChallengeRef) {
        await adminChallengeRef.set({
          otpHash,
          otpSalt,
          hashVersion: 'hmac_v1',
          attempts: 0,
          status: 'PENDING',
          resendCount: nextResendCount,
          lastSentAtMs: effectiveLastSentAtMs,
          expiresAtMs,
          emailDispatched: realOtpDispatched,
          smtpNotConfigured,
          updatedAt: nowIso
        }, { merge: true }).catch(() => {});
      }

      const isSecureReq = req.secure || req.headers['x-forwarded-proto'] === 'https';
      res.cookie('shikshantar_otp_ch', nextChallengeToken, {
        httpOnly: true,
        path: '/api',
        sameSite: isSecureReq ? 'none' : 'lax',
        secure: isSecureReq,
        maxAge: expiresMinutes * 60 * 1000
      });

      return res.json({
        success: true,
        emailDispatched: realOtpDispatched,
        smtpNotConfigured,
        emailAuthFailed: emailResult.authFailed === true,
        emailErrorHint: realOtpDispatched || smtpNotConfigured ? undefined : emailResult.errorHint,
        senderEmail: emailResult.senderEmail,
        expiresInSeconds: expiresMinutes * 60,
        resendCooldownSeconds: effectiveResendCooldownSec,
        challengeToken: nextChallengeToken
      });
    } catch (err: any) {
      console.error('[SECURITY] Error resending device OTP:', err);
      return res.status(500).json({ error: 'Failed to resend security code.' });
    }
  });

  // 1d. List Active Sessions, Login History & Trusted Devices (Self or Admin for Target User)
  app.get('/api/auth/sessions', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res);
      if (!authUser) return;

      const requestedUid = typeof req.query.uid === 'string' ? req.query.uid.trim() : '';
      const targetUid = requestedUid && authUser.role === 'admin' ? requestedUid : authUser.uid;
      if (requestedUid && requestedUid !== authUser.uid && authUser.role !== 'admin') {
        return res.status(403).json({ error: 'Forbidden: You can only view your own login sessions.' });
      }

      const db = getAdminDb();
      const nowMs = Date.now();
      const parsedCookies = parseCookieHeader(req);
      const currentSessionId = String(req.headers['x-shikshantar-session-id'] || parsedCookies.shikshantar_sid || '').trim();
      const currentDeviceToken = String(req.headers['x-shikshantar-device-token'] || parsedCookies.shikshantar_dt || '').trim();
      const currentTrustDocId = currentDeviceToken && targetUid === authUser.uid
        ? buildTrustedDeviceDocId(authUser.uid, currentDeviceToken)
        : '';

      const [sessionsResult, trustedResult, targetUserDoc] = await Promise.all([
        hybridQueryEq(db, authUser.rawToken, 'user_sessions', 'userUid', targetUid),
        hybridQueryEq(db, authUser.rawToken, 'trusted_devices', 'userUid', targetUid),
        targetUid === authUser.uid
          ? Promise.resolve(null)
          : hybridGetDoc(db, authUser.rawToken, 'users', targetUid)
      ]);

      const toSortableMs = (v: any): number => {
        if (!v) return 0;
        if (typeof v === 'string') {
          const parsed = Date.parse(v);
          return Number.isNaN(parsed) ? 0 : parsed;
        }
        if (typeof v === 'number') return v;
        if (typeof v?.toMillis === 'function') return v.toMillis();
        if (typeof v?.seconds === 'number') return v.seconds * 1000;
        return 0;
      };

      const allSessions = sessionsResult.docs.map((docSnap) => {
        const d = docSnap.data || {};
        return {
          sessionId: d.sessionId || docSnap.id,
          userUid: d.userUid || targetUid,
          email: d.email || '',
          userName: d.userName || '',
          role: d.role || '',
          status: String(d.status || 'UNKNOWN').toUpperCase(),
          browser: d.browser || 'Unknown Browser',
          operatingSystem: d.operatingSystem || d.os || 'Unknown OS',
          deviceType: d.deviceType || 'Device',
          deviceName: d.deviceName || 'Unknown Device',
          compositeName: d.compositeName || `${d.browser || 'Browser'} on ${d.operatingSystem || d.os || 'Device'}`,
          approximateLocation: d.approximateLocation || 'Location unavailable',
          ipAddress: d.ipAddress || '',
          loginAt: d.loginAt || d.createdAt || d.updatedAt || null,
          lastActiveAt: d.lastActiveAt || d.updatedAt || d.loginAt || null,
          logoutAt: d.logoutAt || null,
          revokedAt: d.revokedAt || null,
          verifiedAt: d.verifiedAt || null,
          trustedDeviceMatched: Boolean(d.trustedDeviceMatched),
          isCurrent: Boolean(currentSessionId && (d.sessionId === currentSessionId || docSnap.id === currentSessionId))
        };
      });

      const activeSessions = allSessions
        .filter((s) => s.status === 'ACTIVE' || s.status === 'PENDING_VERIFICATION')
        .sort((a, b) => {
          if (a.isCurrent && !b.isCurrent) return -1;
          if (!a.isCurrent && b.isCurrent) return 1;
          return toSortableMs(b.lastActiveAt || b.loginAt) - toSortableMs(a.lastActiveAt || a.loginAt);
        });

      const loginHistory = allSessions
        .filter((s) => s.status !== 'ACTIVE' && s.status !== 'PENDING_VERIFICATION' && Boolean(s.loginAt || s.browser !== 'Unknown Browser'))
        .sort((a, b) => toSortableMs(b.loginAt || b.lastActiveAt || b.revokedAt) - toSortableMs(a.loginAt || a.lastActiveAt || a.revokedAt))
        .slice(0, 30);

      const trustedDevices = trustedResult.docs
        .map((docSnap) => {
          const d = docSnap.data || {};
          return {
            deviceId: docSnap.id,
            browser: d.browser || 'Unknown Browser',
            os: d.os || 'Unknown OS',
            deviceName: d.deviceName || 'Device',
            lastLocation: d.lastLocation || 'Location unavailable',
            lastIp: d.lastIp || '',
            revoked: d.revoked === true,
            createdAt: d.createdAt || null,
            lastUsedAt: d.lastUsedAt || d.createdAt || null,
            expiresAtMs: Number(d.expiresAtMs || 0),
            isCurrentDevice: Boolean(currentTrustDocId && docSnap.id === currentTrustDocId)
          };
        })
        .filter((t) => !t.revoked && t.expiresAtMs > nowMs)
        .sort((a, b) => {
          if (a.isCurrentDevice && !b.isCurrentDevice) return -1;
          if (!a.isCurrentDevice && b.isCurrentDevice) return 1;
          return toSortableMs(b.lastUsedAt) - toSortableMs(a.lastUsedAt);
        });

      const targetUserData = targetUid === authUser.uid
        ? (authUser.userData || {})
        : (targetUserDoc?.exists ? (targetUserDoc.data || {}) : {});

      const latestSession = [...activeSessions, ...loginHistory]
        .sort((a, b) => toSortableMs(b.loginAt) - toSortableMs(a.loginAt))[0] || null;

      return res.json({
        success: true,
        activeSessions,
        loginHistory,
        trustedDevices,
        securitySummary: {
          deviceVerificationEnforced: targetUserData.deviceVerificationEnforced === true || trustedResult.docs.length > 0,
          otpProtectionEligible: isDeliverableRealEmail(targetUid === authUser.uid ? authUser.email : String(targetUserData.email || '')),
          totalActiveSessions: activeSessions.length,
          totalTrustedDevices: trustedDevices.length,
          lastLoginAt: latestSession?.loginAt || null,
          lastLoginDevice: latestSession?.compositeName || null,
          lastLoginLocation: latestSession?.approximateLocation || null
        }
      });
    } catch (err: any) {
      console.error('[SECURITY] Error loading user sessions:', err);
      return res.status(500).json({ error: 'Unable to load login sessions.' });
    }
  });

  // 1e. Revoke One or All Trusted Devices (forces 6-digit OTP on next login from revoked browser)
  app.post('/api/auth/revoke-trusted-device', rateLimiter(20, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res);
      if (!authUser) return;

      const { deviceId, revokeAll } = req.body || {};
      const db = getAdminDb();
      const nowIso = new Date().toISOString();
      const parsedCookies = parseCookieHeader(req);
      const currentDeviceToken = String(req.headers['x-shikshantar-device-token'] || parsedCookies.shikshantar_dt || '').trim();
      const currentTrustDocId = currentDeviceToken ? buildTrustedDeviceDocId(authUser.uid, currentDeviceToken) : '';

      let clearedCurrentDeviceTrust = false;
      let revokedCount = 0;

      if (revokeAll === true) {
        const snap = await hybridQueryEq(db, authUser.rawToken, 'trusted_devices', 'userUid', authUser.uid);
        for (const docSnap of snap.docs) {
          const d = docSnap.data || {};
          if (d.revoked !== true) {
            await hybridSetDoc(
              db,
              authUser.rawToken,
              'trusted_devices',
              docSnap.id,
              { userUid: authUser.uid, revoked: true, revokedAt: nowIso, updatedAt: nowIso },
              { merge: true }
            );
            revokedCount++;
            if (currentTrustDocId && docSnap.id === currentTrustDocId) {
              clearedCurrentDeviceTrust = true;
            }
          }
        }
        clearedCurrentDeviceTrust = true;
      } else {
        const cleanDeviceId = typeof deviceId === 'string' ? deviceId.trim() : '';
        if (!cleanDeviceId) {
          return res.status(400).json({ error: 'Missing deviceId or revokeAll flag.' });
        }
        const devDoc = await hybridGetDoc(db, authUser.rawToken, 'trusted_devices', cleanDeviceId);
        if (!devDoc.exists) {
          return res.status(404).json({ error: 'Trusted device record not found.' });
        }
        const d = devDoc.data || {};
        if (d.userUid !== authUser.uid) {
          return res.status(403).json({ error: 'Forbidden: You can only revoke your own trusted devices.' });
        }
        await hybridSetDoc(
          db,
          authUser.rawToken,
          'trusted_devices',
          cleanDeviceId,
          { userUid: authUser.uid, revoked: true, revokedAt: nowIso, updatedAt: nowIso },
          { merge: true }
        );
        revokedCount = 1;
        if (currentTrustDocId && cleanDeviceId === currentTrustDocId) {
          clearedCurrentDeviceTrust = true;
        }
      }

      // Ensure deviceVerificationEnforced stays true so next login ALWAYS requires 6-digit OTP
      await syncUserSessionState(db, authUser.rawToken, authUser.uid, {
        enforceDeviceVerification: true
      });

      if (clearedCurrentDeviceTrust) {
        const isSecureReq = req.secure || req.headers['x-forwarded-proto'] === 'https';
        res.clearCookie('shikshantar_dt', {
          httpOnly: true,
          path: '/api',
          sameSite: isSecureReq ? 'none' : 'lax',
          secure: isSecureReq
        });
      }

      await recordServerAuditLog({
        actorUid: authUser.uid,
        actorEmail: authUser.email,
        actorRole: authUser.role,
        adminTier: authUser.adminTier,
        targetUid: authUser.uid,
        action: 'TRUSTED_DEVICE_REVOKED',
        result: 'SUCCESS',
        reason: revokeAll === true
          ? `Revoked all trusted devices (${revokedCount}). Next sign-in requires 6-digit OTP.`
          : `Revoked trusted device ${String(deviceId || '')}. Next sign-in from that browser requires 6-digit OTP.`
      });

      return res.json({
        success: true,
        revokedCount,
        clearedCurrentDeviceTrust,
        message: revokeAll === true
          ? 'All trusted browsers removed. Your next login will require a 6-digit verification code.'
          : 'Trusted browser removed. Next sign-in from that browser will require a 6-digit verification code.'
      });
    } catch (err: any) {
      console.error('[SECURITY] Error revoking trusted device:', err);
      return res.status(500).json({ error: 'Failed to revoke trusted device.' });
    }
  });

  // 2. Revoke a Single Session
  app.post('/api/auth/revoke-session', rateLimiter(30, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res);
      if (!authUser) return;

      const { sessionId, currentSessionId } = req.body || {};
      if (!sessionId || typeof sessionId !== 'string' || !sessionId.trim()) {
        return res.status(400).json({ error: 'Missing target sessionId.' });
      }

      const cleanSessionId = sessionId.trim();
      const cleanCurrentSessionId = typeof currentSessionId === 'string' ? currentSessionId.trim() : '';

      if (cleanCurrentSessionId && cleanSessionId === cleanCurrentSessionId) {
        return res.status(400).json({ error: 'Cannot revoke current active session on this device.' });
      }

      const db = getAdminDb();
      const sDoc = await hybridGetDoc(db, authUser.rawToken, 'user_sessions', cleanSessionId);
      if (!sDoc.exists) {
        return res.status(404).json({ error: 'Session not found.' });
      }

      const sessionData = sDoc.data || {};
      if (sessionData.userUid !== authUser.uid) {
        return res.status(403).json({ error: 'Forbidden: You can only revoke your own active sessions.' });
      }

      const nowIso = new Date().toISOString();
      await hybridSetDoc(
        db,
        authUser.rawToken,
        'user_sessions',
        cleanSessionId,
        {
          userUid: authUser.uid,
          status: 'REVOKED',
          sessionSeal: null,
          revokedAt: nowIso,
          updatedAt: nowIso
        },
        { merge: true }
      );

      await syncUserSessionState(db, authUser.rawToken, authUser.uid, {
        removeSessionId: cleanSessionId
      });

      await recordServerAuditLog({
        actorUid: authUser.uid,
        actorEmail: authUser.email,
        actorRole: authUser.role,
        targetUid: authUser.uid,
        action: 'SESSION_REVOKED',
        result: 'SUCCESS',
        reason: `Revoked session ${cleanSessionId} (${sessionData.deviceName || 'device'})`
      });

      return res.json({ success: true, message: 'Session revoked successfully.' });
    } catch (err: any) {
      console.error('[SECURITY] Error revoking session:', err);
      return res.status(500).json({ error: 'Unable to revoke this session. Please try again.' });
    }
  });

  // 3. Logout All Other Devices
  app.post('/api/auth/logout-other-sessions', rateLimiter(20, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res);
      if (!authUser) return;

      const { currentSessionId, sessionId } = req.body || {};
      const resolvedCurrentSessionId = typeof currentSessionId === 'string' && currentSessionId.trim()
        ? currentSessionId.trim()
        : (typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : '');
      if (!resolvedCurrentSessionId) {
        return res.status(400).json({ error: 'Missing currentSessionId.' });
      }

      const cleanCurrentSessionId = resolvedCurrentSessionId;
      const db = getAdminDb();
      const nowIso = new Date().toISOString();

      const activeSessionsRes = await hybridQueryEq(
        db,
        authUser.rawToken,
        'user_sessions',
        'userUid',
        authUser.uid
      );

      for (const docSnap of activeSessionsRes.docs) {
        const sData = docSnap.data || {};
        if (docSnap.id !== cleanCurrentSessionId && (sData.status === 'ACTIVE' || sData.status === 'PENDING_VERIFICATION')) {
          await hybridSetDoc(
            db,
            authUser.rawToken,
            'user_sessions',
            docSnap.id,
            {
              userUid: authUser.uid,
              status: 'REVOKED',
              sessionSeal: null,
              revokedAt: nowIso,
              updatedAt: nowIso
            },
            { merge: true }
          );
        }
      }

      await syncUserSessionState(db, authUser.rawToken, authUser.uid, {
        replaceActiveSessions: [cleanCurrentSessionId]
      });

      await recordServerAuditLog({
        actorUid: authUser.uid,
        actorEmail: authUser.email,
        actorRole: authUser.role,
        targetUid: authUser.uid,
        action: 'ALL_OTHER_SESSIONS_REVOKED',
        result: 'SUCCESS',
        reason: `Logged out all other sessions; kept current device (${cleanCurrentSessionId}) active`
      });

      return res.json({ success: true, message: 'All other sessions revoked successfully.' });
    } catch (err: any) {
      console.error('[SECURITY] Error logging out other sessions:', err);
      return res.status(500).json({ error: 'Failed to logout other devices. Please try again.' });
    }
  });

  // 4. Logout Current Session Cleanly
  app.post('/api/auth/logout', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res, { allowPendingDeviceVerification: true });
      if (!authUser) return;

      const { sessionId } = req.body || {};
      const db = getAdminDb();
      const nowIso = new Date().toISOString();

      if (sessionId && typeof sessionId === 'string' && sessionId.trim()) {
        const cleanSessionId = sessionId.trim();
        const sDoc = await hybridGetDoc(db, authUser.rawToken, 'user_sessions', cleanSessionId);
        if (sDoc.exists && sDoc.data?.userUid === authUser.uid) {
          await hybridSetDoc(
            db,
            authUser.rawToken,
            'user_sessions',
            cleanSessionId,
            {
              userUid: authUser.uid,
              status: 'LOGGED_OUT',
              sessionSeal: null,
              logoutAt: nowIso,
              updatedAt: nowIso
            },
            { merge: true }
          );
        }
        await syncUserSessionState(db, authUser.rawToken, authUser.uid, {
          removeSessionId: cleanSessionId
        });
      }

      const isSecureReq = req.secure || req.headers['x-forwarded-proto'] === 'https';
      res.clearCookie('shikshantar_sid', {
        httpOnly: true,
        path: '/api',
        sameSite: isSecureReq ? 'none' : 'lax',
        secure: isSecureReq
      });
      res.clearCookie('shikshantar_otp_ch', {
        httpOnly: true,
        path: '/api',
        sameSite: isSecureReq ? 'none' : 'lax',
        secure: isSecureReq
      });

      return res.json({ success: true });
    } catch (err: any) {
      console.error('[SECURITY] Error in /api/auth/logout:', err);
      return res.status(500).json({ error: 'Failed to record logout.' });
    }
  });

  // 5. Authenticated Heartbeat to maintain lastActiveAt and detect remote revocation
  app.post('/api/auth/heartbeat', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const authUser = await verifyUserAuth(req, res);
      if (!authUser) return;

      const { sessionId } = req.body || {};
      if (!sessionId || typeof sessionId !== 'string' || !sessionId.trim()) {
        return res.status(400).json({ error: 'Missing sessionId.' });
      }

      const cleanSessionId = sessionId.trim();
      const db = getAdminDb();
      const nowIso = new Date().toISOString();
      const sDoc = await hybridGetDoc(db, authUser.rawToken, 'user_sessions', cleanSessionId);

      if (sDoc.exists) {
        const sData = sDoc.data || {};
        if (sData.userUid !== authUser.uid || sData.status === 'REVOKED' || sData.status === 'LOGGED_OUT') {
          return res.json({ success: false, revoked: true });
        }
        await hybridSetDoc(
          db,
          authUser.rawToken,
          'user_sessions',
          cleanSessionId,
          {
            userUid: authUser.uid,
            lastActiveAt: nowIso,
            updatedAt: nowIso
          },
          { merge: true }
        );
      } else {
        const activeSessions: string[] = Array.isArray(authUser.userData?.activeSessions) ? authUser.userData.activeSessions : [];
        if (activeSessions.length > 0 && !activeSessions.includes(cleanSessionId)) {
          return res.json({ success: false, revoked: true });
        }
      }

      return res.json({ success: true, active: true });
    } catch {
      return res.status(500).json({ success: false });
    }
  });

  // --- STEP 4.2 DURABLE TRANSACTIONAL OUTBOX WORKER (RESEND + SMTP, BOUNDED RETRIES, SERVERLESS-SAFE) ---
  async function processNotificationOutbox(runOptions?: { targetEventId?: string }): Promise<{
    processedEvents: number;
    completedEvents: number;
    retriedEvents: number;
    failedEvents: number;
  }> {
    const db = getAdminDb();
    const workerId = crypto.randomUUID();
    const nowMs = Date.now();
    const nowIso = new Date().toISOString();
    const stats = { processedEvents: 0, completedEvents: 0, retriedEvents: 0, failedEvents: 0 };

    try {
      let dueDocs: any[] = [];

      if (runOptions?.targetEventId) {
        const directSnap = await db.collection('notification_outbox').doc(runOptions.targetEventId).get();
        if (directSnap.exists) {
          dueDocs = [directSnap];
        }
      } else {
        // 1. Independent Bounded Query for Expired PROCESSING Events (Recovery Queue)
        let expiredProcessingDocs: any[] = [];
        try {
          const procSnap = await db.collection('notification_outbox')
            .where('status', '==', 'PROCESSING')
            .where('lockedUntil', '<=', nowIso)
            .orderBy('lockedUntil', 'asc')
            .limit(20)
            .get();
          expiredProcessingDocs = procSnap.docs;
        } catch (_err: any) {
          // Fallback in-memory filter if composite index is pending
          try {
            const procSnap = await db.collection('notification_outbox')
              .where('status', '==', 'PROCESSING')
              .limit(50)
              .get();
            expiredProcessingDocs = procSnap.docs.filter(d => {
              const lu = d.data().lockedUntil;
              return lu && new Date(lu).getTime() <= nowMs;
            }).slice(0, 20);
          } catch (fErr: any) {
            if (fErr?.code !== 5 && fErr?.code !== 7 && !fErr?.message?.includes('NOT_FOUND') && !fErr?.message?.includes('PERMISSION_DENIED') && !fErr?.message?.includes('Missing or insufficient permissions') && !fErr?.message?.includes('ECONNREFUSED') && fErr?.code !== 14 && !fErr?.message?.includes('No connection established')) {
              console.error('[OUTBOX WORKER] Error querying PROCESSING events:', fErr);
            }
          }
        }

        // 2. Independent Bounded Query for Due PENDING Events (Pending Queue)
        let duePendingDocs: any[] = [];
        try {
          const pSnap = await db.collection('notification_outbox')
            .where('status', '==', 'PENDING')
            .where('nextRetryAt', '<=', nowIso)
            .orderBy('nextRetryAt', 'asc')
            .limit(20)
            .get();
          duePendingDocs = pSnap.docs;
        } catch (_err: any) {
          try {
            const pSnap = await db.collection('notification_outbox')
              .where('status', '==', 'PENDING')
              .limit(50)
              .get();
            duePendingDocs = pSnap.docs.filter(d => {
              const nr = d.data().nextRetryAt;
              return !nr || new Date(nr).getTime() <= nowMs;
            }).slice(0, 20);
          } catch (fErr: any) {
            if (fErr?.code !== 5 && fErr?.code !== 7 && !fErr?.message?.includes('NOT_FOUND') && !fErr?.message?.includes('PERMISSION_DENIED') && !fErr?.message?.includes('Missing or insufficient permissions') && !fErr?.message?.includes('ECONNREFUSED') && fErr?.code !== 14 && !fErr?.message?.includes('No connection established')) {
              console.error('[OUTBOX WORKER] Error querying PENDING events:', fErr);
            }
          }
        }

        // 3. Fair Bounded Composition: Process both queues independently without starvation
        dueDocs = [...expiredProcessingDocs, ...duePendingDocs];
      }

      const isLocalTestEnv = process.env.NODE_ENV === 'test' || process.env.USE_FIREBASE_EMULATOR === 'true';
      const outboxLeaseMs =
        isLocalTestEnv && Number(process.env.OUTBOX_PROCESSING_LEASE_MS) > 0
          ? Math.max(100, Number(process.env.OUTBOX_PROCESSING_LEASE_MS))
          : 120000;

      const smtpConfig = getSmtpTransportConfig();
      const reusableSmtpTransporter = smtpConfig.transportOptions
        ? nodemailer.createTransport(smtpConfig.transportOptions as any)
        : undefined;

      for (const docSnap of dueDocs) {
        const eventId = docSnap.id;
        let eventData = docSnap.data();

        // Transactional Claim with Lease Ownership and Status Revalidation
        const claimed = await db.runTransaction(async (txn) => {
          const freshSnap: any = await txn.get(docSnap.ref);
          if (!freshSnap.exists) return false;
          const freshData = freshSnap.data() || {};
          const currentStatus = freshData.status;
          const lockedUntil = freshData.lockedUntil ? new Date(freshData.lockedUntil).getTime() : 0;

          if (currentStatus === 'COMPLETED' || currentStatus === 'FAILED') return false;
          if (currentStatus === 'PROCESSING' && lockedUntil > nowMs && freshData.lockedBy && freshData.lockedBy !== workerId) {
            return false;
          }
          if (currentStatus === 'PENDING') {
            const freshRetry = freshData.nextRetryAt ? new Date(freshData.nextRetryAt).getTime() : 0;
            if (freshRetry > nowMs) return false;
          }

          eventData = freshData;
          txn.update(docSnap.ref, {
            status: 'PROCESSING',
            lockedBy: workerId,
            lockedUntil: new Date(Date.now() + outboxLeaseMs).toISOString(),
            updatedAt: new Date().toISOString()
          });
          return true;
        });

        if (!claimed) continue;
        stats.processedEvents++;

        let deliverySummary: Record<string, any> | null = null;

        try {
          const { eventType, payload } = eventData;
          if (eventType === 'RESULT_PUBLISHED' || eventType === 'RESULT_PUBLICATION_BATCH') {
            const targetExams =
              eventType === 'RESULT_PUBLICATION_BATCH' && Array.isArray(payload?.items)
                ? payload.items
                : [
                    {
                      examId: payload?.examId,
                      examType: payload?.examType,
                      className: payload?.className,
                      section: payload?.section,
                      academicYear: payload?.academicYear || payload?.academicYearId,
                      preparationCycle: payload?.preparationCycle
                    }
                  ];

            const publicationBatchId = String(payload?.publicationBatchId || eventId);
            const digestSummary = await processParentDigestForExams({
              db,
              eventId,
              eventType,
              publicationBatchId,
              targetExams,
              reusableSmtpTransporter
            });

            deliverySummary = {
              ...digestSummary
            };

            if (payload?.publicationBatchId) {
              await db
                .collection('publication_batches')
                .doc(String(payload.publicationBatchId))
                .set(
                  {
                    digestSummary,
                    updatedAt: new Date().toISOString()
                  },
                  { merge: true }
                )
                .catch(() => {});
            }

            if (digestSummary.retryableFailureReasons.length > 0) {
              throw new Error(
                `Retryable email delivery failure for ${digestSummary.retryableFailureReasons.length} guardian digest(s): ${digestSummary.retryableFailureReasons.slice(0, 3).join('; ')}`
              );
            }
          }

          // Step 5: Verify lease ownership before completing event
          const completed = await db.runTransaction(async (txn) => {
            const freshSnap: any = await txn.get(docSnap.ref);
            if (!freshSnap.exists) return false;
            const freshData = freshSnap.data() || {};
            if (freshData.lockedBy !== workerId) return false;

            txn.update(docSnap.ref, {
              status: 'COMPLETED',
              lockedBy: null,
              lockedUntil: null,
              ...(deliverySummary ? { deliverySummary } : {}),
              completedAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              lastError: null
            });
            return true;
          });

          if (completed) {
            stats.completedEvents++;
          } else {
            console.warn(`[OUTBOX WORKER] Worker ${workerId} lost lease ownership for event ${eventId} before completion.`);
          }
        } catch (workerErr: any) {
          console.error(`[OUTBOX WORKER] Error processing event ${eventId}:`, workerErr?.message || workerErr);
          const currentAttempts = Number(eventData.attempts || 0) + 1;
          const maxAttempts = Number(eventData.maxAttempts || 5);

          if (currentAttempts >= maxAttempts) {
            await db.runTransaction(async (txn) => {
              const freshSnap: any = await txn.get(docSnap.ref);
              if (!freshSnap.exists) return;
              if (freshSnap.data()?.lockedBy !== workerId) return;
              txn.update(docSnap.ref, {
                status: 'FAILED',
                attempts: currentAttempts,
                lockedBy: null,
                lockedUntil: null,
                ...(deliverySummary ? { deliverySummary } : {}),
                lastError: String(workerErr?.message || 'Unknown error').slice(0, 500),
                updatedAt: new Date().toISOString()
              });
            });
            stats.failedEvents++;
          } else {
            const baseBackoffMs =
              isLocalTestEnv && Number(process.env.OUTBOX_RETRY_BASE_MS) > 0
                ? Number(process.env.OUTBOX_RETRY_BASE_MS)
                : 10000;
            const backoffMs = Math.min(300000, Math.pow(2, currentAttempts) * baseBackoffMs);
            const nextRetry = new Date(Date.now() + backoffMs).toISOString();
            await db.runTransaction(async (txn) => {
              const freshSnap: any = await txn.get(docSnap.ref);
              if (!freshSnap.exists) return;
              if (freshSnap.data()?.lockedBy !== workerId) return;
              txn.update(docSnap.ref, {
                status: 'PENDING',
                attempts: currentAttempts,
                nextRetryAt: nextRetry,
                lockedBy: null,
                lockedUntil: null,
                ...(deliverySummary ? { deliverySummary } : {}),
                lastError: String(workerErr?.message || 'Unknown error').slice(0, 500),
                updatedAt: new Date().toISOString()
              });
            });
            stats.retriedEvents++;
          }
        }
      }

      // --- AUTOMATIC WAITING-DIGEST & EXPIRED-LEASE SWEEP (Only during scheduled/general drain) ---
      // Automatically unblocks WAITING_FOR_SIBLINGS digests when a sibling is officially withdrawn/transferred/exempted,
      // and recovers any guardian_email_digests abandoned mid-PROCESSING after worker crash.
      if (!runOptions?.targetEventId) {
        try {
          const digestsSnap = await db.collection('guardian_email_digests').get();
          const sweepCycles: Array<{ canonicalExamCycleKey: string; academicYear: string; guardianEmail?: string }> = [];
          const seenSweepKeys = new Set<string>();
          const sweepNowMs = Date.now();

          for (const dDoc of digestsSnap.docs) {
            const dd = dDoc.data() || {};
            const st = String(dd.status || '').toUpperCase();
            const cycleKey = String(dd.canonicalExamCycleKey || '').trim();
            const yr = String(dd.academicYear || '').trim();
            if (!cycleKey || !yr) continue;

            const isWaiting = st === 'WAITING_FOR_SIBLINGS';
            const leaseEndMs = dd.leaseExpiresAt ? Date.parse(String(dd.leaseExpiresAt)) : NaN;
            const isExpiredProcessing =
              st === 'PROCESSING' && Number.isFinite(leaseEndMs) && leaseEndMs <= sweepNowMs;
            const nextRetryMs = dd.nextRetryAt ? Date.parse(String(dd.nextRetryAt)) : NaN;
            const isDueRetryableFail =
              st === 'FAILED' &&
              dd.retryable === true &&
              Number(dd.attempts || 0) < Number(dd.maxAttempts || 5) &&
              (!dd.nextRetryAt || (Number.isFinite(nextRetryMs) && nextRetryMs <= sweepNowMs));

            if (isWaiting || isExpiredProcessing || isDueRetryableFail) {
              const gEmail = typeof dd.guardianEmail === 'string' ? dd.guardianEmail.trim().toLowerCase() : '';
              const key = `${cycleKey}__${gEmail || '*'}`;
              if (!seenSweepKeys.has(key)) {
                seenSweepKeys.add(key);
                sweepCycles.push({
                  canonicalExamCycleKey: cycleKey,
                  academicYear: yr,
                  ...(gEmail ? { guardianEmail: gEmail } : {})
                });
              }
            }
          }

          if (sweepCycles.length > 0) {
            await processParentDigestForExams({
              db,
              eventId: `digest_sweep_${Date.now()}`,
              eventType: 'RESULT_PUBLICATION_BATCH',
              publicationBatchId: `sweep_${Date.now()}`,
              targetExams: [],
              reusableSmtpTransporter,
              forceEvaluateWaitingCycles: sweepCycles
            });
          }
        } catch (sweepErr: any) {
          if (
            !sweepErr?.message?.includes('ECONNREFUSED') &&
            sweepErr?.code !== 14 &&
            sweepErr?.code !== 7 &&
            !sweepErr?.message?.includes('PERMISSION_DENIED')
          ) {
            console.warn('[OUTBOX WORKER] Waiting-digest sweep warning:', sweepErr?.message || sweepErr);
          }
        }
      }
    } catch (err: any) {
      if (err?.message?.includes('ECONNREFUSED') || err?.code === 14 || err?.code === 7 || err?.message?.includes('PERMISSION_DENIED') || err?.message?.includes('Missing or insufficient permissions') || err?.message?.includes('No connection established')) {
        return stats;
      }
      console.error('[OUTBOX WORKER] Error in polling loop:', err);
    }
    return stats;
  }

  // ============================================================================
  // INSTITUTIONAL FEE GOVERNANCE, PRIMARY ADMIN APPROVALS, PERMANENT STUDENT ID,
  // SANITIZED STUDENT FEE PORTAL & ONE-WAY GOOGLE SHEETS BACKUP ROUTES
  // ============================================================================

  const DEFAULT_SERVER_FEE_POLICY = {
    concessionApprovalThreshold: 500,
    pettyCashReviewThreshold: 5000,
    undoWindowHours: 3,
    cashOnlyMode: true,
    approvalTokenTtlMinutes: 15,
    maxPinFailures: DEFAULT_MAX_PIN_FAILURES,
    pinLockoutMinutes: Math.round(DEFAULT_PIN_LOCKOUT_MS / 60000),
    academicYear: '2083'
  };

  const VALID_FEE_APPROVAL_OPS = new Set([
    'CONCESSION_ABOVE_THRESHOLD',
    'BILL_VOID',
    'PAYMENT_REFUND',
    'PAYMENT_CANCELLATION',
    'UNDO_OUT_OF_WINDOW',
    'UNDO_OUTSIDE_WINDOW',
    'DAILY_CLOSING_VARIANCE',
    'DAILY_CASH_REOPEN_OVERRIDE',
    'POST_CLOSING_PAYMENT',
    'BACKDATED_MUTATION',
    'PETTY_CASH_ABOVE_THRESHOLD',
    'FEE_STRUCTURE_UPDATE',
    'PHYSICAL_REGISTER_CORRECTION',
    'SCHOLARSHIP_OVERRIDE',
    'YEAR_ROLLOVER',
    'RECONCILIATION_REPAIR'
  ]);

  const BACKUP_SENSITIVE_KEY_REGEX = /(password|passhash|pinhash|salth|salt|token|secret|privatekey|apikey|cookie|sessionseal|otp)/i;

  function isServerDailyClosingLocked(data: Record<string, any> | null | undefined): boolean {
    if (!data) return false;
    const status = String(data.status || '').trim().toUpperCase();
    return status === 'CLOSED' || status === 'LOCKED' || data.isLocked === true;
  }

  function canonicalizeServerBSDateYMD(rawDate: string): string {
    const clean = String(rawDate || '').trim();
    if (!clean) return '';
    const ymd = clean.replace(/\//g, '-').match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:\b|$)/);
    if (ymd) return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
    const mMap: Record<string, string> = {
      baisakh: '01', baishakh: '01', jestha: '02', jeth: '02', ashadh: '03', ashad: '03', asar: '03',
      shrawan: '04', shravan: '04', saun: '04', bhadra: '05', bhadau: '05', ashwin: '06', asoj: '06',
      ashuj: '06', kartik: '07', mangsir: '08', manghsir: '08', poush: '09', paush: '09', pus: '09',
      magh: '10', falgun: '11', phalgun: '11', phagun: '11', chaitra: '12', chait: '12'
    };
    const dmy = clean.replace(/\s*B\.?S\.?$/i, '').trim().match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
    if (dmy && mMap[dmy[2].toLowerCase()]) {
      return `${dmy[3]}-${mMap[dmy[2].toLowerCase()]}-${dmy[1].padStart(2, '0')}`;
    }
    return clean;
  }

  function containsSensitiveKeyRecursive(obj: unknown): boolean {
    if (!obj || typeof obj !== 'object') return false;
    if (Array.isArray(obj)) {
      return obj.some((item) => containsSensitiveKeyRecursive(item));
    }
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (BACKUP_SENSITIVE_KEY_REGEX.test(k)) return true;
      if (containsSensitiveKeyRecursive(v)) return true;
    }
    return false;
  }

  function sanitizeRecordForBackup(rec: Record<string, any>): Record<string, any> {
    const clean: Record<string, any> = {};
    for (const [k, v] of Object.entries(rec || {})) {
      if (BACKUP_SENSITIVE_KEY_REGEX.test(k)) continue;
      if (v && typeof v === 'object' && typeof (v as any).toDate === 'function') {
        clean[k] = (v as any).toDate().toISOString();
      } else if (v && typeof v === 'object' && !Array.isArray(v)) {
        clean[k] = sanitizeRecordForBackup(v as Record<string, any>);
      } else if (Array.isArray(v)) {
        clean[k] = v.slice(0, 100).map((item) =>
          item && typeof item === 'object' ? sanitizeRecordForBackup(item as Record<string, any>) : item
        );
      } else {
        clean[k] = v;
      }
    }
    return clean;
  }

  function sanitizeStudentLedgerBill(docId: string, raw: Record<string, any>) {
    const rawItems = Array.isArray(raw.items) ? raw.items : [];
    const rawItemized = Array.isArray(raw.itemizedCharges) ? raw.itemizedCharges : [];
    const itemizedCharges = rawItemized.length > 0
      ? rawItemized.map((c: any) => ({
          name: String(c?.name || c?.title || 'Fee'),
          rate: Math.round(Number(c?.rate || 0)),
          months: Number(c?.months || 0),
          total: Math.round(Number(c?.total ?? c?.amount ?? 0)),
          category: String(c?.category || 'other')
        }))
      : rawItems.map((it: any) => ({
          name: String(it?.title || it?.name || 'Fee'),
          rate: Math.round(Number(it?.rate ?? it?.amount ?? 0)),
          months: Number(it?.months || 1),
          total: Math.round(Number(it?.amount ?? it?.total ?? 0)),
          category: String(it?.category || 'other')
        }));

    const items = rawItems.length > 0
      ? rawItems.map((it: any) => ({
          title: String(it?.title || it?.name || 'Fee'),
          category: String(it?.category || 'other'),
          amount: Math.round(Number(it?.amount ?? it?.total ?? 0))
        }))
      : itemizedCharges.map((c: any) => ({
          title: c.name,
          category: c.category,
          amount: c.total
        }));

    return {
      id: docId,
      billNo: String(raw.billNo || raw.receiptNo || docId),
      studentId: String(raw.studentId || ''),
      permanentStudentId: String(raw.permanentStudentId || ''),
      academicYear: String(raw.academicYear || ''),
      billingPeriod: String(raw.billingPeriod || raw.billingPeriodLabel || raw.month || ''),
      billingPeriodLabel: String(raw.billingPeriodLabel || raw.billingPeriod || raw.month || ''),
      monthsCovered: Array.isArray(raw.monthsCovered) ? raw.monthsCovered : [],
      issueDateBS: String(raw.issueDateBS || raw.dateBS || raw.date || ''),
      dueDateBS: String(raw.dueDateBS || ''),
      status: String(raw.status || 'unpaid'),
      totalAmount: Math.round(Number(raw.totalAmount || 0)),
      paidAmount: Math.round(Number(raw.paidAmount || 0)),
      dueAmount: Math.max(0, Math.round(Number(raw.dueAmount ?? (Number(raw.totalAmount || 0) - Number(raw.paidAmount || 0))))),
      discountAmount: Math.round(Number(raw.discountAmount || raw.scholarshipAmount || 0)),
      feeStructureVersion: String(raw.feeStructureVersion || ''),
      physicalRegisterRef: String(raw.physicalRegisterRef || ''),
      ledgerPageNo: String(raw.ledgerPageNo || raw.handwrittenLedgerNo || ''),
      remarks: String(raw.publicRemarks || raw.remarks || ''),
      items,
      itemizedCharges
    };
  }

  function sanitizeStudentLedgerTx(docId: string, raw: Record<string, any>) {
    const cashReceived = Math.round(Number(raw.cashReceived ?? raw.cashTendered ?? raw.amountPaid ?? raw.amount ?? 0));
    const amountApplied = Math.round(Number(raw.amountApplied ?? raw.amount ?? 0));
    const remainingDue = Math.max(0, Math.round(Number(raw.remainingDue ?? raw.remainingOutstanding ?? 0)));
    return {
      id: docId,
      receipt: String(raw.receipt || raw.receiptNo || docId),
      receiptNo: String(raw.receiptNo || raw.receipt || docId),
      studentId: String(raw.studentId || ''),
      permanentStudentId: String(raw.permanentStudentId || ''),
      studentName: String(raw.studentName || ''),
      class: String(raw.class || raw.className || ''),
      rollNo: String(raw.rollNo || ''),
      academicYear: String(raw.academicYear || ''),
      date: String(raw.date || raw.dateBS || ''),
      dateBS: String(raw.dateBS || raw.date || ''),
      englishDate: String(raw.englishDate || ''),
      status: String(raw.status || 'SUCCESS'),
      type: String(raw.type || 'Fee Payment'),
      method: 'Cash',
      paymentMethod: 'Cash',
      amount: Math.round(Number(raw.amount ?? amountApplied)),
      netPayable: Math.round(Number(raw.netPayable ?? raw.totalPayable ?? amountApplied)),
      cashReceived,
      cashTendered: cashReceived,
      amountApplied,
      existingAdvanceConsumed: Math.round(Number(raw.existingAdvanceConsumed || raw.advanceConsumed || 0)),
      changeReturned: Math.round(Number(raw.changeReturned || raw.excessReturned || 0)),
      excessAmount: Math.round(Number(raw.excessAmount || 0)),
      advanceCreated: Math.round(Number(raw.advanceCreated || raw.advanceAmount || 0)),
      refundedAmount: Math.round(Number(raw.refundedAmount || 0)),
      remainingDue,
      remainingOutstanding: remainingDue,
      isPartial: raw.isPartial !== undefined ? Boolean(raw.isPartial) : remainingDue > 0,
      remitBillId: String(raw.remitBillId || raw.billNo || ''),
      billNo: String(raw.billNo || ''),
      billingPeriod: String(raw.billingPeriod || raw.month || ''),
      particulars: String(raw.particulars || raw.billingPeriod || 'Official Cash Receipt'),
      coveredMonths: Array.isArray(raw.coveredMonths) ? raw.coveredMonths : (Array.isArray(raw.monthsCovered) ? raw.monthsCovered : (Array.isArray(raw.months) ? raw.months : [])),
      monthsCovered: Array.isArray(raw.monthsCovered) ? raw.monthsCovered : (Array.isArray(raw.coveredMonths) ? raw.coveredMonths : (raw.month ? [String(raw.month)] : [])),
      allocations: Array.isArray(raw.allocations)
        ? raw.allocations.map((al: any) => ({
            feeHead: String(al?.feeHead || al?.feeName || al?.name || 'Fee Charge'),
            allocatedAmount: Math.round(Number(al?.allocatedAmount ?? al?.amount ?? 0))
          }))
        : [],
      handwrittenLedgerNo: String(raw.handwrittenLedgerNo || raw.ledgerPageNo || ''),
      physicalRegisterRef: String(raw.physicalRegisterRef || ''),
      physicalPostingStatus: String(raw.physicalPostingStatus || 'Pending'),
      cashierName: 'Accounts Administration'
    };
  }

  function sanitizeStudentLegacyFee(docId: string, raw: Record<string, any>) {
    const breakdown = raw.breakdown && typeof raw.breakdown === 'object' ? raw.breakdown : undefined;
    return {
      id: docId,
      studentId: String(raw.studentId || ''),
      month: String(raw.month || ''),
      academicYear: String(raw.academicYear || ''),
      feeName: String(raw.feeName || ''),
      totalFee: Math.round(Number(raw.totalFee ?? raw.totalAmount ?? raw.amount ?? 0)),
      totalAmount: Math.round(Number(raw.totalAmount ?? raw.totalFee ?? raw.amount ?? 0)),
      paidAmount: Math.round(Number(raw.paidAmount || 0)),
      dueAmount: Math.max(0, Math.round(Number(raw.dueAmount ?? (Number(raw.totalFee ?? raw.amount ?? 0) - Number(raw.paidAmount || 0))))),
      status: String(raw.status || 'unpaid'),
      ledgerPageNo: String(raw.ledgerPageNo || ''),
      remarks: String(raw.publicRemarks || raw.remarks || ''),
      ...(breakdown ? { breakdown } : {})
    };
  }

  // 1. Configurable Fee Policy (Read: Any Admin, Update: Primary Admin Only)
  app.get('/api/fees/policy', rateLimiter(120, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;
      const db = resolveServerDb();
      const snap = isTestInjectionActive && options?.injectedDb
        ? await db.collection('settings').doc('fee_policy').get()
        : await hybridGetDoc(db, adminUser.rawToken, 'settings', 'fee_policy');
      const snapData = typeof snap.data === 'function' ? snap.data() : snap.data;
      const policy = {
        ...DEFAULT_SERVER_FEE_POLICY,
        ...(snap.exists && snapData ? snapData : {})
      };
      return res.json({ success: true, policy });
    } catch (err: any) {
      console.error('[FEE_POLICY] GET error:', err);
      return res.status(500).json({ error: 'Failed to load fee policy configuration.' });
    }
  });

  app.post('/api/fees/policy', rateLimiter(20, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;
      if (adminUser.adminTier !== 'primary') {
        return res.status(403).json({ error: 'Forbidden: Only Primary Admin may modify institutional fee policy thresholds.' });
      }

      const body = req.body || {};
      const clampInt = (v: any, fallback: number, min: number, max: number) => {
        const n = Math.round(Number(v));
        if (!Number.isFinite(n)) return fallback;
        return Math.min(max, Math.max(min, n));
      };

      const db = resolveServerDb();
      const prevSnap = await db.collection('settings').doc('fee_policy').get();
      const prevData = prevSnap.exists ? prevSnap.data() : DEFAULT_SERVER_FEE_POLICY;

      const updatedPolicy = {
        concessionApprovalThreshold: clampInt(body.concessionApprovalThreshold, Number(prevData?.concessionApprovalThreshold ?? 500), 0, 500000),
        pettyCashReviewThreshold: clampInt(body.pettyCashReviewThreshold, Number(prevData?.pettyCashReviewThreshold ?? 5000), 0, 1000000),
        undoWindowHours: clampInt(body.undoWindowHours, Number(prevData?.undoWindowHours ?? 3), 1, 72),
        cashOnlyMode: body.cashOnlyMode !== false,
        approvalTokenTtlMinutes: clampInt(body.approvalTokenTtlMinutes, Number(prevData?.approvalTokenTtlMinutes ?? 15), 2, 60),
        maxPinFailures: clampInt(body.maxPinFailures, Number(prevData?.maxPinFailures ?? DEFAULT_MAX_PIN_FAILURES), 3, 10),
        pinLockoutMinutes: clampInt(body.pinLockoutMinutes, Number(prevData?.pinLockoutMinutes ?? 15), 5, 120),
        academicYear: String(body.academicYear || prevData?.academicYear || '2083').trim().slice(0, 16),
        updatedAtIso: new Date().toISOString(),
        updatedAt: FieldValue.serverTimestamp(),
        updatedByUid: adminUser.uid,
        updatedByEmail: adminUser.email,
        updatedByName: adminUser.userData?.fullName || adminUser.email
      };

      await db.collection('settings').doc('fee_policy').set(updatedPolicy, { merge: true });
      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'fee_policy',
        targetId: 'settings/fee_policy',
        action: 'FEE_POLICY_UPDATED',
        category: 'fee_governance',
        beforeState: prevData,
        afterState: updatedPolicy,
        result: 'SUCCESS',
        reason: 'Primary Admin updated institutional fee policy thresholds',
        includeLedger: true
      });

      return res.json({ success: true, policy: updatedPolicy });
    } catch (err: any) {
      console.error('[FEE_POLICY] POST error:', err);
      return res.status(500).json({ error: 'Failed to update fee policy configuration.' });
    }
  });

  // 2. Primary Admin Approval PIN Setup & Status (salted scrypt, never plaintext, never login password)
  app.get('/api/fees/primary-pin/status', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;
      const db = resolveServerDb();
      const [pinSnap, policySnap] = await Promise.all([
        db.collection('settings').doc('primary_approval_security').get(),
        db.collection('settings').doc('fee_policy').get()
      ]);
      const data = pinSnap.exists ? pinSnap.data() || {} : {};
      const policy = policySnap.exists ? policySnap.data() || {} : {};
      const nowMs = Date.now();
      const lockedUntilMs = Number(data.lockedUntilMs || 0);
      return res.json({
        configured: Boolean(data.hashHex && data.saltHex),
        locked: lockedUntilMs > nowMs,
        remainingLockMs: lockedUntilMs > nowMs ? lockedUntilMs - nowMs : 0,
        failedAttempts: Number(data.failedAttempts || 0),
        maxPinFailures: Number(policy.maxPinFailures || DEFAULT_MAX_PIN_FAILURES),
        setAtIso: data.setAtIso || undefined,
        setByEmail: data.setByEmail || undefined
      });
    } catch (err: any) {
      console.error('[PRIMARY_PIN] status error:', err);
      return res.status(500).json({ error: 'Failed to check Primary Admin Approval PIN status.' });
    }
  });

  app.post('/api/fees/primary-pin/set', rateLimiter(10, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;
      if (adminUser.adminTier !== 'primary') {
        return res.status(403).json({ error: 'Forbidden: Only Primary Admin may configure or rotate the Approval PIN.' });
      }
      const pin = String(req.body?.pin || '').trim();
      const confirmPin = String(req.body?.confirmPin ?? pin).trim();
      if (pin !== confirmPin) {
        return res.status(400).json({ error: 'Approval PIN and confirmation PIN do not match.' });
      }
      const formatCheck = validateApprovalPinFormat(pin);
      if (!formatCheck.valid) {
        return res.status(400).json({ error: formatCheck.error });
      }

      const pinRecord = hashApprovalPin(pin, {
        setByUid: adminUser.uid,
        setByEmail: adminUser.email
      });

      const db = resolveServerDb();
      await db.collection('settings').doc('primary_approval_security').set({
        ...pinRecord,
        updatedAt: FieldValue.serverTimestamp()
      });

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'primary_approval_security',
        targetId: 'settings/primary_approval_security',
        action: 'PRIMARY_APPROVAL_PIN_CONFIGURED',
        category: 'fee_governance',
        result: 'SUCCESS',
        reason: 'Primary Admin configured/rotated dedicated salted-scrypt Approval PIN',
        includeLedger: true
      });

      return res.json({ success: true, configured: true, setAtIso: pinRecord.setAtIso });
    } catch (err: any) {
      console.error('[PRIMARY_PIN] set error:', err);
      return res.status(500).json({ error: 'Failed to save Primary Admin Approval PIN.' });
    }
  });

  // 3. Bound Primary Admin Approval Workflow (Request -> Approve -> Reject -> Atomic Consume)
  app.post('/api/fees/approvals/request', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;
      const body = req.body || {};
      const operationType = String(body.operationType || '').trim().toUpperCase();
      const reason = String(body.reason || '').trim();
      const studentId = String(body.studentId || '').trim().slice(0, 128);
      const studentName = String(body.studentName || '').trim().slice(0, 120);
      const targetId = String(body.targetId || '').trim().slice(0, 128);
      const amount = Math.round(Number(body.amount || 0));
      const extra = typeof body.extra === 'object' && body.extra && !Array.isArray(body.extra) ? body.extra : {};

      if (!VALID_FEE_APPROVAL_OPS.has(operationType)) {
        return res.status(400).json({ error: `Unsupported approval operationType: ${operationType}` });
      }
      if (reason.length < 3 || reason.length > 500) {
        return res.status(400).json({ error: 'A clear audit reason (3-500 characters) is required.' });
      }
      if (!Number.isFinite(amount) || amount < 0) {
        return res.status(400).json({ error: 'Amount must be a non-negative whole NPR integer.' });
      }

      const payloadHash = computeServerApprovalPayloadHash({
        operationType,
        studentId,
        amount,
        targetId,
        extra
      });

      const db = resolveServerDb();
      const reqId = `APRREQ_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const nowIso = new Date().toISOString();
      const actorName = adminUser.userData?.fullName || adminUser.email;

      const requestDoc = {
        id: reqId,
        operationType,
        studentId,
        studentName,
        targetId,
        amount,
        reason,
        payloadHash,
        extra,
        status: 'PENDING',
        requestedByUid: adminUser.uid,
        requestedByName: actorName,
        requestedByEmail: adminUser.email,
        requestedAtIso: nowIso,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      };

      await db.collection('fee_approval_requests').doc(reqId).set(requestDoc);
      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'fee_approval_request',
        targetId: reqId,
        studentId,
        studentName,
        action: `APPROVAL_REQUESTED_${operationType}`,
        category: 'fee_governance',
        afterState: { operationType, studentId, targetId, amount, payloadHash },
        result: 'SUCCESS',
        reason,
        includeLedger: true
      });

      return res.json({ success: true, request: requestDoc });
    } catch (err: any) {
      console.error('[FEE_APPROVALS] request error:', err);
      return res.status(500).json({ error: 'Failed to create approval request.' });
    }
  });

  app.get('/api/fees/approvals/list', rateLimiter(120, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;
      const statusFilter = String(req.query.status || '').trim().toUpperCase();
      const db = resolveServerDb();
      let q: FirebaseFirestore.Query = db.collection('fee_approval_requests');
      if (statusFilter && ['PENDING', 'APPROVED', 'REJECTED', 'EXECUTED', 'EXPIRED'].includes(statusFilter)) {
        q = q.where('status', '==', statusFilter);
      }
      const snap = await q.limit(100).get();
      const requests = snap.docs
        .map((d) => {
          const data = d.data() || {};
          // Never expose tokenHash to client
          const { tokenHash: _omit, ...safe } = data;
          return { id: d.id, ...safe };
        })
        .sort((a: any, b: any) => String(b.requestedAtIso || '').localeCompare(String(a.requestedAtIso || '')));

      return res.json({ success: true, requests });
    } catch (err: any) {
      console.error('[FEE_APPROVALS] list error:', err);
      return res.status(500).json({ error: 'Failed to list approval requests.' });
    }
  });

  app.post('/api/fees/approvals/approve', rateLimiter(20, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const requestId = String(req.body?.requestId || '').trim();
      const approvalPin = String(req.body?.approvalPin || '').trim();
      const approveViaPrimarySession = req.body?.approveViaPrimarySession === true;
      const note = String(req.body?.note || '').trim().slice(0, 300);

      if (!requestId) {
        return res.status(400).json({ error: 'requestId is required.' });
      }

      const db = resolveServerDb();
      const [reqSnap, policySnap] = await Promise.all([
        db.collection('fee_approval_requests').doc(requestId).get(),
        db.collection('settings').doc('fee_policy').get()
      ]);

      if (!reqSnap.exists) {
        return res.status(404).json({ error: 'Approval request not found.' });
      }
      const reqData = reqSnap.data() || {};
      if (reqData.status !== 'PENDING') {
        return res.status(409).json({ error: `Approval request is already ${reqData.status}.` });
      }

      const policy = { ...DEFAULT_SERVER_FEE_POLICY, ...(policySnap.exists ? policySnap.data() : {}) };
      const ttlMs = Number(policy.approvalTokenTtlMinutes || 15) * 60 * 1000 || DEFAULT_APPROVAL_TOKEN_TTL_MS;
      let approvalMethod: 'PRIMARY_SESSION' | 'PRIMARY_PIN' = 'PRIMARY_SESSION';

      if (approveViaPrimarySession && adminUser.adminTier === 'primary') {
        approvalMethod = 'PRIMARY_SESSION';
      } else if (approvalPin) {
        const pinRef = db.collection('settings').doc('primary_approval_security');
        const pinSnap = await pinRef.get();
        const pinData = pinSnap.exists ? (pinSnap.data() as any) : null;
        const maxFails = Number(policy.maxPinFailures || DEFAULT_MAX_PIN_FAILURES);
        const lockMs = Number(policy.pinLockoutMinutes || 15) * 60 * 1000;
        const verification = verifyApprovalPin(approvalPin, pinData, Date.now(), maxFails, lockMs);

        if (pinSnap.exists) {
          await pinRef.set(
            {
              failedAttempts: verification.nextFailedAttempts,
              lockedUntilMs: verification.nextLockedUntilMs,
              lastAttemptAtIso: new Date().toISOString()
            },
            { merge: true }
          );
        }

        if (!verification.valid) {
          await recordServerAuditLog({
            actorUid: adminUser.uid,
            actorEmail: adminUser.email,
            actorName: adminUser.userData?.fullName || adminUser.email,
            actorRole: adminUser.role,
            adminTier: adminUser.adminTier,
            targetType: 'fee_approval_request',
            targetId: requestId,
            action: 'PRIMARY_APPROVAL_PIN_FAILED',
            category: 'security',
            result: verification.locked ? 'LOCKED' : 'DENIED',
            reason: verification.error || 'Invalid Approval PIN',
            includeLedger: true
          });
          return res.status(verification.locked ? 429 : 403).json({
            error: verification.error || 'Invalid Primary Admin Approval PIN.',
            locked: verification.locked,
            remainingLockMs: verification.remainingLockMs
          });
        }
        approvalMethod = 'PRIMARY_PIN';
      } else {
        return res.status(403).json({
          error: 'Primary Admin approval required. Sign in as Primary Admin or enter the Primary Admin Approval PIN.'
        });
      }

      const rawToken = generateSingleUseApprovalToken();
      const tokenHash = hashApprovalToken(rawToken);
      const nowMs = Date.now();
      const expiresAtMs = nowMs + ttlMs;
      const nowIso = new Date(nowMs).toISOString();
      const approverName = adminUser.userData?.fullName || adminUser.email;

      await db.collection('fee_approval_requests').doc(requestId).set(
        {
          status: 'APPROVED',
          approvalMethod,
          approvedByUid: adminUser.uid,
          approvedByName: approverName,
          approvedByEmail: adminUser.email,
          approvedAtIso: nowIso,
          approvalNote: note,
          tokenHash,
          tokenExpiresAtMs: expiresAtMs,
          updatedAt: FieldValue.serverTimestamp()
        },
        { merge: true }
      );

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: approverName,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'fee_approval_request',
        targetId: requestId,
        studentId: String(reqData.studentId || ''),
        studentName: String(reqData.studentName || ''),
        action: `APPROVAL_GRANTED_${reqData.operationType}`,
        category: 'fee_governance',
        afterState: { approvalMethod, expiresAtMs, amount: reqData.amount },
        result: 'SUCCESS',
        reason: note || String(reqData.reason || 'Approved by Primary Admin'),
        includeLedger: true
      });

      return res.json({
        success: true,
        requestId,
        approvalToken: rawToken,
        expiresAtMs,
        approvalMethod,
        approvedByName: approverName
      });
    } catch (err: any) {
      console.error('[FEE_APPROVALS] approve error:', err);
      return res.status(500).json({ error: 'Failed to approve fee request.' });
    }
  });

  app.post('/api/fees/approvals/reject', rateLimiter(30, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;
      if (adminUser.adminTier !== 'primary') {
        return res.status(403).json({ error: 'Forbidden: Only Primary Admin may reject approval requests.' });
      }
      const requestId = String(req.body?.requestId || '').trim();
      const reason = String(req.body?.reason || '').trim().slice(0, 400);
      if (!requestId || reason.length < 3) {
        return res.status(400).json({ error: 'requestId and rejection reason are required.' });
      }

      const db = resolveServerDb();
      const ref = db.collection('fee_approval_requests').doc(requestId);
      const snap = await ref.get();
      if (!snap.exists) return res.status(404).json({ error: 'Approval request not found.' });
      if (snap.data()?.status !== 'PENDING') {
        return res.status(409).json({ error: 'Only PENDING approval requests can be rejected.' });
      }

      await ref.set(
        {
          status: 'REJECTED',
          rejectedByUid: adminUser.uid,
          rejectedByEmail: adminUser.email,
          rejectedReason: reason,
          rejectedAtIso: new Date().toISOString(),
          updatedAt: FieldValue.serverTimestamp()
        },
        { merge: true }
      );

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'fee_approval_request',
        targetId: requestId,
        action: 'APPROVAL_REJECTED',
        category: 'fee_governance',
        result: 'REJECTED',
        reason,
        includeLedger: true
      });

      return res.json({ success: true });
    } catch (err: any) {
      console.error('[FEE_APPROVALS] reject error:', err);
      return res.status(500).json({ error: 'Failed to reject approval request.' });
    }
  });

  app.post('/api/fees/approvals/consume', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;
      const body = req.body || {};
      const requestId = String(body.requestId || '').trim();
      const approvalToken = String(body.approvalToken || '').trim();
      const operationType = String(body.operationType || '').trim().toUpperCase();
      const studentId = String(body.studentId || '').trim();
      const targetId = String(body.targetId || '').trim();
      const amount = Math.round(Number(body.amount || 0));
      const extra = typeof body.extra === 'object' && body.extra && !Array.isArray(body.extra) ? body.extra : {};

      if (!requestId || !approvalToken || !operationType) {
        return res.status(400).json({ error: 'requestId, approvalToken, and operationType are required.' });
      }

      const expectedHash = computeServerApprovalPayloadHash({
        operationType,
        studentId,
        amount,
        targetId,
        extra
      });

      const db = resolveServerDb();
      const reqRef = db.collection('fee_approval_requests').doc(requestId);

      const txResult = await db.runTransaction(async (tx) => {
        const snap = await tx.get(reqRef);
        if (!snap.exists) {
          return { ok: false, status: 404, error: 'Approval request not found.' };
        }
        const rec = snap.data() as any;
        const check = validateBoundApprovalConsumption({
          record: rec,
          rawToken: approvalToken,
          operationType,
          studentId,
          amount,
          targetId,
          payloadHash: expectedHash,
          extra,
          nowMs: Date.now()
        });

        if (!check.valid) {
          if (check.code === 'EXPIRED' && rec.status === 'APPROVED') {
            tx.set(reqRef, { status: 'EXPIRED', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
          }
          return { ok: false, status: 403, error: check.error || 'Approval token rejected.', code: check.code };
        }

        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        tx.set(
          reqRef,
          {
            status: 'EXECUTED',
            consumedAtMs: nowMs,
            consumedAtIso: nowIso,
            consumedByUid: adminUser.uid,
            consumedByEmail: adminUser.email,
            updatedAt: FieldValue.serverTimestamp()
          },
          { merge: true }
        );

        return {
          ok: true,
          status: 200,
          verifiedApproval: {
            requestId,
            operationType: rec.operationType,
            approvedByUid: rec.approvedByUid,
            approvedByName: rec.approvedByName,
            approvalMethod: rec.approvalMethod,
            approvedAtIso: rec.approvedAtIso,
            consumedAtIso: nowIso,
            reason: rec.reason
          }
        };
      });

      if (!txResult.ok) {
        return res.status(txResult.status).json({ error: txResult.error, code: (txResult as any).code });
      }

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'fee_approval_request',
        targetId: requestId,
        studentId,
        action: `APPROVAL_CONSUMED_${operationType}`,
        category: 'fee_governance',
        afterState: txResult.verifiedApproval,
        result: 'SUCCESS',
        reason: `Single-use approval token consumed for ${operationType}`,
        includeLedger: true
      });

      return res.json({ success: true, verifiedApproval: txResult.verifiedApproval });
    } catch (err: any) {
      console.error('[FEE_APPROVALS] consume error:', err);
      return res.status(500).json({ error: 'Failed to consume approval token.' });
    }
  });

  // 3a-2. Server-Enforced Closed-Day & Backdated Cash Payment Verification / Single-Use Approval Consumption
  app.post('/api/fees/payments/verify-closed-day-override', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const body = req.body || {};
      const dateBS = String(body.dateBS || body.businessDateBS || body.date || '').trim();
      const studentId = String(body.studentId || '').trim();
      const receiptNo = String(body.receiptNo || '').trim();
      const targetId = String(body.targetId || receiptNo || dateBS).trim();
      const amount = Math.round(Number(body.amount || 0));
      const approvalRequestId = String(body.approvalRequestId || body.requestId || '').trim();
      const approvalToken = String(body.approvalToken || '').trim();
      const isBackdated = body.isBackdated === true;
      const extra = typeof body.extra === 'object' && body.extra && !Array.isArray(body.extra) ? body.extra : {};

      if (!dateBS || !studentId || !Number.isFinite(amount) || amount <= 0) {
        return res.status(400).json({ error: 'dateBS, studentId, and positive integer NPR amount are required.' });
      }

      const canonicalDateYMD = canonicalizeServerBSDateYMD(dateBS);
      const closingDocIds = Array.from(new Set([canonicalDateYMD, dateBS].filter(Boolean)));
      const db = resolveServerDb();
      const reqRef = approvalRequestId ? db.collection('fee_approval_requests').doc(approvalRequestId) : null;

      const txResult = await db.runTransaction(async (tx: any) => {
        const closingSnaps = await Promise.all(
          closingDocIds.map((cid) => tx.get(db.collection('daily_cash_closings').doc(cid)))
        );
        const reqSnap = reqRef ? await tx.get(reqRef) : null;

        let isClosedOrLocked = false;
        let lockedStatusLabel = '';
        for (const cSnap of closingSnaps) {
          if (cSnap.exists && isServerDailyClosingLocked(cSnap.data())) {
            isClosedOrLocked = true;
            lockedStatusLabel = String(cSnap.data()?.status || 'LOCKED').toUpperCase();
            break;
          }
        }

        const requiresOverrideToken = isClosedOrLocked || isBackdated || Boolean(approvalRequestId || approvalToken);
        if (!requiresOverrideToken) {
          return {
            ok: true,
            status: 200,
            isClosedOrLocked: false,
            requiresOverrideToken: false,
            verifiedApproval: null
          };
        }

        if (!reqRef || !approvalToken) {
          return {
            ok: false,
            status: 403,
            code: 'DAILY_CASH_CLOSED',
            error: isClosedOrLocked
              ? `Daily cash register for ${canonicalDateYMD || dateBS} is already ${lockedStatusLabel || 'CLOSED/LOCKED'}. A bound single-use Primary Admin approval token is required before recording or backdating any payment on this date.`
              : `Backdated payment onto ${canonicalDateYMD || dateBS} requires a bound single-use Primary Admin approval token.`
          };
        }

        if (!reqSnap || !reqSnap.exists) {
          return { ok: false, status: 404, code: 'APPROVAL_NOT_FOUND', error: 'Primary Admin approval request not found.' };
        }

        const rec = reqSnap.data() as any;
        const requestedOpType = String(body.operationType || rec.operationType || '').trim().toUpperCase();
        const allowedClosedDayOps = new Set([
          'DAILY_CASH_REOPEN_OVERRIDE',
          'POST_CLOSING_PAYMENT',
          'BACKDATED_MUTATION'
        ]);
        if (!allowedClosedDayOps.has(String(rec.operationType || '').trim().toUpperCase())) {
          return {
            ok: false,
            status: 403,
            code: 'OPERATION_MISMATCH',
            error: `Approval token operationType "${rec.operationType}" cannot authorize a closed-day or backdated cash payment.`
          };
        }

        const effectiveOpType = allowedClosedDayOps.has(requestedOpType)
          ? requestedOpType
          : String(rec.operationType || '').trim().toUpperCase();

        const expectedHash = computeServerApprovalPayloadHash({
          operationType: effectiveOpType,
          studentId,
          amount,
          targetId,
          extra
        });

        const check = validateBoundApprovalConsumption({
          record: rec,
          rawToken: approvalToken,
          operationType: effectiveOpType,
          studentId,
          amount,
          targetId,
          payloadHash: expectedHash,
          extra,
          nowMs: Date.now()
        });

        if (!check.valid) {
          if (check.code === 'EXPIRED' && rec.status === 'APPROVED') {
            tx.set(reqRef, { status: 'EXPIRED', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
          }
          return { ok: false, status: 403, code: check.code, error: check.error || 'Primary Admin approval token rejected.' };
        }

        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        tx.set(
          reqRef,
          {
            status: 'CONSUMED',
            consumedAtMs: nowMs,
            consumedAtIso: nowIso,
            consumedByUid: adminUser.uid,
            consumedByEmail: adminUser.email,
            consumedForDateBS: canonicalDateYMD || dateBS,
            consumedForReceiptNo: receiptNo || targetId,
            updatedAt: FieldValue.serverTimestamp()
          },
          { merge: true }
        );

        return {
          ok: true,
          status: 200,
          isClosedOrLocked,
          requiresOverrideToken: true,
          verifiedApproval: {
            requestId: approvalRequestId,
            operationType: rec.operationType,
            studentId: rec.studentId,
            amount: rec.amount,
            targetId: rec.targetId,
            approvedByUid: rec.approvedByUid,
            approvedByName: rec.approvedByName,
            consumedAtIso: nowIso
          }
        };
      });

      if (!txResult.ok) {
        return res.status(txResult.status).json({ error: (txResult as any).error, code: (txResult as any).code });
      }

      if ((txResult as any).verifiedApproval) {
        await recordServerAuditLog({
          actorUid: adminUser.uid,
          actorEmail: adminUser.email,
          actorName: adminUser.userData?.fullName || adminUser.email,
          actorRole: adminUser.role,
          adminTier: adminUser.adminTier,
          targetType: 'closed_day_payment_override',
          targetId: receiptNo || targetId,
          studentId,
          action: 'CLOSED_DAY_PAYMENT_OVERRIDE_CONSUMED',
          category: 'fee_governance',
          afterState: (txResult as any).verifiedApproval,
          result: 'SUCCESS',
          reason: `Single-use Primary Admin approval token consumed for closed-day/backdated payment on ${canonicalDateYMD || dateBS}`,
          includeLedger: true
        });
      }

      return res.json({
        success: true,
        isClosedOrLocked: (txResult as any).isClosedOrLocked,
        requiresOverrideToken: (txResult as any).requiresOverrideToken,
        verifiedApproval: (txResult as any).verifiedApproval
      });
    } catch (err: any) {
      console.error('[FEE_PAYMENTS] verify-closed-day-override error:', err);
      return res.status(500).json({ error: 'Failed to verify closed-day payment override.' });
    }
  });

  // 3b. Immutable Append-Only Fee Structure Version Publisher (reads previous version inside tx + atomic live catalog update)
  app.post('/api/fees/structure-versions/publish', rateLimiter(30, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const body = req.body || {};
      const cleanYear = String(body.academicYear || '2083').replace(/[^0-9]/g, '') || '2083';
      const rawClasses = body.classes && typeof body.classes === 'object' ? body.classes : null;
      if (!rawClasses || Object.keys(rawClasses).length === 0) {
        return res.status(400).json({ error: 'Fee structure classes snapshot is required.' });
      }
      const feeStructureSettings = body.feeStructureSettings && typeof body.feeStructureSettings === 'object' && !Array.isArray(body.feeStructureSettings)
        ? body.feeStructureSettings
        : null;

      const sanitizeInt = (v: unknown) => {
        const n = Math.round(Number(v));
        return Number.isFinite(n) && n >= 0 ? n : 0;
      };

      const normalizedClasses: Record<string, Record<string, any>> = {};
      for (const [clsName, raw] of Object.entries<any>(rawClasses)) {
        const cleanCls = String(clsName || raw?.className || '').trim();
        if (!cleanCls) continue;
        const otherFees: Record<string, number> = {};
        if (raw?.otherFees && typeof raw.otherFees === 'object') {
          for (const [k, v] of Object.entries(raw.otherFees)) {
            otherFees[k] = sanitizeInt(v);
          }
        }
        normalizedClasses[cleanCls] = {
          className: cleanCls,
          tuitionFee: sanitizeInt(raw?.tuitionFee ?? raw?.monthlyTuition ?? raw?.tuition ?? 0),
          admissionFee: sanitizeInt(raw?.admissionFee ?? 0),
          annualFee: sanitizeInt(raw?.annualFee ?? 0),
          examFee: sanitizeInt(raw?.examFee ?? 0),
          computerFee: sanitizeInt(raw?.computerFee ?? 0),
          labFee: sanitizeInt(raw?.labFee ?? 0),
          libraryFee: sanitizeInt(raw?.libraryFee ?? 0),
          transportFee: sanitizeInt(raw?.transportFee ?? 0),
          otherFees
        };
      }

      const db = resolveServerDb();
      const seqRef = db.collection('document_sequences').doc(`FEE_STRUCT_VER_${cleanYear}`);

      // One-time pre-tx bootstrap scan ONLY if sequence counter does not exist yet
      const seqPreSnap = await seqRef.get();
      let bootstrapMaxVer = 0;
      if (!seqPreSnap.exists) {
        const existingSnap = await db.collection('fee_structure_versions').where('academicYear', '==', cleanYear).get();
        existingSnap.docs.forEach((d: any) => {
          const vNum = Number(d.data()?.versionNumber || 0);
          if (vNum > bootstrapMaxVer) bootstrapMaxVer = vNum;
        });
      }

      const approvalRequestId = String(body.approvalRequestId || body.requestId || '').trim();
      const approvalToken = String(body.approvalToken || '').trim();
      const reqRef = approvalRequestId ? db.collection('fee_approval_requests').doc(approvalRequestId) : null;
      const pinSecRef = db.collection('settings').doc('primary_approval_security');
      const policyRef = db.collection('settings').doc('fee_policy');

      const txRes = await db.runTransaction(async (tx) => {
        const [seqSnap, pinSnap, policySnap, reqSnap] = await Promise.all([
          tx.get(seqRef),
          tx.get(pinSecRef),
          tx.get(policyRef),
          reqRef ? tx.get(reqRef) : Promise.resolve(null)
        ]);
        const seqLast = seqSnap.exists ? Number(seqSnap.data()?.lastVersionNumber || 0) : 0;
        const prevVersionNum = Math.max(bootstrapMaxVer, seqLast);
        const prevVersionTag = prevVersionNum > 0 ? `${cleanYear}_v${prevVersionNum}` : null;
        const prevVersionRef = prevVersionTag ? db.collection('fee_structure_versions').doc(prevVersionTag) : null;
        const nextVersionNumber = prevVersionNum + 1;
        const versionTag = `${cleanYear}_v${nextVersionNumber}`;
        const versionRef = db.collection('fee_structure_versions').doc(versionTag);

        // Read previous version + target version inside tx before any writes
        const [prevSnap, existingTarget] = await Promise.all([
          prevVersionRef ? tx.get(prevVersionRef) : Promise.resolve(null),
          tx.get(versionRef)
        ]);
        if (existingTarget.exists) {
          return { ok: false, status: 409, error: `Version ${versionTag} already exists and is immutable.` };
        }

        const pinConfigured = Boolean(pinSnap.exists && pinSnap.data()?.hashHex && pinSnap.data()?.saltHex);
        const policyData = policySnap.exists ? (policySnap.data() || {}) : {};
        const requiresPrimaryGovernance =
          adminUser.adminTier !== 'primary' &&
          (pinConfigured || policyData.requirePrimaryApprovalForStructureUpdate === true || Boolean(approvalRequestId || approvalToken));

        let verifiedApprovalByName = '';
        if (requiresPrimaryGovernance) {
          if (!reqRef || !approvalToken) {
            return {
              ok: false,
              status: 403,
              code: 'PRIMARY_APPROVAL_REQUIRED',
              error: 'Only Primary Admin (or a Secondary Admin with a bound single-use Primary Admin FEE_STRUCTURE_UPDATE approval token) may publish a new fee structure version.'
            };
          }
          if (!reqSnap || !reqSnap.exists) {
            return { ok: false, status: 404, code: 'APPROVAL_NOT_FOUND', error: 'Primary Admin approval request not found.' };
          }
          const rec = reqSnap.data() as any;
          const opType = String(rec.operationType || '').trim().toUpperCase();
          if (!['FEE_STRUCTURE_UPDATE', 'FEE_STRUCTURE_CHANGE'].includes(opType)) {
            return {
              ok: false,
              status: 403,
              code: 'OPERATION_MISMATCH',
              error: `Approval token operationType "${rec.operationType}" cannot authorize a fee structure version publication.`
            };
          }
          const targetId = String(body.targetId || rec.targetId || cleanYear).trim();
          const studentId = String(body.studentId || rec.studentId || '').trim();
          const recAmount = Math.round(Number(rec.amount || 0));
          const expectedHash = computeServerApprovalPayloadHash({
            operationType: opType,
            studentId,
            amount: recAmount,
            targetId,
            extra: rec.extra && typeof rec.extra === 'object' ? rec.extra : {}
          });
          const check = validateBoundApprovalConsumption({
            record: rec,
            rawToken: approvalToken,
            operationType: opType,
            studentId,
            amount: recAmount,
            targetId,
            payloadHash: expectedHash,
            nowMs: Date.now()
          });
          if (!check.valid) {
            if (check.code === 'EXPIRED' && rec.status === 'APPROVED') {
              tx.set(reqRef, { status: 'EXPIRED', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
            }
            return { ok: false, status: 403, code: check.code, error: check.error || 'Primary Admin approval token rejected.' };
          }
          const nowMs = Date.now();
          tx.set(
            reqRef,
            {
              status: 'CONSUMED',
              consumedAtMs: nowMs,
              consumedAtIso: new Date(nowMs).toISOString(),
              consumedByUid: adminUser.uid,
              consumedByEmail: adminUser.email,
              updatedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );
          verifiedApprovalByName = String(rec.approvedByName || '');
        }

        const latestExistingDoc = prevSnap && prevSnap.exists ? ({ id: prevSnap.id, ...(prevSnap.data() || {}) } as Record<string, any>) : null;
        const prevClasses: Record<string, any> = latestExistingDoc?.classes || {};
        const numericFields = ['tuitionFee', 'admissionFee', 'annualFee', 'examFee', 'computerFee', 'labFee', 'libraryFee', 'transportFee'];
        const allKeys = Array.from(new Set([...Object.keys(prevClasses), ...Object.keys(normalizedClasses)])).sort();
        const diffSummary: Array<{ className: string; field: string; previousValue: number; newValue: number }> = [];
        for (const cls of allKeys) {
          const p = prevClasses[cls];
          const n = normalizedClasses[cls];
          for (const f of numericFields) {
            const pVal = sanitizeInt(p ? p[f] : 0);
            const nVal = sanitizeInt(n ? n[f] : 0);
            if (pVal !== nVal) {
              diffSummary.push({ className: cls, field: f, previousValue: pVal, newValue: nVal });
            }
          }
        }

        const nowIso = new Date().toISOString();
        const versionRecord = {
          id: versionTag,
          academicYear: cleanYear,
          versionNumber: nextVersionNumber,
          versionTag,
          previousVersionId: prevVersionTag,
          supersededBy: null,
          effectiveFromBS: String(body.effectiveFromBS || '').trim(),
          effectiveFromIso: nowIso,
          status: 'ACTIVE',
          classes: normalizedClasses,
          diffSummary,
          changeReason: String(body.changeReason || 'Fee structure updated').trim().slice(0, 400),
          approvedByName: String(verifiedApprovalByName || body.approvedByName || adminUser.userData?.fullName || adminUser.email || 'Administrator').trim(),
          approvedByEmail: String(adminUser.email || ''),
          approvedByUid: adminUser.uid,
          approvalRequestId,
          createdAtIso: nowIso
        };

        // Append-only write: NEVER mutate previous fee_structure_versions documents
        tx.set(versionRef, {
          ...versionRecord,
          createdAt: FieldValue.serverTimestamp()
        });
        tx.set(seqRef, {
          academicYear: cleanYear,
          lastVersionNumber: nextVersionNumber,
          lastVersionTag: versionTag,
          updatedAtIso: nowIso,
          updatedAt: FieldValue.serverTimestamp()
        }, { merge: true });

        // Atomically sync live settings/fee_structure catalog in the SAME transaction when provided
        if (feeStructureSettings) {
          const liveRef = db.collection('settings').doc('fee_structure');
          tx.set(liveRef, {
            ...feeStructureSettings,
            activeVersionTag: versionTag,
            updatedAtIso: nowIso,
            updatedAt: FieldValue.serverTimestamp(),
            updatedByUid: adminUser.uid
          });
        }

        return { ok: true, status: 201, version: versionRecord, prevTag: prevVersionTag || 'NONE' };
      });

      if (!txRes.ok) {
        return res.status(txRes.status).json({ error: (txRes as any).error, code: (txRes as any).code });
      }

      const published = (txRes as any).version;
      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'fee_structure_version',
        targetId: published.id,
        academicYear: cleanYear,
        action: 'FEE_STRUCTURE_VERSION_PUBLISHED',
        category: 'fee_structure',
        previousValue: (txRes as any).prevTag,
        newValue: published.versionTag,
        afterState: { versionTag: published.versionTag, diffCount: published.diffSummary.length, syncedLiveCatalog: Boolean(feeStructureSettings) },
        result: 'SUCCESS',
        reason: published.changeReason,
        includeLedger: true
      });

      return res.status(201).json({ success: true, version: published });
    } catch (err: any) {
      console.error('[FEE_STRUCTURE_VERSION] publish error:', err);
      return res.status(500).json({ error: 'Failed to publish immutable fee structure version.' });
    }
  });

  // 3c. Server-Enforced Scholarship / Concession & Discount Application (FIX-06: configurable threshold + bound Primary Admin token)
  app.post('/api/fees/concessions/apply', rateLimiter(40, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const body = req.body || {};
      const studentUid = String(body.studentUid || '').trim();
      const scholarshipStatus = String(body.scholarshipStatus || 'Not Provided').trim();
      const rawScholarshipAmount = scholarshipStatus === 'Provided' ? Math.max(0, Math.round(Number(body.scholarshipAmount || 0))) : 0;
      const scholarshipReason = String(body.scholarshipReason || '').trim().slice(0, 300);
      const scholarshipStartMonth = String(body.scholarshipStartMonth || '').trim().slice(0, 40);
      const scholarshipEndMonth = String(body.scholarshipEndMonth || '').trim().slice(0, 40);
      const rawDiscount = body.discount && typeof body.discount === 'object' && !Array.isArray(body.discount)
        ? body.discount
        : null;
      const approvalRequestId = String(body.approvalRequestId || '').trim();
      const approvalToken = String(body.approvalToken || '').trim();

      if (!studentUid || !/^[a-zA-Z0-9_-]{3,128}$/.test(studentUid)) {
        return res.status(400).json({ error: 'Valid studentUid is required.' });
      }
      if (!['Provided', 'Not Provided'].includes(scholarshipStatus)) {
        return res.status(400).json({ error: 'Invalid scholarshipStatus.' });
      }
      if (rawDiscount) {
        const dVal = Number(rawDiscount.value);
        const dValueType = String(rawDiscount.valueType || '');
        if (!Number.isFinite(dVal) || dVal < 0 || (dValueType === 'Percentage' && dVal > 100)) {
          return res.status(400).json({ error: 'Invalid discount value.' });
        }
      }

      const db = resolveServerDb();
      const policySnap = await db.collection('settings').doc('fee_policy').get();
      const policy = { ...DEFAULT_SERVER_FEE_POLICY, ...(policySnap.exists ? policySnap.data() : {}) };
      const threshold = Math.max(0, Math.round(Number(policy.concessionApprovalThreshold ?? 500)));

      const userRef = db.collection('users').doc(studentUid);
      const reqRef = approvalRequestId ? db.collection('fee_approval_requests').doc(approvalRequestId) : null;

      const txOutcome = await db.runTransaction(async (tx) => {
        const [userSnap, reqSnap] = await Promise.all([
          tx.get(userRef),
          reqRef ? tx.get(reqRef) : Promise.resolve(null)
        ]);
        if (!userSnap.exists) {
          return { ok: false, status: 404, error: 'Student account not found.' };
        }
        const userData = userSnap.data() || {};
        if (String(userData.role || '').toLowerCase() !== 'student') {
          return { ok: false, status: 400, error: 'Concessions can only be applied to student accounts.' };
        }

        let discountEffectiveNPR = 0;
        let normalizedDiscount: Record<string, any> | null = null;
        if (rawDiscount) {
          const dType = String(rawDiscount.type || 'Custom').trim().slice(0, 80);
          const dValueType = String(rawDiscount.valueType || 'Fixed').trim();
          const dValue = Math.round(Number(rawDiscount.value || 0));
          const studentBaseTuition = Math.round(Number(userData.monthlyFee || 0));
          discountEffectiveNPR = dValueType === 'Percentage'
            ? (studentBaseTuition > 0 ? Math.round((studentBaseTuition * dValue) / 100) : rawScholarshipAmount)
            : dValue;
          normalizedDiscount = {
            type: dType,
            valueType: dValueType,
            value: dValue,
            effectiveNPR: discountEffectiveNPR,
            updatedAt: new Date().toISOString()
          };
        }

        const effectiveAmount = Math.max(rawScholarshipAmount, discountEffectiveNPR);
        const effectiveStatus = (scholarshipStatus === 'Provided' || effectiveAmount > 0) ? 'Provided' : 'Not Provided';
        const requiresPrimaryApproval = effectiveStatus === 'Provided' && effectiveAmount > threshold;

        let verifiedApproval: any = null;
        if (requiresPrimaryApproval) {
          if (!reqRef || !reqSnap || !approvalToken) {
            return {
              ok: false,
              status: 403,
              code: 'PRIMARY_APPROVAL_REQUIRED',
              error: `Concession of NPR ${effectiveAmount.toLocaleString()} exceeds threshold (NPR ${threshold.toLocaleString()}). A bound Primary Admin approval token is required.`
            };
          }
          if (!reqSnap.exists) {
            return { ok: false, status: 404, code: 'APPROVAL_NOT_FOUND', error: 'Primary Admin approval request not found.' };
          }
          const rec = reqSnap.data() as any;
          const expectedHash = computeServerApprovalPayloadHash({
            operationType: 'CONCESSION_ABOVE_THRESHOLD',
            studentId: studentUid,
            amount: effectiveAmount,
            targetId: studentUid,
            extra: {}
          });
          const check = validateBoundApprovalConsumption({
            record: rec,
            rawToken: approvalToken,
            operationType: 'CONCESSION_ABOVE_THRESHOLD',
            studentId: studentUid,
            amount: effectiveAmount,
            targetId: studentUid,
            payloadHash: expectedHash,
            nowMs: Date.now()
          });
          if (!check.valid) {
            if (check.code === 'EXPIRED' && rec.status === 'APPROVED') {
              tx.set(reqRef, { status: 'EXPIRED', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
            }
            return { ok: false, status: 403, code: check.code, error: check.error || 'Primary Admin approval token rejected.' };
          }

          const nowMs = Date.now();
          const nowIso = new Date(nowMs).toISOString();
          tx.set(reqRef, {
            status: 'EXECUTED',
            consumedAtMs: nowMs,
            consumedAtIso: nowIso,
            consumedByUid: adminUser.uid,
            consumedByEmail: adminUser.email,
            updatedAt: FieldValue.serverTimestamp()
          }, { merge: true });

          verifiedApproval = {
            requestId: approvalRequestId,
            approvedByUid: rec.approvedByUid,
            approvedByName: rec.approvedByName,
            consumedAtIso: nowIso
          };
        }

        const updateFields: Record<string, any> = {
          scholarshipStatus: effectiveStatus,
          scholarshipAmount: effectiveAmount,
          tuitionScholarshipNPR: effectiveAmount,
          scholarshipDescription: effectiveStatus === 'Provided' ? scholarshipReason : '',
          scholarshipReason: effectiveStatus === 'Provided' ? scholarshipReason : '',
          scholarshipStartMonth: effectiveStatus === 'Provided' ? scholarshipStartMonth : '',
          scholarshipEndMonth: effectiveStatus === 'Provided' ? scholarshipEndMonth : '',
          scholarshipUpdatedAtIso: new Date().toISOString(),
          scholarshipUpdatedByUid: adminUser.uid,
          updatedAt: FieldValue.serverTimestamp()
        };
        if (normalizedDiscount) {
          updateFields.discount = normalizedDiscount;
        }
        if (verifiedApproval) {
          updateFields.scholarshipApprovalRequestId = verifiedApproval.requestId;
          updateFields.scholarshipApprovedByUid = verifiedApproval.approvedByUid;
        }
        tx.set(userRef, updateFields, { merge: true });

        return {
          ok: true,
          status: 200,
          studentName: String(userData.fullName || userData.name || 'Student'),
          previousAmount: Math.round(Number(userData.scholarshipAmount || 0)),
          previousStatus: String(userData.scholarshipStatus || 'Not Provided'),
          effectiveStatus,
          effectiveAmount,
          requiresPrimaryApproval,
          verifiedApproval
        };
      });

      if (!txOutcome.ok) {
        return res.status(txOutcome.status).json({ error: (txOutcome as any).error, code: (txOutcome as any).code });
      }

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'student_concession',
        targetUid: studentUid,
        targetId: studentUid,
        studentUid,
        studentName: (txOutcome as any).studentName,
        action: (txOutcome as any).requiresPrimaryApproval ? 'CONCESSION_ABOVE_THRESHOLD_APPLIED' : 'CONCESSION_APPLIED',
        category: 'fee_governance',
        previousValue: `${(txOutcome as any).previousStatus} (NPR ${(txOutcome as any).previousAmount})`,
        newValue: `${(txOutcome as any).effectiveStatus} (NPR ${(txOutcome as any).effectiveAmount})`,
        afterState: {
          scholarshipStatus: (txOutcome as any).effectiveStatus,
          scholarshipAmount: (txOutcome as any).effectiveAmount,
          threshold,
          verifiedApproval: (txOutcome as any).verifiedApproval
        },
        result: 'SUCCESS',
        reason: scholarshipReason || 'Student scholarship / concession updated',
        includeLedger: true
      });

      return res.json({
        success: true,
        studentUid,
        scholarshipStatus: (txOutcome as any).effectiveStatus,
        scholarshipAmount: (txOutcome as any).effectiveAmount,
        requiresPrimaryApproval: (txOutcome as any).requiresPrimaryApproval,
        verifiedApproval: (txOutcome as any).verifiedApproval
      });
    } catch (err: any) {
      console.error('[FEE_CONCESSION] apply error:', err);
      return res.status(500).json({ error: 'Failed to apply student scholarship/concession.' });
    }
  });

  // 3d. Server-Enforced Payment Refund Execution (authoritative server amount binding + pool-bounded multi-bill allocation)
  app.post('/api/fees/refunds/execute', rateLimiter(30, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const body = req.body || {};
      const transactionId = String(body.transactionId || '').trim();
      const approvalRequestId = String(body.approvalRequestId || '').trim();
      const approvalToken = String(body.approvalToken || '').trim();
      const reason = String(body.reason || '').trim().slice(0, 400);

      if (!transactionId || !approvalRequestId || !approvalToken) {
        return res.status(400).json({
          code: 'PRIMARY_APPROVAL_REQUIRED',
          error: 'transactionId, approvalRequestId, and Primary Admin approvalToken are strictly required for refunds.'
        });
      }

      const hasClientAmount = body.amount !== undefined && body.amount !== null && String(body.amount).trim() !== '';
      const clientAmount = hasClientAmount ? Math.round(Number(body.amount)) : null;
      if (hasClientAmount && (!Number.isFinite(Number(body.amount)) || Number(clientAmount) < 0)) {
        return res.status(400).json({ code: 'INVALID_AMOUNT', error: 'Invalid refund amount.' });
      }

      const db = resolveServerDb();
      const targetTxSnap = await db.collection('transactions').doc(transactionId).get();
      if (!targetTxSnap.exists) {
        return res.status(404).json({ error: `Transaction ${transactionId} not found.` });
      }
      const targetTx = targetTxSnap.data() || {};
      if (String(targetTx.status || '').toUpperCase() === 'REFUNDED') {
        return res.status(409).json({ code: 'ALREADY_REFUNDED', error: `Transaction ${transactionId} is already REFUNDED.` });
      }
      if (['CANCELLED', 'VOID', 'VOIDED'].includes(String(targetTx.status || '').toUpperCase())) {
        return res.status(409).json({ code: 'ALREADY_CANCELLED', error: `Transaction ${transactionId} is already ${targetTx.status}.` });
      }

      const paymentGroupId = String(targetTx.paymentGroupId || body.paymentGroupId || '').trim();
      const receiptNo = String(targetTx.receipt || targetTx.receiptNo || '').trim();

      const txIdsSet = new Set<string>([transactionId]);
      if (paymentGroupId) {
        const gSnap = await db.collection('transactions').where('paymentGroupId', '==', paymentGroupId).get();
        gSnap.docs.forEach((d: any) => txIdsSet.add(d.id));
      } else if (receiptNo) {
        const rSnap = await db.collection('transactions').where('receipt', '==', receiptNo).get();
        rSnap.docs.forEach((d: any) => txIdsSet.add(d.id));
      }
      const allTxIds = Array.from(txIdsSet).sort();

      const feeIdsSet = new Set<string>();
      const remitIdsSet = new Set<string>();
      const advCreatedIdsSet = new Set<string>();
      const advConsumedMap = new Map<string, number>();

      for (const tid of allTxIds) {
        const [fSnap, rByTxSnap, aSnap] = await Promise.all([
          db.collection('studentFees').where('transactionId', '==', tid).get(),
          db.collection('remitBills').where('transactionId', '==', tid).get(),
          db.collection('student_advances').where('sourceTransactionId', '==', tid).get()
        ]);
        fSnap.docs.forEach((d: any) => feeIdsSet.add(d.id));
        rByTxSnap.docs.forEach((d: any) => remitIdsSet.add(d.id));
        aSnap.docs.forEach((d: any) => advCreatedIdsSet.add(d.id));
      }
      if (paymentGroupId) {
        const [agSnap, rbGroupSnap] = await Promise.all([
          db.collection('student_advances').where('paymentGroupId', '==', paymentGroupId).get(),
          db.collection('remitBills').where('paymentGroupId', '==', paymentGroupId).get()
        ]);
        agSnap.docs.forEach((d: any) => advCreatedIdsSet.add(d.id));
        rbGroupSnap.docs.forEach((d: any) => remitIdsSet.add(d.id));
      }

      const preTxDocs = await Promise.all(allTxIds.map((id) => db.collection('transactions').doc(id).get()));
      let primaryStudentId = String(targetTx.studentId || '');

      for (const d of preTxDocs) {
        if (!d.exists) continue;
        const txData = d.data() || {};
        if (!primaryStudentId && txData.studentId) primaryStudentId = String(txData.studentId);
        if (txData.remitBillId) remitIdsSet.add(String(txData.remitBillId));
        if (txData.billId) remitIdsSet.add(String(txData.billId));
        if (Array.isArray(txData.billAllocations)) {
          txData.billAllocations.forEach((al: any) => {
            if (al?.remitBillId || al?.billId) remitIdsSet.add(String(al.remitBillId || al.billId));
          });
        }
        if (Array.isArray(txData.allocations)) {
          txData.allocations.forEach((al: any) => {
            if (al?.feeId) feeIdsSet.add(String(al.feeId));
            if (al?.remitBillId || al?.billId) remitIdsSet.add(String(al.remitBillId || al.billId));
          });
        }
        if (Array.isArray(txData.consumedAdvances)) {
          txData.consumedAdvances.forEach((ca: any) => {
            const aid = String(ca?.advanceId || ca?.id || '');
            const amt = Math.round(Number(ca?.amount || ca?.consumedAmount || 0));
            if (aid && amt > 0) advConsumedMap.set(aid, (advConsumedMap.get(aid) || 0) + amt);
          });
        } else if (txData.consumedAdvanceId && Number(txData.advanceConsumed || txData.existingAdvanceConsumed || 0) > 0) {
          const aid = String(txData.consumedAdvanceId);
          const amt = Math.round(Number(txData.advanceConsumed || txData.existingAdvanceConsumed || 0));
          advConsumedMap.set(aid, (advConsumedMap.get(aid) || 0) + amt);
        }
      }
      if (receiptNo) {
        const rbSnap = await db.collection('remitBills').where('transactionId', '==', receiptNo).get();
        rbSnap.docs.forEach((d: any) => remitIdsSet.add(d.id));
      }

      const reqRef = db.collection('fee_approval_requests').doc(approvalRequestId);
      const refundRecordRef = db.collection('refund_records').doc();
      const cashExpenseRef = db.collection('cash_ledger').doc();
      const explicitRefundDateBS = String(body.dateBS || '').trim();
      const txOriginalDateBS = String(targetTx.dateBS || targetTx.date || '').trim();
      const refundClosingCandidateIds = Array.from(
        new Set(
          [
            canonicalizeServerBSDateYMD(explicitRefundDateBS),
            explicitRefundDateBS,
            canonicalizeServerBSDateYMD(txOriginalDateBS),
            txOriginalDateBS
          ].filter(Boolean)
        )
      );

      const txOutcome = await db.runTransaction(async (tx: any) => {
        // READ PHASE FIRST (all documents read inside transaction before any mutation)
        const [reqSnap, txSnaps, feeSnaps, remitSnaps, advCreatedSnaps, advConsumedSnaps, refundClosingSnaps] = await Promise.all([
          tx.get(reqRef),
          Promise.all(allTxIds.map((id) => tx.get(db.collection('transactions').doc(id)))),
          Promise.all(Array.from(feeIdsSet).sort().map((id) => tx.get(db.collection('studentFees').doc(id)))),
          Promise.all(Array.from(remitIdsSet).sort().map((id) => tx.get(db.collection('remitBills').doc(id)))),
          Promise.all(Array.from(advCreatedIdsSet).sort().map((id) => tx.get(db.collection('student_advances').doc(id)))),
          Promise.all(Array.from(advConsumedMap.keys()).sort().map((id) => tx.get(db.collection('student_advances').doc(id)))),
          Promise.all(refundClosingCandidateIds.map((cid) => tx.get(db.collection('daily_cash_closings').doc(cid))))
        ]);

        const studentRef = primaryStudentId ? db.collection('users').doc(primaryStudentId) : null;
        const studentSnap = studentRef ? await tx.get(studentRef) : null;

        if (!reqSnap.exists) {
          return { ok: false, status: 404, code: 'APPROVAL_NOT_FOUND', error: 'Approval request not found.' };
        }

        const closingSnapById = new Map<string, any>();
        refundClosingSnaps.forEach((cs: any, idx: number) => {
          closingSnapById.set(refundClosingCandidateIds[idx], cs);
        });
        const isCandidateDateClosed = (rawDt: string) => {
          if (!rawDt) return false;
          const canDt = canonicalizeServerBSDateYMD(rawDt);
          const s1 = closingSnapById.get(canDt);
          const s2 = closingSnapById.get(rawDt);
          return (s1?.exists && isServerDailyClosingLocked(s1.data())) || (s2?.exists && isServerDailyClosingLocked(s2.data()));
        };

        if (explicitRefundDateBS && isCandidateDateClosed(explicitRefundDateBS) && body.allowClosedDayPost !== true) {
          return {
            ok: false,
            status: 403,
            code: 'DAILY_CASH_CLOSED',
            error: `Daily cash register for ${explicitRefundDateBS} (${canonicalizeServerBSDateYMD(explicitRefundDateBS)}) is CLOSED/LOCKED. Refund cash outflows cannot be backdated onto a closed financial day.`
          };
        }

        // Compute authoritative totalRefundCash inside the transaction from live Firestore tx records
        let totalRefundCash = 0;
        const liveTxRecords: any[] = [];
        for (const s of txSnaps) {
          if (!s.exists) continue;
          const d = s.data() || {};
          const st = String(d.status || '').toUpperCase();
          if (st === 'REFUNDED') {
            return { ok: false, status: 409, code: 'ALREADY_REFUNDED', error: `Transaction ${s.id} was already refunded.` };
          }
          if (['CANCELLED', 'VOID', 'VOIDED'].includes(st)) {
            return { ok: false, status: 409, code: 'ALREADY_CANCELLED', error: `Transaction ${s.id} is already ${st}.` };
          }
          totalRefundCash += computeTransactionNetCash(d);
          liveTxRecords.push({ id: s.id, ...d });
        }

        if (liveTxRecords.length === 0) {
          return { ok: false, status: 404, error: `Transaction ${transactionId} not found.` };
        }

        // Never trust a mismatched client-provided amount
        if (hasClientAmount && clientAmount !== totalRefundCash) {
          return {
            ok: false,
            status: 403,
            code: 'AMOUNT_MISMATCH',
            error: `Client refund amount (NPR ${clientAmount}) does not match authoritative Firestore total (NPR ${totalRefundCash}).`
          };
        }

        const rec = reqSnap.data() as any;
        if (Math.round(Number(rec.amount || 0)) !== totalRefundCash) {
          return {
            ok: false,
            status: 403,
            code: 'AMOUNT_MISMATCH',
            error: `Primary Admin approval amount (NPR ${Math.round(Number(rec.amount || 0))}) does not match exact authoritative refund total (NPR ${totalRefundCash}).`
          };
        }

        const expectedHash = computeServerApprovalPayloadHash({
          operationType: 'PAYMENT_REFUND',
          studentId: primaryStudentId,
          amount: totalRefundCash,
          targetId: transactionId,
          extra: {}
        });
        const check = validateBoundApprovalConsumption({
          record: rec,
          rawToken: approvalToken,
          operationType: 'PAYMENT_REFUND',
          studentId: primaryStudentId,
          amount: totalRefundCash,
          targetId: transactionId,
          payloadHash: expectedHash,
          nowMs: Date.now()
        });
        if (!check.valid) {
          if (check.code === 'EXPIRED' && rec.status === 'APPROVED') {
            tx.set(reqRef, { status: 'EXPIRED', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
          }
          return { ok: false, status: 403, code: check.code, error: check.error || 'Primary Admin approval token rejected.' };
        }

        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();

        // 1. Consume single-use Primary Admin approval token atomically
        tx.set(reqRef, {
          status: 'EXECUTED',
          consumedAtMs: nowMs,
          consumedAtIso: nowIso,
          consumedByUid: adminUser.uid,
          consumedByEmail: adminUser.email,
          updatedAt: FieldValue.serverTimestamp()
        }, { merge: true });

        // 2. Mark transactions REFUNDED
        for (const s of txSnaps) {
          if (!s.exists) continue;
          const d = s.data() || {};
          tx.set(s.ref, {
            status: 'REFUNDED',
            refundedAmount: computeTransactionNetCash(d),
            refundRecordId: refundRecordRef.id,
            refundReason: reason || rec.reason || 'Approved administrative refund',
            refundedAtIso: nowIso,
            refundedByUid: adminUser.uid,
            refundApprovalRequestId: approvalRequestId,
            updatedAt: FieldValue.serverTimestamp()
          }, { merge: true });
        }

        // 3. Pool-bounded Multi-Fee reversal
        const feePlan = computeMultiFeeReversals({
          transactions: liveTxRecords,
          fees: feeSnaps.filter((fs: any) => fs.exists).map((fs: any) => ({ id: fs.id, ...(fs.data() || {}) }))
        });
        let feesRestoredCount = 0;
        const feeSnapMap = new Map<string, any>();
        feeSnaps.forEach((fs: any) => { if (fs.exists) feeSnapMap.set(fs.id, fs); });
        for (const fAlloc of feePlan.allocations) {
          if (fAlloc.reversedAmount <= 0) continue;
          const fs = feeSnapMap.get(fAlloc.feeId);
          if (!fs) continue;
          const updateFeePayload: Record<string, any> = {
            paidAmount: fAlloc.nextPaid,
            dueAmount: fAlloc.nextDue,
            status: fAlloc.nextStatus,
            refundedAtIso: nowIso,
            updatedAt: FieldValue.serverTimestamp()
          };
          if (fAlloc.nextPaid === 0) {
            updateFeePayload.transactionId = FieldValue.delete();
            updateFeePayload.receiptNo = FieldValue.delete();
          }
          tx.set(fs.ref, updateFeePayload, { merge: true });
          feesRestoredCount++;
        }

        // 4. Pool-bounded Multi-Bill reversal (never reverses more than a bill's eligible allocation / pool)
        const billPlan = computeMultiBillReversals({
          transactions: liveTxRecords,
          bills: remitSnaps.filter((rs: any) => rs.exists).map((rs: any) => ({ id: rs.id, ...(rs.data() || {}) })),
          reversalStatus: 'REFUNDED'
        });
        let billsRestoredCount = 0;
        const remitSnapMap = new Map<string, any>();
        remitSnaps.forEach((rs: any) => { if (rs.exists) remitSnapMap.set(rs.id, rs); });
        for (const bAlloc of billPlan.allocations) {
          if (bAlloc.reversedAmount <= 0) continue;
          const rs = remitSnapMap.get(bAlloc.billId);
          if (!rs) continue;
          const updateBillPayload: Record<string, any> = {
            paidAmount: bAlloc.nextPaid,
            dueAmount: bAlloc.nextDue,
            status: bAlloc.nextStatus,
            lastRefundRecordId: refundRecordRef.id,
            lastReversalAtIso: nowIso,
            updatedAt: FieldValue.serverTimestamp()
          };
          if (bAlloc.updatedPaymentAllocations !== undefined) {
            updateBillPayload.paymentAllocations = bAlloc.updatedPaymentAllocations;
          }
          if (bAlloc.nextPaid === 0) {
            updateBillPayload.transactionId = FieldValue.delete();
            updateBillPayload.paidAt = FieldValue.delete();
          }
          tx.set(rs.ref, updateBillPayload, { merge: true });
          billsRestoredCount++;
        }

        // 5. Reverse created advances & restore consumed advances
        let advancesCancelledAmount = 0;
        for (const ac of advCreatedSnaps) {
          if (!ac.exists) continue;
          const ad = ac.data() || {};
          if (String(ad.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') continue;
          const rem = Math.round(Number(ad.remainingAmount ?? ad.remainingCredit ?? ad.amount ?? 0));
          advancesCancelledAmount += Math.max(0, rem);
          tx.set(ac.ref, {
            status: 'REFUNDED',
            remainingAmount: 0,
            remainingCredit: 0,
            refundRecordId: refundRecordRef.id,
            updatedAt: FieldValue.serverTimestamp()
          }, { merge: true });
        }

        let advancesRestoredAmount = 0;
        for (const ac of advConsumedSnaps) {
          if (!ac.exists) continue;
          const ad = ac.data() || {};
          const restoreAmt = advConsumedMap.get(ac.id) || 0;
          const origAmt = Math.round(Number(ad.originalAmount ?? ad.amount ?? restoreAmt));
          const prevRem = Math.round(Number(ad.remainingAmount ?? ad.remainingCredit ?? 0));
          const nextRem = Math.min(origAmt, prevRem + restoreAmt);
          advancesRestoredAmount += Math.max(0, nextRem - prevRem);
          tx.set(ac.ref, {
            status: nextRem > 0 ? 'ACTIVE' : 'CONSUMED',
            remainingAmount: nextRem,
            remainingCredit: nextRem,
            updatedAt: FieldValue.serverTimestamp()
          }, { merge: true });
        }

        if (studentRef && studentSnap?.exists && (advancesCancelledAmount > 0 || advancesRestoredAmount > 0)) {
          const prevBal = Math.round(Number(studentSnap.data()?.advanceBalance || 0));
          const nextBal = Math.max(0, prevBal - advancesCancelledAmount + advancesRestoredAmount);
          tx.set(studentRef, { advanceBalance: nextBal, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        }

        const cleanBillAllocations = billPlan.allocations
          .filter((b) => b.reversedAmount > 0)
          .map(({ updatedPaymentAllocations: _pa, ...rest }) => rest);
        const cleanFeeAllocations = feePlan.allocations.filter((f) => f.reversedAmount > 0);

        // 6. Create immutable refund_records + cash_ledger outflow (never silently post onto a closed historical BS day)
        const dateBS = explicitRefundDateBS
          ? explicitRefundDateBS
          : (isCandidateDateClosed(txOriginalDateBS) ? (formatBSDate(new Date()) || txOriginalDateBS) : txOriginalDateBS);
        tx.set(refundRecordRef, {
          id: refundRecordRef.id,
          transactionId,
          refundedTransactionIds: allTxIds,
          paymentGroupId: paymentGroupId || `PAY_${transactionId}`,
          receiptNo,
          studentId: primaryStudentId,
          studentName: String(targetTx.studentName || ''),
          academicYear: String(targetTx.academicYear || ''),
          refundAmount: totalRefundCash,
          totalBillsReversed: billPlan.totalBillsReversed,
          totalFeesReversed: feePlan.totalFeesReversed,
          billAllocations: cleanBillAllocations,
          feeAllocations: cleanFeeAllocations,
          paymentMethod: 'Cash',
          reason: reason || rec.reason || 'Approved administrative refund',
          approvalRequestId,
          approvedByUid: rec.approvedByUid,
          approvedByName: rec.approvedByName,
          processedByUid: adminUser.uid,
          processedByName: adminUser.userData?.fullName || adminUser.email,
          dateBS,
          createdAtIso: nowIso,
          createdAt: FieldValue.serverTimestamp()
        });

        let cashLedgerExpenseId: string | null = null;
        if (totalRefundCash > 0) {
          cashLedgerExpenseId = cashExpenseRef.id;
          tx.set(cashExpenseRef, {
            id: cashExpenseRef.id,
            type: 'Expense',
            direction: 'OUTFLOW',
            category: 'Fee Refund',
            amount: totalRefundCash,
            paymentMethod: 'Cash',
            studentId: primaryStudentId,
            studentName: String(targetTx.studentName || ''),
            transactionId,
            refundRecordId: refundRecordRef.id,
            receiptNo,
            dateBS,
            date: dateBS,
            remarks: `Cash Refund (${receiptNo || transactionId}): ${reason || rec.reason || 'Approved refund'}`,
            recordedByUid: adminUser.uid,
            recordedByName: adminUser.userData?.fullName || adminUser.email,
            createdAtIso: nowIso,
            createdAt: FieldValue.serverTimestamp()
          });
        }

        return {
          ok: true,
          status: 200,
          result: {
            success: true,
            paymentGroupId: paymentGroupId || `PAY_${transactionId}`,
            refundedTransactionIds: allTxIds,
            refundRecordId: refundRecordRef.id,
            cashLedgerExpenseId,
            totalRefundAmount: totalRefundCash,
            totalBillsReversed: billPlan.totalBillsReversed,
            totalFeesReversed: feePlan.totalFeesReversed,
            billAllocations: cleanBillAllocations,
            feeAllocations: cleanFeeAllocations,
            billsRestoredCount,
            feesRestoredCount,
            advancesCancelledAmount,
            advancesRestoredAmount,
            approvedByName: rec.approvedByName
          }
        };
      });

      if (!txOutcome.ok) {
        return res.status(txOutcome.status).json({ error: (txOutcome as any).error, code: (txOutcome as any).code });
      }

      const rData = (txOutcome as any).result;
      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'payment_refund',
        targetId: rData.refundRecordId,
        studentUid: primaryStudentId,
        studentId: primaryStudentId,
        studentName: String(targetTx.studentName || ''),
        academicYear: String(targetTx.academicYear || ''),
        action: 'PAYMENT_REFUND_EXECUTED',
        category: 'fee_refund',
        newValue: `Refunded NPR ${rData.totalRefundAmount} (${receiptNo || transactionId}) across ${rData.billsRestoredCount} bill(s)`,
        afterState: rData,
        result: 'SUCCESS',
        reason: reason || 'Server-verified Primary Admin approved refund',
        includeLedger: true
      });

      return res.json(rData);
    } catch (err: any) {
      console.error('[FEE_REFUND] execute error:', err);
      return res.status(500).json({ error: 'Failed to execute payment refund.' });
    }
  });

  // 3e. Server-Enforced Payment Cancellation / Undo (checks server undoWindowHours + binds exact authoritative group total + pool-bounded allocation)
  app.post('/api/fees/cancellations/execute', rateLimiter(30, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const body = req.body || {};
      const transactionId = String(body.transactionId || '').trim();
      const approvalRequestId = String(body.approvalRequestId || '').trim();
      const approvalToken = String(body.approvalToken || '').trim();
      const reason = String(body.reason || '').trim().slice(0, 400);

      if (!transactionId) {
        return res.status(400).json({ error: 'transactionId is required.' });
      }

      const hasClientAmount = body.amount !== undefined && body.amount !== null && String(body.amount).trim() !== '';
      const clientAmount = hasClientAmount ? Math.round(Number(body.amount)) : null;
      if (hasClientAmount && (!Number.isFinite(Number(body.amount)) || Number(clientAmount) < 0)) {
        return res.status(400).json({ code: 'INVALID_AMOUNT', error: 'Invalid cancellation amount.' });
      }

      const db = resolveServerDb();
      const [targetTxSnap, policySnap] = await Promise.all([
        db.collection('transactions').doc(transactionId).get(),
        db.collection('settings').doc('fee_policy').get()
      ]);

      if (!targetTxSnap.exists) {
        return res.status(404).json({ error: `Transaction ${transactionId} not found.` });
      }
      const targetTx = targetTxSnap.data() || {};
      if (['CANCELLED', 'REFUNDED', 'VOID', 'VOIDED'].includes(String(targetTx.status || '').toUpperCase())) {
        return res.status(409).json({ code: 'ALREADY_CANCELLED', error: `Transaction ${transactionId} is already ${targetTx.status}.` });
      }

      const policy = { ...DEFAULT_SERVER_FEE_POLICY, ...(policySnap.exists ? policySnap.data() : {}) };
      const undoWindowHours = Math.max(1, Math.round(Number(policy.undoWindowHours ?? 3)));

      // Determine whether transaction is outside the same-day undo window
      let createdMs = 0;
      if (targetTx.createdAtIso) createdMs = Date.parse(String(targetTx.createdAtIso));
      else if (targetTx.timestamp?._seconds) createdMs = targetTx.timestamp._seconds * 1000;
      else if (targetTx.timestamp?.seconds) createdMs = targetTx.timestamp.seconds * 1000;
      else if (targetTx.createdAt?._seconds) createdMs = targetTx.createdAt._seconds * 1000;
      else if (targetTx.createdAt?.seconds) createdMs = targetTx.createdAt.seconds * 1000;

      const ageHours = createdMs > 0 ? (Date.now() - createdMs) / (1000 * 60 * 60) : 9999;
      const isOutOfWindow = ageHours > undoWindowHours;

      // Closed-date check: if the transaction's BS date is closed in daily_cash_closings, Secondary Admin requires Primary Admin approval
      const rawTxDateBS = String(targetTx.dateBS || targetTx.date || '').trim();
      const canonicalTxYMD = (() => {
        const ymd = rawTxDateBS.replace(/\//g, '-').match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:\b|$)/);
        if (ymd) return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
        const mMap: Record<string, string> = {
          baisakh: '01', baishakh: '01', jestha: '02', jeth: '02', ashadh: '03', ashad: '03', asar: '03',
          shrawan: '04', shravan: '04', saun: '04', bhadra: '05', bhadau: '05', ashwin: '06', asoj: '06',
          ashuj: '06', kartik: '07', mangsir: '08', manghsir: '08', poush: '09', paush: '09', pus: '09',
          magh: '10', falgun: '11', phalgun: '11', phagun: '11', chaitra: '12', chait: '12'
        };
        const dmy = rawTxDateBS.replace(/\s*B\.?S\.?$/i, '').trim().match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
        if (dmy && mMap[dmy[2].toLowerCase()]) return `${dmy[3]}-${mMap[dmy[2].toLowerCase()]}-${dmy[1].padStart(2, '0')}`;
        return rawTxDateBS;
      })();
      let isClosedDate = false;
      const closingDocCandidates = Array.from(new Set([canonicalTxYMD, rawTxDateBS].filter(Boolean)));
      for (const cid of closingDocCandidates) {
        const cSnap = await db.collection('daily_cash_closings').doc(cid).get();
        if (cSnap.exists && isServerDailyClosingLocked(cSnap.data())) {
          isClosedDate = true;
          break;
        }
      }

      // Secondary Admin ALWAYS requires Primary Admin approval when outside the undo window or on a CLOSED daily cash register
      const requiresPrimaryApproval = isOutOfWindow || isClosedDate || Boolean(approvalRequestId || approvalToken);

      const paymentGroupId = String(targetTx.paymentGroupId || body.paymentGroupId || '').trim();
      const receiptNo = String(targetTx.receipt || targetTx.receiptNo || '').trim();
      const primaryStudentId = String(targetTx.studentId || '');

      const txIdsSet = new Set<string>([transactionId]);
      if (paymentGroupId) {
        const gSnap = await db.collection('transactions').where('paymentGroupId', '==', paymentGroupId).get();
        gSnap.docs.forEach((d: any) => txIdsSet.add(d.id));
      } else if (receiptNo) {
        const rSnap = await db.collection('transactions').where('receipt', '==', receiptNo).get();
        rSnap.docs.forEach((d: any) => txIdsSet.add(d.id));
      }
      const allTxIds = Array.from(txIdsSet).sort();

      const feeIdsSet = new Set<string>();
      const remitIdsSet = new Set<string>();
      const advCreatedIdsSet = new Set<string>();
      const advConsumedMap = new Map<string, number>();

      for (const tid of allTxIds) {
        const [fSnap, rByTxSnap, aSnap] = await Promise.all([
          db.collection('studentFees').where('transactionId', '==', tid).get(),
          db.collection('remitBills').where('transactionId', '==', tid).get(),
          db.collection('student_advances').where('sourceTransactionId', '==', tid).get()
        ]);
        fSnap.docs.forEach((d: any) => feeIdsSet.add(d.id));
        rByTxSnap.docs.forEach((d: any) => remitIdsSet.add(d.id));
        aSnap.docs.forEach((d: any) => advCreatedIdsSet.add(d.id));
      }
      if (paymentGroupId) {
        const [agSnap, rbGroupSnap] = await Promise.all([
          db.collection('student_advances').where('paymentGroupId', '==', paymentGroupId).get(),
          db.collection('remitBills').where('paymentGroupId', '==', paymentGroupId).get()
        ]);
        agSnap.docs.forEach((d: any) => advCreatedIdsSet.add(d.id));
        rbGroupSnap.docs.forEach((d: any) => remitIdsSet.add(d.id));
      }

      const preTxDocs = await Promise.all(allTxIds.map((id) => db.collection('transactions').doc(id).get()));
      for (const d of preTxDocs) {
        if (!d.exists) continue;
        const txData = d.data() || {};
        if (txData.remitBillId) remitIdsSet.add(String(txData.remitBillId));
        if (txData.billId) remitIdsSet.add(String(txData.billId));
        if (Array.isArray(txData.billAllocations)) {
          txData.billAllocations.forEach((al: any) => {
            if (al?.remitBillId || al?.billId) remitIdsSet.add(String(al.remitBillId || al.billId));
          });
        }
        if (Array.isArray(txData.allocations)) {
          txData.allocations.forEach((al: any) => {
            if (al?.feeId) feeIdsSet.add(String(al.feeId));
            if (al?.remitBillId || al?.billId) remitIdsSet.add(String(al.remitBillId || al.billId));
          });
        }
        if (Array.isArray(txData.consumedAdvances)) {
          txData.consumedAdvances.forEach((ca: any) => {
            const aid = String(ca?.advanceId || ca?.id || '');
            const amt = Math.round(Number(ca?.amount || ca?.consumedAmount || 0));
            if (aid && amt > 0) advConsumedMap.set(aid, (advConsumedMap.get(aid) || 0) + amt);
          });
        } else if (txData.consumedAdvanceId && Number(txData.advanceConsumed || txData.existingAdvanceConsumed || 0) > 0) {
          const aid = String(txData.consumedAdvanceId);
          const amt = Math.round(Number(txData.advanceConsumed || txData.existingAdvanceConsumed || 0));
          advConsumedMap.set(aid, (advConsumedMap.get(aid) || 0) + amt);
        }
      }
      if (receiptNo) {
        const rbSnap = await db.collection('remitBills').where('transactionId', '==', receiptNo).get();
        rbSnap.docs.forEach((d: any) => remitIdsSet.add(d.id));
      }

      const reqRef = approvalRequestId ? db.collection('fee_approval_requests').doc(approvalRequestId) : null;

      const txOutcome = await db.runTransaction(async (tx: any) => {
        // READ PHASE FIRST: Read all affected records before any write
        const [reqSnap, txSnaps, feeSnaps, remitSnaps, advCreatedSnaps, advConsumedSnaps] = await Promise.all([
          reqRef ? tx.get(reqRef) : Promise.resolve(null),
          Promise.all(allTxIds.map((id) => tx.get(db.collection('transactions').doc(id)))),
          Promise.all(Array.from(feeIdsSet).sort().map((id) => tx.get(db.collection('studentFees').doc(id)))),
          Promise.all(Array.from(remitIdsSet).sort().map((id) => tx.get(db.collection('remitBills').doc(id)))),
          Promise.all(Array.from(advCreatedIdsSet).sort().map((id) => tx.get(db.collection('student_advances').doc(id)))),
          Promise.all(Array.from(advConsumedMap.keys()).sort().map((id) => tx.get(db.collection('student_advances').doc(id))))
        ]);
        const studentRef = primaryStudentId ? db.collection('users').doc(primaryStudentId) : null;
        const studentSnap = studentRef ? await tx.get(studentRef) : null;

        // Compute authoritative totalReversed from live txSnaps inside transaction
        let totalReversed = 0;
        const liveTxRecords: any[] = [];
        for (const s of txSnaps) {
          if (!s.exists) continue;
          const d = s.data() || {};
          const st = String(d.status || '').toUpperCase();
          if (['CANCELLED', 'REFUNDED', 'VOID', 'VOIDED'].includes(st)) {
            return { ok: false, status: 409, code: 'ALREADY_CANCELLED', error: `Transaction ${s.id} is already cancelled/refunded.` };
          }
          totalReversed += computeTransactionNetCash(d);
          liveTxRecords.push({ id: s.id, ...d });
        }

        if (liveTxRecords.length === 0) {
          return { ok: false, status: 404, error: `Transaction ${transactionId} not found.` };
        }

        if (hasClientAmount && clientAmount !== totalReversed) {
          return {
            ok: false,
            status: 403,
            code: 'AMOUNT_MISMATCH',
            error: `Client cancellation amount (NPR ${clientAmount}) does not match authoritative Firestore total (NPR ${totalReversed}).`
          };
        }

        let verifiedApproval: any = null;
        if (requiresPrimaryApproval) {
          if (!reqRef || !approvalToken) {
            return {
              ok: false,
              status: 403,
              code: 'PRIMARY_APPROVAL_REQUIRED',
              error: `Transaction is outside the ${undoWindowHours}-hour undo window. A bound Primary Admin approval token is required.`
            };
          }
          if (!reqSnap || !reqSnap.exists) {
            return { ok: false, status: 404, code: 'APPROVAL_NOT_FOUND', error: 'Primary Admin approval request not found.' };
          }
          const rec = reqSnap.data() as any;
          const opType = String(rec.operationType || 'PAYMENT_CANCELLATION').toUpperCase();
          if (!['PAYMENT_CANCELLATION', 'UNDO_OUT_OF_WINDOW', 'UNDO_OUTSIDE_WINDOW'].includes(opType)) {
            return { ok: false, status: 403, code: 'OPERATION_MISMATCH', error: 'Approval request operation type does not authorize cancellation.' };
          }
          if (Math.round(Number(rec.amount || 0)) !== totalReversed) {
            return {
              ok: false,
              status: 403,
              code: 'AMOUNT_MISMATCH',
              error: `Primary Admin approval amount (NPR ${Math.round(Number(rec.amount || 0))}) does not match exact authoritative reversal total (NPR ${totalReversed}).`
            };
          }
          const expectedHash = computeServerApprovalPayloadHash({
            operationType: opType,
            studentId: primaryStudentId,
            amount: totalReversed,
            targetId: transactionId,
            extra: {}
          });
          const check = validateBoundApprovalConsumption({
            record: rec,
            rawToken: approvalToken,
            operationType: opType,
            studentId: primaryStudentId,
            amount: totalReversed,
            targetId: transactionId,
            payloadHash: expectedHash,
            nowMs: Date.now()
          });
          if (!check.valid) {
            if (check.code === 'EXPIRED' && rec.status === 'APPROVED') {
              tx.set(reqRef, { status: 'EXPIRED', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
            }
            return { ok: false, status: 403, code: check.code, error: check.error || 'Primary Admin approval token rejected.' };
          }
          const nowMs = Date.now();
          const nowIso = new Date(nowMs).toISOString();
          tx.set(reqRef, {
            status: 'EXECUTED',
            consumedAtMs: nowMs,
            consumedAtIso: nowIso,
            consumedByUid: adminUser.uid,
            consumedByEmail: adminUser.email,
            updatedAt: FieldValue.serverTimestamp()
          }, { merge: true });
          verifiedApproval = { requestId: approvalRequestId, approvedByUid: rec.approvedByUid, approvedByName: rec.approvedByName };
        }

        const nowIso = new Date().toISOString();
        for (const s of txSnaps) {
          if (!s.exists) continue;
          tx.set(s.ref, {
            status: 'CANCELLED',
            cancelledAt: nowIso,
            cancelledBy: adminUser.userData?.fullName || adminUser.email,
            cancelledByUid: adminUser.uid,
            cancelReason: reason || 'Payment cancelled',
            ...(verifiedApproval ? { cancelApprovalRequestId: verifiedApproval.requestId } : {}),
            updatedAt: FieldValue.serverTimestamp()
          }, { merge: true });
        }

        // Pool-bounded Multi-Fee reversal
        const feePlan = computeMultiFeeReversals({
          transactions: liveTxRecords,
          fees: feeSnaps.filter((fs: any) => fs.exists).map((fs: any) => ({ id: fs.id, ...(fs.data() || {}) }))
        });
        let feesRestoredCount = 0;
        const feeSnapMap = new Map<string, any>();
        feeSnaps.forEach((fs: any) => { if (fs.exists) feeSnapMap.set(fs.id, fs); });
        for (const fAlloc of feePlan.allocations) {
          if (fAlloc.reversedAmount <= 0) continue;
          const fs = feeSnapMap.get(fAlloc.feeId);
          if (!fs) continue;
          const updateFeePayload: Record<string, any> = {
            paidAmount: fAlloc.nextPaid,
            dueAmount: fAlloc.nextDue,
            status: fAlloc.nextStatus,
            cancelledAtIso: nowIso,
            updatedAt: FieldValue.serverTimestamp()
          };
          if (fAlloc.nextPaid === 0) {
            updateFeePayload.transactionId = FieldValue.delete();
            updateFeePayload.receiptNo = FieldValue.delete();
          }
          tx.set(fs.ref, updateFeePayload, { merge: true });
          feesRestoredCount++;
        }

        // Pool-bounded Multi-Bill reversal
        const billPlan = computeMultiBillReversals({
          transactions: liveTxRecords,
          bills: remitSnaps.filter((rs: any) => rs.exists).map((rs: any) => ({ id: rs.id, ...(rs.data() || {}) })),
          reversalStatus: 'CANCELLED'
        });
        let billsRestoredCount = 0;
        const remitSnapMap = new Map<string, any>();
        remitSnaps.forEach((rs: any) => { if (rs.exists) remitSnapMap.set(rs.id, rs); });
        for (const bAlloc of billPlan.allocations) {
          if (bAlloc.reversedAmount <= 0) continue;
          const rs = remitSnapMap.get(bAlloc.billId);
          if (!rs) continue;
          const updateBillPayload: Record<string, any> = {
            paidAmount: bAlloc.nextPaid,
            dueAmount: bAlloc.nextDue,
            status: bAlloc.nextStatus,
            lastReversalAtIso: nowIso,
            updatedAt: FieldValue.serverTimestamp()
          };
          if (bAlloc.updatedPaymentAllocations !== undefined) {
            updateBillPayload.paymentAllocations = bAlloc.updatedPaymentAllocations;
          }
          if (bAlloc.nextPaid === 0) {
            updateBillPayload.transactionId = FieldValue.delete();
            updateBillPayload.paidAt = FieldValue.delete();
          }
          tx.set(rs.ref, updateBillPayload, { merge: true });
          billsRestoredCount++;
        }

        let advancesReversedAmount = 0;
        for (const ac of advCreatedSnaps) {
          if (!ac.exists) continue;
          const ad = ac.data() || {};
          if (String(ad.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') continue;
          const rem = Math.round(Number(ad.remainingAmount ?? ad.remainingCredit ?? ad.amount ?? 0));
          advancesReversedAmount += Math.max(0, rem);
          tx.set(ac.ref, { status: 'CANCELLED', remainingAmount: 0, remainingCredit: 0, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        }

        let advancesRestoredAmount = 0;
        for (const ac of advConsumedSnaps) {
          if (!ac.exists) continue;
          const ad = ac.data() || {};
          const restoreAmt = advConsumedMap.get(ac.id) || 0;
          const origAmt = Math.round(Number(ad.originalAmount ?? ad.amount ?? restoreAmt));
          const prevRem = Math.round(Number(ad.remainingAmount ?? ad.remainingCredit ?? 0));
          const nextRem = Math.min(origAmt, prevRem + restoreAmt);
          advancesRestoredAmount += Math.max(0, nextRem - prevRem);
          tx.set(ac.ref, { status: nextRem > 0 ? 'ACTIVE' : 'CONSUMED', remainingAmount: nextRem, remainingCredit: nextRem, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        }

        if (studentRef && studentSnap?.exists && (advancesReversedAmount > 0 || advancesRestoredAmount > 0)) {
          const prevBal = Math.round(Number(studentSnap.data()?.advanceBalance || 0));
          const nextBal = Math.max(0, prevBal - advancesReversedAmount + advancesRestoredAmount);
          tx.set(studentRef, { advanceBalance: nextBal, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        }

        const cleanBillAllocations = billPlan.allocations
          .filter((b) => b.reversedAmount > 0)
          .map(({ updatedPaymentAllocations: _pa, ...rest }) => rest);
        const cleanFeeAllocations = feePlan.allocations.filter((f) => f.reversedAmount > 0);

        return {
          ok: true,
          status: 200,
          result: {
            success: true,
            paymentGroupId: paymentGroupId || `PAY_${transactionId}`,
            cancelledTransactionIds: allTxIds,
            totalAmountReversed: totalReversed,
            totalBillsReversed: billPlan.totalBillsReversed,
            totalFeesReversed: feePlan.totalFeesReversed,
            billAllocations: cleanBillAllocations,
            feeAllocations: cleanFeeAllocations,
            billsRestoredCount,
            feesRestoredCount,
            advancesReversedAmount,
            advancesRestoredAmount,
            isOutOfWindow,
            verifiedApproval
          }
        };
      });

      if (!txOutcome.ok) {
        return res.status(txOutcome.status).json({ error: (txOutcome as any).error, code: (txOutcome as any).code });
      }

      const cData = (txOutcome as any).result;
      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'payment_cancellation',
        targetId: transactionId,
        studentUid: primaryStudentId,
        studentId: primaryStudentId,
        studentName: String(targetTx.studentName || ''),
        academicYear: String(targetTx.academicYear || ''),
        action: isOutOfWindow ? 'PAYMENT_CANCELLED_OUT_OF_WINDOW' : 'PAYMENT_CANCELLED_WITHIN_WINDOW',
        category: 'fee_cancellation',
        newValue: `Cancelled NPR ${cData.totalAmountReversed} (${receiptNo || transactionId}) across ${cData.billsRestoredCount} bill(s)`,
        afterState: cData,
        result: 'SUCCESS',
        reason: reason || 'Payment cancelled via verified server route',
        includeLedger: true
      });

      return res.json(cData);
    } catch (err: any) {
      console.error('[FEE_CANCELLATION] execute error:', err);
      return res.status(500).json({ error: 'Failed to execute payment cancellation.' });
    }
  });

  // 3f. Server-Enforced Cash Ledger & Transaction Remarks Routes (Phase 10 Step 3 Hardened: P1-API-05, P1-API-06, NEW-04)
  const isStrictPositiveWholeNPR = (val: unknown): boolean => {
    if (val === undefined || val === null || typeof val === 'boolean') return false;
    if (typeof val === 'number') {
      return Number.isFinite(val) && Number.isInteger(val) && val > 0 && Number.isSafeInteger(val);
    }
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (!/^[0-9]+$/.test(trimmed)) return false;
      const num = Number(trimmed);
      return Number.isSafeInteger(num) && num > 0;
    }
    return false;
  };

  const isValidCanonicalBSDateYMD = (ymd: string): boolean => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || '').trim());
    if (!m) return false;
    const yr = Number(m[1]);
    const mo = Number(m[2]);
    const dy = Number(m[3]);
    return yr >= 2050 && yr <= 2100 && mo >= 1 && mo <= 12 && dy >= 1 && dy <= 32;
  };

  const isProtectedFeeLedgerCategory = (category: unknown): boolean => {
    const norm = String(category || '').trim().toLowerCase();
    return norm === 'fee collection' || norm === 'fee refund' || norm === 'excess return to guardian';
  };

  const isFeeLinkedCashLedgerRecord = (cur: Record<string, any> | null | undefined): boolean => {
    if (!cur || typeof cur !== 'object') return false;
    return Boolean(
      isProtectedFeeLedgerCategory(cur.category) ||
      String(cur.entryKind || '').trim().toUpperCase() === 'REFUND_OUTFLOW' ||
      cur.transactionId ||
      cur.sourceTransactionId ||
      cur.relatedTransactionId ||
      cur.receiptNo ||
      cur.paymentGroupId
    );
  };

  const resolveServerPettyCashThreshold = (
    feePolicyData: Record<string, any> | null,
    feeControlPolicyData: Record<string, any> | null
  ): number => {
    const candidates = [
      feePolicyData?.pettyCashReviewThreshold,
      feeControlPolicyData?.pettyCashReviewThreshold,
      DEFAULT_SERVER_FEE_POLICY.pettyCashReviewThreshold
    ];
    for (const candidate of candidates) {
      if (candidate !== undefined && candidate !== null && candidate !== '') {
        const parsed = Number(candidate);
        if (Number.isFinite(parsed) && parsed >= 0) {
          return Math.round(parsed);
        }
      }
    }
    return DEFAULT_SERVER_FEE_POLICY.pettyCashReviewThreshold;
  };

  const isCashOnlyMethodAllowed = (rawMethod: unknown): boolean => {
    if (rawMethod === undefined || rawMethod === null || String(rawMethod).trim() === '') return true;
    return String(rawMethod).trim().toLowerCase() === 'cash';
  };

  app.post('/api/fees/cash-ledger/save', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;
      const body = req.body || {};

      // Enforce strict physical cash-only policy (no QR, eSewa, Khalti, Fonepay, bank, or cheque)
      const rawMethod = body.method ?? body.paymentMethod;
      if (!isCashOnlyMethodAllowed(rawMethod)) {
        return res.status(400).json({
          code: 'CASH_ONLY_POLICY_VIOLATION',
          error: `Payment method "${String(rawMethod)}" is not allowed. Shikshantar Academy accepts physical cash entries only.`
        });
      }

      const type = String(body.type || 'Expense').trim();
      const date = String(body.date || '').trim();
      const category = String(body.category || '').trim().slice(0, 120);
      const remarks = String(body.remarks || '').trim().slice(0, 500);
      const expenseSource = type === 'Expense' ? String(body.expenseSource || 'A/C').trim().slice(0, 60) : null;

      if (!['Income', 'Expense'].includes(type)) {
        return res.status(400).json({
          code: 'INVALID_LEDGER_TYPE',
          error: 'Invalid cash ledger type. Expected Income or Expense.'
        });
      }
      if (!category) {
        return res.status(400).json({
          code: 'INVALID_CATEGORY',
          error: 'A valid cash ledger category is required.'
        });
      }
      if (isProtectedFeeLedgerCategory(category)) {
        return res.status(403).json({
          code: 'PROTECTED_CATEGORY',
          error: 'Manual creation of Fee Collection, Fee Refund, or Excess Return to Guardian entries is prohibited.'
        });
      }
      if (!isStrictPositiveWholeNPR(body.amount)) {
        return res.status(400).json({
          code: 'INVALID_WHOLE_NPR_INTEGER',
          error: `Invalid Amount "${String(body.amount)}". Cash ledger amounts must be strictly positive whole integer Nepalese Rupees (NPR).`
        });
      }
      const amount = Number(String(body.amount).trim());

      const canonicalEntryYMD = canonicalizeServerBSDateYMD(date);
      if (!date || !isValidCanonicalBSDateYMD(canonicalEntryYMD)) {
        return res.status(400).json({
          code: 'INVALID_BS_DATE',
          error: `Invalid BS date "${date}". Expected valid BS YYYY-MM-DD (e.g. 2083-01-15) or DD Month YYYY.`
        });
      }
      const todayBsDateYMD = formatBSDateYMD(new Date());
      if (todayBsDateYMD && /^\d{4}-\d{2}-\d{2}$/.test(todayBsDateYMD) && canonicalEntryYMD > todayBsDateYMD) {
        return res.status(400).json({
          code: 'FUTURE_DATE_NOT_ALLOWED',
          error: `Cannot record cash ledger entry for future BS date ${canonicalEntryYMD} (today is ${todayBsDateYMD}).`
        });
      }

      const explicitTargetId = body.targetId !== undefined && body.targetId !== null ? String(body.targetId).trim() : '';
      if (explicitTargetId && explicitTargetId.includes('/')) {
        return res.status(400).json({ code: 'INVALID_TARGET_ID', error: 'Invalid targetId format.' });
      }

      const rawIdempotencyKey = String(body.idempotencyKey || body.clientRequestId || '').trim();
      const cleanIdempotencyKey = rawIdempotencyKey ? rawIdempotencyKey.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80) : '';
      if (rawIdempotencyKey && !cleanIdempotencyKey) {
        return res.status(400).json({
          code: 'INVALID_IDEMPOTENCY_KEY',
          error: 'Invalid idempotencyKey format.'
        });
      }

      const collector = String(adminUser.userData?.fullName || adminUser.email || 'Administrator');
      const finalRemarks = remarks
        ? (remarks.toLowerCase().includes('collected by:') ? remarks : `${remarks} | Collected by: ${collector}`)
        : `Recorded by: ${collector}`;

      const db = resolveServerDb();
      const approvalRequestId = String(body.approvalRequestId || body.requestId || '').trim();
      const approvalToken = String(body.approvalToken || '').trim();
      const reqRef = approvalRequestId ? db.collection('fee_approval_requests').doc(approvalRequestId) : null;
      const policyRef = db.collection('settings').doc('fee_policy');
      const controlPolicyRef = db.collection('settings').doc('fee_control_policy');
      const closingCandidateIds = Array.from(new Set([canonicalEntryYMD, date].filter(Boolean)));
      const entryRef = cleanIdempotencyKey
        ? db.collection('cash_ledger').doc(`LEDGER_MAN_${cleanIdempotencyKey}`)
        : db.collection('cash_ledger').doc();

      const txOutcome = await db.runTransaction(async (tx: any) => {
        // Strict Firestore transaction ordering: ALL reads before ANY writes
        const [existingEntrySnap, closingSnaps, reqSnap, policySnap, controlPolicySnap] = await Promise.all([
          cleanIdempotencyKey ? tx.get(entryRef) : Promise.resolve(null),
          Promise.all(closingCandidateIds.map((cid) => tx.get(db.collection('daily_cash_closings').doc(cid)))),
          reqRef ? tx.get(reqRef) : Promise.resolve(null),
          tx.get(policyRef),
          tx.get(controlPolicyRef)
        ]);

        if (existingEntrySnap && existingEntrySnap.exists) {
          return {
            ok: false,
            status: 409,
            code: 'DUPLICATE_ENTRY',
            error: `Duplicate cash ledger submission blocked for idempotency key "${cleanIdempotencyKey}".`
          };
        }

        let isClosedDay = false;
        let closedStatusLabel = 'CLOSED';
        for (const cSnap of closingSnaps) {
          if (cSnap.exists && isServerDailyClosingLocked(cSnap.data())) {
            isClosedDay = true;
            closedStatusLabel = String(cSnap.data()?.status || 'LOCKED').toUpperCase();
            break;
          }
        }

        const pettyCashThreshold = resolveServerPettyCashThreshold(
          policySnap.exists ? (policySnap.data() || {}) : null,
          controlPolicySnap.exists ? (controlPolicySnap.data() || {}) : null
        );
        const isAbovePettyCashThreshold = type === 'Expense' && amount > pettyCashThreshold;
        const requiresPettyCashApproval =
          isAbovePettyCashThreshold && (adminUser.adminTier !== 'primary' || Boolean(reqRef || approvalToken));

        let verifiedApproval: any = null;
        if (isClosedDay || requiresPettyCashApproval) {
          if (!reqRef || !approvalToken) {
            if (isClosedDay) {
              return {
                ok: false,
                status: 403,
                code: 'DAILY_CASH_CLOSED',
                error: `Daily cash register for ${date} (${canonicalEntryYMD}) is ${closedStatusLabel} and locked. A bound single-use Primary Admin approval token is required to post or backdate cash ledger entries on a closed date.`
              };
            }
            return {
              ok: false,
              status: 403,
              code: 'PETTY_CASH_APPROVAL_REQUIRED',
              error: `Petty-cash expense of NPR ${amount} exceeds the institutional review threshold (NPR ${pettyCashThreshold}). A bound single-use Primary Admin PETTY_CASH_ABOVE_THRESHOLD approval token is required.`
            };
          }
          if (!reqSnap || !reqSnap.exists) {
            return { ok: false, status: 404, code: 'APPROVAL_NOT_FOUND', error: 'Primary Admin approval request not found.' };
          }
          const rec = reqSnap.data() as any;
          const opType = String(rec.operationType || '').trim().toUpperCase();
          const allowedOps = isClosedDay
            ? ['DAILY_CASH_REOPEN_OVERRIDE', 'POST_CLOSING_PAYMENT', 'BACKDATED_MUTATION', 'PETTY_CASH_ABOVE_THRESHOLD']
            : ['PETTY_CASH_ABOVE_THRESHOLD', 'DAILY_CASH_REOPEN_OVERRIDE', 'BACKDATED_MUTATION'];
          if (!allowedOps.includes(opType)) {
            return {
              ok: false,
              status: 403,
              code: 'OPERATION_MISMATCH',
              error: `Approval token operationType "${rec.operationType}" cannot authorize this cash ledger posting.`
            };
          }

          // Strict target & date binding (prevent cross-date or cross-target approval token hijacking)
          const recTargetId = String(rec.targetId || '').trim();
          const recTargetCanonical = canonicalizeServerBSDateYMD(recTargetId);
          const targetMatchesEntryDate = Boolean(
            recTargetId &&
            (recTargetId === canonicalEntryYMD || recTargetId === date || recTargetCanonical === canonicalEntryYMD)
          );
          if (!targetMatchesEntryDate || (explicitTargetId && explicitTargetId !== recTargetId)) {
            return {
              ok: false,
              status: 403,
              code: 'TARGET_MISMATCH',
              error: `Approval token targetId ("${recTargetId || 'empty'}") does not match cash ledger entry date "${canonicalEntryYMD}".`
            };
          }
          if (rec.extra && typeof rec.extra === 'object' && rec.extra.dateBS) {
            const extraDateCanonical = canonicalizeServerBSDateYMD(String(rec.extra.dateBS));
            if (extraDateCanonical !== canonicalEntryYMD) {
              return {
                ok: false,
                status: 403,
                code: 'TARGET_MISMATCH',
                error: `Approval token dateBS ("${String(rec.extra.dateBS)}") does not match cash ledger entry date "${canonicalEntryYMD}".`
              };
            }
          }

          const studentId = String(body.studentId !== undefined ? body.studentId : (rec.studentId || '')).trim();
          const expectedHash = computeServerApprovalPayloadHash({
            operationType: opType,
            studentId,
            amount,
            targetId: recTargetId,
            extra: rec.extra && typeof rec.extra === 'object' ? rec.extra : {}
          });
          const check = validateBoundApprovalConsumption({
            record: rec,
            rawToken: approvalToken,
            operationType: opType,
            studentId,
            amount,
            targetId: recTargetId,
            payloadHash: expectedHash,
            nowMs: Date.now()
          });
          if (!check.valid) {
            if (check.code === 'EXPIRED' && rec.status === 'APPROVED') {
              tx.set(reqRef, { status: 'EXPIRED', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
            }
            return { ok: false, status: 403, code: check.code, error: check.error || 'Primary Admin approval token rejected.' };
          }
          const nowMs = Date.now();
          const nowIso = new Date(nowMs).toISOString();
          tx.set(
            reqRef,
            {
              status: 'CONSUMED',
              consumedAtMs: nowMs,
              consumedAtIso: nowIso,
              consumedByUid: adminUser.uid,
              consumedByEmail: adminUser.email,
              updatedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );
          verifiedApproval = {
            requestId: approvalRequestId,
            operationType: opType,
            approvedByUid: rec.approvedByUid,
            approvedByName: rec.approvedByName,
            consumedAtIso: nowIso
          };
        }

        const nowIso = new Date().toISOString();
        tx.set(entryRef, {
          type,
          date,
          dateBS: canonicalEntryYMD,
          canonicalDateYMD: canonicalEntryYMD,
          amount,
          method: 'Cash',
          category,
          remarks: finalRemarks,
          collectedBy: collector,
          createdBy: collector,
          createdByUid: adminUser.uid,
          expenseSource,
          status: 'ACTIVE',
          ...(cleanIdempotencyKey ? { idempotencyKey: cleanIdempotencyKey } : {}),
          ...(verifiedApproval ? { approvalRequestId: verifiedApproval.requestId } : {}),
          createdAtIso: nowIso,
          timestamp: FieldValue.serverTimestamp()
        });

        return { ok: true, status: 201, id: entryRef.id, verifiedApproval };
      });

      if (!txOutcome.ok) {
        return res.status(txOutcome.status).json({ error: (txOutcome as any).error, code: (txOutcome as any).code });
      }

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: collector,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'cash_ledger',
        targetId: entryRef.id,
        action: 'CASH_LEDGER_ENTRY_ADDED',
        category: 'fee_governance',
        newValue: `${type}: ${category} (NPR ${amount}) on ${canonicalEntryYMD}`,
        afterState: {
          type,
          date,
          dateBS: canonicalEntryYMD,
          amount,
          category,
          method: 'Cash',
          ...(cleanIdempotencyKey ? { idempotencyKey: cleanIdempotencyKey } : {}),
          ...((txOutcome as any).verifiedApproval ? { verifiedApproval: (txOutcome as any).verifiedApproval } : {})
        },
        result: 'SUCCESS',
        reason: finalRemarks,
        includeLedger: true
      });

      return res.status(201).json({ success: true, id: entryRef.id, verifiedApproval: (txOutcome as any).verifiedApproval });
    } catch (err: any) {
      console.error('[CASH_LEDGER] save error:', err);
      return res.status(500).json({ error: 'Failed to save cash ledger entry.' });
    }
  });

  app.post('/api/fees/cash-ledger/update', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;
      const body = req.body || {};

      // Enforce strict physical cash-only policy
      const rawMethod = body.method ?? body.paymentMethod;
      if (!isCashOnlyMethodAllowed(rawMethod)) {
        return res.status(400).json({
          code: 'CASH_ONLY_POLICY_VIOLATION',
          error: `Payment method "${String(rawMethod)}" is not allowed. Shikshantar Academy accepts physical cash entries only.`
        });
      }

      const targetId = String(body.targetId || '').trim();
      const isSystem = Boolean(body.isSystem);
      const remarks = String(body.remarks || '').trim().slice(0, 500);
      const hasAmount = body.amount !== undefined && body.amount !== null && body.amount !== '';
      const hasNewDate = body.date !== undefined && body.date !== null && String(body.date).trim() !== '';
      const approvalRequestId = String(body.approvalRequestId || body.requestId || '').trim();
      const approvalToken = String(body.approvalToken || '').trim();

      if (!targetId || targetId.includes('/')) {
        return res.status(400).json({ code: 'INVALID_TARGET_ID', error: 'Valid targetId is required.' });
      }
      if (hasAmount && !isStrictPositiveWholeNPR(body.amount)) {
        return res.status(400).json({
          code: 'INVALID_WHOLE_NPR_INTEGER',
          error: `Invalid Amount "${String(body.amount)}". Cash ledger amounts must be strictly positive whole integer Nepalese Rupees (NPR).`
        });
      }
      const requestedAmount = hasAmount ? Number(String(body.amount).trim()) : null;

      let newDateRaw = '';
      let canonicalNewDateYMD = '';
      if (hasNewDate) {
        newDateRaw = String(body.date).trim();
        canonicalNewDateYMD = canonicalizeServerBSDateYMD(newDateRaw);
        if (!isValidCanonicalBSDateYMD(canonicalNewDateYMD)) {
          return res.status(400).json({
            code: 'INVALID_BS_DATE',
            error: `Invalid BS date "${newDateRaw}". Expected valid BS YYYY-MM-DD (e.g. 2083-01-15) or DD Month YYYY.`
          });
        }
        const todayBsDateYMD = formatBSDateYMD(new Date());
        if (todayBsDateYMD && /^\d{4}-\d{2}-\d{2}$/.test(todayBsDateYMD) && canonicalNewDateYMD > todayBsDateYMD) {
          return res.status(400).json({
            code: 'FUTURE_DATE_NOT_ALLOWED',
            error: `Cannot move cash ledger entry to future BS date ${canonicalNewDateYMD} (today is ${todayBsDateYMD}).`
          });
        }
      }

      const db = resolveServerDb();
      const actorName = String(adminUser.userData?.fullName || adminUser.email || 'Administrator');

      if (isSystem) {
        const txRef = db.collection('transactions').doc(targetId);
        const snap = await txRef.get();
        if (!snap.exists) return res.status(404).json({ error: 'Transaction record not found.' });
        const cur = snap.data() || {};
        const oldAmt = Math.round(Number(cur.amount || 0));
        if (hasAmount && requestedAmount !== oldAmt) {
          return res.status(403).json({
            code: 'AMOUNT_IMMUTABLE',
            error: 'System fee transaction amounts are strictly immutable. Use Refund or Payment Cancellation instead.'
          });
        }
        if (hasNewDate) {
          const curDateCanonical = canonicalizeServerBSDateYMD(String(cur.date || cur.dateBS || cur.businessDateBS || ''));
          if (canonicalNewDateYMD !== curDateCanonical) {
            return res.status(403).json({
              code: 'DATE_IMMUTABLE',
              error: 'System fee transaction dates are strictly immutable.'
            });
          }
        }
        const oldRemarks = String(cur.remarks || '');
        const nextRemarks = (oldRemarks ? oldRemarks + '\n' : '') + `Admin Note: ${remarks || 'Updated by Admin'}`;
        await txRef.set({ remarks: nextRemarks, updatedAtIso: new Date().toISOString(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });

        await recordServerAuditLog({
          actorUid: adminUser.uid,
          actorEmail: adminUser.email,
          actorName,
          actorRole: adminUser.role,
          adminTier: adminUser.adminTier,
          targetType: 'transaction',
          targetId,
          studentId: String(cur.studentId || ''),
          studentName: String(cur.studentName || ''),
          studentClass: String(cur.class || '-'),
          action: 'REMARKS_MODIFIED',
          category: 'fee_governance',
          previousValue: `Amount: NRs. ${oldAmt} (Immutable) | Remarks: ${oldRemarks || 'None'}`,
          newValue: `Amount: NRs. ${oldAmt} (Protected Immutable) | Remarks: ${remarks || 'Modified by Admin'}`,
          result: 'SUCCESS',
          reason: remarks || 'Transaction note appended by administrator',
          includeLedger: true
        });
        return res.json({ success: true });
      }

      const cashRef = db.collection('cash_ledger').doc(targetId);
      const preSnap = await cashRef.get();
      if (!preSnap.exists) return res.status(404).json({ error: 'Cash ledger entry not found.' });
      const preCur = preSnap.data() || {};
      const entryDateRaw = String(preCur.date || preCur.dateBS || preCur.canonicalDateYMD || '').trim();
      const canonicalEntryYMD = canonicalizeServerBSDateYMD(entryDateRaw);
      const closingCandidateIds = Array.from(
        new Set(
          [
            canonicalEntryYMD,
            entryDateRaw,
            ...(hasNewDate ? [canonicalNewDateYMD, newDateRaw] : [])
          ].filter(Boolean)
        )
      );
      const reqRef = approvalRequestId ? db.collection('fee_approval_requests').doc(approvalRequestId) : null;
      const policyRef = db.collection('settings').doc('fee_policy');
      const controlPolicyRef = db.collection('settings').doc('fee_control_policy');

      const txRes = await db.runTransaction(async (tx: any) => {
        // Strict Firestore transaction ordering: ALL reads before ANY writes
        const [snap, closingSnaps, reqSnap, policySnap, controlPolicySnap] = await Promise.all([
          tx.get(cashRef),
          Promise.all(closingCandidateIds.map((cid) => tx.get(db.collection('daily_cash_closings').doc(cid)))),
          reqRef ? tx.get(reqRef) : Promise.resolve(null),
          tx.get(policyRef),
          tx.get(controlPolicyRef)
        ]);
        if (!snap.exists) {
          return { ok: false, status: 404, error: 'Cash ledger entry not found.' };
        }
        const cur = snap.data() || {};
        if (String(cur.status || 'ACTIVE').toUpperCase() === 'CANCELLED') {
          return {
            ok: false,
            status: 409,
            code: 'ENTRY_CANCELLED',
            error: 'Cannot modify a cancelled cash ledger entry.'
          };
        }

        const oldAmt = Math.round(Number(cur.amount || 0));
        const liveEntryDateRaw = String(cur.date || cur.dateBS || cur.canonicalDateYMD || '').trim();
        const liveCanonicalEntryYMD = canonicalizeServerBSDateYMD(liveEntryDateRaw);
        const isFeeLinked = isFeeLinkedCashLedgerRecord(cur);

        if (isFeeLinked && hasAmount && requestedAmount !== oldAmt) {
          return {
            ok: false,
            status: 403,
            code: 'AMOUNT_IMMUTABLE',
            error: 'Fee-linked cash ledger amounts are strictly immutable. Use Refund or Payment Cancellation instead.'
          };
        }
        if (isFeeLinked && hasNewDate && canonicalNewDateYMD !== liveCanonicalEntryYMD) {
          return {
            ok: false,
            status: 403,
            code: 'DATE_IMMUTABLE',
            error: 'Fee-linked cash ledger dates are strictly immutable.'
          };
        }

        let isClosedDay = false;
        let closedStatusLabel = 'CLOSED';
        let closedDateLabel = liveCanonicalEntryYMD || liveEntryDateRaw;
        for (const cSnap of closingSnaps) {
          if (cSnap.exists && isServerDailyClosingLocked(cSnap.data())) {
            isClosedDay = true;
            closedStatusLabel = String(cSnap.data()?.status || 'LOCKED').toUpperCase();
            closedDateLabel = String(cSnap.data()?.dateBS || cSnap.id || closedDateLabel);
            break;
          }
        }

        const pettyCashThreshold = resolveServerPettyCashThreshold(
          policySnap.exists ? (policySnap.data() || {}) : null,
          controlPolicySnap.exists ? (controlPolicySnap.data() || {}) : null
        );
        const effectiveNewAmount = !isFeeLinked && requestedAmount !== null ? requestedAmount : oldAmt;
        const isAmountChanged = !isFeeLinked && requestedAmount !== null && requestedAmount !== oldAmt;
        const isDateChanged = !isFeeLinked && hasNewDate && canonicalNewDateYMD !== liveCanonicalEntryYMD;
        const isAbovePettyCashThreshold =
          isAmountChanged &&
          String(cur.type || 'Expense') === 'Expense' &&
          effectiveNewAmount > pettyCashThreshold &&
          adminUser.adminTier !== 'primary';

        let verifiedApproval: any = null;
        // Closed-day edits (existing or target date locked) or petty-cash threshold escalation require Primary Admin bound approval token
        if ((isClosedDay && (!isFeeLinked || isAmountChanged || isDateChanged)) || isAbovePettyCashThreshold) {
          if (!reqRef || !approvalToken) {
            if (isClosedDay) {
              return {
                ok: false,
                status: 403,
                code: 'DAILY_CASH_CLOSED',
                error: `Daily cash register for ${closedDateLabel} is ${closedStatusLabel} and locked. A bound single-use Primary Admin approval token is required to modify a cash ledger entry on a closed date.`
              };
            }
            return {
              ok: false,
              status: 403,
              code: 'PETTY_CASH_APPROVAL_REQUIRED',
              error: `Updated petty-cash expense of NPR ${effectiveNewAmount} exceeds the institutional review threshold (NPR ${pettyCashThreshold}). A bound single-use Primary Admin PETTY_CASH_ABOVE_THRESHOLD approval token is required.`
            };
          }
          if (!reqSnap || !reqSnap.exists) {
            return { ok: false, status: 404, code: 'APPROVAL_NOT_FOUND', error: 'Primary Admin approval request not found.' };
          }
          const rec = reqSnap.data() as any;
          const opType = String(rec.operationType || '').trim().toUpperCase();
          const allowedOps = isClosedDay
            ? ['DAILY_CASH_REOPEN_OVERRIDE', 'BACKDATED_MUTATION', 'PETTY_CASH_ABOVE_THRESHOLD', 'POST_CLOSING_PAYMENT']
            : ['PETTY_CASH_ABOVE_THRESHOLD', 'DAILY_CASH_REOPEN_OVERRIDE', 'BACKDATED_MUTATION'];
          if (!allowedOps.includes(opType)) {
            return {
              ok: false,
              status: 403,
              code: 'OPERATION_MISMATCH',
              error: `Approval token operationType "${rec.operationType}" cannot authorize this cash ledger modification.`
            };
          }

          // Strict target & date binding (do NOT fallback to targetId when rec.targetId is missing)
          const boundTargetId = String(rec.targetId || '').trim();
          const validTargetIds = new Set(
            [
              targetId,
              liveCanonicalEntryYMD,
              liveEntryDateRaw,
              ...(isDateChanged ? [canonicalNewDateYMD, newDateRaw] : [])
            ].filter(Boolean)
          );
          if (!boundTargetId || !validTargetIds.has(boundTargetId)) {
            return {
              ok: false,
              status: 403,
              code: 'TARGET_MISMATCH',
              error: `Approval token targetId ("${boundTargetId || 'empty'}") does not match cash ledger entry "${targetId}".`
            };
          }
          if (rec.extra && typeof rec.extra === 'object' && rec.extra.dateBS) {
            const extraDateCanonical = canonicalizeServerBSDateYMD(String(rec.extra.dateBS));
            if (extraDateCanonical !== liveCanonicalEntryYMD && (!isDateChanged || extraDateCanonical !== canonicalNewDateYMD)) {
              return {
                ok: false,
                status: 403,
                code: 'TARGET_MISMATCH',
                error: `Approval token dateBS ("${String(rec.extra.dateBS)}") does not match cash ledger entry date.`
              };
            }
          }

          const studentId = String(body.studentId !== undefined ? body.studentId : (rec.studentId || '')).trim();
          const expectedHash = computeServerApprovalPayloadHash({
            operationType: opType,
            studentId,
            amount: effectiveNewAmount,
            targetId: boundTargetId,
            extra: rec.extra && typeof rec.extra === 'object' ? rec.extra : {}
          });
          const check = validateBoundApprovalConsumption({
            record: rec,
            rawToken: approvalToken,
            operationType: opType,
            studentId,
            amount: effectiveNewAmount,
            targetId: boundTargetId,
            payloadHash: expectedHash,
            nowMs: Date.now()
          });
          if (!check.valid) {
            if (check.code === 'EXPIRED' && rec.status === 'APPROVED') {
              tx.set(reqRef, { status: 'EXPIRED', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
            }
            return { ok: false, status: 403, code: check.code, error: check.error || 'Primary Admin approval token rejected.' };
          }
          const nowMs = Date.now();
          const nowIso = new Date(nowMs).toISOString();
          tx.set(
            reqRef,
            {
              status: 'CONSUMED',
              consumedAtMs: nowMs,
              consumedAtIso: nowIso,
              consumedByUid: adminUser.uid,
              consumedByEmail: adminUser.email,
              updatedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );
          verifiedApproval = {
            requestId: approvalRequestId,
            operationType: opType,
            approvedByUid: rec.approvedByUid,
            approvedByName: rec.approvedByName,
            consumedAtIso: nowIso
          };
        }

        const oldRemarks = String(cur.remarks || '');
        const nextRemarks = isFeeLinked
          ? (oldRemarks ? oldRemarks + '\n' : '') + `Admin Note: ${remarks || 'Updated by Admin'}`
          : (oldRemarks ? oldRemarks + '\n' : '') + `Edited: ${remarks || 'Updated by Admin'}`;

        const updateFields: Record<string, any> = {
          remarks: nextRemarks,
          updatedAtIso: new Date().toISOString(),
          updatedAt: FieldValue.serverTimestamp()
        };
        if (!isFeeLinked && requestedAmount !== null) {
          updateFields.amount = requestedAmount;
        }
        if (isDateChanged) {
          updateFields.date = newDateRaw;
          updateFields.dateBS = canonicalNewDateYMD;
          updateFields.canonicalDateYMD = canonicalNewDateYMD;
        }
        if (verifiedApproval) {
          updateFields.approvalRequestId = verifiedApproval.requestId;
          updateFields.lastApprovalRequestId = verifiedApproval.requestId;
        }

        tx.set(cashRef, updateFields, { merge: true });
        return {
          ok: true,
          status: 200,
          cur,
          oldAmt,
          oldRemarks,
          isFeeLinked,
          effectiveNewAmount,
          effectiveDateYMD: isDateChanged ? canonicalNewDateYMD : liveCanonicalEntryYMD,
          verifiedApproval
        };
      });

      if (!txRes.ok) {
        return res.status(txRes.status).json({ error: (txRes as any).error, code: (txRes as any).code });
      }

      const { cur, oldAmt, oldRemarks, isFeeLinked, effectiveNewAmount, effectiveDateYMD, verifiedApproval } = txRes as any;
      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'cash_ledger',
        targetId,
        studentName: String(cur.category || 'General Ledger'),
        action: isFeeLinked ? 'REMARKS_MODIFIED' : 'AMOUNT_MODIFIED',
        category: 'fee_governance',
        previousValue: `Amount: NRs. ${oldAmt} | Remarks: ${oldRemarks || 'None'}`,
        newValue: isFeeLinked
          ? `Amount: NRs. ${oldAmt} (Protected Immutable) | Remarks: ${remarks || 'Modified by Admin'}`
          : `Amount: NRs. ${effectiveNewAmount} | Date: ${effectiveDateYMD} | Remarks: ${remarks || 'Modified by Admin'}`,
        afterState: {
          amount: effectiveNewAmount,
          dateBS: effectiveDateYMD,
          isFeeLinked,
          ...(verifiedApproval ? { verifiedApproval } : {})
        },
        result: 'SUCCESS',
        reason: remarks || 'Ledger entry updated by administrator',
        includeLedger: true
      });
      return res.json({ success: true, verifiedApproval });
    } catch (err: any) {
      console.error('[CASH_LEDGER] update error:', err);
      return res.status(500).json({ error: 'Failed to update cash ledger entry.' });
    }
  });

  app.post('/api/fees/cash-ledger/cancel', rateLimiter(40, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;
      const body = req.body || {};
      const targetId = String(body.targetId || '').trim();
      const reason = String(body.reason || '').trim().slice(0, 400);
      const approvalRequestId = String(body.approvalRequestId || body.requestId || '').trim();
      const approvalToken = String(body.approvalToken || '').trim();
      if (!targetId || targetId.includes('/')) {
        return res.status(400).json({ code: 'INVALID_TARGET_ID', error: 'Valid targetId is required.' });
      }

      const db = resolveServerDb();
      const cashRef = db.collection('cash_ledger').doc(targetId);
      const preSnap = await cashRef.get();
      if (!preSnap.exists) {
        return res.status(404).json({ error: 'Cash ledger entry not found.' });
      }
      const preCur = preSnap.data() || {};
      const entryDateRaw = String(preCur.date || preCur.dateBS || preCur.canonicalDateYMD || '').trim();
      const canonicalEntryYMD = canonicalizeServerBSDateYMD(entryDateRaw);
      const closingCandidateIds = Array.from(new Set([canonicalEntryYMD, entryDateRaw].filter(Boolean)));
      const reqRef = approvalRequestId ? db.collection('fee_approval_requests').doc(approvalRequestId) : null;

      const txRes = await db.runTransaction(async (tx: any) => {
        // Strict Firestore transaction ordering: ALL reads before ANY writes
        const [snap, closingSnaps, reqSnap] = await Promise.all([
          tx.get(cashRef),
          Promise.all(closingCandidateIds.map((cid) => tx.get(db.collection('daily_cash_closings').doc(cid)))),
          reqRef ? tx.get(reqRef) : Promise.resolve(null)
        ]);
        if (!snap.exists) {
          return { ok: false, status: 404, error: 'Cash ledger entry not found.' };
        }
        const cur = snap.data() || {};
        const isFeeLinked = isFeeLinkedCashLedgerRecord(cur);
        if (isFeeLinked) {
          return {
            ok: false,
            status: 403,
            code: 'FEE_LINKED_PROTECTED',
            error: 'Fee-linked cash ledger entries cannot be cancelled directly. Use Refund or Payment Cancellation instead.'
          };
        }
        if (String(cur.status || 'ACTIVE').toUpperCase() === 'CANCELLED') {
          return { ok: false, status: 409, code: 'ALREADY_CANCELLED', error: 'Cash ledger entry is already cancelled.' };
        }

        const liveEntryDateRaw = String(cur.date || cur.dateBS || cur.canonicalDateYMD || '').trim();
        const liveCanonicalEntryYMD = canonicalizeServerBSDateYMD(liveEntryDateRaw);

        let isClosedDay = false;
        let closedStatusLabel = 'CLOSED';
        for (const cSnap of closingSnaps) {
          if (cSnap.exists && isServerDailyClosingLocked(cSnap.data())) {
            isClosedDay = true;
            closedStatusLabel = String(cSnap.data()?.status || 'LOCKED').toUpperCase();
            break;
          }
        }

        let verifiedApproval: any = null;
        if (isClosedDay) {
          if (!reqRef || !approvalToken) {
            return {
              ok: false,
              status: 403,
              code: 'DAILY_CASH_CLOSED',
              error: `Daily cash register for ${liveEntryDateRaw} (${liveCanonicalEntryYMD}) is ${closedStatusLabel} and locked. A bound single-use Primary Admin approval token is required to cancel a cash ledger entry on a closed date.`
            };
          }
          if (!reqSnap || !reqSnap.exists) {
            return { ok: false, status: 404, code: 'APPROVAL_NOT_FOUND', error: 'Primary Admin approval request not found.' };
          }
          const rec = reqSnap.data() as any;
          const opType = String(rec.operationType || '').trim().toUpperCase();
          // NEW-04 Mismatch A fix: include POST_CLOSING_PAYMENT matching TransactionHistoryTab.tsx:242
          const allowedCancelOps = [
            'DAILY_CASH_REOPEN_OVERRIDE',
            'POST_CLOSING_PAYMENT',
            'BACKDATED_MUTATION',
            'PETTY_CASH_ABOVE_THRESHOLD',
            'PAYMENT_CANCELLATION'
          ];
          if (!allowedCancelOps.includes(opType)) {
            return {
              ok: false,
              status: 403,
              code: 'OPERATION_MISMATCH',
              error: `Approval token operationType "${rec.operationType}" cannot authorize cancelling a closed-day cash ledger entry.`
            };
          }
          const entryAmt = Math.round(Number(cur.amount || 0));
          // Strict target & date binding (do NOT fallback to targetId when rec.targetId is missing)
          const boundTargetId = String(rec.targetId || '').trim();
          const validCancelTargets = new Set([targetId, liveCanonicalEntryYMD, liveEntryDateRaw].filter(Boolean));
          if (!boundTargetId || !validCancelTargets.has(boundTargetId)) {
            return {
              ok: false,
              status: 403,
              code: 'TARGET_MISMATCH',
              error: `Approval token targetId ("${boundTargetId || 'empty'}") does not match cash ledger entry "${targetId}".`
            };
          }
          if (rec.extra && typeof rec.extra === 'object' && rec.extra.dateBS) {
            const extraDateCanonical = canonicalizeServerBSDateYMD(String(rec.extra.dateBS));
            if (extraDateCanonical !== liveCanonicalEntryYMD) {
              return {
                ok: false,
                status: 403,
                code: 'TARGET_MISMATCH',
                error: `Approval token dateBS ("${String(rec.extra.dateBS)}") does not match cash ledger entry date "${liveCanonicalEntryYMD}".`
              };
            }
          }
          const studentId = String(body.studentId !== undefined ? body.studentId : (rec.studentId || '')).trim();
          const expectedHash = computeServerApprovalPayloadHash({
            operationType: opType,
            studentId,
            amount: entryAmt,
            targetId: boundTargetId,
            extra: rec.extra && typeof rec.extra === 'object' ? rec.extra : {}
          });
          const check = validateBoundApprovalConsumption({
            record: rec,
            rawToken: approvalToken,
            operationType: opType,
            studentId,
            amount: entryAmt,
            targetId: boundTargetId,
            payloadHash: expectedHash,
            nowMs: Date.now()
          });
          if (!check.valid) {
            if (check.code === 'EXPIRED' && rec.status === 'APPROVED') {
              tx.set(reqRef, { status: 'EXPIRED', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
            }
            return { ok: false, status: 403, code: check.code, error: check.error || 'Primary Admin approval token rejected.' };
          }
          const nowMs = Date.now();
          const nowIso = new Date(nowMs).toISOString();
          tx.set(
            reqRef,
            {
              status: 'CONSUMED',
              consumedAtMs: nowMs,
              consumedAtIso: nowIso,
              consumedByUid: adminUser.uid,
              consumedByEmail: adminUser.email,
              updatedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );
          verifiedApproval = {
            requestId: approvalRequestId,
            operationType: opType,
            approvedByUid: rec.approvedByUid,
            approvedByName: rec.approvedByName,
            consumedAtIso: nowIso
          };
        }

        const actorName = String(adminUser.userData?.fullName || adminUser.email || 'Administrator');
        tx.set(cashRef, {
          status: 'CANCELLED',
          cancelledAt: FieldValue.serverTimestamp(),
          cancelledAtIso: new Date().toISOString(),
          cancelledBy: actorName,
          cancelledByEmail: adminUser.email,
          cancellationReason: reason || 'Cash register entry cancelled with administrator verification',
          physicalPostingStatus: 'Correction Required',
          ...(verifiedApproval ? { approvalRequestId: verifiedApproval.requestId } : {}),
          updatedAt: FieldValue.serverTimestamp()
        }, { merge: true });
        return { ok: true, status: 200, prev: cur, actorName, verifiedApproval };
      });

      if (!txRes.ok) {
        return res.status(txRes.status).json({ error: (txRes as any).error, code: (txRes as any).code });
      }

      const prev = (txRes as any).prev;
      const verifiedApproval = (txRes as any).verifiedApproval;
      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: (txRes as any).actorName,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'cash_ledger',
        targetId,
        studentName: String(prev.category || 'Cash Register Entry'),
        action: 'TRANSACTION_CANCELLED',
        category: 'fee_governance',
        previousValue: `Type: ${prev.type || 'Expense'} | Category: ${prev.category} | Amount: NRs. ${Number(prev.amount || 0).toLocaleString()}`,
        newValue: 'CASH REGISTER ENTRY MARKED CANCELLED (IMMUTABLE AUDIT PRESERVED)',
        afterState: {
          status: 'CANCELLED',
          ...(verifiedApproval ? { verifiedApproval } : {})
        },
        result: 'SUCCESS',
        reason: reason || 'Cash register entry cancelled with authorization',
        includeLedger: true
      });
      return res.json({ success: true, verifiedApproval });
    } catch (err: any) {
      console.error('[CASH_LEDGER] cancel error:', err);
      return res.status(500).json({ error: 'Failed to cancel cash ledger entry.' });
    }
  });

  // 3g. Server-Authoritative Daily Cash Closing & Variance Enforcement (P1-FIN-02)
  app.post('/api/fees/daily-closing/submit', rateLimiter(30, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;
      const body = req.body || {};
      const rawDateBS = String(body.dateBS || '').trim();
      const canonicalDateBS = canonicalizeServerBSDateYMD(rawDateBS) || rawDateBS.replace(/[^0-9-]/g, '');
      if (!canonicalDateBS || !/^\d{4}-\d{2}-\d{2}$/.test(canonicalDateBS)) {
        return res.status(400).json({ code: 'INVALID_BS_DATE', error: 'Valid BS Date (YYYY-MM-DD) is required for daily cash closing.' });
      }

      const todayBsDateYMD = formatBSDateYMD(new Date());
      if (todayBsDateYMD && /^\d{4}-\d{2}-\d{2}$/.test(todayBsDateYMD) && canonicalDateBS > todayBsDateYMD) {
        return res.status(400).json({
          code: 'FUTURE_DATE_NOT_ALLOWED',
          error: `Cannot close future business date ${canonicalDateBS} (current BS date is ${todayBsDateYMD}).`
        });
      }

      const rawOpeningInput = body.openingCashBalance !== undefined && body.openingCashBalance !== null && body.openingCashBalance !== ''
        ? body.openingCashBalance
        : (body.openingCash !== undefined && body.openingCash !== null && body.openingCash !== '' ? body.openingCash : 0);
      const parsedOpening = Number(rawOpeningInput);
      if (!Number.isFinite(parsedOpening) || !Number.isInteger(parsedOpening) || parsedOpening < 0) {
        return res.status(400).json({
          code: 'INVALID_WHOLE_NPR_INTEGER',
          error: 'Opening cash balance must be a non-negative whole NPR integer.'
        });
      }
      const rawOpening = parsedOpening;

      const denomsInput = body.denominations && typeof body.denominations === 'object' ? body.denominations : null;
      const denomNotes = [1000, 500, 100, 50, 20, 10, 5, 2, 1] as const;
      const cleanDenominations: Record<string, number> = {};
      let denomSum = 0;
      let hasAnyDenomKey = false;
      for (const note of denomNotes) {
        const hasKey = Boolean(denomsInput && Object.prototype.hasOwnProperty.call(denomsInput, String(note)));
        if (hasKey) hasAnyDenomKey = true;
        const rawNoteCnt = hasKey ? Number((denomsInput as any)[note]) : 0;
        if (!Number.isFinite(rawNoteCnt) || !Number.isInteger(rawNoteCnt) || rawNoteCnt < 0) {
          return res.status(400).json({
            code: 'INVALID_WHOLE_NPR_INTEGER',
            error: `Denomination count for NPR ${note} must be a non-negative whole integer.`
          });
        }
        cleanDenominations[String(note)] = rawNoteCnt;
        denomSum += note * rawNoteCnt;
      }
      const hasCoinsKey = Boolean(denomsInput && Object.prototype.hasOwnProperty.call(denomsInput, 'coins'));
      const rawCoinsAmt = hasCoinsKey ? Number((denomsInput as any).coins) : 0;
      if (!Number.isFinite(rawCoinsAmt) || !Number.isInteger(rawCoinsAmt) || rawCoinsAmt < 0) {
        return res.status(400).json({
          code: 'INVALID_WHOLE_NPR_INTEGER',
          error: 'Coins amount must be a non-negative whole NPR integer.'
        });
      }
      if (rawCoinsAmt > 0) cleanDenominations.coins = rawCoinsAmt;
      denomSum += rawCoinsAmt;

      const hasClientCounted = body.countedActualCash !== undefined && body.countedActualCash !== null && body.countedActualCash !== '';
      const clientCounted = hasClientCounted ? Number(body.countedActualCash) : null;
      if (clientCounted !== null && (!Number.isFinite(clientCounted) || !Number.isInteger(clientCounted) || clientCounted < 0)) {
        return res.status(400).json({
          code: 'INVALID_WHOLE_NPR_INTEGER',
          error: 'Counted actual cash must be a non-negative whole NPR integer.'
        });
      }
      if (hasAnyDenomKey && denomSum > 0 && clientCounted !== null && clientCounted !== denomSum) {
        return res.status(400).json({
          code: 'DENOMINATION_MISMATCH',
          error: `Denomination total (NPR ${denomSum}) does not match countedActualCash (NPR ${clientCounted}).`
        });
      }
      const countedActualCash = (hasAnyDenomKey && (denomSum > 0 || clientCounted === null))
        ? denomSum
        : Math.max(0, clientCounted ?? 0);

      const varianceExplanation = String(body.varianceExplanation || '').trim().slice(0, 500);
      const handoverNote = String(body.handoverNote || '').trim().slice(0, 500);
      const handedOverTo = String(body.handedOverTo || '').trim().slice(0, 150);
      const approvalRequestId = String(body.approvalRequestId || body.primaryApprovalRequestId || body.requestId || '').trim();
      const approvalToken = String(body.approvalToken || body.primaryApprovalToken || '').trim();

      const db = resolveServerDb();
      // Query authoritative transactions, refund_records, and cash_ledger to compute server-side expectedClosingCash
      const [txSnap, refundSnap, ledgerSnap] = await Promise.all([
        db.collection('transactions').get(),
        db.collection('refund_records').get(),
        db.collection('cash_ledger').get()
      ]);

      let grossFeeCashCollections = 0;
      let collectionCount = 0;
      txSnap.docs.forEach((d: any) => {
        const txData = d.data() || {};
        const st = String(txData.status || 'SUCCESS').toUpperCase();
        if (st === 'CANCELLED' || st === 'VOID' || st === 'VOIDED') return;
        const txDateRaw = String(txData.dateBS || txData.date || '').trim();
        const txDateCanonical = canonicalizeServerBSDateYMD(txDateRaw);
        if (txDateCanonical !== canonicalDateBS && txDateRaw !== rawDateBS && txDateRaw !== canonicalDateBS) return;
        const tendered = Math.max(0, Math.round(Number(txData.cashTendered ?? txData.cashReceived ?? txData.amountPaid ?? txData.amount ?? 0)));
        const changeRet = Math.max(0, Math.round(Number(txData.changeReturned ?? txData.excessReturned ?? 0)));
        const netRetained = Math.max(0, tendered - changeRet);
        if (netRetained > 0) {
          grossFeeCashCollections += netRetained;
          collectionCount += 1;
        }
      });

      let refundsOutflow = 0;
      let refundCount = 0;
      refundSnap.docs.forEach((d: any) => {
        const rf = d.data() || {};
        const st = String(rf.status || 'COMPLETED').toUpperCase();
        // Counter excess returns (RETURNED_TO_GUARDIAN) are already deducted above via changeReturned
        if (st === 'CANCELLED' || st === 'REJECTED' || rf.type === 'EXCESS_CASH_RETURN' || st === 'RETURNED_TO_GUARDIAN') return;
        const rDateRaw = String(rf.refundDateBS || rf.dateBS || rf.date || '').trim();
        const rDateCanonical = canonicalizeServerBSDateYMD(rDateRaw);
        if (rDateCanonical !== canonicalDateBS && rDateRaw !== rawDateBS && rDateRaw !== canonicalDateBS) return;
        const amt = Math.max(0, Math.round(Number(rf.refundAmount ?? rf.amount ?? 0)));
        if (amt > 0) {
          refundsOutflow += amt;
          refundCount += 1;
        }
      });

      let pettyCashOutflow = 0;
      let pettyCashCount = 0;
      ledgerSnap.docs.forEach((d: any) => {
        const ex = d.data() || {};
        const st = String(ex.status || 'ACTIVE').toUpperCase();
        if (st === 'CANCELLED' || st === 'VOID' || st === 'DELETED') return;
        if (String(ex.type || 'Expense') !== 'Expense') return;
        const cat = String(ex.category || '');
        if (cat === 'Fee Refund' || cat === 'Excess Return to Guardian' || ex.entryKind === 'REFUND_OUTFLOW') return;
        const eDateRaw = String(ex.dateBS || ex.date || ex.canonicalDateYMD || '').trim();
        const eDateCanonical = canonicalizeServerBSDateYMD(eDateRaw);
        if (eDateCanonical !== canonicalDateBS && eDateRaw !== rawDateBS && eDateRaw !== canonicalDateBS) return;
        const amt = Math.max(0, Math.round(Number(ex.amount ?? ex.expenseAmount ?? 0)));
        if (amt > 0) {
          pettyCashOutflow += amt;
          pettyCashCount += 1;
        }
      });

      const expectedClosingCash = rawOpening + grossFeeCashCollections - refundsOutflow - pettyCashOutflow;
      const variance = countedActualCash - expectedClosingCash;

      if (variance !== 0 && !varianceExplanation) {
        return res.status(400).json({
          code: 'VARIANCE_EXPLANATION_REQUIRED',
          error: 'Variance explanation is required when counted cash differs from authoritative expected closing cash.',
          expectedClosingCash,
          countedActualCash,
          variance
        });
      }

      const closingRef = db.collection('daily_cash_closings').doc(canonicalDateBS);
      const legacyClosingRef = rawDateBS && rawDateBS !== canonicalDateBS && !rawDateBS.includes('/')
        ? db.collection('daily_cash_closings').doc(rawDateBS)
        : null;
      const reqRef = approvalRequestId ? db.collection('fee_approval_requests').doc(approvalRequestId) : null;
      const actorName = String(adminUser.userData?.fullName || adminUser.email || 'Administrator');

      const txRes = await db.runTransaction(async (tx: any) => {
        const [existingSnap, legacyExistingSnap, reqSnap] = await Promise.all([
          tx.get(closingRef),
          legacyClosingRef ? tx.get(legacyClosingRef) : Promise.resolve(null),
          reqRef ? tx.get(reqRef) : Promise.resolve(null)
        ]);
        if (
          (existingSnap.exists && isServerDailyClosingLocked(existingSnap.data())) ||
          (legacyExistingSnap?.exists && isServerDailyClosingLocked(legacyExistingSnap.data()))
        ) {
          return {
            ok: false,
            status: 409,
            code: 'DAILY_CASH_ALREADY_CLOSED',
            error: `Daily cash closing for ${canonicalDateBS} is already CLOSED and locked.`
          };
        }

        let primaryApprovedByName = '';
        if (variance !== 0) {
          if (!reqRef || !approvalToken) {
            return {
              ok: false,
              status: 403,
              code: 'PRIMARY_APPROVAL_REQUIRED',
              error: `Server-computed daily cash variance is NPR ${variance} (Expected: NPR ${expectedClosingCash}, Counted: NPR ${countedActualCash}). A bound single-use Primary Admin DAILY_CLOSING_VARIANCE approval token is required.`,
              expectedClosingCash,
              countedActualCash,
              variance
            };
          }
          if (!reqSnap || !reqSnap.exists) {
            return { ok: false, status: 404, code: 'APPROVAL_NOT_FOUND', error: 'Primary Admin approval request not found.' };
          }
          const rec = reqSnap.data() as any;
          const opType = String(rec.operationType || '').trim().toUpperCase();
          if (!['DAILY_CLOSING_VARIANCE', 'DAILY_CASH_REOPEN_OVERRIDE'].includes(opType)) {
            return {
              ok: false,
              status: 403,
              code: 'OPERATION_MISMATCH',
              error: `Approval token operationType "${rec.operationType}" cannot authorize a daily cash closing variance.`
            };
          }
          const absVariance = Math.abs(variance);
          const recAmount = Math.round(Number(rec.amount || 0));
          if (recAmount !== absVariance) {
            return {
              ok: false,
              status: 403,
              code: 'AMOUNT_MISMATCH',
              error: `Approval token amount (NPR ${recAmount}) does not match authoritative server variance magnitude (NPR ${absVariance}).`
            };
          }
          const boundTargetId = String(rec.targetId || canonicalDateBS).trim();
          const canonicalBoundTarget = canonicalizeServerBSDateYMD(boundTargetId) || boundTargetId;
          if (canonicalBoundTarget !== canonicalDateBS && boundTargetId !== canonicalDateBS && boundTargetId !== rawDateBS) {
            return {
              ok: false,
              status: 403,
              code: 'TARGET_MISMATCH',
              error: `Approval token targetId ("${boundTargetId}") does not match closing date "${canonicalDateBS}".`
            };
          }
          const recExtra = rec.extra && typeof rec.extra === 'object' ? rec.extra : {};
          if (recExtra.variance !== undefined && recExtra.variance !== null && Math.round(Number(recExtra.variance)) !== variance) {
            return {
              ok: false,
              status: 403,
              code: 'VARIANCE_SIGN_MISMATCH',
              error: `Approval token signed variance (NPR ${recExtra.variance}) does not match authoritative server variance (NPR ${variance}).`
            };
          }
          if (recExtra.dateBS && canonicalizeServerBSDateYMD(String(recExtra.dateBS)) !== canonicalDateBS) {
            return {
              ok: false,
              status: 403,
              code: 'TARGET_MISMATCH',
              error: `Approval token extra.dateBS ("${recExtra.dateBS}") does not match closing date "${canonicalDateBS}".`
            };
          }
          const studentId = String(rec.studentId ?? '').trim();
          const expectedHash = computeServerApprovalPayloadHash({
            operationType: opType,
            studentId,
            amount: absVariance,
            targetId: boundTargetId,
            extra: recExtra
          });
          const check = validateBoundApprovalConsumption({
            record: rec,
            rawToken: approvalToken,
            operationType: opType,
            studentId,
            amount: absVariance,
            targetId: boundTargetId,
            payloadHash: expectedHash,
            nowMs: Date.now()
          });
          if (!check.valid) {
            if (check.code === 'EXPIRED' && rec.status === 'APPROVED') {
              tx.set(reqRef, { status: 'EXPIRED', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
            }
            return { ok: false, status: 403, code: check.code, error: check.error || 'Primary Admin approval token rejected.' };
          }
          const nowMs = Date.now();
          tx.set(
            reqRef,
            {
              status: 'CONSUMED',
              consumedAtMs: nowMs,
              consumedAtIso: new Date(nowMs).toISOString(),
              consumedByUid: adminUser.uid,
              consumedByEmail: adminUser.email,
              updatedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );
          primaryApprovedByName = String(rec.approvedByName || actorName);
        }

        const nowIso = new Date().toISOString();
        const closingRecord = {
          id: canonicalDateBS,
          dateBS: canonicalDateBS,
          openingCashBalance: rawOpening,
          grossFeeCashCollections,
          refundsOutflow,
          pettyCashOutflow,
          expectedClosingCash,
          countedActualCash,
          variance,
          requiresPrimaryVarianceApproval: variance !== 0,
          collectionCount,
          refundCount,
          pettyCashCount,
          status: 'CLOSED',
          isLocked: true,
          denominations: cleanDenominations,
          varianceExplanation,
          handoverNote,
          handedOverTo,
          closedByUid: adminUser.uid,
          closedByName: actorName,
          closedByEmail: adminUser.email || '',
          closedAtIso: nowIso,
          primaryApprovalRequestId: variance !== 0 ? approvalRequestId : '',
          primaryApprovedByName
        };

        tx.set(closingRef, {
          ...closingRecord,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp()
        });

        return { ok: true, status: 201, closing: closingRecord };
      });

      if (!txRes.ok) {
        return res.status(txRes.status).json({
          error: (txRes as any).error,
          code: (txRes as any).code,
          ...((txRes as any).expectedClosingCash !== undefined
            ? {
                expectedClosingCash: (txRes as any).expectedClosingCash,
                countedActualCash: (txRes as any).countedActualCash,
                variance: (txRes as any).variance
              }
            : {})
        });
      }

      const closing = (txRes as any).closing;
      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'daily_cash_closing',
        targetId: canonicalDateBS,
        action: 'DAILY_CASH_CLOSED',
        category: 'daily_cash_closing',
        newValue: `Date: ${canonicalDateBS} | Opening: NPR ${closing.openingCashBalance} | Expected: NPR ${closing.expectedClosingCash} | Counted: NPR ${closing.countedActualCash} | Variance: NPR ${closing.variance}`,
        afterState: {
          dateBS: canonicalDateBS,
          openingCashBalance: closing.openingCashBalance,
          grossFeeCashCollections: closing.grossFeeCashCollections,
          refundsOutflow: closing.refundsOutflow,
          pettyCashOutflow: closing.pettyCashOutflow,
          expectedClosingCash: closing.expectedClosingCash,
          countedActualCash: closing.countedActualCash,
          variance: closing.variance,
          status: closing.status,
          isLocked: true,
          primaryApprovalRequestId: closing.primaryApprovalRequestId || ''
        },
        result: 'SUCCESS',
        reason: varianceExplanation || handoverNote || `Closed daily cash drawer for ${canonicalDateBS}`,
        includeLedger: true
      });

      return res.status(201).json({ success: true, closing });
    } catch (err: any) {
      console.error('[DAILY_CASH_CLOSING] submit error:', err);
      return res.status(500).json({ error: 'Failed to submit daily cash closing.' });
    }
  });

  // 3h. Server-Authoritative Physical Cash Fee Payment Execution (P1-FIN-03 & P1-FIN-04)
  app.post('/api/fees/payments/execute-cash', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;
      const body = req.body || {};

      // Enforce strict physical cash-only policy (no QR, eSewa, Khalti, Fonepay, bank, or cheque)
      const rawMethod = body.method ?? body.paymentMethod;
      if (rawMethod !== undefined && rawMethod !== null && String(rawMethod).trim() !== '') {
        if (String(rawMethod).trim().toLowerCase() !== 'cash') {
          return res.status(400).json({
            code: 'CASH_ONLY_POLICY_VIOLATION',
            error: `Payment method "${String(rawMethod)}" is not allowed. Shikshantar Academy accepts physical cash payments only.`
          });
        }
      }

      const isWholeNonNegInt = (val: unknown): boolean => {
        if (val === undefined || val === null || typeof val === 'boolean') return false;
        if (typeof val === 'number') return Number.isFinite(val) && Number.isInteger(val) && val >= 0;
        if (typeof val === 'string') {
          const t = val.trim();
          return /^[0-9]+$/.test(t) && Number.isSafeInteger(Number(t));
        }
        return false;
      };
      const toInt = (val: unknown): number => (isWholeNonNegInt(val) ? Number(String(val).trim()) : 0);

      const rawCash = body.cashTendered !== undefined ? body.cashTendered : body.cashCollection;
      if (!isWholeNonNegInt(rawCash)) {
        return res.status(400).json({
          code: 'INVALID_CASH_TENDERED',
          error: `Invalid Cash Tendered: "${String(rawCash)}". Cash amounts must be whole integer Nepalese Rupees.`
        });
      }
      if (!isWholeNonNegInt(body.netPayable)) {
        return res.status(400).json({
          code: 'INVALID_NET_PAYABLE',
          error: `Invalid Net Payable: "${String(body.netPayable)}". Net payable must be a valid whole integer NPR amount.`
        });
      }
      if (body.amountApplied !== undefined && body.amountApplied !== null && body.amountApplied !== '' && !isWholeNonNegInt(body.amountApplied)) {
        return res.status(400).json({
          code: 'INVALID_AMOUNT_APPLIED',
          error: `Invalid Amount Applied: "${String(body.amountApplied)}". Must be a whole integer NPR amount.`
        });
      }
      if (body.existingAdvanceToConsume !== undefined && body.existingAdvanceToConsume !== null && body.existingAdvanceToConsume !== '' && !isWholeNonNegInt(body.existingAdvanceToConsume)) {
        return res.status(400).json({
          code: 'INVALID_ADVANCE_AMOUNT',
          error: `Invalid Existing Advance Amount: "${String(body.existingAdvanceToConsume)}". Must be a whole integer NPR amount.`
        });
      }
      if (body.baseAmount !== undefined && body.baseAmount !== null && body.baseAmount !== '' && !isWholeNonNegInt(body.baseAmount)) {
        return res.status(400).json({
          code: 'INVALID_WHOLE_NPR_INTEGER',
          error: `Invalid Base Amount: "${String(body.baseAmount)}". Must be a whole integer NPR amount.`
        });
      }
      if (Array.isArray(body.additionalCharges)) {
        for (const ch of body.additionalCharges) {
          if (!isWholeNonNegInt(ch?.amount ?? 0)) {
            return res.status(400).json({
              code: 'INVALID_WHOLE_NPR_INTEGER',
              error: `Invalid Additional Charge amount: "${String(ch?.amount)}". Must be a whole integer NPR amount.`
            });
          }
        }
      }
      if (Array.isArray(body.discounts)) {
        for (const dc of body.discounts) {
          if (!isWholeNonNegInt(dc?.amount ?? 0)) {
            return res.status(400).json({
              code: 'INVALID_WHOLE_NPR_INTEGER',
              error: `Invalid Discount amount: "${String(dc?.amount)}". Must be a whole integer NPR amount.`
            });
          }
        }
      }

      const studentObj = body.student && typeof body.student === 'object' ? body.student : {};
      const studentId = String(studentObj.id || body.studentId || '').trim();
      if (!studentId || studentId.includes('/')) {
        return res.status(400).json({ code: 'INVALID_STUDENT_ID', error: 'Valid student.id is required for cash payment execution.' });
      }

      const rawReceiptNo = String(body.receiptNo || '').trim();
      const cleanReceipt = rawReceiptNo.toUpperCase().replace(/[^A-Z0-9_-]/g, '');
      if (!cleanReceipt) {
        return res.status(400).json({ code: 'INVALID_RECEIPT_NO', error: 'A valid Receipt Number is required for cash payment execution.' });
      }

      const cashTendered = toInt(rawCash);
      const clientNetPayable = toInt(body.netPayable);
      const requestedExistingAdvance = body.applyExistingAdvance
        ? toInt(body.existingAdvanceToConsume ?? studentObj.advanceBalance ?? 0)
        : toInt(body.existingAdvanceToConsume ?? 0);

      if (cashTendered <= 0 && requestedExistingAdvance <= 0) {
        return res.status(400).json({
          code: 'NON_POSITIVE_PAYMENT',
          error: 'Cash Tendered (or Existing Advance Applied) must be a positive whole integer greater than 0.'
        });
      }

      const now = new Date();
      const todayBsDate = formatBSDate(now);
      const todayBsDateYMD = formatBSDateYMD(now);
      const requestedDateRaw = String(body.businessDateBS || body.dateBS || '').trim();
      let bsDate = todayBsDate;
      let bsDateYMD = todayBsDateYMD;
      if (requestedDateRaw) {
        const canonicalRequested = canonicalizeServerBSDateYMD(requestedDateRaw);
        if (!canonicalRequested || !/^\d{4}-\d{2}-\d{2}$/.test(canonicalRequested)) {
          return res.status(400).json({
            code: 'INVALID_BS_DATE',
            error: `Invalid BS payment date "${requestedDateRaw}". Expected YYYY-MM-DD (e.g. 2083-01-15).`
          });
        }
        if (canonicalRequested > todayBsDateYMD) {
          return res.status(400).json({
            code: 'FUTURE_DATE_NOT_ALLOWED',
            error: `Cannot record cash payment for future BS date ${canonicalRequested} (today is ${todayBsDateYMD}).`
          });
        }
        bsDate = requestedDateRaw;
        bsDateYMD = canonicalRequested;
      }

      const bsYear = getBSYearMonthDate(now).year;
      const cleanYear = String(body.academicYear || body.prefilledBillData?.academicYear || bsYear).replace(/\D/g, '') || String(bsYear);
      const operatorName = String(adminUser.userData?.fullName || body.operatorName || adminUser.email || 'Admin Fee Desk');
      const operatorUid = adminUser.uid;

      const txId = `TXN_${cleanReceipt}`;
      const paymentGroupId = String(body.paymentGroupId || `PAY_${cleanReceipt}`).trim();
      const db = resolveServerDb();
      const txDocRef = db.collection('transactions').doc(txId);
      const receiptLockRef = db.collection('payment_receipt_locks').doc(cleanReceipt);
      const cashLedgerDocRef = db.collection('cash_ledger').doc(`LEDGER_${cleanReceipt}`);
      const closingCandidateIds = Array.from(
        new Set(
          [bsDateYMD, bsDate, requestedDateRaw]
            .map((v) => String(v || '').trim())
            .filter((v) => Boolean(v) && !v.includes('/'))
        )
      );
      const approvalRequestId = String(body.primaryApprovalRequestId || body.approvalRequestId || '').trim();
      const approvalToken = String(body.primaryApprovalToken || body.approvalToken || '').trim();
      const approvalReqRef = approvalRequestId ? db.collection('fee_approval_requests').doc(approvalRequestId) : null;
      const rawBillId = String(body.prefilledBillData?.id || '').trim();
      if (rawBillId && rawBillId.includes('/')) {
        return res.status(400).json({ code: 'INVALID_BILL_ID', error: 'Invalid prefilledBillData.id.' });
      }
      const billDocRef = rawBillId ? db.collection('remitBills').doc(rawBillId) : null;

      // Phase 1 (Pre-transaction discovery): locate authoritative studentFees & active student_advances refs
      const [preStudentFeesSnap, preAdvSnap] = await Promise.all([
        db.collection('studentFees').where('studentId', '==', studentId).get(),
        requestedExistingAdvance > 0
          ? db.collection('student_advances').where('studentId', '==', studentId).where('status', '==', 'ACTIVE').get()
          : Promise.resolve({ docs: [] as any[] })
      ]);

      const preStudentFeeRefs: Array<{ id: string; ref: any }> = [];
      (preStudentFeesSnap.docs || []).forEach((d: any) => {
        if (d?.id && d?.ref) preStudentFeeRefs.push({ id: d.id, ref: d.ref });
      });

      const activeAdvanceRefs: Array<{ id: string; ref: any; createdAtMs: number }> = [];
      (preAdvSnap.docs || []).forEach((d: any) => {
        const data = d.data() || {};
        const rem = toInt(data.remainingCredit ?? data.remainingBalance ?? data.amount ?? 0);
        if (rem > 0) {
          const tsMs = data.createdAt?.seconds ? data.createdAt.seconds * 1000 : new Date(data.dateBS || 0).getTime() || 0;
          activeAdvanceRefs.push({ id: d.id, ref: d.ref, createdAtMs: tsMs });
        }
      });
      activeAdvanceRefs.sort((a, b) => a.createdAtMs - b.createdAtMs);

      const normalizeFeeTypeSrv = (raw: string): string => {
        const lower = String(raw || '').toLowerCase();
        if (lower.includes('tuition') || lower.includes('monthly')) return 'Tuition Fee';
        if (lower.includes('transport') || lower.includes('bus')) return 'Transportation Fee';
        if (lower.includes('exam') || lower.includes('terminal')) return 'Examination Fee';
        if (lower.includes('admission')) return 'Admission Fee';
        if (lower.includes('annual')) return 'Annual Fee';
        if (lower.includes('computer')) return 'Computer Fee';
        return String(raw || 'Tuition Fee').trim();
      };
      const normalizeMonthSrv = (m: string): string => {
        const clean = String(m || '').trim().toLowerCase();
        if (clean.includes('asar') || clean.includes('ashad')) return 'Ashadh';
        const found = NEPALI_MONTHS.find((nm) => nm.toLowerCase() === clean);
        return found || String(m || 'Baisakh').trim();
      };
      const monthSortIndex = (m: string): number => {
        const norm = normalizeMonthSrv(m);
        const idx = NEPALI_MONTHS.indexOf(norm);
        return idx === -1 ? -1 : idx;
      };

      const txOutcome = await db.runTransaction(async (tx: any) => {
        // Phase 2: STRICT ALL-READS-FIRST inside transaction
        const [
          existingTxSnap,
          existingLockSnap,
          closingSnaps,
          approvalReqSnap,
          studentSnap,
          billDocSnap,
          advSnaps,
          liveFeeSnaps
        ] = await Promise.all([
          tx.get(txDocRef),
          tx.get(receiptLockRef),
          Promise.all(closingCandidateIds.map((cid) => tx.get(db.collection('daily_cash_closings').doc(cid)))),
          approvalReqRef ? tx.get(approvalReqRef) : Promise.resolve(null),
          tx.get(db.collection('users').doc(studentId)),
          billDocRef ? tx.get(billDocRef) : Promise.resolve(null),
          Promise.all(activeAdvanceRefs.map((adv) => tx.get(adv.ref))),
          Promise.all(preStudentFeeRefs.map((sf) => tx.get(sf.ref)))
        ]);

        if (existingTxSnap.exists || existingLockSnap.exists) {
          return {
            ok: false,
            status: 409,
            code: 'DUPLICATE_RECEIPT',
            error: `Duplicate transaction detected for Receipt ${rawReceiptNo}. Operation cancelled.`
          };
        }

        if (!studentSnap.exists) {
          return {
            ok: false,
            status: 404,
            code: 'STUDENT_NOT_FOUND',
            error: `Student record "${studentId}" does not exist.`
          };
        }

        const studentData = studentSnap.data() || {};
        const studentRole = String(studentData.role || 'student').trim().toLowerCase();
        if (studentRole !== 'student') {
          return {
            ok: false,
            status: 400,
            code: 'INVALID_STUDENT_TARGET',
            error: `Target user "${studentId}" has role "${studentRole}", not "student".`
          };
        }

        let liveBillData: Record<string, any> | null = null;
        let authoritativeBillTotal = 0;
        let authoritativeBillPrevPaid = 0;
        let authoritativeBillDue = 0;
        if (billDocRef) {
          if (!billDocSnap || !billDocSnap.exists) {
            return {
              ok: false,
              status: 404,
              code: 'REMIT_BILL_NOT_FOUND',
              error: `Remit bill "${rawBillId}" was not found.`
            };
          }
          liveBillData = billDocSnap.data() || {};
          if (String(liveBillData.studentId || '').trim() !== studentId) {
            return {
              ok: false,
              status: 403,
              code: 'BILL_STUDENT_MISMATCH',
              error: `Remit bill "${rawBillId}" does not belong to student "${studentId}".`
            };
          }
          const billStatusLower = String(liveBillData.status || '').trim().toLowerCase();
          if (['void', 'cancelled', 'deleted'].includes(billStatusLower)) {
            return {
              ok: false,
              status: 409,
              code: 'BILL_VOIDED',
              error: `Remit bill "${rawBillId}" has status "${liveBillData.status}" and cannot be settled.`
            };
          }
          authoritativeBillTotal = toInt(liveBillData.totalAmount ?? liveBillData.amount ?? 0);
          authoritativeBillPrevPaid = toInt(liveBillData.paidAmount ?? 0);
          authoritativeBillDue = Math.max(0, authoritativeBillTotal - authoritativeBillPrevPaid);
          if (authoritativeBillDue <= 0 || billStatusLower === 'paid') {
            return {
              ok: false,
              status: 409,
              code: 'BILL_ALREADY_PAID',
              error: `Remit bill "${rawBillId}" is already fully paid.`
            };
          }
        }

        // Build authoritative live studentFees map strictly from Firestore studentFees docs
        const liveFeeMap = new Map<string, {
          id: string;
          ref: any;
          exists: boolean;
          academicYear: string;
          month: string;
          type: string;
          totalFee: number;
          paidAmount: number;
          dueAmount: number;
          status: string;
          remitBillId: string | null;
        }>();

        for (let i = 0; i < preStudentFeeRefs.length; i++) {
          const snap = liveFeeSnaps[i];
          if (!snap || !snap.exists) continue;
          const d = snap.data() || {};
          const fStatus = String(d.status || 'due').trim().toLowerCase();
          if (['void', 'cancelled', 'deleted'].includes(fStatus)) continue;
          const rawTotal = toInt(d.totalFee ?? d.amount ?? 0);
          const rawPaid = toInt(d.paidAmount ?? 0);
          const effectiveTotal = rawTotal > 0 ? rawTotal : rawPaid + toInt(d.dueAmount ?? 0);
          const effectiveDue = Math.max(0, effectiveTotal - rawPaid);
          liveFeeMap.set(preStudentFeeRefs[i].id, {
            id: preStudentFeeRefs[i].id,
            ref: preStudentFeeRefs[i].ref,
            exists: true,
            academicYear: String(d.academicYear || cleanYear).replace(/\D/g, '') || cleanYear,
            month: String(d.month || 'Current').trim(),
            type: String(d.type || 'Tuition Fee').trim(),
            totalFee: effectiveTotal,
            paidAmount: rawPaid,
            dueAmount: effectiveDue,
            status: effectiveDue === 0 ? 'paid' : (rawPaid > 0 ? 'partial' : 'due'),
            remitBillId: d.remitBillId ? String(d.remitBillId) : null
          });
        }

        const liveFeesList = Array.from(liveFeeMap.values()).sort((a, b) => {
          const aIsBack = a.month.toLowerCase().includes('previous') || a.type.toLowerCase().includes('arrear');
          const bIsBack = b.month.toLowerCase().includes('previous') || b.type.toLowerCase().includes('arrear');
          if (aIsBack && !bIsBack) return -1;
          if (!aIsBack && bIsBack) return 1;
          const yrCmp = String(a.academicYear).localeCompare(String(b.academicYear));
          if (yrCmp !== 0) return yrCmp;
          return monthSortIndex(a.month) - monthSortIndex(b.month);
        });

        // Resolve target studentFees to allocate (authoritative Firestore docs first; synthesize only missing docs & tx.get them before any write)
        const selectedFeeIds = new Set<string>();
        const dueFeesToAllocate: Array<{
          id: string;
          ref: any;
          academicYear: string;
          month: string;
          type: string;
          totalFee: number;
          paidAmount: number;
          dueAmount: number;
          remitBillId: string | null;
        }> = [];
        const syntheticCandidates: Array<{
          id: string;
          ref: any;
          academicYear: string;
          month: string;
          type: string;
          totalFee: number;
          remitBillId: string | null;
        }> = [];

        const pushUniqueLiveFee = (fee: typeof liveFeesList[number]) => {
          if (fee.dueAmount <= 0 || selectedFeeIds.has(fee.id)) return;
          selectedFeeIds.add(fee.id);
          dueFeesToAllocate.push({
            id: fee.id,
            ref: fee.ref,
            academicYear: fee.academicYear,
            month: fee.month,
            type: fee.type,
            totalFee: fee.totalFee,
            paidAmount: fee.paidAmount,
            dueAmount: fee.dueAmount,
            remitBillId: fee.remitBillId
          });
        };

        if (liveBillData && billDocRef) {
          // 1. Prefer live studentFees already linked via remitBillId
          const linkedFees = liveFeesList.filter((f) => f.remitBillId === billDocRef.id && f.dueAmount > 0);
          linkedFees.forEach(pushUniqueLiveFee);

          // 2. If linked fees did not cover the bill, match authoritative liveBillData.itemizedCharges against live studentFees
          const billYear = String(liveBillData.academicYear || cleanYear).replace(/\D/g, '') || cleanYear;
          const itemizedCharges = Array.isArray(liveBillData.itemizedCharges) ? liveBillData.itemizedCharges : [];
          if (dueFeesToAllocate.length === 0 && itemizedCharges.length > 0) {
            let billMonths: string[] = Array.isArray(liveBillData.coveredMonths) ? liveBillData.coveredMonths : [];
            if (!billMonths.length && liveBillData.billingPeriod) {
              const bp = String(liveBillData.billingPeriod);
              billMonths = NEPALI_MONTHS.filter((m) => bp.toLowerCase().includes(m.toLowerCase()));
            }
            if (!billMonths.length) billMonths = ['Baisakh', 'Jestha', 'Ashadh'];

            itemizedCharges.forEach((item: any) => {
              const itemName = String(item.name || item.title || item.itemName || 'Fee');
              const isBackDues = itemName.includes('Arrears') || itemName.includes('Outstanding') || itemName.includes('Back Dues');
              const fType = normalizeFeeTypeSrv(itemName);
              const itemAmount = toInt(item.total ?? item.amount ?? item.rate ?? 0);
              const monthlyRate = item.rate && isWholeNonNegInt(item.rate)
                ? toInt(item.rate)
                : (billMonths.length ? Math.round(itemAmount / billMonths.length) : itemAmount);

              if (isBackDues) {
                const olderFees = liveFeesList.filter((f) => f.dueAmount > 0 && !billMonths.some((bm) => normalizeMonthSrv(bm) === normalizeMonthSrv(f.month)));
                if (olderFees.length > 0) {
                  olderFees.forEach(pushUniqueLiveFee);
                } else if (itemAmount > 0) {
                  const synthId = `${studentId}_${billYear}_BackDues_${billDocRef.id}`;
                  if (!selectedFeeIds.has(synthId)) {
                    selectedFeeIds.add(synthId);
                    syntheticCandidates.push({
                      id: synthId,
                      ref: db.collection('studentFees').doc(synthId),
                      academicYear: billYear,
                      month: 'Previous Dues',
                      type: 'Previous Arrears / Back Dues',
                      totalFee: itemAmount,
                      remitBillId: billDocRef.id
                    });
                  }
                }
              } else {
                billMonths.forEach((mName) => {
                  const existing = liveFeesList.find(
                    (f) => normalizeMonthSrv(f.month) === normalizeMonthSrv(mName) && normalizeFeeTypeSrv(f.type) === fType && f.dueAmount > 0
                  );
                  if (existing) {
                    pushUniqueLiveFee(existing);
                  } else if (monthlyRate > 0) {
                    const synthId = `${studentId}_${billYear}_${mName.replace(/\s+/g, '')}_${fType.replace(/\s+/g, '')}`;
                    if (!selectedFeeIds.has(synthId)) {
                      selectedFeeIds.add(synthId);
                      syntheticCandidates.push({
                        id: synthId,
                        ref: db.collection('studentFees').doc(synthId),
                        academicYear: billYear,
                        month: mName,
                        type: fType,
                        totalFee: monthlyRate,
                        remitBillId: billDocRef.id
                      });
                    }
                  }
                });
              }
            });
          }
        } else {
          // Direct counter ledger payment: allocate strictly against live unpaid studentFees docs
          liveFeesList.filter((f) => f.dueAmount > 0).forEach(pushUniqueLiveFee);

          // Only if the student has zero live unpaid studentFees docs in Firestore, synthesize deterministic doc(s) from authoritative user rates
          if (dueFeesToAllocate.length === 0) {
            const tuitionRate = toInt(studentData.monthlyFee ?? body.baseAmount ?? 0);
            const transportRate = toInt(studentData.transportFee ?? 0);
            const targetMonth = body.selectedMonth ? String(body.selectedMonth).trim() : 'Baisakh';
            if (tuitionRate > 0) {
              const synthId = `${studentId}_${cleanYear}_${targetMonth.replace(/\s+/g, '')}_TuitionFee`;
              selectedFeeIds.add(synthId);
              syntheticCandidates.push({
                id: synthId,
                ref: db.collection('studentFees').doc(synthId),
                academicYear: cleanYear,
                month: targetMonth,
                type: 'Tuition Fee',
                totalFee: tuitionRate,
                remitBillId: null
              });
            }
            if (transportRate > 0) {
              const synthId = `${studentId}_${cleanYear}_${targetMonth.replace(/\s+/g, '')}_TransportationFee`;
              selectedFeeIds.add(synthId);
              syntheticCandidates.push({
                id: synthId,
                ref: db.collection('studentFees').doc(synthId),
                academicYear: cleanYear,
                month: targetMonth,
                type: 'Transportation Fee',
                totalFee: transportRate,
                remitBillId: null
              });
            }
          }
        }

        // Still inside READ phase: tx.get any synthesized studentFees docs not already read in Batch 1
        if (syntheticCandidates.length > 0) {
          const synthSnaps = await Promise.all(syntheticCandidates.map((sc) => tx.get(sc.ref)));
          for (let i = 0; i < syntheticCandidates.length; i++) {
            const sc = syntheticCandidates[i];
            const snap = synthSnaps[i];
            if (snap && snap.exists) {
              const d = snap.data() || {};
              const fStatus = String(d.status || 'due').trim().toLowerCase();
              if (['void', 'cancelled', 'deleted'].includes(fStatus)) continue;
              const rawTotal = toInt(d.totalFee ?? d.amount ?? sc.totalFee);
              const rawPaid = toInt(d.paidAmount ?? 0);
              const effTotal = rawTotal > 0 ? rawTotal : rawPaid + toInt(d.dueAmount ?? sc.totalFee);
              const effDue = Math.max(0, effTotal - rawPaid);
              if (effDue > 0) {
                dueFeesToAllocate.push({
                  id: sc.id,
                  ref: sc.ref,
                  academicYear: String(d.academicYear || sc.academicYear).replace(/\D/g, '') || sc.academicYear,
                  month: String(d.month || sc.month),
                  type: String(d.type || sc.type),
                  totalFee: effTotal,
                  paidAmount: rawPaid,
                  dueAmount: effDue,
                  remitBillId: d.remitBillId ? String(d.remitBillId) : sc.remitBillId
                });
              }
            } else {
              dueFeesToAllocate.push({
                id: sc.id,
                ref: sc.ref,
                academicYear: sc.academicYear,
                month: sc.month,
                type: sc.type,
                totalFee: sc.totalFee,
                paidAmount: 0,
                dueAmount: sc.totalFee,
                remitBillId: sc.remitBillId
              });
            }
          }
        }

        // Resolve live FIFO active advances strictly from Batch 1 reads
        const liveAdvances: Array<{ id: string; ref: any; data: any; remainingCredit: number }> = [];
        let totalLiveAdvanceAvailable = 0;
        for (let i = 0; i < activeAdvanceRefs.length; i++) {
          const adv = activeAdvanceRefs[i];
          const aSnap = advSnaps[i];
          if (aSnap && aSnap.exists) {
            const aData = aSnap.data() || {};
            const rem = toInt(aData.remainingCredit ?? aData.remainingBalance ?? aData.amount ?? 0);
            if (aData.status === 'ACTIVE' && rem > 0) {
              liveAdvances.push({ id: adv.id, ref: adv.ref, data: aData, remainingCredit: rem });
              totalLiveAdvanceAvailable += rem;
            }
          }
        }

        // Authoritative netPayable: for Remit Bills, always bind to live bill dueAmount (never trust tampered client netPayable)
        const authoritativeNetPayable = liveBillData ? authoritativeBillDue : clientNetPayable;
        const effectiveAdvanceToConsume = Math.min(requestedExistingAdvance, totalLiveAdvanceAvailable, authoritativeNetPayable);
        const remainingPayableAfterAdvance = Math.max(0, authoritativeNetPayable - effectiveAdvanceToConsume);
        const excessDecision = body.excessDecision === 'ADVANCE' || body.excessDecision === 'RETURN' ? body.excessDecision : null;

        let cashAppliedToCurrentDues = Math.min(cashTendered, remainingPayableAfterAdvance);
        if (body.amountApplied !== undefined && body.amountApplied !== null && body.amountApplied !== '') {
          const requestedTotalApplied = toInt(body.amountApplied);
          const requestedCashPart = Math.max(0, requestedTotalApplied - effectiveAdvanceToConsume);
          cashAppliedToCurrentDues = Math.min(requestedCashPart, cashTendered, remainingPayableAfterAdvance);
        }
        const amountApplied = effectiveAdvanceToConsume + cashAppliedToCurrentDues;
        const excessCash = Math.max(0, cashTendered - cashAppliedToCurrentDues);
        const isExcess = excessCash > 0;
        const remainingOutstanding = Math.max(0, authoritativeNetPayable - amountApplied);

        if (isExcess && !excessDecision) {
          return {
            ok: false,
            status: 400,
            code: 'EXCESS_DECISION_REQUIRED',
            error: 'Cash tendered exceeds Net Payable. Please select an overpayment decision (Return as Change or Credit as Advance) before confirming payment.'
          };
        }

        const changeReturned = isExcess && excessDecision === 'RETURN' ? excessCash : 0;
        const advanceCreated = isExcess && excessDecision === 'ADVANCE' ? excessCash : 0;
        const breakdown = {
          netPayable: authoritativeNetPayable,
          cashTendered,
          existingAdvanceConsumed: effectiveAdvanceToConsume,
          cashAppliedToCurrentDues,
          amountApplied,
          changeReturned,
          remainingOutstanding,
          excessAmount: excessCash,
          advanceCreated,
          isPartial: remainingOutstanding > 0 && amountApplied > 0,
          isExact: remainingOutstanding === 0 && excessCash === 0 && amountApplied > 0,
          isExcess
        };

        // Closed-day enforcement (ALL validation before writes)
        let isDayClosed = false;
        for (const cSnap of closingSnaps) {
          if (cSnap.exists && isServerDailyClosingLocked(cSnap.data())) {
            isDayClosed = true;
            break;
          }
        }

        let closedDayApprovedByName = '';
        if (isDayClosed) {
          if (!approvalReqRef || !approvalToken || !approvalReqSnap || !approvalReqSnap.exists) {
            return {
              ok: false,
              status: 403,
              code: 'DAILY_CASH_CLOSED',
              error: `DAILY_CASH_CLOSED: The cash register for ${bsDateYMD || bsDate} (${bsDate}) is already CLOSED/LOCKED. A verified single-use Primary Admin approval token and requestId are required before recording additional cash transactions for this date.`
            };
          }
          const reqData = approvalReqSnap.data() as Record<string, any>;
          const reqOperationType = String(reqData.operationType || '').trim().toUpperCase();
          if (!['DAILY_CASH_REOPEN_OVERRIDE', 'POST_CLOSING_PAYMENT', 'BACKDATED_MUTATION'].includes(reqOperationType)) {
            return {
              ok: false,
              status: 403,
              code: 'OPERATION_MISMATCH',
              error: `OPERATION_MISMATCH: Primary Admin approval token is bound to operationType "${reqData.operationType}", which cannot authorize a closed-day cash payment.`
            };
          }
          if (String(reqData.studentId || '').trim() !== studentId) {
            return {
              ok: false,
              status: 403,
              code: 'STUDENT_MISMATCH',
              error: 'STUDENT_MISMATCH: Primary Admin approval token is bound to a different student.'
            };
          }
          const approvedAmount = Math.round(Number(reqData.amount || 0));
          if (approvedAmount !== breakdown.amountApplied && approvedAmount !== cashTendered) {
            return {
              ok: false,
              status: 403,
              code: 'AMOUNT_MISMATCH',
              error: `AMOUNT_MISMATCH: Primary Admin approval token amount (NPR ${approvedAmount}) does not match payment amount (NPR ${breakdown.amountApplied} / tendered NPR ${cashTendered}).`
            };
          }
          const reqTargetId = String(reqData.targetId || '').trim();
          const validTargets = new Set(
            [cleanReceipt, rawReceiptNo, rawBillId, bsDateYMD, bsDate].filter(Boolean)
          );
          if (!reqTargetId || !validTargets.has(reqTargetId)) {
            return {
              ok: false,
              status: 403,
              code: 'TARGET_MISMATCH',
              error: `TARGET_MISMATCH: Primary Admin approval token targetId ("${reqTargetId}") does not match receipt/bill/date.`
            };
          }
          const reqExtra = reqData.extra && typeof reqData.extra === 'object' ? reqData.extra : {};
          if (reqExtra.dateBS && canonicalizeServerBSDateYMD(String(reqExtra.dateBS)) !== bsDateYMD) {
            return {
              ok: false,
              status: 403,
              code: 'TARGET_MISMATCH',
              error: `TARGET_MISMATCH: Primary Admin approval token date ("${reqExtra.dateBS}") does not match payment date "${bsDateYMD}".`
            };
          }
          const expectedHash = computeServerApprovalPayloadHash({
            operationType: reqOperationType,
            studentId,
            amount: approvedAmount,
            targetId: reqTargetId,
            extra: body.primaryApprovalExtra ?? reqExtra
          });
          const check = validateBoundApprovalConsumption({
            record: reqData as any,
            rawToken: approvalToken,
            operationType: reqOperationType,
            studentId,
            amount: approvedAmount,
            targetId: reqTargetId,
            payloadHash: expectedHash,
            nowMs: Date.now()
          });
          if (!check.valid) {
            if (check.code === 'EXPIRED' && reqData.status === 'APPROVED') {
              tx.set(approvalReqRef, { status: 'EXPIRED', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
            }
            return { ok: false, status: 403, code: check.code, error: `${check.code}: ${check.error || 'Primary Admin approval token rejected.'}` };
          }
          closedDayApprovedByName = String(reqData.approvedByName || 'Primary Admin');
        }

        // Phase 3: ALL WRITES ATOMICALLY TOGETHER
        if (isDayClosed && approvalReqRef) {
          const consumedNowMs = Date.now();
          tx.set(
            approvalReqRef,
            {
              status: 'CONSUMED',
              consumedAtMs: consumedNowMs,
              consumedAtIso: new Date(consumedNowMs).toISOString(),
              consumedByUid: operatorUid,
              consumedByName: operatorName,
              consumedByTransactionId: txId,
              updatedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );
        }

        // Consume active advances in FIFO order
        const consumedAdvances: Array<{
          advanceId: string;
          receiptNo: string;
          amount: number;
          previousRemaining: number;
          newRemaining: number;
        }> = [];
        let advanceStillNeeded = breakdown.existingAdvanceConsumed;
        for (const adv of liveAdvances) {
          if (advanceStillNeeded <= 0) break;
          const take = Math.min(adv.remainingCredit, advanceStillNeeded);
          if (take <= 0) continue;
          const newRem = adv.remainingCredit - take;
          consumedAdvances.push({
            advanceId: adv.id,
            receiptNo: String(adv.data.receiptNo || ''),
            amount: take,
            previousRemaining: adv.remainingCredit,
            newRemaining: newRem
          });
          advanceStillNeeded -= take;
        }

        const authoritativeStudentName = String(studentData.fullName || studentData.name || studentObj.fullName || studentObj.name || '');
        const authoritativeStudentClass = String(studentData.class || studentData.studentClass || studentObj.class || '');
        const authoritativeStudentRoll = String(studentData.rollNumber || studentData.roll || studentObj.rollNumber || studentObj.roll || '-');
        const permanentStudentId =
          studentData.permanentStudentId || studentData.studentId || studentObj.permanentStudentId || studentObj.studentId || null;

        // Waterfall allocation strictly across authoritative live studentFees
        let remainingToApply = Math.min(breakdown.amountApplied, authoritativeNetPayable);
        const allocations: any[] = [];

        for (const fee of dueFeesToAllocate) {
          if (remainingToApply <= 0) break;
          const feeDue = fee.dueAmount;
          if (feeDue <= 0) continue;

          const allocated = Math.min(feeDue, remainingToApply);
          remainingToApply -= allocated;

          const newPaid = fee.paidAmount + allocated;
          const newDue = Math.max(0, fee.totalFee - newPaid);
          const newStatus = newDue === 0 ? 'paid' : 'partial';

          allocations.push({
            feeId: fee.id,
            month: fee.month || 'Current',
            type: fee.type || 'Tuition Fee',
            allocatedAmount: allocated,
            amount: allocated,
            previousDue: feeDue,
            remainingDue: newDue,
            status: newStatus
          });

          tx.set(
            fee.ref,
            {
              studentId,
              permanentStudentId,
              academicYear: fee.academicYear,
              studentName: authoritativeStudentName,
              month: fee.month || 'Current',
              type: fee.type || 'Tuition Fee',
              totalFee: fee.totalFee,
              paidAmount: newPaid,
              dueAmount: newDue,
              status: newStatus,
              transactionId: txId,
              receiptNo: rawReceiptNo,
              remitBillId: rawBillId || fee.remitBillId || null,
              ledgerPageNo: body.handwrittenLedgerNo || studentData.physicalFolioPageNo || 'MAIN-LEDGER',
              isHandwrittenMode: Boolean(body.isHandwrittenMode),
              handwrittenReceiptSerial: String(body.handwrittenReceiptSerial || ''),
              handwrittenSignVerified: Boolean(body.handwrittenSignVerified),
              paidAt: now.toISOString(),
              updatedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );
        }

        if (billDocRef && liveBillData) {
          const newBillPaid = Math.min(authoritativeBillTotal, authoritativeBillPrevPaid + breakdown.amountApplied);
          const newBillDue = Math.max(0, authoritativeBillTotal - newBillPaid);
          const isFullyPaid = newBillDue === 0;
          tx.set(
            billDocRef,
            {
              status: isFullyPaid ? 'paid' : (newBillPaid > 0 ? 'partial' : 'pending'),
              paidAmount: newBillPaid,
              dueAmount: newBillDue,
              transactionId: txId,
              paidAt: bsDate,
              paidAtBS: bsDateYMD,
              updatedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );
        }

        const currentAdv = toInt(studentData.advanceBalance || 0);
        let advanceDelta = -breakdown.existingAdvanceConsumed;

        for (const ca of consumedAdvances) {
          const advItem = liveAdvances.find((a) => a.id === ca.advanceId);
          if (advItem) {
            tx.set(
              advItem.ref,
              {
                remainingCredit: ca.newRemaining,
                remainingBalance: ca.newRemaining,
                status: ca.newRemaining === 0 ? 'CONSUMED' : 'ACTIVE',
                lastConsumedAt: FieldValue.serverTimestamp(),
                lastConsumedByTransactionId: txId,
                updatedAt: FieldValue.serverTimestamp()
              },
              { merge: true }
            );
          }
        }

        let advanceDocId: string | null = null;
        let refundDocId: string | null = null;
        const approverRemarks = String(body.adminRemarks || '').trim();

        if (breakdown.isExcess) {
          if (excessDecision === 'ADVANCE') {
            const advRef = db.collection('student_advances').doc(`ADV_${cleanReceipt}`);
            advanceDocId = advRef.id;
            advanceDelta += breakdown.excessAmount;
            tx.set(advRef, {
              studentId,
              permanentStudentId,
              studentName: authoritativeStudentName,
              class: authoritativeStudentClass,
              rollNumber: authoritativeStudentRoll,
              academicYear: cleanYear,
              amount: breakdown.excessAmount,
              remainingCredit: breakdown.excessAmount,
              remainingBalance: breakdown.excessAmount,
              sourceTransactionId: txId,
              paymentGroupId,
              receiptNo: rawReceiptNo,
              status: 'ACTIVE',
              approvedByName: operatorName,
              adminRemarks: approverRemarks || 'Excess cash payment credited to advance ledger',
              dateBS: bsDateYMD,
              displayDateBS: bsDate,
              physicalPostingStatus: 'Pending',
              createdAt: FieldValue.serverTimestamp()
            });
          } else if (excessDecision === 'RETURN') {
            const refDoc = db.collection('refund_records').doc(`REF_${cleanReceipt}`);
            refundDocId = refDoc.id;
            tx.set(refDoc, {
              studentId,
              permanentStudentId,
              studentName: authoritativeStudentName,
              class: authoritativeStudentClass,
              academicYear: cleanYear,
              amount: breakdown.excessAmount,
              refundAmount: breakdown.excessAmount,
              sourceTransactionId: txId,
              receiptNo: rawReceiptNo,
              sourceReceiptNo: rawReceiptNo,
              type: 'EXCESS_CASH_RETURN',
              status: 'RETURNED_TO_GUARDIAN',
              approvedBy: operatorName,
              reason: approverRemarks || 'Excess cash returned to guardian at counter',
              dateBS: bsDateYMD,
              refundDateBS: bsDateYMD,
              physicalPostingStatus: 'Pending',
              timestamp: FieldValue.serverTimestamp()
            });

            const refundLedgerRef = db.collection('cash_ledger').doc(`LEDGER_REF_${cleanReceipt}`);
            tx.set(refundLedgerRef, {
              type: 'Expense',
              entryKind: 'REFUND_OUTFLOW',
              status: 'ACTIVE',
              date: bsDate,
              dateBS: bsDateYMD,
              academicYear: cleanYear,
              amount: breakdown.excessAmount,
              category: 'Excess Return to Guardian',
              remarks: `Excess Cash Returned for Receipt #${rawReceiptNo} (${authoritativeStudentName}) | Approved by: ${operatorName}`,
              recordedBy: operatorName,
              operatorUid,
              transactionId: txId,
              sourceTransactionId: txId,
              paymentGroupId,
              receiptNo: rawReceiptNo,
              physicalPostingStatus: 'Pending',
              timestamp: FieldValue.serverTimestamp()
            });
          }
        }

        if (advanceDelta !== 0) {
          tx.set(
            db.collection('users').doc(studentId),
            {
              advanceBalance: Math.max(0, currentAdv + advanceDelta),
              updatedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );
        }

        tx.set(receiptLockRef, {
          receiptNo: rawReceiptNo,
          cleanReceipt,
          transactionId: txId,
          studentId,
          studentName: authoritativeStudentName,
          amount: breakdown.amountApplied,
          cashTendered,
          dateBS: bsDateYMD,
          createdAt: FieldValue.serverTimestamp()
        });

        const baseRemarks = String(body.remarks || '').trim() || `Cash Fee Settlement for ${authoritativeStudentName || studentId}`;
        const fullRemarks = baseRemarks.includes('Collected by:')
          ? baseRemarks
          : `${baseRemarks} | Collected by: ${operatorName}`;

        const additionalCharges = Array.isArray(body.additionalCharges)
          ? body.additionalCharges.map((ch: any) => ({ purpose: String(ch?.purpose || ''), amount: toInt(ch?.amount) }))
          : [];
        const discounts = Array.isArray(body.discounts)
          ? body.discounts.map((dc: any) => ({ purpose: String(dc?.purpose || ''), amount: toInt(dc?.amount) }))
          : [];

        tx.set(txDocRef, {
          id: txId,
          paymentGroupId,
          sourceTransactionId: txId,
          transactionType: 'FEE_PAYMENT',
          academicYear: cleanYear,
          date: bsDate,
          dateBS: bsDateYMD,
          receipt: rawReceiptNo,
          receiptNo: rawReceiptNo,
          studentId,
          permanentStudentId,
          studentName: authoritativeStudentName,
          class: authoritativeStudentClass,
          rollNo: authoritativeStudentRoll,
          amount: breakdown.amountApplied,
          cashTendered,
          cashReceived: cashTendered,
          changeReturned: breakdown.changeReturned,
          existingAdvanceConsumed: breakdown.existingAdvanceConsumed,
          advanceConsumed: breakdown.existingAdvanceConsumed,
          consumedAdvances,
          netPayable: authoritativeNetPayable,
          amountApplied: breakdown.amountApplied,
          remainingOutstanding: breakdown.remainingOutstanding,
          excessAmount: breakdown.excessAmount,
          excessDecision,
          advanceCreated: breakdown.advanceCreated,
          excessReturned: excessDecision === 'RETURN' ? breakdown.excessAmount : 0,
          advanceDocId,
          refundDocId,
          paymentCategory: body.paymentCategory || 'monthly',
          customNumberOfMonths: body.paymentCategory === 'custom' ? toInt(body.customNumberOfMonths || 1) : null,
          selectedMonth: body.selectedMonth || null,
          baseTuition: toInt(body.baseAmount),
          additionalCharges,
          discounts,
          method: 'Cash',
          collectedBy: operatorName,
          createdBy: operatorName,
          creatorUid: operatorUid,
          status: 'SUCCESS',
          allocations,
          remarks: fullRemarks,
          ledgerPageNo: body.handwrittenLedgerNo || studentData.physicalFolioPageNo || '',
          physicalRegisterNo: studentData.physicalRegisterNo || null,
          physicalFolioPageNo: studentData.physicalFolioPageNo || null,
          physicalPostingStatus: 'Pending',
          isHandwrittenMode: Boolean(body.isHandwrittenMode),
          handwrittenReceiptSerial: String(body.handwrittenReceiptSerial || ''),
          handwrittenSignVerified: Boolean(body.handwrittenSignVerified),
          remitBillId: rawBillId || null,
          closedDayApprovalRequestId: isDayClosed ? approvalRequestId : '',
          closedDayApprovedByName: isDayClosed ? closedDayApprovedByName : '',
          createdAtIso: now.toISOString(),
          timestamp: FieldValue.serverTimestamp()
        });

        if (cashTendered > 0) {
          tx.set(cashLedgerDocRef, {
            type: 'Income',
            date: bsDate,
            dateBS: bsDateYMD,
            academicYear: cleanYear,
            amount: cashTendered,
            category: 'Fee Collection',
            status: 'ACTIVE',
            transactionId: txId,
            sourceTransactionId: txId,
            paymentGroupId,
            relatedTransactionId: rawReceiptNo,
            receiptNo: rawReceiptNo,
            studentId,
            permanentStudentId,
            physicalPostingStatus: 'Pending',
            remarks: `Receipt #${rawReceiptNo} for ${authoritativeStudentName} (Class ${authoritativeStudentClass}) • Tendered: NRs. ${cashTendered.toLocaleString()} • Applied: NRs. ${breakdown.amountApplied.toLocaleString()}`,
            collectedBy: operatorName,
            recordedBy: operatorName,
            operatorUid,
            timestamp: FieldValue.serverTimestamp()
          });
        }

        const opId = paymentGroupId || `OP_PAY_${txId}`;
        return {
          ok: true,
          status: 201,
          currentAdv,
          authoritativeNetPayable,
          authoritativeStudentName,
          authoritativeStudentClass,
          closedDayApprovalRequestId: isDayClosed ? approvalRequestId : '',
          fullRemarks,
          result: {
            transactionId: txId,
            receiptNo: rawReceiptNo,
            breakdown,
            allocations,
            consumedAdvances,
            advanceDocId,
            refundDocId,
            auditLogId: opId
          }
        };
      });

      if (!txOutcome.ok) {
        return res.status(txOutcome.status).json({ error: (txOutcome as any).error, code: (txOutcome as any).code });
      }

      const r = (txOutcome as any).result;
      const authNetPayable = (txOutcome as any).authoritativeNetPayable;
      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: operatorName,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'transaction',
        targetId: r.transactionId,
        studentId,
        studentName: String((txOutcome as any).authoritativeStudentName || studentObj.fullName || studentObj.name || ''),
        studentClass: String((txOutcome as any).authoritativeStudentClass || studentObj.class || ''),
        academicYear: cleanYear,
        action: 'FEE_PAYMENT',
        category: 'financial',
        previousValue: `Net Payable: NRs. ${authNetPayable.toLocaleString()} | Advance Balance: NRs. ${(txOutcome as any).currentAdv.toLocaleString()}`,
        newValue: `Cash Tendered: NRs. ${cashTendered.toLocaleString()} | Advance Used: NRs. ${r.breakdown.existingAdvanceConsumed.toLocaleString()} | Applied: NRs. ${r.breakdown.amountApplied.toLocaleString()} | Change: NRs. ${r.breakdown.changeReturned.toLocaleString()}`,
        afterState: {
          transactionId: r.transactionId,
          receiptNo: r.receiptNo,
          dateBS: bsDateYMD,
          academicYear: cleanYear,
          netPayable: authNetPayable,
          cashTendered,
          existingAdvanceConsumed: r.breakdown.existingAdvanceConsumed,
          amountApplied: r.breakdown.amountApplied,
          changeReturned: r.breakdown.changeReturned,
          advanceCreated: r.breakdown.advanceCreated,
          allocationsCount: r.allocations.length,
          closedDayApprovalRequestId: (txOutcome as any).closedDayApprovalRequestId || '',
          status: 'SUCCESS'
        },
        result: 'SUCCESS',
        reason: (txOutcome as any).fullRemarks,
        includeLedger: true
      });

      return res.status(201).json({ success: true, result: r });
    } catch (err: any) {
      console.error('[CASH_PAYMENT] execute-cash error:', err);
      return res.status(500).json({ error: err?.message || 'Failed to execute cash fee payment.' });
    }
  });

  // 3i. Server-Authoritative Family Consolidated Cash Fee Payment Execution (Phase 10 Step 4 / NEW-01)
  app.post('/api/fees/payments/execute-family-cash', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;
      const body = req.body || {};

      // Enforce strict physical cash-only policy (no QR, eSewa, Khalti, Fonepay, bank, or cheque)
      const rawMethod = body.method ?? body.paymentMethod;
      if (rawMethod !== undefined && rawMethod !== null && String(rawMethod).trim() !== '') {
        if (String(rawMethod).trim().toLowerCase() !== 'cash') {
          return res.status(400).json({
            code: 'CASH_ONLY_POLICY_VIOLATION',
            error: `Payment method "${String(rawMethod)}" is not allowed. Shikshantar Academy accepts physical cash payments only.`
          });
        }
      }

      const isWholeNonNegInt = (val: unknown): boolean => {
        if (val === undefined || val === null || typeof val === 'boolean') return false;
        if (typeof val === 'number') return Number.isFinite(val) && Number.isInteger(val) && val >= 0 && Number.isSafeInteger(val);
        if (typeof val === 'string') {
          const t = val.trim();
          return /^[0-9]+$/.test(t) && Number.isSafeInteger(Number(t));
        }
        return false;
      };
      const toInt = (val: unknown): number => (isWholeNonNegInt(val) ? Number(String(val).trim()) : 0);

      // Strict whole-integer NPR validation for cashTendered
      if (!isWholeNonNegInt(body.cashTendered)) {
        return res.status(400).json({
          code: 'INVALID_WHOLE_NPR_INTEGER',
          error: `Invalid Cash Tendered "${String(body.cashTendered)}". Cash amounts must be non-negative whole integer Nepalese Rupees (NPR).`
        });
      }
      const cashTendered = toInt(body.cashTendered);
      const applyExistingAdvance = Boolean(body.applyExistingAdvance);
      if (!applyExistingAdvance && cashTendered <= 0) {
        return res.status(400).json({
          code: 'NON_POSITIVE_PAYMENT',
          error: 'Cash tendered must be a strictly positive whole integer NPR amount greater than 0.'
        });
      }

      // Extract ordered child document IDs ONLY (never trust client balances, totals, discounts, or bill dues)
      const rawChildInput: unknown[] = Array.isArray(body.childIds)
        ? body.childIds
        : (Array.isArray(body.children) ? body.children.map((c: any) => (typeof c === 'string' ? c : c?.id)) : []);
      if (rawChildInput.length === 0 || rawChildInput.length > 20) {
        return res.status(400).json({
          code: 'INVALID_CHILDREN_LIST',
          error: 'At least 1 and at most 20 valid student IDs are required for family cash payment.'
        });
      }
      const childIds: string[] = [];
      const childIdSet = new Set<string>();
      for (const rawCid of rawChildInput) {
        const cid = String(rawCid || '').trim();
        if (!cid || cid.includes('/') || cid.length > 128) {
          return res.status(400).json({
            code: 'INVALID_CHILD_ID',
            error: `Invalid child student ID "${String(rawCid)}".`
          });
        }
        if (childIdSet.has(cid)) {
          return res.status(400).json({
            code: 'DUPLICATE_CHILD_ID',
            error: `Duplicate child student ID "${cid}" in family payment request.`
          });
        }
        childIdSet.add(cid);
        childIds.push(cid);
      }

      // Validate optional customAllocations (strictly whole non-negative integers for valid child IDs only)
      let requestedCustomAllocations: Record<string, number> | null = null;
      if (body.customAllocations !== undefined && body.customAllocations !== null) {
        if (typeof body.customAllocations !== 'object' || Array.isArray(body.customAllocations)) {
          return res.status(400).json({
            code: 'INVALID_CUSTOM_ALLOCATION',
            error: 'customAllocations must be a key-value map of childId to whole integer NPR amount.'
          });
        }
        const entries = Object.entries(body.customAllocations as Record<string, unknown>);
        if (entries.length > 0) {
          requestedCustomAllocations = {};
          for (const [k, v] of entries) {
            const cleanKey = String(k || '').trim();
            if (!childIdSet.has(cleanKey)) {
              return res.status(400).json({
                code: 'INVALID_CUSTOM_ALLOCATION',
                error: `Custom allocation references unknown child ID "${cleanKey}".`
              });
            }
            const rawVal = v === '' ? 0 : v;
            if (!isWholeNonNegInt(rawVal)) {
              return res.status(400).json({
                code: 'INVALID_WHOLE_NPR_INTEGER',
                error: `Custom allocation for child "${cleanKey}" must be a non-negative whole integer NPR amount.`
              });
            }
            requestedCustomAllocations[cleanKey] = toInt(rawVal);
          }
        }
      }

      // Validate excessDecision & advanceDesignatedChildId
      const rawExcessDecision = body.excessDecision === undefined || body.excessDecision === null || body.excessDecision === ''
        ? null
        : String(body.excessDecision).trim().toUpperCase();
      if (rawExcessDecision !== null && rawExcessDecision !== 'ADVANCE' && rawExcessDecision !== 'RETURN') {
        return res.status(400).json({
          code: 'INVALID_EXCESS_DECISION',
          error: `Invalid excessDecision "${String(body.excessDecision)}". Expected "ADVANCE" or "RETURN".`
        });
      }
      const excessDecision = rawExcessDecision as 'ADVANCE' | 'RETURN' | null;

      const advanceDesignatedChildId = body.advanceDesignatedChildId
        ? String(body.advanceDesignatedChildId).trim()
        : '';
      if (advanceDesignatedChildId && !childIdSet.has(advanceDesignatedChildId)) {
        return res.status(400).json({
          code: 'INVALID_DESIGNATED_CHILD',
          error: `Designated advance child "${advanceDesignatedChildId}" is not part of this family payment.`
        });
      }

      // Validate businessDateBS / dateBS (canonical BS date, never future)
      const now = new Date();
      const todayBsDate = formatBSDate(now);
      const todayBsDateYMD = formatBSDateYMD(now);
      const requestedDateRaw = String(body.businessDateBS || body.dateBS || '').trim();
      let bsDate = todayBsDate;
      let bsDateYMD = todayBsDateYMD;
      if (requestedDateRaw) {
        const canonicalRequested = canonicalizeServerBSDateYMD(requestedDateRaw);
        if (!isValidCanonicalBSDateYMD(canonicalRequested)) {
          return res.status(400).json({
            code: 'INVALID_BS_DATE',
            error: `Invalid BS payment date "${requestedDateRaw}". Expected YYYY-MM-DD (e.g. 2083-01-15) or DD Month YYYY.`
          });
        }
        if (todayBsDateYMD && /^\d{4}-\d{2}-\d{2}$/.test(todayBsDateYMD) && canonicalRequested > todayBsDateYMD) {
          return res.status(400).json({
            code: 'FUTURE_DATE_NOT_ALLOWED',
            error: `Cannot record family cash payment for future BS date ${canonicalRequested} (today is ${todayBsDateYMD}).`
          });
        }
        bsDate = requestedDateRaw;
        bsDateYMD = canonicalRequested;
      }

      const bsYear = getBSYearMonthDate(now).year;
      const yearMatch = String(body.academicYear || '').match(/\b(20[4-9][0-9])\b/);
      const cleanYear = yearMatch ? yearMatch[1] : String(bsYear);
      const academicYearLabel = String(body.academicYear || `${cleanYear}-${Number(cleanYear) + 1} B.S.`).trim().slice(0, 40);

      const rawIdempotencyKey = String(body.idempotencyKey || body.clientRequestId || '').trim();
      const cleanIdempotencyKey = rawIdempotencyKey ? rawIdempotencyKey.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80) : '';
      if (rawIdempotencyKey && !cleanIdempotencyKey) {
        return res.status(400).json({ code: 'INVALID_IDEMPOTENCY_KEY', error: 'Invalid idempotencyKey format.' });
      }

      const explicitReceiptRaw = body.receiptNo !== undefined && body.receiptNo !== null ? String(body.receiptNo).trim() : '';
      if (explicitReceiptRaw && explicitReceiptRaw.includes('/')) {
        return res.status(400).json({ code: 'INVALID_RECEIPT_NO', error: 'Invalid receipt number format.' });
      }

      const approvalRequestId = String(body.approvalRequestId || body.requestId || '').trim();
      const approvalToken = String(body.approvalToken || '').trim();
      const operatorName = String(adminUser.userData?.fullName || adminUser.email || 'Cashier Desk');
      const operatorUid = adminUser.uid;
      const guardianNameInput = String(body.guardianName || '').trim().slice(0, 160);
      const guardianPhoneInput = String(body.guardianPhone || '').trim().slice(0, 40);
      const remarksInput = String(body.remarks || '').trim().slice(0, 500);

      const db = resolveServerDb();
      const closingCandidateIds = Array.from(new Set([bsDateYMD, bsDate].filter(Boolean)));
      const idemLockRef = cleanIdempotencyKey ? db.collection('payment_receipt_locks').doc(`IDEM_${cleanIdempotencyKey}`) : null;
      const seqDocRef = db.collection('document_sequences').doc(`RCP_${cleanYear}`);
      const reqRef = approvalRequestId ? db.collection('fee_approval_requests').doc(approvalRequestId) : null;

      if (explicitReceiptRaw) {
        const cleanExplicit = explicitReceiptRaw.toUpperCase().replace(/[^A-Z0-9_-]/g, '');
        if (!cleanExplicit) {
          return res.status(400).json({ code: 'INVALID_RECEIPT_NO', error: 'A valid Receipt Number is required for family cash payment.' });
        }
      }

      // Pre-discover candidate Firestore document references for all siblings (read-only discovery;
      // every document will be authoritatively re-read inside db.runTransaction before any writes!)
      const preUserSnaps = await Promise.all(childIds.map((cid) => db.collection('users').doc(cid).get()));
      const childIdentityAliases = new Map<string, string[]>();
      for (let i = 0; i < childIds.length; i++) {
        const cid = childIds[i];
        const uData = preUserSnaps[i].exists ? (preUserSnaps[i].data() || {}) : {};
        const aliases = Array.from(
          new Set(
            [cid, String(uData.permanentStudentId || '').trim(), String(uData.studentId || '').trim()].filter(Boolean)
          )
        );
        childIdentityAliases.set(cid, aliases);
      }

      const discoveredBillRefsMap = new Map<string, any>();
      const discoveredFeeRefsMap = new Map<string, any>();
      const discoveredAdvanceRefsMap = new Map<string, any>();

      await Promise.all(
        childIds.map(async (cid) => {
          const aliases = childIdentityAliases.get(cid) || [cid];
          await Promise.all(
            aliases.map(async (aliasId) => {
              const [bSnap, fSnap, aSnap] = await Promise.all([
                db.collection('remitBills').where('studentId', '==', aliasId).get().catch(() => ({ docs: [] })),
                db.collection('studentFees').where('studentId', '==', aliasId).get().catch(() => ({ docs: [] })),
                applyExistingAdvance
                  ? db.collection('student_advances').where('studentId', '==', aliasId).get().catch(() => ({ docs: [] }))
                  : Promise.resolve({ docs: [] })
              ]);
              bSnap.docs.forEach((d: any) => discoveredBillRefsMap.set(d.id, d.ref));
              fSnap.docs.forEach((d: any) => discoveredFeeRefsMap.set(d.id, d.ref));
              aSnap.docs.forEach((d: any) => discoveredAdvanceRefsMap.set(d.id, d.ref));
            })
          );
        })
      );

      // Also discover any studentFees linked to discovered remitBills via remitBillId
      const discoveredBillIds = Array.from(discoveredBillRefsMap.keys());
      await Promise.all(
        discoveredBillIds.map(async (bId) => {
          const linkedSnap = await db.collection('studentFees').where('remitBillId', '==', bId).get().catch(() => ({ docs: [] }));
          linkedSnap.docs.forEach((d: any) => discoveredFeeRefsMap.set(d.id, d.ref));
        })
      );

      const allBillRefs = Array.from(discoveredBillRefsMap.entries()).map(([id, ref]) => ({ id, ref }));
      const allFeeRefs = Array.from(discoveredFeeRefsMap.entries()).map(([id, ref]) => ({ id, ref }));
      const allAdvanceRefs = Array.from(discoveredAdvanceRefsMap.entries()).map(([id, ref]) => ({ id, ref }));

      const NEPALI_MONTHS_FAM = [
        'Baisakh', 'Jestha', 'Ashadh', 'Shrawan', 'Bhadra', 'Ashwin',
        'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'
      ];
      const monthOrderFam = (m: string): number => {
        const lower = String(m || '').toLowerCase();
        const idx = NEPALI_MONTHS_FAM.findIndex((nm) => lower.includes(nm.toLowerCase()));
        return idx >= 0 ? idx : 99;
      };

      const txOutcome = await db.runTransaction(async (tx: any) => {
        // Strict Firestore transaction ordering: ALL reads before ANY writes
        const [
          seqSnap,
          existingIdemSnap,
          closingSnaps,
          reqSnap,
          liveUserSnaps,
          liveBillSnaps,
          liveFeeSnaps,
          liveAdvanceSnaps
        ] = await Promise.all([
          !explicitReceiptRaw ? tx.get(seqDocRef) : Promise.resolve(null),
          idemLockRef ? tx.get(idemLockRef) : Promise.resolve(null),
          Promise.all(closingCandidateIds.map((cid) => tx.get(db.collection('daily_cash_closings').doc(cid)))),
          reqRef ? tx.get(reqRef) : Promise.resolve(null),
          Promise.all(childIds.map((cid) => tx.get(db.collection('users').doc(cid)))),
          Promise.all(allBillRefs.map((b) => tx.get(b.ref))),
          Promise.all(allFeeRefs.map((f) => tx.get(f.ref))),
          Promise.all(allAdvanceRefs.map((a) => tx.get(a.ref)))
        ]);

        // Derive authoritative receipt number atomically (only committed if ALL validations pass!)
        let allocatedNextSeq: number | null = null;
        let rawReceiptNo = explicitReceiptRaw;
        if (!rawReceiptNo) {
          const curLast = seqSnap && seqSnap.exists
            ? Math.max(Number(seqSnap.data()?.lastIssuedSequence || 0), Number(seqSnap.data()?.lastNumber || 0))
            : 0;
          allocatedNextSeq = curLast + 1;
          rawReceiptNo = `RCP-${cleanYear}-${String(allocatedNextSeq).padStart(6, '0')}`;
        }
        const cleanReceipt = rawReceiptNo.toUpperCase().replace(/[^A-Z0-9_-]/g, '');
        const txId = `TXN_${cleanReceipt}`;
        const paymentGroupId = String(body.paymentGroupId || `PAY_${cleanReceipt}`).trim();
        const txDocRef = db.collection('transactions').doc(txId);
        const receiptLockRef = db.collection('payment_receipt_locks').doc(cleanReceipt);
        const cashLedgerDocRef = db.collection('cash_ledger').doc(`LEDGER_${cleanReceipt}`);

        // Still before ANY writes: read receipt uniqueness & transaction lock docs
        const [existingTxSnap, existingLockSnap] = await Promise.all([
          tx.get(txDocRef),
          tx.get(receiptLockRef)
        ]);

        // 1. Concurrency & Duplicate Prevention
        if (existingIdemSnap && existingIdemSnap.exists) {
          return {
            ok: false,
            status: 409,
            code: 'DUPLICATE_FAMILY_PAYMENT',
            error: `Duplicate family cash payment blocked for idempotency key "${cleanIdempotencyKey}".`
          };
        }
        if (existingTxSnap.exists || existingLockSnap.exists) {
          return {
            ok: false,
            status: 409,
            code: 'DUPLICATE_RECEIPT',
            error: `Duplicate transaction detected for Receipt ${rawReceiptNo}. Operation cancelled.`
          };
        }

        // 2. Validate every sibling exists and has role === 'student'
        const liveUsersByChild = new Map<string, { ref: any; data: Record<string, any>; aliases: Set<string> }>();
        for (let i = 0; i < childIds.length; i++) {
          const cid = childIds[i];
          const uSnap = liveUserSnaps[i];
          if (!uSnap || !uSnap.exists) {
            return {
              ok: false,
              status: 404,
              code: 'STUDENT_NOT_FOUND',
              error: `Student record "${cid}" was not found.`
            };
          }
          const uData = uSnap.data() || {};
          const roleLower = String(uData.role || 'student').trim().toLowerCase();
          if (roleLower !== 'student') {
            return {
              ok: false,
              status: 400,
              code: 'INVALID_STUDENT_TARGET',
              error: `Target user "${cid}" has role "${roleLower}", not "student".`
            };
          }
          const aliases = new Set<string>(
            [cid, String(uData.permanentStudentId || '').trim(), String(uData.studentId || '').trim()].filter(Boolean)
          );
          liveUsersByChild.set(cid, { ref: db.collection('users').doc(cid), data: uData, aliases });
        }

        // 3. Reconstruct authoritative live bills, studentFees, and advances per child from Firestore
        interface LiveBillRec {
          id: string;
          ref: any;
          billNo: string;
          academicYear: string;
          totalAmount: number;
          paidAmount: number;
          dueAmount: number;
          createdAtSec: number;
        }
        interface LiveFeeRec {
          id: string;
          ref: any;
          academicYear: string;
          month: string;
          type: string;
          totalFee: number;
          paidAmount: number;
          dueAmount: number;
          remitBillId: string | null;
        }
        interface LiveAdvRec {
          id: string;
          ref: any;
          receiptNo: string;
          remainingCredit: number;
          sortKey: string;
        }
        interface AuthoritativeChildState {
          childId: string;
          permanentStudentId: string;
          name: string;
          className: string;
          currentAdvanceBalance: number;
          liveBills: LiveBillRec[];
          liveFeesByBill: Map<string, LiveFeeRec[]>;
          liveUnbilledFees: LiveFeeRec[];
          liveAdvances: LiveAdvRec[];
          previousYearDue: number;
          currentYearDue: number;
          totalDue: number;
          settlementMode: 'BILLS' | 'FEES';
          advanceConsumed: number;
          consumedAdvances: Array<{ advanceId: string; receiptNo: string; amount: number; previousRemaining: number; newRemaining: number }>;
          remainingCashDue: number;
          previousYearCashDue: number;
          currentYearCashDue: number;
          cashAllocated: number;
        }

        const parsedLiveBills: Array<{ id: string; ref: any; data: Record<string, any> }> = [];
        for (let i = 0; i < allBillRefs.length; i++) {
          const snap = liveBillSnaps[i];
          if (!snap || !snap.exists) continue;
          const d = snap.data() || {};
          const st = String(d.status || 'pending').trim().toLowerCase();
          if (['void', 'cancelled', 'deleted'].includes(st)) continue;
          parsedLiveBills.push({ id: allBillRefs[i].id, ref: allBillRefs[i].ref, data: d });
        }

        const parsedLiveFees: Array<{ id: string; ref: any; data: Record<string, any> }> = [];
        for (let i = 0; i < allFeeRefs.length; i++) {
          const snap = liveFeeSnaps[i];
          if (!snap || !snap.exists) continue;
          const d = snap.data() || {};
          const st = String(d.status || 'due').trim().toLowerCase();
          if (['void', 'cancelled', 'deleted'].includes(st)) continue;
          parsedLiveFees.push({ id: allFeeRefs[i].id, ref: allFeeRefs[i].ref, data: d });
        }

        const parsedLiveAdvances: Array<{ id: string; ref: any; data: Record<string, any> }> = [];
        for (let i = 0; i < allAdvanceRefs.length; i++) {
          const snap = liveAdvanceSnaps[i];
          if (!snap || !snap.exists) continue;
          const d = snap.data() || {};
          const st = String(d.status || 'ACTIVE').trim().toUpperCase();
          if (['CANCELLED', 'VOID', 'REFUNDED', 'CONSUMED'].includes(st)) continue;
          const rem = toInt(d.remainingCredit ?? d.remainingBalance ?? d.amount ?? 0);
          if (rem <= 0) continue;
          parsedLiveAdvances.push({ id: allAdvanceRefs[i].id, ref: allAdvanceRefs[i].ref, data: d });
        }

        const childStates: AuthoritativeChildState[] = [];
        for (const cid of childIds) {
          const userInfo = liveUsersByChild.get(cid)!;
          const uData = userInfo.data;
          const aliases = userInfo.aliases;

          // Authoritative live bills for this child
          const childBills: LiveBillRec[] = [];
          const childBillIdSet = new Set<string>();
          for (const b of parsedLiveBills) {
            const bStuId = String(b.data.studentId || '').trim();
            if (!aliases.has(bStuId)) continue;
            const totalAmt = toInt(b.data.totalAmount ?? b.data.amount ?? 0);
            const paidAmt = toInt(b.data.paidAmount ?? 0);
            const dueAmt = Math.max(0, totalAmt - paidAmt);
            if (dueAmt <= 0) continue;
            const bYrMatch = String(b.data.academicYear || '').match(/\b(20[4-9][0-9])\b/);
            const bYear = bYrMatch ? bYrMatch[1] : cleanYear;
            const createdSec = Number(b.data.createdAt?.seconds || 0);
            childBills.push({
              id: b.id,
              ref: b.ref,
              billNo: String(b.data.billNo || b.id),
              academicYear: bYear,
              totalAmount: totalAmt,
              paidAmount: paidAmt,
              dueAmount: dueAmt,
              createdAtSec: createdSec
            });
            childBillIdSet.add(b.id);
          }
          childBills.sort((a, b) => {
            if (a.academicYear !== b.academicYear) return a.academicYear.localeCompare(b.academicYear);
            if (a.createdAtSec !== b.createdAtSec) return a.createdAtSec - b.createdAtSec;
            return a.id.localeCompare(b.id);
          });

          // Authoritative live studentFees for this child
          const liveFeesByBill = new Map<string, LiveFeeRec[]>();
          const liveUnbilledFees: LiveFeeRec[] = [];
          for (const f of parsedLiveFees) {
            const fStuId = String(f.data.studentId || '').trim();
            const fBillId = f.data.remitBillId ? String(f.data.remitBillId).trim() : null;
            const belongsByStudent = aliases.has(fStuId);
            const belongsByBill = Boolean(fBillId && childBillIdSet.has(fBillId));
            if (!belongsByStudent && !belongsByBill) continue;
            const rawTotal = toInt(f.data.totalFee ?? f.data.amount ?? 0);
            const rawPaid = toInt(f.data.paidAmount ?? 0);
            const effTotal = rawTotal > 0 ? rawTotal : rawPaid + toInt(f.data.dueAmount ?? 0);
            const effDue = Math.max(0, effTotal - rawPaid);
            if (effDue <= 0) continue;
            const fYrMatch = String(f.data.academicYear || '').match(/\b(20[4-9][0-9])\b/);
            const fYear = fYrMatch ? fYrMatch[1] : cleanYear;
            const feeRec: LiveFeeRec = {
              id: f.id,
              ref: f.ref,
              academicYear: fYear,
              month: String(f.data.month || 'Current').trim(),
              type: String(f.data.type || 'Tuition Fee').trim(),
              totalFee: effTotal,
              paidAmount: rawPaid,
              dueAmount: effDue,
              remitBillId: fBillId
            };
            if (fBillId && childBillIdSet.has(fBillId)) {
              if (!liveFeesByBill.has(fBillId)) liveFeesByBill.set(fBillId, []);
              liveFeesByBill.get(fBillId)!.push(feeRec);
            } else {
              liveUnbilledFees.push(feeRec);
            }
          }
          const sortFees = (list: LiveFeeRec[]) =>
            list.sort((a, b) => {
              const aBack = a.month.toLowerCase().includes('previous') || a.type.toLowerCase().includes('arrear');
              const bBack = b.month.toLowerCase().includes('previous') || b.type.toLowerCase().includes('arrear');
              if (aBack && !bBack) return -1;
              if (!aBack && bBack) return 1;
              if (a.academicYear !== b.academicYear) return a.academicYear.localeCompare(b.academicYear);
              const mCmp = monthOrderFam(a.month) - monthOrderFam(b.month);
              if (mCmp !== 0) return mCmp;
              return a.id.localeCompare(b.id);
            });
          liveFeesByBill.forEach((arr) => sortFees(arr));
          sortFees(liveUnbilledFees);

          // Authoritative live advances strictly for THIS child (zero cross-sibling leakage)
          const childAdvances: LiveAdvRec[] = [];
          if (applyExistingAdvance) {
            for (const a of parsedLiveAdvances) {
              const aStuId = String(a.data.studentId || '').trim();
              if (!aliases.has(aStuId)) continue;
              const rem = toInt(a.data.remainingCredit ?? a.data.remainingBalance ?? a.data.amount ?? 0);
              if (rem <= 0) continue;
              childAdvances.push({
                id: a.id,
                ref: a.ref,
                receiptNo: String(a.data.receiptNo || a.data.sourceReceiptNo || ''),
                remainingCredit: rem,
                sortKey: `${String(a.data.dateBS || '9999-99-99')}_${a.id}`
              });
            }
            childAdvances.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
          }

          let previousYearDue = 0;
          let currentYearDue = 0;
          let settlementMode: 'BILLS' | 'FEES' = 'BILLS';

          if (childBills.length > 0) {
            settlementMode = 'BILLS';
            for (const b of childBills) {
              if (b.academicYear < cleanYear) previousYearDue += b.dueAmount;
              else currentYearDue += b.dueAmount;
            }
          } else {
            settlementMode = 'FEES';
            for (const f of liveUnbilledFees) {
              const isPrev =
                f.academicYear < cleanYear ||
                f.month.toLowerCase().includes('previous') ||
                f.type.toLowerCase().includes('arrear');
              if (isPrev) previousYearDue += f.dueAmount;
              else currentYearDue += f.dueAmount;
            }
          }

          const totalDue = previousYearDue + currentYearDue;

          // Consume this child's own existing advances FIFO up to this child's totalDue
          let advBudgetNeeded = totalDue;
          let advanceConsumed = 0;
          const consumedAdvances: AuthoritativeChildState['consumedAdvances'] = [];
          for (const adv of childAdvances) {
            if (advBudgetNeeded <= 0) break;
            const take = Math.min(adv.remainingCredit, advBudgetNeeded);
            if (take <= 0) continue;
            consumedAdvances.push({
              advanceId: adv.id,
              receiptNo: adv.receiptNo,
              amount: take,
              previousRemaining: adv.remainingCredit,
              newRemaining: adv.remainingCredit - take
            });
            advanceConsumed += take;
            advBudgetNeeded -= take;
          }

          // Deduct this child's advance consumption from previousYearDue first, then currentYearDue
          const prevCoveredByAdv = Math.min(previousYearDue, advanceConsumed);
          const currCoveredByAdv = Math.max(0, advanceConsumed - prevCoveredByAdv);
          const previousYearCashDue = Math.max(0, previousYearDue - prevCoveredByAdv);
          const currentYearCashDue = Math.max(0, currentYearDue - currCoveredByAdv);
          const remainingCashDue = previousYearCashDue + currentYearCashDue;

          childStates.push({
            childId: cid,
            permanentStudentId: String(uData.permanentStudentId || uData.studentId || cid),
            name: String(uData.fullName || uData.name || 'Student'),
            className: String(uData.class || uData.studentClass || ''),
            currentAdvanceBalance: toInt(uData.advanceBalance || 0),
            liveBills: childBills,
            liveFeesByBill,
            liveUnbilledFees,
            liveAdvances: childAdvances,
            previousYearDue,
            currentYearDue,
            totalDue,
            settlementMode,
            advanceConsumed,
            consumedAdvances,
            remainingCashDue,
            previousYearCashDue,
            currentYearCashDue,
            cashAllocated: 0
          });
        }

        const totalFamilyPayable = childStates.reduce((s, c) => s + c.totalDue, 0);
        const totalExistingAdvanceConsumed = childStates.reduce((s, c) => s + c.advanceConsumed, 0);
        const netCashPayableAfterAdvance = Math.max(0, totalFamilyPayable - totalExistingAdvanceConsumed);

        if (cashTendered <= 0 && totalExistingAdvanceConsumed <= 0) {
          return {
            ok: false,
            status: 400,
            code: 'NON_POSITIVE_PAYMENT',
            error: 'No cash tendered and no eligible existing advance credit available to settle family dues.'
          };
        }

        // 4. Authoritative Overpayment & Sibling Allocation Computation
        const excessAmount = Math.max(0, cashTendered - netCashPayableAfterAdvance);
        const isExcess = cashTendered > netCashPayableAfterAdvance;
        if (isExcess && !excessDecision) {
          return {
            ok: false,
            status: 400,
            code: 'EXCESS_DECISION_REQUIRED',
            error: `Cash tendered (NPR ${cashTendered}) exceeds authoritative family payable (NPR ${netCashPayableAfterAdvance}) by NPR ${excessAmount}. Please choose RETURN or ADVANCE.`
          };
        }
        if (isExcess && excessDecision === 'ADVANCE' && !advanceDesignatedChildId) {
          return {
            ok: false,
            status: 400,
            code: 'DESIGNATED_CHILD_REQUIRED',
            error: 'Please select which child should receive the advance credit before confirming.'
          };
        }

        const cashBudgetToApply = Math.min(cashTendered, netCashPayableAfterAdvance);

        if (requestedCustomAllocations) {
          let customSum = 0;
          for (const child of childStates) {
            const reqAmt = requestedCustomAllocations[child.childId] ?? 0;
            if (reqAmt > child.remainingCashDue) {
              return {
                ok: false,
                status: 400,
                code: 'CUSTOM_ALLOCATION_EXCEEDS_DUE',
                error: `Custom allocation (NPR ${reqAmt}) for ${child.name} exceeds their authoritative remaining payable due (NPR ${child.remainingCashDue}).`
              };
            }
            child.cashAllocated = reqAmt;
            customSum += reqAmt;
          }
          if (customSum > cashBudgetToApply) {
            return {
              ok: false,
              status: 400,
              code: 'CUSTOM_ALLOCATION_EXCEEDS_CASH',
              error: `Total custom allocations (NPR ${customSum}) exceed cash available to apply (NPR ${cashBudgetToApply}).`
            };
          }
          if (customSum !== cashBudgetToApply) {
            return {
              ok: false,
              status: 400,
              code: 'CUSTOM_ALLOCATION_MISMATCH',
              error: `Total custom allocations (NPR ${customSum}) must equal cash applied to family dues (NPR ${cashBudgetToApply}) with zero unaccounted cash.`
            };
          }
        } else {
          // Canonical Waterfall: Phase 1 previous-year dues across siblings, Phase 2 current-year dues across siblings
          let remainingBudget = cashBudgetToApply;
          for (const child of childStates) {
            if (remainingBudget <= 0) break;
            if (child.previousYearCashDue > 0) {
              const pay = Math.min(remainingBudget, child.previousYearCashDue);
              child.cashAllocated += pay;
              remainingBudget -= pay;
            }
          }
          for (const child of childStates) {
            if (remainingBudget <= 0) break;
            const remForChild = child.remainingCashDue - child.cashAllocated;
            if (remForChild > 0) {
              const pay = Math.min(remainingBudget, remForChild);
              child.cashAllocated += pay;
              remainingBudget -= pay;
            }
          }
        }

        const totalCashApplied = childStates.reduce((s, c) => s + c.cashAllocated, 0);
        const totalAmountApplied = totalCashApplied + totalExistingAdvanceConsumed;
        const changeReturned = isExcess && excessDecision === 'RETURN' ? excessAmount : 0;
        const advanceCreated = isExcess && excessDecision === 'ADVANCE' ? excessAmount : 0;

        // Conservation invariant check: cashTendered === totalCashApplied + changeReturned + advanceCreated
        if (cashTendered !== totalCashApplied + changeReturned + advanceCreated) {
          return {
            ok: false,
            status: 400,
            code: 'CASH_CONSERVATION_VIOLATION',
            error: 'Payment accounting mismatch detected; transaction aborted for financial integrity.'
          };
        }

        // 5. Authoritative Closed-Day & Bound Approval Token Enforcement
        let isDayClosed = false;
        let closedStatusLabel = 'CLOSED';
        for (const cSnap of closingSnaps) {
          if (cSnap.exists && isServerDailyClosingLocked(cSnap.data())) {
            isDayClosed = true;
            closedStatusLabel = String(cSnap.data()?.status || 'LOCKED').toUpperCase();
            break;
          }
        }

        let closedDayApprovedByName = '';
        if (isDayClosed) {
          if (!reqRef || !approvalToken) {
            return {
              ok: false,
              status: 403,
              code: 'DAILY_CASH_CLOSED',
              dateBS: bsDateYMD,
              suggestedTargetId: cleanIdempotencyKey || rawReceiptNo || bsDateYMD,
              error: `Daily cash register for ${bsDate} (${bsDateYMD}) is ${closedStatusLabel} and locked. A bound single-use Primary Admin approval token is required to collect a post-closing family payment.`
            };
          }
          if (!reqSnap || !reqSnap.exists) {
            return { ok: false, status: 404, code: 'APPROVAL_NOT_FOUND', error: 'Primary Admin approval request not found.' };
          }
          const rec = reqSnap.data() as any;
          const opType = String(rec.operationType || '').trim().toUpperCase();
          if (!['POST_CLOSING_PAYMENT', 'DAILY_CASH_REOPEN_OVERRIDE', 'BACKDATED_MUTATION'].includes(opType)) {
            return {
              ok: false,
              status: 403,
              code: 'OPERATION_MISMATCH',
              error: `Approval token operationType "${rec.operationType}" cannot authorize a closed-day family cash payment.`
            };
          }

          const recTargetId = String(rec.targetId || '').trim();
          const validTargets = new Set(
            [rawReceiptNo, cleanReceipt, cleanIdempotencyKey, bsDateYMD, bsDate].filter(Boolean)
          );
          if (!recTargetId || !validTargets.has(recTargetId)) {
            return {
              ok: false,
              status: 403,
              code: 'TARGET_MISMATCH',
              error: `Approval token targetId ("${recTargetId || 'empty'}") does not match this family payment.`
            };
          }
          if (rec.extra && typeof rec.extra === 'object' && rec.extra.dateBS) {
            const extraDateCanonical = canonicalizeServerBSDateYMD(String(rec.extra.dateBS));
            if (extraDateCanonical !== bsDateYMD) {
              return {
                ok: false,
                status: 403,
                code: 'TARGET_MISMATCH',
                error: `Approval token dateBS ("${String(rec.extra.dateBS)}") does not match family payment date "${bsDateYMD}".`
              };
            }
          }

          const recStudentId = String(rec.studentId || '').trim();
          if (recStudentId && !childIdSet.has(recStudentId)) {
            const matchesAnyAlias = childStates.some((c) => liveUsersByChild.get(c.childId)!.aliases.has(recStudentId));
            if (!matchesAnyAlias) {
              return {
                ok: false,
                status: 403,
                code: 'STUDENT_MISMATCH',
                error: `Approval token studentId ("${recStudentId}") does not belong to any sibling in this family payment.`
              };
            }
          }

          const boundAmount = cashTendered > 0 ? cashTendered : totalAmountApplied;
          const expectedHash = computeServerApprovalPayloadHash({
            operationType: opType,
            studentId: recStudentId,
            amount: boundAmount,
            targetId: recTargetId,
            extra: rec.extra && typeof rec.extra === 'object' ? rec.extra : {}
          });
          const check = validateBoundApprovalConsumption({
            record: rec,
            rawToken: approvalToken,
            operationType: opType,
            studentId: recStudentId,
            amount: boundAmount,
            targetId: recTargetId,
            payloadHash: expectedHash,
            nowMs: Date.now()
          });
          if (!check.valid) {
            if (check.code === 'EXPIRED' && rec.status === 'APPROVED') {
              tx.set(reqRef, { status: 'EXPIRED', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
            }
            return { ok: false, status: 403, code: check.code, error: check.error || 'Primary Admin approval token rejected.' };
          }
          const nowMs = Date.now();
          tx.set(
            reqRef,
            {
              status: 'CONSUMED',
              consumedAtMs: nowMs,
              consumedAtIso: new Date(nowMs).toISOString(),
              consumedByUid: adminUser.uid,
              consumedByEmail: adminUser.email,
              updatedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );
          closedDayApprovedByName = String(rec.approvedByName || 'Primary Admin');
        }

        // =====================================================================
        // ALL READS & VALIDATIONS COMPLETE — BEGIN ATOMIC WRITES
        // =====================================================================
        if (allocatedNextSeq !== null) {
          tx.set(
            seqDocRef,
            {
              docType: 'RCP',
              academicYear: `${cleanYear}-${Number(cleanYear) + 1} BS`,
              bsYear: Number(cleanYear),
              lastIssuedSequence: allocatedNextSeq,
              lastNumber: allocatedNextSeq,
              updatedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );
        }

        const firstUserData = liveUsersByChild.get(childIds[0])!.data;
        const authoritativeGuardianName =
          guardianNameInput ||
          String(firstUserData.guardianName || firstUserData.fatherName || 'Guardian').trim();
        const authoritativeGuardianPhone =
          guardianPhoneInput ||
          String(firstUserData.parentPhone || firstUserData.guardianPhone || firstUserData.phone || '').trim();

        const childPaymentDetails: any[] = [];
        const allConsumedAdvances: Array<{
          childId: string;
          advanceId: string;
          receiptNo: string;
          amount: number;
          previousRemaining: number;
          newRemaining: number;
        }> = [];
        const userAdvanceDeltaMap = new Map<string, number>();

        for (const child of childStates) {
          const totalChildApplied = child.cashAllocated + child.advanceConsumed;
          const remainingDue = Math.max(0, child.totalDue - totalChildApplied);
          let childStatus: 'paid' | 'partial' | 'due' | 'zero' = 'due';
          if (child.totalDue === 0) childStatus = 'zero';
          else if (remainingDue === 0) childStatus = 'paid';
          else if (totalChildApplied > 0) childStatus = 'partial';

          const childBillsModified: any[] = [];
          const childFeesModified: any[] = [];
          let childBudget = totalChildApplied;

          if (child.settlementMode === 'BILLS') {
            for (const bill of child.liveBills) {
              if (childBudget <= 0) break;
              const payTowardsBill = Math.min(childBudget, bill.dueAmount);
              if (payTowardsBill <= 0) continue;
              const newPaid = bill.paidAmount + payTowardsBill;
              const newDue = Math.max(0, bill.totalAmount - newPaid);
              const newStatus = newDue === 0 ? 'paid' : (newPaid > 0 ? 'partial' : 'pending');

              tx.set(
                bill.ref,
                {
                  paidAmount: newPaid,
                  dueAmount: newDue,
                  status: newStatus,
                  transactionId: txId,
                  lastPaymentReceiptNo: rawReceiptNo,
                  lastPaymentDateBS: bsDate,
                  paidAt: bsDate,
                  paidAtBS: bsDateYMD,
                  updatedAt: FieldValue.serverTimestamp()
                },
                { merge: true }
              );

              // Synchronize linked studentFees for this bill (waterfall across live due/partial fee docs)
              let feeBudget = payTowardsBill;
              const linkedFees = child.liveFeesByBill.get(bill.id) || [];
              for (const lf of linkedFees) {
                if (feeBudget <= 0) break;
                const applyToFee = Math.min(feeBudget, lf.dueAmount);
                if (applyToFee <= 0) continue;
                const nextLfPaid = lf.paidAmount + applyToFee;
                const nextLfDue = Math.max(0, lf.totalFee - nextLfPaid);
                const nextLfStatus = nextLfDue === 0 ? 'paid' : 'partial';
                tx.set(
                  lf.ref,
                  {
                    paidAmount: nextLfPaid,
                    dueAmount: nextLfDue,
                    status: nextLfStatus,
                    receiptNo: rawReceiptNo,
                    transactionId: txId,
                    paidAt: now.toISOString(),
                    updatedAt: FieldValue.serverTimestamp()
                  },
                  { merge: true }
                );
                childFeesModified.push({
                  feeId: lf.id,
                  month: lf.month,
                  type: lf.type,
                  allocated: applyToFee,
                  previousDue: lf.dueAmount,
                  remainingDue: nextLfDue,
                  status: nextLfStatus
                });
                feeBudget -= applyToFee;
              }

              childBillsModified.push({
                billId: bill.id,
                billNo: bill.billNo,
                allocated: payTowardsBill,
                previousDue: bill.dueAmount,
                remainingDue: newDue,
                status: newStatus
              });
              childBudget -= payTowardsBill;
            }
          } else {
            // Direct studentFees settlement when child has no active remitBills
            for (const lf of child.liveUnbilledFees) {
              if (childBudget <= 0) break;
              const applyToFee = Math.min(childBudget, lf.dueAmount);
              if (applyToFee <= 0) continue;
              const nextLfPaid = lf.paidAmount + applyToFee;
              const nextLfDue = Math.max(0, lf.totalFee - nextLfPaid);
              const nextLfStatus = nextLfDue === 0 ? 'paid' : 'partial';
              tx.set(
                lf.ref,
                {
                  paidAmount: nextLfPaid,
                  dueAmount: nextLfDue,
                  status: nextLfStatus,
                  receiptNo: rawReceiptNo,
                  transactionId: txId,
                  paidAt: now.toISOString(),
                  updatedAt: FieldValue.serverTimestamp()
                },
                { merge: true }
              );
              childFeesModified.push({
                feeId: lf.id,
                month: lf.month,
                type: lf.type,
                allocated: applyToFee,
                previousDue: lf.dueAmount,
                remainingDue: nextLfDue,
                status: nextLfStatus
              });
              childBudget -= applyToFee;
            }
          }

          // Update any consumed student_advances for this child
          for (const ca of child.consumedAdvances) {
            const advObj = child.liveAdvances.find((a) => a.id === ca.advanceId);
            if (advObj) {
              tx.set(
                advObj.ref,
                {
                  remainingCredit: ca.newRemaining,
                  remainingBalance: ca.newRemaining,
                  status: ca.newRemaining === 0 ? 'CONSUMED' : 'ACTIVE',
                  lastConsumedAt: FieldValue.serverTimestamp(),
                  lastConsumedByTransactionId: txId,
                  updatedAt: FieldValue.serverTimestamp()
                },
                { merge: true }
              );
            }
            allConsumedAdvances.push({ childId: child.childId, ...ca });
          }
          if (child.advanceConsumed > 0) {
            userAdvanceDeltaMap.set(child.childId, (userAdvanceDeltaMap.get(child.childId) || 0) - child.advanceConsumed);
          }

          childPaymentDetails.push({
            studentId: child.permanentStudentId,
            studentDocId: child.childId,
            studentName: child.name,
            class: child.className,
            totalDue: child.totalDue,
            cashAllocated: child.cashAllocated,
            advanceConsumed: child.advanceConsumed,
            allocatedAmount: totalChildApplied,
            remainingDue,
            status: childStatus,
            billsModified: childBillsModified,
            feesModified: childFeesModified
          });
        }

        // Handle Overpayment: ADVANCE credit to designated child OR RETURN to guardian
        let advanceDocId: string | null = null;
        let refundDocId: string | null = null;

        if (advanceCreated > 0 && advanceDesignatedChildId) {
          const designatedChild = childStates.find((c) => c.childId === advanceDesignatedChildId)!;
          const advRef = db.collection('student_advances').doc(`ADV_${cleanReceipt}`);
          advanceDocId = advRef.id;
          tx.set(advRef, {
            id: advanceDocId,
            studentId: designatedChild.childId,
            permanentStudentId: designatedChild.permanentStudentId,
            studentName: designatedChild.name,
            class: designatedChild.className,
            guardianName: authoritativeGuardianName,
            amount: advanceCreated,
            remainingCredit: advanceCreated,
            remainingBalance: advanceCreated,
            receiptNo: rawReceiptNo,
            sourceReceiptNo: rawReceiptNo,
            sourceTransactionId: txId,
            sourceTxId: txId,
            paymentGroupId,
            academicYear: cleanYear,
            dateBS: bsDateYMD,
            displayDateBS: bsDate,
            physicalPostingStatus: 'Pending',
            approvedByName: operatorName,
            createdAt: FieldValue.serverTimestamp(),
            status: 'ACTIVE',
            note: `Advance credit from Family Consolidated Payment (${authoritativeGuardianName})`
          });
          userAdvanceDeltaMap.set(
            designatedChild.childId,
            (userAdvanceDeltaMap.get(designatedChild.childId) || 0) + advanceCreated
          );
        } else if (changeReturned > 0 && excessDecision === 'RETURN') {
          const refDoc = db.collection('refund_records').doc(`REF_${cleanReceipt}`);
          refundDocId = refDoc.id;
          const primaryChild = childStates[0];
          tx.set(refDoc, {
            id: refundDocId,
            studentId: primaryChild.childId,
            permanentStudentId: primaryChild.permanentStudentId,
            studentName: authoritativeGuardianName,
            guardianName: authoritativeGuardianName,
            isFamilyPayment: true,
            academicYear: cleanYear,
            amount: changeReturned,
            refundAmount: changeReturned,
            sourceTransactionId: txId,
            receiptNo: rawReceiptNo,
            sourceReceiptNo: rawReceiptNo,
            type: 'EXCESS_CASH_RETURN',
            status: 'RETURNED_TO_GUARDIAN',
            approvedBy: operatorName,
            reason: `Excess cash returned to guardian at counter for Family Consolidated Payment (${authoritativeGuardianName})`,
            dateBS: bsDateYMD,
            refundDateBS: bsDateYMD,
            physicalPostingStatus: 'Pending',
            timestamp: FieldValue.serverTimestamp()
          });

          const refundLedgerRef = db.collection('cash_ledger').doc(`LEDGER_REF_${cleanReceipt}`);
          tx.set(refundLedgerRef, {
            type: 'Expense',
            entryKind: 'REFUND_OUTFLOW',
            status: 'ACTIVE',
            date: bsDate,
            dateBS: bsDateYMD,
            canonicalDateYMD: bsDateYMD,
            academicYear: cleanYear,
            amount: changeReturned,
            category: 'Excess Return to Guardian',
            remarks: `Excess Cash Returned for Family Receipt #${rawReceiptNo} (${authoritativeGuardianName}) | Approved by: ${operatorName}`,
            recordedBy: operatorName,
            operatorUid,
            transactionId: txId,
            sourceTransactionId: txId,
            paymentGroupId,
            receiptNo: rawReceiptNo,
            isFamilyCollection: true,
            physicalPostingStatus: 'Pending',
            timestamp: FieldValue.serverTimestamp()
          });
        }

        // Apply net advanceBalance delta once per affected sibling user doc
        for (const [cid, delta] of userAdvanceDeltaMap.entries()) {
          if (delta === 0) continue;
          const child = childStates.find((c) => c.childId === cid)!;
          tx.set(
            db.collection('users').doc(cid),
            {
              advanceBalance: Math.max(0, child.currentAdvanceBalance + delta),
              updatedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );
        }

        // Create Deterministic Receipt Mutex Lock + Optional Idempotency Lock
        tx.set(receiptLockRef, {
          receiptNo: rawReceiptNo,
          cleanReceipt,
          transactionId: txId,
          guardianName: authoritativeGuardianName,
          guardianPhone: authoritativeGuardianPhone,
          childIds,
          amount: totalAmountApplied,
          cashTendered,
          dateBS: bsDateYMD,
          isFamilyPayment: true,
          createdAt: FieldValue.serverTimestamp()
        });
        if (idemLockRef) {
          tx.set(idemLockRef, {
            idempotencyKey: cleanIdempotencyKey,
            receiptNo: rawReceiptNo,
            transactionId: txId,
            dateBS: bsDateYMD,
            isFamilyPayment: true,
            createdAt: FieldValue.serverTimestamp()
          });
        }

        const finalRemarks =
          remarksInput ||
          `Family Consolidated Fee Payment for ${authoritativeGuardianName} (${childStates.length} ${childStates.length === 1 ? 'child' : 'children'})`;

        // Create Authoritative Family Transaction Document
        tx.set(txDocRef, {
          id: txId,
          paymentGroupId,
          sourceTransactionId: txId,
          transactionType: 'FAMILY_FEE_PAYMENT',
          receipt: rawReceiptNo,
          receiptNo: rawReceiptNo,
          type: 'INCOME',
          paymentMethod: 'CASH',
          method: 'Cash',
          category: 'Fee Collection',
          isFamilyPayment: true,
          guardianName: authoritativeGuardianName,
          guardianPhone: authoritativeGuardianPhone,
          childIds,
          totalFamilyPayable,
          netCashPayableAfterAdvance,
          cashTendered,
          cashReceived: cashTendered,
          amount: totalAmountApplied,
          amountApplied: totalAmountApplied,
          cashApplied: totalCashApplied,
          existingAdvanceConsumed: totalExistingAdvanceConsumed,
          advanceConsumed: totalExistingAdvanceConsumed,
          consumedAdvances: allConsumedAdvances,
          changeReturned,
          excessReturned: changeReturned,
          excessAmount,
          advanceCreated,
          advanceDesignatedChildId: advanceCreated > 0 ? advanceDesignatedChildId : null,
          advanceDocId,
          refundDocId,
          excessDecision,
          status: 'SUCCESS',
          academicYear: academicYearLabel,
          academicYearCode: cleanYear,
          date: bsDateYMD,
          dateBS: bsDateYMD,
          displayDateBS: bsDate,
          time: now.toLocaleTimeString(),
          operatorName,
          operatorUid,
          collectedBy: operatorName,
          createdBy: operatorName,
          creatorUid: operatorUid,
          physicalPostingStatus: 'Pending',
          remarks: finalRemarks,
          childrenAllocations: childPaymentDetails,
          closedDayApprovalRequestId: isDayClosed ? approvalRequestId : '',
          closedDayApprovedByName: isDayClosed ? closedDayApprovedByName : '',
          ...(cleanIdempotencyKey ? { idempotencyKey: cleanIdempotencyKey } : {}),
          createdAtIso: now.toISOString(),
          createdAt: FieldValue.serverTimestamp(),
          timestamp: FieldValue.serverTimestamp()
        });

        // Record Physical Cash Collection in cash_ledger (paired with LEDGER_REF when changeReturned > 0)
        if (cashTendered > 0) {
          tx.set(cashLedgerDocRef, {
            receiptNo: rawReceiptNo,
            type: 'Income',
            category: 'Fee Collection',
            status: 'ACTIVE',
            amount: cashTendered,
            date: bsDateYMD,
            dateBS: bsDateYMD,
            canonicalDateYMD: bsDateYMD,
            displayDateBS: bsDate,
            academicYear: cleanYear,
            description: `Cash Fee Collection - Family: ${authoritativeGuardianName} (Rcpt #${rawReceiptNo})`,
            remarks: `Cash Fee Collection - Family: ${authoritativeGuardianName} (Rcpt #${rawReceiptNo}) | Tendered: NRs. ${cashTendered.toLocaleString()} | Change: NRs. ${changeReturned.toLocaleString()}`,
            studentName: `${authoritativeGuardianName} (Family of ${childStates.length})`,
            isFamilyCollection: true,
            operator: operatorName,
            collectedBy: operatorName,
            recordedBy: operatorName,
            operatorUid,
            transactionId: txId,
            sourceTransactionId: txId,
            paymentGroupId,
            txId,
            physicalPostingStatus: 'Pending',
            timestamp: FieldValue.serverTimestamp()
          });
        }

        const remainingFamilyOutstanding = Math.max(0, totalFamilyPayable - totalAmountApplied);
        const breakdown = {
          totalFamilyPayable,
          netCashPayableAfterAdvance,
          cashTendered,
          cashApplied: totalCashApplied,
          existingAdvanceConsumed: totalExistingAdvanceConsumed,
          amountApplied: totalAmountApplied,
          remainingFamilyOutstanding,
          excessAmount,
          changeReturned,
          advanceCreated,
          advanceDesignatedChildId: advanceCreated > 0 ? advanceDesignatedChildId : undefined,
          excessDecision,
          isExcess,
          isExact: cashTendered === netCashPayableAfterAdvance && totalFamilyPayable > 0,
          isPartial: totalAmountApplied > 0 && totalAmountApplied < totalFamilyPayable,
          isZero: cashTendered === 0 && totalExistingAdvanceConsumed === 0,
          allocations: childPaymentDetails.map((c) => ({
            studentId: c.studentId,
            studentDocId: c.studentDocId,
            studentName: c.studentName,
            class: c.class,
            totalDue: c.totalDue,
            allocatedAmount: c.allocatedAmount,
            cashAllocated: c.cashAllocated,
            advanceConsumed: c.advanceConsumed,
            remainingDue: c.remainingDue,
            status: c.status
          }))
        };

        return {
          ok: true,
          status: 201,
          authoritativeGuardianName,
          finalRemarks,
          closedDayApprovalRequestId: isDayClosed ? approvalRequestId : '',
          result: {
            success: true,
            txId,
            transactionId: txId,
            receiptNo: rawReceiptNo,
            breakdown,
            childPaymentDetails,
            consumedAdvances: allConsumedAdvances,
            advanceDocId,
            refundDocId,
            dateBS: bsDate,
            dateBSYMD: bsDateYMD
          }
        };
      });

      if (!txOutcome.ok) {
        return res.status(txOutcome.status).json({
          error: (txOutcome as any).error,
          code: (txOutcome as any).code,
          ...((txOutcome as any).dateBS ? { dateBS: (txOutcome as any).dateBS } : {}),
          ...((txOutcome as any).suggestedTargetId ? { suggestedTargetId: (txOutcome as any).suggestedTargetId } : {})
        });
      }

      const r = (txOutcome as any).result;
      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: operatorName,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'transaction',
        targetId: r.txId,
        studentId: childIds.length === 1 ? childIds[0] : '',
        studentName: `${(txOutcome as any).authoritativeGuardianName} (${childIds.length} ${childIds.length === 1 ? 'child' : 'siblings'})`,
        academicYear: cleanYear,
        action: 'FAMILY_PAYMENT_COLLECTED',
        category: 'financial',
        previousValue: `Family Payable: NRs. ${r.breakdown.totalFamilyPayable.toLocaleString()}`,
        newValue: `Cash Tendered: NRs. ${r.breakdown.cashTendered.toLocaleString()} | Advance Used: NRs. ${r.breakdown.existingAdvanceConsumed.toLocaleString()} | Applied: NRs. ${r.breakdown.amountApplied.toLocaleString()} | Change: NRs. ${r.breakdown.changeReturned.toLocaleString()} | Advance Created: NRs. ${r.breakdown.advanceCreated.toLocaleString()}`,
        afterState: {
          txId: r.txId,
          receiptNo: r.receiptNo,
          dateBS: bsDateYMD,
          childIds,
          cashTendered: r.breakdown.cashTendered,
          existingAdvanceConsumed: r.breakdown.existingAdvanceConsumed,
          amountApplied: r.breakdown.amountApplied,
          changeReturned: r.breakdown.changeReturned,
          advanceCreated: r.breakdown.advanceCreated,
          advanceDesignatedChildId: r.breakdown.advanceDesignatedChildId || null,
          childrenAllocations: r.childPaymentDetails,
          closedDayApprovalRequestId: (txOutcome as any).closedDayApprovalRequestId || '',
          status: 'SUCCESS'
        },
        result: 'SUCCESS',
        reason: (txOutcome as any).finalRemarks,
        includeLedger: true
      });

      return res.status(201).json({ success: true, result: r });
    } catch (err: any) {
      console.error('[FAMILY_CASH_PAYMENT] execute-family-cash error:', err);
      return res.status(500).json({ error: err?.message || 'Failed to execute family cash fee payment.' });
    }
  });

  // 3j. Server-Authoritative Unpaid Remit Bill Void/Cancel (Phase 10 Step 5 / NEW-02)
  app.post('/api/fees/remit-bills/void', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;
      const body = req.body || {};

      // Normalize billIds (accept single billId or billIds array, 1..50 unique IDs)
      const rawBillIds: unknown[] = Array.isArray(body.billIds)
        ? body.billIds
        : (body.billId !== undefined && body.billId !== null ? [body.billId] : []);

      if (rawBillIds.length === 0 || rawBillIds.length > 50) {
        return res.status(400).json({
          code: 'INVALID_BILL_IDS',
          error: 'At least 1 and at most 50 valid remit bill IDs are required.'
        });
      }

      const billIds: string[] = [];
      const billIdSet = new Set<string>();
      for (const rawId of rawBillIds) {
        const bid = String(rawId || '').trim();
        if (!bid || bid.includes('/') || bid.length > 128) {
          return res.status(400).json({
            code: 'INVALID_BILL_ID',
            error: `Invalid remit bill ID "${String(rawId)}".`
          });
        }
        if (billIdSet.has(bid)) {
          return res.status(400).json({
            code: 'DUPLICATE_BILL_ID',
            error: `Duplicate remit bill ID "${bid}" in void request.`
          });
        }
        billIdSet.add(bid);
        billIds.push(bid);
      }

      const reason = String(body.reason || '').trim().slice(0, 500);
      if (reason.length < 5) {
        return res.status(400).json({
          code: 'VOID_REASON_REQUIRED',
          error: 'A clear audit justification (at least 5 characters) is required to void a remit bill.'
        });
      }

      const shouldReissue = Boolean(body.shouldReissue);

      // Validate canonical BS business date (defaults to today; rejects invalid or future BS dates)
      const now = new Date();
      const nowIso = now.toISOString();
      const todayBsDate = formatBSDate(now);
      const todayBsDateYMD = formatBSDateYMD(now);
      const requestedDateRaw = String(body.businessDateBS || body.dateBS || '').trim();
      let bsDate = todayBsDate;
      let bsDateYMD = todayBsDateYMD;
      if (requestedDateRaw) {
        const canonicalRequested = canonicalizeServerBSDateYMD(requestedDateRaw);
        if (!isValidCanonicalBSDateYMD(canonicalRequested)) {
          return res.status(400).json({
            code: 'INVALID_BS_DATE',
            error: `Invalid BS date "${requestedDateRaw}". Expected YYYY-MM-DD (e.g. 2083-01-15) or DD Month YYYY.`
          });
        }
        if (todayBsDateYMD && /^\d{4}-\d{2}-\d{2}$/.test(todayBsDateYMD) && canonicalRequested > todayBsDateYMD) {
          return res.status(400).json({
            code: 'FUTURE_DATE_NOT_ALLOWED',
            error: `Cannot stamp bill void on future BS date ${canonicalRequested} (today is ${todayBsDateYMD}).`
          });
        }
        bsDate = requestedDateRaw;
        bsDateYMD = canonicalRequested;
      }

      const rawIdempotencyKey = String(body.idempotencyKey || body.clientRequestId || '').trim();
      const cleanIdempotencyKey = rawIdempotencyKey ? rawIdempotencyKey.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80) : '';
      if (rawIdempotencyKey && !cleanIdempotencyKey) {
        return res.status(400).json({ code: 'INVALID_IDEMPOTENCY_KEY', error: 'Invalid idempotencyKey format.' });
      }

      const approvalRequestId = String(body.approvalRequestId || body.requestId || '').trim();
      const approvalToken = String(body.approvalToken || '').trim();
      const operatorName = String(adminUser.userData?.fullName || adminUser.email || 'School Administrator');
      const operatorUid = adminUser.uid;
      const isPrimaryAdmin = adminUser.adminTier === 'primary';

      // Canonical deterministic target ID for single or bulk void
      const suggestedTargetId =
        billIds.length === 1
          ? billIds[0]
          : `BULK_${billIds.length}_${crypto
              .createHash('sha256')
              .update([...billIds].sort().join(','))
              .digest('hex')
              .slice(0, 12)}`;

      const db = resolveServerDb();
      const closingCandidateIds = Array.from(new Set([bsDateYMD, bsDate].filter(Boolean)));
      const idemLockRef = cleanIdempotencyKey
        ? db.collection('payment_receipt_locks').doc(`VOID_IDEM_${cleanIdempotencyKey}`)
        : null;
      const reqRef = approvalRequestId ? db.collection('fee_approval_requests').doc(approvalRequestId) : null;

      // Read-only candidate discovery before atomic transaction (every doc is authoritatively re-read via tx.get)
      const NEPALI_MONTHS_VOID = [
        'Baisakh', 'Jestha', 'Ashadh', 'Shrawan', 'Bhadra', 'Ashwin',
        'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'
      ];
      const getMonthIdxVoid = (m: string): number => {
        const lower = String(m || '').trim().toLowerCase();
        return NEPALI_MONTHS_VOID.findIndex((nm) => lower === nm.toLowerCase() || lower.includes(nm.toLowerCase()));
      };
      const extractBillMonthsForLockDiscovery = (billData: Record<string, any>): string[] => {
        const out = new Set<string>();
        if (Array.isArray(billData.coveredMonths)) {
          for (const m of billData.coveredMonths) {
            const trimmed = String(m || '').trim();
            if (trimmed) out.add(trimmed);
          }
        }
        const periodStr = String(billData.billingPeriod || '');
        if (periodStr) {
          for (const nm of NEPALI_MONTHS_VOID) {
            if (periodStr.toLowerCase().includes(nm.toLowerCase())) out.add(nm);
          }
        }
        return Array.from(out);
      };

      const preBillSnaps = await Promise.all(billIds.map((bid) => db.collection('remitBills').doc(bid).get()));

      const discoveredFeeRefsMap = new Map<string, { billId: string; ref: any }>();
      const discoveredItemRefsMap = new Map<string, { billId: string; ref: any }>();
      const discoveredTxRefsMap = new Map<string, { billId: string; ref: any }>();
      const discoveredLockRefsMap = new Map<string, { collection: string; id: string; ref: any }>();

      await Promise.all(
        billIds.map(async (bid, idx) => {
          const preSnap = preBillSnaps[idx];
          const bData = preSnap.exists ? (preSnap.data() || {}) : {};
          const [fSnap, iSnap, txByBillSnap, mLockByBillSnap, annLockByBillSnap, admLockByBillSnap] = await Promise.all([
            db.collection('studentFees').where('remitBillId', '==', bid).get().catch(() => ({ docs: [] })),
            db.collection('billItems').where('remitBillId', '==', bid).get().catch(() => ({ docs: [] })),
            db.collection('transactions').where('remitBillId', '==', bid).get().catch(() => ({ docs: [] })),
            db.collection('billing_month_locks').where('billId', '==', bid).get().catch(() => ({ docs: [] })),
            db.collection('annual_fee_locks').where('billId', '==', bid).get().catch(() => ({ docs: [] })),
            db.collection('admission_fee_locks').where('billId', '==', bid).get().catch(() => ({ docs: [] }))
          ]);

          fSnap.docs.forEach((d: any) => discoveredFeeRefsMap.set(d.id, { billId: bid, ref: d.ref }));
          iSnap.docs.forEach((d: any) => discoveredItemRefsMap.set(d.id, { billId: bid, ref: d.ref }));
          txByBillSnap.docs.forEach((d: any) => discoveredTxRefsMap.set(d.id, { billId: bid, ref: d.ref }));
          mLockByBillSnap.docs.forEach((d: any) =>
            discoveredLockRefsMap.set(`billing_month_locks/${d.id}`, { collection: 'billing_month_locks', id: d.id, ref: d.ref })
          );
          annLockByBillSnap.docs.forEach((d: any) =>
            discoveredLockRefsMap.set(`annual_fee_locks/${d.id}`, { collection: 'annual_fee_locks', id: d.id, ref: d.ref })
          );
          admLockByBillSnap.docs.forEach((d: any) =>
            discoveredLockRefsMap.set(`admission_fee_locks/${d.id}`, { collection: 'admission_fee_locks', id: d.id, ref: d.ref })
          );

          // Direct tx reference if stored on remitBill
          const directTxId = String(bData.transactionId || '').trim();
          if (directTxId && !directTxId.includes('/')) {
            discoveredTxRefsMap.set(directTxId, { billId: bid, ref: db.collection('transactions').doc(directTxId) });
          }

          // Deterministic uniqueness lock keys (matching atomicBillingTransactionEngine.ts)
          const stuId = String(bData.studentId || '').trim();
          const yearDigits = String(bData.academicYear || '').replace(/\D/g, '').slice(0, 4) || String(getBSYearMonthDate(now).year);
          if (stuId) {
            const annId = `${yearDigits}_${stuId}`;
            discoveredLockRefsMap.set(`annual_fee_locks/${annId}`, {
              collection: 'annual_fee_locks',
              id: annId,
              ref: db.collection('annual_fee_locks').doc(annId)
            });

            const admId = String(bData.admissionEventId || stuId).trim();
            if (admId && !admId.includes('/')) {
              discoveredLockRefsMap.set(`admission_fee_locks/${admId}`, {
                collection: 'admission_fee_locks',
                id: admId,
                ref: db.collection('admission_fee_locks').doc(admId)
              });
            }

            const months = extractBillMonthsForLockDiscovery(bData);
            for (const mName of months) {
              const mIdx = getMonthIdxVoid(mName);
              const lockKeys = new Set<string>([mName]);
              if (mIdx >= 0) {
                const canonicalM = NEPALI_MONTHS_VOID[mIdx];
                const padded = String(mIdx + 1).padStart(2, '0');
                lockKeys.add(canonicalM);
                lockKeys.add(`${padded}_${canonicalM}`);
                lockKeys.add(`${padded}_${mName}`);
              }
              for (const k of lockKeys) {
                const lockDocId = `${yearDigits}_${stuId}_${k}`;
                discoveredLockRefsMap.set(`billing_month_locks/${lockDocId}`, {
                  collection: 'billing_month_locks',
                  id: lockDocId,
                  ref: db.collection('billing_month_locks').doc(lockDocId)
                });
              }
            }
          }
        })
      );

      const allFeeRefs = Array.from(discoveredFeeRefsMap.entries()).map(([id, v]) => ({ id, ...v }));
      const allItemRefs = Array.from(discoveredItemRefsMap.entries()).map(([id, v]) => ({ id, ...v }));
      const allTxRefs = Array.from(discoveredTxRefsMap.entries()).map(([id, v]) => ({ id, ...v }));
      const allLockRefs = Array.from(discoveredLockRefsMap.values());

      const REVERSED_TX_STATUSES = new Set(['CANCELLED', 'VOID', 'REVERSED', 'REFUNDED', 'FULL_REFUND']);

      const txOutcome = await db.runTransaction(async (tx: any) => {
        // Strict Firestore transaction ordering: ALL reads before ANY writes
        const [
          existingIdemSnap,
          closingSnaps,
          reqSnap,
          liveBillSnaps,
          liveFeeSnaps,
          liveItemSnaps,
          liveTxSnaps,
          liveLockSnaps
        ] = await Promise.all([
          idemLockRef ? tx.get(idemLockRef) : Promise.resolve(null),
          Promise.all(closingCandidateIds.map((cid) => tx.get(db.collection('daily_cash_closings').doc(cid)))),
          reqRef ? tx.get(reqRef) : Promise.resolve(null),
          Promise.all(billIds.map((bid) => tx.get(db.collection('remitBills').doc(bid)))),
          Promise.all(allFeeRefs.map((f) => tx.get(f.ref))),
          Promise.all(allItemRefs.map((it) => tx.get(it.ref))),
          Promise.all(allTxRefs.map((t) => tx.get(t.ref))),
          Promise.all(allLockRefs.map((l) => tx.get(l.ref)))
        ]);

        // 1. Idempotency / Replay Lock Check
        if (existingIdemSnap && existingIdemSnap.exists) {
          return {
            ok: false,
            status: 409,
            code: 'DUPLICATE_BILL_VOID',
            error: `Duplicate bill void request blocked for idempotency key "${cleanIdempotencyKey}".`
          };
        }

        // Index live linked studentFees, billItems, and transactions by billId
        const liveFeesByBill = new Map<string, Array<{ id: string; ref: any; data: Record<string, any> }>>();
        for (let i = 0; i < allFeeRefs.length; i++) {
          const snap = liveFeeSnaps[i];
          if (!snap.exists) continue;
          const data = snap.data() || {};
          const bId = String(data.remitBillId || allFeeRefs[i].billId);
          if (!billIdSet.has(bId)) continue;
          if (!liveFeesByBill.has(bId)) liveFeesByBill.set(bId, []);
          liveFeesByBill.get(bId)!.push({ id: allFeeRefs[i].id, ref: allFeeRefs[i].ref, data });
        }

        const liveItemsByBill = new Map<string, Array<{ id: string; ref: any; data: Record<string, any> }>>();
        for (let i = 0; i < allItemRefs.length; i++) {
          const snap = liveItemSnaps[i];
          if (!snap.exists) continue;
          const data = snap.data() || {};
          const bId = String(data.remitBillId || allItemRefs[i].billId);
          if (!billIdSet.has(bId)) continue;
          if (!liveItemsByBill.has(bId)) liveItemsByBill.set(bId, []);
          liveItemsByBill.get(bId)!.push({ id: allItemRefs[i].id, ref: allItemRefs[i].ref, data });
        }

        const liveTxById = new Map<string, Record<string, any>>();
        const liveTxByBill = new Map<string, Array<{ id: string; data: Record<string, any> }>>();
        for (let i = 0; i < allTxRefs.length; i++) {
          const snap = liveTxSnaps[i];
          if (!snap.exists) continue;
          const data = snap.data() || {};
          liveTxById.set(allTxRefs[i].id, data);
          const bId = String(data.remitBillId || allTxRefs[i].billId);
          if (billIdSet.has(bId)) {
            if (!liveTxByBill.has(bId)) liveTxByBill.set(bId, []);
            liveTxByBill.get(bId)!.push({ id: allTxRefs[i].id, data });
          }
        }

        // 2. Validate EVERY target bill authoritatively from live Firestore
        interface ValidatedBillTarget {
          id: string;
          ref: any;
          data: Record<string, any>;
          billNo: string;
          studentId: string;
          studentName: string;
          className: string;
          academicYear: string;
          totalAmount: number;
          previousStatus: string;
        }

        const validatedBills: ValidatedBillTarget[] = [];
        let totalAuthoritativeAmount = 0;
        const involvedStudentIds = new Set<string>();

        for (let i = 0; i < billIds.length; i++) {
          const bid = billIds[i];
          const bSnap = liveBillSnaps[i];
          if (!bSnap || !bSnap.exists) {
            return {
              ok: false,
              status: 404,
              code: 'BILL_NOT_FOUND',
              error: `Remit Bill "${bid}" was not found.`
            };
          }
          const bData = bSnap.data() || {};
          const statusLower = String(bData.status || 'pending').trim().toLowerCase();
          const paidAmt = Math.round(Number(bData.paidAmount || 0));
          const totalAmt = Math.round(Number(bData.totalAmount || 0));
          const billNo = String(bData.billNo || bid);

          // Duplicate / already voided guard
          if (statusLower === 'void' || statusLower === 'cancelled') {
            return {
              ok: false,
              status: 409,
              code: 'BILL_ALREADY_VOIDED',
              error: `Remit Bill ${billNo} is already marked "${statusLower.toUpperCase()}" and cannot be voided again.`
            };
          }

          // Strict paid-bill protection: reject if bill has any recorded payment or active transaction
          if (paidAmt > 0 || statusLower === 'paid' || statusLower === 'partial') {
            return {
              ok: false,
              status: 409,
              code: 'BILL_HAS_PAYMENTS',
              error: `Remit Bill ${billNo} has recorded payments (Status: ${statusLower.toUpperCase()}, Paid: NPR ${paidAmt}). Paid or partially paid bills cannot be voided directly; run the audited Payment Cancellation or Refund workflow first.`
            };
          }

          // Check direct transactionId on bill
          const directTxId = String(bData.transactionId || '').trim();
          if (directTxId) {
            const directTx = liveTxById.get(directTxId);
            const directTxStatus = String(directTx?.status || 'SUCCESS').trim().toUpperCase();
            if (!directTx || !REVERSED_TX_STATUSES.has(directTxStatus)) {
              return {
                ok: false,
                status: 409,
                code: 'BILL_HAS_PAYMENTS',
                error: `Remit Bill ${billNo} is linked to active payment transaction "${directTxId}". Process an audited Payment Cancellation or Refund before voiding this bill.`
              };
            }
          }

          // Check any active transaction querying remitBillId == bid
          const linkedTxs = liveTxByBill.get(bid) || [];
          const activeLinkedTx = linkedTxs.find(
            (t) => !REVERSED_TX_STATUSES.has(String(t.data.status || 'SUCCESS').trim().toUpperCase())
          );
          if (activeLinkedTx) {
            return {
              ok: false,
              status: 409,
              code: 'BILL_HAS_PAYMENTS',
              error: `Remit Bill ${billNo} has an active linked payment transaction "${activeLinkedTx.id}". Cancel or refund the payment first.`
            };
          }

          // Check linked studentFees for any paid/partial amounts
          const linkedFees = liveFeesByBill.get(bid) || [];
          const paidFeeRow = linkedFees.find((f) => {
            const fSt = String(f.data.status || '').trim().toLowerCase();
            const fPaid = Math.round(Number(f.data.paidAmount || 0));
            return fPaid > 0 || fSt === 'paid' || fSt === 'partial';
          });
          if (paidFeeRow) {
            return {
              ok: false,
              status: 409,
              code: 'BILL_HAS_PAYMENTS',
              error: `Remit Bill ${billNo} has linked student fee record "${paidFeeRow.id}" with recorded payments. Cancel or refund the payment first.`
            };
          }

          const stuId = String(bData.studentId || '').trim();
          if (stuId) involvedStudentIds.add(stuId);
          totalAuthoritativeAmount += Math.max(0, totalAmt);

          validatedBills.push({
            id: bid,
            ref: db.collection('remitBills').doc(bid),
            data: bData,
            billNo,
            studentId: stuId,
            studentName: String(bData.studentName || 'Student'),
            className: String(bData.class || '-'),
            academicYear: String(bData.academicYear || ''),
            totalAmount: Math.max(0, totalAmt),
            previousStatus: statusLower
          });
        }

        // 3. Closed-Day & Primary Admin Governance Enforcement
        let isDayClosed = false;
        let closedStatusLabel = 'CLOSED';
        for (const cSnap of closingSnaps) {
          if (cSnap.exists && isServerDailyClosingLocked(cSnap.data())) {
            isDayClosed = true;
            closedStatusLabel = String(cSnap.data()?.status || 'LOCKED').toUpperCase();
            break;
          }
        }

        const hasTokenCredentials = Boolean(reqRef && approvalToken);
        const requiresToken = isDayClosed || !isPrimaryAdmin || hasTokenCredentials;

        if (isDayClosed && !hasTokenCredentials) {
          return {
            ok: false,
            status: 403,
            code: 'DAILY_CASH_CLOSED',
            dateBS: bsDateYMD,
            suggestedTargetId,
            totalAmount: totalAuthoritativeAmount,
            studentId: validatedBills.length === 1 ? validatedBills[0].studentId : '',
            billCount: validatedBills.length,
            error: `Daily cash register for ${bsDate} (${bsDateYMD}) is ${closedStatusLabel} and locked. A bound single-use Primary Admin approval token is required to void remit bills on a closed day.`
          };
        }

        if (!isPrimaryAdmin && !hasTokenCredentials) {
          return {
            ok: false,
            status: 403,
            code: 'PRIMARY_APPROVAL_REQUIRED',
            dateBS: bsDateYMD,
            suggestedTargetId,
            totalAmount: totalAuthoritativeAmount,
            studentId: validatedBills.length === 1 ? validatedBills[0].studentId : '',
            billCount: validatedBills.length,
            error: 'Primary Admin authorization (bound BILL_VOID approval token) is required to void remit bills.'
          };
        }

        let approvedByName = operatorName;
        let consumedApprovalRequestId = '';

        if (requiresToken) {
          if (!reqRef || !approvalToken) {
            return {
              ok: false,
              status: 403,
              code: 'PRIMARY_APPROVAL_REQUIRED',
              suggestedTargetId,
              totalAmount: totalAuthoritativeAmount,
              error: 'Bound Primary Admin approval token and request ID are required.'
            };
          }
          if (!reqSnap || !reqSnap.exists) {
            return { ok: false, status: 404, code: 'APPROVAL_NOT_FOUND', error: 'Primary Admin approval request not found.' };
          }
          const rec = reqSnap.data() as any;
          const opType = String(rec.operationType || '').trim().toUpperCase();
          const allowedOps = isDayClosed
            ? ['BILL_VOID', 'POST_CLOSING_PAYMENT', 'DAILY_CASH_REOPEN_OVERRIDE', 'BACKDATED_MUTATION']
            : ['BILL_VOID'];
          if (!allowedOps.includes(opType)) {
            return {
              ok: false,
              status: 403,
              code: 'OPERATION_MISMATCH',
              error: `Approval token operationType "${rec.operationType}" cannot authorize a remit bill void operation.`
            };
          }

          const recTargetId = String(rec.targetId || '').trim();
          const validTargets = new Set<string>(
            [
              suggestedTargetId,
              cleanIdempotencyKey,
              ...(validatedBills.length === 1 ? [validatedBills[0].id, validatedBills[0].billNo] : []),
              ...(isDayClosed ? [bsDateYMD, bsDate] : [])
            ].filter(Boolean)
          );
          if (!recTargetId || !validTargets.has(recTargetId)) {
            return {
              ok: false,
              status: 403,
              code: 'TARGET_MISMATCH',
              error: `Approval token targetId ("${recTargetId || 'empty'}") does not match the target remit bill(s).`
            };
          }

          if (rec.extra && typeof rec.extra === 'object' && rec.extra.dateBS) {
            const extraDateCanonical = canonicalizeServerBSDateYMD(String(rec.extra.dateBS));
            if (extraDateCanonical !== bsDateYMD) {
              return {
                ok: false,
                status: 403,
                code: 'TARGET_MISMATCH',
                error: `Approval token dateBS ("${String(rec.extra.dateBS)}") does not match void date "${bsDateYMD}".`
              };
            }
          }

          const recStudentId = String(rec.studentId || '').trim();
          if (recStudentId && !involvedStudentIds.has(recStudentId)) {
            return {
              ok: false,
              status: 403,
              code: 'STUDENT_MISMATCH',
              error: `Approval token studentId ("${recStudentId}") does not match any target remit bill student.`
            };
          }

          const expectedHash = computeServerApprovalPayloadHash({
            operationType: opType,
            studentId: recStudentId,
            amount: totalAuthoritativeAmount,
            targetId: recTargetId,
            extra: rec.extra && typeof rec.extra === 'object' ? rec.extra : {}
          });
          const check = validateBoundApprovalConsumption({
            record: rec,
            rawToken: approvalToken,
            operationType: opType,
            studentId: recStudentId,
            amount: totalAuthoritativeAmount,
            targetId: recTargetId,
            payloadHash: expectedHash,
            nowMs: Date.now()
          });
          if (!check.valid) {
            if (check.code === 'EXPIRED' && rec.status === 'APPROVED') {
              tx.set(reqRef, { status: 'EXPIRED', updatedAt: FieldValue.serverTimestamp() }, { merge: true });
            }
            return { ok: false, status: 403, code: check.code, error: check.error || 'Primary Admin approval token rejected.' };
          }

          const nowMs = Date.now();
          tx.set(
            reqRef,
            {
              status: 'CONSUMED',
              consumedAtMs: nowMs,
              consumedAtIso: new Date(nowMs).toISOString(),
              consumedByUid: adminUser.uid,
              consumedByEmail: adminUser.email,
              updatedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );
          approvedByName = String(rec.approvedByName || 'Primary Admin');
          consumedApprovalRequestId = approvalRequestId;
        }

        // =====================================================================
        // ALL READS & VALIDATIONS COMPLETE — BEGIN ATOMIC SOFT-VOID WRITES
        // =====================================================================
        if (idemLockRef) {
          tx.set(idemLockRef, {
            id: `VOID_IDEM_${cleanIdempotencyKey}`,
            type: 'BILL_VOID_IDEMPOTENCY',
            idempotencyKey: cleanIdempotencyKey,
            billIds,
            dateBS: bsDateYMD,
            actorUid: operatorUid,
            createdAt: FieldValue.serverTimestamp()
          });
        }

        let totalStudentFeesVoided = 0;
        let totalBillItemsVoided = 0;
        let totalLocksReleased = 0;
        const voidedSummary: Array<{
          billId: string;
          billNo: string;
          studentId: string;
          studentName: string;
          className: string;
          academicYear: string;
          totalAmount: number;
          previousStatus: string;
          feesVoided: number;
          itemsVoided: number;
        }> = [];

        for (const bill of validatedBills) {
          // 1. Immutable soft-void on remitBills (never hard-delete)
          tx.set(
            bill.ref,
            {
              status: 'void',
              voidReason: reason,
              voidedAt: bsDate,
              voidedAtBS: bsDateYMD,
              voidedBy: operatorName,
              voidedByUid: operatorUid,
              physicalPostingStatus: 'Correction Required',
              ...(consumedApprovalRequestId ? { approvalRequestId: consumedApprovalRequestId } : {}),
              approvedByName,
              updatedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );

          // 2. Synchronize linked studentFees -> status: 'void'
          const linkedFees = liveFeesByBill.get(bill.id) || [];
          let billFeesCount = 0;
          for (const f of linkedFees) {
            if (String(f.data.status || '').toLowerCase() !== 'void') {
              tx.set(
                f.ref,
                {
                  status: 'void',
                  voidReason: reason,
                  voidedAt: bsDate,
                  voidedAtBS: bsDateYMD,
                  voidedBy: operatorName,
                  updatedAt: FieldValue.serverTimestamp()
                },
                { merge: true }
              );
              billFeesCount++;
              totalStudentFeesVoided++;
            }
          }

          // 3. Synchronize linked billItems -> status: 'void'
          const linkedItems = liveItemsByBill.get(bill.id) || [];
          let billItemsCount = 0;
          for (const it of linkedItems) {
            if (String(it.data.status || '').toLowerCase() !== 'void') {
              tx.set(
                it.ref,
                {
                  status: 'void',
                  voidReason: reason,
                  voidedAt: bsDate,
                  voidedAtBS: bsDateYMD,
                  voidedBy: operatorName,
                  updatedAt: FieldValue.serverTimestamp()
                },
                { merge: true }
              );
              billItemsCount++;
              totalBillItemsVoided++;
            }
          }

          voidedSummary.push({
            billId: bill.id,
            billNo: bill.billNo,
            studentId: bill.studentId,
            studentName: bill.studentName,
            className: bill.className,
            academicYear: bill.academicYear,
            totalAmount: bill.totalAmount,
            previousStatus: bill.previousStatus,
            feesVoided: billFeesCount,
            itemsVoided: billItemsCount
          });
        }

        // 4. Release uniqueness locks strictly where lock.billId matches one of the voided billIds (soft-void, never delete)
        for (let i = 0; i < allLockRefs.length; i++) {
          const lSnap = liveLockSnaps[i];
          if (!lSnap || !lSnap.exists) continue;
          const lData = lSnap.data() || {};
          const ownerBillId = String(lData.billId || '').trim();
          if (ownerBillId && billIdSet.has(ownerBillId) && String(lData.status || '').toLowerCase() !== 'void') {
            tx.set(
              allLockRefs[i].ref,
              {
                status: 'void',
                voidedAt: nowIso,
                voidedAtBS: bsDateYMD,
                voidedBy: operatorName,
                voidReason: reason,
                updatedAt: FieldValue.serverTimestamp()
              },
              { merge: true }
            );
            totalLocksReleased++;
          }
        }

        return {
          ok: true,
          status: 200,
          voidedSummary,
          totalAuthoritativeAmount,
          totalStudentFeesVoided,
          totalBillItemsVoided,
          totalLocksReleased,
          consumedApprovalRequestId,
          approvedByName
        };
      });

      if (!txOutcome.ok) {
        return res.status(txOutcome.status).json({
          error: (txOutcome as any).error,
          code: (txOutcome as any).code,
          ...((txOutcome as any).dateBS ? { dateBS: (txOutcome as any).dateBS } : {}),
          ...((txOutcome as any).suggestedTargetId ? { suggestedTargetId: (txOutcome as any).suggestedTargetId } : {}),
          ...((txOutcome as any).totalAmount !== undefined ? { totalAmount: (txOutcome as any).totalAmount } : {}),
          ...((txOutcome as any).studentId !== undefined ? { studentId: (txOutcome as any).studentId } : {}),
          ...((txOutcome as any).billCount !== undefined ? { billCount: (txOutcome as any).billCount } : {})
        });
      }

      const summary = (txOutcome as any).voidedSummary as Array<{
        billId: string;
        billNo: string;
        studentId: string;
        studentName: string;
        className: string;
        academicYear: string;
        totalAmount: number;
        previousStatus: string;
        feesVoided: number;
        itemsVoided: number;
      }>;

      // Write immutable audit_logs + ledger_audit_logs per voided bill (plus bulk header if > 1)
      for (const item of summary) {
        await recordServerAuditLog({
          actorUid: adminUser.uid,
          actorEmail: adminUser.email,
          actorName: operatorName,
          actorRole: adminUser.role,
          adminTier: adminUser.adminTier,
          targetType: 'remitBill',
          targetId: item.billId,
          studentId: item.studentId,
          studentName: item.studentName,
          academicYear: item.academicYear,
          action: shouldReissue ? 'BILL_VOIDED_FOR_REISSUE' : 'BILL_VOIDED',
          category: 'billing',
          previousValue: `Active Bill ${item.billNo} (${item.previousStatus.toUpperCase()}) NPR ${item.totalAmount.toLocaleString()}`,
          newValue: 'VOID (Immutable soft-void; locks released)',
          beforeState: {
            billId: item.billId,
            billNo: item.billNo,
            status: item.previousStatus,
            totalAmount: item.totalAmount
          },
          afterState: {
            billId: item.billId,
            billNo: item.billNo,
            status: 'void',
            voidedAtBS: bsDateYMD,
            feesVoided: item.feesVoided,
            itemsVoided: item.itemsVoided,
            shouldReissue,
            approvalRequestId: (txOutcome as any).consumedApprovalRequestId || '',
            approvedByName: (txOutcome as any).approvedByName
          },
          result: 'SUCCESS',
          reason,
          includeLedger: true
        });
      }

      if (summary.length > 1) {
        await recordServerAuditLog({
          actorUid: adminUser.uid,
          actorEmail: adminUser.email,
          actorName: operatorName,
          actorRole: adminUser.role,
          adminTier: adminUser.adminTier,
          targetType: 'remitBill',
          targetId: suggestedTargetId,
          academicYear: summary[0]?.academicYear || '',
          action: 'BULK_BILLS_VOIDED',
          category: 'billing',
          previousValue: `${summary.length} Unpaid Bills (Total NPR ${(txOutcome as any).totalAuthoritativeAmount.toLocaleString()})`,
          newValue: `VOID (${summary.length} bills, ${(txOutcome as any).totalLocksReleased} locks released)`,
          afterState: {
            billIds: summary.map((s) => s.billId),
            billNos: summary.map((s) => s.billNo),
            totalAmount: (txOutcome as any).totalAuthoritativeAmount,
            totalStudentFeesVoided: (txOutcome as any).totalStudentFeesVoided,
            totalBillItemsVoided: (txOutcome as any).totalBillItemsVoided,
            totalLocksReleased: (txOutcome as any).totalLocksReleased,
            approvalRequestId: (txOutcome as any).consumedApprovalRequestId || ''
          },
          result: 'SUCCESS',
          reason,
          includeLedger: true
        });
      }

      return res.status(200).json({
        success: true,
        voidedBillIds: summary.map((s) => s.billId),
        voidedCount: summary.length,
        totalAmountVoided: (txOutcome as any).totalAuthoritativeAmount,
        studentFeesVoided: (txOutcome as any).totalStudentFeesVoided,
        billItemsVoided: (txOutcome as any).totalBillItemsVoided,
        locksReleased: (txOutcome as any).totalLocksReleased,
        shouldReissue,
        dateBS: bsDate,
        dateBSYMD: bsDateYMD,
        approvalRequestId: (txOutcome as any).consumedApprovalRequestId || ''
      });
    } catch (err: any) {
      console.error('[REMIT_BILL_VOID] /api/fees/remit-bills/void error:', err);
      return res.status(500).json({ error: err?.message || 'Failed to void remit bill(s).' });
    }
  });

  // 4. Server-Authoritative Once-Only Permanent Student Ledger ID Assignment (STU000001)
  app.post('/api/students/assign-permanent-id', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const studentUid = String(req.body?.studentUid || '').trim();
      if (!studentUid || !/^[a-zA-Z0-9_-]{3,128}$/.test(studentUid)) {
        return res.status(400).json({ error: 'Valid studentUid is required.' });
      }

      const db = resolveServerDb();
      const canonicalSeqRef = db.collection('document_sequences').doc('SEQ_STUDENT');
      const legacySeqRef = db.collection('document_sequences').doc('PERMANENT_STUDENT_ID');
      const createSeqRef = db.collection('document_sequences').doc('student_id');
      const userRef = db.collection('users').doc(studentUid);

      // High-water scan only if none of the student sequence counter documents exist yet
      const [canonicalPreSnap, legacyPreSnap, createPreSnap] = await Promise.all([
        canonicalSeqRef.get(),
        legacySeqRef.get(),
        createSeqRef.get()
      ]);
      let scannedMaxSeq = 0;
      if (!canonicalPreSnap.exists && !legacyPreSnap.exists && !createPreSnap.exists) {
        const existingStudents = await db.collection('users').where('role', '==', 'student').get();
        existingStudents.forEach((docSnap: any) => {
          const d = docSnap.data() || {};
          const parsed = Math.max(
            parsePermanentStudentLedgerSequence(d.permanentStudentId),
            parsePermanentStudentLedgerSequence(d.studentId)
          );
          if (parsed > scannedMaxSeq) scannedMaxSeq = parsed;
        });
      }

      const result = await db.runTransaction(async (tx) => {
        const [uSnap, cSnap, lSnap, sSnap] = await Promise.all([
          tx.get(userRef),
          tx.get(canonicalSeqRef),
          tx.get(legacySeqRef),
          tx.get(createSeqRef)
        ]);
        if (!uSnap.exists) {
          return { ok: false, status: 404, error: 'Student profile not found.' };
        }
        const uData = uSnap.data() || {};
        if (String(uData.role || '').toLowerCase() !== 'student') {
          return { ok: false, status: 400, error: 'Permanent Student Ledger ID can only be assigned to student accounts.' };
        }

        // Strict once-only invariant: preserve any valid canonical or legacy Permanent Student Ledger ID
        const existingRaw = String(uData.permanentStudentId || uData.studentId || '').trim().toUpperCase();
        const isValidCanonicalOrLegacy =
          /^STU\d{6,}$/.test(existingRaw) ||
          /^STU[-_]\d{4,}$/.test(existingRaw) ||
          /^SA[-_A-Z0-9]{4,20}$/.test(existingRaw);
        if (existingRaw && isValidCanonicalOrLegacy) {
          if (uData.permanentStudentId !== existingRaw || uData.studentId !== existingRaw || uData.permanentStudentIdImmutable !== true) {
            tx.set(
              userRef,
              { permanentStudentId: existingRaw, studentId: existingRaw, permanentStudentIdImmutable: true },
              { merge: true }
            );
          }
          return { ok: true, status: 200, permanentStudentId: existingRaw, alreadyAssigned: true, studentName: uData.fullName || '' };
        }

        const cData = cSnap.exists ? cSnap.data() || {} : {};
        const lData = lSnap.exists ? lSnap.data() || {} : {};
        const sData = sSnap.exists ? sSnap.data() || {} : {};
        const currentSeq = Math.max(
          scannedMaxSeq,
          Number(cData.lastIssuedSequence || 0),
          Number(cData.lastNumber || 0),
          Number(cData.current || 0),
          Number(lData.lastIssuedSequence || 0),
          Number(lData.lastNumber || 0),
          Number(sData.lastNumber || 0),
          Number(sData.current || 0)
        );
        const nextSeq = currentSeq + 1;
        const newPermanentId = formatPermanentStudentLedgerId(nextSeq);
        const nowIso = new Date().toISOString();

        const seqPayload = {
          docType: 'PERMANENT_STUDENT_ID',
          prefix: 'STU',
          current: nextSeq,
          lastIssuedSequence: nextSeq,
          lastNumber: nextSeq,
          lastAssignedStudentUid: studentUid,
          lastAssignedId: newPermanentId,
          updatedAtIso: nowIso,
          updatedAt: FieldValue.serverTimestamp()
        };

        // Keep SEQ_STUDENT, PERMANENT_STUDENT_ID, and student_id strictly synchronized in one atomic tx
        tx.set(canonicalSeqRef, seqPayload, { merge: true });
        tx.set(legacySeqRef, seqPayload, { merge: true });
        tx.set(createSeqRef, seqPayload, { merge: true });

        tx.set(
          userRef,
          {
            permanentStudentId: newPermanentId,
            studentId: newPermanentId,
            permanentStudentIdAssignedAtIso: nowIso,
            permanentStudentIdAssignedByUid: adminUser.uid,
            permanentStudentIdImmutable: true
          },
          { merge: true }
        );

        return { ok: true, status: 200, permanentStudentId: newPermanentId, alreadyAssigned: false, studentName: uData.fullName || '' };
      });

      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }

      if (!result.alreadyAssigned) {
        await recordServerAuditLog({
          actorUid: adminUser.uid,
          actorEmail: adminUser.email,
          actorName: adminUser.userData?.fullName || adminUser.email,
          actorRole: adminUser.role,
          adminTier: adminUser.adminTier,
          targetType: 'student_permanent_id',
          targetUid: studentUid,
          targetId: studentUid,
          studentUid,
          studentId: result.permanentStudentId,
          studentName: result.studentName,
          action: 'PERMANENT_STUDENT_ID_ASSIGNED',
          category: 'fee_governance',
          newValue: result.permanentStudentId,
          result: 'SUCCESS',
          reason: 'Assigned immutable once-only Permanent Student Ledger ID',
          includeLedger: true
        });
      }

      return res.json({
        success: true,
        permanentStudentId: result.permanentStudentId,
        alreadyAssigned: result.alreadyAssigned
      });
    } catch (err: any) {
      console.error('[PERMANENT_STUDENT_ID] error:', err);
      return res.status(500).json({ error: 'Failed to assign Permanent Student Ledger ID.' });
    }
  });

  // 4b. Atomic Pending User Activation + Once-Only Permanent Student ID Assignment
  app.post('/api/students/approve', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const studentUid = String(req.body?.studentUid || '').trim();
      if (!studentUid || !/^[a-zA-Z0-9_-]{3,128}$/.test(studentUid)) {
        return res.status(400).json({ error: 'Valid studentUid is required.' });
      }

      const db = resolveServerDb();
      const canonicalSeqRef = db.collection('document_sequences').doc('SEQ_STUDENT');
      const legacySeqRef = db.collection('document_sequences').doc('PERMANENT_STUDENT_ID');
      const createSeqRef = db.collection('document_sequences').doc('student_id');
      const userRef = db.collection('users').doc(studentUid);

      const [canonicalPreSnap, legacyPreSnap, createPreSnap, existingStudentsSnap] = await Promise.all([
        canonicalSeqRef.get(),
        legacySeqRef.get(),
        createSeqRef.get(),
        db.collection('users').where('role', '==', 'student').get()
      ]);

      let scannedMaxSeq = 0;
      const activeStudentsByClassRoll = new Set<string>();
      existingStudentsSnap.forEach((docSnap: any) => {
        const d = docSnap.data() || {};
        if (!canonicalPreSnap.exists && !legacyPreSnap.exists && !createPreSnap.exists) {
          const parsed = Math.max(
            parsePermanentStudentLedgerSequence(d.permanentStudentId),
            parsePermanentStudentLedgerSequence(d.studentId)
          );
          if (parsed > scannedMaxSeq) scannedMaxSeq = parsed;
        }
        if (docSnap.id !== studentUid && d.status === 'active') {
          const cls = String(d.class || '').trim().toLowerCase();
          const roll = String(d.rollNumber || d.rollNo || '').trim().toLowerCase();
          if (cls && roll) {
            activeStudentsByClassRoll.add(`${cls}::${roll}`);
          }
        }
      });

      const result = await db.runTransaction(async (tx) => {
        const [uSnap, cSnap, lSnap, sSnap] = await Promise.all([
          tx.get(userRef),
          tx.get(canonicalSeqRef),
          tx.get(legacySeqRef),
          tx.get(createSeqRef)
        ]);
        if (!uSnap.exists) {
          return { ok: false, status: 404, error: 'User profile not found.' };
        }
        const uData = uSnap.data() || {};
        const userRole = String(uData.role || '').toLowerCase();

        if (userRole === 'student') {
          const cls = String(uData.class || '').trim().toLowerCase();
          const roll = String(uData.rollNumber || uData.rollNo || '').trim().toLowerCase();
          if (cls && roll && activeStudentsByClassRoll.has(`${cls}::${roll}`)) {
            return {
              ok: false,
              status: 409,
              error: `Duplicate Roll Number (${roll}) already exists in Class ${uData.class}.`
            };
          }

          const existingRaw = String(uData.permanentStudentId || uData.studentId || '').trim().toUpperCase();
          const isValidCanonicalOrLegacy =
            /^STU\d{6,}$/.test(existingRaw) ||
            /^STU[-_]\d{4,}$/.test(existingRaw) ||
            /^SA[-_A-Z0-9]{4,20}$/.test(existingRaw);

          const nowIso = new Date().toISOString();
          if (existingRaw && isValidCanonicalOrLegacy) {
            tx.set(
              userRef,
              {
                status: 'active',
                active: true,
                approvedAtIso: nowIso,
                approvedByUid: adminUser.uid,
                permanentStudentId: existingRaw,
                studentId: existingRaw,
                permanentStudentIdImmutable: true
              },
              { merge: true }
            );
            return { ok: true, status: 200, permanentStudentId: existingRaw, alreadyAssigned: true, studentName: uData.fullName || '' };
          }

          const cData = cSnap.exists ? cSnap.data() || {} : {};
          const lData = lSnap.exists ? lSnap.data() || {} : {};
          const sData = sSnap.exists ? sSnap.data() || {} : {};
          const currentSeq = Math.max(
            scannedMaxSeq,
            Number(cData.lastIssuedSequence || 0),
            Number(cData.lastNumber || 0),
            Number(cData.current || 0),
            Number(lData.lastIssuedSequence || 0),
            Number(lData.lastNumber || 0),
            Number(sData.lastNumber || 0),
            Number(sData.current || 0)
          );
          const nextSeq = currentSeq + 1;
          const newPermanentId = formatPermanentStudentLedgerId(nextSeq);

          const seqPayload = {
            docType: 'PERMANENT_STUDENT_ID',
            prefix: 'STU',
            current: nextSeq,
            lastIssuedSequence: nextSeq,
            lastNumber: nextSeq,
            lastAssignedStudentUid: studentUid,
            lastAssignedId: newPermanentId,
            updatedAtIso: nowIso,
            updatedAt: FieldValue.serverTimestamp()
          };
          tx.set(canonicalSeqRef, seqPayload, { merge: true });
          tx.set(legacySeqRef, seqPayload, { merge: true });
          tx.set(createSeqRef, seqPayload, { merge: true });
          tx.set(
            userRef,
            {
              status: 'active',
              active: true,
              approvedAtIso: nowIso,
              approvedByUid: adminUser.uid,
              permanentStudentId: newPermanentId,
              studentId: newPermanentId,
              permanentStudentIdAssignedAtIso: nowIso,
              permanentStudentIdAssignedByUid: adminUser.uid,
              permanentStudentIdImmutable: true
            },
            { merge: true }
          );
          return { ok: true, status: 200, permanentStudentId: newPermanentId, alreadyAssigned: false, studentName: uData.fullName || '' };
        }

        // Non-student account activation
        tx.set(
          userRef,
          {
            status: 'active',
            active: true,
            approvedAtIso: new Date().toISOString(),
            approvedByUid: adminUser.uid
          },
          { merge: true }
        );
        return { ok: true, status: 200, permanentStudentId: undefined, alreadyAssigned: false, studentName: uData.fullName || '' };
      });

      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }

      if (result.permanentStudentId && !result.alreadyAssigned) {
        await recordServerAuditLog({
          actorUid: adminUser.uid,
          actorEmail: adminUser.email,
          actorName: adminUser.userData?.fullName || adminUser.email,
          actorRole: adminUser.role,
          adminTier: adminUser.adminTier,
          targetType: 'student_permanent_id',
          targetUid: studentUid,
          targetId: studentUid,
          studentUid,
          studentId: result.permanentStudentId,
          studentName: result.studentName,
          action: 'PERMANENT_STUDENT_ID_ASSIGNED',
          category: 'fee_governance',
          newValue: result.permanentStudentId,
          result: 'SUCCESS',
          reason: 'Atomic student account approval and Permanent Student Ledger ID assignment',
          includeLedger: true
        });
      }

      return res.json({
        success: true,
        permanentStudentId: result.permanentStudentId,
        alreadyAssigned: result.alreadyAssigned
      });
    } catch (err: any) {
      console.error('[STUDENT_APPROVE] error:', err);
      return res.status(500).json({ error: 'Failed to approve student account atomically.' });
    }
  });

  // 5. IDOR-Proof Sanitized Student Fee Ledger Endpoint (Own UID or Verified Sibling Family ID Only)
  app.get('/api/student/fee-ledger', rateLimiter(120, 60000), async (req: Request, res: Response) => {
    try {
      const caller = await verifyUserAuth(req, res);
      if (!caller) return;
      if (caller.role !== 'student' && caller.role !== 'admin') {
        return res.status(403).json({ error: 'Forbidden: Student fee ledger is restricted to students and administrators.' });
      }

      const db = resolveServerDb();
      const queryStudentUid = String(req.query.studentUid || '').trim();
      const queryStudentId = String(req.query.studentId || '').trim();
      if (queryStudentUid && queryStudentId && queryStudentUid !== queryStudentId) {
        return res.status(403).json({ error: 'Forbidden: Conflicting student identifiers.' });
      }
      const requestedStudentUid = queryStudentUid || queryStudentId || caller.uid;
      const requestedYear = String(req.query.academicYear || '').trim();

      let targetStudentUid = caller.uid;
      let targetUserData = caller.userData;

      if (requestedStudentUid !== caller.uid) {
        if (caller.role === 'admin') {
          const tSnap = await db.collection('users').doc(requestedStudentUid).get();
          if (!tSnap.exists) return res.status(404).json({ error: 'Student not found.' });
          targetStudentUid = requestedStudentUid;
          targetUserData = tSnap.data() || {};
        } else {
          // Strict sibling verification: BOTH students must share a non-empty verified familyId
          const callerFamilyId = String(caller.userData?.familyId || '').trim();
          if (!callerFamilyId) {
            return res.status(403).json({ error: 'Forbidden: You can only view your own fee ledger.' });
          }
          const tSnap = await db.collection('users').doc(requestedStudentUid).get();
          if (!tSnap.exists) {
            return res.status(403).json({ error: 'Forbidden: Unauthorized student ledger access.' });
          }
          const siblingData = tSnap.data() || {};
          if (
            String(siblingData.role || '').toLowerCase() !== 'student' ||
            String(siblingData.familyId || '').trim() !== callerFamilyId
          ) {
            return res.status(403).json({ error: 'Forbidden: Unauthorized student ledger access.' });
          }
          targetStudentUid = requestedStudentUid;
          targetUserData = siblingData;
        }
      }

      const targetPermId = String(targetUserData?.permanentStudentId || targetUserData?.studentId || '').trim();
      const idQueries = [targetStudentUid];
      if (targetPermId && targetPermId !== targetStudentUid) {
        idQueries.push(targetPermId);
      }

      const [billsSnaps, txSnaps, advSnaps, regSnaps, legacyFeeSnaps, feeStructSnap] = await Promise.all([
        Promise.all(idQueries.map((id) => db.collection('remitBills').where('studentId', '==', id).get())),
        Promise.all(idQueries.map((id) => db.collection('transactions').where('studentId', '==', id).get())),
        Promise.all(idQueries.map((id) => db.collection('student_advances').where('studentId', '==', id).get())),
        Promise.all(idQueries.map((id) => db.collection('student_physical_registers').where('studentId', '==', id).get())),
        Promise.all(idQueries.map((id) => db.collection('studentFees').where('studentId', '==', id).get())),
        db.collection('settings').doc('fee_structure').get()
      ]);

      const dedupeDocs = (snaps: FirebaseFirestore.QuerySnapshot[]) => {
        const seen = new Map<string, FirebaseFirestore.QueryDocumentSnapshot>();
        snaps.forEach((s) => s.docs.forEach((d) => seen.set(d.id, d)));
        return Array.from(seen.values());
      };

      const bills = dedupeDocs(billsSnaps)
        .map((d) => sanitizeStudentLedgerBill(d.id, d.data() || {}))
        .filter((b) => !requestedYear || !b.academicYear || b.academicYear === requestedYear);

      const transactions = dedupeDocs(txSnaps)
        .map((d) => sanitizeStudentLedgerTx(d.id, d.data() || {}))
        .filter((t) => !requestedYear || !t.academicYear || t.academicYear === requestedYear);

      const studentFees = dedupeDocs(legacyFeeSnaps)
        .map((d) => sanitizeStudentLegacyFee(d.id, d.data() || {}))
        .filter((f) => !requestedYear || !f.academicYear || f.academicYear === requestedYear);

      const activeAdvances = dedupeDocs(advSnaps)
        .map((d) => {
          const data = d.data() || {};
          const rem = Math.round(Number(data.remainingAmount ?? data.remainingCredit ?? data.amount ?? 0));
          return {
            id: d.id,
            academicYear: String(data.academicYear || ''),
            receiptNo: String(data.receiptNo || ''),
            originalAmount: Math.round(Number(data.originalAmount || data.amount || 0)),
            remainingAmount: rem,
            remainingCredit: rem,
            amount: rem,
            status: String(data.status || 'ACTIVE'),
            dateBS: String(data.dateBS || '')
          };
        })
        .filter((a) => a.status === 'ACTIVE' && a.remainingAmount > 0);

      const physicalRegisters = dedupeDocs(regSnaps).map((d) => {
        const data = d.data() || {};
        return {
          academicYear: String(data.academicYear || ''),
          registerNo: String(data.registerNo || ''),
          folioPageNo: String(data.folioPageNo || '')
        };
      });

      // Sanitized public fee structure for student's class/overview
      const feeStructureRaw = feeStructSnap.exists ? feeStructSnap.data() || {} : null;
      const sanitizedFeeStructure = feeStructureRaw
        ? {
            academicYear: String(feeStructureRaw.academicYear || '2083'),
            academic: Array.isArray(feeStructureRaw.academic) ? feeStructureRaw.academic : [],
            transport: Array.isArray(feeStructureRaw.transport) ? feeStructureRaw.transport : []
          }
        : null;

      // Verified siblings list (minimal non-sensitive fields only)
      const verifiedFamilyId = String(targetUserData?.familyId || '').trim();
      let verifiedSiblings: Array<{ uid: string; fullName: string; class: string; permanentStudentId: string }> = [];
      if (verifiedFamilyId) {
        const sibSnap = await db.collection('users').where('familyId', '==', verifiedFamilyId).get();
        verifiedSiblings = sibSnap.docs
          .filter((d) => String(d.data()?.role || '').toLowerCase() === 'student')
          .map((d) => ({
            uid: d.id,
            fullName: String(d.data()?.fullName || 'Student'),
            class: String(d.data()?.class || ''),
            permanentStudentId: String(d.data()?.permanentStudentId || '')
          }));
      }

      const activeBills = bills.filter((b) => !['void', 'cancelled', 'deleted'].includes(b.status.toLowerCase()));
      const totalBilled = activeBills.reduce((s, b) => s + b.totalAmount, 0);
      const totalPaid = activeBills.reduce((s, b) => s + b.paidAmount, 0);
      const totalDue = activeBills.reduce((s, b) => s + b.dueAmount, 0);
      const totalAdvanceAvailable = activeAdvances.reduce((s, a) => s + a.remainingAmount, 0);

      return res.json({
        success: true,
        student: {
          uid: targetStudentUid,
          fullName: String(targetUserData?.fullName || targetUserData?.name || ''),
          class: String(targetUserData?.class || ''),
          section: String(targetUserData?.section || ''),
          rollNumber: String(targetUserData?.rollNumber || targetUserData?.rollNo || ''),
          permanentStudentId: String(targetUserData?.permanentStudentId || targetUserData?.studentId || ''),
          feeLifecycleStatus: String(targetUserData?.feeLifecycleStatus || 'ACTIVE'),
          familyId: verifiedFamilyId || null,
          fatherName: String(targetUserData?.fatherName || ''),
          guardianName: String(targetUserData?.guardianName || targetUserData?.parentName || ''),
          phone: String(targetUserData?.phone || targetUserData?.mobileNumber || ''),
          hasTransportation: String(targetUserData?.hasTransportation || 'No'),
          transportFee: Math.round(Number(targetUserData?.transportFee || 0)),
          hasComputer: String(targetUserData?.hasComputer || 'No'),
          computerFee: Math.round(Number(targetUserData?.computerFee || 0)),
          scholarshipStatus: String(targetUserData?.scholarshipStatus || 'Not Provided'),
          scholarshipAmount: Math.round(Number(targetUserData?.scholarshipAmount || 0)),
          scholarshipReason: String(targetUserData?.scholarshipReason || targetUserData?.scholarshipDescription || ''),
          advanceBalance: Math.round(Number(targetUserData?.advanceBalance ?? totalAdvanceAvailable)),
          previousDue: Math.round(Number(targetUserData?.previousDue ?? targetUserData?.previousYearDue ?? targetUserData?.previousYearBalance ?? targetUserData?.backDues ?? 0))
        },
        feeStructure: sanitizedFeeStructure,
        physicalRegisters,
        verifiedSiblings,
        summary: {
          totalBilled,
          totalPaid,
          totalDue,
          totalAdvanceAvailable
        },
        bills,
        studentFees,
        transactions,
        activeAdvances
      });
    } catch (err: any) {
      console.error('[STUDENT_FEE_LEDGER] error:', err);
      return res.status(500).json({ error: 'Failed to load student fee ledger.' });
    }
  });

  // 5b. Deduplicated In-App Student Fee Event Notification Endpoint (Admin-only, strictly student-safe payload)
  app.post('/api/fees/notify-student', rateLimiter(120, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const studentUid = String(req.body?.studentUid || '').trim();
      const eventType = String(req.body?.eventType || '').trim().toUpperCase();
      const referenceNo = String(req.body?.referenceNo || '').trim().slice(0, 80);
      const amount = Math.round(Number(req.body?.amount || 0));
      const academicYear = String(req.body?.academicYear || '').trim().slice(0, 20);
      const billingPeriod = String(req.body?.billingPeriod || '').trim().slice(0, 120);

      const allowedTypes = new Set(['BILL_GENERATED', 'PAYMENT_RECEIPT', 'PAYMENT_REFUND', 'DUE_REMINDER', 'ADVANCE_CREDITED']);
      if (!studentUid || !/^[a-zA-Z0-9_-]{3,128}$/.test(studentUid)) {
        return res.status(400).json({ error: 'Valid studentUid is required.' });
      }
      if (!allowedTypes.has(eventType)) {
        return res.status(400).json({ error: 'Unsupported fee notification eventType.' });
      }

      const db = resolveServerDb();
      const userSnap = await db.collection('users').doc(studentUid).get();
      if (!userSnap.exists) {
        return res.status(404).json({ error: 'Recipient student not found.' });
      }
      const userData = userSnap.data() || {};
      if (String(userData.role || '').toLowerCase() !== 'student') {
        return res.status(400).json({ error: 'Fee notifications can only target student accounts.' });
      }

      const deterministicKey = JSON.stringify(['FEE_NOTIFICATION', eventType, studentUid, referenceNo || Date.now().toString()]);
      const notificationId = crypto.createHash('sha256').update(deterministicKey).digest('hex');
      const notifRef = db.collection('notifications').doc(notificationId);
      const existing = await notifRef.get();
      if (existing.exists) {
        return res.json({ success: true, deduplicated: true, notificationId });
      }

      let title = 'Fee Account Update';
      let message = `Your fee account has been updated (NPR ${amount.toLocaleString()}).`;
      if (eventType === 'BILL_GENERATED') {
        title = `New Fee Bill Issued (${referenceNo || 'Bill'})`;
        message = `A fee bill of NPR ${amount.toLocaleString()} has been issued${billingPeriod ? ` for ${billingPeriod}` : ''}${academicYear ? ` (${academicYear} BS)` : ''}. Please check your Account section for details.`;
      } else if (eventType === 'PAYMENT_RECEIPT') {
        title = `Cash Fee Receipt Confirmed (${referenceNo || 'Receipt'})`;
        message = `Cash payment of NPR ${amount.toLocaleString()} has been received and applied to your fee account. Receipt ${referenceNo || ''} is now available in your portal.`;
      } else if (eventType === 'PAYMENT_REFUND') {
        title = `Fee Refund Processed (${referenceNo || 'Refund'})`;
        message = `A cash fee refund of NPR ${amount.toLocaleString()} has been recorded on your ledger. Check your Account history for updated dues.`;
      } else if (eventType === 'ADVANCE_CREDITED') {
        title = `Advance Credit Added (${referenceNo || 'Credit'})`;
        message = `An advance credit of NPR ${amount.toLocaleString()} has been added to your student fee account for upcoming bills.`;
      } else if (eventType === 'DUE_REMINDER') {
        title = `Fee Due Reminder${academicYear ? ` (${academicYear} BS)` : ''}`;
        message = `You have an outstanding fee balance of NPR ${amount.toLocaleString()}. Please settle at the school office in cash.`;
      }

      await notifRef.set({
        notificationId,
        recipientUid: studentUid,
        recipientRole: 'student',
        type: `FEE_${eventType}`,
        eventType: `FEE_${eventType}`,
        eventId: referenceNo || notificationId,
        referenceNo,
        amount,
        academicYear,
        title,
        message,
        link: '/account',
        read: false,
        isRead: false,
        createdAt: FieldValue.serverTimestamp(),
        createdAtIso: new Date().toISOString()
      });

      return res.json({ success: true, deduplicated: false, notificationId });
    } catch (err: any) {
      console.error('[FEE_NOTIFY_STUDENT] error:', err);
      return res.status(500).json({ error: 'Failed to dispatch student fee notification.' });
    }
  });

  // 6. One-Way Firestore -> Google Sheets Backup Outbox Queue, Service Account Config & Status
  app.get('/api/fees/backup/sheets-config', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const db = resolveServerDb();
      const activeCfg = loadServerFirebaseConfig();
      const sa = resolveGoogleSheetsServiceAccount();
      const envSheetRaw = String(process.env.GOOGLE_BACKUP_SPREADSHEET_ID || '').trim();
      const envFolderRaw = String(process.env.GOOGLE_BACKUP_DRIVE_FOLDER_ID || '').trim();

      let savedSheetId = '';
      let savedFolderId = '';
      try {
        const cfgSnap = await db.collection('settings').doc('fee_backup_sheets_config').get();
        if (cfgSnap.exists) {
          const d = cfgSnap.data() || {};
          savedSheetId = String(d.targetSpreadsheetId || '').trim();
          savedFolderId = String(d.targetFolderId || '').trim();
        }
      } catch {
        // Non-fatal if settings doc not readable yet
      }

      const effectiveSheetId = envSheetRaw ? extractGoogleResourceId(envSheetRaw, 'spreadsheet') : savedSheetId;
      const effectiveFolderId = envFolderRaw ? extractGoogleResourceId(envFolderRaw, 'folder') : savedFolderId;

      return res.json({
        configured: Boolean(sa),
        serviceAccountEmail: sa?.clientEmail || null,
        activeProjectId: activeCfg.projectId,
        targetSpreadsheetId: effectiveSheetId,
        targetSpreadsheetUrl: effectiveSheetId ? `https://docs.google.com/spreadsheets/d/${effectiveSheetId}` : null,
        targetFolderId: effectiveFolderId,
        hasEnvSpreadsheetOverride: Boolean(envSheetRaw),
        hasEnvFolderOverride: Boolean(envFolderRaw)
      });
    } catch (err: any) {
      console.error('[FEE_BACKUP] get sheets-config error:', err);
      return res.status(500).json({ error: 'Failed to load Google Sheets backup configuration.' });
    }
  });

  app.post('/api/fees/backup/sheets-config', rateLimiter(20, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;
      if (adminUser.adminTier !== 'primary') {
        return res.status(403).json({ error: 'Forbidden: Only Primary Admin can update the Google Sheets backup target.' });
      }

      const rawSheetInput = String(req.body?.targetSpreadsheetInput ?? req.body?.targetSpreadsheetId ?? '').trim();
      const rawFolderInput = String(req.body?.targetFolderInput ?? req.body?.targetFolderId ?? '').trim();
      const targetSpreadsheetId = rawSheetInput ? extractGoogleResourceId(rawSheetInput, 'spreadsheet') : '';
      const targetFolderId = rawFolderInput ? extractGoogleResourceId(rawFolderInput, 'folder') : '';

      const db = resolveServerDb();
      const activeCfg = loadServerFirebaseConfig();
      const sa = resolveGoogleSheetsServiceAccount();
      const nowIso = new Date().toISOString();

      await db.collection('settings').doc('fee_backup_sheets_config').set(
        {
          targetSpreadsheetId,
          targetFolderId,
          updatedByUid: adminUser.uid,
          updatedByEmail: adminUser.email,
          updatedAtIso: nowIso,
          updatedAt: FieldValue.serverTimestamp()
        },
        { merge: true }
      );

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'settings',
        targetId: 'fee_backup_sheets_config',
        action: 'FEE_BACKUP_SHEETS_CONFIG_UPDATED',
        category: 'fee_governance',
        afterState: {
          targetSpreadsheetId: targetSpreadsheetId || null,
          targetFolderId: targetFolderId || null
        },
        result: 'SUCCESS',
        reason: 'Updated server-side Service Account Google Sheets backup destination',
        includeLedger: true
      });

      const envSheetRaw = String(process.env.GOOGLE_BACKUP_SPREADSHEET_ID || '').trim();
      const envFolderRaw = String(process.env.GOOGLE_BACKUP_DRIVE_FOLDER_ID || '').trim();
      const effectiveSheetId = envSheetRaw ? extractGoogleResourceId(envSheetRaw, 'spreadsheet') : targetSpreadsheetId;
      const effectiveFolderId = envFolderRaw ? extractGoogleResourceId(envFolderRaw, 'folder') : targetFolderId;

      return res.json({
        configured: Boolean(sa),
        serviceAccountEmail: sa?.clientEmail || null,
        activeProjectId: activeCfg.projectId,
        targetSpreadsheetId: effectiveSheetId,
        targetSpreadsheetUrl: effectiveSheetId ? `https://docs.google.com/spreadsheets/d/${effectiveSheetId}` : null,
        targetFolderId: effectiveFolderId,
        hasEnvSpreadsheetOverride: Boolean(envSheetRaw),
        hasEnvFolderOverride: Boolean(envFolderRaw)
      });
    } catch (err: any) {
      if (err instanceof GoogleSheetsBackupError) {
        return res.status(err.status).json({ error: err.message, errorCode: err.errorCode });
      }
      console.error('[FEE_BACKUP] save sheets-config error:', err);
      return res.status(500).json({ error: 'Failed to save Google Sheets backup configuration.' });
    }
  });

  app.post('/api/fees/backup/sheets-export', rateLimiter(10, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const accessToken = String(req.body?.googleAccessToken || '').trim();
      const academicYear = String(req.body?.academicYear || '2083').trim();
      const mode = String(req.body?.mode || 'SNAPSHOT').toUpperCase();
      const db = resolveServerDb();

      const jobId = `BKP_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const nowIso = new Date().toISOString();

      const activeCfg = loadServerFirebaseConfig();
      const collectionSpecs: Array<{ tab: string; collection: string; fallbackCollection?: string; limit: number }> = [
        { tab: 'students', collection: 'users', limit: 2000 },
        { tab: 'fee_structures', collection: 'feeStructures', fallbackCollection: 'fee_structures', limit: 200 },
        { tab: 'fee_structure_versions', collection: 'fee_structure_versions', limit: 500 },
        { tab: 'student_physical_registers', collection: 'student_physical_registers', limit: 3000 },
        { tab: 'remit_bills', collection: 'remitBills', fallbackCollection: 'remit_bills', limit: 5000 },
        { tab: 'student_fees', collection: 'studentFees', fallbackCollection: 'student_fees', limit: 5000 },
        { tab: 'transactions', collection: 'transactions', limit: 5000 },
        { tab: 'student_advances', collection: 'student_advances', limit: 3000 },
        { tab: 'refund_records', collection: 'refund_records', limit: 2000 },
        { tab: 'cash_ledger', collection: 'cash_ledger', limit: 5000 },
        { tab: 'daily_cash_closings', collection: 'daily_cash_closings', limit: 1000 },
        { tab: 'fee_approval_requests', collection: 'fee_approval_requests', limit: 1000 },
        { tab: 'audit_summary', collection: 'ledger_audit_logs', limit: 1000 }
      ];

      const tabCounts: Record<string, number> = {};
      const datasets: Record<string, Array<Record<string, any>>> = {};

      for (const spec of collectionSpecs) {
        try {
          const snap = await db.collection(spec.collection).limit(spec.limit).get();
          const byId = new Map<string, Record<string, any>>();
          for (const d of snap.docs) {
            byId.set(d.id, sanitizeRecordForBackup({ id: d.id, ...(d.data() || {}) }));
          }
          if (spec.fallbackCollection) {
            try {
              const fbSnap = await db.collection(spec.fallbackCollection).limit(spec.limit).get();
              for (const d of fbSnap.docs) {
                if (!byId.has(d.id)) {
                  byId.set(d.id, sanitizeRecordForBackup({ id: d.id, ...(d.data() || {}) }));
                }
              }
            } catch {
              // Non-fatal fallback collection lookup
            }
          }
          let rows = Array.from(byId.values());
          if (spec.tab === 'students') {
            rows = rows.filter((r: any) => String(r.role || '').toLowerCase() === 'student');
          }
          datasets[spec.tab] = rows;
          tabCounts[spec.tab] = rows.length;
        } catch {
          datasets[spec.tab] = [];
          tabCounts[spec.tab] = 0;
        }
      }

      // Enrich `fee_structures` from live `settings/fee_structure` document (or official 14-class schedule fallback)
      try {
        const OFFICIAL_ACADEMIC_FEE_SCHEDULE = [
          { className: 'Play Group', admission: 2000, annual: 3000, tuition: 1500, exam: 300, computer: 0 },
          { className: 'Nursery', admission: 3000, annual: 3000, tuition: 1600, exam: 300, computer: 0 },
          { className: 'LKG', admission: 3000, annual: 3000, tuition: 1700, exam: 300, computer: 0 },
          { className: 'UKG', admission: 3000, annual: 3000, tuition: 1800, exam: 400, computer: 0 },
          { className: 'Class 1', admission: 3500, annual: 3500, tuition: 2000, exam: 400, computer: 250 },
          { className: 'Class 2', admission: 3500, annual: 3500, tuition: 2200, exam: 450, computer: 300 },
          { className: 'Class 3', admission: 3500, annual: 3500, tuition: 2400, exam: 450, computer: 300 },
          { className: 'Class 4', admission: 4000, annual: 3800, tuition: 2600, exam: 500, computer: 400 },
          { className: 'Class 5', admission: 4000, annual: 3800, tuition: 2800, exam: 500, computer: 400 },
          { className: 'Class 6', admission: 4000, annual: 4000, tuition: 3000, exam: 500, computer: 450 },
          { className: 'Class 7', admission: 4000, annual: 4000, tuition: 3300, exam: 600, computer: 450 },
          { className: 'Class 8', admission: 4500, annual: 5000, tuition: 3600, exam: 600, computer: 500 },
          { className: 'Class 9', admission: 4500, annual: 5000, tuition: 4000, exam: 700, computer: 500 },
          { className: 'Class 10', admission: 4500, annual: 5000, tuition: 4300, exam: 700, computer: 500 }
        ];
        const liveStructSnap = await db.collection('settings').doc('fee_structure').get();
        const liveData = liveStructSnap.exists ? (liveStructSnap.data() || {}) : {};
        const academicRows =
          Array.isArray(liveData.academic) && liveData.academic.length > 0
            ? liveData.academic
            : OFFICIAL_ACADEMIC_FEE_SCHEDULE;
        const parseNprInt = (val: unknown): number =>
          Math.max(0, Math.round(Number(String(val ?? 0).replace(/[^0-9.-]/g, '')) || 0));

        const normalizedLive = academicRows.map((row: any, idx: number) => {
          const clsName = String(row?.className || `Class ${idx}`);
          const tuition = parseNprInt(row?.tuition ?? row?.tuitionFee ?? 0);
          const admission = parseNprInt(row?.admission ?? row?.admissionFee ?? 0);
          const annual = parseNprInt(row?.annual ?? row?.annualFee ?? 0);
          const exam = parseNprInt(row?.exam ?? row?.examFee ?? 0);
          const computer = parseNprInt(row?.computer ?? row?.computerFee ?? 0);
          const totalFee = tuition + admission + annual + exam + computer;
          return sanitizeRecordForBackup({
            id: `FS_${String(liveData.academicYear || academicYear)}_${clsName.replace(/\s+/g, '_').toUpperCase()}`,
            academicYear: String(liveData.academicYear || academicYear),
            className: clsName,
            tuition,
            admission,
            annual,
            exam,
            computer,
            totalFee,
            updatedAt: String(liveData.updatedAt || nowIso)
          });
        });

        // Authoritatively export the 14 official class fee structure rows
        datasets.fee_structures = normalizedLive;
        tabCounts.fee_structures = datasets.fee_structures.length;
      } catch {
        // Non-fatal: retain feeStructures collection results
      }

      // Derive 14th tab: bill_items from remit_bills (supporting both `items` and `itemizedCharges`)
      const billItems: Array<Record<string, any>> = [];
      for (const bill of datasets.remit_bills || []) {
        const items = Array.isArray(bill.items) && bill.items.length > 0
          ? bill.items
          : (Array.isArray(bill.itemizedCharges) ? bill.itemizedCharges : []);
        items.forEach((it: any, idx: number) => {
          billItems.push({
            id: `${bill.id}_item_${idx}`,
            billId: bill.id,
            billNo: bill.billNo || '',
            studentId: bill.studentId || '',
            academicYear: bill.academicYear || '',
            title: String(it?.title || it?.name || ''),
            category: String(it?.category || ''),
            amount: Math.round(Number(it?.amount ?? it?.total ?? 0))
          });
        });
      }
      datasets.bill_items = billItems;
      tabCounts.bill_items = billItems.length;

      const totalRows = Object.values(tabCounts).reduce((a, b) => a + b, 0);
      const checksum = crypto.createHash('sha256').update(JSON.stringify(tabCounts)).digest('hex').slice(0, 16);

      let lastSuccessfulBackupIso: string | null = null;
      try {
        const recentJobsSnap = await db.collection('backup_export_jobs').limit(25).get();
        const completedJobs = recentJobsSnap.docs
          .map((d: any) => d.data() || {})
          .filter((j: any) => String(j.status || '').toUpperCase() === 'COMPLETED')
          .sort((a: any, b: any) =>
            String(b.completedAtIso || b.updatedAtIso || b.createdAtIso || '').localeCompare(
              String(a.completedAtIso || a.updatedAtIso || a.createdAtIso || '')
            )
          );
        if (completedJobs.length > 0) {
          lastSuccessfulBackupIso =
            completedJobs[0].completedAtIso || completedJobs[0].updatedAtIso || completedJobs[0].createdAtIso || null;
        }
      } catch {
        // Non-fatal: proceed with null if no prior backup jobs exist
      }

      const jobRecord: Record<string, any> = {
        id: jobId,
        direction: 'FIRESTORE_TO_SHEETS_ONE_WAY',
        mode,
        authMethod: mode === 'SERVICE_ACCOUNT_PUSH' ? 'SERVER_SERVICE_ACCOUNT' : (accessToken ? 'CLIENT_OAUTH' : 'SNAPSHOT_ONLY'),
        academicYear,
        sourceProjectId: activeCfg.projectId,
        sourceDatabaseId: activeCfg.firestoreDatabaseId || '(default)',
        status: mode === 'SERVICE_ACCOUNT_PUSH' ? 'PROCESSING' : (accessToken ? 'PROCESSING' : 'READY_FOR_CLIENT_SYNC'),
        tabCount: Object.keys(datasets).length,
        tabCounts,
        totalRows,
        checksum,
        lastSuccessfulBackupIso,
        retryCount: 0,
        initiatedByUid: adminUser.uid,
        initiatedByEmail: adminUser.email,
        createdAtIso: nowIso,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      };

      await db.collection('backup_export_jobs').doc(jobId).set(jobRecord);

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'backup_export_job',
        targetId: jobId,
        academicYear,
        action: 'FEE_BACKUP_SNAPSHOT_GENERATED',
        category: 'fee_governance',
        afterState: {
          sourceProjectId: activeCfg.projectId,
          sourceDatabaseId: activeCfg.firestoreDatabaseId || '(default)',
          authMethod: jobRecord.authMethod,
          tabCount: Object.keys(datasets).length,
          totalRows,
          checksum
        },
        result: 'SUCCESS',
        reason: `One-way backup snapshot prepared from ${activeCfg.projectId} (${Object.keys(datasets).length} tabs, ${totalRows} rows)`,
        includeLedger: true
      });

      if (mode === 'SERVICE_ACCOUNT_PUSH') {
        const actorName = adminUser.userData?.fullName || adminUser.email || 'Administrator';
        const bundle = buildStructuredBackupBundle({
          academicYear,
          generatedBy: actorName,
          rawDatasets: datasets as any,
          backupId: jobId,
          exportStatus: 'COMPLETED',
          generatedAtIso: nowIso,
          lastSuccessfulBackupIso
        });

        let savedSheetId = '';
        let savedFolderId = '';
        try {
          const cfgSnap = await db.collection('settings').doc('fee_backup_sheets_config').get();
          if (cfgSnap.exists) {
            const cfgData = cfgSnap.data() || {};
            savedSheetId = String(cfgData.targetSpreadsheetId || '').trim();
            savedFolderId = String(cfgData.targetFolderId || '').trim();
          }
        } catch {
          // Non-fatal
        }

        const reqSheetRaw = String(req.body?.targetSpreadsheetInput ?? req.body?.targetSpreadsheetId ?? '').trim();
        const reqFolderRaw = String(req.body?.targetFolderInput ?? req.body?.targetFolderId ?? '').trim();
        const envSheetRaw = String(process.env.GOOGLE_BACKUP_SPREADSHEET_ID || '').trim();
        const envFolderRaw = String(process.env.GOOGLE_BACKUP_DRIVE_FOLDER_ID || '').trim();

        const approvedSheetId = envSheetRaw ? extractGoogleResourceId(envSheetRaw, 'spreadsheet') : savedSheetId;
        const approvedFolderId = envFolderRaw ? extractGoogleResourceId(envFolderRaw, 'folder') : savedFolderId;

        if (adminUser.adminTier !== 'primary') {
          let requestedSheetId = '';
          let requestedFolderId = '';
          try {
            requestedSheetId = reqSheetRaw ? extractGoogleResourceId(reqSheetRaw, 'spreadsheet') : '';
            requestedFolderId = reqFolderRaw ? extractGoogleResourceId(reqFolderRaw, 'folder') : '';
          } catch (valErr: any) {
            return res.status(400).json({ error: valErr?.message || 'Invalid Google Sheet or Folder ID.' });
          }
          if (
            (requestedSheetId && requestedSheetId !== approvedSheetId) ||
            (requestedFolderId && requestedFolderId !== approvedFolderId)
          ) {
            return res.status(403).json({
              error: 'Forbidden: Only Primary Admin can specify a custom Google Sheet or Drive Folder target.'
            });
          }
        }

        const targetSpreadsheetId =
          adminUser.adminTier === 'primary'
            ? (reqSheetRaw || approvedSheetId)
            : approvedSheetId;
        const targetFolderId =
          adminUser.adminTier === 'primary'
            ? (reqFolderRaw || approvedFolderId)
            : approvedFolderId;

        try {
          const pushed = await pushBackupSnapshotViaServiceAccount({
            bundle,
            targetSpreadsheetId,
            targetFolderId,
            shareWithEmails: [adminUser.email, BOOTSTRAP_OWNER_EMAIL],
            maxRetries: 3
          });

          const completedIso = new Date().toISOString();
          await db.collection('backup_export_jobs').doc(jobId).set(
            {
              status: 'COMPLETED',
              authMethod: 'SERVER_SERVICE_ACCOUNT',
              serviceAccountEmail: pushed.serviceAccountEmail,
              writeStrategy: pushed.writeStrategy,
              spreadsheetId: pushed.spreadsheetId,
              spreadsheetUrl: pushed.spreadsheetUrl,
              tabsWritten: Object.keys(datasets),
              retryCount: pushed.retryCount,
              formattingApplied: pushed.formattingApplied,
              completedAtIso: completedIso,
              updatedAtIso: completedIso,
              updatedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );

          await recordServerAuditLog({
            actorUid: adminUser.uid,
            actorEmail: adminUser.email,
            actorName,
            actorRole: adminUser.role,
            adminTier: adminUser.adminTier,
            targetType: 'backup_export_job',
            targetId: jobId,
            academicYear,
            action: 'FEE_BACKUP_COMPLETED',
            category: 'fee_governance',
            afterState: {
              status: 'COMPLETED',
              authMethod: 'SERVER_SERVICE_ACCOUNT',
              serviceAccountEmail: pushed.serviceAccountEmail,
              writeStrategy: pushed.writeStrategy,
              spreadsheetId: pushed.spreadsheetId,
              sourceProjectId: activeCfg.projectId,
              tabsCount: pushed.tabsWritten,
              retryCount: pushed.retryCount
            },
            result: 'SUCCESS',
            reason: `Server Service Account Sheets backup completed (${pushed.tabsWritten} tabs, ${totalRows} rows, strategy=${pushed.writeStrategy})`,
            includeLedger: true
          });

          return res.json({
            success: true,
            jobId,
            authMethod: 'SERVER_SERVICE_ACCOUNT',
            serviceAccountEmail: pushed.serviceAccountEmail,
            writeStrategy: pushed.writeStrategy,
            spreadsheetId: pushed.spreadsheetId,
            spreadsheetUrl: pushed.spreadsheetUrl,
            tabsWritten: pushed.tabsWritten,
            totalSheetsCreated: pushed.totalSheetsCreated,
            formattingApplied: pushed.formattingApplied,
            retryCount: pushed.retryCount,
            sourceProjectId: activeCfg.projectId,
            sourceDatabaseId: activeCfg.firestoreDatabaseId || '(default)',
            checksum,
            tabCounts,
            totalRows,
            generatedAtIso: nowIso,
            completedAtIso: completedIso
          });
        } catch (pushErr: any) {
          const failedIso = new Date().toISOString();
          const errMessage = String(pushErr?.message || 'Service Account Google Sheets export failed').slice(0, 800);
          const errorCode = pushErr instanceof GoogleSheetsBackupError ? pushErr.errorCode : 'GOOGLE_SHEETS_PUSH_FAILED';
          const serviceAccountEmail =
            pushErr instanceof GoogleSheetsBackupError
              ? pushErr.serviceAccountEmail
              : resolveGoogleSheetsServiceAccount()?.clientEmail || null;
          const activationUrls = pushErr instanceof GoogleSheetsBackupError ? pushErr.activationUrls : [];
          const retryCount = pushErr instanceof GoogleSheetsBackupError ? pushErr.retryCount : 0;

          await db.collection('backup_export_jobs').doc(jobId).set(
            {
              status: 'FAILED',
              authMethod: 'SERVER_SERVICE_ACCOUNT',
              serviceAccountEmail,
              errorCode,
              errorMessage: errMessage,
              retryCount,
              failedAtIso: failedIso,
              updatedAtIso: failedIso,
              updatedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );

          await recordServerAuditLog({
            actorUid: adminUser.uid,
            actorEmail: adminUser.email,
            actorName,
            actorRole: adminUser.role,
            adminTier: adminUser.adminTier,
            targetType: 'backup_export_job',
            targetId: jobId,
            academicYear,
            action: 'FEE_BACKUP_FAILED',
            category: 'fee_governance',
            afterState: {
              status: 'FAILED',
              authMethod: 'SERVER_SERVICE_ACCOUNT',
              serviceAccountEmail,
              errorCode,
              sourceProjectId: activeCfg.projectId,
              retryCount
            },
            result: 'FAILED',
            reason: errMessage,
            includeLedger: true
          });

          return res.status(pushErr instanceof GoogleSheetsBackupError ? pushErr.status : 500).json({
            success: false,
            jobId,
            error: errMessage,
            errorCode,
            serviceAccountEmail,
            activationUrls
          });
        }
      }

      return res.json({
        success: true,
        jobId,
        sourceProjectId: activeCfg.projectId,
        sourceDatabaseId: activeCfg.firestoreDatabaseId || '(default)',
        checksum,
        tabCounts,
        totalRows,
        generatedAtIso: nowIso,
        lastSuccessfulBackupIso,
        datasets
      });
    } catch (err: any) {
      console.error('[FEE_BACKUP] export error:', err);
      return res.status(500).json({ error: 'Failed to generate one-way fee backup snapshot.' });
    }
  });

  app.get('/api/fees/backup/status', rateLimiter(60, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;
      const db = resolveServerDb();
      const snap = await db.collection('backup_export_jobs').limit(25).get();
      const jobs = snap.docs
        .map((d: any) => ({ id: d.id, ...(d.data() || {}) }))
        .sort((a: any, b: any) => String(b.createdAtIso || '').localeCompare(String(a.createdAtIso || '')));
      return res.json({ success: true, jobs });
    } catch (err: any) {
      console.error('[FEE_BACKUP] status error:', err);
      return res.status(500).json({ error: 'Failed to load backup job status.' });
    }
  });

  app.post('/api/fees/backup/status', rateLimiter(30, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const body = req.body || {};
      const jobId = String(body.jobId || '').trim();
      const status = String(body.status || '').trim().toUpperCase();
      if (!jobId || !['COMPLETED', 'FAILED'].includes(status)) {
        return res.status(400).json({ error: 'Valid jobId and status (COMPLETED or FAILED) are required.' });
      }

      const db = resolveServerDb();
      const jobRef = db.collection('backup_export_jobs').doc(jobId);
      const jobSnap = await jobRef.get();
      if (!jobSnap.exists) {
        return res.status(404).json({ error: 'Backup export job not found.' });
      }

      const nowIso = new Date().toISOString();
      const retryCount = Math.max(0, Math.round(Number(body.retryCount || 0)));
      const tabsWritten = Array.isArray(body.tabsWritten) ? body.tabsWritten.map((t: any) => String(t)) : undefined;
      const updatePayload: Record<string, any> = {
        status,
        retryCount,
        updatedAtIso: nowIso,
        updatedAt: FieldValue.serverTimestamp()
      };
      if (status === 'COMPLETED') {
        updatePayload.completedAtIso = nowIso;
        if (body.spreadsheetId) updatePayload.spreadsheetId = String(body.spreadsheetId).trim();
        if (body.spreadsheetUrl) updatePayload.spreadsheetUrl = String(body.spreadsheetUrl).trim();
        if (tabsWritten) updatePayload.tabsWritten = tabsWritten;
      } else {
        updatePayload.failedAtIso = nowIso;
        updatePayload.errorMessage = String(body.errorMessage || 'Google Sheets backup sync failed').trim().slice(0, 500);
      }

      await jobRef.set(updatePayload, { merge: true });

      await recordServerAuditLog({
        actorUid: adminUser.uid,
        actorEmail: adminUser.email,
        actorName: adminUser.userData?.fullName || adminUser.email,
        actorRole: adminUser.role,
        adminTier: adminUser.adminTier,
        targetType: 'backup_export_job',
        targetId: jobId,
        action: status === 'COMPLETED' ? 'FEE_BACKUP_COMPLETED' : 'FEE_BACKUP_FAILED',
        category: 'fee_governance',
        afterState: {
          status,
          retryCount,
          spreadsheetId: updatePayload.spreadsheetId || null,
          tabsCount: tabsWritten ? tabsWritten.length : 0
        },
        result: status === 'COMPLETED' ? 'SUCCESS' : 'FAILED',
        reason: status === 'COMPLETED'
          ? `One-way Sheets backup completed (${tabsWritten?.length || 0} tabs, ${retryCount} retries)`
          : updatePayload.errorMessage,
        includeLedger: true
      });

      return res.json({ success: true, jobId, status, retryCount });
    } catch (err: any) {
      console.error('[FEE_BACKUP] update status error:', err);
      return res.status(500).json({ error: 'Failed to update backup job status.' });
    }
  });

  // 4c. Durable & Idempotent Restore Rehearsal Audit Persistence Endpoint (DEFECT-BKP-01 Remediation)
  app.post('/api/fees/backup/restore-rehearsal-audit', rateLimiter(30, 60000), async (req: Request, res: Response) => {
    try {
      const adminUser = await requireAdminAuth(req, res);
      if (!adminUser) return;

      const body = req.body || {};

      // Security safeguard #5: Reject if incoming audit payload contains any raw secrets/tokens/PINs
      if (containsSensitiveKeyRecursive(body)) {
        return res.status(400).json({
          code: 'SENSITIVE_PAYLOAD_REJECTED',
          error: 'Restore rehearsal audit payload must never contain access tokens, PINs, secrets, or sensitive credentials.'
        });
      }

      const backupJobId = String(body.backupJobId || body.jobId || '').trim().slice(0, 128);
      if (!backupJobId) {
        return res.status(400).json({ error: 'backupJobId is required to persist a restore rehearsal audit event.' });
      }

      const rawPkgYear = String(body.academicYear || body.packageAcademicYear || '').trim();
      const rawExpectedYear = String(body.expectedAcademicYear || rawPkgYear || '').trim();
      const normPkgYear = rawPkgYear.replace(/\D/g, '').trim();
      const normExpectedYear = rawExpectedYear.replace(/\D/g, '').trim();
      const serverAcademicYearMatched =
        Boolean(normPkgYear && normExpectedYear && normPkgYear === normExpectedYear) &&
        body.academicYearMatched !== false;

      const checksumMatched = body.checksumMatched === true;
      const schemaComplete = body.schemaComplete === true;
      const zeroSensitiveKeysDetected = body.zeroSensitiveKeysDetected === true;
      const clientErrors = Array.isArray(body.errors)
        ? body.errors.map((e: any) => String(e).slice(0, 300)).slice(0, 20)
        : [];
      if (!serverAcademicYearMatched && !clientErrors.some((e: string) => /academic year/i.test(e))) {
        clientErrors.push(
          `Academic year mismatch: backup package academicYear "${rawPkgYear || 'unspecified'}" does not match expected session "${rawExpectedYear || 'unspecified'}".`
        );
      }

      // Fail-closed status derivation (Safeguard #6: a failed rehearsal can NEVER be recorded as PASSED)
      const serverDerivedPassed =
        checksumMatched &&
        schemaComplete &&
        zeroSensitiveKeysDetected &&
        serverAcademicYearMatched &&
        clientErrors.length === 0 &&
        body.valid !== false;

      const finalStatus: 'PASSED' | 'FAILED' = serverDerivedPassed ? 'PASSED' : 'FAILED';
      const clientRequestedStatus = String(body.finalStatus || body.status || '').trim().toUpperCase();
      const forcedPassRejected = clientRequestedStatus === 'PASSED' && !serverDerivedPassed;

      const activeCfg = loadServerFirebaseConfig();
      const sourceProjectId = String(body.sourceProjectId || activeCfg.projectId || '').trim();
      const sourceDatabaseId = String(body.sourceDatabaseId || activeCfg.firestoreDatabaseId || '(default)').trim();
      const checksumSha256 = String(body.checksumSha256 || '').trim().slice(0, 128);
      const totalRestoredRecords = Math.max(0, Math.round(Number(body.totalRestoredRecords || 0)));

      const rawTotals = body.financialTotals && typeof body.financialTotals === 'object' ? body.financialTotals : {};
      const financialTotals = {
        activeBillsTotal: Math.round(Number(rawTotals.activeBillsTotal || 0)),
        successfulCollectionsTotal: Math.round(Number(rawTotals.successfulCollectionsTotal || 0)),
        refundsTotal: Math.round(Number(rawTotals.refundsTotal || 0))
      };

      const rawCounts =
        body.restoredCollectionCounts && typeof body.restoredCollectionCounts === 'object'
          ? body.restoredCollectionCounts
          : {};
      const restoredCollectionCounts: Record<string, number> = {};
      for (const [k, v] of Object.entries(rawCounts)) {
        if (!BACKUP_SENSITIVE_KEY_REGEX.test(k)) {
          restoredCollectionCounts[String(k).slice(0, 64)] = Math.max(0, Math.round(Number(v || 0)));
        }
      }

      const rawRehearsalKey = String(body.rehearsalKey || body.rehearsalId || '').trim();
      const deterministicKeyHash = crypto
        .createHash('sha256')
        .update(
          rawRehearsalKey ||
            `${backupJobId}::${checksumSha256}::${normPkgYear}::${normExpectedYear}::${finalStatus}::${totalRestoredRecords}`
        )
        .digest('hex')
        .slice(0, 16);

      const safeJobSlug = backupJobId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
      const auditId = `RESTORE_AUDIT_${safeJobSlug}_${deterministicKeyHash}`;

      const db = resolveServerDb();
      const auditRef = db.collection('backup_restore_rehearsals').doc(auditId);
      const jobRef = db.collection('backup_export_jobs').doc(backupJobId);
      const nowIso = new Date().toISOString();
      const actorName = String(adminUser.userData?.fullName || adminUser.email || 'Administrator');

      const txOutcome = await db.runTransaction(async (tx: any) => {
        const [existingAuditSnap, jobSnap] = await Promise.all([tx.get(auditRef), tx.get(jobRef)]);
        if (existingAuditSnap.exists) {
          const existingData = existingAuditSnap.data() || {};
          return {
            ok: true,
            deduplicated: true,
            record: existingData
          };
        }

        const resolvedSourceProject =
          sourceProjectId || (jobSnap.exists ? String(jobSnap.data()?.sourceProjectId || '') : '') || activeCfg.projectId;
        const resolvedSourceDb =
          sourceDatabaseId || (jobSnap.exists ? String(jobSnap.data()?.sourceDatabaseId || '') : '') || '(default)';

        const auditRecord = sanitizeRecordForBackup({
          id: auditId,
          auditId,
          rehearsalKey: rawRehearsalKey || deterministicKeyHash,
          backupJobId,
          actorUid: adminUser.uid,
          actorEmail: adminUser.email,
          actorName,
          actorRole: adminUser.role,
          adminTier: adminUser.adminTier,
          timestamp: nowIso,
          timestampIso: nowIso,
          academicYear: rawPkgYear || rawExpectedYear,
          expectedAcademicYear: rawExpectedYear,
          academicYearMatched: serverAcademicYearMatched,
          sourceProject: resolvedSourceProject,
          sourceProjectId: resolvedSourceProject,
          sourceDatabase: resolvedSourceDb,
          sourceDatabaseId: resolvedSourceDb,
          checksumSha256,
          checksumMatched,
          checksumVerificationResult: checksumMatched ? 'VERIFIED' : 'FAILED',
          schemaComplete,
          schemaVerificationResult: schemaComplete ? 'COMPLETE' : 'INCOMPLETE',
          zeroSensitiveKeysDetected,
          totalRestoredRecords,
          restoredCollectionCounts,
          financialTotals,
          errors: clientErrors,
          forcedPassRejected,
          finalStatus,
          mode: 'ISOLATED_IN_MEMORY_STAGING_DRY_RUN'
        });

        tx.set(auditRef, {
          ...auditRecord,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp()
        });

        if (jobSnap.exists) {
          tx.set(
            jobRef,
            {
              lastRestoreRehearsalAuditId: auditId,
              lastRestoreRehearsalStatus: finalStatus,
              lastRestoreRehearsalAtIso: nowIso,
              lastRestoreRehearsalActorUid: adminUser.uid,
              lastRestoreRehearsalChecksumResult: checksumMatched ? 'VERIFIED' : 'FAILED',
              lastRestoreRehearsalSchemaResult: schemaComplete ? 'COMPLETE' : 'INCOMPLETE',
              lastRestoreRehearsalZeroLeaks: zeroSensitiveKeysDetected,
              lastRestoreRehearsalAcademicYearMatched: serverAcademicYearMatched,
              updatedAtIso: nowIso,
              updatedAt: FieldValue.serverTimestamp()
            },
            { merge: true }
          );
        }

        return {
          ok: true,
          deduplicated: false,
          record: auditRecord
        };
      });

      const savedRecord = (txOutcome as any).record;
      const deduplicated = Boolean((txOutcome as any).deduplicated);

      if (!deduplicated) {
        await recordServerAuditLog({
          actorUid: adminUser.uid,
          actorEmail: adminUser.email,
          actorName,
          actorRole: adminUser.role,
          adminTier: adminUser.adminTier,
          targetType: 'backup_restore_rehearsal',
          targetId: auditId,
          academicYear: savedRecord.academicYear,
          action: finalStatus === 'PASSED' ? 'FEE_RESTORE_REHEARSAL_PASSED' : 'FEE_RESTORE_REHEARSAL_FAILED',
          category: 'fee_governance',
          afterState: savedRecord,
          result: finalStatus === 'PASSED' ? 'SUCCESS' : 'FAILED',
          reason:
            finalStatus === 'PASSED'
              ? `Staging restore rehearsal PASSED for job ${backupJobId} (${totalRestoredRecords} records, checksum VERIFIED, schema COMPLETE, 0 secret leaks)`
              : `Staging restore rehearsal FAILED for job ${backupJobId}: ${clientErrors.join('; ') || 'Integrity check failed'}`,
          includeLedger: true
        });
      }

      return res.status(deduplicated ? 200 : 201).json({
        success: true,
        auditId,
        deduplicated,
        finalStatus: savedRecord.finalStatus,
        timestampIso: savedRecord.timestampIso,
        sourceProjectId: savedRecord.sourceProjectId,
        sourceDatabaseId: savedRecord.sourceDatabaseId,
        forcedPassRejected: Boolean(savedRecord.forcedPassRejected),
        record: savedRecord
      });
    } catch (err: any) {
      console.error('[FEE_BACKUP] restore-rehearsal-audit error:', err);
      return res.status(500).json({ error: 'Failed to persist durable restore rehearsal audit event.' });
    }
  });

  // Authenticated Outbox Drain Endpoint (Admin Bearer Token OR CRON_SECRET for serverless scheduled retries)
  const handleOutboxDrainRequest = async (req: Request, res: Response) => {
    try {
      const configuredCronSecret = String(process.env.CRON_SECRET || '').trim();
      const authHeader = String(req.headers.authorization || '').trim();
      let authorizedViaCron = false;

      if (configuredCronSecret && authHeader.startsWith('Bearer ')) {
        const providedToken = authHeader.slice(7).trim();
        const a = Buffer.from(providedToken, 'utf8');
        const b = Buffer.from(configuredCronSecret, 'utf8');
        if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
          authorizedViaCron = true;
        }
      }

      if (!authorizedViaCron) {
        const adminUser = await requireAdminAuth(req, res);
        if (!adminUser) return;
      }

      const targetEventId = typeof req.body?.eventId === 'string' && req.body.eventId.trim()
        ? req.body.eventId.trim()
        : undefined;
      const stats = await processNotificationOutbox(targetEventId ? { targetEventId } : undefined);
      return res.json({ success: true, ...stats });
    } catch (err: any) {
      return res.status(500).json({ error: 'Failed to process notification outbox: ' + (err?.message || 'Unknown error') });
    }
  };
  app.post('/api/internal/process-outbox', rateLimiter(30, 60000), handleOutboxDrainRequest);
  app.get('/api/internal/process-outbox', rateLimiter(30, 60000), handleOutboxDrainRequest);
  app.get('/api/health', (_req: Request, res: Response) => {
    const activeCfg = loadServerFirebaseConfig();
    const strictStaging = isStrictStagingAuthEnforced(activeCfg.projectId);
    res.json({
      ok: true,
      status: 'healthy',
      activeFirebaseProjectId: activeCfg.projectId,
      activeFirestoreDatabaseId: activeCfg.firestoreDatabaseId || '(default)',
      stagingIsolated: activeCfg.projectId !== PROTECTED_PRODUCTION_PROJECT_ID,
      crossProjectTokenBridgeDisabled: strictStaging,
      strictStagingTokenVerification: strictStaging,
      expectedAuthDomain: activeCfg.projectId !== PROTECTED_PRODUCTION_PROJECT_ID
        ? `${activeCfg.projectId}.firebaseapp.com`
        : `${PROTECTED_PRODUCTION_PROJECT_ID}.firebaseapp.com`
    });
  });

  if (!options?.skipOutboxWorker) {
    setInterval(() => {
      void processNotificationOutbox();
    }, 30000);
  }

  if (!options?.skipVite && !process.env.VERCEL) {
    const isProduction = process.env.NODE_ENV === 'production';
    const distPath = path.join(process.cwd(), 'dist');
    const distIndexHtml = path.join(distPath, 'index.html');

    if (isProduction && fs.existsSync(distIndexHtml)) {
      app.use(express.static(distPath));
      app.get('*', (req: Request, res: Response) => {
        const cleanSlug = req.path.replace(/^\/+|\/+$/g, '').toLowerCase();
        if (cleanSlug && /^[a-z0-9-]+$/.test(cleanSlug)) {
          const seoHtmlPath = path.join(distPath, 'seo', `${cleanSlug}.html`);
          if (fs.existsSync(seoHtmlPath)) {
            res.sendFile(seoHtmlPath);
            return;
          }
        }
        res.sendFile(distIndexHtml);
      });
    } else {
      const viteModuleName = 'vite';
      const { createServer: createViteServer } = await import(viteModuleName);
      const activeCfgForVite = loadServerFirebaseConfig();
      const isViteStagingMode =
        process.env.REQUIRE_ISOLATED_STAGING === 'true' ||
        (activeCfgForVite.projectId !== PROTECTED_PRODUCTION_PROJECT_ID &&
          process.env.USE_FIREBASE_EMULATOR !== 'true');
      const vite = await createViteServer({
        ...(isViteStagingMode ? { mode: 'staging' } : {}),
        server: {
          middlewareMode: true,
          hmr: false,
          ws: false,
          watch: {
            ignored: [
              '**/node_modules/**',
              '**/.git/**',
              '**/public/assets/**',
              '**/.browsers/**',
              '**/jdk-21/**',
              '**/_GOLDEN_*/**',
              '**/_checkpoint_*/**',
              '**/_backup_*/**',
              '**/_phase2_*/**',
              '**/result_workspace/**',
              '**/tests/**',
              '**/test_*.ts',
              '**/dist/**',
              '**/live_index.*'
            ]
          }
        },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    }
  }

  return app;
}

async function startServer() {
  const PORT = Number(process.env.PORT || 3000);
  const app = await createApp();
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

if (process.env.NODE_ENV !== 'test' && !process.env.SKIP_SERVER_START && process.argv[1] && (process.argv[1].endsWith('server.ts') || process.argv[1].endsWith('server.js'))) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
