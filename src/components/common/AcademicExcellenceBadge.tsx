import React, { useId } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'motion/react';
import { getBSYearMonthDate } from '../../lib/nepaliDate';

export interface ExcellenceComputationInput {
  statsEstYear?: string | number | null;
  excellenceYearsOverride?: string | number | null;
  currentBSYear?: number;
}

export interface ExcellenceMetrics {
  estYear: number;
  currentBSYear: number;
  yearsOfExcellence: number;
  yearRangeText: string;
}

/**
 * Computes the dynamic Years of Excellence in Nepal Standard Time (Asia/Kathmandu) B.S. calendar,
 * while respecting optional Admin Settings overrides from settings/home_content.
 */
export function computeAcademicExcellenceMetrics(input?: ExcellenceComputationInput): ExcellenceMetrics {
  let activeBSYear = input?.currentBSYear;
  if (!activeBSYear || isNaN(activeBSYear)) {
    try {
      activeBSYear = getBSYearMonthDate(new Date()).year;
    } catch {
      activeBSYear = 2083;
    }
  }

  let estYear = 2072;
  if (input?.statsEstYear !== undefined && input?.statsEstYear !== null) {
    const match = String(input.statsEstYear).match(/\b(20\d{2})\b/);
    if (match) {
      const parsed = parseInt(match[1], 10);
      if (!isNaN(parsed) && parsed >= 2000 && parsed <= activeBSYear) {
        estYear = parsed;
      }
    }
  }

  let yearsOfExcellence = Math.max(1, activeBSYear - estYear);

  if (
    input?.excellenceYearsOverride !== undefined &&
    input?.excellenceYearsOverride !== null &&
    String(input.excellenceYearsOverride).trim() !== '' &&
    String(input.excellenceYearsOverride).trim().toLowerCase() !== 'auto'
  ) {
    const overrideMatch = String(input.excellenceYearsOverride).match(/\b(\d{1,3})\b/);
    if (overrideMatch) {
      const parsedOverride = parseInt(overrideMatch[1], 10);
      if (!isNaN(parsedOverride) && parsedOverride > 0) {
        yearsOfExcellence = parsedOverride;
      }
    }
  }

  return {
    estYear,
    currentBSYear: activeBSYear,
    yearsOfExcellence,
    yearRangeText: `${estYear}–${activeBSYear} B.S.`,
  };
}

/**
 * Animated magical zoom-in / zoom-out twinkling star accent beside the excellence title.
 */
export const AnimatedSideStarAccent: React.FC<{ className?: string }> = ({ className = '' }) => {
  return (
    <div
      className={`relative inline-flex items-center justify-center w-5 h-5 shrink-0 select-none ${className}`}
      aria-hidden="true"
    >
      {/* Soft expanding/contracting magical halo */}
      <motion.span
        animate={{
          scale: [0.7, 1.45, 0.7],
          opacity: [0.2, 0.7, 0.2],
        }}
        transition={{
          duration: 2.4,
          repeat: Infinity,
          ease: 'easeInOut',
        }}
        className="absolute inset-0 rounded-full bg-amber-300/45 blur-[4px] pointer-events-none"
      />
      {/* Zooming + twinkling primary star */}
      <motion.svg
        viewBox="0 0 24 24"
        animate={{
          scale: [0.72, 1.24, 0.72],
          opacity: [0.65, 1, 0.65],
          rotate: [0, 14, 0, -14, 0],
        }}
        transition={{
          duration: 2.4,
          repeat: Infinity,
          ease: 'easeInOut',
        }}
        className="relative z-10 w-4 h-4 sm:w-[18px] sm:h-[18px] drop-shadow-[0_0_7px_rgba(255,224,102,0.85)]"
      >
        <path
          d="M12 2L14.3 8.1L20.6 9.7L15.5 13.9L17 20.2L12 16.8L7 20.2L8.5 13.9L3.4 9.7L9.7 8.1L12 2Z"
          fill="#FFE47A"
          stroke="#D97706"
          strokeWidth="0.65"
        />
      </motion.svg>
    </div>
  );
};

