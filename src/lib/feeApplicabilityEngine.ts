/**
 * Fee Applicability & Student Lifecycle Engine (Fixes BUG-FEE-009)
 * - Strictly evaluates student billing eligibility before any monthly or bulk bill is generated
 * - Lifecycle statuses: ACTIVE | WITHDRAWN | TRANSFERRED | GRADUATED | SUSPENDED | BILLING_HOLD
 * - Mid-year admission, withdrawal, and re-admission month cutoffs
 * - Transport effective start/end month bounds
 * - Fixed-NPR tuition scholarship capped strictly at tuition fee with optional start/end month window
 */

export const NEPALI_MONTHS_ORDERED = [
  'Baisakh',
  'Jestha',
  'Ashadh',
  'Shrawan',
  'Bhadra',
  'Ashwin',
  'Kartik',
  'Mangsir',
  'Poush',
  'Magh',
  'Falgun',
  'Chaitra'
] as const;

export type NepaliMonthName = (typeof NEPALI_MONTHS_ORDERED)[number];

export type StudentFeeLifecycleStatus =
  | 'ACTIVE'
  | 'WITHDRAWN'
  | 'TRANSFERRED'
  | 'GRADUATED'
  | 'SUSPENDED'
  | 'BILLING_HOLD';

export interface StudentApplicabilityProfile {
  id?: string;
  fullName?: string;
  role?: string;
  active?: boolean;
  isDeleted?: boolean;
  status?: string; // e.g. 'approved' | 'pending' | 'rejected'
  feeLifecycleStatus?: StudentFeeLifecycleStatus | string;
  academicYear?: string;
  admissionMonth?: string;
  admissionDateBS?: string;
  withdrawalMonth?: string;
  withdrawalDateBS?: string;
  reAdmissionMonth?: string;
  reAdmissionDateBS?: string;
  // Transport config
  hasTransport?: boolean;
  usesBus?: boolean;
  transportFee?: number;
  busFee?: number;
  transportStartMonth?: string;
  transportEndMonth?: string;
  // Scholarship config (Strictly fixed integer NPR on tuition only)
  scholarshipAmount?: number;
  tuitionScholarshipNPR?: number;
  scholarshipStartMonth?: string;
  scholarshipEndMonth?: string;
}

export interface MonthApplicabilityResult {
  month: string;
  monthIndex: number; // 1..12
  eligible: boolean;
  exclusionCode?:
    | 'INACTIVE_LIFECYCLE'
    | 'ACCOUNT_INACTIVE'
    | 'PENDING_APPROVAL'
    | 'DELETED'
    | 'BEFORE_ADMISSION'
    | 'AFTER_WITHDRAWAL'
    | 'INVALID_MONTH';
  exclusionReason?: string;
  transportApplicable: boolean;
  transportFeeApplied: number;
  scholarshipApplicable: boolean;
  scholarshipAmountApplied: number; // Capped at integer tuitionFee
  netTuitionFee: number;
}

export function resolveNepaliMonthIndex(monthOrBsDate?: string | number | null): number {
  if (monthOrBsDate === null || monthOrBsDate === undefined) return 0;
  if (typeof monthOrBsDate === 'number') {
    const n = Math.floor(monthOrBsDate);
    return n >= 1 && n <= 12 ? n : 0;
  }
  const raw = String(monthOrBsDate).trim();
  if (!raw) return 0;

  // BS Date format YYYY-MM-DD or YYYY/MM/DD
  const dateMatch = raw.match(/^(20\d{2})[-/](\d{1,2})[-/](\d{1,2})/);
  if (dateMatch) {
    const m = parseInt(dateMatch[2], 10);
    if (m >= 1 && m <= 12) return m;
  }

  // Numeric string 1..12
  if (/^\d{1,2}$/.test(raw)) {
    const m = parseInt(raw, 10);
    if (m >= 1 && m <= 12) return m;
  }

  const lower = raw.toLowerCase();
  const aliases: Record<string, number> = {
    baisakh: 1, baishakh: 1,
    jestha: 2, jeth: 2,
    ashadh: 3, asar: 3, ashar: 3,
    shrawan: 4, shravan: 4, saun: 4,
    bhadra: 5, bhadau: 5,
    ashwin: 6, ashoj: 6, aswin: 6,
    kartik: 7, kartick: 7,
    mangsir: 8, mangshir: 8, marg: 8,
    poush: 9, push: 9,
    magh: 10,
    falgun: 11, phagun: 11,
    chaitra: 12, chait: 12
  };
  if (aliases[lower]) return aliases[lower];

  for (let i = 0; i < NEPALI_MONTHS_ORDERED.length; i++) {
    if (NEPALI_MONTHS_ORDERED[i].toLowerCase() === lower) return i + 1;
  }
  return 0;
}

