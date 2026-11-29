/**
 * Canonical Result Evaluator — Shikshantar Academy
 *
 * Single authoritative wrapper around `src/lib/nepalGradingEngine.ts` used across:
 * - Student Result Portal (`src/pages/Result.tsx`)
 * - Admin View & Manage (`src/components/admin/ViewManageTab.tsx`)
 * - Individual Student Result Ledger (`src/components/admin/IndividualStudentResultTab.tsx`)
 * - Printable / PDF Report Card (`src/components/admin/ReportCardTemplate.tsx`)
 * - Excel / PDF Class Exports
 *
 * Enforces owner-confirmed Nepal CDC 35% independent Theory/Practical rules:
 * - Zero (`0`) is valid and distinct from Missing (`null`/`''`) and Absent (`'AB'`).
 * - Any single subject NG -> overallStatus = 'NG', aggregateGpa = null (display '-'),
 *   aggregatePercentage = null (do NOT calculate or display overall percentage),
 *   failedSubjects listed clearly.
 * - Authorized historical rank is preserved ONLY when explicitly stored (> 0); never fabricated.
 */

import {
  calculateSubjectResult,
  calculateAggregateResult,
  computeMinPassMarks,
  SubjectGradeOutput,
  AggregateResultOutput,
} from './nepalGradingEngine';
import { resolveStudentRemark } from './studentRemarksEngine';

export interface CanonicalSubjectEvaluation {
  subjectName: string;
  hasTh: boolean;
  hasPr: boolean;
  thFullMarks: number;
  prFullMarks: number;
  thPassMarks: number;
  prPassMarks: number;
  totalFullMarks: number;
  thMarks: number | 'AB' | null;
  prMarks: number | 'AB' | null;
  totalObtained: number | 'AB' | null;
  displayObtained: string;
  theoryGrade: string;
  practicalGrade: string;
  finalGrade: string;
  gradePoint: number;
  gradePointDisplay: string;
  isNg: boolean;
  isAbsent: boolean;
  isMissing: boolean;
  passed: boolean;
  failureReasons: string[];
  raw: SubjectGradeOutput;
}

export interface CanonicalStudentEvaluation {
  subjects: CanonicalSubjectEvaluation[];
  subjectMap: Record<string, CanonicalSubjectEvaluation>;
  totalObtained: number;
  totalFullMarks: number;
  overallStatus: 'PASSED' | 'NG' | 'QUALITATIVE' | 'CAS' | 'INCOMPLETE';
  overallGrade: string;
  overallGpa: number | null;
  gpaDisplay: string;
  overallPercentage: number | null;
  percentageDisplay: string;
  isPassed: boolean;
  isNg: boolean;
  isComplete: boolean;
  failedSubjects: string[];
  authorizedHistoricalRank: number | null;
  personalizedRemark: string;
  aggregate: AggregateResultOutput;
}

function parseRawMark(value: unknown, absentFlag?: boolean): number | 'AB' | null {
  if (absentFlag === true) return 'AB';
  if (value === 'AB' || value === 'ab') return 'AB';
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (Number.isFinite(num)) return num;
  return null;
}

/**
 * Evaluates a single raw subject entry (from StudentResult.subjects[subName])
 * using the canonical Nepal CDC 35% grading engine.
 */
