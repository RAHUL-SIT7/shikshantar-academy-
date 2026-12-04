import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { ShieldAlert, KeyRound, X, Loader2, AlertTriangle } from 'lucide-react';
import { createFeeApprovalRequest, approveFeeApprovalRequest, consumeFeeApprovalToken } from '../../lib/feePolicyEngine';

interface AuthorizedOverrideModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (reason: string, overridePasscode: string) => void;
  studentCount: number;
  monthsText: string;
}

export default function AuthorizedOverrideModal({
  isOpen,
  onClose,
  onConfirm,
  studentCount,
  monthsText
}: AuthorizedOverrideModalProps) {
  const [reason, setReason] = useState('');
  const [passcode, setPasscode] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (reason.trim().length < 5) {
      setError('Please provide a mandatory justification reason (at least 5 characters).');
      return;
    }
    if (!confirmed) {
      setError('Please check the confirmation box acknowledging this action is audited.');
      return;
    }
    setError('');
    setSubmitting(true);

    try {
      const reqRes = await createFeeApprovalRequest({
        operationType: 'BACKDATED_MUTATION',
        targetId: `OVERRIDE_${studentCount}_${monthsText.slice(0, 40)}`,
        amount: 0,
        reason: reason.trim(),
        extra: { studentCount, monthsText }
      });

      if (!reqRes.success || !reqRes.request?.id) {
        setError(reqRes.error || 'Could not create Primary Admin approval request.');
        return;
      }

      const appRes = await approveFeeApprovalRequest({
        requestId: reqRes.request.id,
        approvalPin: passcode.trim() || undefined,
        approveViaPrimarySession: !passcode.trim(),
        note: reason.trim()
      });

      if (!appRes.success || !appRes.approvalToken) {
        setError(appRes.error || 'Primary Admin approval required. Enter the configured Primary Admin Approval PIN or sign in as Primary Admin.');
        return;
      }

      const consRes = await consumeFeeApprovalToken({
        requestId: reqRes.request.id,
        approvalToken: appRes.approvalToken,
        operationType: 'BACKDATED_MUTATION',
        targetId: `OVERRIDE_${studentCount}_${monthsText.slice(0, 40)}`,
        amount: 0,
        extra: { studentCount, monthsText }
      });

      if (!consRes.success) {
        setError(consRes.error || 'Approval token verification failed.');
        return;
      }

      onConfirm(reason.trim(), reqRes.request.id);
      setPasscode('');
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Server approval verification failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in">
      <div className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-amber-200 space-y-5 animate-in zoom-in-95 relative">
        <button
          type="button"
          onClick={onClose}
          className="absolute top-5 right-5 p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-xl transition cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-start gap-3">
          <div className="w-12 h-12 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-base font-black text-slate-900 uppercase tracking-wide">
              Primary Admin Billing Override
            </h3>
            <p className="text-xs text-slate-500 font-medium mt-0.5">
              Server-verified Primary Admin approval with single-use bound audit token.
            </p>
          </div>
        </div>

        <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-xs text-amber-900 space-y-2">
          <div className="flex items-center gap-2 font-bold text-amber-950">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>Target: {studentCount} student(s) for {monthsText}</span>
          </div>
          <p className="text-[11px] text-amber-800 leading-relaxed font-medium">
            Standard billing prevents duplicate generation. Use this override ONLY when generating an official supplementary fee authorized by Primary Admin.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-[10px] font-black text-slate-500 uppercase tracking-wider block">
              Mandatory Justification Reason *
            </label>
            <textarea
              required
              rows={2}
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder="e.g., Re-enrollment adjustment, board approved supplementary charge..."
              className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl outline-none focus:bg-white focus:ring-1 focus:ring-amber-500 font-medium"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-[10px] font-black text-slate-500 uppercase tracking-wider block">
              Primary Admin Approval PIN (Leave blank if signed in as Primary Admin)
            </label>
            <div className="relative">
              <input
                type="password"
                value={passcode}
                onChange={e => setPasscode(e.target.value)}
                placeholder="Enter dedicated Primary Admin Approval PIN"
                className="w-full px-3 py-2 pl-9 text-xs bg-slate-50 border border-slate-200 rounded-xl outline-none focus:bg-white focus:ring-1 focus:ring-amber-500 font-medium"
              />
              <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            </div>
          </div>

          <label className="flex items-start gap-2.5 bg-slate-50 p-3 rounded-xl border border-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={e => setConfirmed(e.target.checked)}
              className="w-4 h-4 text-amber-600 rounded border-slate-300 mt-0.5 cursor-pointer"
            />
            <span className="text-[11px] text-slate-700 font-semibold leading-snug">
              I certify that this supplementary billing is authorized by Primary Admin and will be permanently recorded in the server audit trail.
            </span>
          </label>

          {error && (
            <p className="text-xs font-bold text-rose-600 bg-rose-50 border border-rose-200 p-2.5 rounded-xl">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-xl transition cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2.5 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white rounded-xl text-xs font-black uppercase tracking-wider transition cursor-pointer shadow-md flex items-center gap-2"
            >
              {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Verify & Authorize Override
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}
