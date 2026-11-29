import React, { useState, useMemo } from 'react';
import { db } from '../../firebase';
import { doc, setDoc } from 'firebase/firestore';
import {
  Search,
  CheckCircle2,
  AlertCircle,
  UserCheck,
  Wallet,
  Building2,
  Sparkles,
  Save,
  Award,
  ArrowRight,
} from 'lucide-react';

export interface SalaryStructuresTabProps {
  teachers: any[];
  structures: any[];
  onNotify?: (type: 'success' | 'error', message: string) => void;
  onProceedToPayroll?: () => void;
}

function formatTeacherCode(raw?: string | null, fallbackIndex: number = 1): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return `TCH${String(fallbackIndex).padStart(6, '0')}`;
  return trimmed.replace(/^(TCH)[-_]+/i, 'TCH').toUpperCase();
}

export default function SalaryStructuresTab({
  teachers,
  structures,
  onNotify,
  onProceedToPayroll,
}: SalaryStructuresTabProps) {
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

  const [selectedTeacherId, setSelectedTeacherId] = useState<string>(
    activeTeachers[0]?.id || ''
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<'ALL' | 'CONFIGURED' | 'UNSET'>('ALL');

  const [basicPay, setBasicPay] = useState('');
  const [dearness, setDearness] = useState('');
  const [transport, setTransport] = useState('');
  const [houseRent, setHouseRent] = useState('');
  const [other, setOther] = useState('');
  const [incentiveUnits, setIncentiveUnits] = useState('');
  const [unitRate, setUnitRate] = useState('1500');
  const [bankName, setBankName] = useState('');
  const [bankAccountNo, setBankAccountNo] = useState('');

  const [saving, setSaving] = useState(false);
  const [bulkApplying, setBulkApplying] = useState(false);
  const [localBanner, setLocalBanner] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const notify = (type: 'success' | 'error', text: string) => {
    setLocalBanner({ type, text });
    if (onNotify) onNotify(type, text);
    setTimeout(() => {
      setLocalBanner((prev) => (prev?.text === text ? null : prev));
    }, 4000);
  };

  const loadTeacherIntoForm = (tid: string) => {
    setSelectedTeacherId(tid);
    const st = structures.find((s) => s.id === tid);
    if (st) {
      setBasicPay(String(st.basicPay ?? ''));
      setDearness(String(st.dearness ?? ''));
      setTransport(String(st.transport ?? ''));
      setHouseRent(String(st.houseRent ?? ''));
      setOther(String(st.other ?? ''));
      setIncentiveUnits(String(st.incentiveUnits ?? '0'));
      setUnitRate(String(st.unitRate ?? '1500'));
      setBankName(String(st.bankName ?? ''));
      setBankAccountNo(String(st.bankAccountNo ?? ''));
    } else {
      setBasicPay('22000');
      setDearness('2000');
      setTransport('1500');
      setHouseRent('3000');
      setOther('1000');
      setIncentiveUnits('0');
      setUnitRate('1500');
      setBankName('');
      setBankAccountNo('');
    }
  };

  React.useEffect(() => {
    if (!selectedTeacherId && activeTeachers.length > 0) {
      loadTeacherIntoForm(activeTeachers[0].id);
    } else if (selectedTeacherId) {
      const st = structures.find((s) => s.id === selectedTeacherId);
      if (st && basicPay === '') {
        loadTeacherIntoForm(selectedTeacherId);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTeachers.length, structures.length]);

  const computeGross = (st: any) => {
    if (!st) return 0;
    return (
      Number(st.basicPay || 0) +
      Number(st.dearness || 0) +
      Number(st.transport || 0) +
      Number(st.houseRent || 0) +
      Number(st.other || 0) +
      Number(st.incentiveUnits || 0) * Number(st.unitRate || 1500)
    );
  };

  const previewGross =
    Math.max(0, Number(basicPay || 0)) +
    Math.max(0, Number(dearness || 0)) +
    Math.max(0, Number(transport || 0)) +
    Math.max(0, Number(houseRent || 0)) +
    Math.max(0, Number(other || 0)) +
    Math.max(0, Number(incentiveUnits || 0)) * Math.max(0, Number(unitRate || 1500));
  const previewTax = Math.round(previewGross * 0.01);
  const previewNet = Math.max(0, previewGross - previewTax);

  const applyScalePreset = (preset: 'PRIMARY' | 'LOWER_SEC' | 'SECONDARY') => {
    if (preset === 'PRIMARY') {
      setBasicPay('20000');
      setDearness('2000');
      setTransport('1500');
      setHouseRent('2500');
      setOther('1000');
      setUnitRate('1200');
    } else if (preset === 'LOWER_SEC') {
      setBasicPay('26000');
      setDearness('2500');
      setTransport('2000');
      setHouseRent('3500');
      setOther('1500');
      setUnitRate('1500');
    } else {
      setBasicPay('34000');
      setDearness('3000');
      setTransport('2500');
      setHouseRent('4500');
      setOther('2000');
      setUnitRate('2000');
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTeacherId) {
      notify('error', 'Please select a teacher from the left list first.');
      return;
    }
    setSaving(true);

    const selectedObj = activeTeachers.find((t) => t.id === selectedTeacherId);
    const dataToSave = {
      teacherId: selectedTeacherId,
      teacherName: selectedObj?.fullName || selectedObj?.name || 'Teacher',
      teacherCode: formatTeacherCode(
        selectedObj?.permanentTeacherId ||
          selectedObj?.teacherId ||
          selectedObj?.employeeId
      ),
      basicPay: Math.max(0, Number(basicPay || 0)),
      dearness: Math.max(0, Number(dearness || 0)),
      transport: Math.max(0, Number(transport || 0)),
      houseRent: Math.max(0, Number(houseRent || 0)),
      other: Math.max(0, Number(other || 0)),
      incentiveUnits: Math.max(0, Number(incentiveUnits || 0)),
      unitRate: Math.max(0, Number(unitRate || 1500)),
      bankName: bankName.trim(),
      bankAccountNo: bankAccountNo.trim(),
      updatedAt: new Date().toISOString(),
    };

    try {
      const localStructures = JSON.parse(
        localStorage.getItem('local_salary_structures') || '{}'
      );
      localStructures[selectedTeacherId] = { id: selectedTeacherId, ...dataToSave };
      localStorage.setItem('local_salary_structures', JSON.stringify(localStructures));
    } catch (e) {
      console.error('Local storage sync error:', e);
    }

    try {
      await setDoc(doc(db, 'salary_structures', selectedTeacherId), dataToSave);
      notify(
        'success',
        `Basic salary structure saved for ${dataToSave.teacherName} (${dataToSave.teacherCode}).`
      );
    } catch (error: any) {
      console.error('Error saving salary structure:', error);
      notify('error', `Failed to save structure: ${error.message || 'Permission error'}`);
    } finally {
      setSaving(false);
    }
  };

  const handleBulkConfigureUnset = async () => {
    const unsetTeachers = activeTeachers.filter(
      (t) => !structures.some((s) => s.id === t.id && Number(s.basicPay || 0) > 0)
    );
    if (unsetTeachers.length === 0) {
      notify('success', 'All active teachers already have configured salary structures.');
      return;
    }

    setBulkApplying(true);
    try {
      const localStructures = JSON.parse(
        localStorage.getItem('local_salary_structures') || '{}'
      );

      for (let i = 0; i < unsetTeachers.length; i++) {
        const t = unsetTeachers[i];
        const defaultData = {
          teacherId: t.id,
          teacherName: t.fullName || t.name || 'Teacher',
          teacherCode: formatTeacherCode(
            t.permanentTeacherId || t.teacherId || t.employeeId,
            i + 1
          ),
          basicPay: 22000,
          dearness: 2000,
          transport: 1500,
          houseRent: 3000,
          other: 1000,
          incentiveUnits: 0,
          unitRate: 1500,
          bankName: '',
          bankAccountNo: '',
          updatedAt: new Date().toISOString(),
        };
        localStructures[t.id] = { id: t.id, ...defaultData };
        await setDoc(doc(db, 'salary_structures', t.id), defaultData);
      }

      localStorage.setItem('local_salary_structures', JSON.stringify(localStructures));
      notify(
        'success',
        `Standard salary scale assigned to ${unsetTeachers.length} unconfigured teacher(s).`
      );
    } catch (err: any) {
      notify('error', `Failed to bulk configure: ${err.message}`);
    } finally {
      setBulkApplying(false);
    }
  };

  const filteredTeachers = useMemo(() => {
    return activeTeachers.filter((t, idx) => {
      const st = structures.find((s) => s.id === t.id);
      const isConfigured = Boolean(st && Number(st.basicPay || 0) > 0);
      if (filterMode === 'CONFIGURED' && !isConfigured) return false;
      if (filterMode === 'UNSET' && isConfigured) return false;

      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      const name = String(t.fullName || t.name || '').toLowerCase();
      const code = formatTeacherCode(
        t.permanentTeacherId || t.teacherId || t.employeeId,
        idx + 1
      ).toLowerCase();
      const subjects = Array.isArray(t.assignedSubjects)
        ? t.assignedSubjects.join(' ').toLowerCase()
        : String(t.mainSubject || '').toLowerCase();
      return name.includes(q) || code.includes(q) || subjects.includes(q);
    });
  }, [activeTeachers, structures, filterMode, searchQuery]);

  const selectedTeacherObj = activeTeachers.find((t) => t.id === selectedTeacherId);
  const unsetCount = activeTeachers.filter(
    (t) => !structures.some((s) => s.id === t.id && Number(s.basicPay || 0) > 0)
  ).length;
  const configuredCount = activeTeachers.length - unsetCount;

  return (
    <div className="space-y-4">
      {/* Step 1 Intro Banner */}
      <div className="bg-white border border-slate-200 rounded-xl px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-slate-900">
            Step 1: Basic Salary & Allowance Setup
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Set each teacher&apos;s monthly Basic Pay, allowances, and bank account once. Monthly payroll will automatically calculate from this setup.
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <span className="text-xs font-semibold text-slate-600 tabular-nums">
            Configured: <strong className="text-slate-900">{configuredCount}/{activeTeachers.length}</strong>
          </span>
          {onProceedToPayroll && (
            <button
              type="button"
              onClick={onProceedToPayroll}
              className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <span>Next: Monthly Payroll</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT COLUMN: Teacher Directory */}
        <div className="lg:col-span-4 bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="p-4 border-b border-slate-200 space-y-3">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search teacher name or TCH000001..."
                className="w-full pl-8 pr-3 py-2 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="flex bg-slate-100 p-1 rounded-lg text-xs font-semibold">
              {(['ALL', 'CONFIGURED', 'UNSET'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setFilterMode(m)}
                  className={`flex-1 py-1.5 px-2 rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                    filterMode === m
                      ? 'bg-white text-slate-900 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {m === 'ALL'
                    ? `All (${activeTeachers.length})`
                    : m === 'CONFIGURED'
                    ? `Configured (${configuredCount})`
                    : `Unset (${unsetCount})`}
                </button>
              ))}
            </div>

            {unsetCount > 0 && (
              <button
                type="button"
                disabled={bulkApplying}
                onClick={handleBulkConfigureUnset}
                className="w-full py-2 px-3 bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-900 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-600" />
                <span>
                  {bulkApplying
                    ? 'Applying Default Scale...'
                    : `Auto-Setup ${unsetCount} Unconfigured Teacher(s)`}
                </span>
              </button>
            )}
          </div>

          <div className="divide-y divide-slate-100 max-h-[540px] overflow-y-auto">
            {filteredTeachers.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                No matching teachers found.
              </div>
            ) : (
              filteredTeachers.map((t, index) => {
                const st = structures.find((s) => s.id === t.id);
                const gross = computeGross(st);
                const isConfigured = Boolean(st && gross > 0);
                const isSelected = selectedTeacherId === t.id;
                const code = formatTeacherCode(
                  t.permanentTeacherId || t.teacherId || t.employeeId,
                  index + 1
                );
                const roleInfo = t.primaryClassTeacher
                  ? `Class Teacher (Class ${t.primaryClassTeacher})`
                  : Array.isArray(t.assignedSubjects) && t.assignedSubjects.length > 0
                  ? t.assignedSubjects.slice(0, 2).join(', ')
                  : t.mainSubject || 'Faculty';

                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => loadTeacherIntoForm(t.id)}
                    className={`w-full text-left px-4 py-3 transition-colors flex items-center justify-between gap-3 cursor-pointer ${
                      isSelected ? 'bg-blue-50/80' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11px] font-semibold text-blue-700">
                          {code}
                        </span>
                        <span className="text-slate-300">·</span>
                        <p className="font-semibold text-slate-900 text-xs truncate">
                          {t.fullName || t.name}
                        </p>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                        {roleInfo}
                      </p>
                    </div>

                    <div className="text-right shrink-0">
                      {isConfigured ? (
                        <div>
                          <p className="font-mono font-bold text-xs text-slate-900 tabular-nums">
                            NRs. {gross.toLocaleString()}
                          </p>
                          <span className="text-[11px] font-medium text-emerald-700">
                            Configured
                          </span>
                        </div>
                      ) : (
                        <span className="text-[11px] font-semibold text-amber-700">
                          Not Set
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* RIGHT COLUMN: Simple & Clean Salary Structure Form */}
        <div className="lg:col-span-8 bg-white rounded-xl border border-slate-200 overflow-hidden">
          {!selectedTeacherObj ? (
            <div className="p-12 text-center text-slate-400">
              <UserCheck className="w-9 h-9 mx-auto mb-2 text-slate-300" />
              <p className="font-semibold text-sm text-slate-700">
                Select a Teacher to Configure Basic Salary
              </p>
              <p className="text-xs mt-1">
                Choose any teacher from the directory on the left to view or edit their monthly salary setup.
              </p>
            </div>
          ) : (
            <form onSubmit={handleSave}>
              {/* Clean Teacher Header */}
              <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 text-xs text-slate-500">
                    <span className="font-mono font-bold text-blue-700">
                      {formatTeacherCode(
                        selectedTeacherObj.permanentTeacherId ||
                          selectedTeacherObj.teacherId ||
                          selectedTeacherObj.employeeId
                      )}
                    </span>
                    <span>·</span>
                    <span>{selectedTeacherObj.email || 'Active Teacher'}</span>
                  </div>
                  <h3 className="text-base font-bold text-slate-900 mt-0.5">
                    {selectedTeacherObj.fullName || selectedTeacherObj.name}
                  </h3>
                </div>

                {/* Quick Scale Presets */}
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-[11px] font-medium text-slate-500 mr-1">
                    Quick Preset:
                  </span>
                  <button
                    type="button"
                    onClick={() => applyScalePreset('PRIMARY')}
                    className="px-2.5 py-1 rounded-md bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 border border-slate-200 cursor-pointer"
                  >
                    Primary
                  </button>
                  <button
                    type="button"
                    onClick={() => applyScalePreset('LOWER_SEC')}
                    className="px-2.5 py-1 rounded-md bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 border border-slate-200 cursor-pointer"
                  >
                    Lower Sec
                  </button>
                  <button
                    type="button"
                    onClick={() => applyScalePreset('SECONDARY')}
                    className="px-2.5 py-1 rounded-md bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 border border-slate-200 cursor-pointer"
                  >
                    Secondary
                  </button>
                </div>
              </div>

              <div className="p-6 space-y-6">
                {localBanner && (
                  <div
                    className={`p-3 rounded-lg text-xs font-semibold flex items-center gap-2 border ${
                      localBanner.type === 'error'
                        ? 'bg-rose-50 text-rose-700 border-rose-200'
                        : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    }`}
                  >
                    {localBanner.type === 'error' ? (
                      <AlertCircle className="w-4 h-4 shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                    )}
                    <span>{localBanner.text}</span>
                  </div>
                )}

                {/* Section 1: Basic Pay & Allowances */}
                <div>
                  <h4 className="text-xs font-bold text-slate-800 mb-3 flex items-center gap-1.5">
                    <Wallet className="w-3.5 h-3.5 text-blue-600" />
                    <span>1. Basic Pay & Monthly Allowances (NRs.)</span>
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="text-xs font-medium text-slate-600 block mb-1">
                        Basic Pay (NRs.) *
                      </label>
                      <input
                        type="number"
                        min="0"
                        required
                        value={basicPay}
                        onChange={(e) => setBasicPay(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono font-semibold text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-medium text-slate-600 block mb-1">
                        Dearness Allowance
                      </label>
                      <input
                        type="number"
                        min="0"
                        value={dearness}
                        onChange={(e) => setDearness(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono font-semibold text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-medium text-slate-600 block mb-1">
                        Transport Allowance
                      </label>
                      <input
                        type="number"
                        min="0"
                        value={transport}
                        onChange={(e) => setTransport(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono font-semibold text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-medium text-slate-600 block mb-1">
                        House Rent Allowance
                      </label>
                      <input
                        type="number"
                        min="0"
                        value={houseRent}
                        onChange={(e) => setHouseRent(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono font-semibold text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-medium text-slate-600 block mb-1">
                        Other / Medical Allowance
                      </label>
                      <input
                        type="number"
                        min="0"
                        value={other}
                        onChange={(e) => setOther(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono font-semibold text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 tabular-nums"
                      />
                    </div>
                  </div>
                </div>

                {/* Section 2: Grade / Incentive Units */}
                <div className="pt-4 border-t border-slate-100">
                  <h4 className="text-xs font-bold text-slate-800 mb-3 flex items-center gap-1.5">
                    <Award className="w-3.5 h-3.5 text-emerald-600" />
                    <span>2. Grade Steps / Performance Units</span>
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
                    <div>
                      <label className="text-xs font-medium text-slate-600 block mb-1">
                        Number of Grade Units
                      </label>
                      <input
                        type="number"
                        min="0"
                        value={incentiveUnits}
                        onChange={(e) => setIncentiveUnits(e.target.value)}
                        placeholder="0"
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono font-semibold text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-medium text-slate-600 block mb-1">
                        Rate Per Unit (NRs.)
                      </label>
                      <input
                        type="number"
                        min="0"
                        value={unitRate}
                        onChange={(e) => setUnitRate(e.target.value)}
                        placeholder="1500"
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono font-semibold text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600 tabular-nums"
                      />
                    </div>
                    <div className="bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2">
                      <span className="text-[11px] font-medium text-slate-500 block">
                        Grade Unit Addition
                      </span>
                      <span className="font-mono font-bold text-sm text-emerald-700 tabular-nums">
                        + NRs.{' '}
                        {(
                          Math.max(0, Number(incentiveUnits || 0)) *
                          Math.max(0, Number(unitRate || 1500))
                        ).toLocaleString()}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Section 3: Bank Account Details */}
                <div className="pt-4 border-t border-slate-100">
                  <h4 className="text-xs font-bold text-slate-800 mb-3 flex items-center gap-1.5">
                    <Building2 className="w-3.5 h-3.5 text-slate-600" />
                    <span>3. Bank Account Details (Optional)</span>
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="text-xs font-medium text-slate-600 block mb-1">
                        Bank Name
                      </label>
                      <input
                        type="text"
                        value={bankName}
                        onChange={(e) => setBankName(e.target.value)}
                        placeholder="e.g., Nabil Bank / Rastriya Banijya Bank"
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-medium text-slate-600 block mb-1">
                        Account Number
                      </label>
                      <input
                        type="text"
                        value={bankAccountNo}
                        onChange={(e) => setBankAccountNo(e.target.value)}
                        placeholder="e.g., 0210017502918"
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 font-mono text-xs font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                  </div>
                </div>

                {/* Clean Summary & Save Row */}
                <div className="bg-slate-50 rounded-xl p-4 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex flex-wrap items-center gap-6">
                    <div>
                      <span className="text-[11px] font-medium text-slate-500 block">
                        Monthly Gross Salary
                      </span>
                      <span className="font-mono font-bold text-base text-slate-900 tabular-nums">
                        NRs. {previewGross.toLocaleString()}
                      </span>
                    </div>
                    <div>
                      <span className="text-[11px] font-medium text-slate-500 block">
                        1% Social Security Tax
                      </span>
                      <span className="font-mono font-semibold text-sm text-rose-600 tabular-nums">
                        - NRs. {previewTax.toLocaleString()}
                      </span>
                    </div>
                    <div>
                      <span className="text-[11px] font-semibold text-emerald-700 block">
                        Standard Net Salary
                      </span>
                      <span className="font-mono font-bold text-base text-emerald-700 tabular-nums">
                        NRs. {previewNet.toLocaleString()}
                      </span>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={saving}
                    className="bg-blue-600 hover:bg-blue-700 text-white py-2.5 px-5 rounded-lg font-semibold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    <Save className="w-4 h-4" />
                    <span>{saving ? 'Saving...' : 'Save Salary Setup'}</span>
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
