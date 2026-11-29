import React, { useState, useEffect, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CheckCircle2, Download, PieChart as PieChartIcon, Loader2, Search, User, ClipboardList, Filter, RotateCcw, AlertTriangle, X, Globe, ShieldCheck } from 'lucide-react';
import { auth, db } from '../firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { collection, query, where, getDocs, doc, getDoc, updateDoc } from 'firebase/firestore';
import { useAuth } from '../contexts/AuthContext';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts';

import { StudentResult } from '../data/resultsState';
import { evaluateStudentResultCanonical } from '../lib/canonicalResultEvaluator';
import { buildReportCardPdfAsync } from '../lib/reportCardPdfGenerator';
import { ExportFeedback, runGuardedExportAction } from '../lib/exportActionRunner';
import {
  fetchLinkedSiblingsForUser,
  getActiveSiblingUid,
  setActiveSiblingChild,
  SiblingChildSummary,
  SIBLING_SWITCH_EVENT,
} from '../lib/siblingFamilyAccountEngine';
import { Users, ArrowRightLeft } from 'lucide-react';

export default function Result() {
  const [searchParams, setSearchParams] = useSearchParams();
  const urlStudentId = searchParams.get('studentId') || searchParams.get('id') || searchParams.get('uid');
  const initialLangParam = String(searchParams.get('lang') || '').trim().toLowerCase();

  const [noticeLang, setNoticeLang] = useState<'ne' | 'en'>(initialLangParam === 'en' ? 'en' : 'ne');
  const [portalLogoFailed, setPortalLogoFailed] = useState(false);
  const [publicationNotices, setPublicationNotices] = useState<any[]>([]);
  const [noticeSchoolMeta, setNoticeSchoolMeta] = useState<{
    nameNe: string;
    nameEn: string;
    addressNe: string;
    addressEn: string;
    logoUrl: string;
  }>({
    nameNe: 'शिक्षान्तर एकेडेमी',
    nameEn: 'Shikshantar Academy',
    addressNe: 'बस्तिपुर, कर्जन्हा–०५, सिरहा, नेपाल',
    addressEn: 'Bastipur, Karjanha-05, Siraha, Nepal',
    logoUrl: '/logo.png'
  });

  useEffect(() => {
    const lp = String(searchParams.get('lang') || '').trim().toLowerCase();
    if (lp === 'en') setNoticeLang('en');
    else if (lp === 'ne') setNoticeLang('ne');
  }, [searchParams]);

  const handleToggleNoticeLang = (lang: 'ne' | 'en') => {
    setNoticeLang(lang);
    const next = new URLSearchParams(searchParams);
    next.set('lang', lang);
    setSearchParams(next, { replace: true });
  };

  const [studentId, setStudentId] = useState('');
  const [results, setResults] = useState<StudentResult[]>([]);
  const [activeTab, setActiveTab] = useState<string>('');
  const [filterAcademicYear, setFilterAcademicYear] = useState<string>('ALL');
  const [filterExamType, setFilterExamType] = useState<string>('ALL');
  const [generatingPdf, setGeneratingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [exportingClassPdf, setExportingClassPdf] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<ExportFeedback | null>(null);
  const [activeTemplate, setActiveTemplate] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [searchStudentId, setSearchStudentId] = useState(urlStudentId || '');
  const [userRole, setUserRole] = useState('guest');
  const [childrenList, setChildrenList] = useState<any[]>([]);
  const [selectedChildId, setSelectedChildId] = useState<string>('');
  const [compareExamA, setCompareExamA] = useState<string>('');
  const [compareExamB, setCompareExamB] = useState<string>('');
  const [resultsError, setResultsError] = useState<string | null>(null);
  const [lastTargetUid, setLastTargetUid] = useState<string>('');

  const fetchResults = async (targetUid: string, resolvedRole?: string) => {
     setLoading(true);
     setResultsError(null);
     try {
         const currentUser = auth.currentUser;
         const effectiveRole = resolvedRole || userRole;
         const studentUid = (effectiveRole === 'student' && currentUser && !selectedChildId) ? currentUser.uid : targetUid;
         setLastTargetUid(studentUid || targetUid || '');

         if (!currentUser || !studentUid) {
             setResults([]);
             setLoading(false);
             return;
         }

         const idToken = await currentUser.getIdToken();
         const params = new URLSearchParams();
         if (effectiveRole !== 'student' || studentUid !== currentUser.uid) {
           params.set('studentId', studentUid);
         }

         const qs = params.toString();
         const res = await fetch(`/api/student/published-results${qs ? `?${qs}` : ''}`, {
           headers: { Authorization: `Bearer ${idToken}` }
         });
         const json = await res.json().catch(() => ({}));

         if (!res.ok || !json.success) {
           throw new Error(json.error || `Failed to load published results (${res.status}).`);
         }

         if (json.activeTemplate) {
           setActiveTemplate(json.activeTemplate);
         }

         const rawList: any[] = Array.isArray(json.results) ? json.results : [];
         const parsedData: StudentResult[] = rawList.map((rawRecord: any) => {
           const evaluated = evaluateStudentResultCanonical(rawRecord);
           return {
             ...rawRecord,
             total: rawRecord.total ?? rawRecord.totalMarks ?? evaluated.totalObtained,
             totalMarks: rawRecord.totalMarks ?? rawRecord.total ?? evaluated.totalObtained,
             fullTotal: rawRecord.fullTotal ?? evaluated.totalFullMarks,
             percentage: evaluated.isNg ? null : evaluated.overallPercentage,
             grade: evaluated.overallGrade,
             gpa: evaluated.overallGpa,
             gpaDisplay: evaluated.gpaDisplay,
             overallStatus: evaluated.overallStatus,
             failedSubjects: evaluated.failedSubjects,
             rank: evaluated.authorizedHistoricalRank,
           };
         });

         setResults(parsedData);
         if (parsedData.length > 0) {
             setActiveTab(parsedData[parsedData.length - 1].examId || parsedData[parsedData.length - 1].examType);
         }

         // Load authenticated bilingual publication notices (Nepali default + English translation)
         try {
           const noticeRes = await fetch(`/api/student/publication-notices${qs ? `?${qs}` : ''}`, {
             headers: { Authorization: `Bearer ${idToken}` }
           });
           const noticeJson = await noticeRes.json().catch(() => ({}));
           if (noticeRes.ok && noticeJson.success) {
             if (noticeJson.school) setNoticeSchoolMeta(noticeJson.school);
             setPublicationNotices(Array.isArray(noticeJson.notices) ? noticeJson.notices : []);
           } else {
             setPublicationNotices([]);
           }
         } catch (_) {
           setPublicationNotices([]);
         }
     } catch (err: any) {
         console.error("Error retrieving student results:", err);
         setResults([]);
         setPublicationNotices([]);
         setResultsError(err?.message || 'Unable to load published results. Please try again.');
     } finally {
         setLoading(false);
     }
  };

  const { userRole: contextRole, userProfile: contextProfile, isAuthenticated } = useAuth();

  useEffect(() => {
    let unsubAuth = onAuthStateChanged(auth, async (user) => {
       if (!user) {
           setUserRole('guest');
           setResults([]);
           setLoading(false);
           return;
       }

       try {
           const uDoc = await getDoc(doc(db, 'users', user.uid));
           let role = '';
           let uidToUse = null;

           if (uDoc.exists()) {
               const userData = uDoc.data();
               const rawRole = String(userData.role || '').trim().toLowerCase();
               role = rawRole === 'class_teacher' ? 'teacher' : rawRole;
               if (!role || !isAuthenticated) {
                   setUserRole('guest');
                   setResults([]);
                   setLoading(false);
                   return;
               }
               setUserRole(role);

               if (urlStudentId) {
                   uidToUse = urlStudentId;
                   setSearchStudentId(urlStudentId);
               } else if (role === 'student') {
                   const siblingInfo = await fetchLinkedSiblingsForUser(user.uid);
                   if (siblingInfo.siblings.length > 1) {
                       setChildrenList(siblingInfo.siblings);
                       const activeUid = selectedChildId || getActiveSiblingUid(user.uid, siblingInfo.siblings);
                       if (!selectedChildId) {
                           setSelectedChildId(activeUid);
                       }
                       uidToUse = activeUid;
                   } else if (userData.children && userData.children.length > 0) {
                       setChildrenList(userData.children);
                       const activeId = selectedChildId || userData.children[0].uid || userData.children[0].studentId;
                       if (!selectedChildId) {
                           setSelectedChildId(activeId);
                       }
                       uidToUse = activeId;
                   } else {
                       uidToUse = user.uid;
                   }
               } else {
                   uidToUse = localStorage.getItem('adminSearchStudentId');
               }
           } else if (isAuthenticated && contextRole === 'admin' && contextProfile) {
               role = 'admin';
               setUserRole('admin');
               uidToUse = urlStudentId || localStorage.getItem('adminSearchStudentId');
               if (urlStudentId) setSearchStudentId(urlStudentId);
           } else {
               setUserRole('guest');
               setResults([]);
               setLoading(false);
               return;
           }

           setStudentId(uidToUse || '');
           if (uidToUse) {
               await fetchResults(uidToUse, role);
           } else {
               setLoading(false);
           }
       } catch (err) {
           console.error("Error in auth/data load check:", err);
           setLoading(false);
       }
    });

    return () => {
       unsubAuth();
    };
  }, [selectedChildId, urlStudentId, isAuthenticated, contextRole, contextProfile]);

  const handleChildChange = (childId: string) => {
     const matched = childrenList.find((c: any) => (c.uid || c.studentId) === childId);
     if (matched && matched.uid) {
       setActiveSiblingChild(matched as SiblingChildSummary);
     }
     setSelectedChildId(childId);
     setStudentId(childId);
     localStorage.setItem('studentId', childId);
     fetchResults(childId);
  };

  useEffect(() => {
    const handleSiblingSwitch = (e: Event) => {
      const detail = (e as CustomEvent<SiblingChildSummary>).detail;
      if (detail?.uid && detail.uid !== selectedChildId) {
        setSelectedChildId(detail.uid);
        setStudentId(detail.uid);
        fetchResults(detail.uid);
      }
    };
    window.addEventListener(SIBLING_SWITCH_EVENT, handleSiblingSwitch);
    return () => window.removeEventListener(SIBLING_SWITCH_EVENT, handleSiblingSwitch);
  }, [selectedChildId]);

  const handleAdminSearch = (e: React.FormEvent) => {
      e.preventDefault();
      if (!searchStudentId.trim()) return;
      localStorage.setItem('adminSearchStudentId', searchStudentId.trim());
      setStudentId(searchStudentId.trim());
      fetchResults(searchStudentId.trim());
  };

  // Extract dynamic available academic years from results
  const availableYears = useMemo(() => {
     return Array.from(new Set(results.map(r => r.academicYear).filter(Boolean))).sort().reverse();
  }, [results]);

  // Extract dynamic available exam types from results
  const availableExamTypes = useMemo(() => {
     return Array.from(new Set(results.map(r => r.examType).filter(Boolean)));
  }, [results]);

  // Combined filtering by Academic Year & Exam Type
  const filteredResults = useMemo(() => {
     return results.filter(r => {
        const matchYear = filterAcademicYear === 'ALL' || String(r.academicYear) === String(filterAcademicYear);
        const matchExam = filterExamType === 'ALL' || r.examType === filterExamType;
        return matchYear && matchExam;
     });
  }, [results, filterAcademicYear, filterExamType]);

  // Group filtered results into dynamically available exam types/IDs to act as tab navigation
  const availableExams = useMemo(() => {
     return Array.from(new Set(filteredResults.map(r => r.examType)));
  }, [filteredResults]);

  // Select active result based on activeTab or default to latest filtered result
  const currentResult = useMemo(() => {
     if (filteredResults.length === 0) return null;
     const match = filteredResults.find(r => r.examId === activeTab || r.examType === activeTab);
     return match || filteredResults[filteredResults.length - 1];
  }, [filteredResults, activeTab]);

  // Synchronize activeTab when filteredResults change
  useEffect(() => {
     if (filteredResults.length > 0) {
        const exists = filteredResults.some(r => r.examId === activeTab || r.examType === activeTab);
        if (!exists) {
           const last = filteredResults[filteredResults.length - 1];
           setActiveTab(last.examId || last.examType);
        }
     }
  }, [filteredResults, activeTab]);

  const resetFilters = () => {
     setFilterAcademicYear('ALL');
     setFilterExamType('ALL');
  };

  const currentEvaluation = useMemo(() => {
     return currentResult ? evaluateStudentResultCanonical(currentResult) : null;
  }, [currentResult]);

  const chartData = useMemo(() => {
     if (!currentResult) return [];
     return Object.entries(currentResult.subjects).map(([sub, rawMarks]) => {
         const marks: any = rawMarks;
         const myMarks = marks.obtained === "AB" ? 0 : Number(marks.obtained) || 0;
         let highest = currentResult.highestMarks?.[sub];
         if (highest === undefined || highest < myMarks) {
             highest = myMarks;
         }
         let average = (currentResult as any).classAverages?.[sub] || 0;
         return {
            subject: sub,
            myMarks: myMarks,
            highestMarks: highest,
            classAverage: Number(average) || 0
         };
     });
  }, [currentResult]);

  const comparisonStats = useMemo(() => {
     if (!currentResult) return null;
     let aboveAvgCount = 0;
     let totalSubjectsCount = 0;
     let highestMargin = -999;
     let highestMarginSubject = '';
     
     Object.entries(currentResult.subjects).forEach(([sub, rawMarks]) => {
         const marks: any = rawMarks;
         const myMarks = marks.obtained === "AB" ? 0 : Number(marks.obtained) || 0;
         const avg = Number((currentResult as any).classAverages?.[sub]) || 0;
         
         totalSubjectsCount++;
         if (myMarks >= avg) {
             aboveAvgCount++;
         }
         
         const margin = myMarks - avg;
         if (margin > highestMargin) {
             highestMargin = margin;
             highestMarginSubject = sub;
         }
     });

     return {
         aboveAvgCount,
         totalSubjectsCount,
         highestMargin,
         highestMarginSubject
     };
  }, [currentResult]);

  useEffect(() => {
    let cancelled = false;
    getDoc(doc(db, 'settings', 'result_template'))
      .then((snap) => {
        if (!cancelled && snap.exists()) setActiveTemplate(snap.data());
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const downloadPDFReport = async () => {
      if (!currentResult || generatingPdf) return;
      setGeneratingPdf(true);
      setPdfError(null);
      try {
          const pdf = await buildReportCardPdfAsync(currentResult, activeTemplate);
          pdf.save(`${currentResult.studentName}_${currentResult.examType}_ReportCard.pdf`);
      } catch (err: any) {
          console.error("PDF generation failed:", err);
          setPdfError(`Could not generate report card PDF: ${err?.message || 'Please retry.'}`);
      } finally {
          setGeneratingPdf(false);
      }
  };

   const downloadClassResultExcel = async () => {
      if (!currentResult) return;
      await runGuardedExportAction(
         {
            isLocked: () => exportingExcel || exportingClassPdf,
            setLoading: setExportingExcel,
            setFeedback: setExportFeedback,
         },
         async () => {
            const summariesSnap = await getDocs(query(collection(db, 'resultSummary'), where('examId', '==', currentResult.examId)));
            if (summariesSnap.empty) {
               throw new Error('No published class records found for this examination.');
            }
            const resultsSnap = await getDocs(query(collection(db, 'results'), where('examId', '==', currentResult.examId)));

            const resultsByStudent: Record<string, any> = {};
            resultsSnap.forEach(docSnap => {
               const data = docSnap.data();
               if (!resultsByStudent[data.studentId]) resultsByStudent[data.studentId] = {};
               resultsByStudent[data.studentId][data.subject] = data.marks;
            });

            const excelData = summariesSnap.docs.map(dSnap => {
               const data = dSnap.data();
               const isNg = data.resultStatus === 'NG' || data.isNg === true || data.grade === 'NG';
               const row: Record<string, any> = {
                  "Student ID": data.studentId,
                  "Student Name": data.studentName,
                  "Class": data.class,
                  "Total Marks": data.total ?? data.totalMarks ?? '-',
                  "Percentage": isNg ? '-' : (typeof data.percentage === 'number' ? Number(data.percentage.toFixed(2)) : '-'),
                  "GPA": isNg ? '-' : (data.gpa !== null && data.gpa !== undefined ? Number(data.gpa).toFixed(2) : '-'),
                  "Grade": isNg ? 'NG' : (data.grade || '-'),
                  ...resultsByStudent[data.studentId]
               };
               if (data.rankAuthorized !== false && Number(data.rank) > 0) {
                  row["Rank"] = data.rank;
               }
               return row;
            });

            const hasHistoricalRank = excelData.some(r => Number(r.Rank) > 0);
            if (hasHistoricalRank) {
               excelData.sort((a, b) => (a.Rank || 999) - (b.Rank || 999));
            }

            const columns = [
               { header: 'Student ID', key: 'Student ID', width: 15 },
               { header: 'Student Name', key: 'Student Name', width: 25 },
               { header: 'Class', key: 'Class', width: 15 },
               { header: 'Total Marks', key: 'Total Marks', width: 15 },
               { header: 'Percentage', key: 'Percentage', width: 15 },
               { header: 'GPA', key: 'GPA', width: 15 },
               { header: 'Grade', key: 'Grade', width: 15 },
               ...(hasHistoricalRank ? [{ header: 'Rank', key: 'Rank', width: 15 }] : []),
            ];

            if (excelData.length > 0) {
               const firstStudent = excelData[0];
               const baseKeys = ['Student ID', 'Student Name', 'Class', 'Total Marks', 'Percentage', 'GPA', 'Grade', 'Rank'];
               Object.keys(firstStudent).forEach(key => {
                  if (!baseKeys.includes(key)) {
                     columns.push({ header: key, key: key, width: 20 });
                  }
               });
            }

            const { exportToExcel } = await import('../lib/excelExport');
            await exportToExcel(`Class_${currentResult.class}_${currentResult.examType}_Results`, `Class ${currentResult.class} | ${currentResult.examType} Results`, columns, excelData);
            return `Downloaded Class ${currentResult.class} (${currentResult.examType}) Excel sheet.`;
         },
         'Could not export class Excel sheet',
         'excel'
      );
   };

   const downloadClassResultPDF = async () => {
      if (!currentResult) return;
      await runGuardedExportAction(
         {
            isLocked: () => exportingExcel || exportingClassPdf,
            setLoading: setExportingClassPdf,
            setFeedback: setExportFeedback,
         },
         async () => {
            const summariesSnap = await getDocs(query(collection(db, 'resultSummary'), where('examId', '==', currentResult.examId)));
            if (summariesSnap.empty) {
               throw new Error('No published class records found for this examination.');
            }

            const pdfData = summariesSnap.docs.map(dSnap => dSnap.data());
            const hasHistoricalRank = pdfData.some(s => s.rankAuthorized !== false && Number(s.rank) > 0);
            if (hasHistoricalRank) {
               pdfData.sort((a, b) => (a.rank || 999) - (b.rank || 999));
            }

            const columns = hasHistoricalRank
               ? ['Rank', 'Student ID', 'Name', 'Class', 'Total', 'Pct', 'GPA', 'Grade']
               : ['Student ID', 'Name', 'Class', 'Total', 'Pct', 'GPA', 'Grade'];
            const body = pdfData.map(s => {
               const isNg = s.resultStatus === 'NG' || s.isNg === true || s.grade === 'NG';
               const totalVal = s.total ?? s.totalMarks ?? '-';
               const pctStr = isNg ? '-' : (typeof s.percentage === 'number' ? `${s.percentage.toFixed(1)}%` : '-');
               const gpaStr = isNg ? '-' : (s.gpa !== null && s.gpa !== undefined ? Number(s.gpa).toFixed(2) : '-');
               const gradeStr = isNg ? 'NG' : (s.grade || '-');
               const baseRow = [
                  s.studentId || '-',
                  s.studentName || '-',
                  s.class || '-',
                  `${totalVal}/${s.fullTotal ?? '-'}`,
                  pctStr,
                  gpaStr,
                  gradeStr
               ];
               return hasHistoricalRank ? [s.rankAuthorized !== false && Number(s.rank) > 0 ? s.rank : '-', ...baseRow] : baseRow;
            });

            const { exportToPDF } = await import('../lib/pdfExport');
            await exportToPDF(`Class ${currentResult.class} | ${currentResult.examType} Results`, columns, body, `Class_${currentResult.class}_${currentResult.examType}_Results`, true);
            return `Downloaded Class ${currentResult.class} (${currentResult.examType}) PDF summary.`;
         },
         'Could not export class PDF',
         'classPdf'
      );
   };

  const latestNotice = publicationNotices.length > 0 ? publicationNotices[0] : null;
  const activeLocalized = latestNotice?.localizedNotice?.[noticeLang] || null;

  return (
    <div className="flex flex-col gap-5 pb-20 max-w-full overflow-x-hidden">
      {/* OFFICIAL BILINGUAL RESULT PUBLICATION NOTICE HEADER (Nepali Default / English via ?lang=en or Toggle) */}
      {userRole !== 'guest' && (
        <section
          aria-label={noticeLang === 'ne' ? 'आधिकारिक परीक्षाफल सूचना' : 'Official Result Publication Notice'}
          data-testid="official-publication-notice"
          className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden"
        >
          <div className="bg-[#0B3D91] text-white px-4 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              {!portalLogoFailed ? (
                <img
                  src={noticeSchoolMeta.logoUrl || '/logo.png'}
                  alt={noticeLang === 'ne' ? `${noticeSchoolMeta.nameNe} लोगो` : `${noticeSchoolMeta.nameEn} Logo`}
                  onError={() => setPortalLogoFailed(true)}
                  className="w-11 h-11 rounded-full bg-white p-1 object-contain shrink-0 border border-white/30"
                />
              ) : (
                <div className="w-11 h-11 rounded-full bg-white/15 border border-white/30 flex items-center justify-center font-black text-sm shrink-0">
                  SA
                </div>
              )}
              <div className="min-w-0">
                <h1 className="text-base sm:text-lg font-black tracking-tight truncate">
                  {noticeLang === 'ne' ? noticeSchoolMeta.nameNe : noticeSchoolMeta.nameEn}
                </h1>
                <p className="text-xs text-blue-100 truncate">
                  {noticeLang === 'ne' ? noticeSchoolMeta.addressNe : noticeSchoolMeta.addressEn}
                </p>
              </div>
            </div>

            {/* Accessible Segmented Nepali / English Language Switcher */}
            <div
              className="inline-flex items-center bg-white/15 rounded-lg p-1 self-start sm:self-auto shrink-0"
              role="group"
              aria-label="Notice Language"
            >
              <Globe className="w-3.5 h-3.5 text-blue-100 mx-1.5" />
              <button
                type="button"
                data-testid="portal-lang-ne"
                onClick={() => handleToggleNoticeLang('ne')}
                className={`px-2.5 py-1 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                  noticeLang === 'ne' ? 'bg-white text-[#0B3D91]' : 'text-white hover:bg-white/10'
                }`}
              >
                नेपाली
              </button>
              <button
                type="button"
                data-testid="portal-lang-en"
                onClick={() => handleToggleNoticeLang('en')}
                className={`px-2.5 py-1 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                  noticeLang === 'en' ? 'bg-white text-[#0B3D91]' : 'text-white hover:bg-white/10'
                }`}
              >
                English
              </button>
            </div>
          </div>

          {activeLocalized && (
            <div className="p-4 sm:p-6 space-y-4">
              <div className="space-y-1.5">
                <div className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-md">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>
                    {noticeLang === 'ne' ? 'परीक्षाफल प्रकाशित भएको आधिकारिक सूचना' : 'Official Examination Result Notice'}
                  </span>
                </div>
                <p className="text-sm font-bold text-slate-900 pt-1" data-testid="portal-notice-greeting">
                  {activeLocalized.greeting}
                  {activeLocalized.salutation ? ` ${activeLocalized.salutation}` : ''}
                </p>
                <p className="text-xs sm:text-sm text-slate-700 leading-relaxed" data-testid="portal-notice-intro">
                  {activeLocalized.introParagraph || activeLocalized.intro}
                </p>
              </div>

              {Array.isArray(activeLocalized.rows || activeLocalized.children) &&
                (activeLocalized.rows || activeLocalized.children).length > 0 && (
                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  {/* Desktop Table */}
                  <table className="hidden sm:table w-full text-left border-collapse text-xs sm:text-sm">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-700 font-bold">
                        <th className="py-2.5 px-3.5">{noticeLang === 'ne' ? 'विद्यार्थीको नाम' : 'Student Name'}</th>
                        <th className="py-2.5 px-3.5">{noticeLang === 'ne' ? 'कक्षा' : 'Class'}</th>
                        <th className="py-2.5 px-3.5">{noticeLang === 'ne' ? 'परीक्षा' : 'Examination'}</th>
                        <th className="py-2.5 px-3.5">{noticeLang === 'ne' ? 'शैक्षिक सत्र' : 'Academic Year'}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {(activeLocalized.rows || activeLocalized.children).map((row: any, idx: number) => (
                        <tr key={`${row.studentName}-${row.classDisplay || row.className}-${idx}`} className="bg-white">
                          <td className="py-2.5 px-3.5 font-bold text-slate-900">{row.studentName}</td>
                          <td className="py-2.5 px-3.5 text-slate-700">{row.classDisplay || row.className}</td>
                          <td className="py-2.5 px-3.5 text-slate-700">{row.examDisplay || row.examName}</td>
                          <td className="py-2.5 px-3.5 text-slate-700 tabular-nums">{row.academicYearDisplay || row.academicYear}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {/* Mobile Cards */}
                  <div className="sm:hidden divide-y divide-slate-200">
                    {(activeLocalized.rows || activeLocalized.children).map((row: any, idx: number) => (
                      <div key={`${row.studentName}-m-${idx}`} className="p-3 bg-white space-y-1 text-xs">
                        <div className="font-bold text-slate-900 text-sm">{row.studentName}</div>
                        <div className="text-slate-600">
                          {noticeLang === 'ne' ? 'कक्षा' : 'Class'}: <strong className="text-slate-800">{row.classDisplay || row.className}</strong>
                        </div>
                        <div className="text-slate-600">
                          {noticeLang === 'ne' ? 'परीक्षा' : 'Exam'}: <strong className="text-slate-800">{row.examDisplay || row.examName}</strong>
                        </div>
                        <div className="text-slate-600">
                          {noticeLang === 'ne' ? 'शैक्षिक सत्र' : 'Academic Year'}: <strong className="text-slate-800">{row.academicYearDisplay || row.academicYear}</strong>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {activeLocalized.closingParagraph && (
                <p className="text-xs sm:text-sm text-slate-700 leading-relaxed">
                  {activeLocalized.closingParagraph}
                </p>
              )}

              <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 leading-relaxed">
                {activeLocalized.privacyNote}
              </p>
            </div>
          )}
        </section>
      )}

      {childrenList.length > 1 && (
         <div className="bg-white p-4 sm:p-5 rounded-2xl border border-blue-200 flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between shadow-sm">
            <div className="flex items-center gap-3">
               <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center shrink-0">
                 <Users className="w-5 h-5" />
               </div>
               <div>
                 <h3 className="font-black text-slate-900 text-sm">Family Linked Sibling Switcher ({childrenList.length} Children)</h3>
                 <p className="text-xs text-slate-500 font-semibold mt-0.5">Click any child below to view and download their individual terminal &amp; final report card.</p>
               </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
               {childrenList.map((c: any) => {
                  const targetId = c.uid || c.studentId;
                  const displayStuId = c.studentId || c.uid;
                  const displayClass = c.studentClass || c.class || '-';
                  const isSelected = selectedChildId === targetId;
                  return (
                    <button
                      key={targetId}
                      type="button"
                      onClick={() => handleChildChange(targetId)}
                      className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-all cursor-pointer border ${
                        isSelected
                          ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                          : 'bg-slate-50 hover:bg-blue-50 text-slate-700 border-slate-200'
                      }`}
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5 opacity-80" />
                      <div className="text-left">
                        <div className="leading-tight font-black">{c.name}</div>
                        <div className={`text-[10px] font-mono ${isSelected ? 'text-blue-100' : 'text-slate-500'}`}>
                          {displayStuId} • Class {displayClass}
                        </div>
                      </div>
                    </button>
                  );
               })}
            </div>
         </div>
      )}
      {(userRole === 'admin' || userRole === 'teacher') && (
         <div className="bg-white p-4 rounded-xl border border-blue-100 flex flex-col sm:flex-row gap-3 items-center">
            <div className="flex-1">
               <h3 className="font-bold text-gray-800 text-sm">Admin View: Search Result by Student ID</h3>
               <p className="text-xs text-gray-500">Student ID or Roll No is case-sensitive.</p>
            </div>
            <form onSubmit={handleAdminSearch} className="flex gap-2 w-full sm:w-auto">
               <input type="text" value={searchStudentId} onChange={(e) => setSearchStudentId(e.target.value)} placeholder="e.g. STU123" className="border border-gray-200 px-3 py-2 rounded-lg text-sm flex-1 outline-none focus:ring-primary" />
               <button type="submit" className="bg-primary text-white px-4 py-2 rounded-lg text-sm font-bold flex items-center gap-1 hover:bg-blue-800"><Search className="w-4 h-4"/> Search</button>
            </form>
         </div>
      )}

      {/* HISTORICAL RESULTS FILTER BAR */}
      <div className="bg-white p-4 rounded-2xl border border-gray-100 shadow-sm flex flex-wrap items-center justify-between gap-4">
         <div className="flex items-center gap-2">
            <Filter className="w-4 h-4 text-indigo-600" />
            <span className="text-sm font-black text-gray-800">Filter Historical Results</span>
         </div>

         <div className="flex flex-wrap items-center gap-3 w-full sm:w-auto">
            {/* Academic Year Filter */}
            <div className="flex items-center gap-2">
               <label className="text-xs font-bold text-gray-500 whitespace-nowrap">Academic Year:</label>
               <select
                  value={filterAcademicYear}
                  onChange={(e) => setFilterAcademicYear(e.target.value)}
                  className="border border-gray-200 px-3 py-1.5 rounded-xl text-xs font-bold text-gray-800 bg-white outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer shadow-sm"
               >
                  <option value="ALL">All Academic Years</option>
                  {availableYears.map(year => (
                     <option key={year} value={year}>BS {year}</option>
                  ))}
               </select>
            </div>

            {/* Exam Type Filter */}
            <div className="flex items-center gap-2">
               <label className="text-xs font-bold text-gray-500 whitespace-nowrap">Exam Type:</label>
               <select
                  value={filterExamType}
                  onChange={(e) => setFilterExamType(e.target.value)}
                  className="border border-gray-200 px-3 py-1.5 rounded-xl text-xs font-bold text-gray-800 bg-white outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer shadow-sm"
               >
                  <option value="ALL">All Exam Types</option>
                  {availableExamTypes.map(exam => (
                     <option key={exam} value={exam}>{exam}</option>
                  ))}
               </select>
            </div>

            {/* Clear/Reset Filters Action */}
            {(filterAcademicYear !== 'ALL' || filterExamType !== 'ALL') && (
               <button
                  onClick={resetFilters}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold text-red-600 bg-red-50 hover:bg-red-100 transition-colors shadow-sm"
               >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Clear Filters
               </button>
            )}
         </div>
      </div>

      <div className="flex flex-col gap-2 pb-2">
         {availableExams.length === 0 && !loading && (
             <span className="text-sm font-bold text-gray-400">No Exams to display</span>
         )}
         {availableExams.filter(e => e.toLowerCase().includes('terminal')).length > 0 && (
             <div className="flex items-center gap-2 overflow-x-auto scrollbar-hide pb-2">
                <span className="text-xs font-bold text-gray-400 uppercase mr-2 whitespace-nowrap">Terminals:</span>
                {availableExams.filter(e => e.toLowerCase().includes('terminal')).map(exam => (
                    <button 
                      key={exam} 
                      onClick={() => setActiveTab(exam)}
                      className={`px-4 py-2 font-bold text-sm whitespace-nowrap rounded-t-lg border-b-2 transition-colors ${ activeTab === exam ? 'border-blue-600 text-blue-600 bg-blue-50/50' : 'border-transparent text-gray-500 hover:text-gray-800 hover:opacity-90' }`}
                    >
                       {exam} ✓
                    </button>
                ))}
             </div>
         )}
         {availableExams.filter(e => !e.toLowerCase().includes('terminal')).length > 0 && (
             <div className="flex items-center gap-2 overflow-x-auto scrollbar-hide pb-2">
                <span className="text-xs font-bold text-gray-400 uppercase mr-2 whitespace-nowrap">Tests / Others:</span>
                {availableExams.filter(e => !e.toLowerCase().includes('terminal')).map(exam => (
                    <button 
                      key={exam} 
                      onClick={() => setActiveTab(exam)}
                      className={`px-4 py-2 font-bold text-sm whitespace-nowrap rounded-t-lg border-b-2 transition-colors ${ activeTab === exam ? 'border-purple-600 text-purple-600 bg-purple-50/50' : 'border-transparent text-gray-500 hover:text-gray-800 hover:opacity-90' }`}
                    >
                       {exam} ✓
                    </button>
                ))}
             </div>
         )}
      </div>
      
      {loading ? (
           <div className="bg-white rounded-3xl shadow-sm border border-gray-100 max-w-2xl mx-auto mt-8 flex flex-col p-8 space-y-6">
              <div className="flex gap-4 items-center">
                 <div className="w-16 h-16 bg-gray-200 rounded-2xl animate-pulse"></div>
                 <div className="space-y-2 flex-1">
                    <div className="w-1/3 h-6 bg-gray-200 rounded animate-pulse"></div>
                    <div className="w-1/4 h-4 bg-gray-100 rounded animate-pulse"></div>
                 </div>
              </div>
              <div className="space-y-3">
                 {[1, 2, 3, 4, 5].map(i => (
                    <div key={i} className="w-full h-10 bg-gray-50 rounded-lg animate-pulse flex items-center px-4 justify-between">
                       <div className="w-1/3 h-4 bg-gray-200 rounded"></div>
                       <div className="w-1/4 h-4 bg-gray-200 rounded"></div>
                    </div>
                 ))}
              </div>
           </div>
      ) : resultsError ? (
          <div className="bg-red-50 rounded-3xl p-8 md:p-10 text-center shadow-sm border border-red-200 max-w-2xl mx-auto mt-8 space-y-3">
             <AlertTriangle className="w-10 h-10 text-red-600 mx-auto" />
             <h3 className="text-lg font-black text-red-900">Unable to load results</h3>
             <p className="text-sm text-red-700 font-medium">{resultsError}</p>
             <button
               type="button"
               onClick={() => fetchResults(lastTargetUid || studentId || auth.currentUser?.uid || '')}
               className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold shadow-sm cursor-pointer"
             >
               <RotateCcw className="w-4 h-4" /> Retry Loading Results
             </button>
          </div>
      ) : !currentResult ? (
          <div className="bg-white rounded-3xl p-8 md:p-12 text-center shadow-sm border border-gray-100 max-w-2xl mx-auto mt-8">
             <div className="w-20 h-20 bg-primary rounded-full flex items-center justify-center mx-auto mb-4 border border-gray-100">
                <ClipboardList className="w-10 h-10 text-gray-400" />
             </div>
             <h3 className="text-xl font-black text-gray-900 mb-2">No results published yet.</h3>
             <p className="text-gray-500 max-w-md mx-auto">
                Check back after your exam results are announced. Admin must publish the results before they appear here.
             </p>
          </div>
      ) : (
          <>
            {/* RESULT SUMMARY CARD */}
            <div className="bg-white rounded-3xl p-6 shadow-sm border border-gray-100 flex flex-col md:flex-row gap-6 items-center">
               <div className="flex-1 text-center md:text-left w-full">
                  <p className="text-xs font-bold text-gray-500 uppercase tracking-widest mb-1">{currentResult.examType} | Class {currentResult.class}</p>
                  <h2 className="text-2xl md:text-3xl font-black text-gray-900">{currentResult.studentName}</h2>
                  {currentEvaluation?.authorizedHistoricalRank && (
                    <p className="text-sm font-bold text-gray-500 mt-2">Historical Rank: #{currentEvaluation.authorizedHistoricalRank}</p>
                  )}
                  {currentEvaluation?.isNg && currentEvaluation.failedSubjects.length > 0 && (
                    <div className="mt-2.5 inline-flex flex-wrap items-center gap-1.5 px-3 py-1.5 rounded-xl bg-red-50 border border-red-200 text-xs font-bold text-red-700">
                      <span>NG (Non-Graded) — Subjects Requiring Improvement:</span>
                      <span>{currentEvaluation.failedSubjects.join(', ')}</span>
                    </div>
                  )}
               </div>
               
               <div className="flex flex-wrap justify-center gap-4 w-full md:w-auto">
                  <div className="bg-blue-50 px-5 py-3 rounded-2xl border border-blue-100 text-center flex-1 min-w-[120px]">
                     <p className="text-[10px] font-bold text-blue-400 uppercase tracking-widest mb-1">Total</p>
                     <p className="text-2xl font-black text-blue-700">
                       {currentEvaluation?.totalObtained ?? currentResult.total ?? 0}
                       <span className="text-sm text-blue-400">/{currentEvaluation?.totalFullMarks ?? currentResult.fullTotal ?? 0}</span>
                     </p>
                  </div>
                  <div className="bg-purple-50 px-5 py-3 rounded-2xl border border-purple-100 text-center flex-1 min-w-[120px]">
                     <p className="text-[10px] font-bold text-purple-400 uppercase tracking-widest mb-1">Percentage</p>
                     <p className="text-2xl font-black text-purple-700">
                       {currentEvaluation?.isNg ? '-' : (currentEvaluation?.overallPercentage !== null && currentEvaluation?.overallPercentage !== undefined ? `${currentEvaluation.overallPercentage.toFixed(1)}%` : '-')}
                     </p>
                  </div>
                  <div className={`px-5 py-3 rounded-2xl border text-center flex-1 min-w-[120px] ${currentEvaluation?.isNg ? 'bg-red-50 border-red-200' : 'bg-emerald-50 border-emerald-100'}`}>
                     <p className={`text-[10px] font-bold uppercase tracking-widest mb-1 ${currentEvaluation?.isNg ? 'text-red-500' : 'text-emerald-500'}`}>Grade</p>
                     <p className={`text-2xl font-black ${currentEvaluation?.isNg ? 'text-red-600' : 'text-emerald-600'}`}>
                       {currentEvaluation?.overallGrade || '-'}
                     </p>
                  </div>
                  <div className="bg-amber-50 px-5 py-3 rounded-2xl border border-amber-100 text-center flex-1 min-w-[120px]">
                     <p className="text-[10px] font-bold text-amber-500 uppercase tracking-widest mb-1">GPA</p>
                     <p className="text-2xl font-black text-amber-600">
                       {currentEvaluation?.gpaDisplay ?? '-'}
                     </p>
                  </div>
               </div>
            </div>

            {currentEvaluation?.personalizedRemark && (
              <div className="bg-amber-50/70 border border-amber-200 rounded-2xl px-5 py-3.5 text-sm text-amber-950">
                <span className="text-xs uppercase tracking-wider text-amber-700 font-bold mr-2">Remark:</span>
                <strong className="font-extrabold">{currentEvaluation.personalizedRemark}</strong>
              </div>
            )}

            {/* SUBJECT TABLE */}
            <div className="bg-white rounded-3xl shadow-sm border border-gray-100 overflow-hidden">
               <div className="overflow-x-auto custom-scrollbar">
                  <table className="w-full text-left text-sm whitespace-nowrap">
                    <thead className="text-primary border-b border-gray-100">
                      <tr>
                        <th className="p-4 font-black text-gray-600">Subject</th>
                        <th className="p-4 font-black text-gray-600 text-center">Theory</th>
                        <th className="p-4 font-black text-gray-600 text-center">Practical</th>
                        <th className="p-4 font-black text-gray-600 text-center">Full Marks</th>
                        <th className="p-4 font-black text-gray-600 text-center">Obtained</th>
                        <th className="p-4 font-black text-gray-600 text-center">Grade</th>
                        <th className="p-4 font-black text-gray-600 text-center">GPA</th>
                        <th className="p-4 font-black text-gray-600">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-50">
                      {(currentEvaluation?.subjects || []).map((subEval) => (
                        <tr key={subEval.subjectName} className="hover:bg-blue-50/20">
                          <td className="p-4 font-bold text-gray-800">{subEval.subjectName}</td>
                          <td className="p-4 text-center text-gray-700 font-medium">
                            {subEval.hasTh ? (subEval.thMarks !== null && subEval.thMarks !== undefined ? `${subEval.thMarks} / ${subEval.thFullMarks}` : '-') : 'N/A'}
                          </td>
                          <td className="p-4 text-center text-gray-700 font-medium">
                            {subEval.hasPr ? (subEval.prMarks !== null && subEval.prMarks !== undefined ? `${subEval.prMarks} / ${subEval.prFullMarks}` : '-') : 'N/A'}
                          </td>
                          <td className="p-4 text-center text-gray-500 font-medium">{subEval.totalFullMarks}</td>
                          <td className="p-4 text-center font-black text-gray-900">{subEval.displayObtained}</td>
                          <td className="p-4 text-center">
                             <span className={`px-2 py-1 rounded text-xs font-bold ${ subEval.finalGrade === 'NG' ? 'bg-red-100 text-red-700' : subEval.finalGrade.includes('A') ? 'bg-green-100 text-green-700' : subEval.finalGrade.includes('B') ? 'bg-blue-100 text-blue-700' : subEval.finalGrade.includes('C') || subEval.finalGrade === 'D' ? 'bg-orange-100 text-orange-700' : 'bg-gray-100 text-gray-700' }`}>
                                {subEval.finalGrade}
                             </span>
                          </td>
                          <td className="p-4 text-center font-bold text-gray-800">{subEval.gradePointDisplay}</td>
                          <td className="p-4 font-bold">
                             {subEval.isMissing ? (
                               <span className="text-gray-500">Incomplete</span>
                             ) : subEval.passed ? (
                               <span className="text-green-600">Pass</span>
                             ) : (
                               <span className="text-red-600">NG / Fail</span>
                             )}
                          </td>
                        </tr>
                      ))}
                      <tr className="text-primary font-black text-gray-900 border-t-2 border-gray-200">
                         <td className="p-4 uppercase">TOTAL</td>
                         <td className="p-4 text-center">-</td>
                         <td className="p-4 text-center">-</td>
                         <td className="p-4 text-center">{currentEvaluation?.totalFullMarks ?? currentResult.fullTotal ?? 0}</td>
                         <td className="p-4 text-center">{currentEvaluation?.totalObtained ?? currentResult.total ?? 0}</td>
                         <td className="p-4 text-center">{currentEvaluation?.overallGrade || '-'}</td>
                         <td className="p-4 text-center text-primary">{currentEvaluation?.gpaDisplay ?? '-'}</td>
                         <td className="p-4">
                           {currentEvaluation?.isPassed ? (
                             <span className="text-green-700">PASSED</span>
                           ) : currentEvaluation?.isNg ? (
                             <span className="text-red-600">NG / FAIL</span>
                           ) : (
                             <span className="text-gray-500">INCOMPLETE</span>
                           )}
                         </td>
                      </tr>
                    </tbody>
                  </table>
               </div>
            </div>

            {/* PERFORMANCE BAR CHART & ANALYSIS */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
               {/* STATS CARDS PANEL */}
               <div className="lg:col-span-1 flex flex-col gap-4">
                  <div className="bg-white p-6 rounded-3xl border border-gray-100 shadow-sm relative overflow-hidden flex flex-col justify-between flex-1">
                     <div className="absolute top-0 right-0 w-24 h-24 bg-indigo-50 rounded-full blur-2xl opacity-60"></div>
                     <div>
                        <span className="text-[10px] font-black uppercase tracking-widest text-indigo-400">Class Standing</span>
                        <h4 className="text-3xl font-black text-indigo-950 mt-2">
                           {comparisonStats?.aboveAvgCount}<span className="text-sm font-bold text-gray-400"> / {comparisonStats?.totalSubjectsCount}</span>
                        </h4>
                        <p className="text-xs text-gray-500 font-semibold mt-2 leading-relaxed">
                           Subjects where you scored equal to or higher than the Class Average score.
                        </p>
                     </div>
                     <div className="mt-4 pt-4 border-t border-gray-100 flex items-center gap-2">
                        <span className="text-emerald-600 bg-emerald-50 px-2.5 py-1 rounded-lg text-xs font-bold">
                           Above Class Avg ✓
                        </span>
                     </div>
                  </div>

                  <div className="bg-white p-6 rounded-3xl border border-gray-100 shadow-sm relative overflow-hidden flex flex-col justify-between flex-1">
                     <div className="absolute top-0 right-0 w-24 h-24 bg-emerald-50 rounded-full blur-2xl opacity-60"></div>
                     <div>
                        <span className="text-[10px] font-black uppercase tracking-widest text-emerald-500">Peak Excellence</span>
                        <h4 className="text-xl font-black text-gray-900 mt-2 truncate">
                           {comparisonStats?.highestMarginSubject || 'N/A'}
                        </h4>
                        <p className="text-xs text-gray-500 font-semibold mt-2 leading-relaxed">
                           Your highest positive deviation is in <strong className="text-gray-800">{comparisonStats?.highestMarginSubject}</strong> with a margin of:
                        </p>
                     </div>
                     <div className="mt-4 pt-4 border-t border-gray-100 flex items-center justify-between">
                        <span className="text-2xl font-black text-emerald-600">
                           {comparisonStats && comparisonStats.highestMargin > -900 ? `+${comparisonStats.highestMargin.toFixed(1)}` : 'N/A'}
                        </span>
                        <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                           Points Above Avg
                        </span>
                     </div>
                  </div>
               </div>

               {/* DETAILED BAR CHART CARD */}
               <div className="lg:col-span-2 bg-white p-6 rounded-3xl border border-gray-100 shadow-sm relative overflow-hidden">
                  <div className="absolute top-0 right-0 w-32 h-32 bg-indigo-50 rounded-full blur-3xl opacity-50 -mr-10 -mt-10"></div>
                  <h3 className="font-black text-gray-800 mb-6 flex items-center gap-2 relative z-10">
                     <PieChartIcon className="w-5 h-5 text-indigo-500" /> 
                     Academic Performance & Marks Comparison
                  </h3>
                  <div className="h-72 w-full relative z-10">
                    <ResponsiveContainer width="100%" height={288}>
                       <BarChart data={chartData} margin={{ top: 20, right: 10, left: -20, bottom: 5 }} barGap={6}>
                         <defs>
                           <linearGradient id="myMarksGrad" x1="0" y1="0" x2="0" y2="1">
                             <stop offset="0%" stopColor="#4f46e5" stopOpacity={1}/>
                             <stop offset="100%" stopColor="#818cf8" stopOpacity={0.85}/>
                           </linearGradient>
                           <linearGradient id="hiMarksGrad" x1="0" y1="0" x2="0" y2="1">
                             <stop offset="0%" stopColor="#10b981" stopOpacity={0.95}/>
                             <stop offset="100%" stopColor="#34d399" stopOpacity={0.7}/>
                           </linearGradient>
                           <linearGradient id="avgMarksGrad" x1="0" y1="0" x2="0" y2="1">
                             <stop offset="0%" stopColor="#f59e0b" stopOpacity={0.95}/>
                             <stop offset="100%" stopColor="#fbbf24" stopOpacity={0.7}/>
                           </linearGradient>
                         </defs>
                         <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E2E8F0" opacity={0.4} />
                         <XAxis dataKey="subject" tick={{fontSize: 10, fill: '#64748b', fontWeight: 600}} interval={0} axisLine={false} tickLine={false} dy={10} />
                         <YAxis tick={{fontSize: 11, fill: '#64748b', fontWeight: 600}} axisLine={false} tickLine={false} dx={-10} />
                         <Tooltip cursor={{fill: '#f8fafc', opacity: 0.5}} contentStyle={{borderRadius: '16px', border: 'none', backgroundColor: '#1e293b', color: '#fff', boxShadow: '0 20px 25px -5px rgb(0 0 0 / 0.1), 0 8px 10px -6px rgb(0 0 0 / 0.1)', padding: '12px 16px', fontWeight: 'bold'}} itemStyle={{color: '#fff'}} labelStyle={{color: '#94a3b8', marginBottom: '4px', textTransform: 'uppercase', fontSize: '10px', letterSpacing: '0.05em'}} />
                         <Legend wrapperStyle={{fontSize: '11px', fontWeight: 'bold', paddingTop: '16px'}} iconType="circle" iconSize={8} />
                         <Bar dataKey="highestMarks" name="Topper Score" fill="url(#hiMarksGrad)" radius={[5,5,5,5]} maxBarSize={16} />
                         <Bar dataKey="classAverage" name="Class Average" fill="url(#avgMarksGrad)" radius={[5,5,5,5]} maxBarSize={16} />
                         <Bar dataKey="myMarks" name="My Score" fill="url(#myMarksGrad)" radius={[5,5,5,5]} maxBarSize={16} />
                       </BarChart>
                    </ResponsiveContainer>
                  </div>
               </div>
            </div>

            {/* ACADEMIC HISTORY & TREND ANALYSIS */}
            <div className="bg-white p-6 md:p-8 rounded-3xl border border-gray-100 shadow-sm relative overflow-hidden mt-6">
               <h3 className="font-black text-gray-800 mb-2 flex items-center gap-2">
                  <span className="px-2.5 py-1 bg-indigo-50 text-indigo-600 rounded-xl text-[10px] font-black tracking-widest uppercase">Academic History</span>
                  Progress Trend & Term Comparison
               </h3>
               <p className="text-xs text-gray-500 font-semibold mb-6">
                  Select any two terms to view your GPA progression, percentage improvements, and subject-by-subject deltas.
               </p>

               {results.length < 2 ? (
                  <div className="p-6 bg-gray-50/50 border border-dashed border-gray-200 rounded-2xl text-center text-sm font-bold text-gray-400">
                     Academic comparison requires at least two published terms. Currently only {results.length} term record is available.
                  </div>
               ) : (
                  <div className="space-y-6">
                     <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div className="flex flex-col gap-1.5">
                           <label className="text-[10px] font-black uppercase tracking-wider text-gray-400">Term A</label>
                           <select 
                              value={compareExamA || results[0]?.examType || ''}
                              onChange={(e) => setCompareExamA(e.target.value)}
                              className="border border-gray-200 px-3 py-2.5 rounded-xl text-sm font-bold text-gray-800 outline-none focus:ring-2 focus:ring-indigo-500 bg-white shadow-sm cursor-pointer"
                           >
                              {results.map(r => (
                                 <option key={r.examType} value={r.examType}>{r.examType} (Class {r.class})</option>
                              ))}
                           </select>
                        </div>
                        <div className="flex flex-col gap-1.5">
                           <label className="text-[10px] font-black uppercase tracking-wider text-gray-400">Term B (Compare Against)</label>
                           <select 
                              value={compareExamB || results[results.length - 1]?.examType || ''}
                              onChange={(e) => setCompareExamB(e.target.value)}
                              className="border border-gray-200 px-3 py-2.5 rounded-xl text-sm font-bold text-gray-800 outline-none focus:ring-2 focus:ring-indigo-500 bg-white shadow-sm cursor-pointer"
                           >
                              {results.map(r => (
                                 <option key={r.examType} value={r.examType}>{r.examType} (Class {r.class})</option>
                              ))}
                           </select>
                        </div>
                     </div>

                     {(() => {
                        const examA = results.find(r => r.examType === (compareExamA || results[0]?.examType));
                        const examB = results.find(r => r.examType === (compareExamB || results[results.length - 1]?.examType));
                        
                        if (!examA || !examB) return null;

                        const evalA = evaluateStudentResultCanonical(examA);
                        const evalB = evaluateStudentResultCanonical(examB);

                        const gpaA = evalA.overallGpa;
                        const gpaB = evalB.overallGpa;
                        const gpaDiff = gpaA !== null && gpaB !== null ? gpaB - gpaA : null;

                        const pctA = evalA.overallPercentage;
                        const pctB = evalB.overallPercentage;
                        const pctDiff = pctA !== null && pctB !== null ? pctB - pctA : null;

                        const rankA = evalA.authorizedHistoricalRank;
                        const rankB = evalB.authorizedHistoricalRank;
                        const rankDiff = rankA !== null && rankB !== null ? rankA - rankB : null;

                        return (
                           <div className="space-y-5 pt-2">
                              <div className={`grid grid-cols-1 ${rankA || rankB ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-4`}>
                                 <div className="bg-gray-50/50 p-4 rounded-2xl border border-gray-100 flex flex-col justify-between">
                                    <span className="text-[10px] font-black uppercase tracking-widest text-gray-400">GPA Transition</span>
                                    <div className="flex items-baseline justify-between mt-2">
                                       <span className="text-lg font-black text-gray-900">{evalA.gpaDisplay} → {evalB.gpaDisplay}</span>
                                       {gpaDiff !== null ? (
                                         <span className={`text-[10px] font-black px-2 py-0.5 rounded-lg ${gpaDiff >= 0 ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                                            {gpaDiff >= 0 ? `+${gpaDiff.toFixed(2)}` : gpaDiff.toFixed(2)}
                                         </span>
                                       ) : (
                                         <span className="text-[10px] text-gray-400 font-bold">-</span>
                                       )}
                                    </div>
                                 </div>
                                 <div className="bg-gray-50/50 p-4 rounded-2xl border border-gray-100 flex flex-col justify-between">
                                    <span className="text-[10px] font-black uppercase tracking-widest text-gray-400">Percentage Shift</span>
                                    <div className="flex items-baseline justify-between mt-2">
                                       <span className="text-lg font-black text-gray-900">
                                         {pctA !== null ? `${pctA.toFixed(1)}%` : '-'} → {pctB !== null ? `${pctB.toFixed(1)}%` : '-'}
                                       </span>
                                       {pctDiff !== null ? (
                                         <span className={`text-[10px] font-black px-2 py-0.5 rounded-lg ${pctDiff >= 0 ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                                            {pctDiff >= 0 ? `+${pctDiff.toFixed(1)}%` : `${pctDiff.toFixed(1)}%`}
                                         </span>
                                       ) : (
                                         <span className="text-[10px] text-gray-400 font-bold">-</span>
                                       )}
                                    </div>
                                 </div>
                                 {(rankA || rankB) && (
                                   <div className="bg-gray-50/50 p-4 rounded-2xl border border-gray-100 flex flex-col justify-between">
                                      <span className="text-[10px] font-black uppercase tracking-widest text-gray-400">Historical Rank Standing</span>
                                      <div className="flex items-baseline justify-between mt-2">
                                         <span className="text-lg font-black text-gray-900">Rank #{rankA ?? '-'} → #{rankB ?? '-'}</span>
                                         {rankDiff !== null ? (
                                            <span className={`text-[10px] font-black px-2 py-0.5 rounded-lg ${rankDiff >= 0 ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                                               {rankDiff >= 0 ? `Improved by ${rankDiff}` : `Dropped by ${Math.abs(rankDiff)}`}
                                            </span>
                                         ) : (
                                            <span className="text-[10px] text-gray-400 font-bold">-</span>
                                         )}
                                      </div>
                                   </div>
                                 )}
                              </div>

                              <div className="border border-gray-100 rounded-2xl overflow-hidden">
                                 <div className="bg-gray-50 border-b border-gray-100 p-4 font-black text-gray-600 uppercase tracking-wider text-[10px] grid grid-cols-4">
                                    <span className="col-span-2">Subject</span>
                                    <span className="text-center">{examA.examType}</span>
                                    <span className="text-center">{examB.examType}</span>
                                 </div>
                                 <div className="divide-y divide-gray-50 text-xs font-semibold text-gray-700">
                                    {Object.keys(examB.subjects || {}).map(sub => {
                                       const marksA = examA.subjects?.[sub]?.obtained;
                                       const marksB = examB.subjects?.[sub]?.obtained;

                                       const hasA = marksA !== undefined && marksA !== null && String(marksA) !== '';
                                       const hasB = marksB !== undefined && marksB !== null && String(marksB) !== '';
                                       const numericBoth = hasA && hasB && marksA !== 'AB' && marksB !== 'AB' && Number.isFinite(Number(marksA)) && Number.isFinite(Number(marksB));
                                       const delta = numericBoth ? Number(marksB) - Number(marksA) : null;

                                       return (
                                          <div key={sub} className="p-4 grid grid-cols-4 items-center hover:bg-gray-50/30">
                                             <span className="col-span-2 font-bold text-gray-800">{sub}</span>
                                             <span className="text-center text-gray-500 font-bold">{hasA ? String(marksA) : '-'}</span>
                                             <span className="text-center text-gray-900 font-black flex items-center justify-center gap-1.5">
                                                {hasB ? String(marksB) : '-'}
                                                {delta !== null && (
                                                   <span className={`text-[10px] font-black ${delta >= 0 ? 'text-green-600' : 'text-red-500'}`}>
                                                      ({delta >= 0 ? `+${delta}` : delta})
                                                   </span>
                                                )}
                                             </span>
                                          </div>
                                       );
                                    })}
                                 </div>
                              </div>
                           </div>
                        );
                     })()}
                  </div>
               )}
            </div>

            {/* 🏆 TOPPER COMPARISON & INSIGHTS */}
            <div className="bg-white p-6 md:p-8 rounded-3xl border border-gray-100 shadow-sm relative overflow-hidden mt-6">
               <h3 className="font-black text-gray-800 mb-2 flex items-center gap-2">
                  <span className="px-2.5 py-1 bg-emerald-50 text-emerald-600 rounded-xl text-[10px] font-black tracking-widest uppercase">Topper Comparison</span>
                  🏆 Subject Topper Performance Analysis
               </h3>
               <p className="text-xs text-gray-500 font-semibold mb-6">
                  See exactly how your score measures against the highest mark scored in each subject across the entire grade.
               </p>

               <div className="space-y-6">
                  {currentResult && Object.entries(currentResult.subjects).map(([subject, rawMarks]) => {
                     const marks: any = rawMarks;
                     const myScore = marks.obtained === "AB" ? 0 : Number(marks.obtained) || 0;
                     
                     const topperScore = (() => {
                        const matchVal = currentResult.highestMarks?.[subject];
                        if (matchVal === undefined || isNaN(matchVal) || matchVal < myScore) {
                           return myScore;
                        }
                        return Number(matchVal);
                     })();

                     const fullMarks = marks.fullMarks || 100;
                     const gap = topperScore - myScore;

                     const myPercentage = (myScore / fullMarks) * 100;
                     const topperPercentage = (topperScore / fullMarks) * 100;

                     return (
                        <div key={subject} className="p-4 rounded-2xl bg-gray-50/30 border border-gray-100 hover:border-gray-200 transition-all">
                           <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
                              <div>
                                 <span className="font-black text-gray-800 text-sm">{subject}</span>
                                 <span className="text-[10px] text-gray-400 font-bold ml-2">Full Marks: {fullMarks}</span>
                              </div>
                              <div className="flex items-center gap-2">
                                 {gap === 0 ? (
                                    <span className="text-[10px] font-black uppercase tracking-wider bg-emerald-100 text-emerald-800 px-2.5 py-1 rounded-lg">
                                       🎉 Class Topper!
                                    </span>
                                 ) : (
                                    <span className="text-[10px] font-black text-indigo-700 bg-indigo-50 px-2.5 py-1 rounded-lg">
                                       Gap to Topper: -{gap} Marks
                                    </span>
                                 )}
                              </div>
                           </div>

                           <div className="space-y-2">
                              <div className="space-y-1">
                                 <div className="flex justify-between text-[10px] font-semibold text-gray-400">
                                    <span>Class Topper Score</span>
                                    <span>{topperScore} / {fullMarks}</span>
                                 </div>
                                 <div className="w-full bg-gray-200/60 rounded-full h-1.5 overflow-hidden">
                                    <div className="bg-emerald-500 h-1.5 rounded-full" style={{ width: `${topperPercentage}%` }}></div>
                                 </div>
                              </div>

                              <div className="space-y-1">
                                 <div className="flex justify-between text-[10px] font-black text-gray-600">
                                    <span>My Score</span>
                                    <span>{marks.obtained} / {fullMarks}</span>
                                 </div>
                                 <div className="w-full bg-gray-200/60 rounded-full h-2 overflow-hidden">
                                    <div className="bg-blue-600 h-2 rounded-full" style={{ width: `${myPercentage}%` }}></div>
                                 </div>
                              </div>
                           </div>
                        </div>
                     );
                  })}
               </div>
            </div>

            <div className="flex flex-col sm:flex-row justify-end mt-4 gap-3">
               {(userRole === 'admin' || userRole === 'teacher') && (
                 <div className="flex bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
                   <button
                     type="button"
                     onClick={downloadClassResultExcel}
                     disabled={exportingExcel || exportingClassPdf}
                     aria-busy={exportingExcel}
                     className={`px-4 py-3 font-bold flex items-center justify-center gap-2 transition-all duration-150 border-r border-gray-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-600 ${
                       exportingExcel || exportingClassPdf
                         ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                         : 'text-gray-700 bg-white hover:bg-emerald-50 hover:text-emerald-800 active:scale-[0.98] cursor-pointer'
                     }`}
                   >
                     {exportingExcel ? <Loader2 className="w-4 h-4 animate-spin text-emerald-600" /> : <Download className="w-4 h-4 text-green-600" />}
                     {exportingExcel ? 'Exporting Excel...' : 'Class Result (Excel)'}
                   </button>
                   <button
                     type="button"
                     onClick={downloadClassResultPDF}
                     disabled={exportingExcel || exportingClassPdf}
                     aria-busy={exportingClassPdf}
                     className={`px-4 py-3 font-bold flex items-center justify-center gap-2 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-600 ${
                       exportingExcel || exportingClassPdf
                         ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                         : 'text-gray-700 bg-white hover:bg-rose-50 hover:text-rose-800 active:scale-[0.98] cursor-pointer'
                     }`}
                   >
                     {exportingClassPdf ? <Loader2 className="w-4 h-4 animate-spin text-red-600" /> : <Download className="w-4 h-4 text-red-600" />}
                     {exportingClassPdf ? 'Exporting PDF...' : 'Class Result (PDF)'}
                   </button>
                 </div>
               )}
               <button
                 type="button"
                 onClick={downloadPDFReport}
                 disabled={generatingPdf}
                 aria-busy={generatingPdf}
                 data-btn-variant="primary"
                 className="erp-btn erp-btn-primary px-6 py-3 rounded-xl font-bold flex items-center justify-center gap-2"
               >
                 {generatingPdf ? <Loader2 className="w-5 h-5 animate-spin" /> : <Download className="w-5 h-5" />}
                 {generatingPdf ? 'Generating...' : 'Download My Report Card (PDF)'}
               </button>
            </div>
            {exportFeedback && (
              <div
                role={exportFeedback.type === 'error' ? 'alert' : 'status'}
                className={`mt-2 p-3 rounded-xl border text-xs font-bold flex items-center justify-between gap-3 ${
                  exportFeedback.type === 'error'
                    ? 'bg-red-50 border-red-200 text-red-700'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                }`}
              >
                <div className="flex items-center gap-2">
                  {exportFeedback.type === 'error' ? (
                    <AlertTriangle className="w-4 h-4 shrink-0 text-red-600" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                  )}
                  <span>{exportFeedback.message}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {exportFeedback.type === 'error' && exportFeedback.action && (
                    <button
                      type="button"
                      onClick={() =>
                        exportFeedback.action === 'excel'
                          ? downloadClassResultExcel()
                          : downloadClassResultPDF()
                      }
                      disabled={exportingExcel || exportingClassPdf}
                      data-btn-variant="danger"
                      className="erp-btn erp-btn-danger px-2.5 py-1 rounded-lg text-xs"
                    >
                      Retry
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setExportFeedback(null)}
                    aria-label="Dismiss notification"
                    className="p-1 rounded-lg hover:bg-black/5 transition-colors cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
            {pdfError && (
              <div role="alert" className="mt-2 p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-bold text-red-700 text-right">
                {pdfError}
              </div>
            )}
          </>
      )}
    </div>
  );
}
