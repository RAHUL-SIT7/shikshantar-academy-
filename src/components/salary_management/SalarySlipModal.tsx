import React, { useRef, useState } from 'react';
import { FileText, FileDown, Printer, X, Check, Wallet } from 'lucide-react';
import { toPng } from 'html-to-image';
import jsPDF from 'jspdf';

const logoImage = '/logo.png';

export interface SalarySlipModalProps {
  slip: any | null;
  teacher?: any | null;
  onClose: () => void;
}

export default function SalarySlipModal({ slip, teacher, onClose }: SalarySlipModalProps) {
  const slipRef = useRef<HTMLDivElement>(null);
  const [downloading, setDownloading] = useState(false);

  if (!slip) return null;

  const teacherName =
    teacher?.fullName ||
    teacher?.name ||
    slip.teacherName ||
    'Faculty Member';
  const teacherCode = String(
    teacher?.permanentTeacherId ||
    teacher?.teacherId ||
    teacher?.employeeId ||
    slip.teacherCode ||
    'TCH000001'
  ).replace(/^(TCH)[-_]+/i, 'TCH').toUpperCase();
  const designation =
    teacher?.designation ||
    (teacher?.primaryClassTeacher ? `Class Teacher (Class ${teacher.primaryClassTeacher})` : '') ||
    slip.designation ||
    'Faculty / Teacher';
  const subjectsLabel = Array.isArray(teacher?.assignedSubjects) && teacher.assignedSubjects.length > 0
    ? teacher.assignedSubjects.join(', ')
    : (teacher?.mainSubject || '');

  const struct = slip.structureSnapshot || {};
  const basicPay = Number(struct.basicPay || 0);
  const dearness = Number(struct.dearness || 0);
  const transport = Number(struct.transport || 0);
  const houseRent = Number(struct.houseRent || 0);
  const other = Number(struct.other || 0);
  const incentiveUnits = Number(struct.incentiveUnits || 0);
  const unitRate = Number(struct.unitRate || 1500);
  const incentiveAmount = incentiveUnits * unitRate;
  const bonusAmount = Number(slip.bonus || 0);

  const grossPay = Number(
    slip.grossPay ??
      basicPay + dearness + transport + houseRent + other + incentiveAmount + bonusAmount
  );
  const tax = Number(slip.tax || 0);
  const absentDeduction = Number(slip.absentDeduction || 0);
  const loanRecovery = Number(slip.loanRecovery || 0);
  const pfDeduction = Number(slip.pfDeduction || 0);
  const totalDeductions = Number(
    slip.totalDeductions ?? tax + absentDeduction + loanRecovery + pfDeduction
  );
  const netPay = Number(slip.netPay ?? Math.max(0, grossPay - totalDeductions));

  const handleDownloadPdf = async () => {
    if (!slipRef.current || downloading) return;
    setDownloading(true);
    try {
      const el = slipRef.current;
      const w = el.offsetWidth;
      const h = el.scrollHeight;
      const dataUrl = await toPng(el, { pixelRatio: 2, backgroundColor: '#ffffff' });
      const pdfWidth = 210;
      const pdfHeight = (h * pdfWidth) / w;
      const pdf = new jsPDF('p', 'mm', [pdfWidth, Math.max(pdfHeight, 150)]);
      pdf.addImage(dataUrl, 'PNG', 0, 0, pdfWidth, pdfHeight);
      pdf.save(`Salary_Slip_${teacherCode}_${slip.month}_${slip.year}.pdf`);
    } catch (e) {
      console.error('Failed to download salary slip PDF:', e);
    } finally {
      setDownloading(false);
    }
  };

  const handlePrint = () => {
    if (!slipRef.current) return;
    const printContents = slipRef.current.innerHTML;
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow?.document;
    if (!doc) return;
    doc.open();
    doc.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <title>Salary Slip - ${teacherName} (${slip.month} ${slip.year})</title>
          <link href="https://cdn.jsdelivr.net/npm/tailwindcss@2.2.19/dist/tailwind.min.css" rel="stylesheet">
          <style>
            body { font-family: system-ui, -apple-system, sans-serif; padding: 24px; color: #0f172a; }
            @media print { body { padding: 0; } }
          </style>
        </head>
        <body>
          <div style="max-width: 680px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; padding: 32px;">
            ${printContents}
          </div>
        </body>
      </html>
    `);
    doc.close();
    setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
      setTimeout(() => {
        document.body.removeChild(iframe);
      }, 1000);
    }, 350);
  };

  return (
    <div className="fixed inset-0 z-[120] bg-black/75 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-200">
      <div className="bg-white w-full max-w-2xl rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[92vh]">
        {/* Top Modal Bar */}
        <div className="flex justify-between items-center px-5 py-4 bg-slate-900 text-white border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <FileText className="w-5 h-5 text-emerald-400" />
            <div>
              <p className="font-black text-xs uppercase tracking-wider">Official Faculty Salary Payslip</p>
              <p className="text-[11px] text-slate-400">
                {teacherName} ({teacherCode}) • {slip.month} {slip.year} B.S.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Printable Body */}
        <div className="flex-1 overflow-auto bg-slate-100 p-4 sm:p-6 custom-scrollbar">
          <div
            ref={slipRef}
            className="bg-white mx-auto shadow-xs relative overflow-hidden p-6 sm:p-8 max-w-[640px] rounded-xl border border-slate-200"
          >
            {/* Watermark */}
            <div className="absolute inset-0 pointer-events-none opacity-[0.04] flex items-center justify-center select-none">
              <img src={logoImage} alt="Watermark" className="w-[280px] h-[280px] object-contain" />
            </div>

            {/* Header */}
            <div className="text-center mb-6 border-b-2 border-slate-800 pb-5 relative z-10">
              <img src={logoImage} alt="Shikshantar Academy" className="w-14 h-14 object-contain mx-auto mb-2" />
              <h2 className="font-black text-xl sm:text-2xl text-slate-900 uppercase tracking-wider">
                Shikshantar Academy
              </h2>
              <p className="text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                Karjanha Municipality, Bastipur-05, Siraha, Nepal
              </p>
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                <span className="bg-slate-900 text-white px-3.5 py-1 rounded-full text-[10px] font-black uppercase tracking-widest">
                  Official Monthly Salary Slip
                </span>
                <span
                  className={`px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-widest flex items-center gap-1 ${
                    slip.status === 'Unpaid'
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-emerald-100 text-emerald-800'
                  }`}
                >
                  <Check className="w-3 h-3" /> {slip.status === 'Unpaid' ? 'Pending Disbursal' : 'Paid & Settled'}
                </span>
              </div>
            </div>

            {/* Faculty & Voucher Metadata */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs mb-5 pb-5 border-b border-slate-200 relative z-10">
              <div className="space-y-1">
                <span className="text-[10px] font-black text-slate-400 uppercase tracking-wider block">
                  Faculty Information
                </span>
                <p className="font-black text-slate-900 text-sm">{teacherName}</p>
                <p className="text-slate-600 font-bold">
                  Permanent User ID: <span className="font-mono text-blue-700">{teacherCode}</span>
                </p>
                <p className="text-slate-600 font-semibold">Designation: {designation}</p>
                {subjectsLabel && (
                  <p className="text-slate-500 font-medium text-[11px]">Subjects: {subjectsLabel}</p>
                )}
              </div>
              <div className="sm:text-right space-y-1">
                <span className="text-[10px] font-black text-slate-400 uppercase tracking-wider block">
                  Payroll Particulars
                </span>
                <p className="font-black text-slate-900 text-sm">
                  {slip.month} {slip.year} B.S.
                </p>
                <p className="text-slate-600 font-semibold">Disbursed Date: {slip.date || '-'}</p>
                <p className="text-slate-600 font-semibold">
                  Voucher / Ref: <span className="font-mono">{slip.referenceNo || `SAL-${slip.year}-${String(slip.id || '').slice(-4).toUpperCase()}`}</span>
                </p>
                {slip.workingDays && (
                  <p className="text-slate-500 font-semibold text-[11px]">Attendance: {slip.workingDays} Days</p>
                )}
              </div>
            </div>

            {/* Payment Method Bar */}
            <div className="bg-slate-50 px-3.5 py-2.5 rounded-lg border border-slate-200 mb-5 flex flex-wrap justify-between items-center gap-2 text-xs text-slate-700 font-bold relative z-10">
              <div className="flex items-center gap-2">
                <Wallet className="w-4 h-4 text-blue-600" />
                <span>Payment Mode: {slip.paymentMethod || struct.bankName || 'Cash / Bank Disbursal'}</span>
              </div>
              {struct.bankAccountNo && (
                <span className="font-mono text-[11px] text-slate-600">A/C: {struct.bankAccountNo}</span>
              )}
            </div>

            {/* Earnings & Deductions Columns */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 mb-6 relative z-10">
              <div className="bg-slate-50/60 p-3.5 rounded-xl border border-slate-200/80">
                <h3 className="text-[10px] font-black uppercase tracking-wider text-blue-900 mb-2.5 pb-1.5 border-b border-slate-200 flex justify-between">
                  <span>Earnings Breakdown</span>
                  <span>Amount (NRs.)</span>
                </h3>
                <div className="space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-600 font-semibold">Basic Pay</span>
                    <span className="font-mono font-bold text-slate-900">{basicPay.toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600 font-semibold">Dearness Allowance</span>
                    <span className="font-mono font-bold text-slate-900">{dearness.toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600 font-semibold">Transport Allowance</span>
                    <span className="font-mono font-bold text-slate-900">{transport.toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600 font-semibold">House Rent Allowance</span>
                    <span className="font-mono font-bold text-slate-900">{houseRent.toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600 font-semibold">Other Allowance</span>
                    <span className="font-mono font-bold text-slate-900">{other.toLocaleString()}</span>
                  </div>
                  {incentiveUnits > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-600 font-semibold">
                        Grade Incentive ({incentiveUnits} × {unitRate.toLocaleString()})
                      </span>
                      <span className="font-mono font-bold text-slate-900">{incentiveAmount.toLocaleString()}</span>
                    </div>
                  )}
                  {bonusAmount > 0 && (
                    <div className="flex justify-between text-emerald-700">
                      <span className="font-bold">Festival / Extra Bonus</span>
                      <span className="font-mono font-black">{bonusAmount.toLocaleString()}</span>
                    </div>
                  )}
                </div>
              </div>

              <div className="bg-rose-50/30 p-3.5 rounded-xl border border-rose-200/60">
                <h3 className="text-[10px] font-black uppercase tracking-wider text-rose-700 mb-2.5 pb-1.5 border-b border-rose-200 flex justify-between">
                  <span>Deductions</span>
                  <span>Amount (NRs.)</span>
                </h3>
                <div className="space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-600 font-semibold">Social Security Tax (1%)</span>
                    <span className="font-mono font-bold text-slate-900">{tax.toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600 font-semibold">
                      Absentee Deduction {slip.absentDays ? `(${slip.absentDays}d)` : ''}
                    </span>
                    <span className="font-mono font-bold text-slate-900">{absentDeduction.toLocaleString()}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600 font-semibold">Advance / Loan Recovery</span>
                    <span className="font-mono font-bold text-slate-900">{loanRecovery.toLocaleString()}</span>
                  </div>
                  {pfDeduction > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-600 font-semibold">PF / CIT Deduction</span>
                      <span className="font-mono font-bold text-slate-900">{pfDeduction.toLocaleString()}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Totals Box */}
            <div className="border-y-2 border-slate-800 py-4 my-4 relative z-10 space-y-2">
              <div className="flex justify-between text-xs font-bold text-slate-600">
                <span>Gross Earnings: NRs. {grossPay.toLocaleString()}</span>
                <span>Total Deductions: NRs. {totalDeductions.toLocaleString()}</span>
              </div>
              <div className="flex justify-between items-center pt-2 border-t border-slate-200">
                <span className="text-xs font-black uppercase tracking-wider text-slate-900">
                  Net Disbursed Take-Home Salary
                </span>
                <span className="text-xl sm:text-2xl font-mono font-black text-emerald-700">
                  NRs. {netPay.toLocaleString()}
                </span>
              </div>
              {slip.remarks && (
                <p className="text-[11px] text-slate-500 italic pt-1">Remarks: {slip.remarks}</p>
              )}
            </div>

            {/* Signatures */}
            <div className="mt-12 pt-4 flex justify-between text-[10px] font-black text-slate-600 uppercase tracking-wider relative z-10">
              <div className="text-center w-40">
                <div className="h-8 flex items-center justify-center mb-1">
                  <span className="text-emerald-700 border border-emerald-600/40 font-black uppercase border-dashed px-2 py-0.5 text-[8px] bg-emerald-50">
                    Verified Payroll
                  </span>
                </div>
                <div className="border-t border-slate-400 pt-1.5">Authorized Admin / Bursar</div>
              </div>
              <div className="text-center w-40">
                <div className="h-8 flex items-center justify-center mb-1">
                  <span className="font-serif text-slate-800 font-bold italic text-xs">
                    {slip.processedBy || 'School Administration'}
                  </span>
                </div>
                <div className="border-t border-slate-400 pt-1.5">Principal Signoff</div>
              </div>
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="p-4 bg-white border-t border-slate-200 flex flex-wrap items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 border border-slate-200 rounded-xl font-bold text-slate-600 text-xs hover:bg-slate-50 cursor-pointer"
          >
            Close
          </button>
          <button
            type="button"
            onClick={handlePrint}
            className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl font-bold text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>Print Payslip</span>
          </button>
          <button
            type="button"
            disabled={downloading}
            onClick={handleDownloadPdf}
            className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-black text-xs shadow-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <FileDown className="w-4 h-4" />
            <span>{downloading ? 'Generating PDF...' : 'Download PDF Payslip'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
