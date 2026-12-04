/**
 * Year-Wise Student Ledger & Safe Rollover Engine
 * - Separates Current Academic Year, Previous Academic Year, and Archived Years cleanly
 * - Computes carried-forward opening balances as LIABILITIES referencing original unpaid bills
 *   (NEVER creating duplicate revenue/income or duplicate bill totals)
 * - Tracks carried-forward advance balances separately as credits
 * - Provides idempotent rollover preview and carry-forward ledger snapshots
 */

export interface LedgerBillInput {
  id: string;
  billNo?: string;
  studentId: string;
  academicYear?: string;
  totalAmount?: number;
  paidAmount?: number;
  dueAmount?: number;
  status?: string;
  billingPeriodLabel?: string;
  monthsCovered?: string[];
  issueDateBS?: string;
}

export interface LedgerTransactionInput {
  id: string;
  receiptNo?: string;
  studentId: string;
  academicYear?: string;
  amount?: number;
  amountApplied?: number;
  cashTendered?: number;
  refundedAmount?: number;
  status?: string;
  dateBS?: string;
  isOpeningBalanceSettlement?: boolean;
}

export interface LedgerAdvanceInput {
  id: string;
  studentId: string;
  academicYear?: string;
  originalAmount?: number;
  remainingAmount?: number;
  status?: string;
  receiptNo?: string;
}

export interface CarriedForwardUnpaidBillRef {
  billId: string;
  billNo: string;
  sourceAcademicYear: string;
  billingPeriodLabel: string;
  originalTotalAmount: number;
  paidAmount: number;
  carriedDueAmount: number;
}

export interface AcademicYearLedgerSummary {
  academicYear: string;
  bucket: 'CURRENT' | 'PREVIOUS' | 'ARCHIVE';
  openingDueBalance: number; // Carried-forward liability from prior years (NOT current-year revenue)
  openingAdvanceBalance: number; // Carried-forward advance credit from prior years
  carriedForwardBillRefs: CarriedForwardUnpaidBillRef[];
  currentYearBilled: number; // Strictly bills issued in this academic year
  currentYearCollected: number; // Cash applied against this year's bills
  currentYearDue: number;
  totalPayableIncludingOpening: number; // openingDueBalance + currentYearDue
  activeAdvanceInYear: number;
  bills: LedgerBillInput[];
  transactions: LedgerTransactionInput[];
}

export interface StudentYearWiseLedgerReport {
  studentId: string;
  currentAcademicYear: string;
  previousAcademicYear: string;
  years: AcademicYearLedgerSummary[];
  currentYearSummary: AcademicYearLedgerSummary;
  previousYearSummary: AcademicYearLedgerSummary | null;
  archivedYears: AcademicYearLedgerSummary[];
  grandTotalUnpaidDue: number; // Zero double-counting across years!
  grandTotalActiveAdvance: number;
}

export function extractNormalizedYear(raw?: string | number | null, fallback = '2083'): string {
  const m = String(raw || '').trim().match(/(20\d{2})/);
  return m ? m[1] : fallback;
}

export function isBillActiveForLedger(status?: string): boolean {
  const s = String(status || 'unpaid').trim().toLowerCase();
  return !['void', 'voided', 'cancelled', 'canceled', 'deleted'].includes(s);
}

export function computeBillRemainingDue(bill: LedgerBillInput): number {
  if (!isBillActiveForLedger(bill.status)) return 0;
  const total = Math.max(0, Math.round(Number(bill.totalAmount || 0)));
  const paid = Math.max(0, Math.round(Number(bill.paidAmount || 0)));
  if (bill.dueAmount !== undefined && bill.dueAmount !== null) {
    return Math.max(0, Math.round(Number(bill.dueAmount)));
  }
  return Math.max(0, total - paid);
}

