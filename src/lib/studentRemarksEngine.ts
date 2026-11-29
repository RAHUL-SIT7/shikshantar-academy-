/**
 * Personalized Student Remarks Engine — Shikshantar Academy
 *
 * Pure, deterministic performance-based remark suggestions grounded ONLY in
 * verified evaluation results. Never fabricates attendance, behaviour,
 * personality traits, or extracurricular achievements.
 */

export interface VerifiedPerformanceForRemark {
  isComplete: boolean;
  evaluatedSubjectCount: number;
  overallStatus: 'PASSED' | 'NG' | 'QUALITATIVE' | 'CAS' | 'INCOMPLETE';
  aggregatePercentage: number | null;
  aggregateGpa: number | null;
  failedSubjects?: string[];
}

export interface RemarkPreset {
  tier: 'EXCELLENT' | 'GOOD' | 'AVERAGE' | 'WEAK';
  label: string;
  text: string;
}

export const PERFORMANCE_REMARK_PRESETS: RemarkPreset[] = [
  {
    tier: 'EXCELLENT',
    label: 'Excellent Performance',
    text: 'Keep it up! Continue your excellent work.',
  },
  {
    tier: 'GOOD',
    label: 'Good Performance',
    text: 'Very good effort. Keep improving.',
  },
  {
    tier: 'AVERAGE',
    label: 'Average Performance',
    text: 'Need more practice to improve your performance.',
  },
  {
    tier: 'WEAK',
    label: 'Weak / Needs Support',
    text: 'Work harder and focus more on your studies.',
  },
];

/**
 * Suggests a factual, performance-based remark from verified marks.
 * Returns an empty string if performance information is incomplete or unavailable
 * so no remark is ever fabricated.
 */
export function suggestStudentRemark(perf: VerifiedPerformanceForRemark): string {
  if (!perf || !perf.isComplete || perf.evaluatedSubjectCount <= 0) {
    return '';
  }

  if (perf.overallStatus === 'INCOMPLETE' || perf.overallStatus === 'QUALITATIVE' || perf.overallStatus === 'CAS') {
    return '';
  }

  if (perf.overallStatus === 'NG') {
    return 'Work harder and focus more on your studies.';
  }

  const pct = typeof perf.aggregatePercentage === 'number' && Number.isFinite(perf.aggregatePercentage)
    ? perf.aggregatePercentage
    : null;
  const gpa = typeof perf.aggregateGpa === 'number' && Number.isFinite(perf.aggregateGpa)
    ? perf.aggregateGpa
    : null;

  if (pct === null && gpa === null) {
    return '';
  }

  if ((pct !== null && pct >= 80) || (pct === null && gpa !== null && gpa >= 3.6)) {
    return 'Keep it up! Continue your excellent work.';
  }
  if ((pct !== null && pct >= 60) || (pct === null && gpa !== null && gpa >= 2.8)) {
    return 'Very good effort. Keep improving.';
  }
  if ((pct !== null && pct >= 45) || (pct === null && gpa !== null && gpa >= 2.0)) {
    return 'Need more practice to improve your performance.';
  }

  return 'Work harder and focus more on your studies.';
}

/**
 * Resolves the authoritative remark to display on a report card.
 * Priority:
 * 1. Explicit persisted remark (immutable snapshot on published results or teacher-edited text)
 * 2. Suggested remark derived strictly from verified complete performance (unless suppressed)
 * Returns empty string if neither exists — never fabricates a remark.
 */
export function resolveStudentRemark(
  persistedRemark: string | null | undefined,
  perf: VerifiedPerformanceForRemark,
  options?: { allowAutoSuggestion?: boolean }
): string {
  const cleaned = typeof persistedRemark === 'string' ? persistedRemark.trim() : '';
  if (cleaned.length > 0) {
    return cleaned;
  }
  if (options?.allowAutoSuggestion === false) {
    return '';
  }
  return suggestStudentRemark(perf);
}
