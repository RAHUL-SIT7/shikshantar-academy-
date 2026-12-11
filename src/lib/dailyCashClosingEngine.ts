import { doc, getDoc, getDocs, collection, setDoc, serverTimestamp } from 'firebase/firestore';
import { db, auth } from '../firebase';
import { recordLedgerAuditLog } from './auditLogger';
import { canonicalizeBSDateYMD } from './nepaliDate';

/**
 * Daily Cash Closing & Handover Engine (Physical Cash Only — Whole Integer NPR)
 * - Computes Opening Cash Balance, Gross Fee Cash Collections, Refunds Outflow,
 *   Petty Cash Expenses, Expected Closing Cash, NPR Denomination Count, and Variance
 * - Requires Primary Admin approval token for any non-zero variance
 * - Persists `daily_cash_closings/{dateBS}` with status `CLOSED` to lock backdated mutations
 */

export const NPR_DENOMINATIONS = [1000, 500, 100, 50, 20, 10, 5, 2, 1] as const;

export interface NprDenominationCount {
  1000: number;
  500: number;
  100: number;
  50: number;
  20: number;
  10: number;
  5: number;
  2: number;
  1: number;
  coins?: number;
}

export interface DailyCashClosingComputation {
  dateBS: string;
  openingCashBalance: number;
  grossFeeCashCollections: number;
  refundsOutflow: number;
  pettyCashOutflow: number;
  expectedClosingCash: number;
  countedActualCash: number;
  variance: number; // countedActualCash - expectedClosingCash
  requiresPrimaryVarianceApproval: boolean;
  collectionCount: number;
  refundCount: number;
  pettyCashCount: number;
}

export interface DailyCashClosingRecord extends DailyCashClosingComputation {
  id: string; // dateBS sanitized
  status: 'OPEN' | 'CLOSED' | 'LOCKED';
  isLocked?: boolean;
  denominations: NprDenominationCount;
  varianceExplanation?: string;
  handoverNote?: string;
  handedOverTo?: string;
  closedByUid: string;
  closedByName: string;
  closedByEmail?: string;
  closedAtIso: string;
  primaryApprovalRequestId?: string;
  primaryApprovedByName?: string;
}

export function normalizeClosingDocId(dateBS: string): string {
  const canonical = canonicalizeBSDateYMD(dateBS);
  return String(canonical || dateBS || '').trim().replace(/[^0-9-]/g, '');
}

export function computeDenominationTotal(counts: Partial<NprDenominationCount>): number {
  let total = 0;
  for (const denom of NPR_DENOMINATIONS) {
    const qty = Math.max(0, Math.floor(Number((counts as any)?.[denom] || 0)));
    total += denom * qty;
  }
  const coins = Math.max(0, Math.round(Number(counts?.coins || 0)));
  return total + coins;
}

