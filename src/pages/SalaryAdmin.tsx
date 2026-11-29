import React, { useState, useEffect, useMemo } from 'react';
import {
  Wallet,
  Check,
  X,
  CheckCircle2,
  AlertCircle,
  Award,
} from 'lucide-react';
import { db, auth } from '../firebase';
import {
  collection,
  onSnapshot,
  query,
  where,
  doc,
  setDoc,
} from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import SalaryStructuresTab from '../components/salary_management/SalaryStructuresTab';
import ProcessSalaryTab from '../components/salary_management/ProcessSalaryTab';

function formatTeacherCode(raw?: string | null, fallbackIndex: number = 1): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return `TCH${String(fallbackIndex).padStart(6, '0')}`;
  return trimmed.replace(/^(TCH)[-_]+/i, 'TCH').toUpperCase();
}

export default function SalaryAdmin() {
  // Default to Step 1: Basic Salary Setup first
  const [activeTab, setActiveTab] = useState<
    'structures' | 'process' | 'matrix' | 'requests'
  >('structures');
  const [teachers, setTeachers] = useState<any[]>([]);
  const [salaryRecords, setSalaryRecords] = useState<any[]>([]);
  const [structures, setStructures] = useState<any[]>([]);
  const [salaryRequests, setSalaryRequests] = useState<any[]>([]);
  const [reviewComments, setReviewComments] = useState<Record<string, string>>({});
  const [toast, setToast] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const showToast = (type: 'success' | 'error', message: string) => {
    setToast({ type, message });
    setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 4500);
  };

  useEffect(() => {
    let unsubs: any[] = [];
    const unsubAuth = onAuthStateChanged(auth, (user) => {
      unsubs.forEach((u) => u());
      unsubs = [];
      if (user) {
        const qT = query(collection(db, 'users'), where('role', '==', 'teacher'));

        const unsubTeachers = onSnapshot(
          qT,
          (snap) => {
            setTeachers(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
          },
          (err) => console.log('Could not load teachers', err)
        );

        const unsubStructures = onSnapshot(
          collection(db, 'salary_structures'),
          (snap) => {
            const dbStructs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            try {
              const localStructs = JSON.parse(
                localStorage.getItem('local_salary_structures') || '{}'
              );
              const mergedMap = { ...localStructs };
              dbStructs.forEach((s) => {
                mergedMap[s.id] = s;
              });
              setStructures(Object.values(mergedMap));
            } catch (e) {
              setStructures(dbStructs);
            }
          },
          (err) => console.log('Could not load salary structures', err)
        );

        const unsubRecords = onSnapshot(
          collection(db, 'salary_records'),
          (snap) => {
            const dbRecs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            try {
              const localRecs = JSON.parse(
                localStorage.getItem('local_salary_records') || '[]'
              );
              const mergedMap: Record<string, any> = {};
              localRecs.forEach((r: any) => {
                if (r && r.id && !String(r.id).startsWith('mock_rec_')) {
                  mergedMap[r.id] = r;
                }
              });
              dbRecs.forEach((r) => {
                mergedMap[r.id] = r;
              });
              setSalaryRecords(Object.values(mergedMap));
            } catch (e) {
              setSalaryRecords(dbRecs);
            }
          },
          (err) => console.log('Could not load salary records', err)
        );

        const unsubRequests = onSnapshot(
          collection(db, 'salary_requests'),
          (snap) => {
            const dbReqs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            try {
              const localReqs = JSON.parse(
                localStorage.getItem('local_salary_requests') || '[]'
              );
              const mergedMap: Record<string, any> = {};
              localReqs.forEach((r: any) => {
                if (r && r.id && r.id !== 'sample_hike_req') {
                  mergedMap[r.id] = r;
                }
              });
              dbReqs.forEach((r) => {
                mergedMap[r.id] = r;
              });
              setSalaryRequests(
                Object.values(mergedMap).sort((a: any, b: any) =>
                  String(b?.createdAt || '').localeCompare(String(a?.createdAt || ''))
                )
              );
            } catch (e) {
              setSalaryRequests(
                dbReqs.sort((a: any, b: any) =>
                  String(b?.createdAt || '').localeCompare(String(a?.createdAt || ''))
                )
              );
            }
          },
          (err) => console.log('Could not load salary requests', err)
        );

        unsubs = [unsubTeachers, unsubStructures, unsubRecords, unsubRequests];
      }
    });
    return () => {
      unsubAuth();
      unsubs.forEach((u) => u());
    };
  }, []);

  const activeTeachers = useMemo(
    () =>
      teachers.filter(
        (t) =>
          !t.deleted &&
          String(t.status || '').toUpperCase() !== 'DELETED' &&
          String(t.accountStatus || '').toUpperCase() !== 'REJECTED'
      ),
    [teachers]
  );

  const handleApproveRequest = async (req: any) => {
    try {
      const teacherId = req.teacherId;
      const currentStruct = structures.find((s) => s.id === teacherId) || {
        basicPay: 22000,
        dearness: 2000,
        transport: 1500,
        houseRent: 3000,
        other: 1000,
        incentiveUnits: 0,
        unitRate: 1500,
      };

      const updatedStruct: any = { ...currentStruct };
      delete updatedStruct.id;

      if (req.type === 'incentive_units') {
        updatedStruct.incentiveUnits =
          Number(currentStruct.incentiveUnits || 0) + Number(req.value || 0);
        if (updatedStruct.unitRate === undefined) {
          updatedStruct.unitRate = 1500;
        }
      } else if (req.type === 'basic_pay') {
        updatedStruct.basicPay =
          Number(currentStruct.basicPay || 0) + Number(req.value || 0);
      } else if (req.type === 'allowance') {
        updatedStruct.other =
          Number(currentStruct.other || 0) + Number(req.value || 0);
      }
      updatedStruct.updatedAt = new Date().toISOString();

      const adminNote =
        (reviewComments[req.id] || '').trim() ||
        'Approved by School Administration and applied to monthly compensation structure.';

      const updatedRequest = {
        ...req,
        status: 'Approved',
        reviewedBy: 'School Administration',
        reviewComment: adminNote,
        reviewedAt: new Date().toISOString(),
      };

      await setDoc(doc(db, 'salary_structures', teacherId), updatedStruct);
      await setDoc(doc(db, 'salary_requests', req.id), updatedRequest);

      try {
        const localStructs = JSON.parse(
          localStorage.getItem('local_salary_structures') || '{}'
        );
        localStructs[teacherId] = { id: teacherId, ...updatedStruct };
        localStorage.setItem('local_salary_structures', JSON.stringify(localStructs));

        const localReqs = JSON.parse(
          localStorage.getItem('local_salary_requests') || '[]'
        );
        const idx = localReqs.findIndex((r: any) => r.id === req.id);
        if (idx !== -1) {
          localReqs[idx] = updatedRequest;
        } else {
          localReqs.push(updatedRequest);
        }
        localStorage.setItem('local_salary_requests', JSON.stringify(localReqs));
      } catch (e) {
        console.error(e);
      }

      showToast(
        'success',
        `Approved increment for ${req.teacherName}. Salary structure updated automatically.`
      );
    } catch (err: any) {
      console.error('Could not approve request:', err);
      showToast('error', `Error approving request: ${err.message}`);
    }
  };

  const handleDeclineRequest = async (req: any) => {
    try {
      const adminNote =
        (reviewComments[req.id] || '').trim() ||
        'Reviewed by Administration. Request deferred for next appraisal cycle.';

      const updatedRequest = {
        ...req,
        status: 'Declined',
        reviewedBy: 'School Administration',
        reviewComment: adminNote,
        reviewedAt: new Date().toISOString(),
      };

      await setDoc(doc(db, 'salary_requests', req.id), updatedRequest);

      try {
        const localReqs = JSON.parse(
          localStorage.getItem('local_salary_requests') || '[]'
        );
        const idx = localReqs.findIndex((r: any) => r.id === req.id);
        if (idx !== -1) {
          localReqs[idx] = updatedRequest;
        } else {
          localReqs.push(updatedRequest);
        }
        localStorage.setItem('local_salary_requests', JSON.stringify(localReqs));
      } catch (e) {
        console.error(e);
      }

      showToast('success', `Increment request for ${req.teacherName} declined.`);
    } catch (err: any) {
      console.error('Could not decline request:', err);
      showToast('error', `Error declining request: ${err.message}`);
    }
  };

  const configuredCount = activeTeachers.filter((t) =>
    structures.some((s) => s.id === t.id && Number(s.basicPay || 0) > 0)
  ).length;

  const monthlyPayrollLiability = activeTeachers.reduce((acc, t) => {
    const st = structures.find((s) => s.id === t.id);
    if (!st) return acc;
    const gross =
      Number(st.basicPay || 0) +
      Number(st.dearness || 0) +
      Number(st.transport || 0) +
      Number(st.houseRent || 0) +
      Number(st.other || 0) +
      Number(st.incentiveUnits || 0) * Number(st.unitRate || 1500);
    return acc + gross;
  }, 0);

  const totalPayout = salaryRecords
    .filter((r) => r.status === 'Paid')
    .reduce((acc, curr) => acc + Number(curr.netPay || 0), 0);

  const pendingCount = salaryRequests.filter((r) => r.status === 'Pending').length;

  return (
    <div className="flex flex-col gap-5 animate-in fade-in duration-200 pb-12">
      {/* Compact Executive Header + Step-by-Step Navigation */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 flex items-center gap-2">
              <Wallet className="w-5 h-5 text-blue-600" />
              <span>Salary & Payroll Management</span>
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Step 1: Configure teacher basic salary & allowances → Step 2: Process monthly salary & print payslips
            </p>
          </div>

          {/* Quiet Inline Summary Metrics */}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-600 bg-slate-50 border border-slate-200/80 rounded-lg px-4 py-2.5 tabular-nums">
            <div>
              <span>Basic Setup: </span>
              <strong className="text-slate-900">
                {configuredCount}/{activeTeachers.length} Teachers
              </strong>
            </div>
            <span className="text-slate-300">·</span>
            <div>
              <span>Monthly Base: </span>
              <strong className="font-mono text-slate-900">
                NRs. {monthlyPayrollLiability.toLocaleString()}
              </strong>
            </div>
            <span className="text-slate-300">·</span>
            <div>
              <span>Total Paid: </span>
              <strong className="font-mono text-emerald-700">
                NRs. {totalPayout.toLocaleString()}
              </strong>
            </div>
          </div>
        </div>

        {/* Clean Step-by-Step Segmented Tabs (Basic Setup First!) */}
        <div className="flex flex-wrap gap-1.5 bg-slate-100 p-1 rounded-lg">
          {[
            {
              id: 'structures' as const,
              label: `1. Basic Salary Setup (${configuredCount}/${activeTeachers.length})`,
            },
            {
              id: 'process' as const,
              label: '2. Monthly Payroll & Payslips',
            },
            {
              id: 'matrix' as const,
              label: '3. Annual 12-Month Register',
            },
            {
              id: 'requests' as const,
              label: '4. Increment Approvals',
              badge: pendingCount,
            },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`flex-1 min-w-[140px] sm:min-w-[180px] py-2 px-3 sm:px-3.5 rounded-md text-xs font-semibold transition-colors flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap ${
                activeTab === tab.id
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span>{tab.label}</span>
              {tab.badge !== undefined && tab.badge > 0 && (
                <span className="text-[11px] font-bold text-amber-700">
                  ({tab.badge})
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {toast && (
        <div
          className={`p-3 rounded-lg text-xs font-semibold flex items-center justify-between gap-3 border ${
            toast.type === 'error'
              ? 'bg-rose-50 text-rose-800 border-rose-200'
              : 'bg-emerald-50 text-emerald-800 border-emerald-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {toast.type === 'error' ? (
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            )}
            <span>{toast.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Active Step Content */}
      <div>
        {activeTab === 'structures' && (
          <SalaryStructuresTab
            teachers={teachers}
            structures={structures}
            onNotify={showToast}
            onProceedToPayroll={() => setActiveTab('process')}
          />
        )}

        {activeTab === 'process' && (
          <ProcessSalaryTab
            teachers={teachers}
            structures={structures}
            records={salaryRecords}
            viewMode="monthly"
            onNotify={showToast}
            onNavigateToStructures={() => setActiveTab('structures')}
          />
        )}

        {activeTab === 'matrix' && (
          <ProcessSalaryTab
            teachers={teachers}
            structures={structures}
            records={salaryRecords}
            viewMode="matrix"
            onNotify={showToast}
            onNavigateToStructures={() => setActiveTab('structures')}
            onSwitchToMonthlyView={() => setActiveTab('process')}
          />
        )}

        {activeTab === 'requests' && (
          <div className="bg-white p-5 sm:p-6 rounded-xl border border-slate-200 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3.5">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  Step 4: Salary Increment & Grade Unit Requests
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Approving a request automatically updates the teacher&apos;s permanent salary setup.
                </p>
              </div>
              <span className="text-xs font-medium text-slate-500 tabular-nums">
                {salaryRequests.length} Request(s)
              </span>
            </div>

            {salaryRequests.length === 0 ? (
              <div className="text-center py-12 text-slate-400">
                <Award className="w-9 h-9 mx-auto mb-2 text-slate-300" />
                <p className="font-semibold text-sm text-slate-700">
                  No Increment Requests Pending
                </p>
                <p className="text-xs mt-1">
                  When teachers submit increment requests from their portal, they will appear here for approval.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {salaryRequests.map((req, idx) => {
                  const t = teachers.find((tx) => tx.id === req.teacherId);
                  const currentStruct = structures.find((s) => s.id === req.teacherId);
                  const teacherCode = formatTeacherCode(
                    t?.permanentTeacherId || t?.teacherId || req.teacherCode,
                    idx + 1
                  );

                  return (
                    <div
                      key={req.id}
                      className="py-4 first:pt-0 last:pb-0 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                    >
                      <div className="space-y-1.5 max-w-2xl">
                        <div className="flex items-center gap-2 flex-wrap text-xs">
                          <span className="font-mono font-bold text-blue-700">
                            {teacherCode}
                          </span>
                          <span className="text-slate-300">·</span>
                          <span className="font-bold text-slate-900 text-sm">
                            {t?.fullName || t?.name || req.teacherName}
                          </span>
                          <span className="text-slate-300">·</span>
                          <span
                            className={`font-semibold ${
                              req.status === 'Approved'
                                ? 'text-emerald-700'
                                : req.status === 'Declined'
                                ? 'text-rose-700'
                                : 'text-amber-700'
                            }`}
                          >
                            {req.status}
                          </span>
                        </div>

                        <div className="text-xs font-semibold text-slate-800">
                          Requested Addition:{' '}
                          <span className="text-blue-700">
                            {req.type === 'incentive_units'
                              ? `+${req.value} Grade Unit(s)`
                              : `+NRs. ${Number(req.value || 0).toLocaleString()} / month`}
                          </span>{' '}
                          (
                          {req.type === 'incentive_units'
                            ? 'Grade Steps'
                            : req.type === 'basic_pay'
                            ? 'Basic Pay Hike'
                            : 'Allowance Addition'}
                          )
                        </div>

                        {currentStruct && (
                          <p className="text-xs text-slate-500 tabular-nums">
                            Current Basic Pay: NRs.{' '}
                            {Number(currentStruct.basicPay || 0).toLocaleString()} ·
                            Grade Units: {currentStruct.incentiveUnits || 0} (@ NRs.{' '}
                            {Number(currentStruct.unitRate || 1500).toLocaleString()})
                          </p>
                        )}

                        {req.justification && (
                          <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 px-3 py-2 rounded-lg">
                            Reason: &ldquo;{req.justification}&rdquo;
                          </p>
                        )}

                        {req.reviewComment && req.status !== 'Pending' && (
                          <p className="text-xs text-slate-600">
                            Admin Note: &ldquo;{req.reviewComment}&rdquo;
                          </p>
                        )}
                      </div>

                      {req.status === 'Pending' && (
                        <div className="flex flex-col gap-2 min-w-[250px]">
                          <input
                            type="text"
                            value={reviewComments[req.id] || ''}
                            onChange={(e) =>
                              setReviewComments((prev) => ({
                                ...prev,
                                [req.id]: e.target.value,
                              }))
                            }
                            placeholder="Optional review note..."
                            className="w-full px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                          />
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleDeclineRequest(req)}
                              className="flex-1 py-2 px-3 bg-white hover:bg-rose-50 border border-slate-200 text-rose-700 rounded-lg font-semibold text-xs flex items-center justify-center gap-1 transition-colors cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" /> Decline
                            </button>
                            <button
                              type="button"
                              onClick={() => handleApproveRequest(req)}
                              className="flex-1 py-2 px-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-semibold text-xs flex items-center justify-center gap-1 transition-colors cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" /> Approve
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
