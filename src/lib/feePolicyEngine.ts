import { auth } from '../firebase';

/**
 * Institutional Fee Policy & Primary Admin Governance Client Engine
 * - Configurable server-backed policy thresholds (zero hardcoded magic numbers)
 * - Deterministic payload hash binding (matches server SHA-256 implementation)
 * - Primary Admin Approval PIN status/rotation & bound approval token workflow
 * - Permanent Student Ledger ID assignment helper
 * - Sanitized Student Fee Portal fetcher
 */

export type FeeApprovalOperationType =
  | 'CONCESSION_ABOVE_THRESHOLD'
  | 'BILL_VOID'
  | 'PAYMENT_REFUND'
  | 'PAYMENT_CANCELLATION'
  | 'UNDO_OUT_OF_WINDOW'
  | 'UNDO_OUTSIDE_WINDOW'
  | 'DAILY_CLOSING_VARIANCE'
  | 'DAILY_CASH_REOPEN_OVERRIDE'
  | 'POST_CLOSING_PAYMENT'
  | 'BACKDATED_MUTATION'
  | 'PETTY_CASH_ABOVE_THRESHOLD'
  | 'FEE_STRUCTURE_UPDATE'
  | 'PHYSICAL_REGISTER_CORRECTION'
  | 'SCHOLARSHIP_OVERRIDE'
  | 'YEAR_ROLLOVER'
  | 'RECONCILIATION_REPAIR'
  | 'EXCESS_PAYMENT_DECISION';

export interface FeePolicyConfig {
  concessionApprovalThreshold: number;
  pettyCashReviewThreshold: number;
  undoWindowHours: number;
  cashOnlyMode: boolean;
  approvalTokenTtlMinutes: number;
  maxPinFailures: number;
  pinLockoutMinutes: number;
  academicYear: string;
  updatedAtIso?: string;
  updatedByEmail?: string;
  updatedByName?: string;
}

export const DEFAULT_FEE_POLICY: FeePolicyConfig = {
  concessionApprovalThreshold: 500,
  pettyCashReviewThreshold: 5000,
  undoWindowHours: 3,
  cashOnlyMode: true,
  approvalTokenTtlMinutes: 15,
  maxPinFailures: 5,
  pinLockoutMinutes: 15,
  academicYear: '2083'
};

export interface FeeApprovalRequestRecord {
  id: string;
  operationType: FeeApprovalOperationType;
  studentId: string;
  studentName?: string;
  targetId: string;
  amount: number;
  reason: string;
  payloadHash: string;
  extra?: Record<string, unknown>;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXECUTED' | 'EXPIRED';
  requestedByUid: string;
  requestedByName: string;
  requestedByEmail: string;
  requestedAtIso: string;
  approvedByUid?: string;
  approvedByName?: string;
  approvedByEmail?: string;
  approvalMethod?: 'PRIMARY_SESSION' | 'PRIMARY_PIN';
  approvedAtIso?: string;
  tokenExpiresAtMs?: number;
  rejectedByUid?: string;
  rejectedReason?: string;
  consumedAtIso?: string;
}

export interface PrimaryPinStatus {
  configured: boolean;
  locked: boolean;
  remainingLockMs: number;
  failedAttempts: number;
  maxPinFailures: number;
  setAtIso?: string;
  setByEmail?: string;
}

