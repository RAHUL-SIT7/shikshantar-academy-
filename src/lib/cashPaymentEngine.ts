import React from 'react';
import { db, auth } from '../firebase';
import { 
  collection, 
  doc, 
  runTransaction, 
  serverTimestamp, 
  getDocs, 
  query, 
  where, 
  orderBy
} from 'firebase/firestore';
import { formatBSDate, formatBSDateYMD, getBSYearMonthDate } from './nepaliDate';
import { recordLedgerAuditLog, getAuthoritativeActor } from './auditLogger';
import { notifyStudentFeeEvent, computeApprovalPayloadHash } from './feePolicyEngine';

export const NEPALI_MONTHS = [
  'Baisakh', 'Jestha', 'Ashadh', 'Shrawan', 'Bhadra', 'Ashwin',
  'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'
];

export const normalizeNepaliMonth = (m?: string): string => {
  if (!m) return 'Baisakh';
  const clean = m.trim().toLowerCase();
  if (clean.includes('baisak')) return 'Baisakh';
  if (clean.includes('jest')) return 'Jestha';
  if (clean.includes('asar') || clean.includes('ashad')) return 'Asar';
  if (clean.includes('shrawan') || clean.includes('saun')) return 'Shrawan';
  if (clean.includes('bhadra') || clean.includes('bhadau')) return 'Bhadra';
  if (clean.includes('ashwin') || clean.includes('asoj')) return 'Ashwin';
  if (clean.includes('kartik')) return 'Kartik';
  if (clean.includes('mangsir') || clean.includes('mangs')) return 'Mangsir';
  if (clean.includes('poush') || clean.includes('paush') || clean.includes('pus')) return 'Poush';
  if (clean.includes('magh')) return 'Magh';
  if (clean.includes('falgun') || clean.includes('phagun')) return 'Falgun';
  if (clean.includes('chaitra') || clean.includes('chait')) return 'Chaitra';
  return m;
};

export const normalizeFeeType = (t?: string): string => {
  if (!t) return 'Other Fee';
  const clean = t.toLowerCase();
  if (clean.includes('tuition')) return 'Tuition Fee';
  if (clean.includes('transport')) return 'Transportation Fee';
  if (clean.includes('computer')) return 'Computer Fee';
  if (clean.includes('academy') || clean.includes('sport')) return 'Academy Fee';
  if (clean.includes('exam')) return 'Terminal Exam Fee';
  if (clean.includes('annual')) return 'Annual Fee';
  if (clean.includes('admission')) return 'Admission Fee';
  if (clean.includes('arrear') || clean.includes('back due') || clean.includes('outstanding')) return 'Back Dues';
  return t.trim();
};

export const parseMonthsFromBillingPeriod = (period?: string): string[] => {
  if (!period) return [];
  const STANDARD_MONTHS = ['Baisakh', 'Jestha', 'Asar', 'Shrawan', 'Bhadra', 'Ashwin', 'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'];
  const pLower = period.toLowerCase();
  
  // Find all standard months mentioned
  const indices: number[] = [];
  STANDARD_MONTHS.forEach((m, idx) => {
    const norm = m.toLowerCase();
    if (pLower.includes(norm) || (norm === 'asar' && pLower.includes('ashad'))) {
      indices.push(idx);
    }
  });

  if (indices.length >= 2) {
    const minIdx = Math.min(...indices);
    const maxIdx = Math.max(...indices);
    return STANDARD_MONTHS.slice(minIdx, maxIdx + 1);
  } else if (indices.length === 1) {
    return [STANDARD_MONTHS[indices[0]]];
  }
  return [];
};

/**
 * Strict Digits-Only input helper for keyboard events.
 * Blocks all letters, symbols, punctuation, spaces, emojis, and decimal points.
 */
export const handleDigitsOnlyKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
  if (
    ['Backspace', 'Tab', 'Enter', 'Delete', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(e.key) ||
    (e.ctrlKey || e.metaKey)
  ) {
    return;
  }
  if (!/^[0-9]$/.test(e.key)) {
    e.preventDefault();
  }
};

/**
 * Strict Integer NPR Input Validator.
 * Rejects:
 * - Decimals and commas: "5000.75", "5000,75", "0.5", 5000.75
 * - Spaced strings: "5000 75", " 5000", "5000\n", "5000\t"
 * - Alphanumerics / scientific notation: "5000abc", "abc5000", "5e3", "5E3"
 * - Signs: "-5000", "+5000"
 * - Invalids / specials: "NaN", "Infinity", "", " ", null, undefined, NaN, Infinity, -Infinity
 * - Non-integer or negative numbers: -5, 10.5
 * 
 * Accepts:
 * - ASCII string digits only matching exact regex: ^[0-9]+$
 * - Finite non-negative integers: Number.isFinite(n) && Number.isInteger(n) && n >= 0
 */
export const isValidIntegerCashInput = (val: any): boolean => {
  if (val === undefined || val === null) return false;
  if (typeof val === 'number') {
    return Number.isFinite(val) && Number.isInteger(val) && val >= 0;
  }
  if (typeof val === 'string') {
    if (val.length === 0) return false;
    // Must match ASCII digits only exactly: ^[0-9]+$
    return /^[0-9]+$/.test(val);
  }
  return false;
};

export const canonicalizeReceiptNo = (receiptNo?: string): string => {
  if (!receiptNo) return '';
  return receiptNo.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
};

/**
 * Strips all non-digit characters from a string.
 * Note: Strictly for UI display sanitization, never as a substitute for validation.
 */
export const sanitizeDigitsOnly = (val: string | number | undefined | null): string => {
  if (val === undefined || val === null) return '';
  return String(val).replace(/[^0-9]/g, '');
};

/**
 * Parses a value into a safe non-negative integer (NPR).
 * Enforces strict integer validation and rejects malformed/decimal values by returning 0.
 */
export const parseIntegerAmount = (val: any): number => {
  if (val === undefined || val === null || val === '') return 0;
  if (!isValidIntegerCashInput(val)) {
    return 0;
  }
  if (typeof val === 'number') return val;
  const parsed = parseInt(val, 10);
  return isNaN(parsed) ? 0 : Math.max(0, parsed);
};

export interface ConsumedAdvanceAllocation {
  advanceId: string;
  receiptNo?: string;
  amount: number;
  previousRemaining: number;
  newRemaining: number;
}

export interface FeeAllocationItem {
  feeId: string;
  month: string;
  type: string;
  allocatedAmount: number;
  amount?: number; // legacy compatibility mirror of allocatedAmount
  previousDue: number;
  remainingDue: number;
  status: 'paid' | 'partial' | 'due';
  fromAdvance?: boolean;
  advanceId?: string;
}