export function computeDailyCashClosing(params: {
  dateBS: string;
  openingCashBalance: number;
  transactions: any[];
  refundRecords?: any[];
  pettyCashExpenses?: any[];
  denominations: Partial<NprDenominationCount>;
}): DailyCashClosingComputation {
  const targetDate = String(params.dateBS || '').trim();
  const targetCanonical = canonicalizeBSDateYMD(targetDate);
  const matchesTargetDate = (d?: string) => {
    const raw = String(d || '').trim();
    if (!raw) return false;
    return raw === targetDate || (targetCanonical !== '' && canonicalizeBSDateYMD(raw) === targetCanonical);
  };
  const openingCashBalance = Math.max(0, Math.round(Number(params.openingCashBalance || 0)));

  let grossFeeCashCollections = 0;
  let collectionCount = 0;
  let refundsFromTxs = 0;
  let refundCountFromTxs = 0;

  for (const tx of params.transactions || []) {
    const status = String(tx?.status || '').toLowerCase();
    const txDate = String(tx?.dateBS || tx?.date || '').trim();
    if (matchesTargetDate(txDate) && status !== 'cancelled' && status !== 'void' && status !== 'deleted') {
      // Gross cash physically taken into the drawer on this date (even if refunded on a later date!)
      const cashIn = Math.max(
        0,
        Math.round(
          Number(
            tx.cashTendered !== undefined
              ? Number(tx.cashTendered) - Math.max(0, Number(tx.changeReturned || 0))
              : tx.amountPaid ?? tx.amount ?? 0
          )
        )
      );
      if (cashIn > 0) {
        grossFeeCashCollections += cashIn;
        collectionCount++;
      }
    }

    // Track refunds executed ON this date
    const refundDate = String(tx?.refundDateBS || '').trim();
    if (
      matchesTargetDate(refundDate) &&
      (status === 'refunded' || status === 'partially_refunded' || Number(tx?.refundedAmount || 0) > 0)
    ) {
      refundsFromTxs += Math.max(0, Math.round(Number(tx?.refundedAmount || 0)));
      refundCountFromTxs++;
    }
  }

  let refundsOutflow = 0;
  let refundCount = 0;
  if (Array.isArray(params.refundRecords) && params.refundRecords.length > 0) {
    for (const ref of params.refundRecords) {
      const rDate = String(ref?.refundDateBS || ref?.dateBS || '').trim();
      const rStatus = String(ref?.status || 'COMPLETED').toUpperCase();
      // Counter excess returns (RETURNED_TO_GUARDIAN / EXCESS_CASH_RETURN) are already deducted via changeReturned
      if (
        matchesTargetDate(rDate) &&
        rStatus !== 'CANCELLED' &&
        rStatus !== 'VOID' &&
        rStatus !== 'REJECTED' &&
        rStatus !== 'RETURNED_TO_GUARDIAN' &&
        ref?.type !== 'EXCESS_CASH_RETURN'
      ) {
        refundsOutflow += Math.max(0, Math.round(Number(ref?.refundAmount ?? ref?.amount ?? 0)));
        refundCount++;
      }
    }
  } else {
    refundsOutflow = refundsFromTxs;
    refundCount = refundCountFromTxs;
  }

  let pettyCashOutflow = 0;
  let pettyCashCount = 0;
  for (const exp of params.pettyCashExpenses || []) {
    const eDate = String(exp?.dateBS || exp?.date || '').trim();
    const eStatus = String(exp?.status || 'APPROVED').toUpperCase();
    if (matchesTargetDate(eDate) && eStatus !== 'CANCELLED' && eStatus !== 'VOID' && eStatus !== 'REJECTED') {
      pettyCashOutflow += Math.max(0, Math.round(Number(exp?.amount || 0)));
      pettyCashCount++;
    }
  }

  const expectedClosingCash = openingCashBalance + grossFeeCashCollections - refundsOutflow - pettyCashOutflow;
  const countedActualCash = computeDenominationTotal(params.denominations || {});
  const variance = countedActualCash - expectedClosingCash;

  return {
    dateBS: targetDate,
    openingCashBalance,
    grossFeeCashCollections,
    refundsOutflow,
    pettyCashOutflow,
    expectedClosingCash,
    countedActualCash,
    variance,
    requiresPrimaryVarianceApproval: variance !== 0,
    collectionCount,
    refundCount,
    pettyCashCount
  };
}

export function isDailyClosingRecordLocked(data: Record<string, any> | undefined | null): boolean {
  if (!data) return false;
  const status = String(data.status || '').trim().toUpperCase();
  return status === 'CLOSED' || status === 'LOCKED' || data.isLocked === true;
}

export async function isDailyCashClosedForDate(dateBS: string): Promise<boolean> {
  const docId = normalizeClosingDocId(dateBS);
  if (!docId) return false;
  const snap = await getDoc(doc(db, 'daily_cash_closings', docId));
  return snap.exists() && isDailyClosingRecordLocked(snap.data() as Record<string, any>);
}

export async function listDailyCashClosings(): Promise<DailyCashClosingRecord[]> {
  const snap = await getDocs(collection(db, 'daily_cash_closings'));
  return snap.docs
    .map((d) => ({ id: d.id, ...(d.data() as any) }) as DailyCashClosingRecord)
    .sort((a, b) => String(b.dateBS || b.id).localeCompare(String(a.dateBS || a.id)));
}

