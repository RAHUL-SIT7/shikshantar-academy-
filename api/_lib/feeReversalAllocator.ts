/**
 * Deterministic Multi-Bill & Multi-Fee Reversal Allocator
 *
 * Ensures that refunds and cancellations:
 * - Maintain a strict remaining allocation pool bounded by the payment's applied amount
 * - Reverse ONLY each bill's / fee's actual allocated or eligible paid amount
 * - Never reverse more than a bill's or fee's prevPaid
 * - Never subtract a multi-bill group's full total from every linked bill
 * - Preserve unrelated prior/partial payments and paymentAllocations entries
 */

export interface ReversalTxRecord {
  id: string;
  amount?: number;
  amountApplied?: number;
  cashReceived?: number;
  cashTendered?: number;
  changeReturned?: number;
  excessReturned?: number;
  advanceCreated?: number;
  existingAdvanceConsumed?: number;
  advanceConsumed?: number;
  advanceUsed?: number;
  remitBillId?: string;
  billId?: string;
  receipt?: string;
  receiptNo?: string;
  paymentGroupId?: string;
  allocations?: Array<{
    feeId?: string;
    id?: string;
    remitBillId?: string;
    billId?: string;
    allocatedAmount?: number;
    amount?: number;
  }>;
  billAllocations?: Array<{
    remitBillId?: string;
    billId?: string;
    allocatedAmount?: number;
    amount?: number;
  }>;
}

export interface BillSnapshotInput {
  id: string;
  billNo?: string;
  totalAmount?: number;
  amount?: number;
  paidAmount?: number;
  dueAmount?: number;
  status?: string;
  transactionId?: string;
  paymentAllocations?: Array<Record<string, any>>;
}

export interface FeeSnapshotInput {
  id: string;
  month?: string;
  type?: string;
  totalFee?: number;
  totalAmount?: number;
  amount?: number;
  paidAmount?: number;
  dueAmount?: number;
  status?: string;
  transactionId?: string;
  receiptNo?: string;
}

export interface BillReversalAllocation {
  billId: string;
  billNo: string;
  totalAmount: number;
  prevPaid: number;
  reversedAmount: number;
  nextPaid: number;
  prevDue: number;
  nextDue: number;
  prevStatus: string;
  nextStatus: 'pending' | 'partial' | 'paid';
  updatedPaymentAllocations?: Array<Record<string, any>>;
}

export interface FeeReversalAllocation {
  feeId: string;
  month: string;
  type: string;
  totalFee: number;
  prevPaid: number;
  reversedAmount: number;
  nextPaid: number;
  prevDue: number;
  nextDue: number;
  prevStatus: string;
  nextStatus: 'due' | 'partial' | 'paid';
}