export function normalizeFeePolicy(raw?: Partial<FeePolicyConfig> | null): FeePolicyConfig {
  const numOr = (val: unknown, fallback: number, min: number, max: number) => {
    const n = Math.round(Number(val));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };
  return {
    concessionApprovalThreshold: numOr(raw?.concessionApprovalThreshold, DEFAULT_FEE_POLICY.concessionApprovalThreshold, 0, 500000),
    pettyCashReviewThreshold: numOr(raw?.pettyCashReviewThreshold, DEFAULT_FEE_POLICY.pettyCashReviewThreshold, 0, 1000000),
    undoWindowHours: numOr(raw?.undoWindowHours, DEFAULT_FEE_POLICY.undoWindowHours, 1, 72),
    cashOnlyMode: raw?.cashOnlyMode !== false,
    approvalTokenTtlMinutes: numOr(raw?.approvalTokenTtlMinutes, DEFAULT_FEE_POLICY.approvalTokenTtlMinutes, 2, 60),
    maxPinFailures: numOr(raw?.maxPinFailures, DEFAULT_FEE_POLICY.maxPinFailures, 3, 10),
    pinLockoutMinutes: numOr(raw?.pinLockoutMinutes, DEFAULT_FEE_POLICY.pinLockoutMinutes, 5, 120),
    academicYear: String(raw?.academicYear || DEFAULT_FEE_POLICY.academicYear).trim() || DEFAULT_FEE_POLICY.academicYear,
    updatedAtIso: raw?.updatedAtIso,
    updatedByEmail: raw?.updatedByEmail,
    updatedByName: raw?.updatedByName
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

/**
 * Pure synchronous SHA-256 (UTF-8) — guarantees identical payload hashes across Browser, Vite, and Node.js
 */
export function sha256HexSync(asciiOrUtf8: string): string {
  const bytes = new TextEncoder().encode(asciiOrUtf8);
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  const rotr = (n: number, x: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(7, w[i - 15]) ^ rotr(18, w[i - 15]) ^ (w[i - 15] >>> 3);
      const s1 = rotr(17, w[i - 2]) ^ rotr(19, w[i - 2]) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((x) => x.toString(16).padStart(8, '0'))
    .join('');
}

export function computeApprovalPayloadHash(input: {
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
  return sha256HexSync(canonical);
}

async function getAuthHeaders(explicitToken?: string): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = explicitToken || (await auth.currentUser?.getIdToken());
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export async function fetchFeePolicy(idToken?: string): Promise<FeePolicyConfig> {
  try {
    const res = await fetch('/api/fees/policy', {
      method: 'GET',
      headers: await getAuthHeaders(idToken)
    });
    if (!res.ok) return { ...DEFAULT_FEE_POLICY };
    const data = await res.json();
    return normalizeFeePolicy(data?.policy || data);
  } catch {
    return { ...DEFAULT_FEE_POLICY };
  }
}

export async function updateFeePolicy(
  policy: Partial<FeePolicyConfig>,
  idToken?: string
): Promise<{ success: boolean; policy?: FeePolicyConfig; error?: string }> {
  const res = await fetch('/api/fees/policy', {
    method: 'POST',
    headers: await getAuthHeaders(idToken),
    body: JSON.stringify(policy)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { success: false, error: data.error || 'Failed to update fee policy.' };
  }
  return { success: true, policy: normalizeFeePolicy(data.policy) };
}

export async function getPrimaryPinStatus(idToken?: string): Promise<PrimaryPinStatus> {
  const res = await fetch('/api/fees/primary-pin/status', {
    method: 'GET',
    headers: await getAuthHeaders(idToken)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return {
      configured: false,
      locked: false,
      remainingLockMs: 0,
      failedAttempts: 0,
      maxPinFailures: DEFAULT_FEE_POLICY.maxPinFailures
    };
  }
  return data as PrimaryPinStatus;
}

export async function setPrimaryApprovalPin(
  pin: string,
  confirmPin: string,
  idToken?: string
): Promise<{ success: boolean; error?: string }> {
  const res = await fetch('/api/fees/primary-pin/set', {
    method: 'POST',
    headers: await getAuthHeaders(idToken),
    body: JSON.stringify({ pin, confirmPin })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { success: false, error: data.error || 'Failed to set Primary Admin Approval PIN.' };
  return { success: true };
}

export async function createFeeApprovalRequest(
  params: {
    operationType: FeeApprovalOperationType;
    studentId?: string;
    studentName?: string;
    targetId?: string;
    amount?: number;
    reason: string;
    extra?: Record<string, unknown>;
  },
  idToken?: string
): Promise<{ success: boolean; request?: FeeApprovalRequestRecord; error?: string }> {
  const payloadHash = computeApprovalPayloadHash({
    operationType: params.operationType,
    studentId: params.studentId || '',
    amount: Math.round(Number(params.amount || 0)),
    targetId: params.targetId || '',
    extra: params.extra || {}
  });
  const res = await fetch('/api/fees/approvals/request', {
    method: 'POST',
    headers: await getAuthHeaders(idToken),
    body: JSON.stringify({ ...params, payloadHash })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { success: false, error: data.error || 'Failed to create approval request.' };
  return { success: true, request: data.request };
}

export async function listFeeApprovalRequests(
  status?: string,
  idToken?: string
): Promise<FeeApprovalRequestRecord[]> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : '';
  const res = await fetch(`/api/fees/approvals/list${qs}`, {
    method: 'GET',
    headers: await getAuthHeaders(idToken)
  });
  if (!res.ok) return [];
  const data = await res.json().catch(() => ({}));
  return Array.isArray(data.requests) ? data.requests : [];
}

export async function approveFeeApprovalRequest(
  params: {
    requestId: string;
    approvalPin?: string;
    approveViaPrimarySession?: boolean;
    note?: string;
  },
  idToken?: string
): Promise<{
  success: boolean;
  approvalToken?: string;
  requestId?: string;
  expiresAtMs?: number;
  approvedByName?: string;
  error?: string;
}> {
  const res = await fetch('/api/fees/approvals/approve', {
    method: 'POST',
    headers: await getAuthHeaders(idToken),
    body: JSON.stringify(params)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { success: false, error: data.error || 'Approval failed.' };
  return {
    success: true,
    approvalToken: data.approvalToken,
    requestId: data.requestId,
    expiresAtMs: data.expiresAtMs,
    approvedByName: data.approvedByName
  };
}

export async function rejectFeeApprovalRequest(
  requestId: string,
  reason: string,
  idToken?: string
): Promise<{ success: boolean; error?: string }> {
  const res = await fetch('/api/fees/approvals/reject', {
    method: 'POST',
    headers: await getAuthHeaders(idToken),
    body: JSON.stringify({ requestId, reason })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { success: false, error: data.error || 'Rejection failed.' };
  return { success: true };
}

export async function consumeFeeApprovalToken(
  params: {
    requestId: string;
    approvalToken: string;
    operationType: FeeApprovalOperationType;
    studentId?: string;
    targetId?: string;
    amount?: number;
    extra?: Record<string, unknown>;
  },
  idToken?: string
): Promise<{ success: boolean; verifiedApproval?: Record<string, any>; error?: string }> {
  const payloadHash = computeApprovalPayloadHash({
    operationType: params.operationType,
    studentId: params.studentId || '',
    amount: Math.round(Number(params.amount || 0)),
    targetId: params.targetId || '',
    extra: params.extra || {}
  });
  const res = await fetch('/api/fees/approvals/consume', {
    method: 'POST',
    headers: await getAuthHeaders(idToken),
    body: JSON.stringify({ ...params, payloadHash })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { success: false, error: data.error || 'Approval token verification failed.' };
  return { success: true, verifiedApproval: data.verifiedApproval };
}

export async function requestAssignPermanentStudentId(
  studentUid: string,
  idToken?: string
): Promise<{ success: boolean; permanentStudentId?: string; alreadyAssigned?: boolean; error?: string }> {
  const res = await fetch('/api/students/assign-permanent-id', {
    method: 'POST',
    headers: await getAuthHeaders(idToken),
    body: JSON.stringify({ studentUid })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { success: false, error: data.error || 'Failed to assign Permanent Student Ledger ID.' };
  return {
    success: true,
    permanentStudentId: data.permanentStudentId,
    alreadyAssigned: Boolean(data.alreadyAssigned)
  };
}

export async function fetchSanitizedStudentFeeLedger(
  opts?: { studentUid?: string; academicYear?: string },
  idToken?: string
): Promise<{ success: boolean; data?: any; error?: string }> {
  const q = new URLSearchParams();
  if (opts?.studentUid) q.set('studentUid', opts.studentUid);
  if (opts?.academicYear) q.set('academicYear', opts.academicYear);
  const qs = q.toString() ? `?${q.toString()}` : '';
  const res = await fetch(`/api/student/fee-ledger${qs}`, {
    method: 'GET',
    headers: await getAuthHeaders(idToken)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { success: false, error: data.error || 'Failed to load student fee ledger.' };
  return { success: true, data };
}

export async function notifyStudentFeeEvent(
  params: {
    studentUid: string;
    eventType: 'BILL_GENERATED' | 'PAYMENT_RECEIPT' | 'PAYMENT_REFUND' | 'DUE_REMINDER' | 'ADVANCE_CREDITED';
    referenceNo?: string;
    amount: number;
    academicYear?: string;
    billingPeriod?: string;
  },
  idToken?: string
): Promise<{ success: boolean; deduplicated?: boolean; notificationId?: string }> {
  try {
    const res = await fetch('/api/fees/notify-student', {
      method: 'POST',
      headers: await getAuthHeaders(idToken),
      body: JSON.stringify(params)
    });
    if (!res.ok) return { success: false };
    const data = await res.json().catch(() => ({}));
    return { success: true, deduplicated: Boolean(data.deduplicated), notificationId: data.notificationId };
  } catch {
    // Non-blocking by institutional policy: notification failure never invalidates committed payments
    return { success: false };
  }
}

export async function executeServerConcessionApply(
  params: {
    studentUid: string;
    scholarshipStatus: 'Provided' | 'Not Provided';
    scholarshipAmount: number;
    scholarshipReason?: string;
    scholarshipStartMonth?: string;
    scholarshipEndMonth?: string;
    discount?: {
      type: string;
      valueType: string;
      value: number;
    };
    approvalRequestId?: string;
    approvalToken?: string;
  },
  idToken?: string
): Promise<{ success: boolean; data?: any; code?: string; error?: string }> {
  const res = await fetch('/api/fees/concessions/apply', {
    method: 'POST',
    headers: await getAuthHeaders(idToken),
    body: JSON.stringify(params)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { success: false, code: data.code, error: data.error || 'Failed to apply concession.' };
  }
  return { success: true, data };
}

export async function executeServerRefund(
  params: {
    transactionId: string;
    paymentGroupId?: string;
    amount: number;
    reason: string;
    dateBS?: string;
    approvalRequestId: string;
    approvalToken: string;
  },
  idToken?: string
): Promise<{ success: boolean; data?: any; code?: string; error?: string }> {
  const res = await fetch('/api/fees/refunds/execute', {
    method: 'POST',
    headers: await getAuthHeaders(idToken),
    body: JSON.stringify(params)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { success: false, code: data.code, error: data.error || 'Failed to execute refund.' };
  }
  return { success: true, data };
}

export async function executeServerCancellation(
  params: {
    transactionId: string;
    paymentGroupId?: string;
    amount?: number;
    reason: string;
    approvalRequestId?: string;
    approvalToken?: string;
  },
  idToken?: string
): Promise<{ success: boolean; data?: any; code?: string; error?: string }> {
  const res = await fetch('/api/fees/cancellations/execute', {
    method: 'POST',
    headers: await getAuthHeaders(idToken),
    body: JSON.stringify(params)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { success: false, code: data.code, error: data.error || 'Failed to execute cancellation.' };
  }
  return { success: true, data };
}

export async function executeServerCashLedgerSave(
  params: {
    type: string;
    date: string;
    amount: number;
    category: string;
    remarks?: string;
    expenseSource?: string | null;
    method?: 'Cash';
    idempotencyKey?: string;
    targetId?: string;
    studentId?: string;
    approvalRequestId?: string;
    approvalToken?: string;
  },
  idToken?: string
): Promise<{ success: boolean; id?: string; code?: string; error?: string }> {
  const res = await fetch('/api/fees/cash-ledger/save', {
    method: 'POST',
    headers: await getAuthHeaders(idToken),
    body: JSON.stringify(params)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { success: false, code: data.code, error: data.error || 'Failed to save cash ledger entry.' };
  }
  return { success: true, id: data.id };
}

export async function executeServerCashLedgerUpdate(
  params: {
    targetId: string;
    isSystem?: boolean;
    amount?: number;
    date?: string;
    remarks?: string;
    studentId?: string;
    approvalRequestId?: string;
    approvalToken?: string;
  },
  idToken?: string
): Promise<{ success: boolean; code?: string; error?: string }> {
  const res = await fetch('/api/fees/cash-ledger/update', {
    method: 'POST',
    headers: await getAuthHeaders(idToken),
    body: JSON.stringify(params)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { success: false, code: data.code, error: data.error || 'Failed to update ledger entry.' };
  }
  return { success: true };
}

export async function executeServerCashLedgerCancel(
  params: {
    targetId: string;
    reason: string;
    studentId?: string;
    approvalRequestId?: string;
    approvalToken?: string;
  },
  idToken?: string
): Promise<{ success: boolean; code?: string; error?: string }> {
  const res = await fetch('/api/fees/cash-ledger/cancel', {
    method: 'POST',
    headers: await getAuthHeaders(idToken),
    body: JSON.stringify(params)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { success: false, code: data.code, error: data.error || 'Failed to cancel cash ledger entry.' };
  }
  return { success: true };
}

export async function executeServerVoidRemitBills(
  params: {
    billIds: string[];
    reason: string;
    shouldReissue?: boolean;
    businessDateBS?: string;
    idempotencyKey?: string;
    approvalRequestId?: string;
    approvalToken?: string;
  },
  idToken?: string
): Promise<{
  success: boolean;
  voidedBillIds?: string[];
  voidedCount?: number;
  totalAmountVoided?: number;
  studentFeesVoided?: number;
  billItemsVoided?: number;
  locksReleased?: number;
  code?: string;
  error?: string;
  dateBS?: string;
  suggestedTargetId?: string;
  totalAmount?: number;
  studentId?: string;
  billCount?: number;
}> {
  const res = await fetch('/api/fees/remit-bills/void', {
    method: 'POST',
    headers: await getAuthHeaders(idToken),
    body: JSON.stringify(params)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    return {
      success: false,
      code: data.code,
      error: data.error || 'Failed to void remit bill(s).',
      dateBS: data.dateBS,
      suggestedTargetId: data.suggestedTargetId,
      totalAmount: data.totalAmount,
      studentId: data.studentId,
      billCount: data.billCount
    };
  }
  return {
    success: true,
    voidedBillIds: data.voidedBillIds,
    voidedCount: data.voidedCount,
    totalAmountVoided: data.totalAmountVoided,
    studentFeesVoided: data.studentFeesVoided,
    billItemsVoided: data.billItemsVoided,
    locksReleased: data.locksReleased
  };
}

export async function requestAtomicStudentApproval(
  studentUid: string,
  idToken?: string
): Promise<{ success: boolean; permanentStudentId?: string; alreadyAssigned?: boolean; error?: string }> {
  const res = await fetch('/api/students/approve', {
    method: 'POST',
    headers: await getAuthHeaders(idToken),
    body: JSON.stringify({ studentUid })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { success: false, error: data.error || 'Failed to approve student account atomically.' };
  }
  return {
    success: true,
    permanentStudentId: data.permanentStudentId,
    alreadyAssigned: Boolean(data.alreadyAssigned)
  };
}

export async function updateServerBackupJobStatus(
  params: {
    jobId: string;
    status: 'COMPLETED' | 'FAILED';
    retryCount?: number;
    spreadsheetId?: string;
    spreadsheetUrl?: string;
    tabsWritten?: string[];
    errorMessage?: string;
  },
  idToken?: string
): Promise<{ success: boolean; error?: string }> {
  const res = await fetch('/api/fees/backup/status', {
    method: 'POST',
    headers: await getAuthHeaders(idToken),
    body: JSON.stringify(params)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { success: false, error: data.error || 'Failed to update backup job status.' };
  }
  return { success: true };
}
