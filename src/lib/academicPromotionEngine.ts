/**
 * Authoritative Academic Year, Student Enrollment & Promotion Engine
 * Shikshantar Academy School ERP
 *
 * Enforces:
 * 1. Permanent Student Identity (STU-XXXXXX, studentUid, EMIS) decoupling from Academic Enrollment.
 * 2. Academic Enrollment (ENR-YYYY-XXXXXX) immutability across historical Bikram Sambat (B.S.) years.
 * 3. Governed Promotion Outcomes: PROMOTED, RETAINED, TRANSFERRED, GRADUATED, INACTIVE.
 * 4. Duplicate active enrollment & roll number conflict protection.
 * 5. Transactional concurrency control & canonical audit logging.
 * 6. Non-cascading historical preservation (Results, Marksheets, Report Cards, Fees, Ledger).
 */

import { db, auth } from '../firebase';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  query,
  where,
  runTransaction,
  serverTimestamp,
  orderBy,
  deleteField
} from 'firebase/firestore';
import { recordAuditLog } from './auditLogger';
import { getBSYearMonthDate } from './nepaliDate';
import {
  generateNextEnrollmentId,
  getCurrentBSAcademicYear
} from './permanentIdentityEngine';
import { normalizeClass } from './teacherAssignmentEngine';

export type PromotionOutcome =
  | 'PROMOTED'
  | 'RETAINED'
  | 'TRANSFERRED'
  | 'GRADUATED'
  | 'INACTIVE';