export function evaluateSubjectEntryCanonical(
  subjectName: string,
  rawSub: any
): CanonicalSubjectEvaluation {
  const raw = rawSub || {};

  // Determine whether Theory/Practical split exists
  const explicitPrFull = typeof raw.prFull === 'number'
    ? raw.prFull
    : (typeof raw.prFullMarks === 'number' ? raw.prFullMarks : undefined);
  const explicitThFull = typeof raw.thFull === 'number'
    ? raw.thFull
    : (typeof raw.thFullMarks === 'number' ? raw.thFullMarks : undefined);

  const hasPr = raw.hasPr !== undefined
    ? Boolean(raw.hasPr) && (explicitPrFull === undefined || explicitPrFull > 0)
    : (explicitPrFull !== undefined && explicitPrFull > 0);

  const fallbackTotalFull = Number(raw.fullMarks ?? raw.totalFullMarks ?? 100) || 100;
  const prFullMarks = hasPr ? (explicitPrFull !== undefined ? explicitPrFull : 25) : 0;

  const hasTh = raw.hasTh !== undefined
    ? Boolean(raw.hasTh) && (explicitThFull === undefined || explicitThFull > 0)
    : (explicitThFull !== undefined ? explicitThFull > 0 : Math.max(0, fallbackTotalFull - prFullMarks) > 0);

  const thFullMarks = hasTh
    ? (explicitThFull !== undefined ? explicitThFull : Math.max(0, fallbackTotalFull - prFullMarks))
    : 0;

  const thPassMarks = hasTh
    ? (typeof raw.thPass === 'number'
        ? raw.thPass
        : (typeof raw.thPassMarks === 'number' ? raw.thPassMarks : computeMinPassMarks(thFullMarks)))
    : 0;
  const prPassMarks = hasPr
    ? (typeof raw.prPass === 'number'
        ? raw.prPass
        : (typeof raw.prPassMarks === 'number' ? raw.prPassMarks : computeMinPassMarks(prFullMarks)))
    : 0;

  // Parse component marks while preserving 0 vs AB vs null
  const hasExplicitThMarks = raw.thMarks !== undefined || raw.isAbsentTheory === true;
  const hasExplicitPrMarks = raw.prMarks !== undefined || raw.isAbsentPractical === true;

  let thMarks: number | 'AB' | null = null;
  let prMarks: number | 'AB' | null = null;

  if (hasTh) {
    if (hasExplicitThMarks) {
      thMarks = parseRawMark(raw.thMarks, raw.isAbsentTheory);
    } else if (!hasPr) {
      // Theory-only legacy record storing combined `obtained` / `marks`
      thMarks = parseRawMark(raw.obtained !== undefined ? raw.obtained : raw.marks);
    } else if (raw.obtained === 'AB' || raw.marks === 'AB') {
      thMarks = 'AB';
    } else {
      // Legacy record with prFull > 0 but no thMarks/prMarks split saved: evaluate total via theory fallback ONLY if prMarks also absent
      thMarks = parseRawMark(raw.obtained !== undefined ? raw.obtained : raw.marks);
    }
  }

  if (hasPr) {
    if (hasExplicitPrMarks) {
      prMarks = parseRawMark(raw.prMarks, raw.isAbsentPractical);
    } else if (raw.obtained === 'AB' || raw.marks === 'AB') {
      prMarks = 'AB';
    } else if (!hasExplicitThMarks && (raw.obtained !== undefined || raw.marks !== undefined)) {
      // Legacy combined-only record that had no split stored — don't falsely mark PR missing when only legacy `obtained` was stored
      prMarks = null;
    }
  }

  // If legacy record has NO explicit thMarks and NO explicit prMarks, evaluate as single component against totalFullMarks
  const isLegacyCombinedOnly = !hasExplicitThMarks && !hasExplicitPrMarks && (raw.obtained !== undefined || raw.marks !== undefined);
  const evalThFull = isLegacyCombinedOnly ? (thFullMarks + prFullMarks || fallbackTotalFull) : thFullMarks;
  const evalPrFull = isLegacyCombinedOnly ? 0 : prFullMarks;
  const evalHasTh = isLegacyCombinedOnly ? true : hasTh;
  const evalHasPr = isLegacyCombinedOnly ? false : hasPr;
  const evalThPass = isLegacyCombinedOnly ? computeMinPassMarks(evalThFull) : thPassMarks;
  const evalPrPass = isLegacyCombinedOnly ? 0 : prPassMarks;
  const evalThMark = isLegacyCombinedOnly ? parseRawMark(raw.obtained !== undefined ? raw.obtained : raw.marks) : thMarks;
  const evalPrMark = isLegacyCombinedOnly ? null : prMarks;

  const isThMissing = evalHasTh && evalThMark === null;
  const isPrMissing = evalHasPr && evalPrMark === null;
  const isMissing = isThMissing || isPrMissing;

  const calc = calculateSubjectResult(
    subjectName.replace(/\s+/g, ''),
    subjectName,
    {
      theoryMarks: evalThMark,
      practicalMarks: evalPrMark,
      isAbsentTheory: evalThMark === 'AB',
      isAbsentPractical: evalPrMark === 'AB',
    },
    {
      hasTh: evalHasTh,
      hasPr: evalHasPr,
      thFullMarks: evalThFull,
      prFullMarks: evalPrFull,
      thPassMarks: evalThPass,
      prPassMarks: evalPrPass,
    }
  );

  const isAbsent = evalThMark === 'AB' || evalPrMark === 'AB';
  const isNg = !isMissing && calc.isNg;
  const passed = !isMissing && !calc.isNg && !calc.isIncomplete;

  const totalObtained: number | 'AB' | null = isMissing
    ? null
    : (isAbsent && calc.totalObtainedMarks === null
        ? 'AB'
        : (calc.totalObtainedMarks !== null ? calc.totalObtainedMarks : null));

  const displayObtained = isMissing
    ? '-'
    : (totalObtained === 'AB' || totalObtained === null ? 'AB' : String(totalObtained));

  const finalGrade = isMissing ? '-' : calc.subjectGrade;
  const gradePoint = isMissing || isNg ? 0.0 : calc.subjectGradePoint;
  const gradePointDisplay = isMissing || isNg ? '-' : calc.subjectGradePoint.toFixed(2);

  return {
    subjectName,
    hasTh: evalHasTh,
    hasPr: evalHasPr,
    thFullMarks: evalThFull,
    prFullMarks: evalPrFull,
    thPassMarks: evalThPass,
    prPassMarks: evalPrPass,
    totalFullMarks: calc.totalFullMarks,
    thMarks: evalThMark,
    prMarks: evalPrMark,
    totalObtained,
    displayObtained,
    theoryGrade: isMissing && isThMissing ? '-' : calc.theoryGrade,
    practicalGrade: isMissing && isPrMissing ? '-' : calc.practicalGrade,
    finalGrade,
    gradePoint,
    gradePointDisplay,
    isNg,
    isAbsent,
    isMissing,
    passed,
    failureReasons: calc.failureReasons,
    raw: calc,
  };
}

