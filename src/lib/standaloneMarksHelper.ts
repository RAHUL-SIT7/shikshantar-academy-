/**
 * Standalone Marks Persistence, Aggregation & Test Exam Instance Utilities
 * Fixes DEF-01 (flat per-subject docs aggregated cleanly into per-student subject records),
 * DEF-02 (unique examInstanceId for Standalone Test exams), and DEF-03 (dirty subject tracking).
 */

import { buildCanonicalExamId } from './resultPreparationEngine.js';

export interface AggregatedSubjectMarkRecord {
  subject: string;
  subjectKey: string;
  thMarks: number | 'AB' | null;
  prMarks: number | 'AB' | null;
  hasTh: boolean;
  hasPr: boolean;
  thFull: number;
  prFull: number;
  thPass: number;
  prPass: number;
  marks?: number | 'AB' | null;
  subjectGrade?: string;
  subjectGradePoint?: number;
  isNg?: boolean;
  isIncomplete?: boolean;
  updatedAt?: string;
}

export interface AggregatedStudentExamRecord {
  studentUid: string;
  studentId: string;
  examId?: string;
  subjects: Record<string, AggregatedSubjectMarkRecord>;
  subjectsByNormalizedKey: Record<string, AggregatedSubjectMarkRecord>;
}

export function normalizeSubjectLookupKey(name: string): string {
  return String(name || '')
    .trim()
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase();
}

/**
 * Aggregates flat per-subject Firestore `results` documents (and legacy nested `subjects` docs)
 * into a single per-student map without ever overwriting previously processed subjects or
 * converting missing marks (null/undefined/'') into 0.
 */
export function aggregateFlatResultDocsByStudent(
  rawDocs: Array<Record<string, any>>
): Record<string, AggregatedStudentExamRecord> {
  const byKey: Record<string, AggregatedStudentExamRecord> = {};

  const getOrCreateStudentEntry = (studentUid: string, studentId: string, examId?: string) => {
    const primaryKey = studentUid || studentId;
    if (!primaryKey) return null;
    let entry = byKey[primaryKey] || (studentId ? byKey[studentId] : undefined);
    if (!entry) {
      entry = {
        studentUid: studentUid || studentId,
        studentId: studentId || studentUid,
        examId,
        subjects: {},
        subjectsByNormalizedKey: {},
      };
    }
    byKey[entry.studentUid] = entry;
    if (entry.studentId) {
      byKey[entry.studentId] = entry;
    }
    return entry;
  };

  const normalizeStoredMark = (val: unknown): number | 'AB' | null => {
    if (val === undefined || val === null || val === '') return null;
    if (typeof val === 'string') {
      const t = val.trim();
      if (!t) return null;
      if (t.toUpperCase() === 'AB') return 'AB';
      const n = Number(t);
      return Number.isFinite(n) ? n : null;
    }
    if (typeof val === 'number' && Number.isFinite(val)) {
      return val;
    }
    return null;
  };

  for (const rd of rawDocs) {
    if (!rd || typeof rd !== 'object') continue;
    const studentUid = String(rd.studentUid || '').trim();
    const studentId = String(rd.studentId || rd.permanentStudentId || '').trim();
    const entry = getOrCreateStudentEntry(studentUid, studentId, rd.examId);
    if (!entry) continue;

    // 1. Legacy nested format: rd.subjects = { English: { thMarks, prMarks, ... }, ... }
    if (rd.subjects && typeof rd.subjects === 'object' && !Array.isArray(rd.subjects)) {
      for (const [subjName, sRaw] of Object.entries<any>(rd.subjects)) {
        if (!sRaw || typeof sRaw !== 'object') continue;
        const cleanName = String(sRaw.subject || subjName).trim();
        const normKey = normalizeSubjectLookupKey(sRaw.subjectKey || cleanName);
        const thFull = Number(sRaw.thFull ?? sRaw.thFullMarks ?? 75);
        const prFull = Number(sRaw.prFull ?? sRaw.prFullMarks ?? 0);
        const hasTh = sRaw.hasTh !== undefined ? Boolean(sRaw.hasTh) : thFull > 0;
        const hasPr = sRaw.hasPr !== undefined ? Boolean(sRaw.hasPr) && prFull > 0 : prFull > 0;

        const record: AggregatedSubjectMarkRecord = {
          subject: cleanName,
          subjectKey: String(sRaw.subjectKey || cleanName.replace(/\s+/g, '')),
          thMarks: normalizeStoredMark(sRaw.thMarks ?? sRaw.th),
          prMarks: hasPr ? normalizeStoredMark(sRaw.prMarks ?? sRaw.pr) : null,
          hasTh,
          hasPr,
          thFull: hasTh ? thFull : 0,
          prFull: hasPr ? prFull : 0,
          thPass: hasTh ? Number(sRaw.thPass ?? sRaw.thPassMarks ?? Math.round(thFull * 0.35 * 100) / 100) : 0,
          prPass: hasPr ? Number(sRaw.prPass ?? sRaw.prPassMarks ?? Math.round(prFull * 0.35 * 100) / 100) : 0,
          marks: normalizeStoredMark(sRaw.marks ?? sRaw.total),
          subjectGrade: sRaw.subjectGrade || sRaw.grade,
          subjectGradePoint: typeof sRaw.subjectGradePoint === 'number' ? sRaw.subjectGradePoint : undefined,
          isNg: Boolean(sRaw.isNg),
          isIncomplete: Boolean(sRaw.isIncomplete),
          updatedAt: rd.updatedAt,
        };

        // Do not clobber a newer flat subject record if already populated
        if (!entry.subjectsByNormalizedKey[normKey]) {
          entry.subjects[cleanName] = record;
          entry.subjectsByNormalizedKey[normKey] = record;
        }
      }
    }

    // 2. Authoritative flat per-subject format written by POST /api/results/save-marks
    const flatSubjectName = String(rd.subject || '').trim();
    const flatSubjectKey = String(rd.subjectKey || '').trim();
    if (flatSubjectName || flatSubjectKey) {
      const canonicalName = flatSubjectName || flatSubjectKey;
      const normKey = normalizeSubjectLookupKey(flatSubjectName || flatSubjectKey);
      const normKeyAlt = flatSubjectKey ? normalizeSubjectLookupKey(flatSubjectKey) : normKey;

      const thFull = Number(rd.thFull ?? rd.thFullMarks ?? 75);
      const prFull = Number(rd.prFull ?? rd.prFullMarks ?? 0);
      const hasTh = rd.hasTh !== undefined ? Boolean(rd.hasTh) : thFull > 0;
      const hasPr = rd.hasPr !== undefined ? Boolean(rd.hasPr) && prFull > 0 : prFull > 0;

      const record: AggregatedSubjectMarkRecord = {
        subject: canonicalName,
        subjectKey: flatSubjectKey || canonicalName.replace(/\s+/g, ''),
        thMarks: normalizeStoredMark(rd.thMarks),
        prMarks: hasPr ? normalizeStoredMark(rd.prMarks) : null,
        hasTh,
        hasPr,
        thFull: hasTh ? thFull : 0,
        prFull: hasPr ? prFull : 0,
        thPass: hasTh ? Number(rd.thPass ?? rd.thPassMarks ?? Math.round(thFull * 0.35 * 100) / 100) : 0,
        prPass: hasPr ? Number(rd.prPass ?? rd.prPassMarks ?? Math.round(prFull * 0.35 * 100) / 100) : 0,
        marks: normalizeStoredMark(rd.marks),
        subjectGrade: rd.subjectGrade,
        subjectGradePoint: typeof rd.subjectGradePoint === 'number' ? rd.subjectGradePoint : undefined,
        isNg: Boolean(rd.isNg),
        isIncomplete: Boolean(rd.isIncomplete),
        updatedAt: rd.updatedAt,
      };

      entry.subjects[canonicalName] = record;
      if (flatSubjectKey && flatSubjectKey !== canonicalName) {
        entry.subjects[flatSubjectKey] = record;
      }
      entry.subjectsByNormalizedKey[normKey] = record;
      entry.subjectsByNormalizedKey[normKeyAlt] = record;
    }
  }

  return byKey;
}