export interface PaymentBreakdownResult {
  netPayable: number;
  cashTendered: number;
  cashCollection?: number; // alias for backwards compatibility
  existingAdvanceConsumed: number;
  amountApplied: number;
  remainingOutstanding: number;
  excessAmount: number;
  changeReturned: number;
  advanceCreated: number;
  excessDecision?: 'ADVANCE' | 'RETURN' | null;
  isExcess: boolean;
  isExact: boolean;
  isPartial: boolean;
  isZero: boolean;
}

/**
 * Pure calculation logic clearly enforcing the mathematical relationship between:
 * - Net Payable Total (computed read-only)
 * - Cash Tendered by Guardian (primary physical cash input)
 * - Amount Applied to Ledger (default = MIN(tendered, netPayable), editable for partial payments)
 * - Change to Return to Parent (MAX(0, cashTendered - amountApplied))
 * - Excess cash overpayment decision (Option A: Return as Change vs Option B: Credit as Advance)
 */
export const calculatePaymentBreakdown = (
  netPayableInput: number | string,
  cashTenderedInput: number | string,
  customAmountAppliedOrExcessDecision?: number | string | 'ADVANCE' | 'RETURN' | null,
  excessDecisionParam?: 'ADVANCE' | 'RETURN' | null,
  existingAdvanceInput?: number | string
): PaymentBreakdownResult => {
  let customAmountAppliedInput: number | string | null | undefined = undefined;
  let excessDecision: 'ADVANCE' | 'RETURN' | null = excessDecisionParam || null;

  if (customAmountAppliedOrExcessDecision === 'ADVANCE' || customAmountAppliedOrExcessDecision === 'RETURN') {
    excessDecision = customAmountAppliedOrExcessDecision;
  } else {
    customAmountAppliedInput = customAmountAppliedOrExcessDecision;
  }

  // Strict validation of cash inputs (whole integer NPR only)
  if (!isValidIntegerCashInput(netPayableInput)) {
    throw new Error(`Invalid Net Payable input: "${String(netPayableInput)}". Cash amounts must be whole integer Nepalese Rupees without decimals, commas, spaces, or non-numeric characters.`);
  }
  if (!isValidIntegerCashInput(cashTenderedInput)) {
    throw new Error(`Invalid Cash Tendered input: "${String(cashTenderedInput)}". Cash amounts must be whole integer Nepalese Rupees without decimals, commas, spaces, or non-numeric characters.`);
  }
  if (customAmountAppliedInput !== undefined && customAmountAppliedInput !== null && customAmountAppliedInput !== '') {
    if (!isValidIntegerCashInput(customAmountAppliedInput)) {
      throw new Error(`Invalid Amount Applied input: "${String(customAmountAppliedInput)}". Amount applied must be a whole integer.`);
    }
  }
  if (existingAdvanceInput !== undefined && existingAdvanceInput !== null && existingAdvanceInput !== '') {
    if (!isValidIntegerCashInput(existingAdvanceInput)) {
      throw new Error(`Invalid Advance Amount input: "${String(existingAdvanceInput)}". Advance amounts must be whole integer Nepalese Rupees.`);
    }
  }

  const netPayable = parseIntegerAmount(netPayableInput);
  const cashTendered = parseIntegerAmount(cashTenderedInput);
  const requestedAdvance = parseIntegerAmount(existingAdvanceInput || 0);

  // Existing advance consumed cannot exceed netPayable
  const existingAdvanceConsumed = Math.min(requestedAdvance, netPayable);
  const netPayableAfterAdvance = Math.max(0, netPayable - existingAdvanceConsumed);

  const excessAmount = Math.max(0, cashTendered - netPayableAfterAdvance);
  const isExcess = cashTendered > netPayableAfterAdvance;
  const isExact = (cashTendered + existingAdvanceConsumed) === netPayable && netPayable > 0;
  const isPartial = (cashTendered + existingAdvanceConsumed) > 0 && (cashTendered + existingAdvanceConsumed) < netPayable;
  const isZero = cashTendered === 0 && existingAdvanceConsumed === 0;

  let cashAppliedToDues: number;
  let changeReturned: number;

  if (isExcess) {
    // Crucial Accounting Rule: Amount applied to existing dues CANNOT exceed Net Payable.
    cashAppliedToDues = netPayableAfterAdvance;
    if (excessDecision === 'ADVANCE') {
      changeReturned = 0;
    } else {
      changeReturned = excessAmount;
    }
  } else {
    if (customAmountAppliedInput !== undefined && customAmountAppliedInput !== null && customAmountAppliedInput !== '') {
      const customApplied = parseIntegerAmount(customAmountAppliedInput);
      // Total applied cannot exceed cashTendered + existingAdvanceConsumed or netPayable
      const targetCashApplied = Math.max(0, customApplied - existingAdvanceConsumed);
      cashAppliedToDues = Math.min(targetCashApplied, cashTendered, netPayableAfterAdvance);
    } else {
      cashAppliedToDues = Math.min(cashTendered, netPayableAfterAdvance);
    }
    changeReturned = Math.max(0, cashTendered - cashAppliedToDues);
  }

  const amountApplied = Math.min(netPayable, existingAdvanceConsumed + cashAppliedToDues);
  const remainingOutstanding = Math.max(0, netPayable - amountApplied);
  const advanceCreated = isExcess && excessDecision === 'ADVANCE' ? excessAmount : 0;

  return {
    netPayable,
    cashTendered,
    cashCollection: cashTendered,
    existingAdvanceConsumed,
    amountApplied,
    remainingOutstanding,
    excessAmount,
    changeReturned,
    advanceCreated,
    excessDecision,
    isExcess,
    isExact,
    isPartial,
    isZero
  };
};

export interface CashPaymentExecutionParams {
  idempotencyKey?: string;
  paymentGroupId?: string;
  receiptNo: string;
  student: {
    id: string;
    studentId?: string;
    fullName?: string;
    name: string;
    class: string;
    rollNumber?: string;
    roll?: string;
    fatherName?: string;
    guardianName?: string;
    guardianPhone?: string;
    monthlyFee?: number;
    transportFee?: number;
    computerFee?: number;
    academyFee?: number;
    fees?: any[];
    [key: string]: any;
  };
  cashTendered?: number | string;
  cashCollection?: number | string; // alias
  amountApplied?: number | string;
  changeReturned?: number;
  netPayable: number;
  baseAmount: number;
  additionalCharges: Array<{ id?: string; purpose: string; amount: number | string }>;
  discounts: Array<{ id?: string; purpose: string; amount: number | string }>;
  paymentCategory: string;
  customNumberOfMonths?: number | string;
  selectedMonth?: string;
  remarks?: string;
  operatorName: string;
  operatorUid: string;
  handwrittenLedgerNo?: string;
  isHandwrittenMode?: boolean;
  handwrittenReceiptSerial?: string;
  handwrittenSignVerified?: boolean;
  prefilledBillData?: {
    id: string;
    billId: string;
    amount: number;
    totalAmount?: number;
    paidAmount?: number;
    dueAmount?: number;
    billingPeriod?: string;
    coveredMonths?: string[];
    itemizedCharges?: any[];
    academicYear?: string;
  } | null;
  academicYear?: string;
  applyExistingAdvance?: boolean;
  existingAdvanceToConsume?: number | string;
  excessDecision?: 'ADVANCE' | 'RETURN' | null;
  adminRemarks?: string;
  primaryApprovalRequestId?: string;
  primaryApprovalToken?: string;
  primaryApprovalExtra?: Record<string, unknown>;
  businessDateBS?: string;
  dateBS?: string;
  customDb?: any;
}

