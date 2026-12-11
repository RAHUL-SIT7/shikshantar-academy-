import crypto from 'crypto';

/**
 * Institutional Fee Governance Cryptography & Verification Utilities (Server-Side Only)
 * - Dedicated Primary Admin Approval PIN hashing via salted Node crypto.scryptSync
 * - Constant-time verification via crypto.timingSafeEqual
 * - Deterministic payload hash binding for single-use time-limited approval tokens
 * - Brute-force lockout evaluation
 */

export const PIN_SCRYPT_KEYLEN = 64;
export const PIN_SCRYPT_COST = 16384; // N = 2^14
export const PIN_SCRYPT_BLOCK_SIZE = 8;
export const PIN_SCRYPT_PARALLELIZATION = 1;
export const PIN_MIN_LENGTH = 6;
export const PIN_MAX_LENGTH = 16;
export const DEFAULT_MAX_PIN_FAILURES = 5;
export const DEFAULT_PIN_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes
export const DEFAULT_APPROVAL_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes

export interface PinHashRecord {
  algorithm: 'scrypt-v1';
  saltHex: string;
  hashHex: string;
  keylen: number;
  cost: number;
  blockSize: number;
  parallelization: number;
  setAtIso: string;
  setByUid: string;
  setByEmail: string;
  failedAttempts: number;
  lockedUntilMs: number;
}

export function validateApprovalPinFormat(pin: string): { valid: boolean; error?: string } {
  const clean = String(pin ?? '').trim();
  if (!clean) {
    return { valid: false, error: 'Approval PIN is required.' };
  }
  if (clean.length < PIN_MIN_LENGTH || clean.length > PIN_MAX_LENGTH) {
    return {
      valid: false,
      error: `Approval PIN must be between ${PIN_MIN_LENGTH} and ${PIN_MAX_LENGTH} characters.`
    };
  }
  if (/^(\d)\1+$/.test(clean)) {
    return { valid: false, error: 'Approval PIN cannot consist of a single repeated digit.' };
  }
  const weakPins = new Set([
    '123456',
    '654321',
    '000000',
    '111111',
    '12345678',
    'password',
    'admin123',
    'shikshantar'
  ]);
  if (weakPins.has(clean.toLowerCase())) {
    return { valid: false, error: 'Approval PIN is too weak. Choose a stronger confidential PIN.' };
  }
  return { valid: true };
}

export function hashApprovalPin(
  pin: string,
  meta?: { setByUid?: string; setByEmail?: string; saltHex?: string }
): PinHashRecord {
  const format = validateApprovalPinFormat(pin);
  if (!format.valid) {
    throw new Error(format.error || 'Invalid Approval PIN format.');
  }
  const saltHex = meta?.saltHex || crypto.randomBytes(24).toString('hex');
  const derived = crypto.scryptSync(pin.trim(), saltHex, PIN_SCRYPT_KEYLEN, {
    N: PIN_SCRYPT_COST,
    r: PIN_SCRYPT_BLOCK_SIZE,
    p: PIN_SCRYPT_PARALLELIZATION
  });

  return {
    algorithm: 'scrypt-v1',
    saltHex,
    hashHex: derived.toString('hex'),
    keylen: PIN_SCRYPT_KEYLEN,
    cost: PIN_SCRYPT_COST,
    blockSize: PIN_SCRYPT_BLOCK_SIZE,
    parallelization: PIN_SCRYPT_PARALLELIZATION,
    setAtIso: new Date().toISOString(),
    setByUid: meta?.setByUid || '',
    setByEmail: meta?.setByEmail || '',
    failedAttempts: 0,
    lockedUntilMs: 0
  };
}

