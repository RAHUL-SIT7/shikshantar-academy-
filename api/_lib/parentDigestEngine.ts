import crypto from 'crypto';
import type admin from 'firebase-admin';
import {
  buildParentResultDigestEmailContent,
  dispatchResultPublicationEmail,
  getSmtpTransportConfig,
  OFFICIAL_RESULTS_SENDER_EMAIL,
  resolveCanonicalExamCycleKey,
  resolveResultNotificationRecipientEmail,
  type DigestChildEmailEntry,
  type ParentDigestType
} from './auth.js';

export const NON_ELIGIBLE_STUDENT_STATUSES = new Set([
  'DELETED',
  'DELETION_PENDING',
  'AUTH_DELETED_PENDING_FINALIZATION',
  'INACTIVE',
  'SUSPENDED',
  'BLOCKED',
  'REJECTED',
  'PENDING',
  'ARCHIVED',
  'TRANSFERRED',
  'WITHDRAWN',
  'GRADUATED',
  'EXEMPT'
]);

export const NON_ELIGIBLE_ENROLLMENT_STATUSES = new Set([
  'inactive',
  'transferred',
  'withdrawn',
  'graduated',
  'deleted',
  'exempt',
  'blocked',
  'rejected'
]);

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function normalizeClassKey(raw: any): string {
  return String(raw || '').replace(/^Class\s+/i, '').trim().toLowerCase();
}

export function normalizeSectionKey(raw: any): string {
  const s = String(raw || '').replace(/^Section\s+/i, '').trim().toLowerCase();
  return s && s !== 'all' ? s : 'a';
}

export function extractCanonicalYear(data: Record<string, any> | null | undefined): string {
  if (!data || typeof data !== 'object') return '';
  const candidates = [
    data.canonicalAcademicYearId,
    data.academicYearId,
    data.academicYear,
    data.targetAcademicYear,
    data.yearBs,
    data.bsYear
  ];
  for (const c of candidates) {
    const raw = String(c ?? '').trim();
    if (!raw) continue;
    const m = raw.match(/\b(20\d{2}|21\d{2})\b/);
    if (m) return m[1];
  }
  return '';
}

export interface EligibleCycleChild {
  studentUid: string;
  studentIdentifier: string;
  studentName: string;
  guardianName: string;
  guardianEmail: string;
  guardianEmailHash: string;
  className: string;
  classKey: string;
  section: string;
  sectionKey: string;
  academicYear: string;
  examId: string | null;
  examName: string;
  preparationCycle: number;
  isPublished: boolean;
  studentCycleKey: string | null;
}

export interface GuardianDigestEvaluationOutcome {
  guardianEmailHash: string;
  digestId: string | null;
  digestType: ParentDigestType;
  status:
    | 'WAITING_FOR_SIBLINGS'
    | 'ACCEPTED'
    | 'SKIPPED_ALREADY_ACCEPTED'
    | 'BOUNCED'
    | 'FAILED'
    | 'UNCONFIGURED'
    | 'HALTED_UNPUBLISHED';
  retryable: boolean;
  provider: 'resend' | 'smtp' | 'none' | null;
  providerMessageId: string | null;
  providerResponse: string | null;
  error: string | null;
  totalEligibleChildren: number;
  publishedChildrenCount: number;
  pendingChildrenCount: number;
  includedStudentUids: string[];
}

export interface DigestProcessingSummary {
  canonicalExamCycleKeys: string[];
  totalStudents: number;
  acceptedCount: number;
  skippedAlreadyAcceptedCount: number;
  waitingForSiblingsCount: number;
  bouncedCount: number;
  failedCount: number;
  missingEmailCount: number;
  invalidEmailCount: number;
  unconfiguredCount: number;
  guardianDigestsAccepted: number;
  guardianDigestsWaiting: number;
  guardianDigestsFailed: number;
  guardianDigestsBounced: number;
  retryableFailureReasons: string[];
  ambiguousNotificationCount: number;
  ambiguousNotificationRecords: Array<{
    studentUid: string;
    examId: string;
    preparationCycle: number;
    docIds: string[];
  }>;
}

function getProcessingLeaseMs(): number {
  const isTestOrEmulator =
    process.env.NODE_ENV === 'test' || process.env.USE_FIREBASE_EMULATOR === 'true';
  if (isTestOrEmulator && Number(process.env.OUTBOX_PROCESSING_LEASE_MS) > 0) {
    return Math.max(100, Number(process.env.OUTBOX_PROCESSING_LEASE_MS));
  }
  return 2 * 60 * 1000;
}

/**
 * Resolves whether a student is actively eligible for a canonical examination cycle
 * using authoritative Firestore /users and /student_enrollments data.
 * Never invents or infers exemptions — only honors explicit authorized academic statuses.
 */
function resolveStudentCycleEligibility(params: {
  studentUid: string;
  userData: Record<string, any>;
  enrollments: Record<string, any>[];
  canonicalExamYear: string;
  canonicalExamCycleKey: string;
}): {
  eligible: boolean;
  className: string;
  section: string;
} {
  const { userData, enrollments, canonicalExamYear, canonicalExamCycleKey } = params;
  if (!userData || userData.deleted === true || userData.active === false) {
    return { eligible: false, className: '', section: '' };
  }
  const userStatus = String(userData.status || '').trim().toUpperCase();
  if (userStatus && NON_ELIGIBLE_STUDENT_STATUSES.has(userStatus)) {
    return { eligible: false, className: '', section: '' };
  }

  // Explicit authorized exam-cycle exemption flag set by Admin
  if (
    userData.examExemptions &&
    typeof userData.examExemptions === 'object' &&
    userData.examExemptions[canonicalExamCycleKey] === true
  ) {
    return { eligible: false, className: '', section: '' };
  }

  // Check authoritative student_enrollments for this academic year first
  const yearEnrollments = enrollments.filter(
    (e) => extractCanonicalYear(e) === canonicalExamYear
  );
  if (yearEnrollments.length > 0) {
    const activeEnr = yearEnrollments.find((e) => {
      const st = String(e.status || 'active').trim().toLowerCase();
      if (NON_ELIGIBLE_ENROLLMENT_STATUSES.has(st)) return false;
      if (
        e.examExemptions &&
        typeof e.examExemptions === 'object' &&
        e.examExemptions[canonicalExamCycleKey] === true
      ) {
        return false;
      }
      return true;
    });
    if (!activeEnr) {
      // Student has enrollment record(s) for this year, all withdrawn/transferred/inactive/exempt
      return { eligible: false, className: '', section: '' };
    }
    const cls = String(activeEnr.class || activeEnr.targetClass || '').replace(/^Class\s+/i, '').trim();
    const sec = String(activeEnr.section || activeEnr.targetSection || 'A').replace(/^Section\s+/i, '').trim() || 'A';
    return { eligible: Boolean(cls), className: cls, section: sec };
  }

  // Fallback to active student profile on /users matching canonicalExamYear
  const uYear = extractCanonicalYear(userData);
  if (uYear && uYear !== canonicalExamYear) {
    return { eligible: false, className: '', section: '' };
  }
  const uClass = String(userData.class || userData.currentClass || '').replace(/^Class\s+/i, '').trim();
  const uSection = String(userData.section || userData.currentSection || 'A').replace(/^Section\s+/i, '').trim() || 'A';
  if (!uClass) {
    return { eligible: false, className: '', section: '' };
  }
  return { eligible: true, className: uClass, section: uSection };
}

/**
 * Evaluates and dispatches consolidated Nepali-first guardian digests for one or more
 * published exams (supporting single-class publish, multi-class bulk publish, Standalone
 * individual-student publish, late eligibility, Cycle-2+ republication, and sibling-wait unblock).
 */
