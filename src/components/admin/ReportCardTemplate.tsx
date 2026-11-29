import React, { forwardRef, useState, useEffect } from 'react';
import { formatBSDate } from '../../lib/nepaliDate';
import { NEPAL_CDC_GRADING_SCALE } from '../../lib/nepalGradingEngine';
import { evaluateStudentResultCanonical } from '../../lib/canonicalResultEvaluator';
import { resolveTemplateFontCss } from '../../lib/reportCardPdfGenerator';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../../firebase';

const defaultLogoImage = '/logo.png';

interface ReportCardProps {
  student: any;
  templateOverride?: any;
}

export const ReportCardTemplate = forwardRef<HTMLDivElement, ReportCardProps>(
  ({ student, templateOverride }, ref) => {
    const [liveTemplateConfig, setLiveTemplateConfig] = useState<any>(null);

    // Prefer immutable templateSnapshot stored at publication time so historical report cards never mutate
    const templateConfig = student?.templateSnapshot || templateOverride || liveTemplateConfig;

    useEffect(() => {
      if (student?.templateSnapshot || templateOverride) return;
      const loadTemplate = async () => {
        try {
          const tDoc = await getDoc(doc(db, 'settings', 'result_template'));
          if (tDoc.exists()) {
            setLiveTemplateConfig(tDoc.data());
          }
        } catch (e) {
          console.warn('Failed to load active template in ReportCardTemplate:', e);
        }
      };
      loadTemplate();
    }, [student?.templateSnapshot, templateOverride]);

    const schoolName = templateConfig?.schoolName || 'Shikshantar Academy';
    const schoolMotto = templateConfig?.schoolMotto || 'A School for Inspiring Minds';
    const schoolAddress = templateConfig?.schoolAddress || 'Bastipur, Karjanha-05, Siraha, Madhesh, Nepal';
    const logoImage = templateConfig?.schoolLogoUrl || defaultLogoImage;
    const headerLogoSize = templateConfig?.headerLogoSize || 88;
    const headerLogoAlign: 'left' | 'center' = templateConfig?.headerLogoAlign === 'center' ? 'center' : 'left';

    const watermarkEnabled = templateConfig?.watermark?.enabled !== false;
    const watermarkLogo = templateConfig?.watermark?.logoUrl || logoImage;
    const watermarkOpacity =
      templateConfig?.watermark?.opacity !== undefined ? templateConfig.watermark.opacity : 0.08;
    const watermarkSize = templateConfig?.watermark?.size || 420;
    const watermarkX =
      templateConfig?.watermark?.positionX !== undefined ? templateConfig.watermark.positionX : 50;
    const watermarkY =
      templateConfig?.watermark?.positionY !== undefined ? templateConfig.watermark.positionY : 50;

    const fontFamilyCss = resolveTemplateFontCss(templateConfig?.typography?.primaryFont);
    const primaryColor = templateConfig?.typography?.primaryColor || '#1a2b4c';
    const borderColor = templateConfig?.typography?.borderColor || primaryColor;
    const pinkHeaderBg = templateConfig?.typography?.pinkHeaderBg || '#f0a4c2';

    const layoutElements: any[] = Array.isArray(templateConfig?.layoutElements)
      ? templateConfig.layoutElements
      : [];

    const isSectionVisible = (id: string) => {
      if (layoutElements.length === 0) return true;
      const el = layoutElements.find((item) => item?.id === id);
      return el ? el.visible !== false : true;
    };

    const customElements = layoutElements.filter(
      (el) =>
        el &&
        ![
          'el-header',
          'el-exam-heading',
          'el-student-info',
          'el-subject-table',
          'el-summary-cards',
          'el-lower-section',
          'el-footer-signatures',
        ].includes(el.id) &&
        el.visible !== false
    );
    const positionedCustomElements = customElements.filter(
      (el) => typeof el.x === 'number' || typeof el.y === 'number'
    );
    const flowCustomElements = customElements.filter(
      (el) => typeof el.x !== 'number' && typeof el.y !== 'number'
    );
    const regNoValue = String(student?.registrationNo || student?.regdNo || '').trim();

    // Canonical Nepal CDC 35% evaluation
    const evaluation = evaluateStudentResultCanonical(student);

    // Actual recorded behavioral assessments only — NEVER fabricated from percentage
    const recordedTraits: Array<{ name: string; grade: string }> = (() => {
      const raw = student?.behavioralAssessments || student?.traits;
      if (Array.isArray(raw)) {
        return raw
          .filter((item: any) => item && item.name && item.grade)
          .map((item: any) => ({ name: String(item.name), grade: String(item.grade) }));
      }
      if (raw && typeof raw === 'object') {
        return Object.entries(raw)
          .filter(([, val]) => val !== null && val !== undefined && String(val).trim() !== '')
          .map(([k, val]) => ({ name: k, grade: String(val) }));
      }
      return [];
    })();

    const authorizedRemark = evaluation.personalizedRemark;
    const isOverallNg = evaluation.isNg;
    const finalGrade = evaluation.overallGrade;
    const resultStatusText = isOverallNg
      ? 'NG (Non-Graded)'
      : evaluation.isPassed
      ? 'PASSED'
      : 'INCOMPLETE';
    const gpaDisplay = evaluation.gpaDisplay;
    const percentageDisplay = isOverallNg ? '-' : evaluation.percentageDisplay;
    const totalMarksDisplay =
      student?.total !== undefined && student?.total !== null
        ? student.total
        : student?.totalMarks !== undefined && student?.totalMarks !== null
        ? student.totalMarks
        : evaluation.totalObtained;
    const fullTotalDisplay =
      student?.fullTotal ?? student?.fullMarksTotal ?? evaluation.totalFullMarks;

    // Policy: Rank shown ONLY when an authorized stored historical rank (> 0) exists
    const showHistoricalRank = evaluation.authorizedHistoricalRank !== null;

    const publishedDateDisplay = (() => {
      if (student?.publishedAt) {
        try {
          const d =
            typeof student.publishedAt?.toDate === 'function'
              ? student.publishedAt.toDate()
              : new Date(student.publishedAt);
          if (!isNaN(d.getTime())) return formatBSDate(d);
        } catch (_) {}
      }
      return formatBSDate(new Date());
    })();

    const resolveDynamicToken = (tokenStr?: string) => {
      if (!tokenStr) return '';
      return tokenStr
        .replace(/\{studentName\}/g, String(student?.studentName || ''))
        .replace(/\{class\}/g, String(student?.class || ''))
        .replace(/\{rollNo\}/g, String(student?.rollNo || student?.rollNumberSnapshot || ''))
        .replace(/\{registrationNo\}/g, String(student?.registrationNo || student?.permanentStudentId || ''))
        .replace(/\{studentId\}/g, String(student?.permanentStudentId || student?.studentId || ''))
        .replace(/\{academicYear\}/g, String(student?.academicYear || ''))
        .replace(/\{examType\}/g, String(student?.examType || ''))
        .replace(/\{totalMarks\}/g, String(totalMarksDisplay))
        .replace(/\{percentage\}/g, percentageDisplay)
        .replace(/\{gpa\}/g, gpaDisplay)
        .replace(/\{grade\}/g, finalGrade)
        .replace(/\{rank\}/g, showHistoricalRank ? `#${evaluation.authorizedHistoricalRank}` : '-')
        .replace(/\{schoolName\}/g, schoolName)
        .replace(/\{schoolAddress\}/g, schoolAddress)
        .replace(/\{automatedRemarks\}/g, authorizedRemark);
    };

    return (
      <div
        ref={ref}
        style={{ fontFamily: fontFamilyCss }}
        className="bg-white p-4 w-[210mm] min-h-[297mm] mx-auto text-gray-900 relative flex flex-col shadow-lg print:shadow-none box-border"
      >
        {/* Double Border Frame */}
        <div
          className="border-[3px] rounded-sm flex-1 flex flex-col p-1 relative z-0 box-border"
          style={{ borderColor }}
        >
          <div
            className="border rounded-sm flex-1 flex flex-col relative z-0 overflow-hidden box-border"
            style={{ borderColor }}
          >
            {/* Background Watermark */}
            {watermarkEnabled && (
              <div
                className="absolute pointer-events-none z-0 transform -translate-x-1/2 -translate-y-1/2"
                style={{
                  left: `${watermarkX}%`,
                  top: `${watermarkY}%`,
                  opacity: watermarkOpacity,
                }}
              >
                <img
                  src={watermarkLogo}
                  alt="Watermark"
                  style={{ width: `${watermarkSize}px` }}
                  className="object-contain"
                />
              </div>
            )}

            <div className="relative z-10 flex flex-col h-full p-5 flex-1 box-border">
              {/* Header */}
              {isSectionVisible('el-header') && (
                <div
                  className={`flex ${
                    headerLogoAlign === 'center' ? 'flex-col items-center gap-2' : 'flex-row justify-between items-center'
                  } mb-3 pb-3 border-b-2`}
                  style={{ borderColor }}
                >
                  <img
                    src={logoImage}
                    alt="School Logo"
                    style={{ width: `${headerLogoSize}px`, height: `${headerLogoSize}px` }}
                    className="object-contain shrink-0"
                  />
                  <div className={`text-center flex-1 ${headerLogoAlign === 'left' ? 'px-4' : ''}`}>
                    <h1
                      className="text-3xl font-black uppercase tracking-wider leading-tight"
                      style={{ color: primaryColor }}
                    >
                      {schoolName}
                    </h1>
                    {schoolMotto && (
                      <p
                        className="text-xs italic font-semibold mt-0.5 opacity-80"
                        style={{ color: primaryColor }}
                      >
                        &ldquo;{schoolMotto}&rdquo;
                      </p>
                    )}
                    <h2 className="text-[11px] font-bold text-gray-600 tracking-widest uppercase mt-1">
                      {schoolAddress}
                    </h2>
                    <div
                      className="inline-block mt-2 text-white px-5 py-1 rounded-full shadow-sm"
                      style={{ backgroundColor: primaryColor }}
                    >
                      <span className="text-[11px] uppercase tracking-[0.18em] font-bold">
                        Academic Progress Report
                      </span>
                    </div>
                  </div>
                  {headerLogoAlign === 'left' && (
                    <div style={{ width: `${Math.min(headerLogoSize, 64)}px` }} className="shrink-0" />
                  )}
                </div>
              )}

              {/* Exam Heading */}
              {isSectionVisible('el-exam-heading') && (
                <div
                  className="text-center font-black text-lg mb-3 uppercase tracking-widest py-1.5 border border-blue-100 rounded bg-slate-50/60"
                  style={{ color: primaryColor }}
                >
                  {student?.academicYear
                    ? student.examType?.includes(student.academicYear)
                      ? student.examType
                      : `${student.examType} — Academic Year ${student.academicYear}`
                    : student?.examType}
                </div>
              )}

              {/* Student Info Card */}
              {isSectionVisible('el-student-info') && (
                <div
                  className="border rounded-lg p-3 mb-3 grid grid-cols-2 gap-y-1.5 text-xs font-bold uppercase tracking-wide flex-none bg-white/90"
                  style={{ borderColor }}
                >
                  <div className="border-r border-slate-200 pr-3">
                    Name:{' '}
                    <span className="font-bold ml-1.5 text-sm normal-case" style={{ color: primaryColor }}>
                      {student?.studentName || '-'}
                    </span>
                  </div>
                  <div className="pl-3">
                    Class / Section:{' '}
                    <span className="font-bold ml-1.5" style={{ color: primaryColor }}>
                      {student?.class || '-'}
                      {student?.section ? ` (${student.section})` : ''}
                    </span>
                  </div>
                  <div className="border-r border-slate-200 pr-3 pt-1.5 border-t border-slate-200">
                    Student ID:{' '}
                    <span className="font-bold ml-1.5 font-mono normal-case" style={{ color: primaryColor }}>
                      {student?.permanentStudentId || student?.studentId || '-'}
                    </span>
                  </div>
                  <div className="pl-3 pt-1.5 border-t border-slate-200">
                    Roll No:{' '}
                    <span className="font-bold ml-1.5" style={{ color: primaryColor }}>
                      {student?.rollNo || student?.rollNumberSnapshot || '-'}
                    </span>
                  </div>
                </div>
              )}

              {/* Official Nepal CDC Subject Marks Table */}
              {isSectionVisible('el-subject-table') && (
                <div className="border mb-3 flex-none box-border bg-white/95" style={{ borderColor }}>
                  <table className="w-full border-collapse text-[11px]" style={{ color: primaryColor }}>
                    <thead style={{ backgroundColor: pinkHeaderBg, color: primaryColor }}>
                      <tr>
                        <th className="border p-1.5 w-9 text-center" style={{ borderColor }} rowSpan={2}>
                          S.N.
                        </th>
                        <th className="border p-1.5 text-left" style={{ borderColor }} rowSpan={2}>
                          Subject
                        </th>
                        <th className="border p-1.5 w-14 text-center" style={{ borderColor }} rowSpan={2}>
                          Full Mark
                        </th>
                        <th className="border p-1.5 w-20 text-center" style={{ borderColor }} rowSpan={2}>
                          Pass Mark (35%)
                        </th>
                        <th className="border p-1 text-center" style={{ borderColor }} colSpan={2}>
                          Marks Obtained
                        </th>
                        <th className="border p-1.5 w-16 text-center" style={{ borderColor }} rowSpan={2}>
                          Total
                        </th>
                        <th className="border p-1.5 w-16 text-center" style={{ borderColor }} rowSpan={2}>
                          Grade
                        </th>
                      </tr>
                      <tr>
                        <th className="border p-1 w-16 text-center font-semibold" style={{ borderColor }}>
                          Theory
                        </th>
                        <th className="border p-1 w-16 text-center font-semibold" style={{ borderColor }}>
                          Practical
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {evaluation.subjects.map((sub, i) => {
                        const passDisplay =
                          sub.hasTh && sub.hasPr
                            ? `${sub.thPassMarks}+${sub.prPassMarks}`
                            : sub.hasTh
                            ? `${sub.thPassMarks}`
                            : `${sub.prPassMarks}`;
                        const displayTh = !sub.hasTh
                          ? 'N/A'
                          : sub.thMarks !== null && sub.thMarks !== undefined
                          ? String(sub.thMarks)
                          : '-';
                        const displayPr = !sub.hasPr
                          ? 'N/A'
                          : sub.prMarks !== null && sub.prMarks !== undefined
                          ? String(sub.prMarks)
                          : '-';

                        return (
                          <tr key={sub.subjectName} className={sub.isNg ? 'bg-rose-50/60' : ''}>
                            <td className="border border-slate-300 p-1.5 text-center">{i + 1}.</td>
                            <td className="border border-slate-300 p-1.5 font-bold">{sub.subjectName}</td>
                            <td className="border border-slate-300 p-1.5 text-center text-[10px]">
                              {sub.totalFullMarks}
                            </td>
                            <td className="border border-slate-300 p-1.5 text-center text-[10px]">
                              {passDisplay}
                            </td>
                            <td
                              className={`border border-slate-300 p-1.5 text-center font-bold ${
                                displayTh === 'AB' ? 'text-rose-700' : ''
                              }`}
                            >
                              {displayTh}
                            </td>
                            <td
                              className={`border border-slate-300 p-1.5 text-center font-bold ${
                                displayPr === 'AB' ? 'text-rose-700' : 'text-gray-600'
                              }`}
                            >
                              {displayPr}
                            </td>
                            <td className="border border-slate-300 p-1.5 text-center font-bold">
                              {sub.displayObtained}
                            </td>
                            <td
                              className={`border border-slate-300 p-1.5 text-center font-black ${
                                sub.isNg ? 'text-rose-700' : ''
                              }`}
                            >
                              {sub.finalGrade}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {/* NG Failed Subjects Banner */}
              {isOverallNg && evaluation.failedSubjects.length > 0 && (
                <div className="mb-3 px-3 py-1.5 rounded-lg bg-rose-50 border border-rose-300 text-[11px] font-bold text-rose-800">
                  NG (Non-Graded) — Subjects Requiring Improvement: {evaluation.failedSubjects.join(', ')}
                </div>
              )}

              {/* Performance Summary Cards */}
              {isSectionVisible('el-summary-cards') && (
                <div
                  className={`grid ${
                    showHistoricalRank ? 'grid-cols-6' : 'grid-cols-5'
                  } gap-2.5 mb-3 flex-none box-border`}
                >
                  <div className="border rounded-lg p-2 text-center bg-white" style={{ borderColor }}>
                    <p className="text-slate-500 text-[9px] font-black uppercase tracking-wider mb-0.5">
                      Total Marks
                    </p>
                    <p className="text-base font-black" style={{ color: primaryColor }}>
                      {totalMarksDisplay}
                      {fullTotalDisplay ? (
                        <span className="text-[10px] font-semibold text-slate-500">
                          /{fullTotalDisplay}
                        </span>
                      ) : null}
                    </p>
                  </div>

                  <div className="border rounded-lg p-2 text-center bg-white" style={{ borderColor }}>
                    <p className="text-slate-500 text-[9px] font-black uppercase tracking-wider mb-0.5">
                      Percentage
                    </p>
                    <p className="text-base font-black" style={{ color: primaryColor }}>
                      {percentageDisplay}
                    </p>
                  </div>

                  <div className="border rounded-lg p-2 text-center bg-white" style={{ borderColor }}>
                    <p className="text-slate-500 text-[9px] font-black uppercase tracking-wider mb-0.5">
                      GPA (CDC)
                    </p>
                    <p
                      className={`text-base font-black ${isOverallNg ? 'text-rose-700' : ''}`}
                      style={!isOverallNg ? { color: primaryColor } : undefined}
                    >
                      {gpaDisplay}
                    </p>
                  </div>

                  <div className="border rounded-lg p-2 text-center bg-white" style={{ borderColor }}>
                    <p className="text-slate-500 text-[9px] font-black uppercase tracking-wider mb-0.5">
                      Final Grade
                    </p>
                    <p
                      className={`text-base font-black ${isOverallNg ? 'text-rose-700' : ''}`}
                      style={!isOverallNg ? { color: primaryColor } : undefined}
                    >
                      {finalGrade}
                    </p>
                  </div>

                  <div className="border rounded-lg p-2 text-center bg-white" style={{ borderColor }}>
                    <p className="text-slate-500 text-[9px] font-black uppercase tracking-wider mb-0.5">
                      Result Status
                    </p>
                    <p
                      className={`text-xs font-black mt-1 ${
                        isOverallNg
                          ? 'text-rose-700'
                          : evaluation.isPassed
                          ? 'text-emerald-700'
                          : 'text-slate-500'
                      }`}
                    >
                      {resultStatusText}
                    </p>
                  </div>

                  {showHistoricalRank && (
                    <div
                      className="border rounded-lg p-2 text-center bg-amber-50/50"
                      style={{ borderColor }}
                    >
                      <p className="text-slate-500 text-[9px] font-black uppercase tracking-wider mb-0.5">
                        Historical Rank
                      </p>
                      <p className="text-base font-black" style={{ color: primaryColor }}>
                        #{evaluation.authorizedHistoricalRank}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* Lower Section: Recorded Remarks/Traits + Official Nepal CDC Grading Scale */}
              {isSectionVisible('el-lower-section') && (
                <div className="flex gap-3 flex-none box-border min-h-0">
                  {/* Left: Recorded Behavioral Assessment & Bold Personalized Remark */}
                  <div
                    className="border rounded-lg overflow-hidden flex-[0.46] flex flex-col bg-white"
                    style={{ borderColor }}
                  >
                    <div className="px-3 py-1.5 text-white shrink-0" style={{ backgroundColor: primaryColor }}>
                      <h3 className="text-[10px] font-black uppercase tracking-widest">
                        Assessment &amp; Remarks
                      </h3>
                    </div>
                    <div className="flex flex-col flex-1 p-3 justify-between gap-2">
                      <div>
                        <p className="text-[10px] font-bold uppercase text-slate-500 mb-1.5">
                          Behavioral Traits
                        </p>
                        {recordedTraits.length > 0 ? (
                          <div className="flex flex-col space-y-1.5">
                            {recordedTraits.map((trait, idx) => (
                              <div
                                key={idx}
                                className="flex justify-between items-center border-b border-gray-100 pb-0.5 last:border-0"
                              >
                                <span className="text-[10px] font-bold" style={{ color: primaryColor }}>
                                  {trait.name}
                                </span>
                                <span className="text-[10px] font-black" style={{ color: primaryColor }}>
                                  {trait.grade}
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <p className="text-[10px] italic text-slate-500">
                            Not recorded for this examination.
                          </p>
                        )}
                      </div>

                      <div className="pt-2 border-t border-gray-200">
                        <p className="text-[10px] font-bold uppercase text-slate-500 mb-1">
                          Personalized Remark
                        </p>
                        {authorizedRemark ? (
                          <p className="text-[11px] font-bold leading-snug" style={{ color: primaryColor }}>
                            <strong className="font-extrabold">{authorizedRemark}</strong>
                          </p>
                        ) : (
                          <p className="text-[10px] italic text-slate-500">
                            No additional remarks recorded.
                          </p>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Right: Official Nepal CDC / NEB Letter Grading Scale */}
                  <div
                    className="border rounded-lg overflow-hidden flex-[0.54] flex flex-col bg-white"
                    style={{ borderColor }}
                  >
                    <table className="w-full text-left text-[9.5px] border-collapse h-full">
                      <thead className="text-white" style={{ backgroundColor: primaryColor }}>
                        <tr>
                          <th className="px-2.5 py-1.5 font-bold uppercase tracking-wider">
                            Interval (%)
                          </th>
                          <th className="px-2 py-1.5 font-bold uppercase tracking-wider text-center">
                            Grade
                          </th>
                          <th className="px-2 py-1.5 font-bold uppercase tracking-wider text-center">
                            GPA
                          </th>
                          <th className="px-2.5 py-1.5 font-bold uppercase tracking-wider">
                            Description
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100 font-semibold" style={{ color: primaryColor }}>
                        {NEPAL_CDC_GRADING_SCALE.map((row) => (
                          <tr key={row.grade} className={row.grade === 'NG' ? 'bg-rose-50/50' : ''}>
                            <td className="px-2.5 py-1">{row.interval}</td>
                            <td className="px-2 py-1 text-center font-black">{row.grade}</td>
                            <td className="px-2 py-1 text-center font-mono">{row.gpa}</td>
                            <td className="px-2.5 py-1 text-slate-700">{row.description}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Flow Custom Designer Elements (Text / Field / Divider) — Aligned with ResultTemplateDesigner */}
              {flowCustomElements.length > 0 && (
                <div className="mt-2.5 space-y-1.5">
                  {flowCustomElements.map((el) =>
                    el.type === 'divider' ? (
                      <hr key={el.id} className="border-t" style={{ borderColor: el.color || borderColor }} />
                    ) : (
                      <div
                        key={el.id}
                        style={{
                          fontSize: `${el.fontSize || 11}px`,
                          fontWeight: el.fontWeight === 'black' ? 900 : el.fontWeight === 'bold' ? 700 : 400,
                          color: el.color || primaryColor,
                          textAlign: el.textAlign || 'left',
                        }}
                      >
                        {el.type === 'field' ? resolveDynamicToken(el.fieldToken) : el.content}
                      </div>
                    )
                  )}
                </div>
              )}

              <p className="text-[9px] text-slate-500 mt-2 text-center">
                Grading Policy: Nepal CDC / NEB Standard — Independent 35% pass threshold required in each configured Theory and Practical component. AB = Absent (Non-Graded).
              </p>

              {/* Spacer */}
              <div className="flex-1 min-h-[16px]" />

              {/* Footer with Signatures */}
              {isSectionVisible('el-footer-signatures') && (
                <div className="flex justify-between items-end px-2 pt-4 shrink-0 box-border border-t border-gray-200 mt-3">
                  <div className="flex flex-col items-center">
                    <div className="font-bold italic text-[11px] mb-1.5" style={{ color: primaryColor }}>
                      {publishedDateDisplay}
                    </div>
                    <div className="w-32 border-b-2" style={{ borderColor }} />
                    <div className="mt-1 font-bold text-[10px] uppercase" style={{ color: primaryColor }}>
                      Date of Issue
                    </div>
                  </div>

                  <div className="flex flex-col items-center">
                    <div className="w-32 border-b-2 mt-7" style={{ borderColor }} />
                    <div className="mt-1 font-bold text-[10px] uppercase" style={{ color: primaryColor }}>
                      Class Teacher
                    </div>
                  </div>

                  <div className="flex flex-col items-center">
                    <div className="w-32 border-b-2 mt-7" style={{ borderColor }} />
                    <div className="mt-1 font-bold text-[10px] uppercase" style={{ color: primaryColor }}>
                      Principal
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Absolutely Positioned Custom Designer Elements (x/y mm coordinates) */}
        {positionedCustomElements.map((el) => {
          const px = Math.max(15, Math.min(195, Number(el.x ?? 17)));
          const py = Math.max(15, Math.min(282, Number(el.y ?? 240)));
          const transformX =
            el.textAlign === 'center' ? '-50%' : el.textAlign === 'right' ? '-100%' : '0%';
          return el.type === 'divider' ? (
            <hr
              key={el.id}
              className="absolute z-20 border-t pointer-events-none"
              style={{
                left: `${px}mm`,
                top: `${py}mm`,
                width: `${Math.max(10, Math.min(180, Number(el.width || 60)))}mm`,
                borderColor: el.color || borderColor,
              }}
            />
          ) : (
            <div
              key={el.id}
              className="absolute z-20 pointer-events-none whitespace-nowrap"
              style={{
                left: `${px}mm`,
                top: `${py}mm`,
                transform: `translateX(${transformX})`,
                fontSize: `${el.fontSize || 11}px`,
                fontWeight: el.fontWeight === 'black' ? 900 : el.fontWeight === 'bold' ? 700 : 400,
                color: el.color || primaryColor,
                textAlign: el.textAlign || 'left',
              }}
            >
              {el.type === 'field' ? resolveDynamicToken(el.fieldToken) : el.content}
            </div>
          );
        })}
      </div>
    );
  }
);