export function verifyApprovalPin(
  pin: string,
  record: Partial<PinHashRecord> | null | undefined,
  nowMs: number = Date.now(),
  maxFailures: number = DEFAULT_MAX_PIN_FAILURES,
  lockoutMs: number = DEFAULT_PIN_LOCKOUT_MS
): {
  valid: boolean;
  locked: boolean;
  remainingLockMs: number;
  nextFailedAttempts: number;
  nextLockedUntilMs: number;
  error?: string;
} {
  if (!record || !record.saltHex || !record.hashHex) {
    return {
      valid: false,
      locked: false,
      remainingLockMs: 0,
      nextFailedAttempts: 0,
      nextLockedUntilMs: 0,
      error: 'Primary Admin Approval PIN has not been configured yet.'
    };
  }

  const currentLockedUntil = Number(record.lockedUntilMs || 0);
  if (currentLockedUntil > nowMs) {
    return {
      valid: false,
      locked: true,
      remainingLockMs: currentLockedUntil - nowMs,
      nextFailedAttempts: Number(record.failedAttempts || maxFailures),
      nextLockedUntilMs: currentLockedUntil,
      error: `Approval PIN verification is temporarily locked. Try again in ${Math.ceil((currentLockedUntil - nowMs) / 60000)} minute(s).`
    };
  }

  const cleanPin = String(pin ?? '').trim();
  if (!cleanPin) {
    const nextFails = Number(record.failedAttempts || 0) + 1;
    const willLock = nextFails >= maxFailures;
    return {
      valid: false,
      locked: willLock,
      remainingLockMs: willLock ? lockoutMs : 0,
      nextFailedAttempts: nextFails,
      nextLockedUntilMs: willLock ? nowMs + lockoutMs : 0,
      error: 'Approval PIN is required.'
    };
  }

  const keylen = Number(record.keylen || PIN_SCRYPT_KEYLEN);
  const derived = crypto.scryptSync(cleanPin, record.saltHex, keylen, {
    N: Number(record.cost || PIN_SCRYPT_COST),
    r: Number(record.blockSize || PIN_SCRYPT_BLOCK_SIZE),
    p: Number(record.parallelization || PIN_SCRYPT_PARALLELIZATION)
  });

  const expectedBuf = Buffer.from(record.hashHex, 'hex');
  const match = expectedBuf.length === derived.length && crypto.timingSafeEqual(expectedBuf, derived);

  if (match) {
    return {
      valid: true,
      locked: false,
      remainingLockMs: 0,
      nextFailedAttempts: 0,
      nextLockedUntilMs: 0
    };
  }

  const nextFails = Number(record.failedAttempts || 0) + 1;
  const willLock = nextFails >= maxFailures;
  return {
    valid: false,
    locked: willLock,
    remainingLockMs: willLock ? lockoutMs : 0,
    nextFailedAttempts: nextFails,
    nextLockedUntilMs: willLock ? nowMs + lockoutMs : 0,
    error: willLock
      ? `Too many failed PIN attempts (${nextFails}/${maxFailures}). Verification locked for ${Math.round(lockoutMs / 60000)} minutes.`
      : `Invalid Primary Admin Approval PIN (${nextFails}/${maxFailures} attempts used).`
  };
}