export async function processParentDigestForExams(params: {
  db: admin.firestore.Firestore;
  eventId: string;
  eventType: string;
  publicationBatchId: string;
  targetExams: Array<{
    examId: string;
    examType?: string;
    className?: string;
    section?: string;
    academicYear?: string;
    preparationCycle?: number;
    studentUids?: string[];
  }>;
  reusableSmtpTransporter?: any;
  forceEvaluateWaitingCycles?: Array<{
    canonicalExamCycleKey: string;
    academicYear: string;
    guardianEmail?: string;
  }>;
}): Promise<DigestProcessingSummary> {
  const { db, eventId, eventType, publicationBatchId, targetExams, reusableSmtpTransporter } = params;

  const summary: DigestProcessingSummary = {
    canonicalExamCycleKeys: [],
    totalStudents: 0,
    acceptedCount: 0,
    skippedAlreadyAcceptedCount: 0,
    waitingForSiblingsCount: 0,
    bouncedCount: 0,
    failedCount: 0,
    missingEmailCount: 0,
    invalidEmailCount: 0,
    unconfiguredCount: 0,
    guardianDigestsAccepted: 0,
    guardianDigestsWaiting: 0,
    guardianDigestsFailed: 0,
    guardianDigestsBounced: 0,
    retryableFailureReasons: [],
    ambiguousNotificationCount: 0,
    ambiguousNotificationRecords: []
  };

  // 1. Load all exams, students, and enrollments once for consistent snapshot evaluation
  const [allExamsSnap, allStudentsSnap, allEnrollmentsSnap] = await Promise.all([
    db.collection('exams').get(),
    db.collection('users').where('role', '==', 'student').get(),
    db.collection('student_enrollments').get()
  ]);

  const examsById = new Map<string, Record<string, any>>();
  for (const eDoc of allExamsSnap.docs) {
    examsById.set(eDoc.id, { id: eDoc.id, ...(eDoc.data() || {}) });
  }

  const enrollmentsByUid = new Map<string, Record<string, any>[]>();
  for (const enrDoc of allEnrollmentsSnap.docs) {
    const ed = enrDoc.data() || {};
    const uid = String(ed.studentUid || '').trim();
    if (!uid) continue;
    if (!enrollmentsByUid.has(uid)) enrollmentsByUid.set(uid, []);
    enrollmentsByUid.get(uid)!.push(ed);
  }

  const studentDocsByUid = new Map<string, Record<string, any>>();
  for (const uDoc of allStudentsSnap.docs) {
    studentDocsByUid.set(uDoc.id, { uid: uDoc.id, ...(uDoc.data() || {}) });
  }

  // 2. Collect affected canonical exam cycles & published trigger students
  interface TriggerStudentRecord {
    studentUid: string;
    studentIdentifier: string;
    studentName: string;
    guardianName: string;
    recipientEmail: string;
    recipientSource: 'guardian' | '';
    emailDiagnosticStatus: string;
    emailDiagnosticReason: string | null;
    examId: string;
    examName: string;
    className: string;
    section: string;
    academicYear: string;
    preparationCycle: number;
    canonicalExamCycleKey: string;
    notificationDocId: string | null;
    ambiguousNotification?: boolean;
  }

  const resolvedNotifTargetCache = new Map<
    string,
    { ambiguous: boolean; docId: string | null; docIds?: string[] }
  >();
  const reportedAmbiguousKeys = new Set<string>();

  const buildCanonicalStudentNotificationDocId = (
    studentUid: string,
    examId: string,
    preparationCycle: number
  ): string => {
    const cycle = Math.max(1, Number(preparationCycle || 1));
    return sha256Hex(JSON.stringify(['RESULT_PUBLISHED', examId, cycle, studentUid]));
  };

  const resolveAuthoritativeStudentNotificationTarget = async (targetParams: {
    studentUid: string;
    examId: string;
    preparationCycle: number;
  }): Promise<{ ambiguous: boolean; docId: string | null; docIds?: string[] }> => {
    const cycle = Math.max(1, Number(targetParams.preparationCycle || 1));
    const cacheKey = `${targetParams.studentUid}__${targetParams.examId}__c${cycle}`;
    const cached = resolvedNotifTargetCache.get(cacheKey);
    if (cached) return cached;

    const existingSnap = await db
      .collection('notifications')
      .where('recipientUid', '==', targetParams.studentUid)
      .get();

    const matchingDocs = existingSnap.docs.filter((doc) => {
      const d = doc.data() || {};
      const isPubType =
        String(d.type || '') === 'RESULT_PUBLISHED' ||
        String(d.eventType || '') === 'RESULT_PUBLISHED';
      if (!isPubType) return false;
      if (String(d.examId || '').trim() !== targetParams.examId) return false;
      const docCycle = Math.max(1, Number(d.preparationCycle || 1));
      return docCycle === cycle;
    });

    if (matchingDocs.length === 1) {
      const res = { ambiguous: false, docId: matchingDocs[0].id };
      resolvedNotifTargetCache.set(cacheKey, res);
      return res;
    }

    if (matchingDocs.length > 1) {
      const docIds = matchingDocs.map((d) => d.id).sort();
      const res = { ambiguous: true, docId: null, docIds };
      resolvedNotifTargetCache.set(cacheKey, res);

      if (!reportedAmbiguousKeys.has(cacheKey)) {
        reportedAmbiguousKeys.add(cacheKey);
        summary.ambiguousNotificationCount++;
        summary.ambiguousNotificationRecords.push({
          studentUid: targetParams.studentUid,
          examId: targetParams.examId,
          preparationCycle: cycle,
          docIds
        });
        console.error(
          `[PARENT DIGEST ENGINE] Ambiguous RESULT_PUBLISHED notification records detected for student=${targetParams.studentUid}, examId=${targetParams.examId}, cycle=${cycle}: ${docIds.join(', ')}`
        );
        await db
          .collection('audit_logs')
          .doc(`ambig_notif_${sha256Hex(cacheKey)}_${Date.now()}`)
          .set({
            action: 'AMBIGUOUS_NOTIFICATION_RECORDS_DETECTED',
            category: 'notification_reconciliation',
            actorUid: 'outbox_worker',
            actorRole: 'system',
            targetType: 'notification',
            targetId: `${targetParams.examId}_${targetParams.studentUid}_c${cycle}`,
            studentUid: targetParams.studentUid,
            examId: targetParams.examId,
            preparationCycle: cycle,
            ambiguousDocIds: docIds,
            result: 'WARNING',
            reason: `Detected ${docIds.length} existing RESULT_PUBLISHED notification documents for (${targetParams.studentUid}, ${targetParams.examId}, cycle ${cycle}); refused silent arbitrary selection.`,
            createdAt: new Date().toISOString()
          })
          .catch(() => {});
      }
      return res;
    }

    // No existing notification record:
    // Preserve legacy deterministic `pub_...` ID when triggered by direct /api/results/publish (`eventType === 'RESULT_PUBLISHED'`),
    // and use canonical (RESULT_PUBLISHED, examId, preparationCycle, studentUid) for batch/standalone/sweep flows.
    const docId =
      eventType === 'RESULT_PUBLISHED'
        ? sha256Hex(JSON.stringify(['RESULT_PUBLISHED', eventId, targetParams.studentUid]))
        : buildCanonicalStudentNotificationDocId(targetParams.studentUid, targetParams.examId, cycle);

    const res = { ambiguous: false, docId };
    resolvedNotifTargetCache.set(cacheKey, res);
    return res;
  };

  const affectedCycles = new Map<
    string,
    {
      canonicalExamCycleKey: string;
      academicYear: string;
      defaultExamName: string;
      affectedGuardianEmails: Set<string>;
      triggerStudentsByUidExam: Map<string, TriggerStudentRecord>;
    }
  >();

  const ensureCycleBucket = (cycleKey: string, academicYear: string, examName: string) => {
    if (!affectedCycles.has(cycleKey)) {
      affectedCycles.set(cycleKey, {
        canonicalExamCycleKey: cycleKey,
        academicYear,
        defaultExamName: examName,
        affectedGuardianEmails: new Set<string>(),
        triggerStudentsByUidExam: new Map<string, TriggerStudentRecord>()
      });
    }
    return affectedCycles.get(cycleKey)!;
  };

  for (const item of targetExams) {
    const examData = examsById.get(item.examId);
    if (!examData) {
      throw new Error(`Fail-closed: Authoritative parent exam ${item.examId} not found.`);
    }
    const isWholeExamPublished = examData.published === true || examData.status === 'PUBLISHED';
    const isPartialPublished = examData.partialPublished === true;
    if (!isWholeExamPublished && !isPartialPublished) {
      // Fail closed if exam was unpublished before a delayed retry ran
      continue;
    }

    const canonicalExamYear = extractCanonicalYear(examData) || extractCanonicalYear(item);
    const canonicalExamClass = normalizeClassKey(examData.class || examData.targetClass || item.className);
    const rawExamSection = String(examData.section || examData.targetSection || item.section || 'All').trim();
    const isAllSectionExam = rawExamSection.toLowerCase() === 'all';
    const canonicalExamSection = normalizeSectionKey(rawExamSection);
    const resolvedExamName = String(examData.name || examData.examType || item.examType || 'Examination').trim();
    const preparationCycle = Math.max(1, Number(examData.preparationCycle || item.preparationCycle || 1));

    if (!canonicalExamYear || !canonicalExamClass) {
      throw new Error(
        `Fail-closed: Authoritative parent exam ${item.examId} metadata incomplete (missing academicYear or class).`
      );
    }

    const canonicalExamCycleKey = resolveCanonicalExamCycleKey({
      academicYear: canonicalExamYear,
      examName: examData.name,
      examType: examData.examType || item.examType,
      terminalExamType: examData.terminalExamType,
      category: examData.category
    });

    const bucket = ensureCycleBucket(canonicalExamCycleKey, canonicalExamYear, resolvedExamName);

    // Determine which students are published in this exam
    const publishedSummariesSnap = await db
      .collection('resultSummary')
      .where('examId', '==', item.examId)
      .where('published', '==', true)
      .get();
    const publishedSummaryUids = new Set<string>();
    for (const sDoc of publishedSummariesSnap.docs) {
      const sd = sDoc.data() || {};
      if (sd.studentUid) publishedSummaryUids.add(String(sd.studentUid).trim());
    }

    const explicitStudentFilter =
      Array.isArray(item.studentUids) && item.studentUids.length > 0
        ? new Set(item.studentUids.map((u) => String(u).trim()).filter(Boolean))
        : null;

    for (const [studentUid, uData] of studentDocsByUid.entries()) {
      if (explicitStudentFilter && !explicitStudentFilter.has(studentUid)) continue;

      const elig = resolveStudentCycleEligibility({
        studentUid,
        userData: uData,
        enrollments: enrollmentsByUid.get(studentUid) || [],
        canonicalExamYear,
        canonicalExamCycleKey
      });
      if (!elig.eligible) continue;

      // Verify student belongs to this exam's class/section OR has a published resultSummary in this exam
      const stuClassKey = normalizeClassKey(elig.className);
      const stuSecKey = normalizeSectionKey(elig.section);
      const matchesClassSection =
        stuClassKey === canonicalExamClass && (isAllSectionExam || stuSecKey === canonicalExamSection);
      const hasPublishedSummary = publishedSummaryUids.has(studentUid);

      if (isPartialPublished && !isWholeExamPublished) {
        if (!hasPublishedSummary) continue;
      } else {
        if (!matchesClassSection && !hasPublishedSummary) continue;
      }

      const resolvedEmail = resolveResultNotificationRecipientEmail(uData);
      const cleanClassLabel = String(examData.class || item.className || elig.className || '').replace(/^Class\s+/i, '').trim();
      const notifTarget = await resolveAuthoritativeStudentNotificationTarget({
        studentUid,
        examId: item.examId,
        preparationCycle
      });

      const rec: TriggerStudentRecord = {
        studentUid,
        studentIdentifier: String(uData.permanentStudentId || uData.studentId || studentUid).trim(),
        studentName: String(uData.fullName || uData.name || 'Student').trim(),
        guardianName: String(uData.guardianName || uData.fatherName || uData.motherName || 'Parent / Guardian').trim(),
        recipientEmail: resolvedEmail.email,
        recipientSource: resolvedEmail.source,
        emailDiagnosticStatus: resolvedEmail.diagnosticStatus,
        emailDiagnosticReason: resolvedEmail.diagnosticReason,
        examId: item.examId,
        examName: resolvedExamName,
        className: cleanClassLabel,
        section: rawExamSection,
        academicYear: canonicalExamYear,
        preparationCycle,
        canonicalExamCycleKey,
        notificationDocId: notifTarget.docId,
        ambiguousNotification: notifTarget.ambiguous
      };

      bucket.triggerStudentsByUidExam.set(`${item.examId}__${studentUid}`, rec);
      if (resolvedEmail.email) {
        bucket.affectedGuardianEmails.add(resolvedEmail.email);
      }
    }
  }

  // Also include any explicitly requested waiting cycles (e.g., from /api/internal/process-outbox re-evaluation)
  if (Array.isArray(params.forceEvaluateWaitingCycles)) {
    for (const wc of params.forceEvaluateWaitingCycles) {
      if (!wc.canonicalExamCycleKey || !wc.academicYear) continue;
      const bucket = ensureCycleBucket(wc.canonicalExamCycleKey, wc.academicYear, 'Examination');
      if (wc.guardianEmail) {
        bucket.affectedGuardianEmails.add(wc.guardianEmail.trim().toLowerCase());
      }
    }
  }

  summary.canonicalExamCycleKeys = Array.from(affectedCycles.keys());

  const smtpConfig = getSmtpTransportConfig();

  // Helper to upsert per-student notification doc transactionally with canonical identity & retry metadata
  const upsertStudentNotification = async (
    rec: {
      studentUid: string;
      studentName: string;
      guardianName: string;
      className: string;
      section: string;
      examId: string;
      examName: string;
      academicYear: string;
      preparationCycle: number;
      canonicalExamCycleKey: string;
      recipientSource: string;
      emailDiagnosticStatus: string;
      notificationDocId: string | null;
      ambiguousNotification?: boolean;
    },
    statusFields: {
      emailStatus: string;
      emailProvider: string | null;
      emailMessageId: string | null;
      emailProviderResponse: string | null;
      emailDeliveryConfirmed: boolean;
      emailError: string | null;
      emailErrorCode?: string | null;
      emailRetryable?: boolean;
      emailAttempts?: number | null;
      emailMaxAttempts?: number | null;
      emailNextRetryAt?: string | null;
      digestId?: string | null;
      digestType?: ParentDigestType | null;
      pendingSiblingsCount?: number;
      onlyIfExists?: boolean;
    }
  ) => {
    if (!rec.notificationDocId || rec.ambiguousNotification) {
      return;
    }
    const notifRef = db.collection('notifications').doc(rec.notificationDocId);
    const isRepublish = rec.preparationCycle > 1;

    const localized = buildParentResultDigestEmailContent({
      guardianName: rec.guardianName,
      children: [
        {
          studentName: rec.studentName,
          className: rec.className,
          section: rec.section,
          examName: rec.examName,
          academicYear: rec.academicYear,
          preparationCycle: rec.preparationCycle,
          isRepublish
        }
      ],
      digestType: statusFields.digestType || (isRepublish ? 'REPUBLISH' : 'PRIMARY')
    });

    const title = `Result Published — ${rec.examName}`;
    const message = isRepublish
      ? `Dear ${rec.studentName}, your updated result for ${rec.examName} (Class ${rec.className}, ${rec.academicYear} BS) has been officially republished by Shikshantar Academy.`
      : `Dear ${rec.studentName}, your result for ${rec.examName} (Class ${rec.className}, ${rec.academicYear} BS) has been officially published by Shikshantar Academy.`;

    const studentCycleKey = `${rec.examId}_c${rec.preparationCycle}_${rec.studentUid}`;

    await db.runTransaction(async (txn) => {
      const existingSnap = await txn.get(notifRef);
      if (statusFields.onlyIfExists && !existingSnap.exists) {
        return;
      }
      const existing = existingSnap.exists ? existingSnap.data() || {} : {};
      // Prevent stale out-of-order workers from regressing an ACCEPTED notification back to pending/failed
      if (
        existing.emailStatus === 'ACCEPTED' &&
        statusFields.emailStatus !== 'ACCEPTED' &&
        statusFields.emailStatus !== 'HALTED_UNPUBLISHED'
      ) {
        return;
      }

      const nowTs = new Date().toISOString();
      const resolvedAttempts =
        statusFields.emailAttempts !== undefined
          ? statusFields.emailAttempts
          : typeof existing.emailAttempts === 'number'
          ? existing.emailAttempts
          : 0;
      const resolvedMaxAttempts =
        statusFields.emailMaxAttempts !== undefined
          ? statusFields.emailMaxAttempts
          : typeof existing.emailMaxAttempts === 'number'
          ? existing.emailMaxAttempts
          : 5;

      txn.set(
        notifRef,
        {
          notificationId: rec.notificationDocId,
          recipientUid: rec.studentUid,
          recipientRole: 'student',
          type: 'RESULT_PUBLISHED',
          eventType: 'RESULT_PUBLISHED',
          eventId: existing.eventId || eventId,
          initialEventId: existing.initialEventId || existing.eventId || eventId,
          publicationBatchId,
          examId: rec.examId,
          examName: rec.examName,
          canonicalExamCycleKey: rec.canonicalExamCycleKey,
          preparationCycle: rec.preparationCycle,
          studentCycleKey,
          digestId: statusFields.digestId ?? existing.digestId ?? null,
          digestType: statusFields.digestType ?? existing.digestType ?? null,
          pendingSiblingsCount: statusFields.pendingSiblingsCount ?? 0,
          title,
          message,
          studentName: rec.studentName,
          class: rec.className,
          section: rec.section || 'All',
          academicYearId: rec.academicYear,
          academicYear: rec.academicYear,
          link: '/result',
          languageDefault: 'ne',
          localizedNotice: {
            ne: localized.nepaliNotice,
            en: localized.englishNotice
          },
          recipientEmailSource: rec.recipientSource || null,
          recipientEmailDiagnosticStatus: rec.emailDiagnosticStatus || null,
          read: existing.read === true ? true : false,
          readAt: existing.readAt || null,
          deliveryConfirmed: false,
          emailStatus: statusFields.emailStatus,
          emailProvider: statusFields.emailProvider,
          emailMessageId: statusFields.emailMessageId,
          emailProviderResponse: statusFields.emailProviderResponse,
          emailDeliveryConfirmed: statusFields.emailDeliveryConfirmed,
          emailError: statusFields.emailError,
          emailErrorCode: statusFields.emailErrorCode ?? null,
          emailRetryable: Boolean(statusFields.emailRetryable),
          emailAttempts: resolvedAttempts,
          emailMaxAttempts: resolvedMaxAttempts,
          emailNextRetryAt: statusFields.emailNextRetryAt ?? null,
          createdAt: existing.createdAt || nowTs,
          updatedAt: nowTs
        },
        { merge: true }
      );
    });
  };

  // 3. Process each canonical exam cycle
  for (const bucket of affectedCycles.values()) {
    const { canonicalExamCycleKey, academicYear, affectedGuardianEmails, triggerStudentsByUidExam } = bucket;

    // 3a. Handle trigger students with missing or invalid guardian emails immediately (zero dispatch attempts)
    for (const rec of triggerStudentsByUidExam.values()) {
      summary.totalStudents++;
      if (!rec.recipientEmail) {
        if (
          rec.emailDiagnosticStatus === 'INVALID_FORMAT' ||
          rec.emailDiagnosticStatus === 'PLACEHOLDER_DOMAIN'
        ) {
          summary.invalidEmailCount++;
          await upsertStudentNotification(rec, {
            emailStatus: 'INVALID_GUARDIAN_EMAIL',
            emailProvider: null,
            emailMessageId: null,
            emailProviderResponse: null,
            emailDeliveryConfirmed: false,
            emailError: rec.emailDiagnosticReason || 'Invalid guardian email address'
          });
        } else {
          summary.missingEmailCount++;
          await upsertStudentNotification(rec, {
            emailStatus: 'NO_GUARDIAN_EMAIL',
            emailProvider: null,
            emailMessageId: null,
            emailProviderResponse: null,
            emailDeliveryConfirmed: false,
            emailError: null
          });
        }
      }
    }

    // 3b. Index all exams belonging to this exact canonicalExamCycleKey across ALL classes/sections
    const cycleExams: Record<string, any>[] = [];
    for (const ex of examsById.values()) {
      const exYear = extractCanonicalYear(ex);
      if (exYear !== academicYear) continue;
      const exCycleKey = resolveCanonicalExamCycleKey({
        academicYear: exYear,
        examName: ex.name,
        examType: ex.examType,
        terminalExamType: ex.terminalExamType,
        category: ex.category
      });
      if (exCycleKey === canonicalExamCycleKey) {
        cycleExams.push(ex);
      }
    }

    // Load published resultSummaries for all cycle exams once
    const publishedSummariesByExamStudent = new Set<string>();
    await Promise.all(
      cycleExams
        .filter((ex) => ex.published === true || ex.status === 'PUBLISHED' || ex.partialPublished === true)
        .map(async (ex) => {
          const snap = await db
            .collection('resultSummary')
            .where('examId', '==', ex.id)
            .where('published', '==', true)
            .get();
          for (const d of snap.docs) {
            const sd = d.data() || {};
            if (sd.studentUid) {
              publishedSummariesByExamStudent.add(`${ex.id}__${String(sd.studentUid).trim()}`);
            }
          }
        })
    );

    // 3c. Evaluate every affected guardian for this examination cycle
    for (const guardianEmail of affectedGuardianEmails) {
      const guardianEmailHash = sha256Hex(guardianEmail);
      const cycleGuardianKey = `${canonicalExamCycleKey}__${guardianEmailHash}`;

      // Resolve ALL active eligible children linked to this verified registered guardian email in this academic year
      const eligibleChildren: EligibleCycleChild[] = [];
      let primaryGuardianName = 'Parent / Guardian';

      for (const [studentUid, uData] of studentDocsByUid.entries()) {
        const resolvedEmail = resolveResultNotificationRecipientEmail(uData);
        if (!resolvedEmail.email || resolvedEmail.email !== guardianEmail) continue;

        const elig = resolveStudentCycleEligibility({
          studentUid,
          userData: uData,
          enrollments: enrollmentsByUid.get(studentUid) || [],
          canonicalExamYear: academicYear,
          canonicalExamCycleKey
        });
        if (!elig.eligible) continue;

        const gName = String(uData.guardianName || uData.fatherName || uData.motherName || '').trim();
        if (gName && primaryGuardianName === 'Parent / Guardian') {
          primaryGuardianName = gName;
        }

        const stuClassKey = normalizeClassKey(elig.className);
        const stuSecKey = normalizeSectionKey(elig.section);

        // Match student to their class/section exam in this canonical examination cycle
        const matchedExam =
          cycleExams.find((ex) => {
            const exClassKey = normalizeClassKey(ex.class || ex.targetClass);
            const rawSec = String(ex.section || ex.targetSection || 'All').trim();
            const isAllSec = rawSec.toLowerCase() === 'all';
            const exSecKey = normalizeSectionKey(rawSec);
            return exClassKey === stuClassKey && (isAllSec || exSecKey === stuSecKey);
          }) || null;

        let isPublished = false;
        let prepCycle = 1;
        let examId: string | null = null;
        let examName = bucket.defaultExamName || 'Examination';

        if (matchedExam) {
          examId = matchedExam.id;
          examName = String(matchedExam.name || matchedExam.examType || examName).trim();
          prepCycle = Math.max(1, Number(matchedExam.preparationCycle || 1));
          const wholePublished = matchedExam.published === true || matchedExam.status === 'PUBLISHED';
          const partialPublished = matchedExam.partialPublished === true;
          const hasPublishedSummary = publishedSummariesByExamStudent.has(`${matchedExam.id}__${studentUid}`);

          if (wholePublished) {
            // Whole-class published: confirm either resultSummary exists OR no incomplete block
            isPublished = hasPublishedSummary || matchedExam.published === true;
          } else if (partialPublished && hasPublishedSummary) {
            isPublished = true;
          }
        }

        eligibleChildren.push({
          studentUid,
          studentIdentifier: String(uData.permanentStudentId || uData.studentId || studentUid).trim(),
          studentName: String(uData.fullName || uData.name || 'Student').trim(),
          guardianName: gName || primaryGuardianName,
          guardianEmail,
          guardianEmailHash,
          className: elig.className,
          classKey: stuClassKey,
          section: elig.section,
          sectionKey: stuSecKey,
          academicYear,
          examId,
          examName,
          preparationCycle: prepCycle,
          isPublished,
          studentCycleKey: examId ? `${examId}_c${prepCycle}_${studentUid}` : null
        });
      }

      // Deterministic ordering by class then student name for clean consolidated table
      eligibleChildren.sort((a, b) => {
        const clsCmp = a.className.localeCompare(b.className, undefined, { numeric: true });
        if (clsCmp !== 0) return clsCmp;
        return a.studentName.localeCompare(b.studentName);
      });

      const publishedChildren = eligibleChildren.filter((c) => c.isPublished && c.examId && c.studentCycleKey);
      const pendingChildren = eligibleChildren.filter((c) => !c.isPublished);

      if (publishedChildren.length === 0) {
        // If all target exams were unpublished before a retry/sweep ran, transition any open digest cleanly to HALTED_UNPUBLISHED
        const openDigestsSnap = await db
          .collection('guardian_email_digests')
          .where('cycleGuardianKey', '==', cycleGuardianKey)
          .get();
        for (const dDoc of openDigestsSnap.docs) {
          const dd = dDoc.data() || {};
          const curSt = String(dd.status || '').toUpperCase();
          if (curSt === 'FAILED' || curSt === 'PROCESSING' || curSt === 'WAITING_FOR_SIBLINGS') {
            await dDoc.ref.set(
              {
                status: 'HALTED_UNPUBLISHED',
                retryable: false,
                nextRetryAt: null,
                leaseExpiresAt: null,
                lastError: 'All target examinations were unpublished before email dispatch.',
                updatedAt: new Date().toISOString()
              },
              { merge: true }
            );

            // Keep existing student notifications consistent with the halted digest (without creating new notifications).
            // Because /api/results/unpublish increments exam.preparationCycle from N to N+1 before this sweep runs,
            // match by existing digestId on notifications or fallback to the pre-unpublish cycle N.
            for (const child of eligibleChildren) {
              if (!child.examId) continue;
              const stuNotifsSnap = await db
                .collection('notifications')
                .where('recipientUid', '==', child.studentUid)
                .get();
              const byDigestDoc = stuNotifsSnap.docs.find((doc) => {
                const nd = doc.data() || {};
                const isPubType =
                  String(nd.type || '') === 'RESULT_PUBLISHED' ||
                  String(nd.eventType || '') === 'RESULT_PUBLISHED';
                return (
                  isPubType &&
                  String(nd.examId || '').trim() === child.examId &&
                  String(nd.digestId || '').trim() === dDoc.id
                );
              });
              const haltedCycle = byDigestDoc
                ? Math.max(1, Number(byDigestDoc.data()?.preparationCycle || 1))
                : child.preparationCycle > 1
                ? child.preparationCycle - 1
                : 1;

              const target = await resolveAuthoritativeStudentNotificationTarget({
                studentUid: child.studentUid,
                examId: child.examId,
                preparationCycle: haltedCycle
              });
              if (target.docId && !target.ambiguous) {
                await upsertStudentNotification(
                  {
                    studentUid: child.studentUid,
                    studentName: child.studentName,
                    guardianName: child.guardianName,
                    className: child.className,
                    section: child.section,
                    examId: child.examId,
                    examName: child.examName,
                    academicYear: child.academicYear,
                    preparationCycle: haltedCycle,
                    canonicalExamCycleKey,
                    recipientSource: 'guardian',
                    emailDiagnosticStatus: 'VALID',
                    notificationDocId: target.docId,
                    ambiguousNotification: false
                  },
                  {
                    emailStatus: 'HALTED_UNPUBLISHED',
                    emailProvider: dd.provider || null,
                    emailMessageId: null,
                    emailProviderResponse: dd.providerResponse || null,
                    emailDeliveryConfirmed: false,
                    emailError: 'All target examinations were unpublished before email dispatch.',
                    emailErrorCode: 'HALTED_UNPUBLISHED',
                    emailRetryable: false,
                    emailAttempts: typeof dd.attempts === 'number' ? dd.attempts : undefined,
                    emailMaxAttempts: typeof dd.maxAttempts === 'number' ? dd.maxAttempts : undefined,
                    emailNextRetryAt: null,
                    digestId: dDoc.id,
                    digestType: (dd.digestType || 'PRIMARY') as ParentDigestType,
                    pendingSiblingsCount: 0,
                    onlyIfExists: true
                  }
                );
              }
            }
          }
        }
        continue;
      }

      // Load all existing digest records for this (canonicalExamCycleKey, guardianEmailHash)
      const existingDigestsSnap = await db
        .collection('guardian_email_digests')
        .where('cycleGuardianKey', '==', cycleGuardianKey)
        .get();
      const existingDigests = existingDigestsSnap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) }));

      const primaryDigestId = `digest_${sha256Hex(JSON.stringify([canonicalExamCycleKey, guardianEmail, 'PRIMARY']))}`;
      const primaryDigest = existingDigests.find((d: any) => d.id === primaryDigestId) as any;
      const primaryAlreadyAccepted = primaryDigest?.status === 'ACCEPTED';

      // Collect all studentCycleKeys already ACCEPTED via either digests or publication_email_dispatches
      const alreadyCoveredKeys = new Set<string>();
      for (const d of existingDigests as any[]) {
        if (d.status === 'ACCEPTED' && Array.isArray(d.coveredStudentCycleKeys)) {
          for (const k of d.coveredStudentCycleKeys) alreadyCoveredKeys.add(String(k));
        }
      }

      for (const child of publishedChildren) {
        if (!child.examId || !child.studentCycleKey) continue;
        const cycleSeg = child.preparationCycle > 1 ? `_c${child.preparationCycle}` : '';
        const uidDispatchKey = `${child.examId}${cycleSeg}_${child.studentUid}_${guardianEmail}`.replace(/[^a-zA-Z0-9_-]/g, '_');
        const idDispatchKey = `${child.examId}${cycleSeg}_${child.studentIdentifier || child.studentUid}_${guardianEmail}`.replace(/[^a-zA-Z0-9_-]/g, '_');
        const [uDisp, iDisp] = await Promise.all([
          db.collection('publication_email_dispatches').doc(uidDispatchKey).get(),
          idDispatchKey !== uidDispatchKey
            ? db.collection('publication_email_dispatches').doc(idDispatchKey).get()
            : Promise.resolve(null)
        ]);
        const uSt = String(uDisp.data()?.status || '');
        const iSt = String(iDisp?.data()?.status || '');
        if (uSt === 'ACCEPTED' || uSt === 'SENT' || iSt === 'ACCEPTED' || iSt === 'SENT') {
          alreadyCoveredKeys.add(child.studentCycleKey);
        }
      }

      const uncoveredChildren = publishedChildren.filter(
        (c) => c.studentCycleKey && !alreadyCoveredKeys.has(c.studentCycleKey)
      );

      // Helper to resolve authoritative notification doc ID for any child in this guardian group
      const resolveChildNotificationRecord = async (child: EligibleCycleChild) => {
        const triggerKey = `${child.examId}__${child.studentUid}`;
        const triggerRec = triggerStudentsByUidExam.get(triggerKey);
        if (triggerRec) return triggerRec;
        const notifTarget = await resolveAuthoritativeStudentNotificationTarget({
          studentUid: child.studentUid,
          examId: child.examId!,
          preparationCycle: child.preparationCycle
        });
        return {
          studentUid: child.studentUid,
          studentIdentifier: child.studentIdentifier,
          studentName: child.studentName,
          guardianName: child.guardianName,
          recipientEmail: guardianEmail,
          recipientSource: 'guardian' as const,
          emailDiagnosticStatus: 'VALID',
          emailDiagnosticReason: null,
          examId: child.examId!,
          examName: child.examName,
          className: child.className,
          section: child.section,
          academicYear: child.academicYear,
          preparationCycle: child.preparationCycle,
          canonicalExamCycleKey,
          notificationDocId: notifTarget.docId,
          ambiguousNotification: notifTarget.ambiguous
        };
      };

      // Case A: Everything published for this guardian is already covered
      if (uncoveredChildren.length === 0) {
        summary.skippedAlreadyAcceptedCount += publishedChildren.filter((c) =>
          triggerStudentsByUidExam.has(`${c.examId}__${c.studentUid}`)
        ).length;
        for (const child of publishedChildren) {
          const rec = await resolveChildNotificationRecord(child);
          if (triggerStudentsByUidExam.has(`${child.examId}__${child.studentUid}`)) {
            await upsertStudentNotification(rec, {
              emailStatus: 'ACCEPTED',
              emailProvider: primaryDigest?.provider || null,
              emailMessageId: primaryDigest?.providerMessageId || null,
              emailProviderResponse: primaryDigest?.providerResponse || null,
              emailDeliveryConfirmed: false,
              emailError: null,
              emailErrorCode: null,
              emailRetryable: false,
              emailAttempts: typeof primaryDigest?.attempts === 'number' ? primaryDigest.attempts : 1,
              emailMaxAttempts: typeof primaryDigest?.maxAttempts === 'number' ? primaryDigest.maxAttempts : 5,
              emailNextRetryAt: null,
              digestId: primaryDigestId,
              digestType: 'PRIMARY',
              pendingSiblingsCount: 0
            });
          }
        }
        continue;
      }

      // Case B: Primary digest NOT yet accepted AND at least one eligible sibling is still NOT published -> HOLD!
      if (!primaryAlreadyAccepted && pendingChildren.length > 0) {
        const nowIso = new Date().toISOString();
        const existingBatches: string[] = Array.isArray(primaryDigest?.publicationBatchIds)
          ? primaryDigest.publicationBatchIds
          : [];
        const mergedBatches = Array.from(new Set([...existingBatches, publicationBatchId]));

        await db.collection('guardian_email_digests').doc(primaryDigestId).set(
          {
            digestId: primaryDigestId,
            digestType: 'PRIMARY',
            cycleGuardianKey,
            canonicalExamCycleKey,
            academicYear,
            guardianEmailHash,
            guardianEmail,
            guardianName: primaryGuardianName,
            status: 'WAITING_FOR_SIBLINGS',
            deliveryConfirmed: false,
            retryable: false,
            nextRetryAt: null,
            leaseExpiresAt: null,
            totalEligibleChildrenCount: eligibleChildren.length,
            publishedChildrenCount: publishedChildren.length,
            pendingChildrenCount: pendingChildren.length,
            publishedStudentUids: publishedChildren.map((c) => c.studentUid),
            pendingStudentUids: pendingChildren.map((c) => c.studentUid),
            publishedChildrenSummary: publishedChildren.map((c) => ({
              studentUid: c.studentUid,
              studentName: c.studentName,
              className: c.className,
              section: c.section,
              examId: c.examId,
              examName: c.examName,
              preparationCycle: c.preparationCycle
            })),
            publicationBatchIds: mergedBatches,
            createdAt: primaryDigest?.createdAt || nowIso,
            updatedAt: nowIso
          },
          { merge: true }
        );

        summary.guardianDigestsWaiting++;
        for (const child of publishedChildren) {
          if (triggerStudentsByUidExam.has(`${child.examId}__${child.studentUid}`)) {
            summary.waitingForSiblingsCount++;
          }
          const rec = await resolveChildNotificationRecord(child);
          await upsertStudentNotification(rec, {
            emailStatus: 'DIGEST_PENDING',
            emailProvider: null,
            emailMessageId: null,
            emailProviderResponse: null,
            emailDeliveryConfirmed: false,
            emailError: null,
            emailErrorCode: null,
            emailRetryable: false,
            emailAttempts: 0,
            emailMaxAttempts: 5,
            emailNextRetryAt: null,
            digestId: primaryDigestId,
            digestType: 'PRIMARY',
            pendingSiblingsCount: pendingChildren.length
          });
        }
        continue;
      }

      // Case C: Ready to dispatch! Either:
      //  - PRIMARY digest (all eligible siblings now published — 0 pending!), OR
      //  - REPUBLISH digest (Cycle 2+ correction after primary digest), OR
      //  - SUPPLEMENTAL digest (late-enrolled eligible child published after primary digest)
      let digestType: ParentDigestType = 'PRIMARY';
      let targetDigestId = primaryDigestId;
      if (primaryAlreadyAccepted) {
        const hasRepublish = uncoveredChildren.some((c) => c.preparationCycle > 1);
        digestType = hasRepublish ? 'REPUBLISH' : 'SUPPLEMENTAL';
        const sortedUncoveredKeys = uncoveredChildren
          .map((c) => c.studentCycleKey!)
          .sort();
        targetDigestId = `digest_${sha256Hex(
          JSON.stringify([canonicalExamCycleKey, guardianEmail, digestType, ...sortedUncoveredKeys])
        )}`;
      }

      // Check provider configuration before acquiring send lease
      if (!smtpConfig.configured) {
        const nowIso = new Date().toISOString();
        const errMsg =
          'Email delivery provider is not configured on the server (set RESEND_API_KEY or SMTP_USER + SMTP_PASSWORD).';
        await db.collection('guardian_email_digests').doc(targetDigestId).set(
          {
            digestId: targetDigestId,
            digestType,
            cycleGuardianKey,
            canonicalExamCycleKey,
            academicYear,
            guardianEmailHash,
            guardianEmail,
            guardianName: primaryGuardianName,
            status: 'UNCONFIGURED',
            deliveryConfirmed: false,
            provider: 'none',
            lastError: errMsg,
            totalEligibleChildrenCount: eligibleChildren.length,
            publishedChildrenCount: publishedChildren.length,
            pendingChildrenCount: pendingChildren.length,
            coveredStudentCycleKeys: [],
            updatedAt: nowIso,
            createdAt: nowIso
          },
          { merge: true }
        );
        for (const child of uncoveredChildren) {
          summary.unconfiguredCount++;
          const rec = await resolveChildNotificationRecord(child);
          await upsertStudentNotification(rec, {
            emailStatus: 'UNCONFIGURED',
            emailProvider: 'none',
            emailMessageId: null,
            emailProviderResponse: null,
            emailDeliveryConfirmed: false,
            emailError: errMsg,
            emailErrorCode: 'EMAIL_PROVIDER_NOT_CONFIGURED',
            emailRetryable: false,
            emailNextRetryAt: null,
            digestId: targetDigestId,
            digestType,
            pendingSiblingsCount: 0
          });
        }
        continue;
      }

      // Atomic transactional lease acquisition on guardian_email_digests/{targetDigestId}
      // Enforces idempotency (ACCEPTED/BOUNCED/permanent FAILED), bounded exponential backoff (nextRetryAt),
      // maxAttempts ceiling, and automatic recovery of abandoned PROCESSING leases after worker crash.
      const DEFAULT_DIGEST_MAX_ATTEMPTS = 5;
      const computeDigestNextRetryAtIso = (attempts: number): string => {
        const isLocalTestEnv =
          process.env.NODE_ENV === 'test' || process.env.USE_FIREBASE_EMULATOR === 'true';
        const baseBackoffMs =
          isLocalTestEnv && Number(process.env.OUTBOX_RETRY_BASE_MS) > 0
            ? Number(process.env.OUTBOX_RETRY_BASE_MS)
            : 10000;
        const backoffMs = Math.min(300000, Math.pow(2, Math.max(1, attempts)) * baseBackoffMs);
        return new Date(Date.now() + backoffMs).toISOString();
      };

      const digestRef = db.collection('guardian_email_digests').doc(targetDigestId);
      const leaseMs = getProcessingLeaseMs();
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const leaseExpiresAtIso = new Date(nowMs + leaseMs).toISOString();

      const leaseResult: {
        acquired: boolean;
        reason?: string;
        existingStatus?: string;
        existingProvider?: string | null;
        existingMessageId?: string | null;
        attemptNumber?: number;
        maxAttempts?: number;
      } = await db.runTransaction(async (txn) => {
        const snap = await txn.get(digestRef);
        const cur = snap.exists ? snap.data() || {} : null;
        const resolvedMaxAttempts = Math.max(1, Number(cur?.maxAttempts || DEFAULT_DIGEST_MAX_ATTEMPTS));

        if (cur?.status === 'ACCEPTED') {
          return {
            acquired: false,
            reason: 'ALREADY_ACCEPTED',
            existingStatus: 'ACCEPTED',
            existingProvider: cur.provider || null,
            existingMessageId: cur.providerMessageId || null
          };
        }
        if (cur?.status === 'BOUNCED') {
          return { acquired: false, reason: 'ALREADY_BOUNCED', existingStatus: 'BOUNCED' };
        }
        if (cur?.status === 'FAILED') {
          if (cur.retryable === false) {
            return { acquired: false, reason: 'PERMANENT_FAILURE', existingStatus: 'FAILED' };
          }
          if (Number(cur.attempts || 0) >= resolvedMaxAttempts) {
            return { acquired: false, reason: 'MAX_ATTEMPTS_EXCEEDED', existingStatus: 'FAILED' };
          }
          if (cur.nextRetryAt) {
            const nextRetryMs = Date.parse(String(cur.nextRetryAt));
            if (Number.isFinite(nextRetryMs) && nextRetryMs > nowMs) {
              return { acquired: false, reason: 'RETRY_NOT_DUE', existingStatus: 'FAILED' };
            }
          }
        }
        if (cur?.status === 'PROCESSING') {
          const leaseEndMs = cur.leaseExpiresAt ? Date.parse(String(cur.leaseExpiresAt)) : 0;
          if (Number.isFinite(leaseEndMs) && leaseEndMs > nowMs) {
            return { acquired: false, reason: 'ACTIVE_LEASE', existingStatus: 'PROCESSING' };
          }
          if (Number(cur.attempts || 0) >= resolvedMaxAttempts) {
            txn.set(
              digestRef,
              {
                status: 'FAILED',
                retryable: false,
                nextRetryAt: null,
                leaseExpiresAt: null,
                lastError: 'Maximum digest dispatch attempts exceeded after lease expiration.',
                updatedAt: nowIso
              },
              { merge: true }
            );
            return { acquired: false, reason: 'MAX_ATTEMPTS_EXCEEDED', existingStatus: 'FAILED' };
          }
          // Abandoned PROCESSING lease (crashed worker) -> safely take over!
        }

        const existingBatches: string[] = Array.isArray(cur?.publicationBatchIds)
          ? cur.publicationBatchIds
          : [];
        const mergedBatches = Array.from(new Set([...existingBatches, publicationBatchId]));
        const priorAttempts =
          cur?.status === 'FAILED' || cur?.status === 'PROCESSING' ? Number(cur?.attempts || 0) : 0;
        const nextAttempts = priorAttempts + 1;

        txn.set(
          digestRef,
          {
            digestId: targetDigestId,
            digestType,
            cycleGuardianKey,
            canonicalExamCycleKey,
            academicYear,
            guardianEmailHash,
            guardianEmail,
            guardianName: primaryGuardianName,
            status: 'PROCESSING',
            deliveryConfirmed: false,
            retryable: false,
            nextRetryAt: null,
            attempts: nextAttempts,
            maxAttempts: resolvedMaxAttempts,
            leaseAcquiredAt: nowIso,
            leaseExpiresAt: leaseExpiresAtIso,
            totalEligibleChildrenCount: eligibleChildren.length,
            publishedChildrenCount: publishedChildren.length,
            pendingChildrenCount: pendingChildren.length,
            includedStudentUids: uncoveredChildren.map((c) => c.studentUid),
            publicationBatchIds: mergedBatches,
            createdAt: cur?.createdAt || nowIso,
            updatedAt: nowIso
          },
          { merge: true }
        );
        return { acquired: true, attemptNumber: nextAttempts, maxAttempts: resolvedMaxAttempts };
      });

      if (!leaseResult.acquired) {
        if (leaseResult.reason === 'ALREADY_ACCEPTED') {
          summary.skippedAlreadyAcceptedCount += uncoveredChildren.length;
        }
        continue;
      }

      // Live re-verification right before calling external email provider (Unpublish-before-dispatch protection!)
      const verifiedChildrenToSend: EligibleCycleChild[] = [];
      for (const child of uncoveredChildren) {
        if (!child.examId) continue;
        const freshExamSnap = await db.collection('exams').doc(child.examId).get();
        const freshExam = freshExamSnap.data() || {};
        const stillWholePub = freshExam.published === true || freshExam.status === 'PUBLISHED';
        const stillPartialPub =
          freshExam.partialPublished === true &&
          (await db.collection('resultSummary').doc(`${child.examId}_${child.studentUid}`).get()).data()?.published === true;
        if (stillWholePub || stillPartialPub) {
          verifiedChildrenToSend.push(child);
        }
      }

      if (verifiedChildrenToSend.length === 0) {
        await digestRef.set(
          {
            status: 'HALTED_UNPUBLISHED',
            retryable: false,
            nextRetryAt: null,
            leaseExpiresAt: null,
            lastError: 'All target examinations were unpublished before email dispatch.',
            updatedAt: new Date().toISOString()
          },
          { merge: true }
        );
        for (const child of uncoveredChildren) {
          const rec = await resolveChildNotificationRecord(child);
          await upsertStudentNotification(rec, {
            emailStatus: 'HALTED_UNPUBLISHED',
            emailProvider: null,
            emailMessageId: null,
            emailProviderResponse: null,
            emailDeliveryConfirmed: false,
            emailError: 'All target examinations were unpublished before email dispatch.',
            emailErrorCode: 'HALTED_UNPUBLISHED',
            emailRetryable: false,
            emailAttempts: leaseResult.attemptNumber || 1,
            emailMaxAttempts: leaseResult.maxAttempts || DEFAULT_DIGEST_MAX_ATTEMPTS,
            emailNextRetryAt: null,
            digestId: targetDigestId,
            digestType,
            pendingSiblingsCount: 0,
            onlyIfExists: true
          });
        }
        continue;
      }

      // Build Nepali-first consolidated email (ONLY verified published children of this guardian!)
      const emailChildrenPayload: DigestChildEmailEntry[] = verifiedChildrenToSend.map((c) => ({
        studentName: c.studentName,
        className: c.className,
        section: c.section,
        examName: c.examName,
        academicYear: c.academicYear,
        preparationCycle: c.preparationCycle,
        isRepublish: c.preparationCycle > 1
      }));

      const emailContent = buildParentResultDigestEmailContent({
        guardianName: primaryGuardianName,
        children: emailChildrenPayload,
        digestType
      });

      const outcome = await dispatchResultPublicationEmail({
        toEmail: guardianEmail,
        subject: emailContent.subject,
        text: emailContent.text,
        html: emailContent.html,
        smtpTransporter: reusableSmtpTransporter
      });

      const completedAt = new Date().toISOString();

      if (outcome.ok) {
        const coveredKeys = verifiedChildrenToSend.map((c) => c.studentCycleKey!);
        await digestRef.set(
          {
            status: 'ACCEPTED',
            deliveryConfirmed: false,
            retryable: false,
            nextRetryAt: null,
            provider: outcome.provider,
            senderEmail: outcome.senderEmail,
            providerMessageId: outcome.providerMessageId,
            providerResponse: outcome.providerResponse,
            coveredStudentCycleKeys: coveredKeys,
            coveredChildrenSummary: verifiedChildrenToSend.map((c) => ({
              studentUid: c.studentUid,
              studentName: c.studentName,
              className: c.className,
              section: c.section,
              examId: c.examId,
              examName: c.examName,
              academicYear: c.academicYear,
              preparationCycle: c.preparationCycle
            })),
            leaseExpiresAt: null,
            lastError: null,
            acceptedAt: completedAt,
            updatedAt: completedAt
          },
          { merge: true }
        );

        summary.guardianDigestsAccepted++;
        for (const child of verifiedChildrenToSend) {
          summary.acceptedCount++;
          const cycleSeg = child.preparationCycle > 1 ? `_c${child.preparationCycle}` : '';
          const uidDispatchKey = `${child.examId}${cycleSeg}_${child.studentUid}_${guardianEmail}`.replace(/[^a-zA-Z0-9_-]/g, '_');
          const idDispatchKey = `${child.examId}${cycleSeg}_${child.studentIdentifier || child.studentUid}_${guardianEmail}`.replace(/[^a-zA-Z0-9_-]/g, '_');
          const acceptedDispatchPayload = {
            examId: child.examId,
            canonicalExamCycleKey,
            preparationCycle: child.preparationCycle,
            publicationBatchId,
            digestId: targetDigestId,
            digestType,
            studentUid: child.studentUid,
            studentIdentifier: child.studentIdentifier,
            recipientEmail: guardianEmail,
            recipientSource: 'guardian',
            guardianEmail,
            guardianName: primaryGuardianName,
            studentName: child.studentName,
            className: child.className,
            academicYear: child.academicYear,
            dispatchedByUid: 'outbox_worker',
            senderEmail: outcome.senderEmail,
            status: 'ACCEPTED',
            deliveryConfirmed: false,
            provider: outcome.provider,
            providerMessageId: outcome.providerMessageId,
            providerResponse: outcome.providerResponse,
            acceptedAt: completedAt,
            sentAt: completedAt
          };
          await db.collection('publication_email_dispatches').doc(uidDispatchKey).set(acceptedDispatchPayload, { merge: true });
          if (idDispatchKey !== uidDispatchKey) {
            await db.collection('publication_email_dispatches').doc(idDispatchKey).set(acceptedDispatchPayload, { merge: true });
          }

          const rec = await resolveChildNotificationRecord(child);
          await upsertStudentNotification(rec, {
            emailStatus: 'ACCEPTED',
            emailProvider: outcome.provider,
            emailMessageId: outcome.providerMessageId,
            emailProviderResponse: outcome.providerResponse,
            emailDeliveryConfirmed: false,
            emailError: null,
            emailErrorCode: null,
            emailRetryable: false,
            emailAttempts: leaseResult.attemptNumber || 1,
            emailMaxAttempts: leaseResult.maxAttempts || DEFAULT_DIGEST_MAX_ATTEMPTS,
            emailNextRetryAt: null,
            digestId: targetDigestId,
            digestType,
            pendingSiblingsCount: 0
          });
        }
      } else if (outcome.status === 'BOUNCED') {
        await digestRef.set(
          {
            status: 'BOUNCED',
            deliveryConfirmed: false,
            retryable: false,
            nextRetryAt: null,
            provider: outcome.provider,
            senderEmail: outcome.senderEmail,
            providerMessageId: outcome.providerMessageId,
            providerResponse: outcome.providerResponse,
            leaseExpiresAt: null,
            lastError: outcome.error || 'Recipient mailbox rejected message',
            updatedAt: completedAt
          },
          { merge: true }
        );
        summary.guardianDigestsBounced++;
        for (const child of verifiedChildrenToSend) {
          summary.bouncedCount++;
          const rec = await resolveChildNotificationRecord(child);
          await upsertStudentNotification(rec, {
            emailStatus: 'BOUNCED',
            emailProvider: outcome.provider,
            emailMessageId: outcome.providerMessageId,
            emailProviderResponse: outcome.providerResponse,
            emailDeliveryConfirmed: false,
            emailError: outcome.error || 'Recipient mailbox rejected message',
            emailErrorCode: outcome.errorCode || 'BOUNCED',
            emailRetryable: false,
            emailAttempts: leaseResult.attemptNumber || 1,
            emailMaxAttempts: leaseResult.maxAttempts || DEFAULT_DIGEST_MAX_ATTEMPTS,
            emailNextRetryAt: null,
            digestId: targetDigestId,
            digestType,
            pendingSiblingsCount: 0
          });
        }
      } else {
        const attemptNumber = leaseResult.attemptNumber || 1;
        const maxAttempts = leaseResult.maxAttempts || DEFAULT_DIGEST_MAX_ATTEMPTS;
        const isProviderRetryable = Boolean(outcome.retryable);
        const canRetryAgain = isProviderRetryable && attemptNumber < maxAttempts;
        const nextRetryAtIso = canRetryAgain ? computeDigestNextRetryAtIso(attemptNumber) : null;

        await digestRef.set(
          {
            status: 'FAILED',
            deliveryConfirmed: false,
            retryable: canRetryAgain,
            providerRetryable: isProviderRetryable,
            attempts: attemptNumber,
            maxAttempts,
            nextRetryAt: nextRetryAtIso,
            provider: outcome.provider,
            senderEmail: outcome.senderEmail,
            providerMessageId: null,
            providerResponse: outcome.providerResponse,
            leaseExpiresAt: null,
            lastError: outcome.error || 'Email provider dispatch error',
            errorCode: outcome.errorCode || 'FAILED',
            updatedAt: completedAt
          },
          { merge: true }
        );
        summary.guardianDigestsFailed++;
        if (canRetryAgain) {
          summary.retryableFailureReasons.push(
            `${guardianEmailHash.slice(0, 8)}: ${outcome.errorCode || 'FAILED'} ${outcome.error || 'Transient dispatch error'}`
          );
        }
        for (const child of verifiedChildrenToSend) {
          summary.failedCount++;
          const rec = await resolveChildNotificationRecord(child);
          await upsertStudentNotification(rec, {
            emailStatus: 'FAILED',
            emailProvider: outcome.provider,
            emailMessageId: null,
            emailProviderResponse: outcome.providerResponse,
            emailDeliveryConfirmed: false,
            emailError: outcome.error || 'Email provider dispatch error',
            emailErrorCode: outcome.errorCode || 'FAILED',
            emailRetryable: canRetryAgain,
            emailAttempts: attemptNumber,
            emailMaxAttempts: maxAttempts,
            emailNextRetryAt: nextRetryAtIso,
            digestId: targetDigestId,
            digestType,
            pendingSiblingsCount: 0
          });
        }
      }
    }
  }

  return summary;
}