export function normalizeLifecycleStatus(student: StudentApplicabilityProfile): StudentFeeLifecycleStatus {
  const raw = String(student?.feeLifecycleStatus || '').trim().toUpperCase();
  if (
    raw === 'ACTIVE' ||
    raw === 'WITHDRAWN' ||
    raw === 'TRANSFERRED' ||
    raw === 'GRADUATED' ||
    raw === 'SUSPENDED' ||
    raw === 'BILLING_HOLD'
  ) {
    return raw;
  }
  if (student?.active === false) return 'SUSPENDED';
  return 'ACTIVE';
}

export function evaluateStudentMonthApplicability(params: {
  student: StudentApplicabilityProfile;
  month: string;
  baseTuitionFee: number;
  defaultTransportFee?: number;
  academicYear?: string;
}): MonthApplicabilityResult {
  const { student, month } = params;
  const baseTuition = Math.max(0, Math.round(Number(params.baseTuitionFee || 0)));
  const mIdx = resolveNepaliMonthIndex(month);

  if (mIdx < 1 || mIdx > 12) {
    return {
      month,
      monthIndex: 0,
      eligible: false,
      exclusionCode: 'INVALID_MONTH',
      exclusionReason: `Unrecognized Nepali billing month: ${month}`,
      transportApplicable: false,
      transportFeeApplied: 0,
      scholarshipApplicable: false,
      scholarshipAmountApplied: 0,
      netTuitionFee: 0
    };
  }

  if (student?.isDeleted === true) {
    return {
      month,
      monthIndex: mIdx,
      eligible: false,
      exclusionCode: 'DELETED',
      exclusionReason: 'Student profile is archived/deleted.',
      transportApplicable: false,
      transportFeeApplied: 0,
      scholarshipApplicable: false,
      scholarshipAmountApplied: 0,
      netTuitionFee: 0
    };
  }

  const acctStatus = String(student?.status || 'approved').trim().toLowerCase();
  if (acctStatus === 'pending' || acctStatus === 'rejected') {
    return {
      month,
      monthIndex: mIdx,
      eligible: false,
      exclusionCode: 'PENDING_APPROVAL',
      exclusionReason: `Student account status is '${acctStatus}'. Only approved students can be billed.`,
      transportApplicable: false,
      transportFeeApplied: 0,
      scholarshipApplicable: false,
      scholarshipAmountApplied: 0,
      netTuitionFee: 0
    };
  }

  const lifecycle = normalizeLifecycleStatus(student);
  const withdrawalIdx = resolveNepaliMonthIndex(student.withdrawalMonth || student.withdrawalDateBS);
  const reAdmissionIdx = resolveNepaliMonthIndex(student.reAdmissionMonth || student.reAdmissionDateBS);

  // Hard non-billable statuses (unless withdrawn with an explicit withdrawal month prior to cutoff)
  if (lifecycle === 'BILLING_HOLD' || lifecycle === 'SUSPENDED' || lifecycle === 'GRADUATED' || lifecycle === 'TRANSFERRED') {
    return {
      month,
      monthIndex: mIdx,
      eligible: false,
      exclusionCode: 'INACTIVE_LIFECYCLE',
      exclusionReason: `Student lifecycle status is ${lifecycle}; billing blocked.`,
      transportApplicable: false,
      transportFeeApplied: 0,
      scholarshipApplicable: false,
      scholarshipAmountApplied: 0,
      netTuitionFee: 0
    };
  }

  if (lifecycle === 'WITHDRAWN') {
    // If withdrawn without withdrawal month, block all months. If withdrawal month given, block months strictly AFTER withdrawal (unless re-admitted).
    if (!withdrawalIdx) {
      return {
        month,
        monthIndex: mIdx,
        eligible: false,
        exclusionCode: 'INACTIVE_LIFECYCLE',
        exclusionReason: 'Student is WITHDRAWN with no active billing window.',
        transportApplicable: false,
        transportFeeApplied: 0,
        scholarshipApplicable: false,
        scholarshipAmountApplied: 0,
        netTuitionFee: 0
      };
    }
    if (mIdx > withdrawalIdx && (!reAdmissionIdx || mIdx < reAdmissionIdx)) {
      return {
        month,
        monthIndex: mIdx,
        eligible: false,
        exclusionCode: 'AFTER_WITHDRAWAL',
        exclusionReason: `Month ${month} is after student withdrawal cutoff (${NEPALI_MONTHS_ORDERED[withdrawalIdx - 1]}).`,
        transportApplicable: false,
        transportFeeApplied: 0,
        scholarshipApplicable: false,
        scholarshipAmountApplied: 0,
        netTuitionFee: 0
      };
    }
  }

  if (student?.active === false && lifecycle !== 'WITHDRAWN') {
    return {
      month,
      monthIndex: mIdx,
      eligible: false,
      exclusionCode: 'ACCOUNT_INACTIVE',
      exclusionReason: 'Student account is marked inactive.',
      transportApplicable: false,
      transportFeeApplied: 0,
      scholarshipApplicable: false,
      scholarshipAmountApplied: 0,
      netTuitionFee: 0
    };
  }

  // Mid-year admission cutoff (only applies when admission date/month belongs to target year or no year prefix)
  const rawAdm = student.admissionMonth || student.admissionDateBS || '';
  let admAppliesToYear = true;
  if (params.academicYear && typeof rawAdm === 'string') {
    const admYearMatch = rawAdm.match(/^(20\d{2})[-/]/);
    const targetYear = String(params.academicYear).replace(/[^0-9]/g, '');
    if (admYearMatch && targetYear && admYearMatch[1] !== targetYear) {
      // Admitted in an earlier year -> eligible from Baisakh; admitted in a future year -> not eligible yet
      if (parseInt(admYearMatch[1], 10) < parseInt(targetYear, 10)) {
        admAppliesToYear = false;
      } else {
        return {
          month,
          monthIndex: mIdx,
          eligible: false,
          exclusionCode: 'BEFORE_ADMISSION',
          exclusionReason: `Student admission year (${admYearMatch[1]} BS) is after billing year ${targetYear} BS.`,
          transportApplicable: false,
          transportFeeApplied: 0,
          scholarshipApplicable: false,
          scholarshipAmountApplied: 0,
          netTuitionFee: 0
        };
      }
    }
  }

  const admissionIdx = admAppliesToYear ? resolveNepaliMonthIndex(rawAdm) : 0;
  if (admissionIdx > 0 && mIdx < admissionIdx) {
    return {
      month,
      monthIndex: mIdx,
      eligible: false,
      exclusionCode: 'BEFORE_ADMISSION',
      exclusionReason: `Month ${month} precedes student admission month (${NEPALI_MONTHS_ORDERED[admissionIdx - 1]}).`,
      transportApplicable: false,
      transportFeeApplied: 0,
      scholarshipApplicable: false,
      scholarshipAmountApplied: 0,
      netTuitionFee: 0
    };
  }

  // Mid-year withdrawal cutoff even if status not yet flipped to WITHDRAWN
  if (withdrawalIdx > 0 && mIdx > withdrawalIdx && (!reAdmissionIdx || mIdx < reAdmissionIdx)) {
    return {
      month,
      monthIndex: mIdx,
      eligible: false,
      exclusionCode: 'AFTER_WITHDRAWAL',
      exclusionReason: `Month ${month} is after withdrawal cutoff (${NEPALI_MONTHS_ORDERED[withdrawalIdx - 1]}).`,
      transportApplicable: false,
      transportFeeApplied: 0,
      scholarshipApplicable: false,
      scholarshipAmountApplied: 0,
      netTuitionFee: 0
    };
  }

  // Transport applicability with optional start/end month window
  const rawTransportFee = Math.max(
    0,
    Math.round(Number(student.transportFee ?? student.busFee ?? params.defaultTransportFee ?? 0))
  );
  const usesTransport = Boolean(student.hasTransport || student.usesBus || rawTransportFee > 0);
  const tStart = resolveNepaliMonthIndex(student.transportStartMonth);
  const tEnd = resolveNepaliMonthIndex(student.transportEndMonth);
  const transportWithinWindow =
    usesTransport &&
    rawTransportFee > 0 &&
    (tStart === 0 || mIdx >= tStart) &&
    (tEnd === 0 || mIdx <= tEnd);

  // Scholarship applicability: strictly fixed whole-integer NPR on Tuition ONLY, capped at baseTuition
  const rawScholarship = Math.max(
    0,
    Math.round(Number(student.tuitionScholarshipNPR ?? student.scholarshipAmount ?? 0))
  );
  const sStart = resolveNepaliMonthIndex(student.scholarshipStartMonth);
  const sEnd = resolveNepaliMonthIndex(student.scholarshipEndMonth);
  const scholarshipWithinWindow =
    rawScholarship > 0 &&
    (sStart === 0 || mIdx >= sStart) &&
    (sEnd === 0 || mIdx <= sEnd);

  const scholarshipApplied = scholarshipWithinWindow ? Math.min(baseTuition, rawScholarship) : 0;
  const netTuitionFee = Math.max(0, baseTuition - scholarshipApplied);

  return {
    month,
    monthIndex: mIdx,
    eligible: true,
    transportApplicable: transportWithinWindow,
    transportFeeApplied: transportWithinWindow ? rawTransportFee : 0,
    scholarshipApplicable: scholarshipApplied > 0,
    scholarshipAmountApplied: scholarshipApplied,
    netTuitionFee
  };
}

export function evaluateStudentBillingEligibilityBatch(params: {
  student: StudentApplicabilityProfile;
  months: string[];
  baseTuitionFee: number;
  defaultTransportFee?: number;
  academicYear?: string;
}): {
  eligibleMonths: MonthApplicabilityResult[];
  excludedMonths: MonthApplicabilityResult[];
  allResults: MonthApplicabilityResult[];
} {
  const allResults = (params.months || []).map((month) =>
    evaluateStudentMonthApplicability({
      student: params.student,
      month,
      baseTuitionFee: params.baseTuitionFee,
      defaultTransportFee: params.defaultTransportFee,
      academicYear: params.academicYear
    })
  );
  return {
    eligibleMonths: allResults.filter((r) => r.eligible),
    excludedMonths: allResults.filter((r) => !r.eligible),
    allResults
  };
}
