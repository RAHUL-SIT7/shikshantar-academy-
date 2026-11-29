import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Search,
  Trash2,
  X,
  BellRing,
  CheckCircle2,
  Download,
  FileArchive,
  FileSpreadsheet,
  Loader2,
  Lock,
  Unlock,
  AlertTriangle
} from 'lucide-react';
import { StudentResult } from '../../data/resultsState';
import { auth } from '../../firebase';
import { fetchActiveResultTemplateReadOnly } from '../../lib/activeTemplateLoader';
import { evaluateStudentResultCanonical, CanonicalStudentEvaluation } from '../../lib/canonicalResultEvaluator';
import { buildReportCardPdfAsync, resolveActiveTemplateForRecords } from '../../lib/reportCardPdfGenerator';
import { ModalPortal } from '../common/ModalPortal';
import JSZip from 'jszip';
import { saveAs } from 'file-saver';

const logoImage = '/logo.png';

interface EvaluatedRow {
  student: StudentResult;
  evalResult: CanonicalStudentEvaluation;
}

export function ViewManageTab({ EXAM_TYPES, allClasses, data, setStatus, userRole, assignedClasses, teacherProfile }: any) {
  const [filterClass, setFilterClass] = useState('');
  const [filterExam, setFilterExam] = useState('');
  const [searchTerm, setSearchTerm] = useState('');

  const [generating, setGenerating] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [publishSuccess, setPublishSuccess] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isUnpublishing, setIsUnpublishing] = useState(false);

  const [publishConfirmModal, setPublishConfirmModal] = useState<{
    show: boolean;
    total: number;
  }>({ show: false, total: 0 });

  const [deleteConfirmModal, setDeleteConfirmModal] = useState<{
    show: boolean;
    type: 'single' | 'bulk';
    std?: StudentResult;
    classVal?: string;
    examType?: string;
    examId?: string;
    groupStudents?: StudentResult[];
  } | null>(null);

  const [unpublishModal, setUnpublishModal] = useState<{
    show: boolean;
    examId: string;
    label: string;
  } | null>(null);
  const [unpublishReason, setUnpublishReason] = useState('');

  const roleLower = String(userRole || '').toLowerCase();
  const isAdmin = roleLower === 'admin';
  const isTeacher = roleLower === 'teacher';

  const teacherClass =
    isTeacher && teacherProfile && teacherProfile.class
      ? String(teacherProfile.class).replace(/^Class\s+/i, '')
      : '';

  const allowedClasses = isTeacher
    ? Array.from(
        new Set([
          ...(teacherClass ? [teacherClass] : []),
          ...(Array.isArray(assignedClasses) ? assignedClasses : [])
        ])
      ).filter(Boolean)
    : isAdmin
      ? allClasses
      : assignedClasses;

  useEffect(() => {
    if (isTeacher && teacherClass && allowedClasses.length === 1) {
      setFilterClass(teacherClass);
    } else if (allowedClasses.length === 1 && !filterClass) {
      setFilterClass(allowedClasses[0]);
    } else if (isTeacher && teacherClass && !filterClass) {
      setFilterClass(teacherClass);
    }
  }, [isTeacher, teacherClass, allowedClasses, filterClass]);

  // Evaluate every record canonically via nepalGradingEngine.ts — NO dynamic fallback rank fabrication
  const baseData: EvaluatedRow[] = useMemo(() => {
    let f = (data as StudentResult[]).filter(
      (r) => !filterExam || (r.examType && r.examType.toLowerCase().includes(filterExam.toLowerCase()))
    );
    if (isTeacher) {
      const allowed = Array.isArray(allowedClasses) ? allowedClasses : [];
      f = f.filter((r) => allowed.includes(String(r.class)));
    }
    if (filterClass) f = f.filter((r) => String(r.class) === filterClass);

    const rows: EvaluatedRow[] = f.map((student) => ({
      student,
      evalResult: evaluateStudentResultCanonical(student)
    }));

    rows.sort((a, b) => {
      if (a.student.class !== b.student.class) {
        return String(a.student.class || '').localeCompare(String(b.student.class || ''));
      }
      if (a.student.examType !== b.student.examType) {
        return String(a.student.examType || '').localeCompare(String(b.student.examType || ''));
      }
      const rankA = a.evalResult.authorizedHistoricalRank;
      const rankB = b.evalResult.authorizedHistoricalRank;
      if (rankA !== null && rankB !== null && rankA !== rankB) {
        return rankA - rankB;
      }
      const rollA = parseInt(String(a.student.rollNo || ''), 10);
      const rollB = parseInt(String(b.student.rollNo || ''), 10);
      if (!isNaN(rollA) && !isNaN(rollB) && rollA !== rollB) {
        return rollA - rollB;
      }
      return String(a.student.studentName || '').localeCompare(String(b.student.studentName || ''));
    });

    return rows;
  }, [data, filterClass, filterExam, allowedClasses, isTeacher]);

  const filteredData: EvaluatedRow[] = useMemo(() => {
    if (!searchTerm) return baseData;
    const s = searchTerm.toLowerCase();
    return baseData.filter(({ student: r }) =>
      r.studentName?.toLowerCase().includes(s) ||
      r.studentId?.toLowerCase().includes(s) ||
      r.permanentStudentId?.toLowerCase().includes(s) ||
      r.studentUid?.toLowerCase().includes(s) ||
      r.studentEmis?.toLowerCase().includes(s) ||
      String(r.rollNo || '').toLowerCase().includes(s) ||
      String(r.rollNumberSnapshot || '').toLowerCase().includes(s)
    );
  }, [baseData, searchTerm]);

  const allSubjectsForView = useMemo(() => {
    const set = new Set<string>();
    filteredData.forEach(({ student: r }) => {
      Object.keys(r.subjects || {}).forEach((s) => set.add(s));
    });
    return Array.from(set);
  }, [filteredData]);

  // Canonical CDC class statistics: only passed students have valid aggregate percentage; NG counts as fail
  const classStats = useMemo(() => {
    if (filteredData.length === 0) return null;
    const passedRows = filteredData.filter((row) => row.evalResult.isPassed && row.evalResult.overallPercentage !== null);
    const ngCount = filteredData.filter((row) => row.evalResult.isNg).length;
    const pcts = passedRows.map((row) => row.evalResult.overallPercentage as number);

    const max = pcts.length > 0 ? Math.max(...pcts) : null;
    const min = pcts.length > 0 ? Math.min(...pcts) : null;
    const avg = pcts.length > 0 ? pcts.reduce((sum, v) => sum + v, 0) / pcts.length : null;
    const passPct = (passedRows.length / filteredData.length) * 100;

    const subAvg: Record<string, string> = {};
    allSubjectsForView.forEach((sub) => {
      let subTotal = 0;
      let count = 0;
      filteredData.forEach(({ evalResult }) => {
        const subEval = evalResult.subjectMap[sub];
        if (subEval && !subEval.isMissing && !subEval.isAbsent && typeof subEval.totalObtained === 'number') {
          subTotal += subEval.totalObtained;
          count++;
        }
      });
      subAvg[sub] = count > 0 ? (subTotal / count).toFixed(1) : '-';
    });

    return {
      max,
      min,
      avg,
      passPct,
      passedCount: passedRows.length,
      ngCount,
      totalCount: filteredData.length,
      subAvg
    };
  }, [filteredData, allSubjectsForView]);

  const availableExamsForClass = useMemo(() => {
    const types = new Set<string>();
    if (!filterClass) {
      EXAM_TYPES.forEach((e: string) => types.add(e));
    }
    data.forEach((d: any) => {
      if (!filterClass || String(d.class) === filterClass) {
        types.add(d.examType);
      }
    });
    return Array.from(types);
  }, [data, filterClass, EXAM_TYPES]);

  // Trusted Server Admin-Only Draft Deletion (Refuses published records)
  const executeDeleteDraft = async () => {
    if (!isAdmin || !deleteConfirmModal) return;
    setIsDeleting(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) {
        setStatus({ type: 'error', message: 'Authentication required. Please sign in again.' });
        return;
      }

      let examId = deleteConfirmModal.examId || '';
      let studentUid: string | undefined;

      if (deleteConfirmModal.type === 'single' && deleteConfirmModal.std) {
        const std = deleteConfirmModal.std;
        if (std.published) {
          setStatus({
            type: 'error',
            message: 'Published records are immutable and cannot be deleted. Unpublish the exam first with an audit reason.'
          });
          setDeleteConfirmModal(null);
          return;
        }
        examId = std.examId || `${std.examType.replace(/\s+/g, '_')}_${std.class}`;
        studentUid = std.studentUid || std.studentId;
      } else if (deleteConfirmModal.type === 'bulk' && deleteConfirmModal.groupStudents?.length) {
        const anyPublished = deleteConfirmModal.groupStudents.some((s) => s.published);
        if (anyPublished) {
          setStatus({
            type: 'error',
            message: 'This result set contains published records. Unpublish the exam first before deleting draft records.'
          });
          setDeleteConfirmModal(null);
          return;
        }
        const firstStd = deleteConfirmModal.groupStudents[0];
        examId = firstStd.examId || `${firstStd.examType.replace(/\s+/g, '_')}_${firstStd.class}`;
      }

      const res = await fetch('/api/results/delete-draft', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({
          examId,
          scope: deleteConfirmModal.type === 'single' ? 'single' : 'exam',
          studentUid,
          reason:
            deleteConfirmModal.type === 'single'
              ? `Admin deleted draft result record for ${deleteConfirmModal.std?.studentName || studentUid}`
              : `Admin deleted draft result set for Class ${deleteConfirmModal.classVal} - ${deleteConfirmModal.examType}`
        })
      });

      const respJson = await res.json().catch(() => ({}));
      if (!res.ok || !respJson.success) {
        throw new Error(respJson.error || 'Server rejected draft deletion.');
      }

      setDeleteConfirmModal(null);
      setStatus({
        type: 'success',
        message:
          deleteConfirmModal.type === 'single'
            ? 'Unpublished draft record deleted via trusted server.'
            : `Unpublished draft result set deleted for Class ${deleteConfirmModal.classVal} - ${deleteConfirmModal.examType}.`
      });
    } catch (err: any) {
      setStatus({ type: 'error', message: `Delete failed: ${err.message}` });
    } finally {
      setIsDeleting(false);
    }
  };

  // Trusted Server Admin-Only Unpublish (Mandatory Audit Reason >= 10 chars)
  const executeUnpublishExam = async () => {
    if (!isAdmin || !unpublishModal) return;
    const trimmedReason = unpublishReason.trim();
    if (trimmedReason.length < 10) {
      setStatus({ type: 'error', message: 'A detailed audit reason (minimum 10 characters) is required to unpublish.' });
      return;
    }

    setIsUnpublishing(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) {
        setStatus({ type: 'error', message: 'Authentication required. Please sign in again.' });
        return;
      }

      const res = await fetch('/api/results/unpublish', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({
          examId: unpublishModal.examId,
          reason: trimmedReason
        })
      });

      const respJson = await res.json().catch(() => ({}));
      if (!res.ok || !respJson.success) {
        throw new Error(respJson.error || 'Failed to unpublish examination.');
      }

      setUnpublishModal(null);
      setUnpublishReason('');
      setStatus({
        type: 'success',
        message: `Unpublished ${unpublishModal.label} and reopened as DRAFT. Audit trail recorded.`
      });
    } catch (err: any) {
      setStatus({ type: 'error', message: `Unpublish failed: ${err.message}` });
    } finally {
      setIsUnpublishing(false);
    }
  };

  const handlePrePublishCheck = async () => {
    if (!isAdmin) {
      setStatus({ type: 'error', message: 'Publishing results is restricted to Administrators only.' });
      return;
    }
    const unpublishedRows = baseData.filter((r) => !r.student.published);
    if (unpublishedRows.length === 0) {
      setStatus({ type: 'error', message: 'No unpublished results found for the current filter.' });
      return;
    }
    const uniqueStudentIds = Array.from(new Set(unpublishedRows.map((r) => r.student.studentId)));
    setPublishConfirmModal({ show: true, total: uniqueStudentIds.length });
  };

  // Trusted Server-Only Publication (ZERO client writeBatch)
  const handlePublishResults = async () => {
    if (!isAdmin) {
      setStatus({ type: 'error', message: 'Publishing results is restricted to Administrators only.' });
      return;
    }
    const unpublishedRows = baseData.filter((r) => !r.student.published);
    if (unpublishedRows.length === 0) return;

    setPublishConfirmModal({ show: false, total: 0 });
    setIsPublishing(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) {
        setStatus({ type: 'error', message: 'Authentication required. Please sign in again.' });
        return;
      }

      // Group by authoritative examId + class
      const groupMap = new Map<string, StudentResult[]>();
      unpublishedRows.forEach(({ student }) => {
        const examId = student.examId || `${student.examType.replace(/\s+/g, '_')}_${student.class}`;
        const key = `${examId}__${student.class}`;
        if (!groupMap.has(key)) groupMap.set(key, []);
        groupMap.get(key)!.push(student);
      });

      for (const [, classStudents] of groupMap.entries()) {
        const first = classStudents[0];
        const examId = first.examId || `${first.examType.replace(/\s+/g, '_')}_${first.class}`;
        const res = await fetch('/api/results/publish', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`
          },
          body: JSON.stringify({
            examId,
            targetClass: String(first.class),
            targetSection: first.section || 'All',
            targetAcademicYear: first.academicYear || '',
            summaryRecords: classStudents
          })
        });

        const respJson = await res.json().catch(() => ({}));
        if (!res.ok || !respJson.success) {
          throw new Error(respJson.error || `Failed to publish results for Class ${first.class} (${first.examType})`);
        }
      }

      setPublishSuccess(true);
      setStatus({
        type: 'success',
        message: 'Results published authoritatively via server! Outbox notifications & portal snapshots are active.'
      });
      setTimeout(() => setPublishSuccess(false), 3000);
    } catch (error: any) {
      setStatus({ type: 'error', message: 'Failed to publish: ' + error.message });
    } finally {
      setIsPublishing(false);
    }
  };

  const activeTemplateCacheRef = useRef<{ loaded: boolean; template: any } | null>(null);
  const activeTemplatePromiseRef = useRef<Promise<{ exists: boolean; data: any }> | null>(null);

  const loadActiveTemplateOnce = async (): Promise<{ exists: boolean; data: any }> => {
    if (activeTemplateCacheRef.current?.loaded) {
      return {
        exists: activeTemplateCacheRef.current.template !== null,
        data: activeTemplateCacheRef.current.template
      };
    }
    if (activeTemplatePromiseRef.current) {
      return activeTemplatePromiseRef.current;
    }
    const fetchPromise = fetchActiveResultTemplateReadOnly()
      .then((res) => {
        if (res.exists && res.data) {
          activeTemplateCacheRef.current = { loaded: true, template: res.data };
        }
        activeTemplatePromiseRef.current = null;
        return res;
      })
      .catch((err) => {
        activeTemplatePromiseRef.current = null;
        throw new Error(
          `Could not load active report card template (settings/result_template): ${err?.message || 'Fetch failed'}`
        );
      });
    activeTemplatePromiseRef.current = fetchPromise;
    return fetchPromise;
  };

  // Direct Vector PDF generation (enforces bold remarks, canonical Nepal CDC NG rules & template snapshots)
  const handleDownloadSingle = async (std: StudentResult) => {
    if (generating) return;
    setGenerating(true);
    try {
      const activeTemplateFallback = await resolveActiveTemplateForRecords([std], loadActiveTemplateOnce);
      const pdf = await buildReportCardPdfAsync(std, activeTemplateFallback);
      const blob = pdf.output('blob');
      saveAs(blob, `${std.studentName}_${std.class}_${std.examType}_ReportCard.pdf`);
      setStatus({ type: 'success', message: `Downloaded ${std.studentName}'s Report Card.` });
    } catch (e: any) {
      setStatus({ type: 'error', message: `Failed to generate PDF: ${e?.message || 'Unknown error'}` });
    } finally {
      setGenerating(false);
    }
  };

  const getFilePrefix = () => {
    if (filterClass && filterExam) return `Class_${filterClass}_${filterExam}`;
    if (filterClass) return `Class_${filterClass}_AllExams`;
    if (filterExam) return `AllClasses_${filterExam}`;
    return `All_Results`;
  };

  const handleDownloadZip = async () => {
    if (filteredData.length === 0 || generating) return;
    setGenerating(true);
    setStatus({ type: 'info', message: `Preparing templates and vector PDFs for ${filteredData.length} student(s)...` });
    try {
      const records = filteredData.map((item) => item.student);
      const activeTemplateFallback = await resolveActiveTemplateForRecords(records, loadActiveTemplateOnce);
      const zip = new JSZip();
      for (const { student, evalResult } of filteredData) {
        const pdf = await buildReportCardPdfAsync(student, activeTemplateFallback);
        const blob = pdf.output('blob');
        const rankSuffix = evalResult.authorizedHistoricalRank ? `_Rank${evalResult.authorizedHistoricalRank}` : '';
        zip.file(`${student.class}_${student.examType}${rankSuffix}_${student.studentName}_${student.studentId}.pdf`, blob);
      }
      const content = await zip.generateAsync({ type: 'blob' });
      saveAs(content, `${getFilePrefix()}_ReportCards.zip`);
      setStatus({ type: 'success', message: 'ZIP archive generated successfully!' });
    } catch (err: any) {
      setStatus({ type: 'error', message: `Failed to generate ZIP: ${err?.message || 'Unknown error'}` });
    } finally {
      setGenerating(false);
    }
  };

  const handleDownloadExcel = async () => {
    if (filteredData.length === 0) return;
    try {
      setGenerating(true);
      setStatus({ type: 'info', message: 'Generating Excel File...' });
      const ExcelJS = (await import('exceljs')).default;
      const wb = new ExcelJS.Workbook();

      let base64Logo: string | null = null;
      try {
        const res = await fetch(logoImage);
        const blob = await res.blob();
        base64Logo = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(reader.result as string);
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
      } catch (e) {
        console.warn('Could not fetch logo for excel', e);
      }

      let logoId = -1;
      if (base64Logo) {
        logoId = wb.addImage({ base64: base64Logo, extension: 'png' });
      }

      const uniqueClasses = Array.from(new Set(filteredData.map((d) => String(d.student.class))));

      for (const className of uniqueClasses) {
        const ws = wb.addWorksheet(`Class ${className}`);
        const classRows = filteredData.filter((d) => String(d.student.class) === className);
        const exams = Array.from(new Set(classRows.map((d) => d.student.examType)));

        let currentRow = 1;

        for (const exam of exams) {
          const examRows = classRows.filter((d) => d.student.examType === exam);
          const groupHasAuthorizedRank = examRows.some((r) => r.evalResult.authorizedHistoricalRank !== null);

          if (logoId !== -1) {
            ws.addImage(logoId, {
              tl: { col: 0, row: currentRow - 1 },
              ext: { width: 80, height: 80 }
            });
          }

          ws.mergeCells(`A${currentRow}:J${currentRow}`);
          const titleCell = ws.getCell(`A${currentRow}`);
          titleCell.value = 'SHIKSHANTAR ACADEMY';
          titleCell.font = { name: 'Arial', size: 22, bold: true, color: { argb: 'FFD32F2F' } };
          titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
          ws.getRow(currentRow).height = 30;

          currentRow++;
          ws.mergeCells(`A${currentRow}:J${currentRow}`);
          const addressCell = ws.getCell(`A${currentRow}`);
          addressCell.value =
            'Bastipur, Karjanha-05, Siraha, Nepal | shikshantaracademy@gmail.com | +977 9709867048, +977 9807790805';
          addressCell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF1976D2' } };
          addressCell.alignment = { horizontal: 'center', vertical: 'middle' };

          currentRow++;
          ws.mergeCells(`A${currentRow}:J${currentRow}`);
          const examCell = ws.getCell(`A${currentRow}`);
          examCell.value = `Class: ${className}   |   Exam: ${exam}`;
          examCell.font = { name: 'Arial', size: 14, bold: true, color: { argb: 'FF000000' } };
          examCell.alignment = { horizontal: 'center', vertical: 'middle' };
          ws.getRow(currentRow).height = 25;

          currentRow += 2;

          const subjectsSet = new Set<string>();
          examRows.forEach(({ student }) => {
            if (student.subjects) {
              Object.keys(student.subjects).forEach((s) => subjectsSet.add(s));
            }
          });
          const subjects = Array.from(subjectsSet);

          const columns = [
            { header: 'Roll/ID', key: 'roll', width: 12 },
            { header: 'Student Name', key: 'name', width: 28 }
          ];

          const subjectColors = ['FFef4444', 'FF3b82f6', 'FFf59e0b', 'FF10b981', 'FF8b5cf6', 'FFec4899', 'FF06b6d4'];

          subjects.forEach((subj) => {
            columns.push({ header: `${subj} (Marks)`, key: `${subj}_marks`, width: 14 });
            columns.push({ header: `${subj} (Grade)`, key: `${subj}_grade`, width: 12 });
            columns.push({ header: `${subj} (GP)`, key: `${subj}_gpa`, width: 10 });
          });

          columns.push({ header: 'Total', key: 'total', width: 10 });
          columns.push({ header: 'Percentage', key: 'percentage', width: 14 });
          columns.push({ header: 'Result', key: 'grade', width: 12 });
          columns.push({ header: 'GPA', key: 'gpa', width: 10 });
          if (groupHasAuthorizedRank) {
            columns.push({ header: 'Historical Rank', key: 'rank', width: 14 });
          }
          columns.push({ header: 'Failed Subjects', key: 'failed', width: 24 });

          const headerRow = ws.getRow(currentRow);
          headerRow.height = 25;
          columns.forEach((col, i) => {
            const cell = headerRow.getCell(i + 1);
            cell.value = col.header;
            cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
            cell.alignment = { horizontal: 'center', vertical: 'middle' };
            ws.getColumn(i + 1).width = col.width;

            let bgColor = 'FF334155';
            if (i >= 2 && i < 2 + subjects.length * 3) {
              const subIdx = Math.floor((i - 2) / 3);
              bgColor = subjectColors[subIdx % subjectColors.length];
            }

            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgColor } };
            cell.border = {
              top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
              left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
              bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
              right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
            };
          });

          currentRow++;

          const thinBorder = {
            top: { style: 'thin' as const, color: { argb: 'FFCBD5E1' } },
            left: { style: 'thin' as const, color: { argb: 'FFCBD5E1' } },
            bottom: { style: 'thin' as const, color: { argb: 'FFCBD5E1' } },
            right: { style: 'thin' as const, color: { argb: 'FFCBD5E1' } }
          };

          examRows.forEach(({ student: std, evalResult }) => {
            const row = ws.getRow(currentRow);
            row.getCell(1).value = std.rollNo && std.rollNo !== '00' ? std.rollNo : std.studentId;
            row.getCell(2).value = std.studentName;
            row.getCell(1).border = thinBorder;
            row.getCell(2).border = thinBorder;

            let colIdx = 3;
            subjects.forEach((subj) => {
              const subEval = evalResult.subjectMap[subj];
              const marksVal = !subEval || subEval.isMissing ? '-' : subEval.displayObtained;
              const gradeVal = !subEval || subEval.isMissing ? '-' : subEval.finalGrade;
              const gpVal = !subEval || subEval.isMissing ? '-' : subEval.gradePointDisplay;

              row.getCell(colIdx).value = marksVal;
              row.getCell(colIdx + 1).value = gradeVal;
              row.getCell(colIdx + 2).value = gpVal;

              for (let k = 0; k < 3; k++) {
                row.getCell(colIdx + k).border = thinBorder;
                row.getCell(colIdx + k).alignment = { horizontal: 'center' };
              }
              colIdx += 3;
            });

            // Canonical Nepal CDC Summary columns — Strict NG hides percentage and GPA
            const summaryValues: (string | number)[] = [
              evalResult.totalObtained,
              evalResult.isNg || evalResult.overallPercentage === null
                ? '-'
                : `${evalResult.overallPercentage.toFixed(2)}%`,
              evalResult.isNg ? 'NG' : evalResult.overallGrade,
              evalResult.gpaDisplay
            ];
            if (groupHasAuthorizedRank) {
              summaryValues.push(
                evalResult.authorizedHistoricalRank !== null ? evalResult.authorizedHistoricalRank : '-'
              );
            }
            summaryValues.push(evalResult.failedSubjects.length > 0 ? evalResult.failedSubjects.join(', ') : '-');

            summaryValues.forEach((v, offset) => {
              const c = row.getCell(colIdx + offset);
              c.value = v;
              c.border = thinBorder;
              c.alignment = { horizontal: 'center' };
            });

            currentRow++;
          });

          currentRow += 4;
        }
      }

      const buffer = await wb.xlsx.writeBuffer();
      saveAs(new Blob([buffer]), `${getFilePrefix()}_Results.xlsx`);
      setGenerating(false);
      setStatus(null);
    } catch (err: any) {
      console.error('Error generating Excel:', err);
      setGenerating(false);
      setStatus({ type: 'error', message: `Failed to generate Excel: ${err.message}` });
    }
  };

  const allPublished = filteredData.length > 0 && filteredData.every((r) => r.student.published);

  return (
    <div>
      <div className="flex flex-wrap gap-3 mb-6 items-center">
        <div className="relative w-full sm:w-auto">
          <input
            list="history-exams"
            value={filterExam}
            onChange={(e) => setFilterExam(e.target.value)}
            placeholder="Search or Select Exam..."
            className="w-full sm:w-auto px-4 py-2 border rounded-lg bg-white outline-none focus:ring-2 focus:ring-primary"
          />
          <datalist id="history-exams">
            {availableExamsForClass.map((ex: string) => (
              <option key={ex} value={ex}>
                {ex}
              </option>
            ))}
          </datalist>
        </div>
        {isTeacher && allowedClasses.length === 1 && teacherClass ? (
          <div className="w-full sm:w-auto px-4 py-2 border rounded-lg bg-[#f0fdf4] border-emerald-200 text-emerald-800 font-extrabold h-[42px] flex items-center justify-between gap-3">
            <span>Class {teacherClass}</span>
            <span className="text-xs text-emerald-700 font-black bg-emerald-100 px-2 py-0.5 rounded">
              Class Teacher: {teacherProfile?.fullName || teacherProfile?.name || 'Teacher'}
            </span>
          </div>
        ) : (
          <select
            value={filterClass}
            onChange={(e) => setFilterClass(e.target.value)}
            className="w-full sm:w-auto px-4 py-2 border rounded-lg bg-white outline-none focus:ring-2 focus:ring-primary"
          >
            <option value="">All Permitted Classes</option>
            {allowedClasses.map((c: string) => (
              <option key={c} value={c}>
                Class {c}{' '}
                {String(c).replace(/^Class\s+/i, '').trim() === String(teacherClass).trim() ? '(My Class)' : ''}
              </option>
            ))}
          </select>
        )}
        <div className="relative flex-1 min-w-[200px] w-full sm:w-auto">
          <Search className="w-5 h-5 absolute left-3 top-2.5 text-gray-400" />
          <input
            type="text"
            placeholder="Search name or ID..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-10 pr-4 py-2 border rounded-lg outline-none focus:ring-2 focus:ring-primary"
          />
        </div>

        <div className="flex flex-wrap gap-2 w-full lg:w-auto">
          <button
            type="button"
            onClick={handleDownloadExcel}
            disabled={generating || filteredData.length === 0}
            aria-busy={generating}
            className="erp-btn erp-btn-success whitespace-nowrap px-4 py-2 rounded-lg font-bold gap-2 shadow-sm text-xs sm:text-sm"
          >
            <FileSpreadsheet className="w-4 h-4" />
            Excel
          </button>
          <button
            type="button"
            onClick={handleDownloadZip}
            disabled={generating || filteredData.length === 0}
            aria-busy={generating}
            className="erp-btn erp-btn-primary whitespace-nowrap px-4 py-2 rounded-lg font-bold gap-2 shadow-sm text-xs sm:text-sm"
          >
            {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileArchive className="w-4 h-4" />}
            ZIP
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={handlePrePublishCheck}
              disabled={isPublishing || filteredData.length === 0 || allPublished}
              aria-busy={isPublishing}
              className={`erp-btn whitespace-nowrap px-4 py-2 rounded-lg font-bold gap-2 shadow-sm text-xs sm:text-sm ${
                allPublished ? 'erp-btn-secondary' : 'erp-btn-success'
              }`}
            >
              {allPublished || publishSuccess ? <CheckCircle2 className="w-4 h-4" /> : <BellRing className="w-4 h-4" />}
              {allPublished ? 'Published' : isPublishing ? 'Publishing...' : 'Publish'}
            </button>
          )}
        </div>
      </div>

      {classStats && (
        <div className="bg-gradient-to-r from-blue-50 to-indigo-50 border border-blue-100 p-4 rounded-xl mb-6 shadow-sm flex flex-wrap gap-6 items-center">
          <div className="flex-1 min-w-[240px]">
            <h3 className="font-black text-primary text-lg mb-2">
              Class Statistics ({filterClass ? `Class ${filterClass}` : 'All Classes'}
              {filterExam ? ` - ${filterExam}` : ''})
            </h3>
            <div className="flex flex-wrap gap-4 text-sm font-bold text-gray-700">
              <div>
                <span className="text-gray-500 block text-xs">Passed High</span>{' '}
                {classStats.max !== null ? `${classStats.max.toFixed(1)}%` : '-'}
              </div>
              <div>
                <span className="text-gray-500 block text-xs">Passed Low</span>{' '}
                {classStats.min !== null ? `${classStats.min.toFixed(1)}%` : '-'}
              </div>
              <div>
                <span className="text-gray-500 block text-xs">Passed Avg</span>{' '}
                {classStats.avg !== null ? `${classStats.avg.toFixed(1)}%` : '-'}
              </div>
              <div>
                <span className="text-gray-500 block text-xs">Pass Rate (CDC 35%)</span>{' '}
                <span className={classStats.passPct >= 50 ? 'text-green-600' : 'text-red-600'}>
                  {classStats.passPct.toFixed(1)}% ({classStats.passedCount}/{classStats.totalCount})
                </span>
              </div>
              {classStats.ngCount > 0 && (
                <div>
                  <span className="text-gray-500 block text-xs">NG Students</span>{' '}
                  <span className="text-red-600 font-black">{classStats.ngCount}</span>
                </div>
              )}
            </div>
          </div>
          <div className="flex-1 min-w-[220px] md:border-l border-blue-200 md:pl-6 border-dashed">
            <h4 className="font-bold text-xs uppercase text-gray-500 mb-2">Average Marks per Subject</h4>
            <div className="flex flex-wrap gap-2 pb-1">
              {Object.keys(classStats.subAvg).map((s) => (
                <div key={s} className="bg-white px-3 py-1 rounded shadow-sm border border-blue-100 whitespace-nowrap text-xs sm:text-sm">
                  <span className="font-bold text-gray-800">{s}:</span>{' '}
                  <span className="text-[#10b981] font-black">{classStats.subAvg[s]}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {filteredData.length === 0 ? (
        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-10 text-center text-gray-400 font-bold">
          No results found for selected criteria.
        </div>
      ) : (
        (
          Object.entries(
            filteredData.reduce((acc, row) => {
              const key = `Class ${row.student.class} - ${row.student.examType}`;
              if (!acc[key]) acc[key] = [];
              acc[key].push(row);
              return acc;
            }, {} as Record<string, EvaluatedRow[]>)
          ) as [string, EvaluatedRow[]][]
        ).map(([groupTitle, groupRows]) => {
          const groupSubjects = Array.from(new Set(groupRows.flatMap((r) => Object.keys(r.student.subjects || {}))));
          const hasAuthorizedRank = groupRows.some((r) => r.evalResult.authorizedHistoricalRank !== null);
          const groupHasPublished = groupRows.some((r) => r.student.published);
          const firstStd = groupRows[0]?.student;
          const groupExamId = firstStd
            ? firstStd.examId || `${firstStd.examType.replace(/\s+/g, '_')}_${firstStd.class}`
            : '';

          return (
            <div key={groupTitle} className="mb-8 last:mb-0">
              <h4 className="font-black border-primary text-primary text-md px-4 py-2 bg-blue-50 border border-blue-100 rounded-t-xl flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2">
                  <span>{groupTitle}</span>
                  {groupHasPublished && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded border border-emerald-200">
                      <Lock className="w-3 h-3" /> Immutable Snapshot
                    </span>
                  )}
                </div>
                {isAdmin && firstStd && (
                  <div className="flex items-center gap-2">
                    {groupHasPublished ? (
                      <button
                        type="button"
                        onClick={() => {
                          setUnpublishReason('');
                          setUnpublishModal({
                            show: true,
                            examId: groupExamId,
                            label: groupTitle
                          });
                        }}
                        className="erp-btn erp-btn-secondary px-3 py-1 rounded-lg gap-1 text-xs font-black shadow-sm cursor-pointer"
                        title="Unpublish and reopen exam with mandatory audit reason"
                      >
                        <Unlock className="w-3.5 h-3.5" /> Unpublish Exam
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          setDeleteConfirmModal({
                            show: true,
                            type: 'bulk',
                            classVal: String(firstStd.class),
                            examType: firstStd.examType,
                            examId: groupExamId,
                            groupStudents: groupRows.map((r) => r.student)
                          })
                        }
                        className="erp-btn erp-btn-danger px-3 py-1 rounded-lg gap-1 text-xs font-black shadow-sm cursor-pointer"
                        title="Delete Unpublished Draft Result Set"
                      >
                        <Trash2 className="w-3.5 h-3.5" /> Delete Draft Set
                      </button>
                    )}
                  </div>
                )}
              </h4>
              <div className="bg-white rounded-b-xl shadow-sm border border-gray-200 border-t-0 overflow-x-auto custom-scrollbar">
                <table className="w-full text-left text-sm whitespace-nowrap">
                  <thead className="text-primary border-b text-gray-600 font-bold uppercase text-[10px] tracking-widest">
                    <tr>
                      {hasAuthorizedRank && <th className="p-4">Hist. Rank</th>}
                      <th className="p-4">Student</th>
                      {groupSubjects.map((s) => (
                        <th key={s} className="p-4 text-center">
                          {s}
                        </th>
                      ))}
                      <th className="p-4 text-center">Total</th>
                      <th className="p-4 text-center">%</th>
                      <th className="p-4 text-center">GPA</th>
                      <th className="p-4 text-center">Result</th>
                      <th className="p-4 text-center">Status</th>
                      <th className="p-4 text-center">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {groupRows.map(({ student: std, evalResult }) => {
                      const rowTotal =
                        typeof std.total === 'number'
                          ? std.total
                          : typeof std.totalMarks === 'number'
                            ? std.totalMarks
                            : evalResult.totalObtained;

                      return (
                        <tr key={`${std.studentUid || std.studentId}_${std.examId || std.examType}`} className="hover:bg-blue-50 transition-colors">
                          {hasAuthorizedRank && (
                            <td className="p-4">
                              {evalResult.authorizedHistoricalRank !== null ? (
                                <div className="w-6 h-6 bg-gray-100 rounded-full flex items-center justify-center font-black text-gray-700 text-xs">
                                  {evalResult.authorizedHistoricalRank}
                                </div>
                              ) : (
                                <span className="text-gray-400 font-bold text-xs">-</span>
                              )}
                            </td>
                          )}
                          <td className="p-4">
                            <p className="font-black text-gray-900 uppercase">{std.studentName}</p>
                            <p className="text-xs text-gray-500 font-bold">
                              ID: {std.rollNo !== '00' && std.rollNo ? std.rollNo : std.studentId} | Cls: {std.class} | Exam: {std.examType}
                            </p>
                            {evalResult.isNg && evalResult.failedSubjects.length > 0 && (
                              <p className="text-[11px] text-red-600 font-bold mt-0.5">
                                Failed (NG): {evalResult.failedSubjects.join(', ')}
                              </p>
                            )}
                          </td>
                          {groupSubjects.map((s) => {
                            const subEval = evalResult.subjectMap[s];
                            if (!subEval || subEval.isMissing) {
                              return (
                                <td key={s} className="p-4 text-center text-gray-400">
                                  -
                                </td>
                              );
                            }
                            return (
                              <td key={s} className="p-4 text-center">
                                {subEval.isAbsent && subEval.totalObtained === 'AB' ? (
                                  <div>
                                    <span className="text-red-600 font-bold text-xs">AB</span>
                                    <br />
                                    <span className="text-[10px] font-bold text-red-500">NG</span>
                                  </div>
                                ) : (
                                  <div>
                                    <span className="font-black text-gray-800">{subEval.displayObtained}</span>
                                    <br />
                                    <span
                                      className={`text-[10px] font-bold ${
                                        subEval.isNg ? 'text-red-600' : 'text-gray-500'
                                      }`}
                                    >
                                      {subEval.finalGrade}
                                    </span>
                                  </div>
                                )}
                              </td>
                            );
                          })}
                          <td className="p-4 text-center font-black text-gray-800">{rowTotal}</td>
                          <td className="p-4 text-center font-black text-primary">
                            {evalResult.isNg ? '-' : evalResult.percentageDisplay}
                          </td>
                          <td className="p-4 text-center font-black text-slate-800">
                            {evalResult.gpaDisplay}
                          </td>
                          <td className="p-4 text-center">
                            <span
                              className={`px-2 py-1 rounded-sm text-xs font-black ${
                                evalResult.isNg
                                  ? 'bg-red-100 text-red-700'
                                  : evalResult.overallGrade.includes('A')
                                    ? 'bg-green-100 text-green-700'
                                    : evalResult.overallGrade.includes('B')
                                      ? 'bg-blue-100 text-blue-700'
                                      : evalResult.overallGrade.includes('C')
                                        ? 'bg-orange-100 text-orange-700'
                                        : 'bg-gray-100 text-gray-700'
                              }`}
                            >
                              {evalResult.isNg ? 'NG' : evalResult.overallGrade}
                            </span>
                          </td>
                          <td className="p-4 text-center">
                            {std.published ? (
                              <span className="text-xs font-bold text-green-700 bg-green-50 border border-green-200 px-2 py-1 rounded inline-flex items-center gap-1">
                                <Lock className="w-3 h-3" /> Published
                              </span>
                            ) : (
                              <span className="text-xs font-bold text-orange-700 bg-orange-50 border border-orange-200 px-2 py-1 rounded">
                                Draft
                              </span>
                            )}
                          </td>
                          <td className="p-4">
                            <div className="flex items-center justify-center gap-2">
                              {isAdmin && !std.published && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDeleteConfirmModal({
                                      show: true,
                                      type: 'single',
                                      std,
                                      examId: std.examId || `${std.examType.replace(/\s+/g, '_')}_${std.class}`
                                    })
                                  }
                                  className="p-2 bg-gray-100 text-red-500 rounded-lg md:hover:bg-red-500 md:hover:text-white transition-colors"
                                  title="Delete Draft Record"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleDownloadSingle(std)}
                                disabled={generating}
                                className="p-2 bg-gray-100 text-primary rounded-lg md:hover:bg-primary md:hover:text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                title="Download Report Card PDF"
                              >
                                <Download className="w-4 h-4" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })
      )}

      {/* Admin Publish Confirm Modal */}
      {publishConfirmModal.show && isAdmin && (
        <ModalPortal>
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[70] p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg overflow-hidden flex flex-col p-6">
            <h3 className="font-black uppercase tracking-wider text-lg flex items-center gap-2 mb-4 text-emerald-700">
              <BellRing className="w-5 h-5" /> Confirm Official Publication
            </h3>
            <div className="space-y-4">
              <p className="text-gray-600 text-sm">
                You are about to publish results for <strong>{publishConfirmModal.total}</strong> student(s) via the trusted server. Server-side Nepal CDC 35% rules, immutable template snapshots, and guardian outbox notifications will be applied automatically.
              </p>
              <div className="flex items-center gap-3 pt-4 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setPublishConfirmModal({ show: false, total: 0 })}
                  className="erp-btn erp-btn-secondary flex-1 py-3 text-sm font-bold rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handlePublishResults}
                  className="erp-btn erp-btn-success flex-1 py-3 font-bold rounded-xl shadow-md text-sm gap-2"
                >
                  <CheckCircle2 className="w-4 h-4" /> Publish Now
                </button>
              </div>
            </div>
          </div>
        </div>
        </ModalPortal>
      )}

      {/* Admin-Only Unpublish Modal with Mandatory Audit Reason */}
      {unpublishModal?.show && isAdmin && (
        <ModalPortal>
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-[70] p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden flex flex-col p-6 border border-amber-200 space-y-4">
            <h3 className="font-black uppercase tracking-wider text-base flex items-center gap-2 text-amber-700">
              <Unlock className="w-5 h-5" /> Unpublish &amp; Reopen Examination
            </h3>
            <p className="text-gray-600 text-xs leading-relaxed">
              Unpublishing <strong>{unpublishModal.label}</strong> will remove it from student portals and reopen draft editing. A permanent audit reason (minimum 10 characters) is required.
            </p>
            <textarea
              rows={3}
              value={unpublishReason}
              onChange={(e) => setUnpublishReason(e.target.value)}
              placeholder="Enter detailed audit reason (minimum 10 characters)..."
              className="w-full p-3 border border-amber-300 rounded-xl text-xs outline-none focus:ring-2 focus:ring-amber-500"
            />
            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  setUnpublishModal(null);
                  setUnpublishReason('');
                }}
                disabled={isUnpublishing}
                className="erp-btn erp-btn-secondary flex-1 py-2.5 text-xs font-bold rounded-xl"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={executeUnpublishExam}
                disabled={isUnpublishing || unpublishReason.trim().length < 10}
                aria-busy={isUnpublishing}
                className="erp-btn erp-btn-danger flex-1 py-2.5 font-bold rounded-xl shadow-md text-xs gap-1.5"
              >
                {isUnpublishing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Unlock className="w-4 h-4" />}
                {isUnpublishing ? 'Unpublishing...' : 'Confirm Unpublish'}
              </button>
            </div>
          </div>
        </div>
        </ModalPortal>
      )}

      {/* Admin-Only Delete Unpublished Draft Modal */}
      {deleteConfirmModal?.show && isAdmin && (
        <ModalPortal>
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-[70] p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden flex flex-col p-6 border border-red-100">
            <h3 className="font-black uppercase tracking-wider text-lg flex items-center gap-2 mb-3 text-red-600">
              <AlertTriangle className="w-5 h-5" /> Delete Unpublished Draft
            </h3>
            <p className="text-gray-600 text-sm mb-5 leading-relaxed">
              {deleteConfirmModal.type === 'single'
                ? `Delete unpublished draft result for ${deleteConfirmModal.std?.studentName} (${deleteConfirmModal.std?.examType})? Published records are protected and cannot be deleted.`
                : `Delete unpublished draft result set for Class ${deleteConfirmModal.classVal} - ${deleteConfirmModal.examType}? This action is audited on the server.`}
            </p>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setDeleteConfirmModal(null)}
                disabled={isDeleting}
                className="erp-btn erp-btn-secondary flex-1 py-3 text-sm font-bold rounded-xl cursor-pointer text-center"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={executeDeleteDraft}
                disabled={isDeleting}
                aria-busy={isDeleting}
                className="erp-btn erp-btn-danger flex-1 py-3 font-bold rounded-xl shadow-md text-sm gap-2 cursor-pointer text-center"
              >
                {isDeleting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                {isDeleting ? 'Deleting...' : 'Delete Draft'}
              </button>
            </div>
          </div>
        </div>
        </ModalPortal>
      )}
    </div>
  );
}