export function stableCanonicalStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'string') return JSON.stringify(value.trim());
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableCanonicalStringify(v)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    const pairs = keys
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableCanonicalStringify((value as Record<string, unknown>)[k])}`);
    return `{${pairs.join(',')}}`;
  }
  return JSON.stringify(String(value));
}

export function computeServerApprovalPayloadHash(input: {
  operationType: string;
  studentId?: string;
  amount?: number;
  targetId?: string;
  extra?: Record<string, unknown>;
}): string {
  const canonical = stableCanonicalStringify({
    operationType: String(input.operationType || '').trim().toUpperCase(),
    studentId: String(input.studentId || '').trim(),
    amount: Math.round(Number(input.amount || 0)),
    targetId: String(input.targetId || '').trim(),
    extra: input.extra || {}
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function generateSingleUseApprovalToken(): string {
  return `APR_${crypto.randomBytes(24).toString('hex')}`;
}

export function hashApprovalToken(rawToken: string): string {
  return crypto.createHash('sha256').update(String(rawToken || '').trim()).digest('hex');
}

export interface ApprovalTokenRecord {
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXECUTED' | 'CONSUMED' | 'EXPIRED';
  operationType: string;
  studentId: string;
  amount: number;
  targetId: string;
  payloadHash: string;
  extra?: Record<string, unknown>;
  tokenHash?: string;
  tokenExpiresAtMs?: number;
  consumedAtMs?: number;
  consumedAtIso?: string;
}

export function validateBoundApprovalConsumption(params: {
  record: ApprovalTokenRecord;
  rawToken: string;
  operationType: string;
  studentId?: string;
  amount?: number;
  targetId?: string;
  payloadHash?: string;
  extra?: Record<string, unknown>;
  nowMs?: number;
}): { valid: boolean; error?: string; code?: string } {
  const nowMs = params.nowMs ?? Date.now();
  const rec = params.record;

  if (!rec) {
    return { valid: false, code: 'NOT_FOUND', error: 'Approval request not found.' };
  }
  const statusUpper = String(rec.status || '').trim().toUpperCase();
  if (statusUpper === 'EXECUTED' || statusUpper === 'CONSUMED' || rec.consumedAtMs || rec.consumedAtIso) {
    return { valid: false, code: 'ALREADY_CONSUMED', error: 'Approval token has already been used (single-use violation).' };
  }
  if (statusUpper === 'REJECTED') {
    return { valid: false, code: 'REJECTED', error: 'Approval request was rejected by Primary Admin.' };
  }
  if (statusUpper !== 'APPROVED') {
    return { valid: false, code: 'NOT_APPROVED', error: `Approval request is in status ${rec.status}, not APPROVED.` };
  }
  if (!rec.tokenHash || !params.rawToken) {
    return { valid: false, code: 'MISSING_TOKEN', error: 'Approval token is required.' };
  }
  const expiresAtMs = Number(rec.tokenExpiresAtMs || 0);
  if (!expiresAtMs || nowMs > expiresAtMs) {
    return { valid: false, code: 'EXPIRED', error: 'Approval token has expired. Request a new Primary Admin approval.' };
  }

  const providedHash = hashApprovalToken(params.rawToken);
  const a = Buffer.from(providedHash, 'hex');
  const b = Buffer.from(rec.tokenHash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, code: 'TOKEN_MISMATCH', error: 'Invalid approval token.' };
  }

  if (String(rec.operationType || '').trim().toUpperCase() !== String(params.operationType || '').trim().toUpperCase()) {
    return { valid: false, code: 'OPERATION_MISMATCH', error: 'Approval token is bound to a different operation type.' };
  }

  if (String(rec.studentId || '').trim() !== String(params.studentId || '').trim()) {
    return { valid: false, code: 'STUDENT_MISMATCH', error: 'Approval token is bound to a different student.' };
  }

  if (Math.round(Number(rec.amount || 0)) !== Math.round(Number(params.amount || 0))) {
    return { valid: false, code: 'AMOUNT_MISMATCH', error: 'Approval token amount does not match the operation amount.' };
  }

  if (params.targetId !== undefined && String(rec.targetId || '').trim() !== String(params.targetId || '').trim()) {
    return { valid: false, code: 'TARGET_MISMATCH', error: 'Approval token target ID does not match.' };
  }

  const canonicalRecHash =
    rec.extra !== undefined
      ? computeServerApprovalPayloadHash({
          operationType: rec.operationType,
          studentId: rec.studentId,
          amount: rec.amount,
          targetId: rec.targetId,
          extra: rec.extra || {}
        })
      : rec.payloadHash;
  const expectedCallerHash =
    params.payloadHash ||
    computeServerApprovalPayloadHash({
      operationType: params.operationType,
      studentId: params.studentId,
      amount: params.amount,
      targetId: params.targetId ?? rec.targetId,
      extra: params.extra ?? (rec.extra || {})
    });

  if (!rec.payloadHash || rec.payloadHash !== canonicalRecHash || rec.payloadHash !== expectedCallerHash) {
    return {
      valid: false,
      code: 'PAYLOAD_TAMPERED',
      error: 'Approval payload hash mismatch. Operation parameters were modified after approval.'
    };
  }

  return { valid: true };
}

export function formatPermanentStudentLedgerId(sequence: number): string {
  const safeSeq = Math.max(1, Math.floor(Number(sequence) || 1));
  return `STU${String(safeSeq).padStart(6, '0')}`;
}

export function parsePermanentStudentLedgerSequence(id: string | null | undefined): number {
  const match = String(id || '').trim().toUpperCase().match(/^STU(\d{6,})$/);
  if (!match) return 0;
  return parseInt(match[1], 10) || 0;
}