/**
 * Evaluates a full StudentResult object canonically using `nepalGradingEngine.ts`.
 * Strictly enforces:
 * - 35% independent TH/PR passing threshold
 * - Any subject NG -> overallStatus = 'NG', overallGpa = null (display '-'),
 *   overallPercentage = null (display '-'), failedSubjects populated
 * - Authorized historical rank preserved ONLY when stored rank > 0
 */
export function evaluateStudentResultCanonical(student: any): CanonicalStudentEvaluation {
  const rawSubjects = student?.subjects;
  const subjectEntries: CanonicalSubjectEvaluation[] = Array.isArray(rawSubjects)
    ? rawSubjects
        .filter((item) => item && typeof item === 'object')
        .map((item, idx) => {
          const resolvedName = String(
            item.subjectName || item.subject || item.name || `Subject ${idx + 1}`
          ).trim();
          return evaluateSubjectEntryCanonical(resolvedName, item);
        })
    : Object.entries((rawSubjects && typeof rawSubjects === 'object' ? rawSubjects : {}) as Record<string, any>).map(
        ([name, val]) => evaluateSubjectEntryCanonical(name, val)
      );

  const subjectMap: Record<string, CanonicalSubjectEvaluation> = {};
  subjectEntries.forEach((entry) => {
    subjectMap[entry.subjectName] = entry;
  });

  const hasMissingSubjects = subjectEntries.length === 0 || subjectEntries.some((s) => s.isMissing);
  const aggregate = calculateAggregateResult(
    student?.class || '10',
    subjectEntries.map((s) => s.raw)
  );

  const failedSubjects = subjectEntries
    .filter((s) => s.isNg)
    .map((s) => s.subjectName);

  // Determine canonical overall status:
  // If any subject is NG, overall status MUST be NG even if another subject is incomplete
  let overallStatus: CanonicalStudentEvaluation['overallStatus'];
  if (failedSubjects.length > 0 || aggregate.overallStatus === 'NG' || aggregate.isNg) {
    overallStatus = 'NG';
  } else if (hasMissingSubjects || aggregate.isIncomplete) {
    overallStatus = 'INCOMPLETE';
  } else {
    overallStatus = aggregate.overallStatus;
  }

  const isNg = overallStatus === 'NG';
  const isComplete = !hasMissingSubjects && !aggregate.isIncomplete && subjectEntries.length > 0;
  const isPassed = overallStatus === 'PASSED' && isComplete;

  // Owner-confirmed policy:
  // When any subject is NG -> overallGrade = 'NG', overallGpa = null ('-'), overallPercentage = null ('-')
  const overallGrade = isNg
    ? 'NG'
    : (isComplete ? aggregate.overallGrade : '-');

  const overallGpa = isPassed && aggregate.overallGpa !== null
    ? aggregate.overallGpa
    : null;

  const gpaDisplay = overallGpa !== null ? overallGpa.toFixed(2) : '-';

  const overallPercentage = isPassed
    ? aggregate.aggregatePercentage
    : null;

  const percentageDisplay = overallPercentage !== null
    ? `${overallPercentage.toFixed(2)}%`
    : '-';

  // Preserve ONLY explicitly authorized stored historical rank (> 0)
  const rawRank = Number(student?.rank);
  const authorizedHistoricalRank =
    Number.isFinite(rawRank) && rawRank > 0 && student?.rankAuthorized !== false
      ? rawRank
      : null;

  // Resolve personalized remark (immutable snapshot takes strict priority)
  const persistedRemark =
    student?.personalizedRemark ??
    student?.teacherRemark ??
    student?.classTeacherRemark ??
    '';

  const personalizedRemark = resolveStudentRemark(persistedRemark, {
    isComplete,
    evaluatedSubjectCount: subjectEntries.filter((s) => !s.isMissing).length,
    overallStatus,
    aggregatePercentage: isComplete ? aggregate.aggregatePercentage : null,
    aggregateGpa: overallGpa,
    failedSubjects,
  });

  return {
    subjects: subjectEntries,
    subjectMap,
    totalObtained: aggregate.totalObtainedMarks,
    totalFullMarks: aggregate.totalFullMarks,
    overallStatus,
    overallGrade,
    overallGpa,
    gpaDisplay,
    overallPercentage,
    percentageDisplay,
    isPassed,
    isNg,
    isComplete,
    failedSubjects,
    authorizedHistoricalRank,
    personalizedRemark,
    aggregate,
  };
}

