import React, { useState, useEffect, useMemo } from 'react';
import { db } from '../../firebase';
import { doc, setDoc, updateDoc, deleteDoc } from 'firebase/firestore';
import NepaliDate from 'nepali-date-converter';
import { showAppConfirm } from '../../lib/appDialog';
import SalarySlipModal from './SalarySlipModal';
import { sanitizeCsvCell } from '../../lib/htmlSanitize';
import {
  CheckCircle2,
  AlertCircle,
  FileText,
  Download,
  Zap,
  Calendar,
  Calculator,
  Trash2,
  Check,
  Clock,
  Wallet,
} from 'lucide-react';

export const NEPALI_MONTHS = [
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

function formatTeacherCode(raw?: string | null, fallbackIndex: number = 1): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return `TCH${String(fallbackIndex).padStart(6, '0')}`;
  return trimmed.replace(/^(TCH)[-_]+/i, 'TCH').toUpperCase();
}

export interface ProcessSalaryTabProps {
  teachers: any[];
  structures: any[];
  records: any[];
  viewMode?: 'monthly' | 'matrix';
  onNotify?: (type: 'success' | 'error', message: string) => void;
  onNavigateToStructures?: () => void;
  onSwitchToMonthlyView?: () => void;
}

export default function ProcessSalaryTab({
  teachers,
  structures,
  records,
  viewMode = 'monthly',
  onNotify,
  onNavigateToStructures,
  onSwitchToMonthlyView,
}: ProcessSalaryTabProps) {
  const todayBS = new NepaliDate();
  const currYear = todayBS.getYear();

  const [selectedMonth, setSelectedMonth] = useState(
    NEPALI_MONTHS[todayBS.getMonth()] || 'Baisakh'
  );
  const [selectedYear, setSelectedYear] = useState(currYear.toString());
  const [selectedTeacher, setSelectedTeacher] = useState<string>('');

  // Earnings & Deductions inputs
  const [bonus, setBonus] = useState('0');
  const [tax, setTax] = useState('');
  const [absentDays, setAbsentDays] = useState('0');
  const [absentDeduction, setAbsentDeduction] = useState('0');
  const [loanRecovery, setLoanRecovery] = useState('0');
  const [pfDeduction, setPfDeduction] = useState('0');

  // Disbursal Metadata
  const [paymentMethod, setPaymentMethod] = useState('Bank Transfer');
  const [workingDays, setWorkingDays] = useState('26/26');
  const [referenceNo, setReferenceNo] = useState('');
  const [paymentStatus, setPaymentStatus] = useState<'Paid' | 'Unpaid'>('Paid');
  const [remarks, setRemarks] = useState('');

  const [processing, setProcessing] = useState(false);
  const [bulkProcessing, setBulkProcessing] = useState(false);
  const [activeSlip, setActiveSlip] = useState<any | null>(null);
  const [banner, setBanner] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const notify = (type: 'success' | 'error', text: string) => {
    setBanner({ type, text });
    if (onNotify) onNotify(type, text);
    setTimeout(() => {
      setBanner((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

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

  // Auto-select first teacher if none selected
  useEffect(() => {
    if (!selectedTeacher && activeTeachers.length > 0) {
      setSelectedTeacher(activeTeachers[0].id);
    }
  }, [activeTeachers, selectedTeacher]);

  const isSameMonth = (m1: string, m2: string) => {
    const a = String(m1 || '').toLowerCase();
    const b = String(m2 || '').toLowerCase();
    if (a === b) return true;
    if ((a === 'asar' || a === 'ashadh') && (b === 'asar' || b === 'ashadh')) {
      return true;
    }
    return false;
  };

  const findRecord = (teacherId: string, year: string, month: string) => {
    return records.find(
      (r) =>
        r.teacherId === teacherId &&
        String(r.year) === String(year) &&
        isSameMonth(r.month, month)
    );
  };

  const currentStructure = structures.find((s) => s.id === selectedTeacher);
  const baseGrossPay = currentStructure
    ? Number(currentStructure.basicPay || 0) +
      Number(currentStructure.dearness || 0) +
      Number(currentStructure.transport || 0) +
      Number(currentStructure.houseRent || 0) +
      Number(currentStructure.other || 0) +
      Number(currentStructure.incentiveUnits || 0) *
        Number(currentStructure.unitRate || 1500)
    : 0;

  const grossPay = baseGrossPay + Math.max(0, Number(bonus || 0));

  useEffect(() => {
    if (!selectedTeacher) {
      setBonus('0');
      setTax('');
      setAbsentDays('0');
      setAbsentDeduction('0');
      setLoanRecovery('0');
      setPfDeduction('0');
      setRemarks('');
      return;
    }

    const existing = findRecord(selectedTeacher, selectedYear, selectedMonth);
    if (existing) {
      setBonus(String(existing.bonus ?? 0));
      setTax(String(existing.tax ?? 0));
      setAbsentDays(String(existing.absentDays ?? 0));
      setAbsentDeduction(String(existing.absentDeduction ?? 0));
      setLoanRecovery(String(existing.loanRecovery ?? 0));
      setPfDeduction(String(existing.pfDeduction ?? 0));
      setPaymentMethod(existing.paymentMethod || 'Bank Transfer');
      setWorkingDays(existing.workingDays || '26/26');
      setReferenceNo(
        existing.referenceNo ||
          `SAL-${selectedYear}-${String(selectedTeacher).slice(0, 4).toUpperCase()}`
      );
      setPaymentStatus(existing.status === 'Unpaid' ? 'Unpaid' : 'Paid');
      setRemarks(existing.remarks || '');
    } else if (currentStructure) {
      const calcTax = Math.round(baseGrossPay * 0.01);
      setBonus('0');
      setTax(String(calcTax));
      setAbsentDays('0');
      setAbsentDeduction('0');
      setLoanRecovery('0');
      setPfDeduction('0');
      setPaymentMethod(
        currentStructure.bankName
          ? `Bank Transfer (${currentStructure.bankName})`
          : 'Bank Transfer'
      );
      setWorkingDays('26/26');
      setReferenceNo(
        `SAL-${selectedYear}-${Math.floor(1000 + Math.random() * 9000)}`
      );
      setPaymentStatus('Paid');
      setRemarks('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTeacher, selectedMonth, selectedYear, currentStructure?.updatedAt]);

  const handleBonusChange = (val: string) => {
    setBonus(val);
    const newGross = baseGrossPay + Math.max(0, Number(val || 0));
    setTax(String(Math.round(newGross * 0.01)));
  };

  const handleAbsentDaysChange = (daysStr: string) => {
    setAbsentDays(daysStr);
    const days = Math.max(0, Number(daysStr || 0));
    const basic = Number(currentStructure?.basicPay || 0);
    const dailyRate = basic > 0 ? basic / 30 : baseGrossPay / 30;
    const computedDeduction = Math.round(dailyRate * days);
    setAbsentDeduction(String(computedDeduction));
    const attended = Math.max(0, 26 - days);
    setWorkingDays(days > 0 ? `${attended}/26 (${days}d Leave)` : '26/26');
  };

  const totDeductions =
    Math.max(0, Number(tax) || 0) +
    Math.max(0, Number(absentDeduction) || 0) +
    Math.max(0, Number(loanRecovery) || 0) +
    Math.max(0, Number(pfDeduction) || 0);
  const netPay = Math.max(0, grossPay - totDeductions);

  const handleToggleStatus = async (recordId: string, currentStatus: string) => {
    const nextStatus = currentStatus === 'Paid' ? 'Unpaid' : 'Paid';
    try {
      const existingLocals = JSON.parse(
        localStorage.getItem('local_salary_records') || '[]'
      );
      const idx = existingLocals.findIndex((r: any) => r.id === recordId);
      if (idx !== -1) {
        existingLocals[idx].status = nextStatus;
        localStorage.setItem('local_salary_records', JSON.stringify(existingLocals));
      }
    } catch (e) {
      console.error(e);
    }

    try {
      await updateDoc(doc(db, 'salary_records', recordId), {
        status: nextStatus,
      });
      notify('success', `Payroll record marked as ${nextStatus}.`);
    } catch (err: any) {
      notify('error', 'Failed to update status: ' + err.message);
    }
  };

  const handleDeleteRecord = async (recordId: string) => {
    const confirmed = await showAppConfirm(
      'Are you sure you want to delete this monthly salary record?'
    );
    if (!confirmed) return;

    try {
      const existingLocals = JSON.parse(
        localStorage.getItem('local_salary_records') || '[]'
      );
      const filtered = existingLocals.filter((item: any) => item.id !== recordId);
      localStorage.setItem('local_salary_records', JSON.stringify(filtered));
    } catch (e) {
      console.error(e);
    }

    try {
      await deleteDoc(doc(db, 'salary_records', recordId));
      notify('success', 'Salary record deleted.');
    } catch (err: any) {
      notify('error', 'Failed to delete record: ' + err.message);
    }
  };

  const handlePay = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTeacher || !currentStructure) return;

    const recId = `${selectedTeacher}_${selectedYear}_${selectedMonth}`;
    const existing = findRecord(selectedTeacher, selectedYear, selectedMonth);
    if (existing) {
      const confirmed = await showAppConfirm(
        `Salary for ${selectedMonth} ${selectedYear} is already recorded. Update existing payroll voucher?`
      );
      if (!confirmed) return;
    }

    setProcessing(true);
    const teacherObj = activeTeachers.find((t) => t.id === selectedTeacher);
    const teacherName = teacherObj?.fullName || teacherObj?.name || 'Teacher';
    const teacherCode = formatTeacherCode(
      teacherObj?.permanentTeacherId ||
        teacherObj?.teacherId ||
        teacherObj?.employeeId
    );

    const recordData = {
      teacherId: selectedTeacher,
      teacherName,
      teacherCode,
      month: selectedMonth,
      year: selectedYear,
      date: new NepaliDate().format('YYYY-MM-DD'),
      grossPay,
      bonus: Math.max(0, Number(bonus || 0)),
      tax: Math.max(0, Number(tax || 0)),
      absentDays: Math.max(0, Number(absentDays || 0)),
      absentDeduction: Math.max(0, Number(absentDeduction || 0)),
      loanRecovery: Math.max(0, Number(loanRecovery || 0)),
      pfDeduction: Math.max(0, Number(pfDeduction || 0)),
      totalDeductions: totDeductions,
      netPay,
      paymentMethod: paymentMethod.trim() || 'Cash Disbursal',
      workingDays: workingDays.trim() || '26/26',
      referenceNo:
        referenceNo.trim() ||
        `SAL-${selectedYear}-${Math.floor(1000 + Math.random() * 9000)}`,
      remarks: remarks.trim(),
      status: paymentStatus,
      processedBy: 'School Administration',
      structureSnapshot: currentStructure,
    };

    try {
      const existingLocals = JSON.parse(
        localStorage.getItem('local_salary_records') || '[]'
      );
      const filteredLocals = existingLocals.filter(
        (r: any) =>
          !(
            r.teacherId === selectedTeacher &&
            String(r.year) === String(selectedYear) &&
            isSameMonth(r.month, selectedMonth)
          )
      );
      filteredLocals.push({ id: recId, ...recordData });
      localStorage.setItem('local_salary_records', JSON.stringify(filteredLocals));
    } catch (e) {
      console.error('Local storage error:', e);
    }

    try {
      await setDoc(doc(db, 'salary_records', recId), recordData);
      notify(
        'success',
        `Payroll processed for ${teacherName} (${selectedMonth} ${selectedYear}) — Net NRs. ${netPay.toLocaleString()}.`
      );
    } catch (error: any) {
      console.error('Error saving salary record:', error);
      notify('error', 'Failed to process salary: ' + error.message);
    } finally {
      setProcessing(false);
    }
  };

  const handleBulkProcessMonth = async () => {
    const eligibleTeachers = activeTeachers.filter((t) => {
      const st = structures.find((s) => s.id === t.id);
      if (!st || Number(st.basicPay || 0) <= 0) return false;
      const existing = findRecord(t.id, selectedYear, selectedMonth);
      return !existing || existing.status !== 'Paid';
    });

    if (eligibleTeachers.length === 0) {
      notify(
        'success',
        `All configured teachers are already paid for ${selectedMonth} ${selectedYear}.`
      );
      return;
    }

    const confirmed = await showAppConfirm(
      `Bulk process and mark PAID for ${eligibleTeachers.length} configured teacher(s) for ${selectedMonth} ${selectedYear}?`
    );
    if (!confirmed) return;

    setBulkProcessing(true);
    try {
      const existingLocals = JSON.parse(
        localStorage.getItem('local_salary_records') || '[]'
      );
      const bsDateStr = new NepaliDate().format('YYYY-MM-DD');

      for (let i = 0; i < eligibleTeachers.length; i++) {
        const t = eligibleTeachers[i];
        const st = structures.find((s) => s.id === t.id);
        if (!st) continue;
        const gPay =
          Number(st.basicPay || 0) +
          Number(st.dearness || 0) +
          Number(st.transport || 0) +
          Number(st.houseRent || 0) +
          Number(st.other || 0) +
          Number(st.incentiveUnits || 0) * Number(st.unitRate || 1500);
        const calcTax = Math.round(gPay * 0.01);
        const nPay = Math.max(0, gPay - calcTax);
        const recId = `${t.id}_${selectedYear}_${selectedMonth}`;

        const recData = {
          teacherId: t.id,
          teacherName: t.fullName || t.name || 'Teacher',
          teacherCode: formatTeacherCode(
            t.permanentTeacherId || t.teacherId || t.employeeId,
            i + 1
          ),
          month: selectedMonth,
          year: selectedYear,
          date: bsDateStr,
          grossPay: gPay,
          bonus: 0,
          tax: calcTax,
          absentDays: 0,
          absentDeduction: 0,
          loanRecovery: 0,
          pfDeduction: 0,
          totalDeductions: calcTax,
          netPay: nPay,
          paymentMethod: st.bankName
            ? `Bank Transfer (${st.bankName})`
            : 'Bank Transfer',
          workingDays: '26/26',
          referenceNo: `SAL-${selectedYear}-${Math.floor(1000 + Math.random() * 9000)}`,
          remarks: `Standard monthly payroll (${selectedMonth} ${selectedYear})`,
          status: 'Paid',
          processedBy: 'School Administration',
          structureSnapshot: st,
        };

        const idx = existingLocals.findIndex((r: any) => r.id === recId);
        if (idx !== -1) {
          existingLocals[idx] = { id: recId, ...recData };
        } else {
          existingLocals.push({ id: recId, ...recData });
        }
        await setDoc(doc(db, 'salary_records', recId), recData);
      }

      localStorage.setItem('local_salary_records', JSON.stringify(existingLocals));
      notify(
        'success',
        `Successfully disbursed ${selectedMonth} ${selectedYear} payroll for ${eligibleTeachers.length} teacher(s).`
      );
    } catch (err: any) {
      notify('error', 'Bulk payroll processing failed: ' + err.message);
    } finally {
      setBulkProcessing(false);
    }
  };

  const monthlyRecords = useMemo(
    () =>
      records.filter(
        (r) =>
          String(r.year) === String(selectedYear) &&
          isSameMonth(r.month, selectedMonth)
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [records, selectedYear, selectedMonth]
  );

  const handleExportCsv = () => {
    if (monthlyRecords.length === 0) {
      notify('error', `No payroll records to export for ${selectedMonth} ${selectedYear}.`);
      return;
    }
    const headers = [
      'Teacher ID',
      'Teacher Name',
      'Month',
      'Year',
      'Date',
      'Gross Pay',
      'Tax (1%)',
      'Absent Deduction',
      'Loan Recovery',
      'PF/CIT',
      'Total Deductions',
      'Net Pay',
      'Status',
      'Payment Mode',
      'Reference No',
    ];
    const rows = monthlyRecords.map((r, i) => {
      const t = teachers.find((tx) => tx.id === r.teacherId);
      const code = formatTeacherCode(
        t?.permanentTeacherId || t?.teacherId || r.teacherCode,
        i + 1
      );
      const name = t?.fullName || t?.name || r.teacherName || 'Teacher';
      return [
        sanitizeCsvCell(code),
        sanitizeCsvCell(name),
        sanitizeCsvCell(r.month),
        sanitizeCsvCell(r.year),
        sanitizeCsvCell(r.date || ''),
        sanitizeCsvCell(r.grossPay || 0),
        sanitizeCsvCell(r.tax || 0),
        sanitizeCsvCell(r.absentDeduction || 0),
        sanitizeCsvCell(r.loanRecovery || 0),
        sanitizeCsvCell(r.pfDeduction || 0),
        sanitizeCsvCell(r.totalDeductions || 0),
        sanitizeCsvCell(r.netPay || 0),
        sanitizeCsvCell(r.status || 'Paid'),
        sanitizeCsvCell(r.paymentMethod || ''),
        sanitizeCsvCell(r.referenceNo || ''),
      ].join(',');
    });
    const csv = [headers.map(sanitizeCsvCell).join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Payroll_Register_${selectedMonth}_${selectedYear}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const monthTotalDisbursed = monthlyRecords
    .filter((r) => r.status !== 'Unpaid')
    .reduce((acc, r) => acc + Number(r.netPay || 0), 0);

  return (
    <div className="space-y-5">
      {/* Period Selector & Actions Toolbar */}
      <div className="bg-white rounded-xl border border-slate-200 px-5 py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <label className="text-xs font-semibold text-slate-600">Year:</label>
            <select
              value={selectedYear}
              onChange={(e) => setSelectedYear(e.target.value)}
              className="border border-slate-200 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-900 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              {[currYear - 1, currYear, currYear + 1].map((y) => (
                <option key={y} value={y}>
                  {y} B.S.
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <label className="text-xs font-semibold text-slate-600">Month:</label>
            <select
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="border border-slate-200 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-900 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              {NEPALI_MONTHS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>

          <span className="text-slate-300 hidden sm:inline">·</span>
          <span className="text-xs text-slate-600 tabular-nums">
            {selectedMonth} {selectedYear} Disbursed:{' '}
            <strong className="font-mono text-emerald-700">
              NRs. {monthTotalDisbursed.toLocaleString()}
            </strong>{' '}
            ({monthlyRecords.length}/{activeTeachers.length} Teachers)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="px-3 py-2 border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>

          <button
            type="button"
            disabled={bulkProcessing}
            onClick={handleBulkProcessMonth}
            className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <Zap className="w-3.5 h-3.5" />
            <span>
              {bulkProcessing
                ? 'Processing...'
                : `Pay All Unpaid for ${selectedMonth}`}
            </span>
          </button>
        </div>
      </div>

      {banner && (
        <div
          className={`p-3 rounded-lg text-xs font-semibold flex items-center gap-2 border ${
            banner.type === 'error'
              ? 'bg-rose-50 text-rose-700 border-rose-200'
              : 'bg-emerald-50 text-emerald-800 border-emerald-200'
          }`}
        >
          {banner.type === 'error' ? (
            <AlertCircle className="w-4 h-4 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      {/* VIEW MODE 1: 12-MONTH ANNUAL PAYROLL REGISTER MATRIX */}
      {viewMode === 'matrix' ? (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <Calendar className="w-4 h-4 text-blue-600" />
                <span>
                  12-Month Annual Payroll Register ({selectedYear} B.S.)
                </span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Click any month cell to view the official payslip if paid, or open monthly payroll processing for that teacher.
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs font-medium text-slate-600">
              <span>✓ Paid</span>
              <span>·</span>
              <span>⏱ Pending Voucher</span>
              <span>·</span>
              <span>- Not Processed</span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[920px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <th className="py-3 px-4 sticky left-0 bg-slate-50 z-10 border-r border-slate-200">
                    Teacher
                  </th>
                  <th className="py-3 px-3 text-right border-r border-slate-200">
                    Monthly Gross
                  </th>
                  {NEPALI_MONTHS.map((m) => (
                    <th
                      key={m}
                      onClick={() => setSelectedMonth(m)}
                      className={`py-3 px-2 text-center cursor-pointer transition-colors ${
                        selectedMonth === m
                          ? 'bg-blue-50 text-blue-700 font-bold'
                          : 'hover:bg-slate-100'
                      }`}
                    >
                      {m.slice(0, 3)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {activeTeachers.length === 0 ? (
                  <tr>
                    <td
                      colSpan={14}
                      className="py-8 text-center text-slate-400"
                    >
                      No active teachers found.
                    </td>
                  </tr>
                ) : (
                  activeTeachers.map((t, idx) => {
                    const st = structures.find((s) => s.id === t.id);
                    const gross = st
                      ? Number(st.basicPay || 0) +
                        Number(st.dearness || 0) +
                        Number(st.transport || 0) +
                        Number(st.houseRent || 0) +
                        Number(st.other || 0) +
                        Number(st.incentiveUnits || 0) * Number(st.unitRate || 1500)
                      : 0;
                    const code = formatTeacherCode(
                      t.permanentTeacherId || t.teacherId || t.employeeId,
                      idx + 1
                    );

                    return (
                      <tr
                        key={t.id}
                        className="hover:bg-slate-50/80 transition-colors"
                      >
                        <td className="py-3 px-4 sticky left-0 bg-white z-10 border-r border-slate-100">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[11px] font-semibold text-blue-700">
                              {code}
                            </span>
                            <span className="font-semibold text-slate-900 truncate max-w-[160px]">
                              {t.fullName || t.name}
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-semibold text-slate-800 border-r border-slate-100 tabular-nums">
                          {gross > 0 ? (
                            `NRs. ${gross.toLocaleString()}`
                          ) : (
                            <span className="text-[11px] text-amber-600">
                              Not Set
                            </span>
                          )}
                        </td>
                        {NEPALI_MONTHS.map((m) => {
                          const rec = findRecord(t.id, selectedYear, m);
                          return (
                            <td
                              key={m}
                              onClick={() => {
                                setSelectedTeacher(t.id);
                                setSelectedMonth(m);
                                if (rec) {
                                  setActiveSlip(rec);
                                } else if (onSwitchToMonthlyView) {
                                  onSwitchToMonthlyView();
                                }
                              }}
                              className="py-2.5 px-1.5 text-center cursor-pointer hover:bg-blue-50/50 transition-colors"
                            >
                              {rec ? (
                                <span
                                  title={`${m} ${selectedYear}: NRs. ${Number(
                                    rec.netPay || 0
                                  ).toLocaleString()} (${rec.status || 'Paid'}) — Click for Payslip`}
                                  className={`inline-flex items-center justify-center w-6 h-6 rounded-md text-[11px] font-bold ${
                                    rec.status === 'Unpaid'
                                      ? 'bg-amber-50 text-amber-700 border border-amber-200'
                                      : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  }`}
                                >
                                  {rec.status === 'Unpaid' ? (
                                    <Clock className="w-3 h-3" />
                                  ) : (
                                    <Check className="w-3 h-3" />
                                  )}
                                </span>
                              ) : (
                                <span className="text-slate-300 text-xs">
                                  -
                                </span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* VIEW MODE 2: CLEAN MONTHLY PAYROLL DISBURSAL & VOUCHERS */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* LEFT: Individual Teacher Monthly Salary Disbursal Form */}
          <div className="lg:col-span-7 bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/60 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  Process Teacher Salary ({selectedMonth} {selectedYear} B.S.)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Select a teacher to review their base pay, apply monthly adjustments, and record payment
                </p>
              </div>
            </div>

            <form onSubmit={handlePay} className="p-6 space-y-5">
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1.5">
                  Select Teacher
                </label>
                <select
                  value={selectedTeacher}
                  onChange={(e) => setSelectedTeacher(e.target.value)}
                  className="w-full border border-slate-200 rounded-lg px-3.5 py-2.5 text-xs font-semibold text-slate-900 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="">-- Choose Teacher --</option>
                  {activeTeachers.map((t, idx) => {
                    const code = formatTeacherCode(
                      t.permanentTeacherId || t.teacherId || t.employeeId,
                      idx + 1
                    );
                    const rec = findRecord(t.id, selectedYear, selectedMonth);
                    return (
                      <option key={t.id} value={t.id}>
                        {code} — {t.fullName || t.name}{' '}
                        {rec ? `(${rec.status || 'Paid'})` : ''}
                      </option>
                    );
                  })}
                </select>
              </div>

              {selectedTeacher && !currentStructure && (
                <div className="p-4 bg-amber-50 border border-amber-200 text-amber-900 rounded-lg text-xs flex flex-col sm:flex-row items-center justify-between gap-3">
                  <div className="flex items-center gap-2 font-semibold">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>
                      Basic salary setup is not configured for this teacher yet.
                    </span>
                  </div>
                  {onNavigateToStructures && (
                    <button
                      type="button"
                      onClick={onNavigateToStructures}
                      className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-md text-xs font-semibold shrink-0 cursor-pointer"
                    >
                      Go to Basic Setup →
                    </button>
                  )}
                </div>
              )}

              {selectedTeacher && currentStructure && (
                <>
                  {/* Base Salary Summary Strip */}
                  <div className="bg-slate-50 rounded-lg p-3.5 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="text-slate-600">
                      <span>
                        Basic:{' '}
                        <strong className="font-mono text-slate-900 tabular-nums">
                          NRs. {Number(currentStructure.basicPay || 0).toLocaleString()}
                        </strong>
                      </span>
                      <span className="mx-2 text-slate-300">·</span>
                      <span>
                        Allowances:{' '}
                        <strong className="font-mono text-slate-900 tabular-nums">
                          NRs.{' '}
                          {(
                            Number(currentStructure.dearness || 0) +
                            Number(currentStructure.transport || 0) +
                            Number(currentStructure.houseRent || 0) +
                            Number(currentStructure.other || 0)
                          ).toLocaleString()}
                        </strong>
                      </span>
                      {Number(currentStructure.incentiveUnits || 0) > 0 && (
                        <>
                          <span className="mx-2 text-slate-300">·</span>
                          <span>
                            Grade Units:{' '}
                            <strong className="font-mono text-slate-900 tabular-nums">
                              {currentStructure.incentiveUnits} ×{' '}
                              {Number(currentStructure.unitRate || 1500).toLocaleString()}
                            </strong>
                          </span>
                        </>
                      )}
                    </div>
                    <div className="font-semibold text-slate-700">
                      Base Gross:{' '}
                      <strong className="font-mono text-slate-900 tabular-nums">
                        NRs. {baseGrossPay.toLocaleString()}
                      </strong>
                    </div>
                  </div>

                  {/* Monthly Adjustments */}
                  <div className="space-y-3">
                    <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                      <Calculator className="w-3.5 h-3.5 text-blue-600" />
                      <span>Monthly Additions & Deductions (NRs.)</span>
                    </h3>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                      <div>
                        <label className="text-xs font-medium text-slate-600 block mb-1">
                          Bonus / Extra Pay (+)
                        </label>
                        <input
                          type="number"
                          min="0"
                          value={bonus}
                          onChange={(e) => handleBonusChange(e.target.value)}
                          className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono font-semibold text-xs text-slate-900 tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-medium text-slate-600 block mb-1">
                          1% Social Security Tax (-)
                        </label>
                        <input
                          type="number"
                          min="0"
                          value={tax}
                          onChange={(e) => setTax(e.target.value)}
                          className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono font-semibold text-xs text-slate-900 tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-medium text-slate-600 block mb-1">
                          PF / CIT Deduction (-)
                        </label>
                        <input
                          type="number"
                          min="0"
                          value={pfDeduction}
                          onChange={(e) => setPfDeduction(e.target.value)}
                          className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono font-semibold text-xs text-slate-900 tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-medium text-slate-600 block mb-1">
                          Unpaid Leave Days
                        </label>
                        <input
                          type="number"
                          min="0"
                          max="30"
                          value={absentDays}
                          onChange={(e) => handleAbsentDaysChange(e.target.value)}
                          className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono font-semibold text-xs text-slate-900 tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-medium text-slate-600 block mb-1">
                          Leave Deduction (-)
                        </label>
                        <input
                          type="number"
                          min="0"
                          value={absentDeduction}
                          onChange={(e) => setAbsentDeduction(e.target.value)}
                          className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono font-semibold text-xs text-slate-900 tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-medium text-slate-600 block mb-1">
                          Advance Recovery (-)
                        </label>
                        <input
                          type="number"
                          min="0"
                          value={loanRecovery}
                          onChange={(e) => setLoanRecovery(e.target.value)}
                          className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono font-semibold text-xs text-slate-900 tabular-nums"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Payment Mode & Reference */}
                  <div className="pt-3 border-t border-slate-100 space-y-3">
                    <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                      <Wallet className="w-3.5 h-3.5 text-slate-600" />
                      <span>Payment Particulars</span>
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                      <div>
                        <label className="text-xs font-medium text-slate-600 block mb-1">
                          Payment Mode
                        </label>
                        <select
                          value={paymentMethod}
                          onChange={(e) => setPaymentMethod(e.target.value)}
                          className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs font-semibold text-slate-900 bg-white"
                        >
                          <option value="Bank Transfer">Bank Transfer</option>
                          <option value="Cash Disbursal">Cash Disbursal</option>
                          <option value="Cheque">Account Payee Cheque</option>
                        </select>
                      </div>
                      <div>
                        <label className="text-xs font-medium text-slate-600 block mb-1">
                          Payment Status
                        </label>
                        <select
                          value={paymentStatus}
                          onChange={(e) =>
                            setPaymentStatus(
                              e.target.value === 'Unpaid' ? 'Unpaid' : 'Paid'
                            )
                          }
                          className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs font-semibold text-slate-900 bg-white"
                        >
                          <option value="Paid">Paid</option>
                          <option value="Unpaid">Pending (Unpaid)</option>
                        </select>
                      </div>
                      <div>
                        <label className="text-xs font-medium text-slate-600 block mb-1">
                          Voucher / Ref No.
                        </label>
                        <input
                          type="text"
                          value={referenceNo}
                          onChange={(e) => setReferenceNo(e.target.value)}
                          className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono text-xs font-semibold text-slate-900"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Clean Net Payable & Submit Bar */}
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                      <span className="text-xs font-semibold text-slate-500 block">
                        Net Payable Salary ({selectedMonth} {selectedYear})
                      </span>
                      <div className="flex items-baseline gap-3 mt-0.5">
                        <span className="text-xl font-mono font-bold text-slate-900 tabular-nums">
                          NRs. {netPay.toLocaleString()}
                        </span>
                        <span className="text-xs text-slate-500 tabular-nums">
                          (Gross: {grossPay.toLocaleString()} − Deductions:{' '}
                          {totDeductions.toLocaleString()})
                        </span>
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={processing}
                      className="bg-blue-600 hover:bg-blue-700 text-white py-2.5 px-5 rounded-lg font-semibold text-xs transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                    >
                      {processing
                        ? 'Saving...'
                        : `Record ${selectedMonth} Salary`}
                    </button>
                  </div>
                </>
              )}
            </form>
          </div>

          {/* RIGHT: Processed Payroll Vouchers for Selected Month */}
          <div className="lg:col-span-5 bg-white rounded-xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/60 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  {selectedMonth} {selectedYear} Payslips
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Processed salary vouchers for this month
                </p>
              </div>
              <span className="text-xs font-semibold text-slate-600 tabular-nums">
                {monthlyRecords.length} Recorded
              </span>
            </div>

            <div className="divide-y divide-slate-100 max-h-[560px] overflow-y-auto">
              {monthlyRecords.length === 0 ? (
                <div className="p-10 text-center text-slate-400">
                  <FileText className="w-8 h-8 mx-auto mb-2 text-slate-300" />
                  <p className="font-semibold text-xs text-slate-600">
                    No Salary Processed for {selectedMonth} {selectedYear}
                  </p>
                  <p className="text-xs mt-1">
                    Select a teacher on the left or click &ldquo;Pay All Unpaid&rdquo; above.
                  </p>
                </div>
              ) : (
                monthlyRecords.map((rec, i) => {
                  const t = teachers.find((tx) => tx.id === rec.teacherId);
                  const code = formatTeacherCode(
                    t?.permanentTeacherId ||
                      t?.teacherId ||
                      t?.employeeId ||
                      rec.teacherCode,
                    i + 1
                  );
                  const name =
                    t?.fullName || t?.name || rec.teacherName || 'Teacher';

                  return (
                    <div
                      key={rec.id}
                      className="p-4 hover:bg-slate-50/70 transition-colors flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] font-semibold text-blue-700">
                            {code}
                          </span>
                          <span className="text-slate-300">·</span>
                          <p className="font-semibold text-slate-900 text-xs truncate">
                            {name}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 text-[11px] text-slate-500 mt-0.5 tabular-nums">
                          <span className="font-mono font-bold text-slate-900">
                            NRs. {Number(rec.netPay || 0).toLocaleString()}
                          </span>
                          <span>·</span>
                          <button
                            type="button"
                            onClick={() =>
                              handleToggleStatus(rec.id, rec.status || 'Paid')
                            }
                            className={`font-semibold cursor-pointer hover:underline ${
                              rec.status === 'Unpaid'
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                            }`}
                            title="Click to toggle Paid/Unpaid status"
                          >
                            {rec.status || 'Paid'}
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setActiveSlip(rec)}
                          className="px-2.5 py-1.5 bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 rounded-md text-xs font-semibold flex items-center gap-1 transition-colors cursor-pointer"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          <span>Payslip</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteRecord(rec.id)}
                          className="p-1.5 text-slate-400 hover:text-rose-600 rounded-md transition-colors cursor-pointer"
                          title="Delete voucher"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Official Payslip Print & PDF Modal */}
      {activeSlip && (
        <SalarySlipModal
          slip={activeSlip}
          teacher={teachers.find((t) => t.id === activeSlip.teacherId)}
          onClose={() => setActiveSlip(null)}
        />
      )}
    </div>
  );
}
