import React, { useState, useEffect } from 'react';
import {
  Wallet,
  FileDown,
  PlusCircle,
  Clock,
  Send,
  CheckCircle2,
  AlertCircle,
  TrendingUp,
  Calendar,
  FileText,
  Check,
  Bookmark,
  Building2,
} from 'lucide-react';
import { db, auth } from '../firebase';
import {
  collection,
  onSnapshot,
  query,
  where,
  doc,
  getDoc,
  setDoc,
} from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import NepaliDate from 'nepali-date-converter';
import SalarySlipModal from '../components/salary_management/SalarySlipModal';

const NEPALI_MONTHS_ORDER = [
  'Baisakh',
  'Jestha',
  'Asar',
  'Shrawan',
  'Bhadra',
  'Ashwin',
  'Kartik',
  'Mangsir',
  'Poush',
  'Magh',
  'Falgun',
  'Chaitra',
];

export default function TeacherSalary() {
  const todayBS = new NepaliDate();
  const currentBsYear = String(todayBS.getYear());

  const [records, setRecords] = useState<any[]>([]);
  const [structure, setStructure] = useState<any | null>(null);
  const [teacherProfile, setTeacherProfile] = useState<any | null>(null);
  const [selectedSlip, setSelectedSlip] = useState<any | null>(null);

  // Filters
  const [searchYear, setSearchYear] = useState(currentBsYear);
  const [searchMonth, setSearchMonth] = useState('');

  // Hike & Increment requests
  const [requests, setRequests] = useState<any[]>([]);
  const [reqType, setReqType] = useState('incentive_units');
  const [reqVal, setReqVal] = useState('1');
  const [justification, setJustification] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [reqStatus, setReqStatus] = useState<{
    type: 'success' | 'error';
    msg: string;
  } | null>(null);
  const [selectedRequestTimeline, setSelectedRequestTimeline] = useState<any | null>(
    null
  );

  useEffect(() => {
    let unsubs: any[] = [];
    const unsubAuth = onAuthStateChanged(auth, async (user) => {
      unsubs.forEach((u) => u());
      unsubs = [];
      if (user) {
        getDoc(doc(db, 'users', user.uid))
          .then((d) => {
            if (d.exists()) setTeacherProfile({ id: d.id, ...d.data() });
          })
          .catch((e) => console.error('Could not load teacher profile', e));

        // 1. Real-time Salary Structure subscription
        const unsubStruct = onSnapshot(
          doc(db, 'salary_structures', user.uid),
          (snap) => {
            if (snap.exists()) {
              setStructure(snap.data());
            } else {
              try {
                const localStructs = JSON.parse(
                  localStorage.getItem('local_salary_structures') || '{}'
                );
                if (localStructs[user.uid]) {
                  setStructure(localStructs[user.uid]);
                } else {
                  setStructure(null);
                }
              } catch (e) {
                setStructure(null);
              }
            }
          },
          (err) => console.log('Could not load salary structure', err)
        );

        // 2. Real-time Salary Records subscription
        const qR = query(
          collection(db, 'salary_records'),
          where('teacherId', '==', user.uid)
        );
        const unsubRecords = onSnapshot(
          qR,
          (snap) => {
            const dbRecs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            try {
              const localRecs = JSON.parse(
                localStorage.getItem('local_salary_records') || '[]'
              );
              const filteredLocals = localRecs.filter(
                (r: any) =>
                  r.teacherId === user.uid &&
                  !String(r.id || '').startsWith('mock_rec_')
              );
              const mergedMap: Record<string, any> = {};
              filteredLocals.forEach((r: any) => {
                mergedMap[r.id] = r;
              });
              dbRecs.forEach((r) => {
                mergedMap[r.id] = r;
              });
              setRecords(Object.values(mergedMap));
            } catch (e) {
              setRecords(dbRecs);
            }
          },
          (err) => console.log('Could not load salary records', err)
        );

        // 3. Real-time Salary Hike Requests subscription
        const qReq = query(
          collection(db, 'salary_requests'),
          where('teacherId', '==', user.uid)
        );
        const unsubReqs = onSnapshot(
          qReq,
          (snap) => {
            const dbReqs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            try {
              const localReqs = JSON.parse(
                localStorage.getItem('local_salary_requests') || '[]'
              );
              const filteredLocals = localReqs.filter(
                (r: any) =>
                  r.teacherId === user.uid && r.id !== 'sample_hike_req'
              );
              const mergedMap: Record<string, any> = {};
              filteredLocals.forEach((r: any) => {
                mergedMap[r.id] = r;
              });
              dbReqs.forEach((r) => {
                mergedMap[r.id] = r;
              });
              setRequests(
                Object.values(mergedMap).sort((a: any, b: any) =>
                  String(b?.createdAt || '').localeCompare(String(a?.createdAt || ''))
                )
              );
            } catch (e) {
              setRequests(
                dbReqs.sort((a: any, b: any) =>
                  String(b?.createdAt || '').localeCompare(String(a?.createdAt || ''))
                )
              );
            }
          },
          (err) => console.log('Could not load salary requests', err)
        );

        unsubs = [unsubStruct, unsubRecords, unsubReqs];
      }
    });
    return () => {
      unsubAuth();
      unsubs.forEach((u) => u());
    };
  }, []);

  const permanentTeacherId = String(
    teacherProfile?.permanentTeacherId ||
    teacherProfile?.teacherId ||
    teacherProfile?.employeeId ||
    structure?.teacherCode ||
    'TCH000001'
  ).replace(/^(TCH)[-_]+/i, 'TCH').toUpperCase();

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    const user = auth.currentUser;
    if (!user) return;
    if (!justification.trim()) {
      setReqStatus({
        type: 'error',
        msg: 'Please provide a brief justification for your increment request.',
      });
      return;
    }

    setSubmitting(true);
    setReqStatus(null);

    const reqId = `req_${Date.now()}`;
    const referenceNo = `HIK-${currentBsYear}-${Math.floor(
      1000 + Math.random() * 9000
    )}`;
    const requestData = {
      id: reqId,
      teacherId: user.uid,
      teacherCode: permanentTeacherId,
      teacherName:
        teacherProfile?.fullName || teacherProfile?.name || 'Faculty Member',
      type: reqType,
      value: Math.max(1, Number(reqVal || 0)),
      justification: justification.trim(),
      status: 'Pending',
      referenceNo,
      createdAt: new Date().toISOString(),
    };

    try {
      const localReqs = JSON.parse(
        localStorage.getItem('local_salary_requests') || '[]'
      );
      localReqs.push(requestData);
      localStorage.setItem('local_salary_requests', JSON.stringify(localReqs));
    } catch (err) {
      console.error(err);
    }

    try {
      await setDoc(doc(db, 'salary_requests', reqId), requestData);
      setReqStatus({
        type: 'success',
        msg: `Increment request (${referenceNo}) submitted to School Administration.`,
      });
      setJustification('');
    } catch (error: any) {
      console.error('Error submitting salary request:', error);
      setReqStatus({
        type: 'error',
        msg: error.message || 'Permission denied submitting salary request.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  // Salary Calculations
  const activeStruct = structure || {
    basicPay: 0,
    dearness: 0,
    transport: 0,
    houseRent: 0,
    other: 0,
    incentiveUnits: 0,
    unitRate: 1500,
  };
  const isStructureConfigured = Boolean(
    structure && Number(structure.basicPay || 0) > 0
  );

  const allowanceSum =
    Number(activeStruct.dearness || 0) +
    Number(activeStruct.transport || 0) +
    Number(activeStruct.houseRent || 0) +
    Number(activeStruct.other || 0);
  const incentiveSum =
    Number(activeStruct.incentiveUnits || 0) *
    Number(activeStruct.unitRate || 1500);
  const totalAllowances = allowanceSum + incentiveSum;
  const currentGross = Number(activeStruct.basicPay || 0) + totalAllowances;
  const standardTax = Math.round(currentGross * 0.01);
  const currentNet = Math.max(0, currentGross - standardTax);

  // Simulator Calculations
  const numericVal = Math.max(0, Number(reqVal) || 0);
  const simulatedIncrease =
    reqType === 'incentive_units'
      ? numericVal * Number(activeStruct.unitRate || 1500)
      : numericVal;
  const simulatedGross = currentGross + simulatedIncrease;
  const percentageIncrease =
    currentGross > 0
      ? ((simulatedIncrease / currentGross) * 100).toFixed(1)
      : '0.0';

  const isSameMonth = (m1: string, m2: string) => {
    const a = String(m1 || '').toLowerCase();
    const b = String(m2 || '').toLowerCase();
    if (a === b) return true;
    if ((a === 'asar' || a === 'ashadh') && (b === 'asar' || b === 'ashadh')) {
      return true;
    }
    return false;
  };

  const filteredRecords = records
    .filter((rec) => {
      const matchYear = searchYear ? String(rec.year) === String(searchYear) : true;
      const matchMonth = searchMonth
        ? String(rec.month || '')
            .toLowerCase()
            .includes(searchMonth.toLowerCase())
        : true;
      return matchYear && matchMonth;
    })
    .sort((a, b) => {
      const yearDiff = parseInt(b.year || '0') - parseInt(a.year || '0');
      if (yearDiff !== 0) return yearDiff;
      const indexA = NEPALI_MONTHS_ORDER.findIndex((m) => isSameMonth(m, a.month));
      const indexB = NEPALI_MONTHS_ORDER.findIndex((m) => isSameMonth(m, b.month));
      return indexB - indexA;
    });

  const totalEarnedThisYear = records
    .filter(
      (r) =>
        String(r.year) === String(searchYear || currentBsYear) &&
        r.status !== 'Unpaid'
    )
    .reduce((acc, r) => acc + Number(r.netPay || 0), 0);

  return (
    <div className="flex flex-col gap-6 animate-in fade-in duration-300 pb-12 max-w-5xl mx-auto">
      {/* HEADER SECTION */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-5 sm:p-6 rounded-2xl border border-slate-200 shadow-xs">
        <div>
          <div className="flex items-center gap-2 flex-wrap mb-1">
            <span className="font-mono text-[11px] font-black px-2.5 py-0.5 rounded-md bg-blue-50 text-blue-700 border border-blue-200">
              ID: {permanentTeacherId}
            </span>
            <span className="bg-emerald-50 text-emerald-700 text-[10px] px-2.5 py-0.5 rounded-full font-black uppercase tracking-wider flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3 text-emerald-600" />
              {teacherProfile?.fullName || teacherProfile?.name || 'Faculty Portal'}
            </span>
          </div>
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight uppercase flex items-center gap-2">
            <Wallet className="w-6 h-6 text-blue-600 shrink-0" />
            <span>My Salary & Payroll Portfolio</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Inspect your official monthly compensation breakdown, download signed B.S. payslips, and request grade or allowance increments.
          </p>
        </div>

        <div className="flex flex-wrap gap-3">
          <div className="bg-slate-50 rounded-xl px-4 py-3 border border-slate-200">
            <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">
              Monthly Gross Scale
            </span>
            <span className="text-base sm:text-lg font-mono font-black text-slate-900">
              NRs. {currentGross.toLocaleString()}
            </span>
          </div>
          <div className="bg-emerald-50/70 rounded-xl px-4 py-3 border border-emerald-200">
            <span className="text-[10px] font-black uppercase tracking-wider text-emerald-700 block">
              {searchYear || currentBsYear} Net Received
            </span>
            <span className="text-base sm:text-lg font-mono font-black text-emerald-800">
              NRs. {totalEarnedThisYear.toLocaleString()}
            </span>
          </div>
        </div>
      </div>

      {/* CURRENT STRUCTURE CARD */}
      <div className="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden">
        <div className="bg-slate-900 px-5 py-4 text-white flex flex-wrap justify-between items-center gap-2">
          <div>
            <h2 className="text-xs font-black uppercase tracking-wider text-emerald-400">
              Official Monthly Compensation Structure
            </h2>
            <p className="text-[11px] text-slate-400 font-medium mt-0.5">
              Permanent Faculty ID: <span className="font-mono text-white">{permanentTeacherId}</span>
              {activeStruct.bankName ? ` • Bank: ${activeStruct.bankName}` : ''}
              {activeStruct.bankAccountNo ? ` (A/C: ${activeStruct.bankAccountNo})` : ''}
            </p>
          </div>
          <span
            className={`text-[10px] px-3 py-1 rounded-lg font-black uppercase tracking-wider border ${
              isStructureConfigured
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                : 'bg-amber-500/20 text-amber-300 border-amber-500/30'
            }`}
          >
            {isStructureConfigured ? 'Active Scale Configured' : 'Awaiting Admin Scale Setup'}
          </span>
        </div>

        <div className="p-5 sm:p-6 space-y-5">
          {!isStructureConfigured && (
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-semibold flex items-center gap-2.5">
              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                Your monthly salary structure has not been assigned by the School Administrator yet. Once configured in Salary Management, your live breakdown will appear here automatically.
              </span>
            </div>
          )}

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5">
            <div className="bg-slate-50 p-4 rounded-xl border border-slate-200/80">
              <span className="text-slate-400 block text-[10px] font-black uppercase tracking-wider mb-1">
                Basic Base Pay
              </span>
              <span className="text-slate-900 text-base sm:text-lg font-mono font-black">
                NRs. {Number(activeStruct.basicPay || 0).toLocaleString()}
              </span>
            </div>
            <div className="bg-slate-50 p-4 rounded-xl border border-slate-200/80">
              <span className="text-slate-400 block text-[10px] font-black uppercase tracking-wider mb-1">
                Grade Incentive Units
              </span>
              <span className="text-slate-900 text-base sm:text-lg font-mono font-black block">
                {activeStruct.incentiveUnits || 0} Units
              </span>
              <span className="block text-[10px] text-slate-500 font-semibold mt-0.5">
                NRs. {incentiveSum.toLocaleString()} (@{' '}
                {Number(activeStruct.unitRate || 1500).toLocaleString()}/unit)
              </span>
            </div>
            <div className="bg-slate-50 p-4 rounded-xl border border-slate-200/80">
              <span className="text-slate-400 block text-[10px] font-black uppercase tracking-wider mb-1">
                Monthly Allowances
              </span>
              <span className="text-slate-900 text-base sm:text-lg font-mono font-black">
                NRs. {allowanceSum.toLocaleString()}
              </span>
              <span className="block text-[10px] text-slate-500 font-medium mt-0.5">
                DA: {Number(activeStruct.dearness || 0).toLocaleString()} • Rent:{' '}
                {Number(activeStruct.houseRent || 0).toLocaleString()}
              </span>
            </div>
            <div className="bg-emerald-50/70 p-4 rounded-xl border border-emerald-200">
              <span className="text-emerald-700 block text-[10px] font-black uppercase tracking-wider mb-1">
                Standard Net Take-Home
              </span>
              <span className="text-emerald-800 text-base sm:text-lg font-mono font-black">
                NRs. {currentNet.toLocaleString()}
              </span>
              <span className="block text-[10px] text-emerald-700/80 font-semibold mt-0.5">
                After 1% SST (NRs. {standardTax.toLocaleString()})
              </span>
            </div>
          </div>

          {/* 12-Month Academic Year Status Bar */}
          <div className="pt-2 border-t border-slate-100">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <span className="text-[11px] font-black uppercase tracking-wider text-slate-700">
                Academic Year {searchYear || currentBsYear} B.S. Monthly Payroll Status
              </span>
              <span className="text-[11px] text-slate-500 font-medium">
                Click any paid month to view official payslip
              </span>
            </div>
            <div className="grid grid-cols-3 sm:grid-cols-6 md:grid-cols-12 gap-2">
              {NEPALI_MONTHS_ORDER.map((m) => {
                const rec = records.find(
                  (r) =>
                    String(r.year) === String(searchYear || currentBsYear) &&
                    isSameMonth(r.month, m)
                );
                const isPaid = rec && rec.status !== 'Unpaid';
                const isUnpaid = rec && rec.status === 'Unpaid';

                return (
                  <button
                    key={m}
                    type="button"
                    disabled={!rec}
                    onClick={() => rec && setSelectedSlip(rec)}
                    className={`p-2 rounded-xl border text-center transition-all ${
                      isPaid
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900 hover:bg-emerald-100 cursor-pointer'
                        : isUnpaid
                        ? 'bg-amber-50 border-amber-200 text-amber-900 hover:bg-amber-100 cursor-pointer'
                        : 'bg-slate-50 border-slate-200/70 text-slate-400 cursor-default'
                    }`}
                  >
                    <span className="text-[10px] font-black uppercase block">
                      {m.slice(0, 3)}
                    </span>
                    <span className="text-[9px] font-bold block mt-0.5">
                      {isPaid ? 'Paid' : isUnpaid ? 'Unpaid' : '—'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* MAIN TWO COLUMNS */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT COLUMN: Payslips & Request Timeline */}
        <div className="lg:col-span-7 space-y-6">
          {/* SALARY SLIPS LIST */}
          <div className="bg-white rounded-2xl shadow-xs border border-slate-200 p-5 sm:p-6">
            <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-3 mb-5 pb-4 border-b border-slate-100">
              <div>
                <h2 className="text-sm font-black uppercase tracking-wider text-slate-900 flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-blue-600" />
                  <span>Disbursed Salary Vouchers & Payslips</span>
                </h2>
                <p className="text-[11px] text-slate-500 font-medium">
                  View and download official PDF monthly salary slips
                </p>
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="Filter month..."
                  value={searchMonth}
                  onChange={(e) => setSearchMonth(e.target.value)}
                  className="border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-600 w-28"
                />
                <select
                  value={searchYear}
                  onChange={(e) => setSearchYear(e.target.value)}
                  className="border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-blue-600 bg-white"
                >
                  <option value="">All Years</option>
                  <option value="2084">2084 B.S.</option>
                  <option value="2083">2083 B.S.</option>
                  <option value="2082">2082 B.S.</option>
                </select>
              </div>
            </div>

            {filteredRecords.length === 0 ? (
              <div className="text-center py-10">
                <FileText className="w-10 h-10 text-slate-300 mx-auto mb-2" />
                <p className="text-slate-600 text-xs font-bold">
                  No Processed Payslips Found
                </p>
                <p className="text-slate-400 text-[11px] mt-1">
                  Once the Accounts Office processes your monthly salary, your official payslip will appear here immediately.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {filteredRecords.map((rec) => {
                  const deductions =
                    Number(rec.totalDeductions ?? (rec.grossPay || 0) - (rec.netPay || 0));
                  return (
                    <div
                      key={rec.id}
                      className="border border-slate-200 p-4 rounded-xl flex flex-col sm:flex-row justify-between sm:items-center gap-4 hover:bg-slate-50/70 transition-all"
                    >
                      <div className="space-y-1.5 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="font-black text-slate-900 text-sm">
                            {rec.month} {rec.year} B.S.
                          </p>
                          <span
                            className={`text-[9px] px-2.5 py-0.5 rounded-full font-black uppercase tracking-wider ${
                              rec.status === 'Unpaid'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-emerald-100 text-emerald-800'
                            }`}
                          >
                            {rec.status === 'Unpaid' ? 'Pending Disbursal' : 'Paid'}
                          </span>
                          {rec.workingDays && (
                            <span className="text-[10px] text-slate-500 font-bold bg-slate-100 px-2 py-0.5 rounded">
                              {rec.workingDays}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-4 text-xs font-bold text-slate-600">
                          <div>
                            <span className="text-slate-400 text-[10px] block font-semibold uppercase">
                              Net Pay
                            </span>
                            <span className="text-emerald-700 font-mono font-black">
                              NRs. {Number(rec.netPay || 0).toLocaleString()}
                            </span>
                          </div>
                          <div>
                            <span className="text-slate-400 text-[10px] block font-semibold uppercase">
                              Gross
                            </span>
                            <span className="text-slate-800 font-mono">
                              NRs. {Number(rec.grossPay || 0).toLocaleString()}
                            </span>
                          </div>
                          <div>
                            <span className="text-slate-400 text-[10px] block font-semibold uppercase">
                              Deductions
                            </span>
                            <span className="text-rose-600 font-mono">
                              NRs. {Math.max(0, deductions).toLocaleString()}
                            </span>
                          </div>
                          <div>
                            <span className="text-slate-400 text-[10px] block font-semibold uppercase">
                              Voucher Ref
                            </span>
                            <span className="text-slate-600 text-[11px] font-mono">
                              {rec.referenceNo || rec.id.slice(-8).toUpperCase()}
                            </span>
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => setSelectedSlip(rec)}
                        className="text-white bg-blue-600 hover:bg-blue-700 font-black text-[11px] items-center justify-center gap-1.5 flex px-4 py-2.5 rounded-xl transition-all uppercase tracking-wider shadow-2xs cursor-pointer shrink-0"
                      >
                        <FileDown className="w-3.5 h-3.5" />
                        <span>View Payslip</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* INCREMENT REQUESTS TIMELINE */}
          <div className="bg-white rounded-2xl shadow-xs border border-slate-200 p-5 sm:p-6">
            <div className="flex justify-between items-center mb-4">
              <div>
                <h2 className="text-sm font-black uppercase tracking-wider text-slate-900 flex items-center gap-2">
                  <Clock className="w-4 h-4 text-amber-500" />
                  <span>My Increment & Grade Requests</span>
                </h2>
                <p className="text-[11px] text-slate-500 font-medium">
                  Track administrative review status and executive comments
                </p>
              </div>
              <span className="text-xs font-bold text-slate-500">
                Total: {requests.length}
              </span>
            </div>

            {requests.length === 0 ? (
              <p className="text-slate-400 text-xs font-medium py-4">
                You have not submitted any salary hike or grade unit requests yet.
              </p>
            ) : (
              <div className="space-y-3">
                {requests.map((req) => {
                  const isSelected = selectedRequestTimeline?.id === req.id;
                  return (
                    <div
                      key={req.id}
                      onClick={() =>
                        setSelectedRequestTimeline(isSelected ? null : req)
                      }
                      className={`p-4 border rounded-xl transition-all cursor-pointer ${
                        isSelected
                          ? 'border-blue-600 bg-blue-50/20'
                          : 'border-slate-200 hover:border-slate-300 bg-slate-50/40'
                      }`}
                    >
                      <div className="flex justify-between items-start gap-3">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[10px] text-slate-600 font-mono font-bold bg-slate-200/70 px-2 py-0.5 rounded">
                              {req.referenceNo || 'HIK-REQ'}
                            </span>
                            <p className="font-bold text-slate-900 text-xs">
                              {req.type === 'incentive_units'
                                ? 'Grade Incentive Units Addition'
                                : req.type === 'basic_pay'
                                ? 'Basic Pay Increment'
                                : 'Allowance Increment'}
                            </p>
                          </div>
                          <p className="text-xs font-black text-blue-700">
                            Requested:{' '}
                            {req.type === 'incentive_units'
                              ? `+${req.value} Grade Unit(s)`
                              : `+NRs. ${Number(req.value || 0).toLocaleString()} / month`}
                          </p>
                        </div>
                        <span
                          className={`text-[10px] px-2.5 py-0.5 rounded-full font-black uppercase tracking-wider ${
                            req.status === 'Approved'
                              ? 'bg-emerald-100 text-emerald-800'
                              : req.status === 'Declined'
                              ? 'bg-rose-100 text-rose-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {req.status}
                        </span>
                      </div>

                      <div className="mt-3 text-xs border-t border-dashed border-slate-200 pt-2.5 space-y-2">
                        <p className="text-[11px] text-slate-600">
                          <strong className="text-slate-700 font-bold">Justification: </strong>
                          "{req.justification}"
                        </p>

                        {req.reviewComment && (
                          <div className="bg-emerald-50 text-emerald-900 p-2.5 rounded-lg border border-emerald-200">
                            <p className="text-[10px] font-black uppercase tracking-wider text-emerald-700 flex items-center gap-1">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                              <span>Administration Verdict</span>
                            </p>
                            <p className="text-xs font-semibold mt-0.5">
                              "{req.reviewComment}"
                            </p>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* RIGHT COLUMN: Request Increment Form */}
        <div className="lg:col-span-5 bg-white rounded-2xl shadow-xs border border-slate-200 p-5 sm:p-6 space-y-5">
          <div>
            <h2 className="text-sm font-black uppercase tracking-wider text-slate-900 mb-1 flex items-center gap-2">
              <PlusCircle className="w-4 h-4 text-emerald-600" />
              <span>Request Salary / Grade Increment</span>
            </h2>
            <p className="text-xs text-slate-500 font-medium">
              Submit an official increment or grade step request to School Administration.
            </p>
          </div>

          {/* Quick Presets */}
          <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-200/80">
            <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block mb-2">
              Quick Justification Templates
            </span>
            <div className="flex flex-col gap-1.5">
              {[
                'Conducted extra remedial tuition classes and achieved strong terminal examination results.',
                'Completed professional teacher training and took additional class teacher responsibilities.',
                'Annual grade step increment request based on continuous service and academic performance.',
              ].map((preset, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setJustification(preset)}
                  className="text-left text-[11px] font-semibold text-blue-700 hover:bg-white p-2 rounded-lg border border-transparent hover:border-slate-200 transition-all flex items-center gap-1.5 cursor-pointer"
                >
                  <Bookmark className="w-3 h-3 shrink-0 text-emerald-600" />
                  <span className="truncate">{preset}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Impact Preview */}
          <div className="bg-slate-900 text-white p-4 rounded-xl space-y-3">
            <div className="flex justify-between items-center pb-2 border-b border-slate-800">
              <span className="text-[10px] font-black uppercase tracking-wider text-emerald-400 flex items-center gap-1">
                <TrendingUp className="w-3.5 h-3.5" />
                <span>Projected Scale Impact</span>
              </span>
              <span className="bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-[10px] px-2 py-0.5 rounded font-black">
                +{percentageIncrease}%
              </span>
            </div>
            <div className="grid grid-cols-2 gap-4 text-xs">
              <div>
                <span className="text-slate-400 block text-[10px] font-bold uppercase">
                  Current Monthly Gross
                </span>
                <span className="font-mono font-bold text-slate-200">
                  NRs. {currentGross.toLocaleString()}
                </span>
              </div>
              <div>
                <span className="text-emerald-400 block text-[10px] font-bold uppercase">
                  Projected Monthly Gross
                </span>
                <span className="font-mono font-black text-emerald-400">
                  NRs. {simulatedGross.toLocaleString()}
                </span>
              </div>
            </div>
          </div>

          {reqStatus && (
            <div
              className={`p-3.5 rounded-xl text-xs font-bold flex items-center gap-2 border ${
                reqStatus.type === 'success'
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-rose-50 text-rose-700 border-rose-200'
              }`}
            >
              {reqStatus.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
              )}
              <span>{reqStatus.msg}</span>
            </div>
          )}

          <form onSubmit={handleSubmitRequest} className="space-y-4">
            <div>
              <label className="text-[11px] font-black text-slate-600 uppercase tracking-wider block mb-1">
                Increment Category
              </label>
              <select
                value={reqType}
                onChange={(e) => {
                  setReqType(e.target.value);
                  setReqVal(e.target.value === 'incentive_units' ? '1' : '2000');
                }}
                className="w-full border border-slate-200 rounded-xl p-3 text-xs font-bold bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="incentive_units">
                  Grade Incentive Units (+ NRs.{' '}
                  {Number(activeStruct.unitRate || 1500).toLocaleString()} / unit)
                </option>
                <option value="basic_pay">Basic Base Pay Revision (NRs.)</option>
                <option value="allowance">Monthly Allowance Addition (NRs.)</option>
              </select>
            </div>

            <div>
              <label className="text-[11px] font-black text-slate-600 uppercase tracking-wider block mb-1">
                {reqType === 'incentive_units'
                  ? 'Additional Grade Units Requested'
                  : 'Requested Monthly Increment (NRs.)'}
              </label>
              <input
                type="number"
                min="1"
                required
                value={reqVal}
                onChange={(e) => setReqVal(e.target.value)}
                className="w-full border border-slate-200 rounded-xl p-3 font-mono text-sm font-black text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label className="text-[11px] font-black text-slate-600 uppercase tracking-wider block mb-1">
                Reason / Supporting Justification
              </label>
              <textarea
                rows={3}
                required
                placeholder="Describe your academic responsibilities, extra classes, or tenure milestone..."
                value={justification}
                onChange={(e) => setJustification(e.target.value)}
                className="w-full border border-slate-200 rounded-xl p-3 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full bg-blue-600 hover:bg-blue-700 text-white py-3.5 px-4 rounded-xl font-black uppercase tracking-wider text-xs flex items-center justify-center gap-2 transition-colors shadow-xs cursor-pointer disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" />
              <span>
                {submitting ? 'Submitting Request...' : 'Submit Increment Proposal'}
              </span>
            </button>
          </form>
        </div>
      </div>

      {/* Official Payslip Viewer Modal */}
      {selectedSlip && (
        <SalarySlipModal
          slip={selectedSlip}
          teacher={teacherProfile}
          onClose={() => setSelectedSlip(null)}
        />
      )}
    </div>
  );
}
