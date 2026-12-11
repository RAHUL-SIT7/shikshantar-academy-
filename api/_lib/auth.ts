import crypto from 'crypto';
import admin from 'firebase-admin';
import { getFirestore } from 'firebase-admin/firestore';
import fs from 'fs';
import path from 'path';
import nodemailer from 'nodemailer';
import {
  hybridGetDoc,
  shouldSkipAdminFirestore,
  markAdminCredentialsUnavailable
} from './firestoreRest.js';

export const BOOTSTRAP_OWNER_EMAIL = 'rahulsah4534@gmail.com';

const INACTIVE_STATUSES = new Set([
  'DELETED',
  'AUTH_DELETED_PENDING_FINALIZATION',
  'DELETION_PENDING',
  'INACTIVE',
  'SUSPENDED',
  'BLOCKED',
  'REJECTED',
  'PENDING',
  'ARCHIVED'
]);

const PROTECTED_PRODUCTION_PROJECT_ID = 'project-4b410c97-a152-49e7-940';
const PROTECTED_PRODUCTION_DATABASE_ID = 'ai-studio-2507c181-4e37-4730-b71a-25b639c27e22';

function extractServiceAccountProjectId(): string {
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

function loadFirebaseConfig() {
  if (process.env.USE_FIREBASE_EMULATOR === 'true' && process.env.GCLOUD_PROJECT) {
    return {
      projectId: String(process.env.GCLOUD_PROJECT).trim(),
      firestoreDatabaseId: '(default)'
    };
  }

  const explicitEnvProjectId = String(
    process.env.FIREBASE_PROJECT_ID ||
    process.env.STAGING_FIREBASE_PROJECT_ID ||
    extractServiceAccountProjectId() ||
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

export function getFirebaseAdminCredential(): admin.credential.Credential | undefined {
  const rawServiceAccount = String(
    process.env.FIREBASE_SERVICE_ACCOUNT_KEY || process.env.GOOGLE_SERVICE_ACCOUNT_KEY || ''
  ).trim();
  if (rawServiceAccount) {
    try {
      const jsonText = rawServiceAccount.startsWith('{')
        ? rawServiceAccount
        : Buffer.from(rawServiceAccount, 'base64').toString('utf8');
      const parsed = JSON.parse(jsonText);
      if (parsed && typeof parsed === 'object' && parsed.private_key && parsed.client_email) {
        parsed.private_key = String(parsed.private_key).replace(/\\n/g, '\n');
        return admin.credential.cert(parsed);
      }
    } catch (err) {
      console.error('[FIREBASE] Failed to parse FIREBASE_SERVICE_ACCOUNT_KEY:', err);
    }
  }

  const clientEmail = String(process.env.FIREBASE_CLIENT_EMAIL || '').trim();
  const privateKey = String(process.env.FIREBASE_PRIVATE_KEY || '').trim();
  if (clientEmail && privateKey) {
    const fbConfig = loadFirebaseConfig();
    return admin.credential.cert({
      projectId: fbConfig.projectId,
      clientEmail,
      privateKey: privateKey.replace(/\\n/g, '\n'),
    });
  }

  return undefined;
}

export function isFirestoreCredentialUnavailableError(err: any): boolean {
  const msg = String(err?.message || err || '');
  const code = String(err?.code || '');
  return (
    code === '7' ||
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('Could not load the default credentials') ||
    msg.includes('Could not refresh access token') ||
    msg.includes('Unable to detect a Project Id') ||
    msg.includes('Metadata server') ||
    msg.includes('metadata.google.internal') ||
    msg.includes('UNAUTHENTICATED') ||
    msg.includes('invalid_grant') ||
    msg.includes('Failed to retrieve') ||
    msg.includes('GOOGLE_APPLICATION_CREDENTIALS') ||
    msg.includes('DECODER routines') ||
    msg.includes('ENOTFOUND')
  );
}

export function ensureFirebaseAdmin() {
  const fbConfig = loadFirebaseConfig();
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
        ? { credential, projectId: fbConfig.projectId }
        : { projectId: fbConfig.projectId }
    );
  }
  return fbConfig;
}

export function isStrictStagingAuthEnforced(activeProjectId: string): boolean {
  const isEmulator = process.env.USE_FIREBASE_EMULATOR === 'true' || Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST);
  if (isEmulator) return false;
  return (
    process.env.REQUIRE_ISOLATED_STAGING === 'true' ||
    (Boolean(activeProjectId) && activeProjectId !== PROTECTED_PRODUCTION_PROJECT_ID)
  );
}

function decodeJwtPayloadClaims(token: string): { aud?: string; iss?: string } {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return {};
    const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8');
    const parsed = JSON.parse(payloadJson);
    return {
      aud: typeof parsed?.aud === 'string' ? parsed.aud : undefined,
      iss: typeof parsed?.iss === 'string' ? parsed.iss : undefined
    };
  } catch {
    return {};
  }
}

export function assertStrictStagingTokenClaims(
  claims: { aud?: unknown; iss?: unknown },
  expectedProjectId: string
): void {
  const aud = String(claims.aud || '').trim();
  const iss = String(claims.iss || '').trim();
  const expectedIssuer = `https://securetoken.google.com/${expectedProjectId}`;
  if (aud === PROTECTED_PRODUCTION_PROJECT_ID || iss.includes(PROTECTED_PRODUCTION_PROJECT_ID)) {
    throw new Error(
      `STAGING_AUTH_PRODUCTION_TOKEN_REJECTED: Production token (aud=${aud || 'unknown'}, iss=${iss || 'unknown'}) rejected in isolated staging (${expectedProjectId}).`
    );
  }
  if (aud !== expectedProjectId || iss !== expectedIssuer) {
    throw new Error(
      `STAGING_AUTH_CLAIM_MISMATCH: Token aud/iss (${aud || 'missing'} / ${iss || 'missing'}) does not match staging project (${expectedProjectId}).`
    );
  }
}

export async function verifyIdTokenWithOAuthBridge(token: string, checkRevoked: boolean): Promise<admin.auth.DecodedIdToken> {
  const fbConfig = ensureFirebaseAdmin();
  const strictStaging = isStrictStagingAuthEnforced(fbConfig.projectId);
  if (strictStaging) {
    const unverifiedClaims = decodeJwtPayloadClaims(token);
    if (unverifiedClaims.aud || unverifiedClaims.iss) {
      assertStrictStagingTokenClaims(unverifiedClaims, fbConfig.projectId);
    }
  }
  const { getAuth } = await import('firebase-admin/auth');
  const decoded = await getAuth().verifyIdToken(token, checkRevoked);
  if (strictStaging) {
    assertStrictStagingTokenClaims(decoded, fbConfig.projectId);
  }
  return decoded;
}

export function getVercelAdminDb() {
  const fbConfig = ensureFirebaseAdmin();
  const isEmulator = process.env.USE_FIREBASE_EMULATOR === 'true' || Boolean(process.env.FIRESTORE_EMULATOR_HOST);
  const databaseId = isEmulator ? '(default)' : (fbConfig.firestoreDatabaseId || '(default)');
  return getFirestore(databaseId);
}