export function buildStudentYearWiseLedger(params: {
  studentId: string;
  currentAcademicYear: string;
  bills: LedgerBillInput[];
  transactions: LedgerTransactionInput[];
  advances: LedgerAdvanceInput[];
}): StudentYearWiseLedgerReport {
  const currentYear = extractNormalizedYear(params.currentAcademicYear, '2083');
  const currentYearNum = parseInt(currentYear, 10) || 2083;
  const previousYear = String(currentYearNum - 1);

  const studentBills = (params.bills || []).filter((b) => b.studentId === params.studentId);
  const studentTxs = (params.transactions || []).filter((t) => t.studentId === params.studentId);
  const studentAdvs = (params.advances || []).filter((a) => a.studentId === params.studentId);

  const yearSet = new Set<string>([currentYear]);
  studentBills.forEach((b) => yearSet.add(extractNormalizedYear(b.academicYear, currentYear)));
  studentTxs.forEach((t) => yearSet.add(extractNormalizedYear(t.academicYear, currentYear)));
  studentAdvs.forEach((a) => yearSet.add(extractNormalizedYear(a.academicYear, currentYear)));

  const sortedYearsAsc = Array.from(yearSet).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));

  let runningCarriedBillRefs: CarriedForwardUnpaidBillRef[] = [];
  let runningCarriedAdvance = 0;

  const yearSummariesAsc: AcademicYearLedgerSummary[] = [];

  for (const yr of sortedYearsAsc) {
    const yrBills = studentBills.filter((b) => extractNormalizedYear(b.academicYear, currentYear) === yr);
    const yrTxs = studentTxs.filter((t) => extractNormalizedYear(t.academicYear, currentYear) === yr);
    const yrAdvs = studentAdvs.filter(
      (a) =>
        extractNormalizedYear(a.academicYear, currentYear) === yr &&
        String(a.status || 'ACTIVE').toUpperCase() === 'ACTIVE' &&
        Math.round(Number(a.remainingAmount || 0)) > 0
    );

    const activeYrBills = yrBills.filter((b) => isBillActiveForLedger(b.status));
    const currentYearBilled = activeYrBills.reduce((s, b) => s + Math.max(0, Math.round(Number(b.totalAmount || 0))), 0);
    const currentYearCollected = activeYrBills.reduce((s, b) => s + Math.max(0, Math.round(Number(b.paidAmount || 0))), 0);
    const currentYearDue = activeYrBills.reduce((s, b) => s + computeBillRemainingDue(b), 0);

    const openingDueBalance = runningCarriedBillRefs.reduce((s, r) => s + r.carriedDueAmount, 0);
    const openingAdvanceBalance = runningCarriedAdvance;
    const activeAdvanceInYear = yrAdvs.reduce((s, a) => s + Math.max(0, Math.round(Number(a.remainingAmount || 0))), 0);

    const bucket: 'CURRENT' | 'PREVIOUS' | 'ARCHIVE' =
      yr === currentYear ? 'CURRENT' : yr === previousYear ? 'PREVIOUS' : 'ARCHIVE';

    yearSummariesAsc.push({
      academicYear: yr,
      bucket,
      openingDueBalance,
      openingAdvanceBalance,
      carriedForwardBillRefs: [...runningCarriedBillRefs],
      currentYearBilled,
      currentYearCollected,
      currentYearDue,
      totalPayableIncludingOpening: openingDueBalance + currentYearDue,
      activeAdvanceInYear,
      bills: yrBills,
      transactions: yrTxs
    });

    // Append this year's still-unpaid bills into the carry-forward list for subsequent years
    // (Preserves original bill refs without creating duplicate bills or duplicate revenue!)
    for (const b of activeYrBills) {
      const remDue = computeBillRemainingDue(b);
      if (remDue > 0) {
        runningCarriedBillRefs.push({
          billId: b.id,
          billNo: String(b.billNo || b.id),
          sourceAcademicYear: yr,
          billingPeriodLabel: String(b.billingPeriodLabel || (b.monthsCovered || []).join(', ') || yr),
          originalTotalAmount: Math.max(0, Math.round(Number(b.totalAmount || 0))),
          paidAmount: Math.max(0, Math.round(Number(b.paidAmount || 0))),
          carriedDueAmount: remDue
        });
      }
    }
    runningCarriedAdvance += activeAdvanceInYear;
  }

  const yearsDesc = [...yearSummariesAsc].reverse();
  const currentYearSummary =
    yearsDesc.find((y) => y.academicYear === currentYear) || {
      academicYear: currentYear,
      bucket: 'CURRENT' as const,
      openingDueBalance: 0,
      openingAdvanceBalance: 0,
      carriedForwardBillRefs: [],
      currentYearBilled: 0,
      currentYearCollected: 0,
      currentYearDue: 0,
      totalPayableIncludingOpening: 0,
      activeAdvanceInYear: 0,
      bills: [],
      transactions: []
    };

  const previousYearSummary = yearsDesc.find((y) => y.academicYear === previousYear) || null;
  const archivedYears = yearsDesc.filter((y) => y.bucket === 'ARCHIVE');

  // Grand total unpaid due across all years (sum of each bill's own remaining due — mathematically zero double-counting)
  const grandTotalUnpaidDue = studentBills.reduce((s, b) => s + computeBillRemainingDue(b), 0);
  const grandTotalActiveAdvance = studentAdvs
    .filter((a) => String(a.status || 'ACTIVE').toUpperCase() === 'ACTIVE')
    .reduce((s, a) => s + Math.max(0, Math.round(Number(a.remainingAmount || 0))), 0);

  return {
    studentId: params.studentId,
    currentAcademicYear: currentYear,
    previousAcademicYear: previousYear,
    years: yearsDesc,
    currentYearSummary,
    previousYearSummary,
    archivedYears,
    grandTotalUnpaidDue,
    grandTotalActiveAdvance
  };
}