function canonicalizeBSDateToYMD(rawDate: string): string {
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

function isClosingSnapLocked(snap: any): boolean {
  if (!snap || typeof snap.exists !== 'function' || !snap.exists()) return false;
  const data = snap.data() || {};
  const status = String(data.status || '').trim().toUpperCase();
  return status === 'CLOSED' || status === 'LOCKED' || data.isLocked === true;
}

async function computeSha256HexClient(input: string): Promise<string> {
  const buf = new TextEncoder().encode(input);
  const hashBuf = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(hashBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Atomic Firestore Transaction for Physical Cash Fee Payment.
 * Enforces:
 * - Physical Cash ONLY (digits-only integer NPR arithmetic).
 * - Multi-advance consumption with per-advance tracking (`consumedAdvances[]`).
 * - Distinct tracking of cashTendered, amountApplied, changeReturned, advanceCreated, existingAdvanceConsumed.
 * - Year-scoped studentFees doc IDs (BUG-FEE-002) & Daily Cash Closing lock verification.
 * - Immutable server-side audit logging via /api/audit/log (BUG-FEE-001).
 */
export async function executeCashFeePayment(params: CashPaymentExecutionParams) {
  const rawCash = params.cashTendered !== undefined ? params.cashTendered : params.cashCollection;

  // Strict Fail-Closed Validation of all cash parameters before any financial processing or Firestore writes
  if (!isValidIntegerCashInput(rawCash)) {
    throw new Error(`Invalid Cash Tendered: "${String(rawCash)}". Cash amounts must be whole integer Nepalese Rupees without decimals, commas, spaces, or non-numeric characters.`);
  }
  if (!isValidIntegerCashInput(params.netPayable)) {
    throw new Error(`Invalid Net Payable: "${String(params.netPayable)}". Net payable must be a valid whole integer amount in Nepalese Rupees.`);
  }
  if (params.amountApplied !== undefined && params.amountApplied !== null && params.amountApplied !== '') {
    if (!isValidIntegerCashInput(params.amountApplied)) {
      throw new Error(`Invalid Amount Applied: "${String(params.amountApplied)}". Amount applied must be a valid whole integer amount in Nepalese Rupees.`);
    }
  }
  if (params.existingAdvanceToConsume !== undefined && params.existingAdvanceToConsume !== null && params.existingAdvanceToConsume !== '') {
    if (!isValidIntegerCashInput(params.existingAdvanceToConsume)) {
      throw new Error(`Invalid Existing Advance Amount: "${String(params.existingAdvanceToConsume)}". Must be a whole integer NPR amount.`);
    }
  }

  const cashTendered = parseIntegerAmount(rawCash);
  const netPayable = parseIntegerAmount(params.netPayable);
  const requestedExistingAdvance = params.applyExistingAdvance
    ? parseIntegerAmount(params.existingAdvanceToConsume ?? params.student?.advanceBalance ?? 0)
    : parseIntegerAmount(params.existingAdvanceToConsume ?? 0);

  if (cashTendered <= 0 && requestedExistingAdvance <= 0) {
    throw new Error('Cash Tendered (or Existing Advance Applied) must be a positive whole integer greater than 0.');
  }

  const now = new Date();
  const todayBsDate = formatBSDate(now);
  const todayBsDateYMD = formatBSDateYMD(now);
  const requestedDateRaw = String(params.businessDateBS || params.dateBS || '').trim();
  const bsDate = requestedDateRaw || todayBsDate;
  const bsDateYMD = requestedDateRaw ? (canonicalizeBSDateToYMD(requestedDateRaw) || requestedDateRaw) : todayBsDateYMD;
  const bsYear = getBSYearMonthDate(now).year;
  const cleanYear = String(params.academicYear || params.prefilledBillData?.academicYear || bsYear).replace(/\D/g, '') || String(bsYear);
  const operatorName = params.operatorName || 'Admin Fee Desk';
  const operatorUid = params.operatorUid || auth.currentUser?.uid || 'system';

  const cleanReceipt = canonicalizeReceiptNo(params.receiptNo);
  if (!cleanReceipt) {
    throw new Error('A valid Receipt Number is required for cash payment execution.');
  }

  // Browser Runtime: Delegate EXCLUSIVELY to server-authoritative /api/fees/payments/execute-cash endpoint
  // Fail closed if unauthenticated so a browser runtime can never fall through to Client-SDK writes.
  if (typeof window !== 'undefined' && !params.customDb) {
    if (!auth.currentUser || typeof fetch !== 'function') {
      throw new Error('AUTH_REQUIRED: Authenticated administrator session is required to execute cash fee payment via server.');
    }
    const idToken = await auth.currentUser.getIdToken();
    const { customDb: _omitDb, student: rawStudentParam, ...restParams } = params;
    const { fees: _omitClientFees, ...sanitizedStudent } = (rawStudentParam || {}) as any;
    const res = await fetch('/api/fees/payments/execute-cash', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({
        ...restParams,
        student: sanitizedStudent
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.result) {
      const codePrefix = data?.code ? `${data.code}: ` : '';
      throw new Error(`${codePrefix}${data?.error || `Cash payment execution failed (HTTP ${res.status})`}`);
    }
    const serverRes = data.result;
    const studentIdForNotify = params.student?.id;
    if (studentIdForNotify) {
      notifyStudentFeeEvent({
        studentUid: studentIdForNotify,
        eventType: 'PAYMENT_RECEIPT',
        referenceNo: serverRes.receiptNo,
        amount: serverRes.breakdown.amountApplied,
        academicYear: cleanYear
      }).catch(() => {});
      if (serverRes.breakdown.advanceCreated > 0) {
        notifyStudentFeeEvent({
          studentUid: studentIdForNotify,
          eventType: 'ADVANCE_CREDITED',
          referenceNo: `${serverRes.receiptNo}_ADV`,
          amount: serverRes.breakdown.advanceCreated,
          academicYear: cleanYear
        }).catch(() => {});
      }
    }
    return serverRes;
  }

  const txId = `TXN_${cleanReceipt}`;
  const paymentGroupId = params.paymentGroupId || `PAY_${cleanReceipt}`;
  const firestoreDb = params.customDb || db;
  const txDocRef = doc(firestoreDb, 'transactions', txId);
  const receiptLockRef = doc(firestoreDb, 'payment_receipt_locks', cleanReceipt);
  const cashLedgerDocRef = doc(firestoreDb, 'cash_ledger', `LEDGER_${cleanReceipt}`);
  const dailyCloseRef = doc(firestoreDb, 'daily_cash_closings', bsDateYMD || bsDate);
  const legacyDailyCloseRef = bsDateYMD && bsDateYMD !== bsDate ? doc(firestoreDb, 'daily_cash_closings', bsDate) : null;
  const approvalReqRef = params.primaryApprovalRequestId
    ? doc(firestoreDb, 'fee_approval_requests', params.primaryApprovalRequestId.trim())
    : null;
  const precomputedApprovalTokenHash = params.primaryApprovalToken
    ? await computeSha256HexClient(params.primaryApprovalToken.trim())
    : '';

  // Security & Authority: Fail closed if authoritative actor cannot be resolved from Firestore
  const authoritativeActor = await getAuthoritativeActor();

  // Pre-discover active student advances for multi-advance FIFO consumption (BUG-FEE-007)
  const studentId = params.student.id;
  const activeAdvanceRefs: Array<{ id: string; ref: any; createdAtMs: number }> = [];
  if (requestedExistingAdvance > 0) {
    try {
      const advQ = query(
        collection(firestoreDb, 'student_advances'),
        where('studentId', '==', studentId),
        where('status', '==', 'ACTIVE')
      );
      const advSnap = await getDocs(advQ);
      advSnap.forEach((d) => {
        const data = d.data() as any;
        const rem = parseIntegerAmount(data.remainingCredit ?? data.amount ?? 0);
        if (rem > 0) {
          const tsMs = data.createdAt?.seconds ? data.createdAt.seconds * 1000 : new Date(data.dateBS || 0).getTime() || 0;
          activeAdvanceRefs.push({ id: d.id, ref: d.ref, createdAtMs: tsMs });
        }
      });
      activeAdvanceRefs.sort((a, b) => a.createdAtMs - b.createdAtMs);
    } catch (advErr) {
      console.warn('Could not pre-query active student advances:', advErr);
    }
  }

  let postCommitAuditPayload: Parameters<typeof recordLedgerAuditLog>[0] | null = null;

  // Run atomic transaction
  const txResult = await runTransaction(firestoreDb, async (transaction) => {
    // 1. Idempotency, Concurrency Mutex & Daily Cash Closing Lock Check
    const existingTxSnap = await transaction.get(txDocRef);
    const existingLockSnap = await transaction.get(receiptLockRef);
    const dailyCloseSnap = await transaction.get(dailyCloseRef);
    const legacyDailyCloseSnap = legacyDailyCloseRef ? await transaction.get(legacyDailyCloseRef) : null;
    const approvalReqSnap = approvalReqRef ? await transaction.get(approvalReqRef) : null;
    if (existingTxSnap.exists() || existingLockSnap.exists()) {
      throw new Error(`Duplicate transaction detected for Receipt ${params.receiptNo}. Operation cancelled.`);
    }

    // 2. Fetch student, remit bill, and active advances INSIDE transaction (ALL READS FIRST)
    const studentDocRef = doc(firestoreDb, 'users', studentId);
    const studentSnap = await transaction.get(studentDocRef);
    const studentData = studentSnap.exists() ? studentSnap.data() : {};

    const billDocRef = (params.prefilledBillData && params.prefilledBillData.id) ? doc(firestoreDb, 'remitBills', params.prefilledBillData.id) : null;
    const billDocSnap = billDocRef ? await transaction.get(billDocRef) : null;
    const liveBillData = billDocSnap && billDocSnap.exists() ? billDocSnap.data() : null;

    const liveAdvances: Array<{ id: string; ref: any; data: any; remainingCredit: number }> = [];
    let totalLiveAdvanceAvailable = 0;
    for (const adv of activeAdvanceRefs) {
      const aSnap = await transaction.get(adv.ref);
      if (aSnap.exists()) {
        const aData = aSnap.data() as any;
        const rem = parseIntegerAmount(aData.remainingCredit ?? aData.amount ?? 0);
        if (aData.status === 'ACTIVE' && rem > 0) {
          liveAdvances.push({ id: adv.id, ref: adv.ref, data: aData, remainingCredit: rem });
          totalLiveAdvanceAvailable += rem;
        }
      }
    }

    // Determine exact existing advance to consume (cannot exceed live available or netPayable)
    const effectiveAdvanceToConsume = Math.min(requestedExistingAdvance, totalLiveAdvanceAvailable, netPayable);

    const breakdown = calculatePaymentBreakdown(
      netPayable,
      cashTendered,
      params.amountApplied,
      params.excessDecision,
      effectiveAdvanceToConsume
    );

    if (breakdown.isExcess && !params.excessDecision) {
      throw new Error('Cash tendered exceeds Net Payable. Please select an overpayment decision (Return as Change or Credit as Advance) before confirming payment.');
    }

    const isDayClosed = isClosingSnapLocked(dailyCloseSnap) || isClosingSnapLocked(legacyDailyCloseSnap);
    let shouldConsumeApprovalReqInTx = false;
    if (isDayClosed) {
      if (!params.primaryApprovalToken || !params.primaryApprovalRequestId || !approvalReqSnap || !approvalReqSnap.exists()) {
        throw new Error(`DAILY_CASH_CLOSED: The cash register for ${bsDateYMD || bsDate} (${bsDate}) is already CLOSED/LOCKED. A verified single-use Primary Admin approval token and requestId are required before recording additional cash transactions for this date.`);
      }
      const reqData = approvalReqSnap.data() as Record<string, any>;
      const reqStatus = String(reqData.status || '').trim().toUpperCase();
      if (reqStatus === 'CONSUMED' || reqStatus === 'EXECUTED' || reqData.consumedAtMs || reqData.consumedAtIso) {
        throw new Error('ALREADY_CONSUMED: Primary Admin approval token has already been consumed (single-use enforcement).');
      }
      if (reqStatus !== 'APPROVED') {
        throw new Error(`NOT_APPROVED: Primary Admin approval request is not in APPROVED state (current: ${reqStatus}).`);
      }
      const expiresAtMs = Number(reqData.tokenExpiresAtMs || 0);
      if (!expiresAtMs || Date.now() > expiresAtMs) {
        throw new Error('EXPIRED: Primary Admin approval token has expired.');
      }
      if (!reqData.tokenHash || reqData.tokenHash !== precomputedApprovalTokenHash) {
        throw new Error('TOKEN_MISMATCH: Invalid or forged Primary Admin approval token.');
      }

      // Full 5-tuple binding: operationType, studentId, amount, targetId, and canonical SHA-256 payloadHash
      const reqOperationType = String(reqData.operationType || '').trim().toUpperCase();
      const allowedClosedDayOps = new Set([
        'DAILY_CASH_REOPEN_OVERRIDE',
        'POST_CLOSING_PAYMENT',
        'BACKDATED_MUTATION'
      ]);
      if (!allowedClosedDayOps.has(reqOperationType)) {
        throw new Error(`OPERATION_MISMATCH: Primary Admin approval token is bound to operationType "${reqData.operationType}", which cannot authorize a closed-day cash payment.`);
      }

      if (String(reqData.studentId || '').trim() !== String(studentId || '').trim()) {
        throw new Error('STUDENT_MISMATCH: Primary Admin approval token is bound to a different student.');
      }

      const approvedAmount = Math.round(Number(reqData.amount || 0));
      if (approvedAmount !== breakdown.amountApplied && approvedAmount !== cashTendered) {
        throw new Error(`AMOUNT_MISMATCH: Primary Admin approval token amount (NPR ${approvedAmount}) does not match payment amount (NPR ${breakdown.amountApplied}).`);
      }

      const reqTargetId = String(reqData.targetId || '').trim();
      const validTargets = new Set(
        [
          cleanReceipt,
          String(params.receiptNo || '').trim(),
          String(params.prefilledBillData?.id || '').trim(),
          bsDateYMD,
          bsDate
        ].filter(Boolean)
      );
      if (reqTargetId && !validTargets.has(reqTargetId)) {
        throw new Error(`TARGET_MISMATCH: Primary Admin approval token targetId ("${reqTargetId}") does not match receipt/bill/date.`);
      }

      const expectedHashWithCallerExtra = computeApprovalPayloadHash({
        operationType: reqOperationType,
        studentId: String(studentId),
        amount: approvedAmount,
        targetId: reqTargetId,
        extra: params.primaryApprovalExtra ?? (reqData.extra && typeof reqData.extra === 'object' ? reqData.extra : {})
      });
      const canonicalRecordHash = computeApprovalPayloadHash({
        operationType: reqOperationType,
        studentId: String(reqData.studentId || ''),
        amount: approvedAmount,
        targetId: reqTargetId,
        extra: reqData.extra && typeof reqData.extra === 'object' ? reqData.extra : {}
      });
      if (!reqData.payloadHash || reqData.payloadHash !== canonicalRecordHash || reqData.payloadHash !== expectedHashWithCallerExtra) {
        throw new Error('PAYLOAD_TAMPERED: Approval token payloadHash mismatch. Payment parameters were modified after Primary Admin approval.');
      }

      shouldConsumeApprovalReqInTx = true;
    }

    // Consume individual active advances in FIFO order (BUG-FEE-007 per-advance tracking)
    const consumedAdvances: ConsumedAdvanceAllocation[] = [];
    let advanceStillNeeded = breakdown.existingAdvanceConsumed;
    for (const adv of liveAdvances) {
      if (advanceStillNeeded <= 0) break;
      const take = Math.min(adv.remainingCredit, advanceStillNeeded);
      if (take <= 0) continue;
      const newRem = adv.remainingCredit - take;
      consumedAdvances.push({
        advanceId: adv.id,
        receiptNo: adv.data.receiptNo || '',
        amount: take,
        previousRemaining: adv.remainingCredit,
        newRemaining: newRem
      });
      advanceStillNeeded -= take;
    }

    // 3. Waterfall allocation
    let remainingToApply = Math.min(breakdown.amountApplied, netPayable);
    const allocations: FeeAllocationItem[] = [];

    // Use student's existing fees or construct monthly fees
    const rawFees = Array.isArray(studentData.fees) ? studentData.fees : (params.student.fees || []);
    
    // Sort raw fees by oldest month index
    const sortedFees = [...rawFees].sort((a: any, b: any) => {
      const idxA = NEPALI_MONTHS.indexOf(a.month);
      const idxB = NEPALI_MONTHS.indexOf(b.month);
      if (idxA === -1) return -1;
      if (idxB === -1) return 1;
      return idxA - idxB;
    });

    let dueFeesToAllocate: any[] = [];

    if (params.prefilledBillData && params.prefilledBillData.itemizedCharges?.length) {
      // Prioritize Remit Bill charges
      let billMonths: string[] = params.prefilledBillData.coveredMonths || [];
      if (!billMonths.length && params.prefilledBillData.billingPeriod) {
        billMonths = parseMonthsFromBillingPeriod(params.prefilledBillData.billingPeriod);
      }
      if (!billMonths.length) {
        billMonths = ['Baisakh', 'Jestha', 'Asar'];
      }

      params.prefilledBillData.itemizedCharges.forEach((item: any) => {
        const itemName = item.name || item.title || item.itemName || 'Fee';
        const isBackDues = itemName.includes('Arrears') || itemName.includes('Outstanding') || itemName.includes('Back Dues');
        const fType = normalizeFeeType(itemName);
        const itemAmount = item.amount ?? item.total ?? item.rate ?? 0;
        const monthlyRate = item.rate || (billMonths.length ? Math.round(Number(itemAmount) / billMonths.length) : Number(itemAmount));

        if (isBackDues) {
          const olderFees = rawFees.filter((f: any) => (f.status === 'due' || f.status === 'partial') && !billMonths.includes(f.month));
          if (olderFees.length > 0) {
            dueFeesToAllocate.push(...olderFees);
          } else {
            dueFeesToAllocate.push({
              id: `${studentId}_BackDues_${Date.now()}`,
              month: 'Previous Dues',
              type: 'Previous Arrears / Back Dues',
              totalFee: Number(item.total),
              dueAmount: Number(item.total),
              paidAmount: 0,
              status: 'due'
            });
          }
        } else {
          billMonths.forEach((mName) => {
            const existing = rawFees.find((f: any) => 
              normalizeNepaliMonth(f.month) === normalizeNepaliMonth(mName) && 
              normalizeFeeType(f.type) === fType
            );
            if (existing) {
              dueFeesToAllocate.push(existing);
            } else {
              // BUG-FEE-002 FIX: Always scope monthly studentFees doc IDs by academicYear
              dueFeesToAllocate.push({
                id: `${studentId}_${cleanYear}_${mName.replace(/\s+/g, '')}_${fType.replace(/\s+/g, '')}`,
                month: mName,
                academicYear: cleanYear,
                type: fType,
                totalFee: Math.round(monthlyRate),
                dueAmount: Math.round(monthlyRate),
                paidAmount: 0,
                status: 'due',
                remitBillId: params.prefilledBillData?.id
              });
            }
          });
        }
      });
    } else {
      dueFeesToAllocate = sortedFees.filter((f: any) => f.status === 'due' || f.status === 'partial');
      
      // BUG-FEE-003 FIX: Never invent a hardcoded 1000 fallback tuition rate
      if (dueFeesToAllocate.length === 0) {
        const tuitionRate = parseIntegerAmount(params.student.monthlyFee || params.baseAmount || 0);
        const transportRate = parseIntegerAmount(params.student.transportFee || 0);
        const targetMonths = params.selectedMonth ? [params.selectedMonth] : ['Baisakh'];
        
        targetMonths.forEach(mName => {
          if (tuitionRate > 0) {
            dueFeesToAllocate.push({
              id: `${studentId}_${cleanYear}_${mName.replace(/\s+/g, '')}_TuitionFee`,
              month: mName,
              academicYear: cleanYear,
              type: 'Tuition Fee',
              totalFee: tuitionRate,
              dueAmount: tuitionRate,
              paidAmount: 0,
              status: 'due'
            });
          }
          if (transportRate > 0) {
            dueFeesToAllocate.push({
              id: `${studentId}_${cleanYear}_${mName.replace(/\s+/g, '')}_TransportationFee`,
              month: mName,
              academicYear: cleanYear,
              type: 'Transportation Fee',
              totalFee: transportRate,
              dueAmount: transportRate,
              paidAmount: 0,
              status: 'due'
            });
          }
        });
      }
    }

    const permanentStudentId = studentData.permanentStudentId || studentData.studentId || params.student.permanentStudentId || params.student.studentId || null;

    for (const fee of dueFeesToAllocate) {
      if (remainingToApply <= 0) break;
      const feeDue = parseIntegerAmount(fee.dueAmount !== undefined ? fee.dueAmount : fee.totalFee);
      if (feeDue <= 0) continue;

      const allocated = Math.min(feeDue, remainingToApply);
      remainingToApply -= allocated;

      const feeYear = String(fee.academicYear || cleanYear).replace(/\D/g, '') || cleanYear;
      const feeDocId = fee.id || `${studentId}_${feeYear}_${(fee.month || 'Current').replace(/\s+/g, '')}_${(fee.type || 'TuitionFee').replace(/\s+/g, '')}`;
      const feeRef = doc(firestoreDb, 'studentFees', feeDocId);

      const newPaid = parseIntegerAmount(fee.paidAmount || 0) + allocated;
      const newDue = Math.max(0, feeDue - allocated);
      const newStatus = newDue === 0 ? 'paid' : 'partial';

      allocations.push({
        feeId: feeDocId,
        month: fee.month || 'Current',
        type: fee.type || 'Tuition Fee',
        allocatedAmount: allocated,
        amount: allocated,
        previousDue: feeDue,
        remainingDue: newDue,
        status: newStatus
      });

      transaction.set(feeRef, {
        studentId: studentId,
        permanentStudentId: permanentStudentId,
        academicYear: feeYear,
        studentName: params.student.fullName || params.student.name,
        month: fee.month || 'Current',
        type: fee.type || 'Tuition Fee',
        totalFee: parseIntegerAmount(fee.totalFee || feeDue),
        paidAmount: newPaid,
        dueAmount: newDue,
        status: newStatus,
        transactionId: txId,
        receiptNo: params.receiptNo,
        remitBillId: params.prefilledBillData?.id || fee.remitBillId || null,
        ledgerPageNo: params.handwrittenLedgerNo || studentData.physicalFolioPageNo || 'MAIN-LEDGER',
        isHandwrittenMode: !!params.isHandwrittenMode,
        handwrittenReceiptSerial: params.handwrittenReceiptSerial || '',
        handwrittenSignVerified: !!params.handwrittenSignVerified,
        paidAt: now.toISOString(),
        updatedAt: serverTimestamp()
      }, { merge: true });
    }

    // If prefilled remit bill exists, update its status
    if (billDocRef && liveBillData) {
      const totalBillAmount = parseIntegerAmount(liveBillData.totalAmount || liveBillData.amount || params.prefilledBillData?.totalAmount || params.prefilledBillData?.amount);
      const previousPaid = parseIntegerAmount(liveBillData.paidAmount || 0);
      const newBillPaid = Math.min(totalBillAmount, previousPaid + breakdown.amountApplied);
      const newBillDue = Math.max(0, totalBillAmount - newBillPaid);
      const isFullyPaid = newBillDue === 0;

      transaction.update(billDocRef, {
        status: isFullyPaid ? 'paid' : (newBillPaid > 0 ? 'partial' : 'pending'),
        paidAmount: newBillPaid,
        dueAmount: newBillDue,
        transactionId: txId,
        paidAt: bsDate,
        updatedAt: serverTimestamp()
      });
    }

    // 4. Write Consumed Advance Updates & Handle New Advance or Excess Return
    const currentAdv = parseIntegerAmount(studentData.advanceBalance || 0);
    let advanceDelta = -breakdown.existingAdvanceConsumed;

    for (const ca of consumedAdvances) {
      const advItem = liveAdvances.find((a) => a.id === ca.advanceId);
      if (advItem) {
        transaction.update(advItem.ref, {
          remainingCredit: ca.newRemaining,
          status: ca.newRemaining === 0 ? 'CONSUMED' : 'ACTIVE',
          lastConsumedAt: serverTimestamp(),
          lastConsumedByTransactionId: txId,
          updatedAt: serverTimestamp()
        });
      }
    }

    let advanceDocId: string | null = null;
    let refundDocId: string | null = null;
    const approverName = operatorName;
    const approverRemarks = params.adminRemarks || '';

    if (breakdown.isExcess) {
      if (params.excessDecision === 'ADVANCE') {
        const advRef = doc(firestoreDb, 'student_advances', `ADV_${cleanReceipt}`);
        advanceDocId = advRef.id;
        advanceDelta += breakdown.excessAmount;

        transaction.set(advRef, {
          studentId: studentId,
          permanentStudentId: permanentStudentId,
          studentName: params.student.fullName || params.student.name,
          class: params.student.class,
          rollNumber: params.student.rollNumber || params.student.roll || '-',
          academicYear: cleanYear,
          amount: breakdown.excessAmount,
          remainingCredit: breakdown.excessAmount,
          sourceTransactionId: txId,
          paymentGroupId: paymentGroupId,
          receiptNo: params.receiptNo,
          status: 'ACTIVE',
          approvedByName: approverName,
          adminRemarks: approverRemarks || 'Excess cash payment credited to advance ledger',
          dateBS: bsDate,
          physicalPostingStatus: 'Pending',
          createdAt: serverTimestamp()
        });
      } else if (params.excessDecision === 'RETURN') {
        const refDoc = doc(firestoreDb, 'refund_records', `REF_${cleanReceipt}`);
        refundDocId = refDoc.id;

        transaction.set(refDoc, {
          studentId: studentId,
          permanentStudentId: permanentStudentId,
          studentName: params.student.fullName || params.student.name,
          class: params.student.class,
          academicYear: cleanYear,
          amount: breakdown.excessAmount,
          sourceTransactionId: txId,
          receiptNo: params.receiptNo,
          type: 'EXCESS_CASH_RETURN',
          status: 'RETURNED_TO_GUARDIAN',
          approvedBy: approverName,
          reason: approverRemarks || 'Excess cash returned to guardian at counter',
          dateBS: bsDate,
          physicalPostingStatus: 'Pending',
          timestamp: serverTimestamp()
        });

        // Add expense entry in cash_ledger for physical cash returned
        const refundLedgerRef = doc(firestoreDb, 'cash_ledger', `LEDGER_REF_${cleanReceipt}`);
        transaction.set(refundLedgerRef, {
          type: 'Expense',
          date: bsDate,
          academicYear: cleanYear,
          amount: breakdown.excessAmount,
          category: 'Excess Return to Guardian',
          remarks: `Excess Cash Returned for Receipt #${params.receiptNo} (${params.student.fullName || params.student.name}) | Approved by: ${approverName}`,
          recordedBy: operatorName,
          operatorUid: operatorUid,
          transactionId: txId,
          paymentGroupId: paymentGroupId,
          receiptNo: params.receiptNo,
          physicalPostingStatus: 'Pending',
          timestamp: serverTimestamp()
        });
      }
    }

    if (advanceDelta !== 0) {
      transaction.set(studentDocRef, {
        advanceBalance: Math.max(0, currentAdv + advanceDelta),
        updatedAt: serverTimestamp()
      }, { merge: true });
    }

    if (shouldConsumeApprovalReqInTx && approvalReqRef) {
      const consumedNowMs = Date.now();
      transaction.update(approvalReqRef, {
        status: 'CONSUMED',
        consumedAtMs: consumedNowMs,
        consumedAtIso: new Date(consumedNowMs).toISOString(),
        consumedByUid: operatorUid,
        consumedByName: operatorName,
        consumedByTransactionId: txId
      });
    }

    // Set deterministic receipt lock
    transaction.set(receiptLockRef, {
      receiptNo: params.receiptNo,
      cleanReceipt: cleanReceipt,
      transactionId: txId,
      studentId: studentId,
      studentName: params.student.fullName || params.student.name,
      amount: breakdown.amountApplied,
      cashTendered: cashTendered,
      createdAt: serverTimestamp()
    });

    // 5. Create immutable Transaction Record
    const baseRemarks = params.remarks?.trim() || `Cash Fee Settlement for ${params.student.name}`;
    const fullRemarks = baseRemarks.includes('Collected by:')
      ? baseRemarks
      : `${baseRemarks} | Collected by: ${operatorName}`;

    transaction.set(txDocRef, {
      id: txId,
      paymentGroupId: paymentGroupId,
      sourceTransactionId: txId,
      transactionType: 'FEE_PAYMENT',
      academicYear: cleanYear,
      date: bsDate,
      dateBS: bsDate,
      receipt: params.receiptNo,
      receiptNo: params.receiptNo,
      studentId: studentId,
      permanentStudentId: permanentStudentId,
      studentName: params.student.fullName || params.student.name,
      class: params.student.class,
      rollNo: params.student.rollNumber || params.student.roll || '-',
      // Distinct Cash & Advance Breakdown (Integer NPR)
      amount: breakdown.amountApplied,
      cashTendered: cashTendered,
      cashReceived: cashTendered,
      changeReturned: breakdown.changeReturned,
      existingAdvanceConsumed: breakdown.existingAdvanceConsumed,
      advanceConsumed: breakdown.existingAdvanceConsumed,
      consumedAdvances: consumedAdvances,
      // Clear breakdown metrics
      netPayable: netPayable,
      amountApplied: breakdown.amountApplied,
      remainingOutstanding: breakdown.remainingOutstanding,
      excessAmount: breakdown.excessAmount,
      excessDecision: params.excessDecision || null,
      advanceCreated: breakdown.advanceCreated,
      excessReturned: params.excessDecision === 'RETURN' ? breakdown.excessAmount : 0,
      advanceDocId: advanceDocId,
      refundDocId: refundDocId,
      // Metadata & items
      paymentCategory: params.paymentCategory,
      customNumberOfMonths: params.paymentCategory === 'custom' ? parseIntegerAmount(params.customNumberOfMonths || 1) : null,
      selectedMonth: params.selectedMonth || null,
      baseTuition: parseIntegerAmount(params.baseAmount),
      additionalCharges: params.additionalCharges.map(ch => ({ purpose: ch.purpose, amount: parseIntegerAmount(ch.amount) })),
      discounts: params.discounts.map(dc => ({ purpose: dc.purpose, amount: parseIntegerAmount(dc.amount) })),
      method: 'Cash',
      collectedBy: operatorName,
      createdBy: operatorName,
      creatorUid: operatorUid,
      status: 'SUCCESS',
      allocations: allocations,
      remarks: fullRemarks,
      ledgerPageNo: params.handwrittenLedgerNo || studentData.physicalFolioPageNo || '',
      physicalRegisterNo: studentData.physicalRegisterNo || null,
      physicalFolioPageNo: studentData.physicalFolioPageNo || null,
      physicalPostingStatus: 'Pending',
      isHandwrittenMode: !!params.isHandwrittenMode,
      handwrittenReceiptSerial: params.handwrittenReceiptSerial || '',
      handwrittenSignVerified: !!params.handwrittenSignVerified,
      remitBillId: params.prefilledBillData?.id || null,
      createdAtIso: now.toISOString(),
      timestamp: serverTimestamp()
    });

    // 6. Record Cash Inflow in Cash Ledger (only if physical cash was tendered > 0)
    if (cashTendered > 0) {
      transaction.set(cashLedgerDocRef, {
        type: 'Income',
        date: bsDate,
        academicYear: cleanYear,
        amount: cashTendered,
        category: 'Fee Collection',
        status: 'ACTIVE',
        transactionId: txId,
        sourceTransactionId: txId,
        paymentGroupId: paymentGroupId,
        relatedTransactionId: params.receiptNo,
        receiptNo: params.receiptNo,
        studentId: studentId,
        permanentStudentId: permanentStudentId,
        physicalPostingStatus: 'Pending',
        remarks: `Receipt #${params.receiptNo} for ${params.student.fullName || params.student.name} (Class ${params.student.class}) • Tendered: NRs. ${cashTendered.toLocaleString()} • Applied: NRs. ${breakdown.amountApplied.toLocaleString()}${breakdown.existingAdvanceConsumed > 0 ? ` • Advance Used: NRs. ${breakdown.existingAdvanceConsumed.toLocaleString()}` : ''}${params.excessDecision === 'ADVANCE' ? ` • Advance Created: NRs. ${breakdown.excessAmount.toLocaleString()}` : (params.excessDecision === 'RETURN' ? ` • Change Returned: NRs. ${breakdown.excessAmount.toLocaleString()}` : '')}`,
        collectedBy: operatorName,
        recordedBy: operatorName,
        operatorUid: operatorUid,
        timestamp: serverTimestamp()
      });
    }

    // 7. Prepare Immutable Server-Side Audit Log (BUG-FEE-001 FIX)
    const opId = params.paymentGroupId || `OP_PAY_${txId}`;
    postCommitAuditPayload = {
      operationId: opId,
      category: 'financial',
      action: 'FEE_PAYMENT',
      actionType: 'PAYMENT_ENTRY',
      targetType: 'transaction',
      targetId: txId,
      transactionId: txId,
      receipt: params.receiptNo,
      studentId: studentId,
      studentName: params.student.fullName || params.student.name,
      studentClass: params.student.class,
      beforeState: {
        studentId,
        advanceBalance: currentAdv,
        netPayable
      },
      afterState: {
        transactionId: txId,
        receiptNo: params.receiptNo,
        academicYear: cleanYear,
        cashTendered,
        existingAdvanceConsumed: breakdown.existingAdvanceConsumed,
        amountApplied: breakdown.amountApplied,
        changeReturned: breakdown.changeReturned,
        advanceCreated: breakdown.advanceCreated,
        remainingOutstanding: breakdown.remainingOutstanding,
        consumedAdvancesCount: consumedAdvances.length,
        allocationsCount: allocations.length,
        status: 'SUCCESS'
      },
      previousValue: `Net Payable: NRs. ${netPayable.toLocaleString()} | Advance Balance: NRs. ${currentAdv.toLocaleString()}`,
      newValue: `Cash Tendered: NRs. ${cashTendered.toLocaleString()} | Advance Used: NRs. ${breakdown.existingAdvanceConsumed.toLocaleString()} | Applied: NRs. ${breakdown.amountApplied.toLocaleString()} | Change: NRs. ${breakdown.changeReturned.toLocaleString()}${breakdown.advanceCreated > 0 ? ` | New Advance: NRs. ${breakdown.advanceCreated.toLocaleString()}` : ''}`,
      reason: fullRemarks,
      adminName: authoritativeActor.adminName || operatorName
    };

    return {
      transactionId: txId,
      receiptNo: params.receiptNo,
      breakdown,
      allocations,
      consumedAdvances,
      advanceDocId,
      refundDocId,
      auditLogId: opId
    };
  });

  if (postCommitAuditPayload) {
    await recordLedgerAuditLog(postCommitAuditPayload).catch((err) => {
      console.warn('[CashPayment] Server audit log warning:', err);
    });
  }

  // Non-blocking student in-app notification (deduplicated by receiptNo; failure never affects committed payment)
  if (typeof window !== 'undefined' && studentId) {
    notifyStudentFeeEvent({
      studentUid: studentId,
      eventType: 'PAYMENT_RECEIPT',
      referenceNo: txResult.receiptNo,
      amount: txResult.breakdown.amountApplied,
      academicYear: cleanYear
    }).catch(() => {});
    if (txResult.breakdown.advanceCreated > 0) {
      notifyStudentFeeEvent({
        studentUid: studentId,
        eventType: 'ADVANCE_CREDITED',
        referenceNo: `${txResult.receiptNo}_ADV`,
        amount: txResult.breakdown.advanceCreated,
        academicYear: cleanYear
      }).catch(() => {});
    }
  }

  return txResult;
}

/**
 * Creates an Excess Payment Request via the trusted server-authoritative endpoint
 * POST /api/fees/excess-requests/create when cash collection > net payable and Admin decision is pending.
 */
export async function createExcessPaymentRequest(
  params: CashPaymentExecutionParams & { idempotencyKey?: string }
): Promise<string> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('AUTH_REQUIRED: Active admin authentication is required to submit an excess payment request.');
  }
  const idToken = await currentUser.getIdToken();

  const cashCollection = parseIntegerAmount(params.cashCollection);
  const netPayable = parseIntegerAmount(params.netPayable);
  const { fees: _ignoreStudentFees, ...safeStudent } = (params.student || {}) as any;
  const safePaymentParams = JSON.parse(
    JSON.stringify({
      ...params,
      student: safeStudent
    })
  );

  const response = await fetch('/api/fees/excess-requests/create', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`
    },
    body: JSON.stringify({
      studentId: params.student.id,
      student: safeStudent,
      cashCollection,
      netPayable,
      academicYear: params.academicYear || String(getBSYearMonthDate().year),
      paymentParams: safePaymentParams,
      idempotencyKey: params.idempotencyKey
    })
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error || data?.code || `Failed to create excess payment request (HTTP ${response.status}).`);
  }

  return String(data.requestId || '');
}

/**
 * Processes an approved Admin decision on an excess payment request via
 * server-authoritative cash execution + POST /api/fees/excess-requests/decide.
 */
export async function processAdminExcessDecision(
  requestId: string,
  decision: 'ADVANCE' | 'RETURN',
  adminName: string,
  adminUid: string,
  remarks: string,
  cachedPaymentParams: CashPaymentExecutionParams,
  approval?: { approvalRequestId?: string; approvalToken?: string; idempotencyKey?: string }
) {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('AUTH_REQUIRED: Active admin authentication is required to finalize an excess payment decision.');
  }
  const idToken = await currentUser.getIdToken();

  const finalParams: CashPaymentExecutionParams = {
    ...cachedPaymentParams,
    excessDecision: decision,
    operatorName: adminName,
    operatorUid: adminUid,
    adminRemarks: remarks
  };

  const result = await executeCashFeePayment(finalParams);

  const response = await fetch('/api/fees/excess-requests/decide', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`
    },
    body: JSON.stringify({
      requestId,
      decision,
      completedTransactionId: result.transactionId,
      remarks: remarks || 'Admin decision executed',
      approvalRequestId: approval?.approvalRequestId,
      approvalToken: approval?.approvalToken,
      idempotencyKey: approval?.idempotencyKey
    })
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err: any = new Error(data?.error || data?.code || `Failed to finalize excess payment decision (HTTP ${response.status}).`);
    err.code = data?.code;
    err.status = response.status;
    err.responseData = data;
    throw err;
  }

  return result;
}