export function toIntNPR(val: unknown): number {
  const n = Math.round(Number(val ?? 0));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Computes net cash held by the school for a single transaction (integer NPR).
 * Excludes any change immediately returned at the counter.
 */
export function computeTransactionNetCash(tx: Partial<ReversalTxRecord>): number {
  const rawCash = toIntNPR(tx.cashReceived ?? tx.cashTendered ?? tx.amount ?? 0);
  const changeReturned = toIntNPR(tx.changeReturned ?? tx.excessReturned ?? 0);
  if (tx.cashReceived !== undefined || tx.cashTendered !== undefined) {
    return Math.max(0, rawCash - changeReturned);
  }
  return rawCash;
}

/**
 * Computes the amount applied toward fee dues / remit bills by a single transaction.
 */
export function computeTransactionAppliedAmount(tx: Partial<ReversalTxRecord>): number {
  if (tx.amountApplied !== undefined && tx.amountApplied !== null) {
    return toIntNPR(tx.amountApplied);
  }
  const netCash = computeTransactionNetCash(tx);
  const advanceCreated = toIntNPR(tx.advanceCreated ?? 0);
  const advanceUsed = toIntNPR(tx.existingAdvanceConsumed ?? tx.advanceConsumed ?? tx.advanceUsed ?? 0);
  if (tx.amount !== undefined && tx.amount !== null) {
    return toIntNPR(tx.amount);
  }
  return Math.max(0, netCash - advanceCreated + advanceUsed);
}

/**
 * Computes pool-bounded per-bill reversals across all remitBills linked to a transaction group.
 */
export function computeMultiBillReversals(params: {
  transactions: ReversalTxRecord[];
  bills: BillSnapshotInput[];
  reversalStatus?: 'REFUNDED' | 'CANCELLED';
}): {
  totalAppliedPool: number;
  totalBillsReversed: number;
  unallocatedPool: number;
  allocations: BillReversalAllocation[];
} {
  const { transactions, bills, reversalStatus = 'REFUNDED' } = params;
  const txIdSet = new Set(transactions.map((t) => String(t.id || '').trim()).filter(Boolean));
  const receiptSet = new Set(
    transactions.flatMap((t) => [String(t.receipt || '').trim(), String(t.receiptNo || '').trim()]).filter(Boolean)
  );
  const groupIdSet = new Set(transactions.map((t) => String(t.paymentGroupId || '').trim()).filter(Boolean));

  const explicitByBillId = new Map<string, number>();
  let totalAppliedPool = 0;

  for (const tx of transactions) {
    const txApplied = computeTransactionAppliedAmount(tx);
    totalAppliedPool += txApplied;

    let txAssignedToBills = 0;
    const explicitRows: Array<{ billId: string; amt: number }> = [];

    if (Array.isArray(tx.billAllocations)) {
      for (const row of tx.billAllocations) {
        const bId = String(row?.remitBillId || row?.billId || '').trim();
        const amt = toIntNPR(row?.allocatedAmount ?? row?.amount ?? 0);
        if (bId && amt > 0) {
          explicitRows.push({ billId: bId, amt });
        }
      }
    }

    if (explicitRows.length === 0 && Array.isArray(tx.allocations)) {
      for (const row of tx.allocations) {
        const bId = String(row?.remitBillId || row?.billId || '').trim();
        const amt = toIntNPR(row?.allocatedAmount ?? row?.amount ?? 0);
        if (bId && amt > 0) {
          explicitRows.push({ billId: bId, amt });
        }
      }
    }

    if (explicitRows.length > 0) {
      for (const r of explicitRows) {
        const take = Math.min(r.amt, Math.max(0, txApplied - txAssignedToBills));
        if (take > 0) {
          explicitByBillId.set(r.billId, (explicitByBillId.get(r.billId) || 0) + take);
          txAssignedToBills += take;
        }
      }
    } else {
      const singleBillId = String(tx.remitBillId || tx.billId || '').trim();
      if (singleBillId && txApplied > 0) {
        explicitByBillId.set(singleBillId, (explicitByBillId.get(singleBillId) || 0) + txApplied);
      }
    }
  }

  // Also examine existing bill.paymentAllocations records matching this tx/group/receipt
  for (const bill of bills) {
    if (explicitByBillId.has(bill.id)) continue;
    if (Array.isArray(bill.paymentAllocations) && bill.paymentAllocations.length > 0) {
      let fromAllocHistory = 0;
      for (const pa of bill.paymentAllocations) {
        const paStatus = String(pa?.status || 'ACTIVE').toUpperCase();
        if (paStatus === 'REFUNDED' || paStatus === 'CANCELLED') continue;
        const paTx = String(pa?.transactionId || '').trim();
        const paRec = String(pa?.receiptNo || pa?.receipt || '').trim();
        const paGrp = String(pa?.paymentGroupId || '').trim();
        const matches =
          (paTx && txIdSet.has(paTx)) ||
          (paRec && receiptSet.has(paRec)) ||
          (paGrp && groupIdSet.has(paGrp));
        if (matches) {
          fromAllocHistory += toIntNPR(pa?.allocatedAmount ?? pa?.amount ?? 0);
        }
      }
      if (fromAllocHistory > 0) {
        explicitByBillId.set(bill.id, fromAllocHistory);
      }
    }
  }

  const sortedBills = [...bills].sort((a, b) => a.id.localeCompare(b.id));
  let remainingPool = totalAppliedPool;
  let totalBillsReversed = 0;
  const preliminaryReversed = new Map<string, number>();

  // Pass 1: Allocate explicit per-bill mappings bounded by remainingPool and prevPaid
  for (const bill of sortedBills) {
    if (remainingPool <= 0) break;
    const explicit = explicitByBillId.get(bill.id) || 0;
    if (explicit <= 0) continue;
    const prevPaid = toIntNPR(bill.paidAmount ?? 0);
    const reverseAmt = Math.min(prevPaid, explicit, remainingPool);
    if (reverseAmt > 0) {
      preliminaryReversed.set(bill.id, reverseAmt);
      remainingPool -= reverseAmt;
    }
  }

  // Pass 2: For any matched bills without explicit per-bill amounts (e.g. legacy shared transactionId/receipt on bills),
  // distribute remainingPool sequentially across each bill's prevPaid, decrementing remainingPool after every bill.
  for (const bill of sortedBills) {
    if (remainingPool <= 0) break;
    if (explicitByBillId.has(bill.id)) continue;
    const prevPaid = toIntNPR(bill.paidAmount ?? 0);
    if (prevPaid <= 0) continue;
    const reverseAmt = Math.min(prevPaid, remainingPool);
    if (reverseAmt > 0) {
      preliminaryReversed.set(bill.id, reverseAmt);
      remainingPool -= reverseAmt;
    }
  }

  const allocations: BillReversalAllocation[] = sortedBills.map((bill) => {
    const totalAmount = toIntNPR(bill.totalAmount ?? bill.amount ?? 0);
    const prevPaid = toIntNPR(bill.paidAmount ?? 0);
    const prevDue = bill.dueAmount !== undefined ? toIntNPR(bill.dueAmount) : Math.max(0, totalAmount - prevPaid);
    const prevStatus = String(bill.status || (prevDue === 0 && totalAmount > 0 ? 'paid' : prevPaid > 0 ? 'partial' : 'pending'));
    const reversedAmount = preliminaryReversed.get(bill.id) || 0;
    const nextPaid = Math.max(0, prevPaid - reversedAmount);
    const nextDue = Math.max(0, totalAmount - nextPaid);
    const nextStatus: 'pending' | 'partial' | 'paid' =
      nextDue === 0 && totalAmount > 0 ? 'paid' : nextPaid > 0 ? 'partial' : 'pending';

    totalBillsReversed += reversedAmount;

    let updatedPaymentAllocations: Array<Record<string, any>> | undefined;
    if (Array.isArray(bill.paymentAllocations)) {
      updatedPaymentAllocations = bill.paymentAllocations.map((pa) => {
        const paTx = String(pa?.transactionId || '').trim();
        const paRec = String(pa?.receiptNo || pa?.receipt || '').trim();
        const paGrp = String(pa?.paymentGroupId || '').trim();
        const matches =
          reversedAmount > 0 &&
          ((paTx && txIdSet.has(paTx)) ||
            (paRec && receiptSet.has(paRec)) ||
            (paGrp && groupIdSet.has(paGrp)));
        if (!matches) return pa;
        return {
          ...pa,
          status: reversalStatus,
          reversedAtIso: new Date().toISOString()
        };
      });
    }

    return {
      billId: bill.id,
      billNo: String(bill.billNo || bill.id),
      totalAmount,
      prevPaid,
      reversedAmount,
      nextPaid,
      prevDue,
      nextDue,
      prevStatus,
      nextStatus,
      ...(updatedPaymentAllocations !== undefined ? { updatedPaymentAllocations } : {})
    };
  });

  return {
    totalAppliedPool,
    totalBillsReversed,
    unallocatedPool: remainingPool,
    allocations
  };
}

/**
 * Computes pool-bounded per-fee reversals across all studentFees linked to a transaction group.
 */
export function computeMultiFeeReversals(params: {
  transactions: ReversalTxRecord[];
  fees: FeeSnapshotInput[];
}): {
  totalAppliedPool: number;
  totalFeesReversed: number;
  allocations: FeeReversalAllocation[];
} {
  const { transactions, fees } = params;
  const txIdSet = new Set(transactions.map((t) => String(t.id || '').trim()).filter(Boolean));
  const receiptSet = new Set(
    transactions.flatMap((t) => [String(t.receipt || '').trim(), String(t.receiptNo || '').trim()]).filter(Boolean)
  );

  const explicitByFeeId = new Map<string, number>();
  let totalAppliedPool = 0;

  for (const tx of transactions) {
    const txApplied = computeTransactionAppliedAmount(tx);
    totalAppliedPool += txApplied;
    if (Array.isArray(tx.allocations)) {
      let txAssigned = 0;
      for (const al of tx.allocations) {
        const fId = String(al?.feeId || al?.id || '').trim();
        const amt = toIntNPR(al?.allocatedAmount ?? al?.amount ?? 0);
        if (fId && amt > 0) {
          const take = Math.min(amt, Math.max(0, txApplied - txAssigned));
          if (take > 0) {
            explicitByFeeId.set(fId, (explicitByFeeId.get(fId) || 0) + take);
            txAssigned += take;
          }
        }
      }
    }
  }

  const sortedFees = [...fees].sort((a, b) => a.id.localeCompare(b.id));
  let remainingPool = totalAppliedPool;
  let totalFeesReversed = 0;
  const preliminaryReversed = new Map<string, number>();

  for (const fee of sortedFees) {
    if (remainingPool <= 0) break;
    const explicit = explicitByFeeId.get(fee.id) || 0;
    if (explicit <= 0) continue;
    const prevPaid = toIntNPR(fee.paidAmount ?? 0);
    const reverseAmt = Math.min(prevPaid, explicit, remainingPool);
    if (reverseAmt > 0) {
      preliminaryReversed.set(fee.id, reverseAmt);
      remainingPool -= reverseAmt;
    }
  }

  for (const fee of sortedFees) {
    if (remainingPool <= 0) break;
    if (explicitByFeeId.has(fee.id)) continue;
    const matchesTx =
      (fee.transactionId && txIdSet.has(String(fee.transactionId).trim())) ||
      (fee.receiptNo && receiptSet.has(String(fee.receiptNo).trim()));
    if (!matchesTx && explicitByFeeId.size > 0) continue;
    const prevPaid = toIntNPR(fee.paidAmount ?? 0);
    if (prevPaid <= 0) continue;
    const reverseAmt = Math.min(prevPaid, remainingPool);
    if (reverseAmt > 0) {
      preliminaryReversed.set(fee.id, reverseAmt);
      remainingPool -= reverseAmt;
    }
  }

  const allocations: FeeReversalAllocation[] = sortedFees.map((fee) => {
    const totalFee = toIntNPR(fee.totalFee ?? fee.totalAmount ?? fee.amount ?? 0);
    const prevPaid = toIntNPR(fee.paidAmount ?? 0);
    const prevDue = fee.dueAmount !== undefined ? toIntNPR(fee.dueAmount) : Math.max(0, totalFee - prevPaid);
    const prevStatus = String(fee.status || (prevPaid === 0 ? 'due' : prevDue === 0 ? 'paid' : 'partial'));
    const reversedAmount = preliminaryReversed.get(fee.id) || 0;
    const nextPaid = Math.max(0, prevPaid - reversedAmount);
    const nextDue = Math.max(0, totalFee - nextPaid);
    const nextStatus: 'due' | 'partial' | 'paid' =
      nextPaid === 0 ? 'due' : nextDue === 0 && totalFee > 0 ? 'paid' : 'partial';

    totalFeesReversed += reversedAmount;
    return {
      feeId: fee.id,
      month: String(fee.month || ''),
      type: String(fee.type || 'Fee'),
      totalFee,
      prevPaid,
      reversedAmount,
      nextPaid,
      prevDue,
      nextDue,
      prevStatus,
      nextStatus
    };
  });

  return {
    totalAppliedPool,
    totalFeesReversed,
    allocations
  };
}
