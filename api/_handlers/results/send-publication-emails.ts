import nodemailer from 'nodemailer';
import {
  applyCorsAndSecurityHeaders,
  verifyVercelCaller,
  getVercelAdminDb,
  getSmtpTransportConfig,
  isUserProfileInactive,
  resolveResultNotificationRecipientEmail,
  buildResultPublicationEmailContent,
  dispatchResultPublicationEmail,
  OFFICIAL_RESULTS_SENDER_EMAIL
} from '../../_lib/auth';

export default async function handler(req: any, res: any) {
  applyCorsAndSecurityHeaders(req, res, 'POST, OPTIONS');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const caller = await verifyVercelCaller(req, res);
    if (!caller) return;
    if (caller.role !== 'admin') {
      return res.status(403).json({ error: 'Forbidden: Administrative privileges required.' });
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const { examId, examType, className, academicYear, students } = body;

    if (!examId || !examType || !className || !Array.isArray(students) || students.length === 0) {
      return res.status(400).json({ error: 'Missing required parameters (examId, examType, className, students array).' });
    }

    const db = getVercelAdminDb();
    const examSnap = await db.collection('exams').doc(String(examId)).get();
    if (!examSnap.exists) {
      return res.status(404).json({ error: 'Examination record not found.' });
    }
    const examData = examSnap.data() || {};
    if (examData.published !== true && examData.status !== 'PUBLISHED') {
      return res.status(400).json({ error: 'Publication notifications can only be sent after the examination is officially published.' });
    }

    const smtpConfig = getSmtpTransportConfig();
    if (!smtpConfig.configured) {
      return res.status(503).json({
        success: false,
        error: 'Email delivery provider is not configured on the server (set RESEND_API_KEY or SMTP_USER + SMTP_PASSWORD).',
        code: 'EMAIL_PROVIDER_NOT_CONFIGURED'
      });
    }

    const reusableSmtpTransporter = smtpConfig.transportOptions
      ? nodemailer.createTransport(smtpConfig.transportOptions as any)
      : undefined;

    const preparationCycle = Math.max(1, Number(examData.preparationCycle || 1));
    const cycleSegment = preparationCycle > 1 ? `_c${preparationCycle}` : '';
    const canonicalAcademicYear = String(
      examData.canonicalAcademicYearId || examData.academicYear || academicYear || ''
    ).trim();
    const canonicalClassName = String(examData.class || className || '').trim();
    const canonicalSection = String(examData.section || '').trim();
    const canonicalExamName = String(examData.name || examData.examType || examType || 'Examination').trim();

    let acceptedCount = 0;
    let skippedCount = 0;
    let bouncedCount = 0;
    let failedCount = 0;
    const resultsSummary: any[] = [];

    for (const std of students) {
      const rawStudentUid = String(std?.studentUid || '').trim();
      const rawStudentId = String(std?.studentId || '').trim();

      // Strictly resolve student & guardian email from authoritative Firestore /users record — never trust request-body emails.
      let verifiedUserUid = rawStudentUid;
      let verifiedUserData: Record<string, any> | null = null;

      if (verifiedUserUid) {
        try {
          const userSnap = await db.collection('users').doc(verifiedUserUid).get();
          if (userSnap.exists) {
            verifiedUserData = userSnap.data() || {};
          }
        } catch (_) {}
      }

      if (!verifiedUserData && rawStudentId) {
        try {
          const byPerm = await db.collection('users').where('permanentStudentId', '==', rawStudentId).limit(1).get();
          if (!byPerm.empty) {
            verifiedUserUid = byPerm.docs[0].id;
            verifiedUserData = byPerm.docs[0].data() || {};
          } else {
            const bySid = await db.collection('users').where('studentId', '==', rawStudentId).limit(1).get();
            if (!bySid.empty) {
              verifiedUserUid = bySid.docs[0].id;
              verifiedUserData = bySid.docs[0].data() || {};
            }
          }
        } catch (_) {}
      }

      const studentIdentifier = String(
        verifiedUserData?.permanentStudentId || verifiedUserData?.studentId || rawStudentId || verifiedUserUid || ''
      ).trim();

      if (!verifiedUserData || verifiedUserData.deleted === true || isUserProfileInactive(verifiedUserData)) {
        skippedCount++;
        resultsSummary.push({
          studentId: studentIdentifier,
          email: '',
          status: 'SKIPPED_UNVERIFIED_STUDENT',
          reason: 'No active verified student record found in Firestore.'
        });
        continue;
      }

      const studentName = String(verifiedUserData.fullName || verifiedUserData.name || 'Student').trim();
      const guardianName = String(
        verifiedUserData.guardianName || verifiedUserData.fatherName || verifiedUserData.motherName || 'Parent / Guardian'
      ).trim();

      const resolved = resolveResultNotificationRecipientEmail(verifiedUserData);
      const targetEmail = resolved.email;

      if (!targetEmail) {
        skippedCount++;
        const skipStatus =
          resolved.diagnosticStatus === 'INVALID_FORMAT' || resolved.diagnosticStatus === 'PLACEHOLDER_DOMAIN'
            ? 'SKIPPED_INVALID_GUARDIAN_EMAIL'
            : 'SKIPPED_NO_GUARDIAN_EMAIL';
        resultsSummary.push({
          studentId: studentIdentifier,
          email: '',
          status: skipStatus,
          diagnosticStatus: resolved.diagnosticStatus,
          reason: resolved.diagnosticReason || 'No registered guardian email address.'
        });
        continue;
      }

      const idempotencyKey = `${examId}${cycleSegment}_${studentIdentifier || targetEmail}_${targetEmail}`.replace(/[^a-zA-Z0-9_-]/g, '_');
      const uidDispatchKey = verifiedUserUid
        ? `${examId}${cycleSegment}_${verifiedUserUid}_${targetEmail}`.replace(/[^a-zA-Z0-9_-]/g, '_')
        : '';
      const lockRef = db.collection('publication_email_dispatches').doc(idempotencyKey);
      const uidDispatchDoc = (uidDispatchKey && uidDispatchKey !== idempotencyKey)
        ? await db.collection('publication_email_dispatches').doc(uidDispatchKey).get()
        : null;
      if (uidDispatchDoc?.exists) {
        const existingStatus = String(uidDispatchDoc.data()?.status || '');
        if (existingStatus === 'ACCEPTED' || existingStatus === 'SENT' || existingStatus === 'SENDING') {
          skippedCount++;
          resultsSummary.push({
            studentId: studentIdentifier,
            email: targetEmail,
            source: 'guardian',
            status: 'SKIPPED_ALREADY_ACCEPTED'
          });
          continue;
        }
      }

      const dispatchPayload = {
        examId: String(examId),
        preparationCycle,
        studentUid: verifiedUserUid || '',
        studentIdentifier,
        recipientEmail: targetEmail,
        recipientSource: 'guardian',
        guardianEmail: targetEmail,
        guardianName,
        studentName,
        className: canonicalClassName,
        academicYear: canonicalAcademicYear,
        dispatchedByUid: caller.uid,
        senderEmail: smtpConfig.fromResults || OFFICIAL_RESULTS_SENDER_EMAIL,
        status: 'SENDING',
        deliveryConfirmed: false,
        claimedAt: new Date().toISOString()
      };

      try {
        await lockRef.create(dispatchPayload);
      } catch (lockErr: any) {
        if (lockErr?.code === 6 || String(lockErr?.message || '').toLowerCase().includes('already exists')) {
          skippedCount++;
          resultsSummary.push({
            studentId: studentIdentifier,
            email: targetEmail,
            source: 'guardian',
            status: 'SKIPPED_ALREADY_ACCEPTED'
          });
          continue;
        }
        throw lockErr;
      }

      const emailContent = buildResultPublicationEmailContent({
        studentName,
        guardianName,
        className: canonicalClassName,
        section: canonicalSection,
        examName: canonicalExamName,
        academicYear: canonicalAcademicYear,
        preparationCycle
      });

      const outcome = await dispatchResultPublicationEmail({
        toEmail: targetEmail,
        subject: emailContent.subject,
        text: emailContent.text,
        html: emailContent.html,
        smtpTransporter: reusableSmtpTransporter
      });

      if (outcome.ok) {
        acceptedCount++;
        const acceptedAt = new Date().toISOString();
        const acceptedPayload = {
          ...dispatchPayload,
          status: 'ACCEPTED',
          deliveryConfirmed: false,
          provider: outcome.provider,
          senderEmail: outcome.senderEmail,
          providerMessageId: outcome.providerMessageId,
          providerResponse: outcome.providerResponse,
          acceptedAt,
          sentAt: acceptedAt
        };
        await lockRef.set(acceptedPayload, { merge: true });
        if (uidDispatchKey && uidDispatchKey !== idempotencyKey) {
          await db.collection('publication_email_dispatches').doc(uidDispatchKey).set(acceptedPayload, { merge: true });
        }
        resultsSummary.push({
          studentId: studentIdentifier,
          email: targetEmail,
          source: 'guardian',
          status: 'ACCEPTED',
          deliveryConfirmed: false,
          provider: outcome.provider,
          providerMessageId: outcome.providerMessageId
        });
      } else if (outcome.status === 'BOUNCED') {
        await lockRef.delete().catch(() => {});
        bouncedCount++;
        resultsSummary.push({
          studentId: studentIdentifier,
          email: targetEmail,
          source: 'guardian',
          status: 'BOUNCED',
          deliveryConfirmed: false,
          provider: outcome.provider,
          errorCode: outcome.errorCode,
          error: outcome.error
        });
      } else {
        await lockRef.delete().catch(() => {});
        failedCount++;
        resultsSummary.push({
          studentId: studentIdentifier,
          email: targetEmail,
          source: 'guardian',
          status: outcome.status,
          deliveryConfirmed: false,
          provider: outcome.provider,
          errorCode: outcome.errorCode,
          error: outcome.error
        });
      }
    }

    return res.status(200).json({
      success: true,
      examId,
      preparationCycle,
      totalAccepted: acceptedCount,
      totalSent: acceptedCount,
      skippedCount,
      bouncedCount,
      failedCount,
      deliveryConfirmed: false,
      results: resultsSummary
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Internal server error' });
  }
}
