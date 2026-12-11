import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { showAppConfirm } from '../lib/appDialog';

export interface UnsavedWorkEntry {
  key: string;
  label: string;
}

export interface UnsavedWorkRegistry {
  setDirty: (key: string, isDirty: boolean, label: string) => void;
  clearKey: (key: string) => void;
  clearAll: () => void;
  hasUnsavedWork: () => boolean;
  getEntries: () => UnsavedWorkEntry[];
  getPrimaryLabel: () => string;
}

export function createUnsavedWorkRegistry(): UnsavedWorkRegistry {
  const entries = new Map<string, string>();
  return {
    setDirty(key: string, isDirty: boolean, label: string) {
      const cleanKey = String(key || '').trim();
      if (!cleanKey) return;
      if (isDirty) {
        entries.set(cleanKey, String(label || 'current screen').trim());
      } else {
        entries.delete(cleanKey);
      }
    },
    clearKey(key: string) {
      entries.delete(String(key || '').trim());
    },
    clearAll() {
      entries.clear();
    },
    hasUnsavedWork() {
      return entries.size > 0;
    },
    getEntries() {
      return Array.from(entries.entries()).map(([key, label]) => ({ key, label }));
    },
    getPrimaryLabel() {
      const first = entries.values().next();
      return first.done ? 'this module' : first.value;
    }
  };
}

export function buildUnsavedWorkPromptMessage(label: string): string {
  const cleanLabel = String(label || 'this module').trim();
  return `Unsaved work in progress in ${cleanLabel}. Leave without saving?`;
}

interface UnsavedWorkContextValue {
  hasUnsavedWork: boolean;
  dirtyEntries: UnsavedWorkEntry[];
  setDirtyState: (key: string, isDirty: boolean, label: string) => void;
  clearAllDirtyStates: () => void;
  confirmLeaveIfDirty: (overrideLabel?: string) => Promise<boolean>;
  guardedNavigate: (
    to: string,
    options?: { replace?: boolean; skipGuard?: boolean; overrideLabel?: string }
  ) => Promise<boolean>;
}

const UnsavedWorkContext = createContext<UnsavedWorkContextValue>({
  hasUnsavedWork: false,
  dirtyEntries: [],
  setDirtyState: () => {},
  clearAllDirtyStates: () => {},
  confirmLeaveIfDirty: async () => true,
  guardedNavigate: async () => true
});

