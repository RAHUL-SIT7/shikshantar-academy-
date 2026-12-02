import React, { useEffect, useRef, useState } from 'react';
import { motion, useMotionValue, useSpring, useTransform } from 'motion/react';
import OptimizedImage from '../common/OptimizedImage';

const transparentLogoWebp = '/logo-transparent.webp';
const transparentLogoPng = '/logo-transparent.png';
const fallbackLogo = '/logo.png';

const handleLogoFallback = (e: React.SyntheticEvent<HTMLImageElement>) => {
  const target = e.currentTarget;
  if (target.src.endsWith(transparentLogoWebp)) {
    target.src = transparentLogoPng;
  } else if (target.src.endsWith(transparentLogoPng)) {
    target.src = fallbackLogo;
  }
};

function BrandLogoImg({ className = 'w-full h-full object-contain' }: { className?: string }) {
  return (
    <img
      src={transparentLogoWebp}
      alt="Shikshantar Academy Logo"
      onError={handleLogoFallback}
      className={className}
    />
  );
}

/* ============================================================================
   1. Interactive 3D Pointer-Tilt Card Wrapper
   ============================================================================ */
interface Tilt3DCardProps {
  children: React.ReactNode;
  className?: string;
  intensity?: number;
}

export function Tilt3DCard({ children, className = '', intensity = 8 }: Tilt3DCardProps) {
  const mouseX = useMotionValue(0);
  const mouseY = useMotionValue(0);

  const rotateX = useSpring(useTransform(mouseY, [-0.5, 0.5], [intensity, -intensity]), {
    stiffness: 220,
    damping: 22,
  });
  const rotateY = useSpring(useTransform(mouseX, [-0.5, 0.5], [-intensity, intensity]), {
    stiffness: 220,
    damping: 22,
  });
  const glareX = useSpring(useTransform(mouseX, [-0.5, 0.5], [0, 100]), {
    stiffness: 220,
    damping: 25,
  });
  const glareY = useSpring(useTransform(mouseY, [-0.5, 0.5], [0, 100]), {
    stiffness: 220,
    damping: 25,
  });

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    mouseX.set((e.clientX - rect.left) / rect.width - 0.5);
    mouseY.set((e.clientY - rect.top) / rect.height - 0.5);
  };

  const handleMouseLeave = () => {
    mouseX.set(0);
    mouseY.set(0);
  };

  return (
    <div style={{ perspective: '1000px' }} className="h-full">
      <motion.div
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
        style={{
          rotateX,
          rotateY,
          transformStyle: 'preserve-3d',
        }}
        whileHover={{ scale: 1.015 }}
        transition={{ duration: 0.25 }}
        className={`relative h-full ${className}`}
      >
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-3xl opacity-0 hover:opacity-100 transition-opacity duration-300 z-20"
          style={{
            background: useTransform(
              [glareX, glareY],
              ([x, y]) =>
                `radial-gradient(circle at ${x}% ${y}%, rgba(255,255,255,0.14), transparent 58%)`
            ),
          }}
        />
        {children}
      </motion.div>
    </div>
  );
}

/* ============================================================================
   2. Symbolic Educational Illustrations (Books, Spiral Notebook, Journey Writing)
   ============================================================================ */
export function StudyBookStackSvg({ className = 'w-12 h-12' }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
      <rect x="8" y="42" width="46" height="12" rx="2.5" fill="#1B4F72" />
      <rect x="12" y="44.5" width="38" height="7" rx="1" fill="#F8FAFC" />
      <rect x="8" y="42" width="7" height="12" rx="2" fill="#0A223D" />
      <rect x="11" y="29" width="42" height="12" rx="2.5" fill="#D97706" />
      <rect x="15" y="31.5" width="34" height="7" rx="1" fill="#FFFBEB" />
      <rect x="11" y="29" width="7" height="12" rx="2" fill="#B45309" />
      <rect x="14" y="16" width="36" height="12" rx="2.5" fill="#991B1B" />
      <rect x="18" y="18.5" width="28" height="7" rx="1" fill="#FEF2F2" />
      <rect x="14" y="16" width="6.5" height="12" rx="2" fill="#7F1D1D" />
      <path d="M40 16V33L43 30.5L46 33V16H40Z" fill="#FACC15" />
    </svg>
  );
}