export interface AcademicEnrollment {
  id: string; // Document ID (ENR-2083-000001)
  enrollmentId: string; // Immutable unique identifier
  studentUid: string; // Permanent User UID
  studentId: string; // Permanent Student ID (STU-XXXXXX)
  permanentStudentId?: string;
  emisNumber?: string;
  studentName: string;
  academicYear: string; // e.g. "2083-2084 B.S." or "2083"
  bsYear: number; // e.g. 2083
  class: string; // e.g. "6"
  section: string; // e.g. "A"
  roll: string; // e.g. "7"
  rollNumber: string; // e.g. "7"
  status: 'active' | 'promoted' | 'retained' | 'transferred' | 'graduated' | 'inactive';
  promotionOutcome?: PromotionOutcome;
  sourceEnrollmentId?: string;
  sourceAcademicYear?: string;
  sourceClass?: string;
  sourceSection?: string;
  sourceRoll?: string;
  remarks?: string;
  enrolledAt?: any;
  createdAt: string;
  createdBy: string;
  createdByName?: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface PromotionCandidate {
  studentUid: string;
  studentId: string;
  permanentStudentId?: string;
  emisNumber?: string;
  studentName: string;
  gender?: string;
  currentClass: string;
  currentSection: string;
  currentRoll: string;
  currentStatus: string;
  sourceAcademicYear: string;
  sourceEnrollmentId?: string;
  targetAcademicYear: string;
  targetClass: string;
  targetSection: string;
  targetRoll: string;
  proposedOutcome: PromotionOutcome;
  alreadyEnrolledInTargetYear: boolean;
  existingTargetEnrollment?: AcademicEnrollment;
  hasRollConflict?: boolean;
  rollConflictMessage?: string;
  examRank?: number;
  examPercentage?: number;
  examGpa?: number;
  examTotalMarks?: number;
  examBasisLabel?: string;
}

export interface PromotionBatchResult {
  totalSelected: number;
  promotedCount: number;
  retainedCount: number;
  transferredCount: number;
  graduatedCount: number;
  skippedCount: number;
  failedCount: number;
  errors: { studentUid: string; studentName: string; error: string }[];
  details: {
    studentUid: string;
    studentName: string;
    outcome: PromotionOutcome;
    enrollmentId?: string;
    status: 'SUCCESS' | 'SKIPPED' | 'FAILED';
    message: string;
  }[];
}

export const CANONICAL_CLASS_ORDER = [
  'Play Group',
  'Nursery',
  'LKG',
  'UKG',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '10'
];

/**
 * Returns available Bikram Sambat (B.S.) academic years for selection.
 * Supports custom Admin-managed academic years from Firestore when provided.
 */
export function getAvailableAcademicYears(customYears?: any[]): { id: string; name: string; bsYear: number; isCurrent: boolean; status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED' }[] {
  if (customYears && customYears.length > 0) {
    return customYears.map(y => ({
      id: y.academicYearId || y.id || String(y.bsYear),
      name: y.displayTitle || `${y.bsYear} BS`,
      bsYear: Number(y.bsYear) || parseInt(y.id, 10) || 2083,
      isCurrent: Boolean(y.isCurrent),
      status: (y.status === 'ARCHIVED' || y.status === 'INACTIVE' ? y.status : 'ACTIVE') as 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'
    })).sort((a, b) => b.bsYear - a.bsYear);
  }

  return [];
}

/**
 * Derives next class in the academic progression
 */
export function getNextAcademicClass(currentClass: string): { nextClass: string; isGraduated: boolean } {
  const norm = normalizeClass(currentClass).toLowerCase();
  const idx = CANONICAL_CLASS_ORDER.findIndex(c => c.toLowerCase() === norm);
  
  if (idx === -1) {
    return { nextClass: currentClass, isGraduated: false };
  }
  if (idx === CANONICAL_CLASS_ORDER.length - 1) {
    return { nextClass: 'Graduated', isGraduated: true };
  }
  return { nextClass: CANONICAL_CLASS_ORDER[idx + 1], isGraduated: false };
}

/**
 * Returns the valid target classes selectable for a given source class.
 * School Governance Rules:
 * 1. Only Class 10 students can transition to "Graduated" (Alumni).
 * 2. Students below Class 8 (Play Group .. Class 7) may promote to the next class or jump forward up to Class 8,
 *    but CANNOT jump into Class 9 or Class 10 without completing Class 8.
 * 3. Class 8 students can only promote to Class 9 (no jump to Class 10 or Graduated).
 * 4. Class 9 students can only promote to Class 10 (no jump to Graduated).
 * 5. Backward class selection (< currentClass) is prohibited.
 */
export function getAllowedTargetClassesForSource(
  sourceClass: string,
  options?: { includeRetained?: boolean }
): string[] {
  const normSource = normalizeClass(sourceClass);
  const sourceIdx = CANONICAL_CLASS_ORDER.findIndex(
    c => c.toLowerCase() === normSource.toLowerCase()
  );
  const class8Idx = CANONICAL_CLASS_ORDER.findIndex(c => c === '8');

  if (sourceIdx === -1) {
    return [normSource];
  }

  const allowed: string[] = [];
  if (options?.includeRetained) {
    allowed.push(CANONICAL_CLASS_ORDER[sourceIdx]);
  }

  if (normSource === '10') {
    allowed.push('Graduated');
  } else if (normSource === '9') {
    allowed.push('10');
  } else if (normSource === '8') {
    allowed.push('9');
  } else if (sourceIdx < class8Idx) {
    for (let i = sourceIdx + 1; i <= class8Idx; i++) {
      allowed.push(CANONICAL_CLASS_ORDER[i]);
    }
  }

  return allowed;
}

/**
 * Returns the valid governed promotion outcomes for a given source class.
 * Only Class 10 students may be marked GRADUATED; classes < 10 use PROMOTED, RETAINED, TRANSFERRED, or INACTIVE.
 */
export function getAllowedOutcomesForSourceClass(sourceClass: string): PromotionOutcome[] {
  const normSource = normalizeClass(sourceClass);
  if (normSource === '10') {
    return ['GRADUATED', 'RETAINED', 'TRANSFERRED', 'INACTIVE'];
  }
  return ['PROMOTED', 'RETAINED', 'TRANSFERRED', 'INACTIVE'];
}

/**
 * Authoritatively validates a single student's academic year & class promotion transition.
 */
export function validatePromotionTransition(params: {
  sourceBsYear: number;
  targetBsYear: number;
  sourceClass: string;
  targetClass: string;
  proposedOutcome: PromotionOutcome;
}): { valid: boolean; error?: string } {
  const { sourceBsYear, targetBsYear, sourceClass, targetClass, proposedOutcome } = params;

  if (!sourceBsYear || !targetBsYear) {
    return { valid: false, error: 'Valid Bikram Sambat (B.S.) source and target academic years are required.' };
  }
  if (targetBsYear !== sourceBsYear + 1) {
    if (targetBsYear === sourceBsYear) {
      return {
        valid: false,
        error: `Source year (${sourceBsYear} BS) and Target year (${targetBsYear} BS) cannot be the same.`
      };
    }
    if (targetBsYear < sourceBsYear) {
      return {
        valid: false,
        error: `Backward academic year promotion from ${sourceBsYear} BS to ${targetBsYear} BS is prohibited.`
      };
    }
    return {
      valid: false,
      error: `Invalid academic year jump (${sourceBsYear} BS → ${targetBsYear} BS). Academic promotion can only advance by +1 academic year (${sourceBsYear} BS → ${sourceBsYear + 1} BS).`
    };
  }

  const normSource = normalizeClass(sourceClass);
  const rawTarget = String(targetClass || '').trim();
  const isGraduatedTarget = /^graduated/i.test(rawTarget);
  const normTarget = isGraduatedTarget ? 'Graduated' : normalizeClass(rawTarget);

  const sourceIdx = CANONICAL_CLASS_ORDER.findIndex(
    c => c.toLowerCase() === normSource.toLowerCase()
  );
  const targetIdx = CANONICAL_CLASS_ORDER.findIndex(
    c => c.toLowerCase() === normTarget.toLowerCase()
  );
  const class8Idx = CANONICAL_CLASS_ORDER.findIndex(c => c === '8');

  if (proposedOutcome === 'GRADUATED') {
    if (normSource !== '10') {
      return {
        valid: false,
        error: `Class ${normSource} students cannot be marked as GRADUATED (Alumni). Only Class 10 students can graduate; Class ${normSource} must promote to Class ${getNextAcademicClass(normSource).nextClass}.`
      };
    }
    return { valid: true };
  }

  if (isGraduatedTarget) {
    return {
      valid: false,
      error:
        normSource === '10'
          ? 'Target class "Graduated" requires the GRADUATED outcome.'
          : `Class ${normSource} students cannot be graduated to Alumni. Only Class 10 students can graduate.`
    };
  }

  if (proposedOutcome === 'RETAINED') {
    if (normTarget.toLowerCase() !== normSource.toLowerCase()) {
      return {
        valid: false,
        error: `RETAINED students must remain in their current class (Class ${normSource}), not Class ${normTarget}.`
      };
    }
    return { valid: true };
  }

  if (proposedOutcome === 'TRANSFERRED' || proposedOutcome === 'INACTIVE') {
    return { valid: true };
  }

  // proposedOutcome === 'PROMOTED'
  if (normSource === '10') {
    return {
      valid: false,
      error: 'Class 10 is the final school class. Select GRADUATED (Passed Out / Alumni) or RETAINED instead of PROMOTED.'
    };
  }

  if (sourceIdx === -1 || targetIdx === -1) {
    return {
      valid: false,
      error: `Invalid class transition from Class ${normSource} to Class ${normTarget}.`
    };
  }

  if (targetIdx <= sourceIdx) {
    return {
      valid: false,
      error: `Cannot promote from Class ${normSource} to Class ${normTarget}. Promoted target class must be higher than current class.`
    };
  }

  if (sourceIdx < class8Idx && targetIdx > class8Idx) {
    return {
      valid: false,
      error: `Class jump from Class ${normSource} to Class ${normTarget} is not permitted. A student may jump up to Class 8, but cannot enter Class 9 or Class 10 without passing Class 8.`
    };
  }

  if (normSource === '8' && normTarget !== '9') {
    return {
      valid: false,
      error: `Students in Class 8 can only be promoted to Class 9 (not Class ${normTarget}).`
    };
  }

  if (normSource === '9' && normTarget !== '10') {
    return {
      valid: false,
      error: `Students in Class 9 can only be promoted to Class 10 (not Class ${normTarget}).`
    };
  }

  return { valid: true };
}

/**
 * Fetches all academic enrollments for a specific student across all years
 */
export async function getStudentAcademicEnrollments(
  studentUidOrId: string
): Promise<AcademicEnrollment[]> {
  const cleanId = (studentUidOrId || '').trim();
  if (!cleanId) return [];

  const list: AcademicEnrollment[] = [];
  const seenIds = new Set<string>();

  try {
    // 1. Query by studentUid
    const qUid = query(
      collection(db, 'student_enrollments'),
      where('studentUid', '==', cleanId)
    );
    const snapUid = await getDocs(qUid);
    snapUid.forEach(d => {
      if (!seenIds.has(d.id)) {
        seenIds.add(d.id);
        list.push({ id: d.id, ...d.data() } as AcademicEnrollment);
      }
    });

    // 2. Query by studentId
    const qSid = query(
      collection(db, 'student_enrollments'),
      where('studentId', '==', cleanId)
    );
    const snapSid = await getDocs(qSid);
    snapSid.forEach(d => {
      if (!seenIds.has(d.id)) {
        seenIds.add(d.id);
        list.push({ id: d.id, ...d.data() } as AcademicEnrollment);
      }
    });

    // Sort descending by bsYear
    list.sort((a, b) => (b.bsYear || 0) - (a.bsYear || 0));
  } catch (err) {
    console.error('Failed to fetch student enrollments:', err);
  }

  return list;
}

/**
 * Loads eligible promotion candidate students for a given source academic context.
 * Automatically computes exam rankings:
 * - Class 8 (BLE by Municipality): Uses 3rd Terminal Examination by default + 100% manual roll editing.
 * - Class 10 (SEE by NEB): Defaults to GRADUATED (Alumni) + references 3rd Terminal rank.
 * - Play Group to Class 7 & Class 9: Uses Final Terminal Examination by default (fallback to 3rd Terminal).
 */
export async function getPromotionCandidates(
  sourceAcademicYear: string,
  sourceClass: string,
  targetAcademicYear: string,
  targetClass?: string,
  sourceSection?: string,
  defaultTargetSection?: string
): Promise<PromotionCandidate[]> {
  const normSourceClass = normalizeClass(sourceClass);
  const sourceBsYearStr = String(getCurrentBSAcademicYear(sourceAcademicYear));
  const targetBsYear = getCurrentBSAcademicYear(targetAcademicYear);

  const blockedStatuses = new Set([
    'deleted',
    'rejected',
    'pending',
    'suspended',
    'blocked',
    'archived',
    'inactive',
    'auth_deleted_pending_finalization',
    'deletion_pending'
  ]);

  // 1. Fetch active students from users collection
  const qUsers = query(
    collection(db, 'users'),
    where('role', '==', 'student')
  );
  const usersSnap = await getDocs(qUsers);
  const candidateUsers: any[] = [];

  usersSnap.forEach(d => {
    const u = d.data();
    const rawStatus = String(u.status || '').trim().toLowerCase();
    const acadStatus = String(u.academicStatus || '').trim().toUpperCase();
    if (
      u.deleted === true ||
      u.isDeleted === true ||
      u.active === false ||
      blockedStatuses.has(rawStatus) ||
      acadStatus === 'TRANSFERRED' ||
      acadStatus === 'GRADUATED'
    ) {
      return;
    }

    const uClass = normalizeClass(u.class || '');
    if (uClass.toLowerCase() === normSourceClass.toLowerCase()) {
      const uSec = String(u.section || 'A').trim().toUpperCase() || 'A';
      if (!sourceSection || sourceSection === 'All' || uSec === sourceSection.trim().toUpperCase()) {
        candidateUsers.push({ id: d.id, ...u });
      }
    }
  });

  // 2. Fetch existing enrollments for target academic year to identify already-promoted students
  const qTargetEnr = query(
    collection(db, 'student_enrollments'),
    where('bsYear', '==', targetBsYear)
  );
  const targetEnrSnap = await getDocs(qTargetEnr);
  const targetEnrByUid: Record<string, AcademicEnrollment> = {};

  targetEnrSnap.forEach(d => {
    const enr = { id: d.id, ...d.data() } as AcademicEnrollment;
    if (enr.studentUid) {
      targetEnrByUid[enr.studentUid] = enr;
    }
  });

  // 3. Fetch exam result summaries to auto-rank roll numbers
  // Class 8 -> BLE conducted by Municipality, so school uses 3rd Terminal Examination by default
  // Class 10 -> SEE conducted by NEB, defaults to GRADUATED
  // Other Classes -> Final Terminal Examination by default (fallback to 3rd Terminal if Final not published)
  const isClass8BLE = normSourceClass === '8';
  const isClass10SEE = normSourceClass === '10';

  const studentExamStats: Record<
    string,
    {
      percentage: number;
      total: number;
      gpa: number;
      explicitRank: number;
      basisLabel: string;
      priority: number;
    }
  > = {};

  try {
    const summarySnap = await getDocs(collection(db, 'resultSummary'));
    summarySnap.forEach(d => {
      const data = d.data();
      const sClass = normalizeClass(String(data.class || ''));
      if (sClass.toLowerCase() !== normSourceClass.toLowerCase()) return;

      // Match academicYear if available on summary
      const rawYear = String(data.academicYear || '');
      if (rawYear && !rawYear.includes(sourceBsYearStr)) {
        return;
      }

      const examTypeRaw = String(data.examType || data.examId || '').toLowerCase();
      const isThirdTerm =
        examTypeRaw.includes('third') ||
        examTypeRaw.includes('3rd') ||
        examTypeRaw.includes('third_terminal');
      const isFinalTerm =
        examTypeRaw.includes('final') ||
        examTypeRaw.includes('annual') ||
        examTypeRaw.includes('final_terminal');

      let priority = 0;
      let basisLabel = '';

      if (isClass8BLE || isClass10SEE) {
        // Class 8 BLE & Class 10 SEE prioritize 3rd Terminal Examination
        if (isThirdTerm) {
          priority = 2;
          basisLabel = isClass8BLE ? '3rd Term (BLE Default)' : '3rd Term (SEE Ref)';
        } else if (isFinalTerm) {
          priority = 1;
          basisLabel = 'Final Exam';
        }
      } else {
        // Normal school classes prioritize Final Terminal Examination, fallback to 3rd Terminal
        if (isFinalTerm) {
          priority = 2;
          basisLabel = 'Final Exam';
        } else if (isThirdTerm) {
          priority = 1;
          basisLabel = '3rd Term (Fallback)';
        }
      }

      if (priority === 0) return;

      const uidKey = String(data.studentUid || '').trim();
      const permIdKey = String(data.permanentStudentId || data.studentId || '').trim();
      const pct = Number(data.percentage || 0);
      const tot = Number(data.total || 0);
      const gpa = Number(data.gpa || 0);
      const explicitRank = Number(data.rank || 0);

      const record = {
        percentage: pct,
        total: tot,
        gpa,
        explicitRank,
        basisLabel,
        priority
      };

      if (uidKey) {
        const existing = studentExamStats[uidKey];
        if (!existing || priority > existing.priority || (priority === existing.priority && pct > existing.percentage)) {
          studentExamStats[uidKey] = record;
        }
      }
      if (permIdKey) {
        const existing = studentExamStats[permIdKey];
        if (!existing || priority > existing.priority || (priority === existing.priority && pct > existing.percentage)) {
          studentExamStats[permIdKey] = record;
        }
      }
    });
  } catch (examErr) {
    console.warn('Could not load exam summaries for auto-rank roll assignment:', examErr);
  }

  // 4. Assemble promotion candidate objects
  const allowedTargets = getAllowedTargetClassesForSource(sourceClass, { includeRetained: false });
  const defaultTargetNext = allowedTargets.includes(targetClass)
    ? targetClass
    : getNextAcademicClass(sourceClass).nextClass;
  const isGraduating = isClass10SEE;

  const candidates: PromotionCandidate[] = candidateUsers.map(u => {
    const existingTarget = targetEnrByUid[u.id];
    const alreadyEnrolled = Boolean(existingTarget);
    const assignedRoll = String(u.rollNumber || u.rollNo || '').trim();
    const currentSec = String(u.section || 'A').trim().toUpperCase() || 'A';
    const resolvedTargetSection = alreadyEnrolled
      ? (existingTarget.section || currentSec)
      : (defaultTargetSection && defaultTargetSection !== 'Keep' ? defaultTargetSection : currentSec);

    const permId = u.permanentStudentId || u.studentId || `STU-${u.id.substring(0, 6)}`;
    const stat = studentExamStats[u.id] || studentExamStats[permId];

    return {
      studentUid: u.id,
      studentId: permId,
      permanentStudentId: u.permanentStudentId || u.studentId,
      emisNumber: u.emisNumber || u.studentEmis || '',
      studentName: u.fullName || u.name || 'Unnamed Student',
      gender: u.gender || '',
      currentClass: normalizeClass(u.class || sourceClass),
      currentSection: currentSec,
      currentRoll: assignedRoll,
      currentStatus: u.academicStatus || u.status || 'active',
      sourceAcademicYear: sourceAcademicYear,
      targetAcademicYear: targetAcademicYear,
      targetClass: alreadyEnrolled ? existingTarget.class : (isGraduating ? 'Graduated' : defaultTargetNext),
      targetSection: resolvedTargetSection,
      targetRoll: alreadyEnrolled
        ? (existingTarget.rollNumber || existingTarget.roll || '')
        : (isGraduating ? '' : assignedRoll),
      proposedOutcome: alreadyEnrolled
        ? (existingTarget.promotionOutcome || 'PROMOTED')
        : (isGraduating ? 'GRADUATED' : 'PROMOTED'),
      alreadyEnrolledInTargetYear: alreadyEnrolled,
      existingTargetEnrollment: existingTarget,
      examPercentage: stat ? Number(stat.percentage.toFixed(2)) : undefined,
      examGpa: stat ? Number(stat.gpa.toFixed(2)) : undefined,
      examTotalMarks: stat ? stat.total : undefined,
      examBasisLabel: stat ? stat.basisLabel : (isClass8BLE ? '3rd Term (Manual/BLE)' : isClass10SEE ? 'SEE (NEB)' : undefined)
    };
  });

  // Compute authoritative examRank (1, 2, 3...) among candidates who have exam scores
  const rankedList = candidates
    .filter(c => c.examPercentage !== undefined && c.examPercentage > 0)
    .sort((a, b) => {
      if ((b.examPercentage || 0) !== (a.examPercentage || 0)) {
        return (b.examPercentage || 0) - (a.examPercentage || 0);
      }
      if ((b.examTotalMarks || 0) !== (a.examTotalMarks || 0)) {
        return (b.examTotalMarks || 0) - (a.examTotalMarks || 0);
      }
      const rA = parseInt(a.currentRoll, 10) || 9999;
      const rB = parseInt(b.currentRoll, 10) || 9999;
      return rA - rB;
    });

  const rankByUid: Record<string, number> = {};
  rankedList.forEach((item, idx) => {
    rankByUid[item.studentUid] = idx + 1;
  });

  candidates.forEach(c => {
    if (rankByUid[c.studentUid]) {
      c.examRank = rankByUid[c.studentUid];
    }
  });

  // Sort candidates by Exam Rank first (1st, 2nd, 3rd...), then by current Roll No numerically
  candidates.sort((a, b) => {
    if (a.examRank !== undefined && b.examRank !== undefined && a.examRank !== b.examRank) {
      return a.examRank - b.examRank;
    }
    if (a.examRank !== undefined && b.examRank === undefined) return -1;
    if (a.examRank === undefined && b.examRank !== undefined) return 1;

    const numA = parseInt(a.currentRoll, 10);
    const numB = parseInt(b.currentRoll, 10);
    if (!isNaN(numA) && !isNaN(numB) && numA !== numB) return numA - numB;
    if (!isNaN(numA) && isNaN(numB)) return -1;
    if (isNaN(numA) && !isNaN(numB)) return 1;
    return a.studentName.localeCompare(b.studentName);
  });

  // Auto-assign targetRoll (1, 2, 3...) per Target Class + Section according to sorted Rank order
  // (while preserving already-enrolled students' existing targetRoll and keeping 100% manual editability)
  const rollCounterByGroup: Record<string, number> = {};
  candidates.forEach(c => {
    if (c.alreadyEnrolledInTargetYear) return;
    if (c.proposedOutcome === 'GRADUATED' || c.proposedOutcome === 'TRANSFERRED' || c.proposedOutcome === 'INACTIVE') {
      c.targetRoll = '';
      return;
    }
    const groupKey = `${normalizeClass(c.targetClass)}_${(c.targetSection || 'A').toUpperCase()}`;
    rollCounterByGroup[groupKey] = (rollCounterByGroup[groupKey] || 0) + 1;
    c.targetRoll = String(rollCounterByGroup[groupKey]);
  });

  return candidates;
}

/**
 * Checks for roll number conflicts in the target class and section
 */
export function validateTargetRollAssignments(
  candidates: PromotionCandidate[]
): { valid: boolean; conflicts: { studentUid: string; studentName: string; roll: string; reason: string }[] } {
  const conflicts: { studentUid: string; studentName: string; roll: string; reason: string }[] = [];
  const assignedInBatch: Record<string, { studentUid: string; studentName: string }> = {};

  candidates.forEach(c => {
    if (c.proposedOutcome === 'TRANSFERRED' || c.proposedOutcome === 'GRADUATED' || c.proposedOutcome === 'INACTIVE') {
      return; // Non-active outcomes don't conflict on class roll
    }

    const cleanRoll = (c.targetRoll || '').trim();
    if (!cleanRoll) return;

    const groupKey = `${normalizeClass(c.targetClass)}_${(c.targetSection || 'A').toUpperCase()}_${cleanRoll}`;
    
    if (assignedInBatch[groupKey]) {
      const prior = assignedInBatch[groupKey];
      conflicts.push({
        studentUid: c.studentUid,
        studentName: c.studentName,
        roll: cleanRoll,
        reason: `Duplicate Roll No. "${cleanRoll}" in Class ${c.targetClass} (Sec ${c.targetSection}) assigned to both "${prior.studentName}" and "${c.studentName}".`
      });
    } else {
      assignedInBatch[groupKey] = { studentUid: c.studentUid, studentName: c.studentName };
    }
  });

  return {
    valid: conflicts.length === 0,
    conflicts
  };
}

/**
 * Synchronizes a promoted/jumped/transferred student's Fee Management profile fields
 * so future billing in AccountAdmin.tsx immediately uses the new targetClass fee structure
 * and excludes TRANSFERRED/GRADUATED students from future active billing.
 */
async function syncPromotedStudentFeeProfiles(candidates: PromotionCandidate[]): Promise<void> {
  try {
    for (const c of candidates) {
      if (!c.studentUid) continue;
      const userRef = doc(db, 'users', c.studentUid);
      if (c.proposedOutcome === 'PROMOTED' || c.proposedOutcome === 'RETAINED') {
        const classChanged = normalizeClass(c.targetClass).toLowerCase() !== normalizeClass(c.currentClass).toLowerCase();
        if (classChanged) {
          // Clear old-class hardcoded fee overrides so AccountAdmin resolves the new class's Fee Structure
          await updateDoc(userRef, {
            monthlyFee: deleteField(),
            examFee: deleteField(),
            computerFee: deleteField(),
            billingHold: false
          }).catch(() => {});
        }
      } else if (
        c.proposedOutcome === 'TRANSFERRED' ||
        c.proposedOutcome === 'GRADUATED' ||
        c.proposedOutcome === 'INACTIVE'
      ) {
        await updateDoc(userRef, {
          academicStatus: c.proposedOutcome,
          billingHold: true
        }).catch(() => {});
      }
    }
  } catch (err) {
    console.warn('Non-fatal warning syncing promoted student fee structure:', err);
  }
}

/**
 * Executes an individual student promotion or status transition inside an atomic transaction
 */
export async function executeSingleStudentPromotion(
  candidate: PromotionCandidate,
  actorUid: string,
  actorRole: string,
  actorName: string = 'Administrator'
): Promise<{ success: boolean; enrollmentId?: string; message: string }> {
  if (!candidate.studentUid) {
    throw new Error('Missing studentUid for promotion.');
  }

  const targetBsYear = getCurrentBSAcademicYear(candidate.targetAcademicYear);
  const now = new Date().toISOString();
  const userRef = doc(db, 'users', candidate.studentUid);

  return await runTransaction(db, async (tx) => {
    const userDoc = await tx.get(userRef);
    if (!userDoc.exists()) {
      throw new Error(`Student record ${candidate.studentUid} not found.`);
    }

    const userData = userDoc.data();
    if (userData.status === 'DELETED' || userData.deleted === true) {
      throw new Error(`Cannot promote deleted student account ${candidate.studentUid}.`);
    }

    const permanentStudentId = userData.permanentStudentId || userData.studentId || candidate.studentId;
    const emisNumber = userData.emisNumber || userData.studentEmis || candidate.emisNumber || '';
    const studentName = userData.fullName || userData.name || candidate.studentName;

    // Verify if an enrollment for this student in targetBsYear already exists
    const enrId = `ENR-${targetBsYear}-${candidate.studentUid.substring(0, 8).toUpperCase()}`;
    const targetEnrRef = doc(db, 'student_enrollments', enrId);
    const existingEnrDoc = await tx.get(targetEnrRef);

    let enrollmentId = enrId;
    let isUpdate = existingEnrDoc.exists();

    if (!isUpdate) {
      // Create new sequence-based enrollment ID
      enrollmentId = await generateNextEnrollmentId(targetBsYear);
    }

    const finalEnrRef = doc(db, 'student_enrollments', enrollmentId);

    // Build target enrollment data based on outcome
    let enrStatus: AcademicEnrollment['status'] = 'active';
    let targetClass = candidate.targetClass;
    let targetSection = candidate.targetSection || 'A';
    let targetRoll = candidate.targetRoll || '';

    if (candidate.proposedOutcome === 'RETAINED') {
      enrStatus = 'retained';
      targetClass = candidate.currentClass;
    } else if (candidate.proposedOutcome === 'TRANSFERRED') {
      enrStatus = 'transferred';
    } else if (candidate.proposedOutcome === 'GRADUATED') {
      enrStatus = 'graduated';
      targetClass = 'Graduated';
    } else if (candidate.proposedOutcome === 'INACTIVE') {
      enrStatus = 'inactive';
    } else {
      enrStatus = 'promoted';
    }

    const enrollmentRecord: AcademicEnrollment = {
      id: enrollmentId,
      enrollmentId,
      studentUid: candidate.studentUid,
      studentId: permanentStudentId,
      permanentStudentId,
      emisNumber,
      studentName,
      academicYear: candidate.targetAcademicYear,
      bsYear: targetBsYear,
      class: targetClass,
      section: targetSection,
      roll: targetRoll,
      rollNumber: targetRoll,
      status: enrStatus,
      promotionOutcome: candidate.proposedOutcome,
      sourceAcademicYear: candidate.sourceAcademicYear,
      sourceClass: candidate.currentClass,
      sourceSection: candidate.currentSection,
      sourceRoll: candidate.currentRoll,
      createdAt: isUpdate && existingEnrDoc.exists() ? existingEnrDoc.data()?.createdAt || now : now,
      createdBy: isUpdate && existingEnrDoc.exists() ? existingEnrDoc.data()?.createdBy || actorUid : actorUid,
      createdByName: actorName,
      updatedAt: now,
      updatedBy: actorUid
    };

    tx.set(finalEnrRef, {
      ...enrollmentRecord,
      enrolledAt: serverTimestamp()
    }, { merge: true });

    // Update user profile current academic context without mutating historical identity
    const userUpdates: any = {
      classAssignedYear: candidate.targetAcademicYear,
      updatedAt: now,
      updatedBy: actorUid
    };

    if (candidate.proposedOutcome === 'PROMOTED' || candidate.proposedOutcome === 'RETAINED') {
      userUpdates.class = targetClass;
      userUpdates.section = targetSection;
      userUpdates.rollNumber = targetRoll;
      userUpdates.rollNo = targetRoll;
      userUpdates.academicStatus = 'ACTIVE';
      userUpdates.billingHold = false;
      if (normalizeClass(targetClass).toLowerCase() !== normalizeClass(candidate.currentClass).toLowerCase()) {
        userUpdates.monthlyFee = deleteField();
        userUpdates.examFee = deleteField();
        userUpdates.computerFee = deleteField();
      }
    } else if (candidate.proposedOutcome === 'TRANSFERRED') {
      userUpdates.academicStatus = 'TRANSFERRED';
      userUpdates.billingHold = true;
    } else if (candidate.proposedOutcome === 'GRADUATED') {
      userUpdates.class = 'Graduated';
      userUpdates.academicStatus = 'GRADUATED';
      userUpdates.billingHold = true;
    } else if (candidate.proposedOutcome === 'INACTIVE') {
      userUpdates.academicStatus = 'INACTIVE';
      userUpdates.billingHold = true;
    }

    tx.update(userRef, userUpdates);

    return {
      success: true,
      enrollmentId,
      message: `Successfully processed ${studentName} -> ${candidate.proposedOutcome} (${targetClass} Sec ${targetSection} Roll ${targetRoll || '-'})`
    };
  });
}

/**
 * Executes bulk academic promotion via the trusted Admin server endpoint (/api/academic/execute-promotion)
 * with atomic transactions, source-year snapshot preservation, and full server-side audit logging.
 */
export async function executePromotionBatch(
  candidates: PromotionCandidate[],
  sourceAcademicYear: string,
  targetAcademicYear: string,
  _actorUid?: string,
  _actorRole?: string,
  _actorName?: string
): Promise<PromotionBatchResult> {
  if (!candidates || candidates.length === 0) {
    throw new Error('Please select at least one student to promote.');
  }

  // 0. Validate Academic Year progression (+1 BS year only) and Class transition rules
  const sourceBsYear = parseInt(String(sourceAcademicYear).match(/\b(20[4-9][0-9])\b/)?.[1] || '0', 10);
  const targetBsYear = parseInt(String(targetAcademicYear).match(/\b(20[4-9][0-9])\b/)?.[1] || '0', 10);
  for (const c of candidates) {
    const check = validatePromotionTransition({
      sourceBsYear,
      targetBsYear,
      sourceClass: c.currentClass,
      targetClass: c.targetClass,
      proposedOutcome: c.proposedOutcome
    });
    if (!check.valid) {
      throw new Error(`${c.studentName || c.studentId}: ${check.error}`);
    }
  }

  // 1. Validate Roll Conflicts client-side before sending
  const rollValidation = validateTargetRollAssignments(candidates);
  if (!rollValidation.valid) {
    const firstConflict = rollValidation.conflicts[0];
    throw new Error(`Roll Assignment Conflict: ${firstConflict.reason}`);
  }

  // 2. Authenticate with Admin Firebase ID Token
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) {
    throw new Error('Administrator authentication required. Please sign in again.');
  }