export async function submitDailyCashClosing(params: {
  computation: DailyCashClosingComputation;
  denominations: NprDenominationCount;
  varianceExplanation?: string;
  handoverNote?: string;
  handedOverTo?: string;
  actorUid: string;
  actorName: string;
  actorEmail?: string;
  primaryApprovalRequestId?: string;
  primaryApprovalToken?: string;
  primaryApprovedByName?: string;
  customDb?: any;
}): Promise<DailyCashClosingRecord> {
  const { computation } = params;
  const docId = normalizeClosingDocId(computation.dateBS);
  if (!docId) {
    throw new Error('Valid BS Date (YYYY-MM-DD) is required for daily cash closing.');
  }

  if (typeof window !== 'undefined' && !params.customDb) {
    if (!auth.currentUser || typeof fetch !== 'function') {
      throw new Error('AUTH_REQUIRED: Authenticated administrator session is required to submit daily cash closing via server.');
    }
    const idToken = await auth.currentUser.getIdToken();
    const res = await fetch('/api/fees/daily-closing/submit', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({
        dateBS: computation.dateBS,
        openingCashBalance: computation.openingCashBalance,
        denominations: params.denominations,
        countedActualCash: computation.countedActualCash,
        varianceExplanation: params.varianceExplanation || '',
        handoverNote: params.handoverNote || '',
        handedOverTo: params.handedOverTo || '',
        approvalRequestId: params.primaryApprovalRequestId || '',
        approvalToken: params.primaryApprovalToken || '',
        primaryApprovedByName: params.primaryApprovedByName || ''
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.closing) {
      const codePrefix = data?.code ? `${data.code}: ` : '';
      throw new Error(`${codePrefix}${data?.error || `Failed to submit daily cash closing (HTTP ${res.status})`}`);
    }
    return data.closing as DailyCashClosingRecord;
  }

  if (computation.variance !== 0) {
    if (!String(params.varianceExplanation || '').trim()) {
      throw new Error('Variance explanation is required when counted cash differs from expected cash.');
    }
    if (!params.primaryApprovalRequestId) {
      throw new Error('Primary Admin exception approval is required to close a day with non-zero cash variance.');
    }
  }

  const targetDb = params.customDb || db;
  const ref = doc(targetDb, 'daily_cash_closings', docId);
  const existing = await getDoc(ref);
  if (existing.exists() && isDailyClosingRecordLocked(existing.data() as Record<string, any>)) {
    throw new Error(`Daily cash closing for ${computation.dateBS} is already CLOSED and locked.`);
  }

  const nowIso = new Date().toISOString();
  const record: DailyCashClosingRecord = {
    id: docId,
    ...computation,
    status: 'CLOSED',
    isLocked: true,
    denominations: params.denominations,
    varianceExplanation: String(params.varianceExplanation || '').trim(),
    handoverNote: String(params.handoverNote || '').trim(),
    handedOverTo: String(params.handedOverTo || '').trim(),
    closedByUid: params.actorUid,
    closedByName: params.actorName,
    closedByEmail: params.actorEmail || '',
    closedAtIso: nowIso,
    primaryApprovalRequestId: params.primaryApprovalRequestId || '',
    primaryApprovedByName: params.primaryApprovedByName || ''
  };

  await setDoc(ref, {
    ...record,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });

  await recordLedgerAuditLog({
    actionType: 'DAILY_CASH_CLOSED',
    category: 'daily_cash_closing',
    targetType: 'daily_cash_closing',
    targetId: docId,
    newValue: `Date: ${computation.dateBS} | Expected: NPR ${computation.expectedClosingCash} | Counted: NPR ${computation.countedActualCash} | Variance: NPR ${computation.variance}`,
    afterState: {
      dateBS: computation.dateBS,
      expectedClosingCash: computation.expectedClosingCash,
      countedActualCash: computation.countedActualCash,
      variance: computation.variance,
      primaryApprovalRequestId: params.primaryApprovalRequestId || ''
    },
    reason: params.varianceExplanation || params.handoverNote || `Closed daily cash drawer for ${computation.dateBS}`,
    adminName: params.actorName
  });

  return record;
}