export function StudySpiralNotebookSvg({ className = 'w-12 h-12' }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
      <rect x="14" y="8" width="38" height="48" rx="4" fill="#FEF3C7" stroke="#D97706" strokeWidth="2" />
      <line x1="23" y1="9" x2="23" y2="55" stroke="#EF4444" strokeWidth="1.5" strokeOpacity="0.65" />
      <line x1="25" y1="20" x2="47" y2="20" stroke="#93C5FD" strokeWidth="1.5" />
      <line x1="25" y1="28" x2="47" y2="28" stroke="#93C5FD" strokeWidth="1.5" />
      <line x1="25" y1="36" x2="47" y2="36" stroke="#93C5FD" strokeWidth="1.5" />
      <line x1="25" y1="44" x2="44" y2="44" stroke="#93C5FD" strokeWidth="1.5" />
      {[14, 22, 30, 38, 46].map((cy) => (
        <g key={cy}>
          <circle cx="15.5" cy={cy} r="2" fill="#64748B" />
          <path d={`M9 ${cy}C9 ${cy - 2} 14 ${cy - 2} 15.5 ${cy}`} stroke="#334155" strokeWidth="2.2" strokeLinecap="round" />
        </g>
      ))}
    </svg>
  );
}

export function StudyJourneyWritingSvg({ className = 'w-11 h-11' }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" fill="none" className={className} aria-hidden="true">
      <path d="M6 16C14 14 24 15 32 20V52C24 47 14 46 6 48V16Z" fill="#FFFBEB" stroke="#1B4F72" strokeWidth="2" strokeLinejoin="round" />
      <path d="M58 16C50 14 40 15 32 20V52C40 47 50 46 58 48V16Z" fill="#F8FAFC" stroke="#1B4F72" strokeWidth="2" strokeLinejoin="round" />
      <line x1="32" y1="20" x2="32" y2="52" stroke="#94A3B8" strokeWidth="1.5" />
      <path d="M11 25C16 24 22 25 27 27" stroke="#64748B" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M11 32C16 31 22 32 27 34" stroke="#64748B" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M11 39C15 38 20 39 24 40" stroke="#94A3B8" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M36 40C40 34 45 37 49 30" stroke="#D97706" strokeWidth="2" strokeDasharray="3 2.5" strokeLinecap="round" />
      <circle cx="36" cy="40" r="2" fill="#1B4F72" />
      <g transform="rotate(32 49 26)">
        <rect x="46" y="7" width="6.5" height="22" rx="1.2" fill="#F59E0B" stroke="#92400E" strokeWidth="1.3" />
        <rect x="46" y="4" width="6.5" height="3.5" rx="1" fill="#FB7185" />
        <polygon points="46,29 52.5,29 49.25,35" fill="#FDE68A" stroke="#92400E" strokeWidth="1.1" />
        <polygon points="48.2,33 50.3,33 49.25,35" fill="#0F172A" />
      </g>
    </svg>
  );
}

/* ============================================================================
   3. Single Unified All-Photos 2D Reel (Teachers + SEE Batches + Events)
      - ONE single unified Square/Rectangular Reel Viewport (not two boxes)
      - ZERO buttons (no Pause, Play, Horizontal, Vertical buttons)
      - ZERO "Faculty Reel" label
      - Generous spacing between square photo cards as they smoothly slide
        both horizontally and vertically in a continuous video-like reel
   ============================================================================ */
export interface UnifiedReelPhotoItem {
  id?: string | number;
  title: string;
  subtitle?: string;
  image: string;
}

interface UnifiedSchoolPhotoReelProps {
  photos: UnifiedReelPhotoItem[];
  webpMap: Record<string, string>;
  fallbackImg: string;
}