/**
 * Hydrates an authoritative StudentResult record from Firestore `resultSummary` + `results` + `exams`
 * without coercing null GPA to 0, fabricating ranks, dropping remarks, or discarding `templateSnapshot`.
 */
export function hydrateAdminStudentResult(
  sum: any,
  matchedSubjects: Record<string, any> = {},
  examDoc?: any
): any {
  const safeSum = sum || {};
  const preservedTemplateSnapshot =
    safeSum.templateSnapshot !== undefined
      ? safeSum.templateSnapshot
      : examDoc?.templateSnapshot !== undefined
      ? examDoc.templateSnapshot
      : null;

  const preservedGpa = safeSum.gpa === undefined ? null : safeSum.gpa;
  const preservedRank = safeSum.rank === undefined ? null : safeSum.rank;

  const hydrated: any = {
    studentUid: safeSum.studentUid || safeSum.studentId,
    studentId: safeSum.studentId,
    permanentStudentId: safeSum.permanentStudentId || safeSum.studentId,
    studentEmis: safeSum.studentEmis || safeSum.emisNumber || '',
    studentName: safeSum.studentName,
    academicYear: safeSum.academicYear || '',
    class: safeSum.class,
    section: safeSum.section || 'A',
    rollNo: safeSum.rollNo ?? '',
    examType: safeSum.examType,
    examId: safeSum.examId,
    subjects: matchedSubjects,
    total: safeSum.total,
    fullTotal: safeSum.fullTotal,
    percentage: safeSum.percentage === undefined ? undefined : safeSum.percentage,
    grade: safeSum.grade,
    gpa: preservedGpa,
    rank: preservedRank,
    published: examDoc ? Boolean(examDoc.published) : Boolean(safeSum.published),
    templateSnapshot: preservedTemplateSnapshot,
  };

  if (safeSum.rollNumberSnapshot !== undefined) {
    hydrated.rollNumberSnapshot = safeSum.rollNumberSnapshot;
  }
  if (safeSum.registrationNo !== undefined || safeSum.regdNo !== undefined) {
    hydrated.registrationNo = safeSum.registrationNo ?? safeSum.regdNo;
  }
  if (safeSum.totalMarks !== undefined) {
    hydrated.totalMarks = safeSum.totalMarks;
  }
  if (safeSum.gpaDisplay !== undefined) {
    hydrated.gpaDisplay = safeSum.gpaDisplay;
  }
  if (safeSum.gpaDisplayText !== undefined) {
    hydrated.gpaDisplayText = safeSum.gpaDisplayText;
  }
  if (typeof safeSum.isNg === 'boolean') {
    hydrated.isNg = safeSum.isNg;
  }
  if (safeSum.overallStatus !== undefined || safeSum.resultStatus !== undefined) {
    hydrated.overallStatus = safeSum.overallStatus ?? safeSum.resultStatus;
  }
  if (safeSum.resultStatus !== undefined) {
    hydrated.resultStatus = safeSum.resultStatus;
  }
  if (Array.isArray(safeSum.failedSubjects)) {
    hydrated.failedSubjects = safeSum.failedSubjects;
  }
  if (typeof safeSum.rankAuthorized === 'boolean') {
    hydrated.rankAuthorized = safeSum.rankAuthorized;
  }
  if (typeof safeSum.isHistoricalSnapshot === 'boolean') {
    hydrated.isHistoricalSnapshot = safeSum.isHistoricalSnapshot;
  } else if (typeof examDoc?.isHistoricalSnapshot === 'boolean') {
    hydrated.isHistoricalSnapshot = examDoc.isHistoricalSnapshot;
  }
  if (safeSum.publishedAt !== undefined || examDoc?.publishedAt !== undefined) {
    hydrated.publishedAt = safeSum.publishedAt ?? examDoc?.publishedAt;
  }
  if (safeSum.personalizedRemark !== undefined) {
    hydrated.personalizedRemark = safeSum.personalizedRemark;
  }
  if (safeSum.teacherRemark !== undefined) {
    hydrated.teacherRemark = safeSum.teacherRemark;
  }
  if (safeSum.classTeacherRemark !== undefined) {
    hydrated.classTeacherRemark = safeSum.classTeacherRemark;
  }
  if (safeSum.remarks !== undefined) {
    hydrated.remarks = safeSum.remarks;
  }
  if (examDoc?.highestMarks !== undefined || safeSum.highestMarks !== undefined) {
    hydrated.highestMarks = examDoc?.highestMarks ?? safeSum.highestMarks;
  }
  if (examDoc?.classAverages !== undefined || safeSum.classAverages !== undefined) {
    hydrated.classAverages = examDoc?.classAverages ?? safeSum.classAverages;
  }
  if (safeSum.behavioralAssessments !== undefined) {
    hydrated.behavioralAssessments = safeSum.behavioralAssessments;
  }
  if (safeSum.traits !== undefined) {
    hydrated.traits = safeSum.traits;
  }

  return hydrated;
}
