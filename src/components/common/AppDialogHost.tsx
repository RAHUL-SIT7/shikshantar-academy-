import React, { useEffect, useState, useRef } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, ShieldAlert } from 'lucide-react';
import { ModalPortal } from './ModalPortal';
import {
  AppDialogRequest,
  subscribeAppDialog,
  resolveCurrentAppDialog,
  showAppAlert,
} from '../../lib/appDialog';

export function AppDialogHost() {
  const [dialog, setDialog] = useState<AppDialogRequest | null>(null);
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const unsubscribe = subscribeAppDialog((req) => {
      setDialog(req);
    });

    // Intercept any accidental raw window.alert calls so browser native alert never blocks the UI
    if (typeof window !== 'undefined') {
      window.alert = (msg?: any) => {
        void showAppAlert(String(msg ?? ''));
      };
    }

    return unsubscribe;
  }, []);

  useEffect(() => {
    if (dialog) {
      const timer = setTimeout(() => {
        confirmBtnRef.current?.focus();
      }, 30);
      return () => clearTimeout(timer);
    }
  }, [dialog]);

  useEffect(() => {
    if (!dialog) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        resolveCurrentAppDialog(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [dialog]);

  if (!dialog) return null;

  const isDanger = dialog.variant === 'danger' || dialog.variant === 'error';
  const isWarning = dialog.variant === 'warning';
  const isSuccess = dialog.variant === 'success';

  const iconBoxClass = isDanger
    ? 'bg-rose-50 text-rose-600 border-rose-200 dark:bg-rose-950/50 dark:text-rose-400 dark:border-rose-800'
    : isWarning
    ? 'bg-amber-50 text-amber-600 border-amber-200 dark:bg-amber-950/50 dark:text-amber-400 dark:border-amber-800'
    : isSuccess
    ? 'bg-emerald-50 text-emerald-600 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-400 dark:border-emerald-800'
    : 'bg-slate-100 text-[#0A3D62] border-slate-200 dark:bg-slate-800 dark:text-blue-400 dark:border-slate-700';

  const confirmBtnClass = isDanger
    ? 'erp-btn erp-btn-danger'
    : isWarning
    ? 'erp-btn erp-btn-primary'
    : isSuccess
    ? 'erp-btn erp-btn-success'
    : 'erp-btn erp-btn-primary';

  return (
    <ModalPortal>
      <div
        className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150"
        role="dialog"
        aria-modal="true"
        aria-labelledby="app-dialog-title"
        aria-describedby="app-dialog-description"
        onClick={() => resolveCurrentAppDialog(false)}
      >
        <div
          className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800 w-full max-w-md overflow-hidden p-6 space-y-4"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-start gap-3.5">
            <div className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${iconBoxClass}`}>
              {dialog.variant === 'danger' ? (
                <ShieldAlert className="w-5 h-5" />
              ) : dialog.variant === 'error' ? (
                <AlertCircle className="w-5 h-5" />
              ) : isWarning ? (
                <AlertTriangle className="w-5 h-5" />
              ) : isSuccess ? (
                <CheckCircle2 className="w-5 h-5" />
              ) : (
                <Info className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <h3 id="app-dialog-title" className="text-base font-bold text-slate-900 dark:text-slate-100 leading-snug">
                {dialog.title}
              </h3>
              <p
                id="app-dialog-description"
                className="text-xs text-slate-600 dark:text-slate-300 mt-1.5 leading-relaxed whitespace-pre-line break-words"
              >
                {dialog.message}
              </p>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
            {dialog.type === 'confirm' && (
              <button
                type="button"
                onClick={() => resolveCurrentAppDialog(false)}
                className="erp-btn erp-btn-secondary px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer"
              >
                {dialog.cancelText || 'Cancel'}
              </button>
            )}
            <button
              ref={confirmBtnRef}
              type="button"
              onClick={() => resolveCurrentAppDialog(true)}
              className={`px-4 py-2 rounded-xl text-xs font-bold shadow-xs cursor-pointer ${confirmBtnClass}`}
            >
              {dialog.confirmText}
            </button>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