export function isAllowedOriginUrl(rawOrigin: string): boolean {
  try {
    const parsed = new URL(rawOrigin);
    const host = parsed.hostname.toLowerCase();
    const isHttps = parsed.protocol === 'https:';
    const isLocalHttp = parsed.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1');
    if (!isHttps && !isLocalHttp) return false;
    const configuredOrigins = String(process.env.ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (configuredOrigins.includes(rawOrigin.toLowerCase()) || configuredOrigins.includes(host)) {
      return true;
    }
    const isAiStudioPreviewHost = /^ais-(dev|pre)-[a-z0-9-]+(\.[a-z0-9-]+)?\.run\.app$/i.test(host);
    const isShikshantarHost =
      /^shikshantar[a-z0-9-]*(\.[a-z0-9-]+)?\.(run\.app|vercel\.app|web\.app|firebaseapp\.com)$/i.test(host);
    return (
      host === 'shikshantaracademy.edu.np' ||
      host === 'www.shikshantaracademy.edu.np' ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      isAiStudioPreviewHost ||
      isShikshantarHost
    );
  } catch {
    return false;
  }
}

export function isAuthorizedTurnstileHostname(rawHostname: string): boolean {
  const normalizedHost = String(rawHostname || '').trim().toLowerCase();
  if (!normalizedHost || normalizedHost.length > 253) return false;
  if (
    !/^[a-z0-9.-]+$/.test(normalizedHost) ||
    normalizedHost.startsWith('.') ||
    normalizedHost.endsWith('.') ||
    normalizedHost.includes('..')
  ) {
    return false;
  }
  if (normalizedHost === 'localhost' || normalizedHost === '127.0.0.1') {
    return true;
  }
  return isAllowedOriginUrl(`https://${normalizedHost}`);
}

export function applyCorsAndSecurityHeaders(req: any, res: any, allowedMethods = 'POST, OPTIONS') {
  const origin = req.headers?.origin;
  if (origin && typeof origin === 'string' && isAllowedOriginUrl(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', allowedMethods);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Operation-ID, X-Shikshantar-Session-Id, X-Shikshantar-Device-Token');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
}

export function isUserProfileInactive(data: any): boolean {
  if (!data || typeof data !== 'object') return true;
  if (data.deleted === true) return true;
  if (data.active === false) return true;
  const status = String(data.status || '').trim().toUpperCase();
  if (status && INACTIVE_STATUSES.has(status)) return true;
  return false;
}

export interface VerifiedCaller {
  uid: string;
  email: string;
  emailVerified: boolean;
  role: 'admin' | 'teacher' | 'student' | 'guest';
  adminTier: 'primary' | 'secondary' | '';
  userData: Record<string, any>;
  rawToken: string;
}

export function hasValidFirebaseIdTokenFormat(token: string): boolean {
  if (!token || typeof token !== 'string' || token.startsWith('mock_token_')) {
    return false;
  }

  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1]) {
    return false;
  }

  let header: Record<string, any>;
  try {
    const parsed = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object') return false;
    header = parsed;
  } catch {
    return false;
  }

  const isAuthEmulator =
    process.env.USE_FIREBASE_EMULATOR === 'true' ||
    Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST);

  const hasProdKidAndAlg =
    header.alg === 'RS256' &&
    typeof header.kid === 'string' &&
    header.kid.trim().length > 0 &&
    parts[2].length > 0;

  if (isAuthEmulator) {
    return header.alg === 'none' || hasProdKidAndAlg;
  }

  return hasProdKidAndAlg;
}

