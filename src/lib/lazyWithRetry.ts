import React, { ComponentType } from 'react';

const RELOAD_STORAGE_KEY = 'shikshantar_lazy_chunk_reloaded';

/**
 * Safe wrapper around React.lazy() that recovers once from stale chunk errors
 * (e.g., when a user keeps an older tab open across a new Vercel deployment).
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
  chunkKey: string
): React.LazyExoticComponent<T> {
  return React.lazy(async () => {
    try {
      const module = await factory();
      try {
        sessionStorage.removeItem(`${RELOAD_STORAGE_KEY}:${chunkKey}`);
      } catch {
        // Ignore storage errors in restricted browsing modes
      }
      return module;
    } catch (error) {
      let alreadyReloaded = false;
      try {
        alreadyReloaded = sessionStorage.getItem(`${RELOAD_STORAGE_KEY}:${chunkKey}`) === '1';
      } catch {
        alreadyReloaded = true;
      }

      const message = error instanceof Error ? error.message : String(error);
      const isChunkFetchError =
        /Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(
          message
        );

      if (isChunkFetchError && !alreadyReloaded && typeof window !== 'undefined') {
        try {
          sessionStorage.setItem(`${RELOAD_STORAGE_KEY}:${chunkKey}`, '1');
        } catch {
          // Ignore storage errors
        }
        window.location.reload();
        // Return a pending promise while the browser reloads so ErrorBoundary doesn't flash
        return new Promise<{ default: T }>(() => {});
      }

      throw error;
    }
  });
}