export interface RolloverStudentPreview {
  studentId: string;
  studentName: string;
  permanentStudentId: string;
  fromYear: string;
  toYear: string;
  openingDueLiability: number;
  openingAdvanceCredit: number;
  unpaidBillCount: number;
  unpaidBillRefs: CarriedForwardUnpaidBillRef[];
  duplicateRevenueCreated: 0; // Architectural guarantee
}

export function previewAcademicYearRollover(params: {
  fromYear: string;
  toYear: string;
  students: Array<{ id: string; fullName?: string; permanentStudentId?: string }>;
  bills: LedgerBillInput[];
  advances: LedgerAdvanceInput[];
}): {
  fromYear: string;
  toYear: string;
  totalStudentsWithOpeningDue: number;
  totalOpeningDueLiability: number;
  totalStudentsWithAdvanceCarry: number;
  totalOpeningAdvanceCredit: number;
  studentPreviews: RolloverStudentPreview[];
} {
  const fromYr = extractNormalizedYear(params.fromYear, '2082');
  const toYr = extractNormalizedYear(params.toYear, '2083');
  const previews: RolloverStudentPreview[] = [];

  for (const stu of params.students || []) {
    const stuBills = (params.bills || []).filter(
      (b) => b.studentId === stu.id && parseInt(extractNormalizedYear(b.academicYear, fromYr), 10) <= parseInt(fromYr, 10)
    );
    const unpaidRefs: CarriedForwardUnpaidBillRef[] = [];
    for (const b of stuBills) {
      const rem = computeBillRemainingDue(b);
      if (rem > 0) {
        unpaidRefs.push({
          billId: b.id,
          billNo: String(b.billNo || b.id),
          sourceAcademicYear: extractNormalizedYear(b.academicYear, fromYr),
          billingPeriodLabel: String(b.billingPeriodLabel || (b.monthsCovered || []).join(', ') || fromYr),
          originalTotalAmount: Math.max(0, Math.round(Number(b.totalAmount || 0))),
          paidAmount: Math.max(0, Math.round(Number(b.paidAmount || 0))),
          carriedDueAmount: rem
        });
      }
    }

    const stuAdvs = (params.advances || []).filter(
      (a) =>
        a.studentId === stu.id &&
        String(a.status || 'ACTIVE').toUpperCase() === 'ACTIVE' &&
        parseInt(extractNormalizedYear(a.academicYear, fromYr), 10) <= parseInt(fromYr, 10)
    );
    const openingAdvanceCredit = stuAdvs.reduce((s, a) => s + Math.max(0, Math.round(Number(a.remainingAmount || 0))), 0);
    const openingDueLiability = unpaidRefs.reduce((s, r) => s + r.carriedDueAmount, 0);

    if (openingDueLiability > 0 || openingAdvanceCredit > 0) {
      previews.push({
        studentId: stu.id,
        studentName: String(stu.fullName || 'Student'),
        permanentStudentId: String(stu.permanentStudentId || ''),
        fromYear: fromYr,
        toYear: toYr,
        openingDueLiability,
        openingAdvanceCredit,
        unpaidBillCount: unpaidRefs.length,
        unpaidBillRefs: unpaidRefs,
        duplicateRevenueCreated: 0
      });
    }
  }

  return {
    fromYear: fromYr,
    toYear: toYr,
    totalStudentsWithOpeningDue: previews.filter((p) => p.openingDueLiability > 0).length,
    totalOpeningDueLiability: previews.reduce((s, p) => s + p.openingDueLiability, 0),
    totalStudentsWithAdvanceCarry: previews.filter((p) => p.openingAdvanceCredit > 0).length,
    totalOpeningAdvanceCredit: previews.reduce((s, p) => s + p.openingAdvanceCredit, 0),
    studentPreviews: previews
  };
}