export function UnsavedWorkProvider({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const registryRef = useRef<UnsavedWorkRegistry>(createUnsavedWorkRegistry());
  const confirmingRef = useRef<boolean>(false);
  const lastCommittedUrlRef = useRef<string>(`${location.pathname}${location.search}${location.hash}`);
  const suppressPopStateRef = useRef<boolean>(false);
  const [dirtyEntries, setDirtyEntries] = useState<UnsavedWorkEntry[]>([]);

  useEffect(() => {
    lastCommittedUrlRef.current = `${location.pathname}${location.search}${location.hash}`;
  }, [location.pathname, location.search, location.hash]);

  const syncState = useCallback(() => {
    setDirtyEntries(registryRef.current.getEntries());
  }, []);

  const setDirtyState = useCallback(
    (key: string, isDirty: boolean, label: string) => {
      const before = registryRef.current.getEntries();
      registryRef.current.setDirty(key, isDirty, label);
      const after = registryRef.current.getEntries();
      if (
        before.length !== after.length ||
        before.some((b, idx) => b.key !== after[idx]?.key || b.label !== after[idx]?.label)
      ) {
        syncState();
      }
    },
    [syncState]
  );

  const clearAllDirtyStates = useCallback(() => {
    if (registryRef.current.hasUnsavedWork()) {
      registryRef.current.clearAll();
      syncState();
    }
  }, [syncState]);

  const confirmLeaveIfDirty = useCallback(
    async (overrideLabel?: string): Promise<boolean> => {
      if (!registryRef.current.hasUnsavedWork()) return true;
      if (confirmingRef.current) return false;
      confirmingRef.current = true;
      try {
        const label = overrideLabel || registryRef.current.getPrimaryLabel();
        const confirmed = await showAppConfirm(buildUnsavedWorkPromptMessage(label), {
          title: 'Work in Progress',
          variant: 'warning',
          confirmText: 'Leave',
          cancelText: 'Stay'
        });
        if (confirmed) {
          registryRef.current.clearAll();
          syncState();
        }
        return confirmed;
      } finally {
        confirmingRef.current = false;
      }
    },
    [syncState]
  );

  const guardedNavigate = useCallback(
    async (
      to: string,
      options?: { replace?: boolean; skipGuard?: boolean; overrideLabel?: string }
    ): Promise<boolean> => {
      if (!options?.skipGuard) {
        const allowed = await confirmLeaveIfDirty(options?.overrideLabel);
        if (!allowed) return false;
      }
      navigate(to, options?.replace ? { replace: true } : undefined);
      return true;
    },
    [confirmLeaveIfDirty, navigate]
  );

  // Browser tab close / page refresh guard
  useEffect(() => {
    if (dirtyEntries.length === 0) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!registryRef.current.hasUnsavedWork()) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [dirtyEntries.length]);

  // Browser Back / Forward navigation guard
  useEffect(() => {
    const handlePopState = () => {
      if (suppressPopStateRef.current) {
        suppressPopStateRef.current = false;
        return;
      }
      if (!registryRef.current.hasUnsavedWork()) return;

      const attemptedUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      const committedUrl = lastCommittedUrlRef.current;
      if (attemptedUrl === committedUrl) return;

      window.history.pushState(null, '', committedUrl);
      void confirmLeaveIfDirty().then((allowed) => {
        if (allowed) {
          suppressPopStateRef.current = true;
          navigate(attemptedUrl);
        }
      });
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [confirmLeaveIfDirty, navigate]);

  // Capture-phase guard for in-app <Link> clicks when unsaved work exists
  useEffect(() => {
    const handleDocumentClick = (e: MouseEvent) => {
      if (!registryRef.current.hasUnsavedWork()) return;
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return;
      }
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor) return;
      if (anchor.target && anchor.target !== '_self') return;
      if (anchor.hasAttribute('download')) return;

      const rawHref = anchor.getAttribute('href') || '';
      if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('mailto:') || rawHref.startsWith('tel:')) {
        return;
      }

      let destUrl: URL;
      try {
        destUrl = new URL(anchor.href, window.location.origin);
      } catch {
        return;
      }
      if (destUrl.origin !== window.location.origin) return;

      const currentPath = `${location.pathname}${location.search}`;
      const nextPath = `${destUrl.pathname}${destUrl.search}${destUrl.hash}`;
      if (currentPath === `${destUrl.pathname}${destUrl.search}`) return;

      e.preventDefault();
      e.stopPropagation();

      void confirmLeaveIfDirty().then((allowed) => {
        if (allowed) {
          navigate(nextPath);
        }
      });
    };

    document.addEventListener('click', handleDocumentClick, true);
    return () => document.removeEventListener('click', handleDocumentClick, true);
  }, [confirmLeaveIfDirty, location.pathname, location.search, navigate]);

  const value = useMemo<UnsavedWorkContextValue>(
    () => ({
      hasUnsavedWork: dirtyEntries.length > 0,
      dirtyEntries,
      setDirtyState,
      clearAllDirtyStates,
      confirmLeaveIfDirty,
      guardedNavigate
    }),
    [dirtyEntries, setDirtyState, clearAllDirtyStates, confirmLeaveIfDirty, guardedNavigate]
  );

  return <UnsavedWorkContext.Provider value={value}>{children}</UnsavedWorkContext.Provider>;
}

export function useUnsavedWorkContext(): UnsavedWorkContextValue {
  return useContext(UnsavedWorkContext);
}

/**
 * Registers a module/form's unsaved work state while mounted and automatically cleans up on unmount.
 */
export function useUnsavedWork(key: string, isDirty: boolean, label: string): void {
  const { setDirtyState } = useContext(UnsavedWorkContext);

  useEffect(() => {
    setDirtyState(key, isDirty, label);
  }, [key, isDirty, label, setDirtyState]);

  useEffect(() => {
    return () => {
      setDirtyState(key, false, label);
    };
  }, [key, label, setDirtyState]);
}
