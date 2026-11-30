import React from 'react';

interface BrandedLoaderProps {
  /** Text displayed beneath the animated progress bar (defaults to "Loading...") */
  message?: string;
  /** Render as a full-screen fixed overlay (true) or centered within a page container (false) */
  fullScreen?: boolean;
  /** Optional extra class names for the outer wrapper */
  className?: string;
}

const PRIMARY_LOGO = '/logo-transparent.webp';
const FALLBACK_LOGO_PNG = '/logo-transparent.png';
const FINAL_FALLBACK_LOGO = '/logo.png';

/**
 * Unified Shikshantar Academy Branded Loader.
 * Uses the frameless transparent institutional crest, crimson/navy wordmark,
 * motto, and smooth indeterminate progress bar across all loading states.
 */
export default function BrandedLoader({
  message = 'Loading...',
  fullScreen = true,
  className = '',
}: BrandedLoaderProps) {
  const wrapperClass = fullScreen
    ? 'fixed inset-0 z-50 bg-gradient-to-b from-[#f8fafc] to-[#eef2f6] dark:from-[#0b1120] dark:to-[#0f172a] flex items-center justify-center px-6'
    : 'min-h-[60vh] w-full flex items-center justify-center px-6 py-16';

  return (
    <div
      role="status"
      aria-live="polite"
      className={`${wrapperClass} ${className}`.trim()}
    >
      <div className="w-full max-w-xs flex flex-col items-center text-center">
        <div className="w-24 h-24 sm:w-28 sm:h-28 flex items-center justify-center mb-4">
          <img
            src={PRIMARY_LOGO}
            alt="Shikshantar Academy"
            referrerPolicy="no-referrer"
            className="w-full h-full object-contain drop-shadow-[0_10px_22px_rgba(15,23,42,0.18)]"
            onError={(e) => {
              const target = e.currentTarget;
              if (target.src.endsWith(PRIMARY_LOGO)) {
                target.src = FALLBACK_LOGO_PNG;
              } else if (target.src.endsWith(FALLBACK_LOGO_PNG)) {
                target.src = FINAL_FALLBACK_LOGO;
              } else {
                target.style.display = 'none';
              }
            }}
          />
        </div>

        <h1 className="font-display text-xl font-bold text-[#111827] dark:text-white tracking-tight">
          Shikshantar <span className="text-[#991b1b] dark:text-red-400">Academy</span>
        </h1>
        <p className="text-[11px] font-serif italic text-slate-600 dark:text-slate-300 mt-0.5">
          A School For Inspiring Minds
        </p>

        <div className="w-44 h-1 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden mt-6">
          <div className="h-full w-1/3 bg-[#991b1b] rounded-full animate-indeterminate-progress" />
        </div>

        <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-3 tracking-wide">
          {message}
        </p>
      </div>
    </div>
  );
}