interface CodedExcellenceEmblemProps {
  years: number;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

/**
 * Pure coded animated golden crest emblem (replaces static 11_years_excellence_badge.png)
 * Uses unique React useId() gradient IDs so multiple responsive header instances never collide,
 * and aligns "11", "YEARS", and "EXCELLENCE" cleanly inside the golden circle.
 */
export const CodedExcellenceEmblem: React.FC<CodedExcellenceEmblemProps> = ({
  years,
  size = 'md',
  className = '',
}) => {
  const rawId = useId();
  const uid = rawId.replace(/[^a-zA-Z0-9_-]/g, '');

  const goldRimGradId = `goldRimGrad-${uid}`;
  const navyCoreGradId = `navyCoreGrad-${uid}`;
  const goldTextGradId = `goldTextGrad-${uid}`;
  const ribbonGradId = `ribbonGrad-${uid}`;

  const dimensions =
    size === 'sm'
      ? 'w-11 h-11'
      : size === 'lg'
      ? 'w-14 h-14'
      : 'w-12 h-12';

  // 5 crown star coordinates around the top arc
  const crownStars = [
    { cx: 19, cy: 12.5, delay: 0, scale: 0.72 },
    { cx: 26, cy: 8.8, delay: 0.35, scale: 0.88 },
    { cx: 34, cy: 7.2, delay: 0.7, scale: 1.06 },
    { cx: 42, cy: 8.8, delay: 1.05, scale: 0.88 },
    { cx: 49, cy: 12.5, delay: 1.4, scale: 0.72 },
  ];

  const yearStr = String(years);
  const yearFontSize = yearStr.length >= 3 ? '14' : '17';

  return (
    <div className={`relative shrink-0 flex items-center justify-center select-none ${dimensions} ${className}`}>
      {/* Controlled golden backlight aura */}
      <motion.div
        animate={{ opacity: [0.35, 0.7, 0.35], scale: [0.95, 1.06, 0.95] }}
        transition={{ duration: 2.8, repeat: Infinity, ease: 'easeInOut' }}
        className="absolute inset-0.5 rounded-full bg-gradient-to-tr from-[#F0A500]/40 via-amber-300/30 to-yellow-200/15 blur-[5px] pointer-events-none"
      />

      {/* SVG Royal Crest + Animated Blinking Stars + Inside-Aligned Text */}
      <svg
        viewBox="0 0 68 68"
        className="w-full h-full relative z-10 overflow-visible drop-shadow-[0_2px_6px_rgba(240,165,0,0.45)]"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={goldRimGradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#FFF5B8" />
            <stop offset="35%" stopColor="#FBBF24" />
            <stop offset="70%" stopColor="#D97706" />
            <stop offset="100%" stopColor="#FDE68A" />
          </linearGradient>
          <radialGradient id={navyCoreGradId} cx="50%" cy="42%" r="58%">
            <stop offset="0%" stopColor="#1A497D" />
            <stop offset="68%" stopColor="#0A223D" />
            <stop offset="100%" stopColor="#051324" />
          </radialGradient>
          <linearGradient id={goldTextGradId} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#FFFBEB" />
            <stop offset="50%" stopColor="#FFD166" />
            <stop offset="100%" stopColor="#F59E0B" />
          </linearGradient>
          <linearGradient id={ribbonGradId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#F59E0B" />
            <stop offset="25%" stopColor="#FDE68A" />
            <stop offset="50%" stopColor="#FEF3C7" />
            <stop offset="75%" stopColor="#FDE68A" />
            <stop offset="100%" stopColor="#F59E0B" />
          </linearGradient>
        </defs>

        {/* Outer golden crest circle */}
        <circle
          cx="34"
          cy="36"
          r="24"
          fill={`url(#${navyCoreGradId})`}
          stroke={`url(#${goldRimGradId})`}
          strokeWidth="2.6"
        />
        {/* Inner dotted golden ring */}
        <circle
          cx="34"
          cy="36"
          r="21"
          fill="none"
          stroke="#FDE68A"
          strokeWidth="0.75"
          strokeDasharray="2 1.8"
          opacity="0.85"
        />

        {/* 5 Animated Twinkling / Blinking Crown Stars */}
        {crownStars.map((st, idx) => (
          <motion.g
            key={idx}
            initial={{ opacity: 0.4, scale: st.scale * 0.85 }}
            animate={{
              opacity: [0.35, 1, 0.35],
              scale: [st.scale * 0.82, st.scale * 1.2, st.scale * 0.82],
            }}
            transition={{
              duration: 1.9,
              repeat: Infinity,
              delay: st.delay,
              ease: 'easeInOut',
            }}
            style={{ transformOrigin: `${st.cx}px ${st.cy}px` }}
          >
            <polygon
              points={`${st.cx},${st.cy - 3.2} ${st.cx + 0.95},${st.cy - 0.95} ${st.cx + 3.2},${st.cy - 0.8} ${st.cx + 1.4},${st.cy + 0.75} ${st.cx + 2.0},${st.cy + 3.0} ${st.cx},${st.cy + 1.65} ${st.cx - 2.0},${st.cy + 3.0} ${st.cx - 1.4},${st.cy + 0.75} ${st.cx - 3.2},${st.cy - 0.8} ${st.cx - 0.95},${st.cy - 0.95}`}
              fill="#FFE066"
              stroke="#B45309"
              strokeWidth="0.35"
            />
          </motion.g>
        ))}

        {/* Dynamic Years Number - Centered Inside Circle */}
        <text
          x="34"
          y="32"
          textAnchor="middle"
          fill={`url(#${goldTextGradId})`}
          fontSize={yearFontSize}
          fontWeight="900"
          style={{ fontFamily: 'Georgia, serif', filter: 'drop-shadow(0 1px 1.5px rgba(0,0,0,0.85))' }}
        >
          {yearStr}
        </text>

        {/* YEARS Label - Cleanly Inside Inner Dashed Ring */}
        <text
          x="34"
          y="39.8"
          textAnchor="middle"
          fill="#FEF08A"
          fontSize="6.1"
          fontWeight="900"
          letterSpacing="0.85"
          style={{ fontFamily: 'system-ui, -apple-system, sans-serif' }}
        >
          YEARS
        </text>

        {/* EXCELLENCE Golden Banner Plate - Aligned Cleanly Inside Lower Circle (Zero Bottom Overlap) */}
        <rect
          x="16"
          y="42.6"
          width="36"
          height="9.2"
          rx="4.6"
          fill={`url(#${ribbonGradId})`}
          stroke="#92400E"
          strokeWidth="0.65"
        />
        <text
          x="34"
          y="48.9"
          textAnchor="middle"
          fill="#061526"
          fontSize="4.95"
          fontWeight="900"
          letterSpacing="0.32"
          style={{ fontFamily: 'system-ui, -apple-system, sans-serif' }}
        >
          EXCELLENCE
        </text>
      </svg>
    </div>
  );
};

interface HeaderExcellenceBannerProps {
  years: number;
  yearRangeText?: string;
  subtitle?: string;
  variant: 'desktop-light' | 'tablet-blue';
}

/**
 * Animated Header Banner for Desktop (white/dark header) and Tablet (blue header).
 * Features enhanced back-lighting, crisp larger "Years of Academic Excellence" typography,
 * blinking + up-and-down side star animation, and automatic B.S. year synchronization.
 */
export const HeaderExcellenceBanner: React.FC<HeaderExcellenceBannerProps> = ({
  years,
  subtitle = 'A Decade+ of Academic Trust',
  variant,
}) => {
  const isTabletBlue = variant === 'tablet-blue';
  const cleanSubtitle = (subtitle || '').trim() || 'A Decade+ of Academic Trust';

  return (
    <Link
      to="/about"
      title={`${years} Years of Academic Excellence • Shikshantar Academy`}
      className={`group relative inline-flex items-center gap-2.5 sm:gap-3 rounded-full transition-all duration-300 select-none shrink-0 overflow-hidden ${
        isTabletBlue
          ? 'bg-gradient-to-r from-[#071A2E]/95 via-[#0F3459] to-[#071A2E]/95 hover:from-[#09233D] hover:to-[#09233D] border border-[#FFD166]/55 px-3.5 py-1.5 shadow-[0_3px_14px_rgba(0,0,0,0.34)]'
          : 'bg-gradient-to-r from-[#071B30] via-[#0E3358] to-[#071B30] dark:from-slate-800/95 dark:via-slate-900 dark:to-slate-800/95 border border-[#F0A500]/60 hover:border-[#FFD166] px-4 py-1.5 shadow-[0_4px_18px_rgba(15,40,78,0.22)] hover:shadow-[0_4px_22px_rgba(240,165,0,0.32)]'
      }`}
    >
      {/* Subtle warm radial back-lighting behind text so headline reads clearly */}
      <div
        className="absolute inset-y-1 left-10 right-3 rounded-full bg-gradient-to-r from-amber-400/18 via-yellow-300/14 to-amber-400/10 blur-md pointer-events-none"
        aria-hidden="true"
      />

      {/* Animated flashlight shimmer sweep across banner */}
      <div className="absolute inset-0 rounded-full overflow-hidden pointer-events-none">
        <motion.div
          animate={{ x: ['-120%', '220%'] }}
          transition={{ duration: 4.0, repeat: Infinity, ease: 'easeInOut', repeatDelay: 1.4 }}
          className="w-1/3 h-full bg-gradient-to-r from-transparent via-amber-100/25 to-transparent -skew-x-12"
        />
      </div>

      {/* Coded Animated Emblem */}
      <CodedExcellenceEmblem years={years} size={isTabletBlue ? 'sm' : 'md'} />

      {/* Text Content with Up-and-Down Blinking Side Star */}
      <div className="flex flex-col justify-center min-w-0 pr-1.5 relative z-10">
        <div className="flex items-center gap-1.5">
          <AnimatedSideStarAccent />
          <span
            className={`${
              isTabletBlue ? 'text-[12.5px] sm:text-[13.5px]' : 'text-[14px] xl:text-[15.5px]'
            } font-display font-black tracking-wide text-transparent bg-clip-text bg-gradient-to-r from-[#FFFBEB] via-[#FFE082] to-[#FBBF24] drop-shadow-[0_1px_3px_rgba(0,0,0,0.85)] whitespace-nowrap leading-tight`}
          >
            {years} Years of Academic Excellence
          </span>
        </div>

        <div className="flex items-center gap-1.5 mt-0.5 pl-0.5">
          <span
            className={`${
              isTabletBlue ? 'text-[10px] sm:text-[10.5px]' : 'text-[11px] xl:text-[11.5px]'
            } text-sky-100/95 font-medium whitespace-nowrap leading-none tracking-wide`}
          >
            {cleanSubtitle}
          </span>
        </div>
      </div>
    </Link>
  );
};

export default HeaderExcellenceBanner;