  const res = await fetch('/api/academic/execute-promotion', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`
    },
    body: JSON.stringify({
      sourceAcademicYear,
      targetAcademicYear,
      candidates: candidates.map(c => ({
        studentUid: c.studentUid,
        studentId: c.studentId,
        permanentStudentId: c.permanentStudentId,
        emisNumber: c.emisNumber,
        studentName: c.studentName,
        currentClass: c.currentClass,
        currentSection: c.currentSection,
        currentRoll: c.currentRoll,
        targetClass: c.targetClass,
        targetSection: c.targetSection,
        targetRoll: c.targetRoll,
        proposedOutcome: c.proposedOutcome
      }))
    })
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload?.error || `Promotion request failed (HTTP ${res.status}).`);
  }

  // 3. Synchronize promoted/jumped/transferred students' fee profiles with their new class fee structure
  await syncPromotedStudentFeeProfiles(candidates);

  return {
    totalSelected: Number(payload.totalSelected || candidates.length),
    promotedCount: Number(payload.promotedCount || 0),
    retainedCount: Number(payload.retainedCount || 0),
    transferredCount: Number(payload.transferredCount || 0),
    graduatedCount: Number(payload.graduatedCount || 0),
    skippedCount: Number(payload.skippedCount || 0),
    failedCount: Number(payload.failedCount || 0),
    errors: Array.isArray(payload.errors) ? payload.errors : [],
    details: Array.isArray(payload.details) ? payload.details : []
  };
}
