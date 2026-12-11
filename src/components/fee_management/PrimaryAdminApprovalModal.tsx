import React, { useState, useEffect } from 'react';
import { ShieldAlert, ShieldCheck, KeyRound, Lock, X, CheckCircle2, Clock, Send } from 'lucide-react';
import { auth, db } from '../../firebase';
import { doc, getDoc } from 'firebase/firestore';
import {
  FeeApprovalOperationType,
  createFeeApprovalRequest,
  approveFeeApprovalRequest,
  getPrimaryPinStatus,
  PrimaryPinStatus
} from '../../lib/feePolicyEngine';

export interface PrimaryAdminApprovalModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  subtitle: string;
  operationType: FeeApprovalOperationType;
  studentId: string;
  studentName?: string;
  targetId: string;
  amount: number;
  extra?: Record<string, unknown>;
  summaryRows?: Array<{ label: string; value: string }>;
  defaultReason?: string;
  actionLabel?: string;
  onApproved: (result: {
    approvalRequestId: string;
    approvalToken: string;
    reason: string;
  }) => Promise<void>;
}

const PrimaryAdminApprovalModal: React.FC<PrimaryAdminApprovalModalProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  operationType,
  studentId,
  studentName,
  targetId,
  amount,
  extra,
  summaryRows = [],
  defaultReason = '',
  actionLabel = 'Verify & Execute',
  onApproved
}) => {
  const [reason, setReason] = useState(defaultReason);
  const [approvalPin, setApprovalPin] = useState('');
  const [manualRequestId, setManualRequestId] = useState('');
  const [manualToken, setManualToken] = useState('');
  const [mode, setMode] = useState<'primary_pin' | 'request_pending' | 'enter_token'>('primary_pin');
  const [isPrimaryAdmin, setIsPrimaryAdmin] = useState(false);
  const [pinStatus, setPinStatus] = useState<PrimaryPinStatus | null>(null);
  const [submittedRequestId, setSubmittedRequestId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setReason(defaultReason);
    setApprovalPin('');
    setManualRequestId('');
    setManualToken('');
    setSubmittedRequestId(null);
    setError(null);

    let active = true;
    const init = async () => {
      try {
        const uid = auth.currentUser?.uid;
        let primary = false;
        if (uid) {
          const snap = await getDoc(doc(db, 'users', uid));
          if (snap.exists()) {
            const d = snap.data() || {};
            primary = String(d.adminTier || '').toLowerCase() === 'primary';
          }
        }
        const pStatus = await getPrimaryPinStatus().catch(() => null);
        if (!active) return;
        setIsPrimaryAdmin(primary);
        setPinStatus(pStatus);
        setMode(primary ? 'primary_pin' : 'request_pending');
      } catch {
        if (active) {
          setIsPrimaryAdmin(false);
          setMode('request_pending');
        }
      }
    };
    init();
    return () => {
      active = false;
    };
  }, [isOpen, defaultReason]);

  if (!isOpen) return null;

  const handlePrimaryApproveAndExecute = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (reason.trim().length < 5) {
      setError('Please enter a clear justification (at least 5 characters).');
      return;
    }
    if (pinStatus?.configured && !approvalPin.trim()) {
      setError('Primary Admin Approval PIN is required.');
      return;
    }

    setLoading(true);
    try {
      const reqRes = await createFeeApprovalRequest({
        operationType,
        studentId,
        studentName,
        targetId,
        amount: Math.round(Number(amount || 0)),
        reason: reason.trim(),
        ...(extra ? { extra } : {})
      });
      if (!reqRes.success || !reqRes.request?.id) {
        throw new Error(reqRes.error || 'Could not create bound approval request.');
      }

      const approveRes = await approveFeeApprovalRequest({
        requestId: reqRes.request.id,
        approvalPin: approvalPin.trim() || undefined,
        approveViaPrimarySession: !pinStatus?.configured
      });
      if (!approveRes.success || !approveRes.approvalToken) {
        throw new Error(approveRes.error || 'Primary Admin verification failed.');
      }

      await onApproved({
        approvalRequestId: reqRes.request.id,
        approvalToken: approveRes.approvalToken,
        reason: reason.trim()
      });
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Authorization failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmitPendingRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (reason.trim().length < 5) {
      setError('Please enter a clear justification (at least 5 characters).');
      return;
    }
    setLoading(true);
    try {
      const reqRes = await createFeeApprovalRequest({
        operationType,
        studentId,
        studentName,
        targetId,
        amount: Math.round(Number(amount || 0)),
        reason: reason.trim(),
        ...(extra ? { extra } : {})
      });
      if (!reqRes.success || !reqRes.request?.id) {
        throw new Error(reqRes.error || 'Could not submit approval request.');
      }
      setSubmittedRequestId(reqRes.request.id);
      setManualRequestId(reqRes.request.id);
    } catch (err: any) {
      setError(err?.message || 'Failed to submit approval request.');
    } finally {
      setLoading(false);
    }
  };

  const handleExecuteWithToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!manualRequestId.trim() || !manualToken.trim()) {
      setError('Both Approval Request ID and Single-Use Approval Token are required.');
      return;
    }
    setLoading(true);
    try {
      await onApproved({
        approvalRequestId: manualRequestId.trim(),
        approvalToken: manualToken.trim(),
        reason: reason.trim() || 'Executed with Primary Admin approval token'
      });
      onClose();
    } catch (err: any) {
      setError(err?.message || 'Token verification or execution failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <div className="bg-white rounded-2xl shadow-2xl border border-gray-200 w-full max-w-lg overflow-hidden">
        <div className="bg-gradient-to-r from-[#0A3D62] to-[#124E78] text-white px-5 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-white/15 rounded-xl">
              <ShieldAlert className="w-5 h-5 text-amber-300" />
            </div>
            <div>
              <h3 className="font-black text-base tracking-tight">{title}</h3>
              <p className="text-xs text-blue-100">{subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-white/15 transition-colors"
            aria-label="Close approval modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* Bound Payload Summary */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-xs space-y-1.5">
            <div className="flex justify-between">
              <span className="text-slate-500 font-semibold">Operation</span>
              <span className="font-mono font-bold text-[#0A3D62]">{operationType}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500 font-semibold">Amount</span>
              <span className="font-mono font-black text-slate-900">NRs. {Math.round(Number(amount || 0)).toLocaleString()}</span>
            </div>
            {summaryRows.map((row, idx) => (
              <div key={idx} className="flex justify-between gap-4">
                <span className="text-slate-500 font-semibold">{row.label}</span>
                <span className="font-bold text-slate-800 text-right">{row.value}</span>
              </div>
            ))}
          </div>

          {/* Mode Tabs */}
          <div className="flex gap-1.5 bg-slate-100 p-1 rounded-xl text-xs font-bold">
            {isPrimaryAdmin && (
              <button
                type="button"
                onClick={() => { setMode('primary_pin'); setError(null); }}
                className={`flex-1 py-2 px-2 rounded-lg transition-colors flex items-center justify-center gap-1.5 ${
                  mode === 'primary_pin' ? 'bg-white text-[#0A3D62] shadow-xs' : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" /> Primary Admin PIN
              </button>
            )}
            <button
              type="button"
              onClick={() => { setMode('request_pending'); setError(null); }}
              className={`flex-1 py-2 px-2 rounded-lg transition-colors flex items-center justify-center gap-1.5 ${
                mode === 'request_pending' ? 'bg-white text-[#0A3D62] shadow-xs' : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              <Send className="w-3.5 h-3.5" /> Request Approval
            </button>
            <button
              type="button"
              onClick={() => { setMode('enter_token'); setError(null); }}
              className={`flex-1 py-2 px-2 rounded-lg transition-colors flex items-center justify-center gap-1.5 ${
                mode === 'enter_token' ? 'bg-white text-[#0A3D62] shadow-xs' : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5" /> Use Issued Token
            </button>
          </div>

          {error && (
            <div className="bg-red-50 border border-red-200 text-red-700 px-3.5 py-2.5 rounded-xl text-xs font-bold">
              {error}
            </div>
          )}

          {mode === 'primary_pin' && isPrimaryAdmin && (
            <form onSubmit={handlePrimaryApproveAndExecute} className="space-y-3.5">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Mandatory Justification / Audit Reason *
                </label>
                <textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  rows={2}
                  required
                  placeholder="Enter exact reason for this financial action..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs focus:ring-2 focus:ring-[#0A3D62] outline-none"
                />
              </div>

              {pinStatus?.configured ? (
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1 flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-[#0A3D62]" /> Primary Admin Approval PIN *
                  </label>
                  <input
                    type="password"
                    value={approvalPin}
                    onChange={(e) => setApprovalPin(e.target.value)}
                    placeholder="Enter dedicated Primary Admin Approval PIN"
                    required
                    className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm font-mono tracking-widest focus:ring-2 focus:ring-[#0A3D62] outline-none"
                  />
                </div>
              ) : (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900">
                  No Primary Admin PIN configured yet — verifying via authenticated Primary Admin session. Configure a dedicated PIN in Fee Control Center for stricter governance.
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="px-4 py-2 rounded-xl text-xs font-black bg-[#0A3D62] hover:bg-[#082d4a] text-white disabled:opacity-50"
                >
                  {loading ? 'Verifying...' : actionLabel}
                </button>
              </div>
            </form>
          )}

          {mode === 'request_pending' && (
            <form onSubmit={handleSubmitPendingRequest} className="space-y-3.5">
              {submittedRequestId ? (
                <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 space-y-2 text-xs">
                  <div className="flex items-center gap-2 text-emerald-800 font-black">
                    <CheckCircle2 className="w-4 h-4" /> Approval Request Submitted
                  </div>
                  <p className="text-emerald-900">
                    Request ID: <span className="font-mono font-black">{submittedRequestId}</span>
                  </p>
                  <p className="text-emerald-700">
                    Ask the Primary Admin to approve this request in <strong>Fee Control Center &rarr; Approvals</strong> and share the single-use token, then switch to <strong>Use Issued Token</strong>.
                  </p>
                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setMode('enter_token')}
                      className="px-3.5 py-2 rounded-xl bg-[#0A3D62] text-white font-bold text-xs"
                    >
                      Enter Issued Token
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="bg-blue-50 border border-blue-200 rounded-xl p-3 text-xs text-blue-900 flex items-start gap-2">
                    <Clock className="w-4 h-4 shrink-0 mt-0.5 text-blue-600" />
                    <span>This sensitive operation requires Primary Admin authorization. Submit a bound request for Primary Admin approval.</span>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Reason for Primary Admin Review *
                    </label>
                    <textarea
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      rows={2}
                      required
                      placeholder="Explain why this action is required..."
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs focus:ring-2 focus:ring-[#0A3D62] outline-none"
                    />
                  </div>
                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={onClose}
                      className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-700"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={loading}
                      className="px-4 py-2 rounded-xl text-xs font-black bg-[#0A3D62] hover:bg-[#082d4a] text-white disabled:opacity-50"
                    >
                      {loading ? 'Submitting...' : 'Submit Approval Request'}
                    </button>
                  </div>
                </>
              )}
            </form>
          )}

          {mode === 'enter_token' && (
            <form onSubmit={handleExecuteWithToken} className="space-y-3.5">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Approval Request ID *</label>
                <input
                  type="text"
                  value={manualRequestId}
                  onChange={(e) => setManualRequestId(e.target.value)}
                  placeholder="e.g., APR_..."
                  required
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-mono focus:ring-2 focus:ring-[#0A3D62] outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Single-Use Primary Admin Token *</label>
                <input
                  type="password"
                  value={manualToken}
                  onChange={(e) => setManualToken(e.target.value)}
                  placeholder="Paste single-use approval token"
                  required
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-mono focus:ring-2 focus:ring-[#0A3D62] outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Execution Note</label>
                <input
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Optional audit note"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs focus:ring-2 focus:ring-[#0A3D62] outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="px-4 py-2 rounded-xl text-xs font-black bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50"
                >
                  {loading ? 'Executing...' : actionLabel}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};

export default PrimaryAdminApprovalModal;