/**
 * Looks up a subject record on an aggregated student entry by exact name or normalized key.
 */
export function lookupAggregatedSubjectRecord(
  studentRecord: AggregatedStudentExamRecord | undefined,
  subjectName: string
): AggregatedSubjectMarkRecord | undefined {
  if (!studentRecord) return undefined;
  if (studentRecord.subjects?.[subjectName]) return studentRecord.subjects[subjectName];
  const compact = subjectName.replace(/\s+/g, '');
  if (studentRecord.subjects?.[compact]) return studentRecord.subjects[compact];
  const norm = normalizeSubjectLookupKey(subjectName);
  return studentRecord.subjectsByNormalizedKey?.[norm];
}

/**
 * Generates a collision-safe unique instance ID for Standalone Test examinations
 * so two Test exams with the exact same display name remain completely independent.
 */
export function generateTestExamInstanceId(): string {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `T${ts}${rand}`;
}

/**
 * Builds the canonical exam ID for Standalone Manual Entry.
 * - Terminal exams: deterministic canonical ID (prevents duplicate terminal exams).
 * - Test exams: includes unique `examInstanceId` so same-name Test exams never collide.
 */
export function buildStandaloneExamId(params: {
  examCategory: 'Test' | 'Terminal';
  examType: string;
  selectedClass: string;
  selectedSection: string;
  academicYear: string;
  testExamInstanceId?: string;
}): string {
  if (params.examCategory === 'Test') {
    const instId = (params.testExamInstanceId || '').trim() || generateTestExamInstanceId();
    return buildCanonicalExamId(
      params.examType,
      params.selectedClass,
      params.selectedSection || 'A',
      params.academicYear,
      { category: 'TEST', instanceId: instId }
    );
  }
  return buildCanonicalExamId(
    params.examType,
    params.selectedClass,
    params.selectedSection || 'A',
    params.academicYear,
    { category: 'TERMINAL' }
  );
}