export function UnifiedSchoolPhotoReel({
  photos,
  webpMap,
  fallbackImg,
}: UnifiedSchoolPhotoReelProps) {
  if (!photos || photos.length === 0) return null;

  // Build a rich matrix of photos so every row & column has diverse Teachers, Batches & Events
  const repeated: UnifiedReelPhotoItem[] = [];
  while (repeated.length < 18) {
    repeated.push(...photos);
  }
  const row1 = repeated.slice(0, 8);
  const row2 = repeated.slice(3, 11);
  const row3 = repeated.slice(6, 14);

  return (
    <div className="relative w-full max-w-4xl mx-auto h-[340px] sm:h-auto sm:aspect-[16/10] rounded-2xl sm:rounded-3xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-100/90 dark:bg-slate-950 shadow-inner p-3 sm:p-6 select-none">
      {/* Subtle Edge Fade Masks for Seamless Cinema Reel Feel */}
      <div className="pointer-events-none absolute inset-y-0 left-0 w-6 sm:w-14 bg-gradient-to-r from-slate-100 dark:from-slate-950 to-transparent z-20" />
      <div className="pointer-events-none absolute inset-y-0 right-0 w-6 sm:w-14 bg-gradient-to-l from-slate-100 dark:from-slate-950 to-transparent z-20" />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-5 sm:h-10 bg-gradient-to-b from-slate-100 dark:from-slate-950 to-transparent z-20" />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-5 sm:h-10 bg-gradient-to-t from-slate-100 dark:from-slate-950 to-transparent z-20" />

      {/* Unified 2D Canvas that glides smoothly Vertically while its Square Photo Tracks glide Horizontally with generous spacing */}
      <div className="relative w-full h-full overflow-hidden rounded-xl sm:rounded-2xl">
        <motion.div
          animate={{
            y: ['0%', '-28%', '0%', '-18%', '0%'],
          }}
          transition={{
            duration: 26,
            repeat: Infinity,
            ease: 'easeInOut',
          }}
          className="flex flex-col gap-4 sm:gap-8 py-1.5 sm:py-2"
        >
          {/* Track 1: Slides Horizontally Left with Responsive Card Sizing & Spacing */}
          <motion.div
            animate={{ x: ['0%', '-38%', '0%'] }}
            transition={{ duration: 24, repeat: Infinity, ease: 'easeInOut' }}
            className="flex items-center gap-4 sm:gap-8"
          >
            {[...row1, ...row1].map((item, idx) => (
              <div
                key={`r1-${idx}`}
                className="relative w-32 sm:w-48 md:w-52 aspect-square rounded-xl sm:rounded-2xl overflow-hidden border-2 border-white dark:border-slate-800 bg-slate-200 dark:bg-slate-900 shadow-md shrink-0"
              >
                <OptimizedImage
                  src={item.image || fallbackImg}
                  webpSrc={webpMap[item.image]}
                  fallbackSrc={fallbackImg}
                  alt={item.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-x-0 bottom-0 p-2 sm:p-2.5 bg-gradient-to-t from-slate-950/85 via-slate-950/35 to-transparent">
                  <p className="text-[11px] sm:text-xs font-bold text-white truncate">{item.title}</p>
                  {item.subtitle && (
                    <p className="text-[9.5px] sm:text-[10px] text-amber-300 font-medium truncate">
                      {item.subtitle}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </motion.div>

          {/* Track 2: Slides Horizontally Right with Responsive Card Sizing & Spacing */}
          <motion.div
            animate={{ x: ['-36%', '0%', '-36%'] }}
            transition={{ duration: 26, repeat: Infinity, ease: 'easeInOut' }}
            className="flex items-center gap-4 sm:gap-8"
          >
            {[...row2, ...row2].map((item, idx) => (
              <div
                key={`r2-${idx}`}
                className="relative w-32 sm:w-48 md:w-52 aspect-square rounded-xl sm:rounded-2xl overflow-hidden border-2 border-white dark:border-slate-800 bg-slate-200 dark:bg-slate-900 shadow-md shrink-0"
              >
                <OptimizedImage
                  src={item.image || fallbackImg}
                  webpSrc={webpMap[item.image]}
                  fallbackSrc={fallbackImg}
                  alt={item.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-x-0 bottom-0 p-2 sm:p-2.5 bg-gradient-to-t from-slate-950/85 via-slate-950/35 to-transparent">
                  <p className="text-[11px] sm:text-xs font-bold text-white truncate">{item.title}</p>
                  {item.subtitle && (
                    <p className="text-[9.5px] sm:text-[10px] text-amber-300 font-medium truncate">
                      {item.subtitle}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </motion.div>

          {/* Track 3: Slides Horizontally Left with Responsive Card Sizing & Spacing */}
          <motion.div
            animate={{ x: ['-12%', '-42%', '-12%'] }}
            transition={{ duration: 28, repeat: Infinity, ease: 'easeInOut' }}
            className="flex items-center gap-4 sm:gap-8"
          >
            {[...row3, ...row3].map((item, idx) => (
              <div
                key={`r3-${idx}`}
                className="relative w-32 sm:w-48 md:w-52 aspect-square rounded-xl sm:rounded-2xl overflow-hidden border-2 border-white dark:border-slate-800 bg-slate-200 dark:bg-slate-900 shadow-md shrink-0"
              >
                <OptimizedImage
                  src={item.image || fallbackImg}
                  webpSrc={webpMap[item.image]}
                  fallbackSrc={fallbackImg}
                  alt={item.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-x-0 bottom-0 p-2 sm:p-2.5 bg-gradient-to-t from-slate-950/85 via-slate-950/35 to-transparent">
                  <p className="text-[11px] sm:text-xs font-bold text-white truncate">{item.title}</p>
                  {item.subtitle && (
                    <p className="text-[9.5px] sm:text-[10px] text-amber-300 font-medium truncate">
                      {item.subtitle}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </motion.div>
        </motion.div>
      </div>
    </div>
  );
}

/* ============================================================================
   4. Clean, Uncrowded, Original 10-Second School Journey Scene
      - Adaptive stage layout for Mobile (< 560px) vs Tablet/Desktop (>= 560px)
        so the School Bus, School Building, and Official Logo remain large,
        crisp, and perfectly aligned on every device screen
      - Wide open scenic sky & road (NO crowded buildings blocking the road)
      - ZERO Pause/Restart buttons or redundant bottom cards
      - Real Transparent School Logo (<BrandLogoImg />) prominently displayed
        on BOTH the Shikshantar Academy School Building AND the School Bus
      - Smooth 10-second continuous bus journey from 2072 B.S. to the School
   ============================================================================ */
const JOURNEY_TRAVEL_MS = 10000;
const JOURNEY_PAUSE_MS = 2200;
const JOURNEY_CYCLE_MS = JOURNEY_TRAVEL_MS + JOURNEY_PAUSE_MS;

function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

export function SchoolJourneyBusScene({ estYear = '2072' }: { estYear?: string | number }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(920);
  const [progress, setProgress] = useState(0);
  const [isMoving, setIsMoving] = useState(true);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const w = el.clientWidth;
      if (w > 0) setContainerWidth(w);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let rafId: number;
    const start = performance.now();

    const loop = (now: number) => {
      const elapsed = (now - start) % JOURNEY_CYCLE_MS;
      if (elapsed <= JOURNEY_TRAVEL_MS) {
        const raw = elapsed / JOURNEY_TRAVEL_MS;
        setProgress(easeInOutQuad(raw));
        setIsMoving(raw > 0.01 && raw < 0.99);
      } else {
        setProgress(1);
        setIsMoving(false);
      }
      rafId = requestAnimationFrame(loop);
    };

    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, []);

  // Adaptive virtual stage so mobile phones get 2x larger, clearer bus & school elements
  const isCompact = containerWidth < 560;
  const stageWidth = isCompact ? 540 : 920;
  const stageHeight = isCompact ? 245 : 270;
  const scale = Math.min(1, containerWidth / stageWidth);
  const scaledHeight = Math.max(145, Math.round(stageHeight * scale));
  const roadHeightPx = Math.round(50 * scale);

  // Bus travel range tailored to stageWidth
  const busStartX = isCompact ? 10 : 24;
  const busEndX = isCompact ? 112 : 405;
  const busX = busStartX + progress * (busEndX - busStartX);
  const wheelDeg = progress * 360 * 6;

  const milestones = isCompact
    ? [
        { x: 138, year: '2076 B.S.', threshold: 0.35 },
        { x: 228, year: '2079 B.S.', threshold: 0.7 },
      ]
    : [
        { x: 185, year: '2072 B.S.', threshold: 0.22 },
        { x: 330, year: '2076 B.S.', threshold: 0.48 },
        { x: 475, year: '2079 B.S.', threshold: 0.74 },
      ];

  const schoolLeftPx = isCompact ? 306 : 648;
  const schoolWidthPx = isCompact ? 222 : 246;
  const busWidthPx = isCompact ? 184 : 238;

  return (
    <div className="mt-7 sm:mt-9 rounded-2xl sm:rounded-3xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-gradient-to-b from-[#bae6fd] via-[#e0f2fe] to-[#ecfdf5] dark:from-[#061325] dark:via-[#0c213a] dark:to-[#0d2224] shadow-md select-none">
      <div
        ref={containerRef}
        className="relative w-full overflow-hidden flex justify-center items-end"
        style={{ height: `${scaledHeight}px` }}
      >
        {/* ====================================================================
            1. WIDE OPEN SKY, WARM SUN, NATURAL CUMULUS CLOUDS & DISTANT HILLS
           ==================================================================== */}
        <div className="absolute inset-0 pointer-events-none overflow-hidden">
          {/* Warm Morning Sun */}
          <div className="absolute top-3 sm:top-5 left-[8%] w-10 h-10 sm:w-14 sm:h-14 flex items-center justify-center">
            <div className="absolute inset-0 rounded-full bg-amber-300/30 blur-xl" />
            <div className="w-6 h-6 sm:w-9 sm:h-9 rounded-full bg-gradient-to-br from-white via-yellow-100 to-amber-300 shadow-[0_0_24px_rgba(251,191,36,0.85)]" />
          </div>

          {/* Fluffy Multi-Lobed SVG Cumulus Clouds */}
          <motion.div
            animate={{ x: [-160, 960] }}
            transition={{ repeat: Infinity, duration: 74, ease: 'linear' }}
            className="absolute top-2.5 sm:top-4 left-0 opacity-90 dark:opacity-25"
          >
            <svg viewBox="0 0 220 82" fill="none" className="w-24 h-10 sm:w-36 sm:h-14">
              <path
                d="M36 68H184C198 68 208 59 208 48C208 38 199 30 187 29C182 15 167 6 149 6C134 6 121 13 114 24C107 18 97 14 86 14C67 14 52 27 49 44C35 45 24 53 24 62C24 66 29 68 36 68Z"
                fill="#CBD5E1"
                fillOpacity="0.4"
              />
              <path
                d="M32 64H182C196 64 206 55 206 44C206 34 197 26 185 25C180 11 165 2 147 2C132 2 119 9 112 20C105 14 95 10 84 10C65 10 50 23 47 40C33 41 22 49 22 58C22 62 26 64 32 64Z"
                fill="#FFFFFF"
              />
            </svg>
          </motion.div>

          <motion.div
            animate={{ x: [960, -180] }}
            transition={{ repeat: Infinity, duration: 92, ease: 'linear' }}
            className="absolute top-7 sm:top-10 left-0 opacity-80 dark:opacity-20"
          >
            <svg viewBox="0 0 220 82" fill="none" className="w-28 h-11 sm:w-40 sm:h-15">
              <path
                d="M32 64H182C196 64 206 55 206 44C206 34 197 26 185 25C180 11 165 2 147 2C132 2 119 9 112 20C105 14 95 10 84 10C65 10 50 23 47 40C33 41 22 49 22 58C22 62 26 64 32 64Z"
                fill="#FFFFFF"
              />
            </svg>
          </motion.div>

          {/* Soft Green Horizon Hills aligned dynamically to roadHeightPx */}
          <svg
            viewBox="0 0 1200 100"
            preserveAspectRatio="none"
            style={{ bottom: `${Math.max(20, roadHeightPx - 4)}px` }}
            className="absolute left-0 right-0 w-full h-14 sm:h-22 text-emerald-700/15 dark:text-emerald-950/45 fill-current"
          >
            <path d="M0,88 Q200,36 440,78 T860,48 T1200,72 L1200,100 L0,100 Z" />
          </svg>

          {/* Clean Full-Width Road & Grass Verge */}
          <div
            className="absolute bottom-0 left-0 right-0 bg-gradient-to-b from-[#475569] via-[#334155] to-[#1e293b]"
            style={{ height: `${roadHeightPx}px` }}
          >
            <div
              className="w-full bg-gradient-to-b from-emerald-600/80 via-slate-300 to-slate-400 dark:from-emerald-800 dark:via-slate-600 dark:to-slate-700 border-b border-slate-600"
              style={{ height: `${Math.max(4, Math.round(10 * scale))}px` }}
            />
            <div className="absolute top-[60%] left-0 right-0 h-0.5 border-t border-dashed border-amber-300/65" />
          </div>
        </div>

        {/* ====================================================================
            2. RESPONSIVE SCALED STAGE (Open Road + Real School Logos)
           ==================================================================== */}
        <div
          style={{
            width: `${stageWidth}px`,
            height: `${stageHeight}px`,
            transform: `scale(${scale})`,
            transformOrigin: 'bottom center',
          }}
          className="relative shrink-0 pointer-events-none"
        >
          {/* ----------------------------------------------------------------
              A. LEFT DEPARTURE MARKER: ESTD. 2072 B.S. WITH OFFICIAL LOGO
             ---------------------------------------------------------------- */}
          <div
            style={{ left: isCompact ? '12px' : '28px' }}
            className="absolute bottom-[50px] z-10 flex flex-col items-center"
          >
            <div className="px-2.5 py-1.5 rounded-xl bg-[#0A223D] border-2 border-amber-400 shadow-md flex items-center gap-2">
              <div className="w-5 h-5 sm:w-6 sm:h-6 rounded-full bg-white p-0.5 shrink-0 overflow-hidden shadow-2xs">
                <BrandLogoImg className="w-full h-full object-contain" />
              </div>
              <div className="text-left leading-tight">
                <div className="text-[8.5px] font-black tracking-wider text-amber-300 uppercase">
                  ESTD. {estYear} B.S.
                </div>
                <div className="text-[7px] font-bold text-white">Bastipur, Siraha</div>
              </div>
            </div>
            <div className="w-1.5 h-10 bg-gradient-to-b from-amber-500 to-slate-600" />
            <div className="w-6 h-1.5 rounded-t-xs bg-slate-700" />
          </div>

          {/* ----------------------------------------------------------------
              B. OPEN SCENIC BOULEVARD TREES & SUBTLE ROADSIDE YEAR STONES
             ---------------------------------------------------------------- */}
          {milestones.map((stone, idx) => {
            const passed = progress >= stone.threshold;
            return (
              <React.Fragment key={stone.year}>
                {/* Natural Campus Tree */}
                <div
                  style={{ left: `${stone.x - (isCompact ? 30 : 42)}px` }}
                  className="absolute bottom-[50px] z-8 flex flex-col items-center"
                >
                  <motion.div
                    animate={{ rotate: [-1.5, 1.5, -1.5] }}
                    transition={{ repeat: Infinity, duration: 4.5 + idx, ease: 'easeInOut' }}
                    className="w-10 h-10 rounded-full bg-gradient-to-br from-emerald-400 via-emerald-600 to-green-800 shadow-sm -mb-2 z-10"
                  />
                  <div className="w-2 h-9 bg-amber-950 rounded-t-xs" />
                </div>

                {/* Clean Low-Profile Milestone Stone along the Curb */}
                <div
                  style={{ left: `${stone.x}px` }}
                  className="absolute bottom-[50px] z-9 flex flex-col items-center"
                >
                  <div
                    className={`px-2 py-0.5 rounded-full border text-[8px] font-black tracking-wider transition-colors duration-500 ${
                      passed
                        ? 'bg-[#0A223D] text-amber-300 border-amber-400 shadow-xs'
                        : 'bg-white/85 dark:bg-slate-900/85 text-slate-600 dark:text-slate-300 border-slate-300'
                    }`}
                  >
                    {stone.year}
                  </div>
                  <div className="w-1 h-4 bg-slate-500" />
                </div>
              </React.Fragment>
            );
          })}

          {/* ----------------------------------------------------------------
              C. RIGHT DESTINATION: SHIKSHANTAR ACADEMY SCHOOL BUILDING
                 WITH LARGE OFFICIAL TRANSPARENT SCHOOL LOGO (<BrandLogoImg />)
             ---------------------------------------------------------------- */}
          <div
            style={{ left: `${schoolLeftPx}px`, width: `${schoolWidthPx}px` }}
            className="absolute bottom-[50px] z-12 flex flex-col items-center"
          >
            {/* Waving School Flag on Roof */}
            <div className="flex items-start justify-center mb-[-1px]">
              <div className="w-0.5 h-7 bg-slate-700 dark:bg-slate-300" />
              <motion.div
                animate={{ skewY: [0, 4, -3, 0] }}
                transition={{ duration: 2.5, repeat: Infinity, ease: 'easeInOut' }}
                className="w-7 h-4 bg-gradient-to-r from-[#991B1B] via-red-700 to-amber-500 rounded-r-xs shadow-xs origin-left"
              />
            </div>

            {/* Classical Crimson & Gold Roof Pediment */}
            <div className="w-[103%] h-5 bg-gradient-to-b from-[#991B1B] to-[#7F1D1D] rounded-t-xl border-b-2 border-amber-400 shadow-md flex items-center justify-between px-3">
              <span className="text-[7.5px] font-black tracking-[0.14em] text-amber-200 uppercase">
                ESTD. {estYear} B.S.
              </span>
              <span className="text-[7.5px] font-black tracking-[0.14em] text-amber-200 uppercase">
                BASTIPUR, SIRAHA
              </span>
            </div>

            {/* Main School Building Facade */}
            <div className="w-full h-[138px] bg-gradient-to-b from-[#FFFDF8] via-[#F8FAFC] to-[#E2E8F0] dark:from-slate-800 dark:to-slate-900 border-x-2 border-b border-amber-500/60 dark:border-slate-700 shadow-2xl flex flex-col justify-between p-2.5 relative">
              {/* Prominent Official School Signboard with Large Transparent School Logo */}
              <div className="w-full bg-[#0A223D] border-2 border-amber-400 rounded-xl py-1.5 px-2 flex items-center justify-center gap-2 shadow-md">
                <div className="w-7 h-7 rounded-full bg-white p-0.5 ring-2 ring-amber-300 shrink-0 overflow-hidden shadow-xs flex items-center justify-center">
                  <BrandLogoImg className="w-full h-full object-contain" />
                </div>
                <div className="text-left leading-tight">
                  <div className="text-[9.5px] font-black tracking-wider text-amber-300 uppercase">
                    SHIKSHANTAR ACADEMY
                  </div>
                  <div className="text-[6.5px] font-bold tracking-widest text-sky-200 uppercase">
                    Karjanha-05, Bastipur · Est. {estYear} B.S.
                  </div>
                </div>
              </div>

              {/* Upper Classroom Windows */}
              <div className="grid grid-cols-5 gap-1.5 px-1">
                {[0, 1, 2, 3, 4].map((w) => (
                  <div
                    key={w}
                    className="h-6 rounded-xs bg-sky-200/90 dark:bg-sky-900/70 border border-[#1B4F72]/45 dark:border-sky-400/35 grid grid-cols-2 gap-[1px] p-[1px]"
                  >
                    <div className="bg-white/60 dark:bg-sky-300/25" />
                    <div className="bg-white/60 dark:bg-sky-300/25" />
                  </div>
                ))}
              </div>

              {/* Ground Floor Wings & Central Campus Archway Entrance */}
              <div className="flex items-end justify-between px-2">
                <div className="w-11 h-8 rounded-xs bg-sky-100 dark:bg-slate-800 border border-[#1B4F72]/40 grid grid-cols-2 gap-[1px] p-[1px] mb-0.5">
                  <div className="bg-white/70 dark:bg-sky-300/20" />
                  <div className="bg-white/70 dark:bg-sky-300/20" />
                </div>

                {/* Central Archway Gate */}
                <div className="w-[58px] h-11 bg-[#0A223D] rounded-t-2xl border-t-2 border-x-2 border-amber-400 flex items-end justify-center overflow-hidden shadow-inner">
                  <div className="w-9 h-8 bg-gradient-to-t from-amber-300/55 to-amber-100/20 rounded-t-xl border-x border-t border-amber-300/60" />
                </div>

                <div className="w-11 h-8 rounded-xs bg-sky-100 dark:bg-slate-800 border border-[#1B4F72]/40 grid grid-cols-2 gap-[1px] p-[1px] mb-0.5">
                  <div className="bg-white/70 dark:bg-sky-300/20" />
                  <div className="bg-white/70 dark:bg-sky-300/20" />
                </div>
              </div>
            </div>
          </div>

          {/* ----------------------------------------------------------------
              D. SHIKSHANTAR ACADEMY SCHOOL BUS (10-SECOND SMOOTH TRAVEL)
                 WITH REAL TRANSPARENT SCHOOL LOGO (<BrandLogoImg />) ON SIDE
             ---------------------------------------------------------------- */}
          <div
            style={{
              width: `${busWidthPx}px`,
              transform: `translate3d(${busX}px, 0, 0)`,
            }}
            className="absolute bottom-[10px] left-0 z-20 will-change-transform"
          >
            <motion.div
              animate={isMoving ? { y: [0, -1.2, 0.4, -0.8, 0] } : { y: 0 }}
              transition={
                isMoving
                  ? { repeat: Infinity, duration: 0.65, ease: 'easeInOut' }
                  : { duration: 0.3 }
              }
              style={{ width: `${busWidthPx}px` }}
              className="relative h-[110px]"
            >
              {/* Main Yellow School Bus Body */}
              <div className="relative w-full h-[94px] rounded-2xl bg-gradient-to-b from-amber-300 via-yellow-400 to-amber-500 border-2 border-amber-700/45 shadow-xl overflow-hidden flex flex-col justify-between">
                {/* Top Roof Header Strip */}
                <div className="w-full h-4 bg-[#0A223D] px-2.5 flex items-center justify-between border-b border-amber-400/60">
                  <span className="text-[6.5px] font-black tracking-[0.12em] text-amber-300 font-mono truncate">
                    ★ ESTD. {estYear} B.S. · SHIKSHANTAR BUS ★
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    <span className="w-1.5 h-1.5 rounded-full bg-red-500" />
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-300" />
                  </div>
                </div>

                {/* Passenger Windows + Front Driver Cabin */}
                <div className="grid grid-cols-4 gap-1.5 px-2 pt-1">
                  {[0, 1, 2, 3].map((win) => (
                    <div
                      key={win}
                      className="h-7 rounded-md bg-gradient-to-b from-slate-950 to-slate-900 border border-amber-200/55 relative overflow-hidden flex items-end justify-center"
                    >
                      <div className="absolute top-0 right-0 w-4 h-7 bg-white/10 rotate-12" />
                      {win === 3 ? (
                        <div className="w-3.5 h-4 rounded-t-full bg-slate-400/45 mb-[-1px]" />
                      ) : (
                        <div className="relative flex flex-col items-center bottom-[-1px]">
                          <div className="w-3.5 h-3.5 rounded-full bg-gradient-to-b from-[#fcdcb2] to-[#fbc38d] border-t-[2.5px] border-[#1a1310]" />
                          <div className="w-3.5 h-1.5 bg-[#1e3a8a] rounded-t-xs" />
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {/* Prominent Side Branding Strip with Official Transparent School Logo */}
                <div className="w-full h-8 bg-[#0A223D] border-y border-amber-400/75 px-2 flex items-center justify-center gap-1.5 shadow-inner">
                  <div className="w-5.5 h-5.5 rounded-full bg-white p-0.5 ring-1 ring-amber-300 shrink-0 overflow-hidden shadow-xs flex items-center justify-center">
                    <BrandLogoImg className="w-full h-full object-contain" />
                  </div>
                  <span className="text-[9.5px] font-black tracking-[0.08em] text-yellow-300 uppercase whitespace-nowrap">
                    SHIKSHANTAR ACADEMY
                  </span>
                </div>

                {/* Bumper & Headlights */}
                <div className="w-full h-2.5 bg-gradient-to-r from-slate-800 via-slate-900 to-slate-800 flex items-center justify-between px-3">
                  <div className="w-2.5 h-1.5 rounded-xs bg-rose-500" />
                  <div className="w-4 h-1.5 rounded-xs bg-yellow-100 shadow-[0_0_12px_rgba(253,224,71,0.95)]" />
                </div>
              </div>

              {/* Rotating Front & Rear Bus Wheels */}
              <div className="w-full flex justify-between px-6 -mt-3 relative z-10">
                {[0, 1].map((w) => (
                  <div
                    key={w}
                    style={{ transform: `rotate(${wheelDeg}deg)` }}
                    className="w-7.5 h-7.5 rounded-full bg-gradient-to-b from-[#111827] to-[#1f2937] border-[3px] border-[#374151] flex items-center justify-center shadow-lg"
                  >
                    <div className="w-3.5 h-3.5 rounded-full bg-gradient-to-br from-slate-200 via-slate-400 to-slate-300 border border-dashed border-slate-600 flex items-center justify-center">
                      <div className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                    </div>
                  </div>
                ))}
              </div>
            </motion.div>
          </div>
        </div>
      </div>
    </div>
  );
}