export async function verifyVercelCaller(req: any, res: any): Promise<VerifiedCaller | null> {
  const authHeader = req.headers?.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: Missing or malformed Authorization header.' });
    return null;
  }

  const token = authHeader.split('Bearer ')[1]?.trim();
  ensureFirebaseAdmin();
  if (!token || !hasValidFirebaseIdTokenFormat(token)) {
    res.status(401).json({ error: 'Unauthorized: Invalid, expired, or malformed authentication token.' });
    return null;
  }

  let decoded: admin.auth.DecodedIdToken;
  if (shouldSkipAdminFirestore()) {
    try {
      decoded = await verifyIdTokenWithOAuthBridge(token, false);
    } catch {
      res.status(401).json({
        error: 'Unauthorized: Invalid, expired, or malformed authentication token.'
      });
      return null;
    }
  } else {
    try {
      decoded = await verifyIdTokenWithOAuthBridge(token, true);
    } catch (err: any) {
      const msg = String(err?.message || err || '');
      const isHostProjectIamLookupError =
        isFirestoreCredentialUnavailableError(err) ||
        msg.includes('USER_PROJECT_DENIED') ||
        msg.includes('SERVICE_DISABLED') ||
        msg.includes('accessNotConfigured') ||
        msg.includes('serviceusage.services.use') ||
        msg.includes('identitytoolkit.googleapis.com');

      if (isHostProjectIamLookupError) {
        if (isFirestoreCredentialUnavailableError(err) && !extractServiceAccountProjectId()) {
          markAdminCredentialsUnavailable();
        }
        try {
          decoded = await verifyIdTokenWithOAuthBridge(token, false);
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

  const db = getVercelAdminDb();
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
  let role: VerifiedCaller['role'] | '' = '';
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

  let adminTier: VerifiedCaller['adminTier'] = '';
  if (role === 'admin') {
    const rawTier = String(userData.adminTier || '').trim().toLowerCase();
    if (rawTier === 'primary' || isVerifiedBootstrapOwner) {
      adminTier = 'primary';
    } else {
      adminTier = 'secondary';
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

let ephemeralCaptchaHmacSecret = '';

export function getCaptchaHmacSecret(): string {
  const configured = (process.env.CAPTCHA_HMAC_SECRET || process.env.IMPACT_TOKEN_SECRET || '').trim();
  if (configured) return configured;
  if (!ephemeralCaptchaHmacSecret) {
    ephemeralCaptchaHmacSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralCaptchaHmacSecret;
}

export function createSignedChallenge() {
  const secret = getCaptchaHmacSecret();
  const challengeId = crypto.randomBytes(12).toString('hex');
  const a = 2 + Math.floor(Math.random() * 8);
  const b = 1 + Math.floor(Math.random() * 9);
  const answer = a + b;
  const issuedAt = Date.now();
  const expiresAt = issuedAt + 5 * 60 * 1000;
  const payload = `${challengeId}:${answer}:${issuedAt}:${expiresAt}`;
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const challengeToken = Buffer.from(
    JSON.stringify({ challengeId, answerHash: crypto.createHash('sha256').update(`${challengeId}:${answer}:${secret}`).digest('hex'), issuedAt, expiresAt, signature })
  ).toString('base64url');
  return {
    challengeId,
    question: `What is ${a} + ${b}?`,
    expiresAt,
    challengeToken
  };
}

export function verifyChallengeResponse(challengeToken: string, userAnswer: string | number): { valid: boolean; challengeId?: string; error?: string } {
  try {
    const secret = getCaptchaHmacSecret();
    const parsed = JSON.parse(Buffer.from(challengeToken, 'base64url').toString('utf8'));
    if (!parsed || !parsed.challengeId || !parsed.answerHash || !parsed.expiresAt || !parsed.signature) {
      return { valid: false, error: 'Malformed CAPTCHA challenge token.' };
    }
    if (Date.now() > Number(parsed.expiresAt)) {
      return { valid: false, error: 'CAPTCHA challenge expired. Please refresh.' };
    }
    const cleanAnswer = String(userAnswer ?? '').trim();
    if (!/^\d+$/.test(cleanAnswer)) {
      return { valid: false, error: 'Invalid CAPTCHA answer format.' };
    }
    const answerNum = parseInt(cleanAnswer, 10);
    const expectedAnswerHash = crypto.createHash('sha256').update(`${parsed.challengeId}:${answerNum}:${secret}`).digest('hex');
    if (expectedAnswerHash !== parsed.answerHash) {
      return { valid: false, error: 'Incorrect CAPTCHA answer. Please try again.' };
    }
    const payload = `${parsed.challengeId}:${answerNum}:${parsed.issuedAt}:${parsed.expiresAt}`;
    const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
    if (expectedSig !== parsed.signature) {
      return { valid: false, error: 'Invalid CAPTCHA signature.' };
    }
    return { valid: true, challengeId: parsed.challengeId };
  } catch {
    return { valid: false, error: 'Invalid CAPTCHA challenge token.' };
  }
}

export function getEffectiveNowMs(req?: any): number {
  const isTestOrEmulator =
    process.env.NODE_ENV === 'test' ||
    process.env.USE_FIREBASE_EMULATOR === 'true' ||
    Boolean(process.env.FIRESTORE_EMULATOR_HOST);
  if (isTestOrEmulator && req?.headers) {
    const testHeader = req.headers['x-test-current-time'] || req.headers['X-Test-Current-Time'];
    if (testHeader) {
      const parsed = Number(testHeader);
      if (!Number.isNaN(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }
  return Date.now();
}

export function issueSignedVerificationToken(challengeId: string, kind: 'challenge' | 'turnstile' = 'turnstile', nowMs = Date.now()): string {
  const secret = getCaptchaHmacSecret();
  const nonce = crypto.randomBytes(10).toString('hex');
  const issuedAt = nowMs;
  const expiresAt = issuedAt + 10 * 60 * 1000;
  const raw = `${kind}:${challengeId}:${nonce}:${issuedAt}:${expiresAt}`;
  const sig = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  return Buffer.from(JSON.stringify({ kind, challengeId, nonce, issuedAt, expiresAt, sig })).toString('base64url');
}

const memoryUsedTurnstileTokens = new Map<string, number>();

function pruneMemoryTurnstileTokens(nowMs: number) {
  if (memoryUsedTurnstileTokens.size < 500) return;
  const cutoff = nowMs - 15 * 60 * 1000;
  for (const [k, ts] of memoryUsedTurnstileTokens.entries()) {
    if (ts < cutoff) memoryUsedTurnstileTokens.delete(k);
  }
}

const CLOUDFLARE_TEST_SECRET = '1x0000000000000000000000000000000AA';

export async function verifyTurnstileToken(
  db: FirebaseFirestore.Firestore,
  turnstileToken: string,
  remoteIp?: string,
  expectedAction?: string,
  nowMs = Date.now(),
  skipSignedToken = false
): Promise<{ valid: boolean; verificationToken?: string; error?: string; statusCode?: number }> {
  if (!turnstileToken || typeof turnstileToken !== 'string' || !turnstileToken.trim()) {
    return { valid: false, statusCode: 400, error: 'Missing Cloudflare Turnstile token.' };
  }

  const cleanToken = turnstileToken.trim();
  const rawSecret = String(process.env.TURNSTILE_SECRET_KEY || '').trim().replace(/^["']|["']$/g, '').trim();
  const isVercelProduction = process.env.VERCEL_ENV === 'production';
  if (isVercelProduction && !rawSecret) {
    return {
      valid: false,
      statusCode: 500,
      error: 'Cloudflare Turnstile server protection is not configured for production. Please contact the administrator.'
    };
  }
  const secretKey = rawSecret || CLOUDFLARE_TEST_SECRET;
  const isUsingRealSecret = Boolean(rawSecret && rawSecret !== CLOUDFLARE_TEST_SECRET);
  if (cleanToken === 'shikshantar-auto-verified') {
    return {
      valid: false,
      statusCode: 400,
      error: 'Unverified client fallback token rejected. Please complete the Cloudflare Turnstile security challenge.'
    };
  }
  const isCloudflareStaticDummyTestToken =
    !isUsingRealSecret && cleanToken === 'XXXX.DUMMY.TOKEN.XXXX';
  const tokenHash = crypto.createHash('sha256').update(cleanToken).digest('hex');
  const usedRef = db.collection('used_turnstile_tokens').doc(`ts_${tokenHash}`);
  let useMemoryReplayStore = shouldSkipAdminFirestore();

  // Pre-check replay before calling external Siteverify
  // Cloudflare's official test keypair (1x0000...AA) always emits static dummy token 'XXXX.DUMMY.TOKEN.XXXX'.
  // Skip Firestore single-use replay storage ONLY for that official test dummy token under the test secret.
  if (!isCloudflareStaticDummyTestToken) {
    if (memoryUsedTurnstileTokens.has(tokenHash)) {
      return { valid: false, statusCode: 409, error: 'Turnstile token has already been used (replay rejected).' };
    }
    if (!useMemoryReplayStore) {
      try {
        const preSnap = await usedRef.get();
        if (preSnap.exists) {
          return { valid: false, statusCode: 409, error: 'Turnstile token has already been used (replay rejected).' };
        }
      } catch (err) {
        if (isFirestoreCredentialUnavailableError(err)) {
          markAdminCredentialsUnavailable();
          useMemoryReplayStore = true;
        } else {
          throw err;
        }
      }
    }
  }

  let siteverifySuccess = false;
  let siteverifyAction = '';
  let siteverifyHostname = '';

  const isTestOrEmulator =
    !isUsingRealSecret &&
    (process.env.NODE_ENV === 'test' ||
      process.env.USE_FIREBASE_EMULATOR === 'true' ||
      Boolean(process.env.FIRESTORE_EMULATOR_HOST));

  if (isTestOrEmulator && cleanToken.startsWith('TEST_TURNSTILE_VALID_')) {
    siteverifySuccess = true;
    siteverifyAction = expectedAction || '';
    siteverifyHostname = 'localhost';
  } else if (isTestOrEmulator && cleanToken.startsWith('TEST_TURNSTILE_EXPIRED_')) {
    return { valid: false, statusCode: 400, error: 'Turnstile token has expired.' };
  } else if (isTestOrEmulator && cleanToken.startsWith('TEST_TURNSTILE_INVALID_')) {
    return { valid: false, statusCode: 400, error: 'Turnstile verification rejected.' };
  } else {
    try {
      const formParams = new URLSearchParams();
      formParams.append('secret', secretKey);
      formParams.append('response', cleanToken);
      const cleanIp = String(remoteIp || '').trim().replace(/^::ffff:/i, '');
      const isPrivateOrLocalIp =
        !cleanIp ||
        cleanIp === '::1' ||
        cleanIp === 'localhost' ||
        cleanIp.startsWith('127.') ||
        cleanIp.startsWith('10.') ||
        cleanIp.startsWith('192.168.') ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(cleanIp);
      if (cleanIp && !isPrivateOrLocalIp) {
        formParams.append('remoteip', cleanIp);
      }

      const tsController = new AbortController();
      const tsTimeout = setTimeout(() => tsController.abort(), 6000);
      const verifyRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: formParams.toString(),
        signal: tsController.signal
      });
      clearTimeout(tsTimeout);
      const verifyData: any = await verifyRes.json();
      siteverifySuccess = verifyData?.success === true;
      siteverifyAction = String(verifyData?.action || '');
      siteverifyHostname = String(verifyData?.hostname || '').trim().toLowerCase();

      if (!siteverifySuccess) {
        const codes: string[] = Array.isArray(verifyData?.['error-codes'])
          ? verifyData['error-codes'].map((c: any) => String(c))
          : [];
        if (codes.includes('invalid-input-secret') || codes.includes('missing-input-secret')) {
          return {
            valid: false,
            statusCode: 500,
            error: 'Cloudflare Turnstile server secret key is misconfigured. Please verify TURNSTILE_SECRET_KEY.'
          };
        }
        if (codes.includes('timeout-or-duplicate')) {
          return {
            valid: false,
            statusCode: 400,
            error: 'Cloudflare Turnstile verification expired or already used. Please click Reset and verify again.'
          };
        }
        return {
          valid: false,
          statusCode: 400,
          error: codes.length
            ? `Cloudflare Turnstile verification rejected (${codes.join(', ')}). Please complete the challenge again.`
            : 'Cloudflare Turnstile verification rejected. Please complete the challenge again.'
        };
      }

      if (isUsingRealSecret && siteverifyHostname) {
        if (!isAuthorizedTurnstileHostname(siteverifyHostname)) {
          return {
            valid: false,
            statusCode: 403,
            error: 'Cloudflare Turnstile verification hostname mismatch.'
          };
        }
      }

      if (expectedAction && siteverifyAction && siteverifyAction !== expectedAction) {
        return {
          valid: false,
          statusCode: 400,
          error: `Turnstile action mismatch (expected "${expectedAction}", received "${siteverifyAction}").`
        };
      }
    } catch (err: any) {
      return {
        valid: false,
        statusCode: 502,
        error: 'Unable to reach Cloudflare Turnstile verification service.'
      };
    }
  }

  // Atomically claim single-use Turnstile token in Firestore (real tokens & emulator test tokens)
  if (!isCloudflareStaticDummyTestToken) {
    if (useMemoryReplayStore) {
      pruneMemoryTurnstileTokens(nowMs);
      if (memoryUsedTurnstileTokens.has(tokenHash)) {
        return { valid: false, statusCode: 409, error: 'Turnstile token has already been used (replay rejected).' };
      }
      memoryUsedTurnstileTokens.set(tokenHash, nowMs);
    } else {
      try {
        const claimed = await db.runTransaction(async (txn) => {
          const snap = await txn.get(usedRef);
          if (snap.exists) return false;
          txn.set(usedRef, {
            tokenHash,
            action: siteverifyAction || expectedAction || 'submit',
            hostname: siteverifyHostname || 'localhost',
            usedAtMs: nowMs,
            usedAt: new Date(nowMs).toISOString()
          });
          return true;
        });

        if (!claimed) {
          return { valid: false, statusCode: 409, error: 'Turnstile token has already been used (replay rejected).' };
        }
      } catch (err) {
        if (isFirestoreCredentialUnavailableError(err)) {
          pruneMemoryTurnstileTokens(nowMs);
          if (memoryUsedTurnstileTokens.has(tokenHash)) {
            return { valid: false, statusCode: 409, error: 'Turnstile token has already been used (replay rejected).' };
          }
          memoryUsedTurnstileTokens.set(tokenHash, nowMs);
        } else {
          throw err;
        }
      }
    }
  }

  const verificationToken = skipSignedToken
    ? cleanToken
    : issueSignedVerificationToken(tokenHash.slice(0, 24), 'turnstile', nowMs);
  return { valid: true, verificationToken };
}

export async function consumeVerificationToken(
  db: FirebaseFirestore.Firestore,
  token: string,
  nowMs = Date.now(),
  remoteIp?: string,
  expectedAction?: string
): Promise<{ valid: boolean; statusCode?: number; error?: string }> {
  try {
    if (!token || typeof token !== 'string' || !token.trim()) {
      return { valid: false, statusCode: 400, error: 'Missing security verification token.' };
    }
    const cleanToken = token.trim();

    // Check whether caller passed an HMAC-signed verificationToken (base64url JSON with .sig)
    let parsedSignedToken: any = null;
    if (!cleanToken.includes('.')) {
      try {
        const candidate = JSON.parse(Buffer.from(cleanToken, 'base64url').toString('utf8'));
        if (candidate && candidate.challengeId && candidate.nonce && candidate.issuedAt && candidate.expiresAt && candidate.sig) {
          parsedSignedToken = candidate;
        }
      } catch {
        // Not a base64url JSON verification token — fall through to Turnstile verification
      }
    }

    // If not a server-signed verification token, treat as a Cloudflare Turnstile token and verify + consume atomically
    if (!parsedSignedToken) {
      const tsCheck = await verifyTurnstileToken(db, cleanToken, remoteIp, expectedAction, nowMs, true);
      if (!tsCheck.valid) {
        return {
          valid: false,
          statusCode: tsCheck.statusCode || 400,
          error: tsCheck.error || 'Cloudflare Turnstile verification failed.'
        };
      }
      return { valid: true };
    }

    const secret = getCaptchaHmacSecret();
    if (nowMs > Number(parsedSignedToken.expiresAt)) {
      return { valid: false, statusCode: 400, error: 'Security verification token has expired. Please verify again.' };
    }
    const raw = `${parsedSignedToken.kind || 'challenge'}:${parsedSignedToken.challengeId}:${parsedSignedToken.nonce}:${parsedSignedToken.issuedAt}:${parsedSignedToken.expiresAt}`;
    const expectedSig = crypto.createHmac('sha256', secret).update(raw).digest('hex');
    if (expectedSig !== parsedSignedToken.sig) {
      return { valid: false, statusCode: 400, error: 'Forged or tampered security verification token.' };
    }

    const tokenId = crypto.createHash('sha256').update(parsedSignedToken.sig).digest('hex');
    const replayRef = db.collection('used_captcha_challenges').doc(`tok_${tokenId}`);
    let consumed = false;
    try {
      consumed = await db.runTransaction(async (txn) => {
        const snap = await txn.get(replayRef);
        if (snap.exists) return false;
        txn.set(replayRef, {
          challengeId: parsedSignedToken.challengeId,
          usedAtMs: nowMs,
          usedAt: new Date(nowMs).toISOString()
        });
        return true;
      });
    } catch (err) {
      if (isFirestoreCredentialUnavailableError(err)) {
        pruneMemoryTurnstileTokens(nowMs);
        if (memoryUsedTurnstileTokens.has(tokenId)) {
          consumed = false;
        } else {
          memoryUsedTurnstileTokens.set(tokenId, nowMs);
          consumed = true;
        }
      } else {
        throw err;
      }
    }

    if (!consumed) {
      return { valid: false, statusCode: 409, error: 'Security verification token has already been used (replay rejected).' };
    }
    return { valid: true };
  } catch {
    return { valid: false, statusCode: 400, error: 'Malformed security verification token.' };
  }
}

const PLACEHOLDER_SMTP_PASSWORDS = new Set([
  '',
  'your-app-password',
  'my_smtp_password',
  'replace-with-gmail-app-password',
  'changeme'
]);

export const OFFICIAL_RESULTS_SENDER_EMAIL = 'results@shikshantaracademy.edu.np';
export const OFFICIAL_RESULTS_EMAIL_SUBJECT = 'Examination Result Published';

export function getSmtpTransportConfig(): {
  configured: boolean;
  provider: 'resend' | 'smtp' | 'none';
  user: string;
  host: string;
  port: number;
  secure: boolean;
  fromResults: string;
  fromSecurity: string;
  fromGeneral: string;
  resendApiKey: string;
  transportOptions: Record<string, any> | null;
} {
  const stripWrappingQuotes = (val: string) => val.trim().replace(/^["']|["']$/g, '').trim();
  const isValidEmail = (val: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val);
  const extractEmail = (val: string): string => {
    const clean = stripWrappingQuotes(val);
    if (!clean) return '';
    const angleMatch = clean.match(/<([^<>\s]+@[^<>\s]+)>/);
    if (angleMatch && isValidEmail(angleMatch[1])) return angleMatch[1].trim();
    if (isValidEmail(clean)) return clean;
    return '';
  };

  const resendApiKey = stripWrappingQuotes(process.env.RESEND_API_KEY || '');
  const rawUser = extractEmail(process.env.SMTP_USER || process.env.SMTP_EMAIL || '');
  const rawHost = stripWrappingQuotes(process.env.SMTP_HOST || '');
  let rawPass = stripWrappingQuotes(
    process.env.SMTP_PASSWORD || process.env.SMTP_PASS || ''
  );

  const pickFrom = (specificEnv: string | undefined, fallbackEnv: string | undefined, defaultUser: string): string => {
    const specific = extractEmail(specificEnv || '');
    if (specific) return specific;
    const fallback = extractEmail(fallbackEnv || '');
    if (fallback) return fallback;
    return defaultUser;
  };

  const defaultOfficialSecurityFrom = resendApiKey
    ? 'securityalerts@shikshantaracademy.edu.np'
    : (rawUser || 'securityalerts@shikshantaracademy.edu.np');
  // Official results sender must stay results@shikshantaracademy.edu.np unless explicitly configured via SMTP_FROM_RESULTS
  const fromResults = pickFrom(process.env.SMTP_FROM_RESULTS, undefined, OFFICIAL_RESULTS_SENDER_EMAIL);
  const fromSecurity = resendApiKey
    ? pickFrom(process.env.SMTP_FROM_SECURITY, undefined, 'securityalerts@shikshantaracademy.edu.np')
    : pickFrom(process.env.SMTP_FROM_SECURITY, process.env.SMTP_FROM, defaultOfficialSecurityFrom);
  const fromGeneral = pickFrom(process.env.SMTP_FROM_GENERAL, process.env.SMTP_FROM, rawUser || 'info@shikshantaracademy.edu.np');

  const isGmail = !rawHost || rawHost.toLowerCase().includes('gmail');
  if (isGmail && rawPass) {
    // Google App Passwords are displayed in 4-char groups; strip any pasted spaces
    rawPass = rawPass.replace(/\s+/g, '');
  }

  const hasValidSmtp = Boolean(
    rawUser &&
    rawPass &&
    rawUser.toLowerCase() !== 'school@gmail.com' &&
    !PLACEHOLDER_SMTP_PASSWORDS.has(rawPass.toLowerCase())
  );

  const provider: 'resend' | 'smtp' | 'none' = resendApiKey
    ? 'resend'
    : (hasValidSmtp ? 'smtp' : 'none');

  if (!hasValidSmtp) {
    return {
      configured: Boolean(resendApiKey),
      provider,
      user: rawUser,
      host: rawHost,
      port: 587,
      secure: false,
      fromResults,
      fromSecurity,
      fromGeneral,
      resendApiKey,
      transportOptions: null
    };
  }

  if (rawHost) {
    const parsedPort = Number(process.env.SMTP_PORT || 587);
    const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 587;
    // Prevent common SSL wrong-version-number failure when SMTP_PORT=587 has SMTP_SECURE=true
    const secure =
      port === 465
        ? true
        : port === 587
          ? false
          : String(process.env.SMTP_SECURE || '').toLowerCase() === 'true';
    return {
      configured: true,
      provider,
      user: rawUser,
      host: rawHost,
      port,
      secure,
      fromResults,
      fromSecurity,
      fromGeneral,
      resendApiKey,
      transportOptions: {
        host: rawHost,
        port,
        secure,
        ...(port === 587 ? { requireTLS: true } : {}),
        connectionTimeout: 8000,
        greetingTimeout: 8000,
        socketTimeout: 10000,
        auth: { user: rawUser, pass: rawPass }
      }
    };
  }

  return {
    configured: true,
    provider,
    user: rawUser,
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    fromResults,
    fromSecurity,
    fromGeneral,
    resendApiKey,
    transportOptions: {
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 10000,
      auth: { user: rawUser, pass: rawPass }
    }
  };
}

export function isSmtpAuthError(err: any): boolean {
  const code = String(err?.code || '').toUpperCase();
  const responseCode = Number(err?.responseCode || 0);
  const msg = String(err?.message || '');
  return (
    code === 'EAUTH' ||
    responseCode === 535 ||
    msg.includes('535-5.7.8') ||
    msg.includes('535 5.7.8') ||
    /username and password not accepted/i.test(msg)
  );
}

const EMAIL_FORMAT_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Synthetic/placeholder domains excluded from outbound delivery.
// Note: shikshantar.edu.np is the legacy synthetic student username alias domain (no real mailboxes),
// whereas shikshantaracademy.edu.np is the approved official academy domain and is explicitly ALLOWED.
const PLACEHOLDER_EMAIL_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'shikshantar.local',
  'shikshantar.edu.np',
  'test.local',
  'localhost',
  'invalid'
]);

export type RecipientEmailDiagnosticStatus =
  | 'VALID'
  | 'MISSING'
  | 'INVALID_FORMAT'
  | 'PLACEHOLDER_DOMAIN';

export function resolveResultNotificationRecipientEmail(
  data: Record<string, any> | null | undefined
): {
  email: string;
  source: 'guardian' | '';
  diagnosticStatus: RecipientEmailDiagnosticStatus;
  diagnosticReason: string | null;
} {
  if (!data || typeof data !== 'object') {
    return {
      email: '',
      source: '',
      diagnosticStatus: 'MISSING',
      diagnosticReason: 'No guardian profile data available'
    };
  }

  // Strictly use authoritative guardian email ONLY.
  // Never fall back to student login email or synthetic student address.
  const guardianCandidates = [
    data.guardianEmail,
    data.parentEmail,
    data.fatherEmail,
    data.motherEmail
  ];

  let sawInvalidFormat = false;
  let sawPlaceholderDomain = false;

  for (const candidate of guardianCandidates) {
    const clean = String(candidate || '').trim().toLowerCase();
    if (!clean) continue;

    if (!EMAIL_FORMAT_REGEX.test(clean)) {
      sawInvalidFormat = true;
      continue;
    }

    const domain = clean.split('@')[1] || '';
    if (!domain || PLACEHOLDER_EMAIL_DOMAINS.has(domain)) {
      sawPlaceholderDomain = true;
      continue;
    }

    return {
      email: clean,
      source: 'guardian',
      diagnosticStatus: 'VALID',
      diagnosticReason: null
    };
  }

  if (sawPlaceholderDomain) {
    return {
      email: '',
      source: '',
      diagnosticStatus: 'PLACEHOLDER_DOMAIN',
      diagnosticReason: 'Guardian email uses a placeholder or synthetic non-deliverable domain'
    };
  }

  if (sawInvalidFormat) {
    return {
      email: '',
      source: '',
      diagnosticStatus: 'INVALID_FORMAT',
      diagnosticReason: 'Guardian email address has invalid format'
    };
  }

  return {
    email: '',
    source: '',
    diagnosticStatus: 'MISSING',
    diagnosticReason: null
  };
}

export function escapeEmailHtml(raw: any): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function resolveSafePortalResultUrl(): string {
  const defaultBase = 'https://shikshantaracademy.edu.np';
  const rawBase = String(process.env.APP_URL || '').trim();
  if (rawBase) {
    try {
      const parsed = new URL(rawBase);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        const cleanOrigin = `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
        return `${cleanOrigin}/result`;
      }
    } catch {
      // Fallback to official domain
    }
  }
  return `${defaultBase}/result`;
}

export function buildResultPublicationEmailContent(params: {
  studentName: string;
  guardianName: string;
  className: string;
  section?: string;
  examName: string;
  academicYear?: string;
  preparationCycle?: number;
}): {
  subject: string;
  text: string;
  html: string;
  portalLink: string;
  academicYearLabel: string;
} {
  const cleanStudentName = String(params.studentName || 'Student').trim() || 'Student';
  const cleanGuardianName = String(params.guardianName || 'Parent / Guardian').trim() || 'Parent / Guardian';
  const cleanClass = String(params.className || '').replace(/^Class\s+/i, '').trim() || 'Assigned';
  const rawSection = String(params.section || '').trim();
  const sectionSuffix =
    rawSection && rawSection.toLowerCase() !== 'all' ? ` (Section ${rawSection})` : '';
  const classDisplay = `Class ${cleanClass}${sectionSuffix}`;
  const cleanExamName = String(params.examName || 'Examination').trim() || 'Examination';
  const rawYear = String(params.academicYear || '').trim();
  const academicYearLabel = rawYear
    ? (/\bBS\b/i.test(rawYear) ? rawYear : `${rawYear} BS`)
    : 'Current Academic Session';
  const isRepublish = Number(params.preparationCycle || 1) > 1;
  const portalLink = resolveSafePortalResultUrl();

  const publicationSentence = isRepublish
    ? `The updated official ${cleanExamName} examination results for ${cleanStudentName} (${classDisplay}, Academic Year ${academicYearLabel}) have been republished by Shikshantar Academy.`
    : `The official ${cleanExamName} examination results for ${cleanStudentName} (${classDisplay}, Academic Year ${academicYearLabel}) have been published by Shikshantar Academy.`;

  const text = [
    `Dear ${cleanGuardianName},`,
    '',
    publicationSentence,
    '',
    `Student Name: ${cleanStudentName}`,
    `Class: ${classDisplay}`,
    `Examination: ${cleanExamName}`,
    `Academic Year: ${academicYearLabel}`,
    '',
    'For student privacy, marks, grades, and GPA are never included in email notifications. Please sign in to the secure Shikshantar Academy portal to view the official progress report:',
    portalLink,
    '',
    'Best regards,',
    'Examination Committee',
    'Shikshantar Academy, Bastipur, Karjanha-05, Siraha, Nepal'
  ].join('\n');

  const safeGuardian = escapeEmailHtml(cleanGuardianName);
  const safeStudent = escapeEmailHtml(cleanStudentName);
  const safeClass = escapeEmailHtml(classDisplay);
  const safeExam = escapeEmailHtml(cleanExamName);
  const safeYear = escapeEmailHtml(academicYearLabel);
  const safeSentence = escapeEmailHtml(publicationSentence);
  const safePortalLink = escapeEmailHtml(portalLink);

  const html = [
    `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;background:#ffffff;color:#1e293b;">`,
    `<div style="text-align:center;border-bottom:2px solid #1e40af;padding-bottom:16px;margin-bottom:20px;">`,
    `<h2 style="color:#1e3a8a;margin:0;font-size:20px;font-weight:800;">SHIKSHANTAR ACADEMY</h2>`,
    `<p style="color:#64748b;font-size:12px;margin:4px 0 0 0;">Bastipur, Karjanha-05, Siraha, Nepal</p>`,
    `</div>`,
    `<p style="font-size:15px;margin:0 0 12px 0;">Dear <strong>${safeGuardian}</strong>,</p>`,
    `<p style="font-size:14px;line-height:1.6;color:#334155;margin:0 0 16px 0;">${safeSentence}</p>`,
    `<table style="width:100%;border-collapse:collapse;margin:0 0 18px 0;font-size:13px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">`,
    `<tr><td style="padding:8px 12px;color:#64748b;width:40%;border-bottom:1px solid #e2e8f0;">Student Name</td><td style="padding:8px 12px;font-weight:600;border-bottom:1px solid #e2e8f0;">${safeStudent}</td></tr>`,
    `<tr><td style="padding:8px 12px;color:#64748b;border-bottom:1px solid #e2e8f0;">Class</td><td style="padding:8px 12px;font-weight:600;border-bottom:1px solid #e2e8f0;">${safeClass}</td></tr>`,
    `<tr><td style="padding:8px 12px;color:#64748b;border-bottom:1px solid #e2e8f0;">Examination</td><td style="padding:8px 12px;font-weight:600;border-bottom:1px solid #e2e8f0;">${safeExam}</td></tr>`,
    `<tr><td style="padding:8px 12px;color:#64748b;">Academic Year</td><td style="padding:8px 12px;font-weight:600;">${safeYear}</td></tr>`,
    `</table>`,
    `<p style="font-size:13px;line-height:1.5;color:#475569;margin:0 0 20px 0;">For student privacy, marks, grades, and GPA are never included in email notifications. Please sign in to the secure portal to view the official progress report.</p>`,
    `<div style="margin:24px 0;text-align:center;">`,
    `<a href="${safePortalLink}" style="background:#1e40af;color:#ffffff;padding:12px 28px;font-weight:700;font-size:14px;text-decoration:none;border-radius:8px;display:inline-block;">View Official Result</a>`,
    `</div>`,
    `<p style="font-size:12px;color:#64748b;margin:16px 0 0 0;border-top:1px solid #f1f5f9;padding-top:14px;">Regards,<br/><strong>Examination Committee, Shikshantar Academy</strong></p>`,
    `</div>`
  ].join('');

  return {
    subject: OFFICIAL_RESULTS_EMAIL_SUBJECT,
    text,
    html,
    portalLink,
    academicYearLabel
  };
}

export const OFFICIAL_SCHOOL_NAME_NE = 'शिक्षान्तर एकेडेमी';
export const OFFICIAL_SCHOOL_NAME_EN = 'Shikshantar Academy';
export const OFFICIAL_SCHOOL_ADDRESS_NE = 'बस्तिपुर, कर्जन्हा–०५, सिरहा, नेपाल';
export const OFFICIAL_SCHOOL_ADDRESS_EN = 'Bastipur, Karjanha-05, Siraha, Nepal';
export const OFFICIAL_RESULTS_DIGEST_SUBJECT =
  'परीक्षाफल प्रकाशित भएको सूचना | Examination Result Published';

export function resolveCanonicalExamTypeKey(rawExamName?: string, category?: string): string {
  const cleaned = String(rawExamName || '').trim().toLowerCase().replace(/_/g, ' ');
  const isTest =
    String(category || '').toUpperCase() === 'TEST' ||
    cleaned.startsWith('test ') ||
    cleaned.includes('unit test') ||
    cleaned.includes('class test') ||
    cleaned.includes('weekly test') ||
    cleaned.includes('monthly test');

  if (!isTest) {
    if (cleaned.includes('first')) return 'FIRST_TERMINAL';
    if (cleaned.includes('second')) return 'SECOND_TERMINAL';
    if (cleaned.includes('third')) return 'THIRD_TERMINAL';
    if (cleaned.includes('final')) return 'FINAL_TERMINAL';
  }

  const slug = String(rawExamName || 'EXAMINATION')
    .trim()
    .replace(/^TEST_/i, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  return isTest ? `TEST_${slug || 'EXAM'}` : (slug || 'EXAMINATION');
}

export function resolveCanonicalExamCycleKey(params: {
  academicYear?: string;
  examName?: string;
  examType?: string;
  terminalExamType?: string;
  category?: string;
}): string {
  const rawYear = String(params.academicYear || '').trim();
  const yearMatch = rawYear.match(/\b(20\d{2}|21\d{2})\b/);
  const yearKey = yearMatch ? yearMatch[1] : (rawYear.replace(/[^a-zA-Z0-9]/g, '') || 'SESSION');
  const rawName = params.terminalExamType || params.examType || params.examName || '';
  const typeKey = resolveCanonicalExamTypeKey(rawName, params.category);
  return `${yearKey}_${typeKey}`;
}

export function resolveOfficialPortalOrigin(): string {
  const defaultBase = 'https://shikshantaracademy.edu.np';
  const rawBase = String(process.env.APP_URL || '').trim();
  if (rawBase) {
    try {
      const parsed = new URL(rawBase);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
      }
    } catch {
      // Fallback to official domain
    }
  }
  return defaultBase;
}

export function resolveOfficialEmailLogoUrl(): string {
  return `${resolveOfficialPortalOrigin()}/logo.png`;
}

export function formatNepaliDigits(input: string): string {
  const map: Record<string, string> = {
    '0': '०',
    '1': '१',
    '2': '२',
    '3': '३',
    '4': '४',
    '5': '५',
    '6': '६',
    '7': '७',
    '8': '८',
    '9': '९'
  };
  return String(input || '').replace(/[0-9]/g, (d) => map[d] || d);
}

export interface DigestChildEmailEntry {
  studentName: string;
  className: string;
  section?: string;
  examName: string;
  academicYear: string;
  preparationCycle?: number;
  isRepublish?: boolean;
}

export type ParentDigestType = 'PRIMARY' | 'SUPPLEMENTAL' | 'REPUBLISH';

export interface ParentDigestLocalizedNotice {
  subject: string;
  greeting: string;
  salutation: string;
  introParagraph: string;
  tableHeaders: [string, string, string, string];
  rows: Array<{
    studentName: string;
    classDisplay: string;
    examDisplay: string;
    academicYearDisplay: string;
    isRepublish: boolean;
  }>;
  privacyNote: string;
  closingParagraph: string;
  ctaLabel: string;
  signOffLine: string;
  schoolName: string;
  schoolAddress: string;
}

export function buildParentResultDigestEmailContent(params: {
  guardianName?: string;
  children: DigestChildEmailEntry[];
  digestType?: ParentDigestType;
}): {
  subject: string;
  text: string;
  html: string;
  portalLink: string;
  englishPortalLink: string;
  logoUrl: string;
  nepaliNotice: ParentDigestLocalizedNotice;
  englishNotice: ParentDigestLocalizedNotice;
} {
  const portalOrigin = resolveOfficialPortalOrigin();
  const portalLink = `${portalOrigin}/result`;
  const englishPortalLink = `${portalOrigin}/result?lang=en`;
  const logoUrl = resolveOfficialEmailLogoUrl();

  const rawGuardian = String(params.guardianName || '').trim();
  const isGenericGuardian =
    !rawGuardian ||
    /^parent\s*\/?\s*guardian$/i.test(rawGuardian) ||
    /^guardian$/i.test(rawGuardian);

  const digestType: ParentDigestType = params.digestType || 'PRIMARY';
  const normalizedChildren = (params.children || []).map((c) => {
    const studentName = String(c.studentName || 'Student').trim() || 'Student';
    const cleanClass = String(c.className || '').replace(/^Class\s+/i, '').trim() || 'Assigned';
    const rawSec = String(c.section || '').trim();
    const hasSec = Boolean(rawSec && rawSec.toLowerCase() !== 'all');
    const examName = String(c.examName || 'Examination').trim() || 'Examination';
    const rawYear = String(c.academicYear || '').trim();
    const yearEn = rawYear
      ? (/\bBS\b/i.test(rawYear) ? rawYear : `${rawYear} BS`)
      : 'Current Academic Session';
    const yearDigitsMatch = rawYear.match(/\b(20\d{2}|21\d{2})\b/);
    const yearNe = yearDigitsMatch
      ? `${formatNepaliDigits(yearDigitsMatch[1])} वि.सं. (${yearDigitsMatch[1]} BS)`
      : (rawYear || 'चालु शैक्षिक सत्र');
    const isRepublish = Boolean(c.isRepublish || Number(c.preparationCycle || 1) > 1);

    return {
      studentName,
      classDisplayNe: hasSec ? `कक्षा ${cleanClass} (सेक्सन ${rawSec})` : `कक्षा ${cleanClass}`,
      classDisplayEn: hasSec ? `Class ${cleanClass} (Section ${rawSec})` : `Class ${cleanClass}`,
      examDisplayNe: isRepublish ? `${examName} (अद्यावधिक)` : examName,
      examDisplayEn: isRepublish ? `${examName} (Updated)` : examName,
      yearNe,
      yearEn,
      isRepublish
    };
  });

  const isMulti = normalizedChildren.length > 1;
  const guardianGreetingNe = isGenericGuardian
    ? 'आदरणीय अभिभावकज्यू,'
    : `आदरणीय अभिभावकज्यू (${rawGuardian}),`;
  const guardianGreetingEn = isGenericGuardian
    ? 'Dear Parent / Guardian,'
    : `Dear ${rawGuardian},`;

  let introNe =
    'शिक्षान्तर एकेडेमीमा अध्ययनरत तपाईंका छोराछोरीहरूको परीक्षाफल प्रकाशित भएको जानकारी गराउन पाउँदा हामीलाई खुशी लागेको छ।';
  let introEn = isMulti
    ? 'We are pleased to inform you that the official examination results for your children studying at Shikshantar Academy have been published.'
    : 'We are pleased to inform you that the official examination result for your child studying at Shikshantar Academy has been published.';

  if (digestType === 'REPUBLISH') {
    introNe =
      'शिक्षान्तर एकेडेमीमा अध्ययनरत तपाईंका छोराछोरीहरूको अद्यावधिक गरिएको आधिकारिक परीक्षाफल पुनः प्रकाशित भएको जानकारी गराउँदछौँ।';
    introEn = isMulti
      ? 'We are writing to inform you that the updated official examination results for your children studying at Shikshantar Academy have been republished.'
      : 'We are writing to inform you that the updated official examination result for your child studying at Shikshantar Academy has been republished.';
  } else if (digestType === 'SUPPLEMENTAL') {
    introNe =
      'शिक्षान्तर एकेडेमीमा अध्ययनरत तपाईंका थप विद्यार्थीको आधिकारिक परीक्षाफल प्रकाशित भएको जानकारी गराउन पाउँदा हामीलाई खुशी लागेको छ।';
    introEn =
      'We are pleased to inform you that an additional official examination result for your child studying at Shikshantar Academy has been published.';
  }

  const privacyNoteNe =
    'विद्यार्थीको गोपनीयताको सुरक्षाका लागि प्राप्ताङ्क, ग्रेड वा जिपिए (GPA) इमेलमा समावेश गरिएको छैन।';
  const privacyNoteEn =
    'To protect student privacy, marks, grades, and GPA are never included in email notifications.';

  const closingNe =
    'विद्यार्थीहरूको शैक्षिक प्रगतिबारे जानकारी प्राप्त गर्न कृपया आफ्नो सुरक्षित अभिभावक/विद्यार्थी पोर्टलमा लगइन गरी परीक्षाफल हेर्नुहोस्।';
  const closingEn =
    'To review academic progress and view the official report card, please sign in to the secure Shikshantar Academy parent/student portal.';

  const nepaliNotice: ParentDigestLocalizedNotice = {
    subject: OFFICIAL_RESULTS_DIGEST_SUBJECT,
    greeting: guardianGreetingNe,
    salutation: 'नमस्कार!',
    introParagraph: introNe,
    tableHeaders: ['विद्यार्थीको नाम', 'कक्षा', 'परीक्षा', 'शैक्षिक सत्र'],
    rows: normalizedChildren.map((c) => ({
      studentName: c.studentName,
      classDisplay: c.classDisplayNe,
      examDisplay: c.examDisplayNe,
      academicYearDisplay: c.yearNe,
      isRepublish: c.isRepublish
    })),
    privacyNote: privacyNoteNe,
    closingParagraph: closingNe,
    ctaLabel: 'आधिकारिक परीक्षाफल हेर्नुहोस्',
    signOffLine: 'सादर,',
    schoolName: `${OFFICIAL_SCHOOL_NAME_NE} परिवार`,
    schoolAddress: OFFICIAL_SCHOOL_ADDRESS_NE
  };

  const englishNotice: ParentDigestLocalizedNotice = {
    subject: OFFICIAL_RESULTS_DIGEST_SUBJECT,
    greeting: guardianGreetingEn,
    salutation: 'Namaskar!',
    introParagraph: introEn,
    tableHeaders: ['Student Name', 'Class', 'Examination', 'Academic Year'],
    rows: normalizedChildren.map((c) => ({
      studentName: c.studentName,
      classDisplay: c.classDisplayEn,
      examDisplay: c.examDisplayEn,
      academicYearDisplay: c.yearEn,
      isRepublish: c.isRepublish
    })),
    privacyNote: privacyNoteEn,
    closingParagraph: closingEn,
    ctaLabel: 'View Official Result',
    signOffLine: 'Sincerely,',
    schoolName: `${OFFICIAL_SCHOOL_NAME_EN} Family`,
    schoolAddress: OFFICIAL_SCHOOL_ADDRESS_EN
  };

  const textRowsNe = nepaliNotice.rows.map(
    (r, idx) =>
      `${idx + 1}. विद्यार्थीको नाम: ${r.studentName} | कक्षा: ${r.classDisplay} | परीक्षा: ${r.examDisplay} | शैक्षिक सत्र: ${r.academicYearDisplay}`
  );

  const text = [
    `${OFFICIAL_SCHOOL_NAME_NE} (${OFFICIAL_SCHOOL_NAME_EN})`,
    OFFICIAL_SCHOOL_ADDRESS_NE,
    '',
    nepaliNotice.greeting,
    nepaliNotice.salutation,
    '',
    nepaliNotice.introParagraph,
    '',
    ...textRowsNe,
    '',
    nepaliNotice.privacyNote,
    nepaliNotice.closingParagraph,
    '',
    `आधिकारिक परीक्षाफल पोर्टल: ${portalLink}`,
    `View in English (Secure Portal): ${englishPortalLink}`,
    '',
    nepaliNotice.signOffLine,
    nepaliNotice.schoolName,
    OFFICIAL_SCHOOL_ADDRESS_NE,
    OFFICIAL_SCHOOL_ADDRESS_EN
  ].join('\n');

  const safeLogoUrl = escapeEmailHtml(logoUrl);
  const safePortalLink = escapeEmailHtml(portalLink);
  const safeEnglishPortalLink = escapeEmailHtml(englishPortalLink);
  const safeGreetingNe = escapeEmailHtml(nepaliNotice.greeting);
  const safeIntroNe = escapeEmailHtml(nepaliNotice.introParagraph);
  const safePrivacyNe = escapeEmailHtml(nepaliNotice.privacyNote);
  const safeClosingNe = escapeEmailHtml(nepaliNotice.closingParagraph);

  const htmlRows = nepaliNotice.rows
    .map(
      (r) =>
        `<tr>` +
        `<td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;font-weight:600;color:#0f172a;">${escapeEmailHtml(r.studentName)}</td>` +
        `<td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#334155;">${escapeEmailHtml(r.classDisplay)}</td>` +
        `<td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#334155;">${escapeEmailHtml(r.examDisplay)}</td>` +
        `<td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;color:#334155;">${escapeEmailHtml(r.academicYearDisplay)}</td>` +
        `</tr>`
    )
    .join('');

  const html = [
    `<!DOCTYPE html><html lang="ne"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head><body style="margin:0;padding:16px;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Noto Sans Devanagari',Roboto,Helvetica,Arial,sans-serif;color:#1e293b;">`,
    `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">`,
    `<tr><td style="padding:24px 24px 18px 24px;border-bottom:2px solid #1e3a8a;background:#ffffff;">`,
    `<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr>`,
    `<td width="64" valign="middle" style="padding-right:14px;">`,
    `<img src="${safeLogoUrl}" alt="${escapeEmailHtml(OFFICIAL_SCHOOL_NAME_NE)} | ${escapeEmailHtml(OFFICIAL_SCHOOL_NAME_EN)}" width="56" height="56" style="display:block;width:56px;height:56px;border-radius:8px;border:1px solid #e2e8f0;object-fit:contain;background:#f8fafc;color:#1e3a8a;font-size:11px;font-weight:700;text-align:center;" />`,
    `</td>`,
    `<td valign="middle">`,
    `<div style="font-size:20px;font-weight:800;color:#1e3a8a;line-height:1.25;">${escapeEmailHtml(OFFICIAL_SCHOOL_NAME_NE)}</div>`,
    `<div style="font-size:12px;font-weight:700;color:#334155;letter-spacing:0.03em;margin-top:2px;">SHIKSHANTAR ACADEMY</div>`,
    `<div style="font-size:12px;color:#64748b;margin-top:2px;">${escapeEmailHtml(OFFICIAL_SCHOOL_ADDRESS_NE)}</div>`,
    `</td>`,
    `</tr></table>`,
    `</td></tr>`,
    `<tr><td style="padding:24px;">`,
    `<p style="font-size:15px;font-weight:700;color:#0f172a;margin:0 0 6px 0;">${safeGreetingNe}</p>`,
    `<p style="font-size:14px;color:#1e293b;margin:0 0 14px 0;">${escapeEmailHtml(nepaliNotice.salutation)}</p>`,
    `<p style="font-size:14px;line-height:1.7;color:#334155;margin:0 0 18px 0;">${safeIntroNe}</p>`,
    `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;margin:0 0 18px 0;font-size:13px;border:1px solid #e2e8f0;border-radius:8px;">`,
    `<thead><tr style="background:#f1f5f9;">`,
    `<th align="left" style="padding:10px 12px;border-bottom:1px solid #cbd5e1;color:#334155;font-weight:700;">विद्यार्थीको नाम</th>`,
    `<th align="left" style="padding:10px 12px;border-bottom:1px solid #cbd5e1;color:#334155;font-weight:700;">कक्षा</th>`,
    `<th align="left" style="padding:10px 12px;border-bottom:1px solid #cbd5e1;color:#334155;font-weight:700;">परीक्षा</th>`,
    `<th align="left" style="padding:10px 12px;border-bottom:1px solid #cbd5e1;color:#334155;font-weight:700;">शैक्षिक सत्र</th>`,
    `</tr></thead>`,
    `<tbody>${htmlRows}</tbody>`,
    `</table>`,
    `<p style="font-size:13px;line-height:1.65;color:#475569;margin:0 0 12px 0;">${safePrivacyNe}</p>`,
    `<p style="font-size:13px;line-height:1.65;color:#334155;margin:0 0 22px 0;">${safeClosingNe}</p>`,
    `<div style="text-align:center;margin:0 0 14px 0;">`,
    `<a href="${safePortalLink}" style="display:inline-block;background:#1e3a8a;color:#ffffff;padding:12px 26px;border-radius:8px;font-size:14px;font-weight:700;text-decoration:none;">${escapeEmailHtml(nepaliNotice.ctaLabel)}</a>`,
    `</div>`,
    `<div style="text-align:center;margin:0 0 20px 0;">`,
    `<a href="${safeEnglishPortalLink}" style="font-size:13px;font-weight:600;color:#1d4ed8;text-decoration:underline;">View in English</a>`,
    `</div>`,
    `<div style="border-top:1px solid #e2e8f0;padding-top:16px;font-size:13px;line-height:1.6;color:#475569;">`,
    `<p style="margin:0;">${escapeEmailHtml(nepaliNotice.signOffLine)}</p>`,
    `<p style="margin:2px 0 0 0;font-weight:700;color:#0f172a;">${escapeEmailHtml(nepaliNotice.schoolName)}</p>`,
    `<p style="margin:2px 0 0 0;font-size:12px;color:#64748b;">${escapeEmailHtml(OFFICIAL_SCHOOL_ADDRESS_NE)} · ${escapeEmailHtml(OFFICIAL_SCHOOL_ADDRESS_EN)}</p>`,
    `</div>`,
    `</td></tr>`,
    `</table>`,
    `</body></html>`
  ].join('');

  return {
    subject: OFFICIAL_RESULTS_DIGEST_SUBJECT,
    text,
    html,
    portalLink,
    englishPortalLink,
    logoUrl,
    nepaliNotice,
    englishNotice
  };
}

export type EmailDispatchStatus =
  | 'ACCEPTED'
  | 'BOUNCED'
  | 'FAILED'
  | 'UNCONFIGURED';

export interface ResultEmailDispatchOutcome {
  ok: boolean;
  status: EmailDispatchStatus;
  deliveryConfirmed: false;
  provider: 'resend' | 'smtp' | 'none';
  senderEmail: string;
  providerMessageId: string | null;
  providerResponse: string | null;
  retryable: boolean;
  error: string | null;
  errorCode: string | null;
}

function resolveResendEmailsEndpoint(): string {
  const defaultEndpoint = 'https://api.resend.com/emails';
  const override = String(process.env.RESEND_API_URL || '').trim();
  const isLocalTestRuntime =
    process.env.NODE_ENV === 'test' || process.env.USE_FIREBASE_EMULATOR === 'true';
  if (override && isLocalTestRuntime) {
    try {
      const parsed = new URL(override);
      if (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
      ) {
        return parsed.toString();
      }
    } catch {
      // Ignore invalid test override
    }
  }
  return defaultEndpoint;
}

export async function dispatchResultPublicationEmail(params: {
  toEmail: string;
  subject: string;
  text: string;
  html: string;
  smtpTransporter?: any;
}): Promise<ResultEmailDispatchOutcome> {
  const smtpConfig = getSmtpTransportConfig();
  const senderEmail = smtpConfig.fromResults || OFFICIAL_RESULTS_SENDER_EMAIL;
  const formattedFrom = `"Shikshantar Academy Results" <${senderEmail}>`;
  const isTestOrEmulator =
    process.env.NODE_ENV === 'test' || process.env.USE_FIREBASE_EMULATOR === 'true';
  const dispatchTimeoutMs =
    isTestOrEmulator && Number(process.env.EMAIL_DISPATCH_TIMEOUT_MS) > 0
      ? Math.max(100, Math.min(8000, Number(process.env.EMAIL_DISPATCH_TIMEOUT_MS)))
      : 8000;

  // 1. Primary path: Resend HTTPS API when RESEND_API_KEY is configured
  if (smtpConfig.resendApiKey) {
    const endpoint = resolveResendEmailsEndpoint();
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), dispatchTimeoutMs);
      const rRes = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${smtpConfig.resendApiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: formattedFrom,
          reply_to: senderEmail,
          to: [params.toEmail],
          subject: params.subject,
          text: params.text,
          html: params.html
        }),
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      const rawText = await rRes.text().catch(() => '');
      let parsedBody: any = null;
      try {
        parsedBody = rawText ? JSON.parse(rawText) : null;
      } catch {
        parsedBody = null;
      }

      if (rRes.ok) {
        return {
          ok: true,
          status: 'ACCEPTED',
          deliveryConfirmed: false,
          provider: 'resend',
          senderEmail,
          providerMessageId: String(parsedBody?.id || '').trim() || null,
          providerResponse: `HTTP ${rRes.status}`,
          retryable: false,
          error: null,
          errorCode: null
        };
      }

      const errMsg = String(parsedBody?.message || parsedBody?.error || rawText || `Resend HTTP ${rRes.status}`).slice(0, 240);
      const isRecipientBounce =
        (rRes.status === 400 || rRes.status === 422) &&
        /recipient|suppressed|bounced|mailbox|invalid.*to/i.test(errMsg);
      const isRetryableHttp = rRes.status === 429 || rRes.status >= 500 || rRes.status === 401 || rRes.status === 403;

      // Fall through to SMTP only if SMTP transport is also configured and not a permanent recipient bounce
      if (!smtpConfig.transportOptions || isRecipientBounce) {
        return {
          ok: false,
          status: isRecipientBounce ? 'BOUNCED' : 'FAILED',
          deliveryConfirmed: false,
          provider: 'resend',
          senderEmail,
          providerMessageId: null,
          providerResponse: `HTTP ${rRes.status}: ${errMsg}`.slice(0, 240),
          retryable: !isRecipientBounce && isRetryableHttp,
          error: errMsg,
          errorCode: `RESEND_${rRes.status}`
        };
      }
    } catch (resendErr: any) {
      const errMsg = String(resendErr?.message || 'Resend request error').slice(0, 240);
      if (!smtpConfig.transportOptions) {
        return {
          ok: false,
          status: 'FAILED',
          deliveryConfirmed: false,
          provider: 'resend',
          senderEmail,
          providerMessageId: null,
          providerResponse: errMsg,
          retryable: true,
          error: errMsg,
          errorCode: 'RESEND_NETWORK_ERROR'
        };
      }
    }
  }

  // 2. SMTP path (primary when SMTP credentials are configured, or fallback after transient Resend failure)
  if (smtpConfig.transportOptions) {
    const transporter =
      params.smtpTransporter || nodemailer.createTransport(smtpConfig.transportOptions as any);
    try {
      const info: any = await transporter.sendMail({
        from: formattedFrom,
        replyTo: senderEmail,
        to: params.toEmail,
        subject: params.subject,
        text: params.text,
        html: params.html
      });

      const acceptedList = Array.isArray(info?.accepted) ? info.accepted : [];
      const rejectedList = Array.isArray(info?.rejected) ? info.rejected : [];
      const providerMessageId = String(info?.messageId || '').trim() || null;
      const providerResponse = String(info?.response || 'SMTP accepted').slice(0, 240);

      if (rejectedList.length > 0 && acceptedList.length === 0) {
        return {
          ok: false,
          status: 'BOUNCED',
          deliveryConfirmed: false,
          provider: 'smtp',
          senderEmail,
          providerMessageId,
          providerResponse,
          retryable: false,
          error: `Recipient rejected by SMTP server: ${providerResponse}`,
          errorCode: 'SMTP_RECIPIENT_REJECTED'
        };
      }

      return {
        ok: true,
        status: 'ACCEPTED',
        deliveryConfirmed: false,
        provider: 'smtp',
        senderEmail,
        providerMessageId,
        providerResponse,
        retryable: false,
        error: null,
        errorCode: null
      };
    } catch (mailErr: any) {
      const responseCode = Number(mailErr?.responseCode || 0);
      const errCode = String(mailErr?.code || '').toUpperCase();
      const errMsg = String(mailErr?.message || 'SMTP dispatch error').slice(0, 240);
      const providerResponse = String(mailErr?.response || errMsg).slice(0, 240);
      const authFailure = isSmtpAuthError(mailErr);
      const isPermanentBounce =
        !authFailure &&
        ((responseCode >= 550 && responseCode <= 559) ||
          (/\b55[0-4]\b/.test(errMsg) && !/\b535\b/.test(errMsg)));

      return {
        ok: false,
        status: isPermanentBounce ? 'BOUNCED' : 'FAILED',
        deliveryConfirmed: false,
        provider: 'smtp',
        senderEmail,
        providerMessageId: null,
        providerResponse,
        retryable: !isPermanentBounce,
        error: errMsg,
        errorCode: responseCode ? `SMTP_${responseCode}` : (errCode || 'SMTP_ERROR')
      };
    }
  }

  return {
    ok: false,
    status: 'UNCONFIGURED',
    deliveryConfirmed: false,
    provider: 'none',
    senderEmail,
    providerMessageId: null,
    providerResponse: null,
    retryable: false,
    error: 'Email delivery provider is not configured on the server (set RESEND_API_KEY or SMTP_USER + SMTP_PASSWORD).',
    errorCode: 'EMAIL_PROVIDER_NOT_CONFIGURED'
  };
}