/**
 * Returns the subset of selected subjects that have at least one changed student mark
 * compared to the last saved baseline snapshot.
 */
export function getDirtySubjectsForSave(
  currentStudents: Array<Record<string, any>>,
  initialSavedMap: Record<string, { th: string; pr: string; absTh: boolean; absPr: boolean }>,
  selectedSubjects: string[]
): string[] {
  return selectedSubjects.filter((subj) =>
    currentStudents.some((std) => {
      const sUid = std.studentUid || std.uid || std.studentId;
      const prev = initialSavedMap[`${sUid}_${subj}`] || { th: '', pr: '', absTh: false, absPr: false };
      const curTh = String(std.subjectMarksTH?.[subj] ?? '');
      const curPr = String(std.subjectMarksPR?.[subj] ?? '');
      const curAbsTh = Boolean(std.subjectAbsentsTH?.[subj]);
      const curAbsPr = Boolean(std.subjectAbsentsPR?.[subj]);
      return curTh !== prev.th || curPr !== prev.pr || curAbsTh !== prev.absTh || curAbsPr !== prev.absPr;
    })
  );
}

export type AutosaveCoordinatorStatus = 'idle' | 'unsaved' | 'saving' | 'saved' | 'error';

export interface StandaloneAutosaveCoordinator {
  markDirty: () => number;
  triggerExplicitSave: () => Promise<boolean>;
  cancelPending: () => void;
  getStatus: () => AutosaveCoordinatorStatus;
  getRevision: () => number;
  isSaving: () => boolean;
  hasPendingWork: () => boolean;
}

/**
 * Serialized 3-second debounce coordinator that prevents overlapping saves,
 * guarantees edits made before or during an in-flight save are never lost when a
 * debounce expires mid-flight, and stops safely without infinite retries on error.
 */
export function createStandaloneAutosaveCoordinator(options: {
  debounceMs?: number;
  onExecuteSave: (meta: { isAutosave: boolean; capturedRevision: number }) => Promise<boolean>;
  onStatusChange?: (status: AutosaveCoordinatorStatus) => void;
  canAutosave?: () => boolean;
}): StandaloneAutosaveCoordinator {
  const debounceMs = typeof options.debounceMs === 'number' && options.debounceMs >= 0 ? options.debounceMs : 3000;
  let revision = 0;
  let status: AutosaveCoordinatorStatus = 'idle';
  let saving = false;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let deferredAutosaveDue = false;
  let deferredExplicitSave = false;

  const setStatus = (next: AutosaveCoordinatorStatus) => {
    status = next;
    options.onStatusChange?.(next);
  };

  const clearTimer = () => {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  };

  const runSave = async (isAutosave: boolean): Promise<boolean> => {
    if (saving) {
      if (isAutosave) {
        deferredAutosaveDue = true;
      } else {
        deferredExplicitSave = true;
      }
      return false;
    }

    const capturedRevision = revision;
    saving = true;
    setStatus('saving');
    let ok = false;

    try {
      ok = await options.onExecuteSave({ isAutosave, capturedRevision });
      if (ok) {
        if (revision !== capturedRevision) {
          setStatus('unsaved');
        } else {
          setStatus('saved');
        }
      } else {
        setStatus('error');
      }
      return ok;
    } catch {
      ok = false;
      setStatus('error');
      return false;
    } finally {
      saving = false;
      if (ok) {
        if (deferredExplicitSave) {
          deferredExplicitSave = false;
          deferredAutosaveDue = false;
          clearTimer();
          void runSave(false);
        } else if (deferredAutosaveDue && (!options.canAutosave || options.canAutosave())) {
          deferredAutosaveDue = false;
          void runSave(true);
        }
      } else {
        // Halt follow-up autosaves on error so we never enter an infinite retry loop
        deferredExplicitSave = false;
        deferredAutosaveDue = false;
      }
    }
  };

  const markDirty = (): number => {
    revision += 1;
    deferredAutosaveDue = false;
    clearTimer();
    setStatus('unsaved');

    if (!options.canAutosave || options.canAutosave()) {
      timerId = setTimeout(() => {
        timerId = null;
        if (saving) {
          deferredAutosaveDue = true;
          return;
        }
        void runSave(true);
      }, debounceMs);
    }

    return revision;
  };

  const triggerExplicitSave = async (): Promise<boolean> => {
    clearTimer();
    deferredAutosaveDue = false;
    return runSave(false);
  };

  const cancelPending = () => {
    clearTimer();
    deferredAutosaveDue = false;
    deferredExplicitSave = false;
  };

  return {
    markDirty,
    triggerExplicitSave,
    cancelPending,
    getStatus: () => status,
    getRevision: () => revision,
    isSaving: () => saving,
    hasPendingWork: () => timerId !== null || deferredAutosaveDue || deferredExplicitSave || status === 'unsaved' || saving,
  };
}
