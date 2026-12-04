import { Helmet } from 'react-helmet-async';
import { Link } from 'react-router-dom';
import {
  Target, Eye, History as HistoryIcon, Edit2, Save, X,
  MapPin, Quote, Award, School, ShieldCheck,
  Users, Calendar, ArrowRight, GraduationCap, CheckCircle2,
  BookOpen, FlaskConical, Puzzle, RotateCw
} from 'lucide-react';
import { useState, useEffect, type ComponentType } from 'react';
import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { motion } from 'motion/react';
import principalImg from '../assets/images/regenerated_image_1780334392921.jpg';
import principalImgWebp from '../assets/images/regenerated_image_1780334392921.webp';
import galleryPrincipalImg from '../assets/gallery/principal_pappu_jha.jpg';
import galleryPrincipalImgWebp from '../assets/gallery/principal_pappu_jha.webp';
import teachersGroupImg from '../assets/gallery/teacher_team.jpg';
import teachersGroupImgWebp from '../assets/gallery/teacher_team.webp';
import batch2082Img from '../assets/gallery/batch_2082.jpg';
import batch2082ImgWebp from '../assets/gallery/batch_2082.webp';
import batch2081Img from '../assets/gallery/batch_2081.jpg';
import batch2081ImgWebp from '../assets/gallery/batch_2081.webp';
import batch2080Img from '../assets/gallery/batch_2080.jpg';
import batch2080ImgWebp from '../assets/gallery/batch_2080.webp';
import batch2079Img from '../assets/gallery/batch_2079.jpg';
import batch2079ImgWebp from '../assets/gallery/batch_2079.webp';
import tiharEventImg from '../assets/gallery/event_tihar.jpg';
import tiharEventImgWebp from '../assets/gallery/event_tihar.webp';
import OptimizedImage from '../components/common/OptimizedImage';
import { computeAcademicExcellenceMetrics } from '../components/common/AcademicExcellenceBadge';
import {
  Tilt3DCard,
  StudyBookStackSvg,
  StudySpiralNotebookSvg,
  StudyJourneyWritingSvg,
  SchoolJourneyBusScene,
  UnifiedSchoolPhotoReel,
} from '../components/about/AboutVisualElements';

const transparentLogoWebp = '/logo-transparent.webp';
const transparentLogoPng = '/logo-transparent.png';
const fallbackLogo = '/logo.png';

const GALLERY_WEBP_MAP: Record<string, string> = {
  [principalImg]: principalImgWebp,
  [galleryPrincipalImg]: galleryPrincipalImgWebp,
  [teachersGroupImg]: teachersGroupImgWebp,
  [batch2082Img]: batch2082ImgWebp,
  [batch2081Img]: batch2081ImgWebp,
  [batch2080Img]: batch2080ImgWebp,
  [batch2079Img]: batch2079ImgWebp,
  [tiharEventImg]: tiharEventImgWebp,
};

const resolveGalleryPreviewImage = (
  url: string,
  meta?: { name?: string; role?: string; title?: string; year?: string }
): string => {
  if (!url) return teachersGroupImg;
  const u = url.toLowerCase();
  const contextStr = `${meta?.name || ''} ${meta?.role || ''} ${meta?.title || ''} ${meta?.year || ''}`.toLowerCase();

  if (u.includes('hxs0xbcd') || contextStr.includes('pappu') || (contextStr.includes('principal') && !contextStr.includes('staff'))) {
    return galleryPrincipalImg;
  }
  if (u.includes('km08rjz7') || contextStr.includes('team') || contextStr.includes('faculty') || contextStr.includes('staff') || contextStr.includes('group photo')) {
    return teachersGroupImg;
  }
  if (u.includes('dz9zdw6d') || contextStr.includes('2082')) return batch2082Img;
  if (u.includes('kzssh3xb') || contextStr.includes('2081')) return batch2081Img;
  if (u.includes('0qd3gt09') || contextStr.includes('2080')) return batch2080Img;
  if (u.includes('yywfn655') || contextStr.includes('2079')) return batch2079Img;
  if (u.includes('yqmyrvjy') || contextStr.includes('tihar') || contextStr.includes('deepawali') || contextStr.includes('saraswati') || contextStr.includes('sarsawati')) {
    return tiharEventImg;
  }
  if (u.includes('school-c5948.firebasestorage.app') || u.includes('ui-avatars.com') || u.includes('picsum.photos')) {
    if (contextStr.includes('teacher') || contextStr.includes('faculty')) return teachersGroupImg;
    if (contextStr.includes('batch')) return batch2082Img;
    return tiharEventImg;
  }
  return url;
};

const containerVariants = {
  hidden: { opacity: 0 },
  show: {
    opacity: 1,
    transition: {
      staggerChildren: 0.08,
      delayChildren: 0.05,
    },
  },
};

const itemVariants = {
  hidden: { opacity: 0, y: 18 },
  show: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.35,
      ease: [0.16, 1, 0.3, 1] as const,
    },
  },
};

const DEFAULT_TEACHERS = [
  { id: 1, name: 'Faculty & Teaching Team', role: 'Dedicated Educators · Playgroup to Class 10', image: teachersGroupImg, type: 'image' },
  { id: 2, name: 'Mr. Pappu Kumar Jha', role: 'Founder Principal & Academic Director', image: galleryPrincipalImg, type: 'image' },
];

const DEFAULT_BATCHES = [
  { year: 'Batch Year : 2082 B.S', image: batch2082Img, type: 'image' },
  { year: 'Batch Year : 2081 B.S', image: batch2081Img, type: 'image' },
  { year: 'Batch Year : 2080 B.S', image: batch2080Img, type: 'image' },
  { year: 'Batch Year : 2079 B.S', image: batch2079Img, type: 'image' },
];

const DEFAULT_EVENTS = [
  { title: 'Celebrating Tihar & Cultural Heritage', image: tiharEventImg, type: 'image' },
  { title: 'Saraswati Pooja 2082 B.S.', image: tiharEventImg, type: 'image' },
];

interface AcademicWingItem {
  index: string;
  title: string;
  grades: string;
  summary: string;
  backHighlight: string;
  ribbonBg: string;
  backBg: string;
  iconColor: string;
  icon: ComponentType<{ className?: string }>;
}

const ACADEMIC_WINGS: AcademicWingItem[] = [
  {
    index: '01',
    title: 'Montessori & Playgroup',
    grades: 'PG · Nursery · LKG · UKG',
    summary: 'Activity-based early childhood learning with sensory playrooms, phonics, and caring supervision.',
    backHighlight: 'Activity-first Montessori rooms with phonics, numeracy games, BALA wall art & caring guidance.',
    ribbonBg: 'bg-[#991B1B]',
    backBg: 'bg-gradient-to-br from-[#991B1B] to-[#7F1D1D]',
    iconColor: 'text-[#991B1B] dark:text-rose-400',
    icon: Puzzle,
  },
  {
    index: '02',
    title: 'Primary Schooling',
    grades: 'Classes 1 to 5',
    summary: 'Strong English-medium fundamentals following CDC Nepal standards, mental math & fluency.',
    backHighlight: 'Strong English-medium base aligned with CDC Nepal, cursive writing, mental math & moral habits.',
    ribbonBg: 'bg-[#0F766E]',
    backBg: 'bg-gradient-to-br from-[#0F766E] to-[#115E59]',
    iconColor: 'text-[#0F766E] dark:text-teal-400',
    icon: BookOpen,
  },
  {
    index: '03',
    title: 'Basic Level School',
    grades: 'Classes 6 to 8',
    summary: 'Conceptual science, mathematics, computer lab practicums & District Level Exam readiness.',
    backHighlight: 'Hands-on Science & Computer lab practicals, analytical math, and structured BLE board preparation.',
    ribbonBg: 'bg-[#D97706]',
    backBg: 'bg-gradient-to-br from-[#D97706] to-[#B45309]',
    iconColor: 'text-[#D97706] dark:text-amber-400',
    icon: FlaskConical,
  },
  {
    index: '04',
    title: 'Secondary & SEE Wing',
    grades: 'Classes 9 & 10',
    summary: 'Focused SEE board preparation with veteran teachers, weekly mock tests & personal mentoring.',
    backHighlight: '100% SEE Pass track record backed by veteran educators, weekly mock exams & personal mentoring.',
    ribbonBg: 'bg-[#1B4F72]',
    backBg: 'bg-gradient-to-br from-[#1B4F72] to-[#0A223D]',
    iconColor: 'text-[#1B4F72] dark:text-sky-400',
    icon: GraduationCap,
  },
];

function AcademicWingFlipCard({ wing }: { wing: AcademicWingItem }) {
  const [isFlipped, setIsFlipped] = useState(false);
  const Icon = wing.icon;

  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={isFlipped}
      aria-label={`${wing.title} (${wing.grades}) — flip card for details`}
      onMouseEnter={() => setIsFlipped(true)}
      onMouseLeave={() => setIsFlipped(false)}
      onClick={() => setIsFlipped((prev) => !prev)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          setIsFlipped((prev) => !prev);
        }
      }}
      className="group relative h-[255px] sm:h-[280px] w-full cursor-pointer select-none focus:outline-none"
      style={{ perspective: '680px' }}
    >
      <motion.div
        animate={{
          rotateY: isFlipped ? 180 : 0,
          rotateX: isFlipped ? 3 : 0,
          scale: isFlipped ? 1.03 : 1,
        }}
        transition={{ duration: 0.68, ease: [0.22, 1, 0.36, 1] }}
        className="relative h-full w-full"
        style={{ transformStyle: 'preserve-3d' }}
      >
        {/* Front Face */}
        <div
          className="absolute inset-0 flex flex-col justify-between rounded-2xl bg-white dark:bg-slate-950/95 border border-slate-200 dark:border-slate-800 shadow-[0_14px_30px_-10px_rgba(15,23,42,0.18)] px-4 sm:px-5 pt-4 pb-4 sm:pb-5"
          style={{
            backfaceVisibility: 'hidden',
            WebkitBackfaceVisibility: 'hidden',
            transformStyle: 'preserve-3d',
          }}
        >
          {/* Top Ribbon Tag lifted in 3D Z-space */}
          <div
            className="flex flex-col items-center text-center"
            style={{ transform: 'translateZ(26px)' }}
          >
            <div className={`w-full py-1.5 px-3 rounded-lg ${wing.ribbonBg} text-white shadow-md flex items-center justify-between text-[11px] font-bold tracking-wider uppercase`}>
              <span>{wing.index}</span>
              <span className="truncate">{wing.grades}</span>
            </div>

            <h3 className="mt-3.5 sm:mt-4 text-base font-bold text-slate-900 dark:text-white leading-snug">
              {wing.title}
            </h3>
            <p className="mt-1.5 sm:mt-2 text-xs sm:text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed line-clamp-3">
              {wing.summary}
            </p>
          </div>

          <div
            className="pt-3 flex items-center justify-between border-t border-slate-100 dark:border-slate-800/80"
            style={{ transform: 'translateZ(18px)' }}
          >
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
              <RotateCw className="w-3 h-3" />
              Tap / Hover
            </span>
            <div className={`w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800 flex items-center justify-center shadow-xs ${wing.iconColor}`}>
              <Icon className="w-4.5 h-4.5 sm:w-5 sm:h-5" />
            </div>
          </div>
        </div>

        {/* Back Face */}
        <div
          className={`absolute inset-0 flex flex-col items-center justify-center text-center rounded-2xl ${wing.backBg} text-white p-5 sm:p-6 shadow-[0_22px_40px_-10px_rgba(10,34,61,0.45)] border border-white/20`}
          style={{
            backfaceVisibility: 'hidden',
            WebkitBackfaceVisibility: 'hidden',
            transform: 'rotateY(180deg)',
            transformStyle: 'preserve-3d',
          }}
        >
          <Icon className="pointer-events-none absolute -bottom-3 -right-3 w-24 h-24 sm:w-28 sm:h-28 text-white/10 -rotate-12" />
          <div
            className="relative z-10 flex flex-col items-center"
            style={{ transform: 'translateZ(30px)' }}
          >
            <span className="text-[11px] font-mono font-bold uppercase tracking-widest text-white/80 mb-2">
              {wing.index} · {wing.title}
            </span>
            <p className="text-xs sm:text-[15px] font-bold leading-relaxed text-white">
              {wing.backHighlight}
            </p>
            <span className="mt-3.5 sm:mt-4 text-[11px] font-semibold uppercase tracking-wider text-amber-200 border-t border-white/25 pt-2 px-3">
              {wing.grades}
            </span>
          </div>
        </div>
      </motion.div>
    </div>
  );
}

const MILESTONES = [
  {
    year: '2072 B.S.',
    title: 'Foundation in Bastipur',
    desc: 'Established in Karjanha-05, Bastipur, Siraha with a commitment to bring disciplined English-medium schooling to local families.',
  },
  {
    year: '2076 B.S.',
    title: 'First SEE Merit Benchmarks',
    desc: 'Graduating cohorts achieved strong Secondary Education Examination (SEE) results, building lasting trust across Siraha.',
  },
  {
    year: '2079 B.S.',
    title: 'Science, Computer & BALA Classrooms',
    desc: 'Introduced hands-on Science & Computer labs alongside Building as a Learning Aid (BALA) visual classroom walls.',
  },
  {
    year: '2083 B.S.',
    title: 'Connected Digital School Portal',
    desc: 'Launched transparent digital fee ledgers, online result sheets, B.S. academic calendar, and direct parent notice alerts.',
  },
];

export default function About() {
  const defaultContent = {
    aboutUs:
      'Located in Karjanha-05, Bastipur, Siraha, Shikshantar Academy provides quality English-medium education from Playgroup to Class 10. We focus on academic fundamentals, discipline, and moral values in a safe and supportive learning environment.',
    mission:
      'To provide accessible, high-quality education in a safe environment, helping every student build strong academic foundations, practical skills, and good moral character.',
    vision:
      'To be a trusted school in Madhesh Province, inspiring curious minds, disciplined learning, and active community leadership.',
    history:
      'Established in 2072 B.S. in Bastipur, Siraha, Shikshantar Academy was founded to bring quality English-medium schooling to local families. Over the past decade, our students and teachers have consistently achieved top marks in board examinations and district activities.',
    principalMessage:
      'At Shikshantar Academy, we believe education should build character, knowledge, and practical skills. Our peaceful campus and caring teachers provide a supportive setting where every child can grow with confidence, discipline, and respect.',
    principalName: 'Pappu Kumar Jha',
    principalTitle: 'Founder Principal',
  };

  const [content, setContent] = useState(defaultContent);
  const [isEditing, setIsEditing] = useState(false);
  const [tempContent, setTempContent] = useState(defaultContent);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);

  const [teachersPreview, setTeachersPreview] = useState<any[]>(DEFAULT_TEACHERS);
  const [batchesPreview, setBatchesPreview] = useState<any[]>(DEFAULT_BATCHES);
  const [eventsPreview, setEventsPreview] = useState<any[]>(DEFAULT_EVENTS);
  const [homeStats, setHomeStats] = useState({
    statsEstYear: '2072 B.S.',
    excellenceYearsOverride: '',
    statsTeachers: '20',
    statsStudents: '200+',
  });

  const { isAuthenticated, userRole } = useAuth();
  const isAdmin = isAuthenticated && userRole === 'admin';

  useEffect(() => {
    const loadLocalData = () => {
      const rawData = localStorage.getItem('school_about_v3');
      if (rawData) {
        try {
          const parsed = JSON.parse(rawData);
          const merged = { ...defaultContent, ...parsed };
          setContent(merged);
          setTempContent(merged);
        } catch (e) {
          console.error('Failed to parse about page content:', e);
        }
      }
    };

    loadLocalData();

    // Sync live with Firestore so Admin edits appear on all mobile/desktop devices
    const unsubAbout = onSnapshot(
      doc(db, 'school_data', 'about_v3'),
      (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          const merged = {
            aboutUs: typeof data.aboutUs === 'string' && data.aboutUs.trim() ? data.aboutUs : defaultContent.aboutUs,
            mission: typeof data.mission === 'string' && data.mission.trim() ? data.mission : defaultContent.mission,
            vision: typeof data.vision === 'string' && data.vision.trim() ? data.vision : defaultContent.vision,
            history: typeof data.history === 'string' && data.history.trim() ? data.history : defaultContent.history,
            principalMessage:
              typeof data.principalMessage === 'string' && data.principalMessage.trim()
                ? data.principalMessage
                : defaultContent.principalMessage,
            principalName:
              typeof data.principalName === 'string' && data.principalName.trim()
                ? data.principalName
                : defaultContent.principalName,
            principalTitle:
              typeof data.principalTitle === 'string' && data.principalTitle.trim()
                ? data.principalTitle
                : defaultContent.principalTitle,
          };
          setContent(merged);
          setTempContent(merged);
          try {
            localStorage.setItem('school_about_v3', JSON.stringify(merged));
          } catch {}
        }
      },
      (err) => {
        console.warn('About: Firestore about_v3 listener fallback to localStorage:', err?.message);
      }
    );

    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === 'school_about_v3') {
        loadLocalData();
      }
    };

    window.addEventListener('storage', handleStorageChange);
    return () => {
      unsubAbout();
      window.removeEventListener('storage', handleStorageChange);
    };
  }, []);

  useEffect(() => {
    const unsubGallery = onSnapshot(
      doc(db, 'school_data', 'gallery'),
      (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          if (Array.isArray(data.teachers) && data.teachers.length > 0) {
            setTeachersPreview(
              data.teachers.map((t: any) => ({
                ...t,
                image: resolveGalleryPreviewImage(t.image, { name: t.name, role: t.role }),
              }))
            );
          } else {
            setTeachersPreview(DEFAULT_TEACHERS);
          }

          if (Array.isArray(data.batches) && data.batches.length > 0) {
            setBatchesPreview(
              data.batches.map((b: any) => ({
                ...b,
                image: resolveGalleryPreviewImage(b.image, { year: b.year }),
              }))
            );
          } else {
            setBatchesPreview(DEFAULT_BATCHES);
          }

          if (Array.isArray(data.events) && data.events.length > 0) {
            setEventsPreview(
              data.events.map((ev: any) => ({
                ...ev,
                image: resolveGalleryPreviewImage(ev.image, { title: ev.title }),
              }))
            );
          } else {
            setEventsPreview(DEFAULT_EVENTS);
          }
        }
      },
      (err) => {
        console.warn('About: gallery preview listener warning:', err?.message);
      }
    );

    const unsubHome = onSnapshot(
      doc(db, 'settings', 'home_content'),
      (docSnap) => {
        if (docSnap.exists()) {
          const d = docSnap.data();
          setHomeStats({
            statsEstYear: d.statsEstYear || '2072 B.S.',
            excellenceYearsOverride: d.excellenceYearsOverride || '',
            statsTeachers: d.statsTeachers || '20',
            statsStudents: d.statsStudents || '200+',
          });
        }
      },
      (err) => {
        console.warn('About: home_content listener warning:', err?.message);
      }
    );

    return () => {
      unsubGallery();
      unsubHome();
    };
  }, []);

  const handleSave = async () => {
    setContent(tempContent);
    try {
      localStorage.setItem('school_about_v3', JSON.stringify(tempContent));
    } catch {}
    setIsEditing(false);
    try {
      await setDoc(
        doc(db, 'school_data', 'about_v3'),
        {
          ...tempContent,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
      setSaveFeedback('About Us content saved and synced across all devices.');
      setTimeout(() => setSaveFeedback(null), 4000);
    } catch (err) {
      console.error('Failed to sync About content to Firestore:', err);
    }
  };

  const handleCancel = () => {
    setTempContent(content);
    setIsEditing(false);
  };

  const excellenceMetrics = computeAcademicExcellenceMetrics({
    statsEstYear: homeStats.statsEstYear,
    excellenceYearsOverride: homeStats.excellenceYearsOverride,
  });

  const visibleTeachers = teachersPreview.slice(0, 3);
  const visibleBatches = batchesPreview.slice(0, 4);
  const visibleEvents = eventsPreview.slice(0, 3);

  // Combine ALL available images (Teachers + SEE Batches + Events + Principal) into ONE unified photo reel
  const unifiedReelPhotos = [
    ...teachersPreview.map((t, i) => ({
      id: `t-${i}`,
      title: t.name || 'Faculty Member',
      subtitle: t.role || 'Shikshantar Academy Faculty',
      image: t.image || teachersGroupImg,
    })),
    ...batchesPreview.map((b, i) => ({
      id: `b-${i}`,
      title: b.year || 'Graduating SEE Batch',
      subtitle: 'Shikshantar Academy SEE Cohort',
      image: b.image || batch2082Img,
    })),
    ...eventsPreview.map((ev, i) => ({
      id: `e-${i}`,
      title: ev.title || 'School Celebration',
      subtitle: 'Cultural & Academic Life',
      image: ev.image || tiharEventImg,
    })),
    {
      id: 'p-founder',
      title: content.principalName || 'Mr. Pappu Kumar Jha',
      subtitle: content.principalTitle || 'Founder Principal',
      image: principalImg,
    },
  ];

  return (
    <motion.div
      initial="hidden"
      animate="show"
      variants={containerVariants}
      className="flex flex-col w-full max-w-7xl mx-auto pb-16 sm:pb-20 px-3.5 sm:px-6 lg:px-8 space-y-8 sm:space-y-14 overflow-x-hidden"
    >
      <Helmet>
        <title>About Shikshantar Academy School | Bastipur, Karjanha, Siraha</title>
        <meta
          name="description"
          content="Learn about Shikshantar Academy School in Bastipur, Karjanha-05, Siraha. Founded by Principal Pappu Kumar Jha, offering English-medium education from Playgroup to Class 10."
        />
        <link rel="canonical" href="https://www.shikshantaracademy.edu.np/about" />
      </Helmet>

      {/* Admin Edit Toolbar */}
      {isAdmin && (
        <motion.div variants={itemVariants} className="flex flex-col sm:flex-row sm:items-center justify-end gap-2.5 w-full pt-2">
          {saveFeedback && (
            <div className="px-4 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs font-semibold">
              {saveFeedback}
            </div>
          )}
          {isEditing ? (
            <div className="flex flex-wrap gap-2.5 bg-white dark:bg-slate-900 p-2 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm self-end">
              <button
                onClick={handleSave}
                className="bg-emerald-600 hover:bg-emerald-700 text-white px-4 sm:px-5 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider flex items-center gap-2 transition-colors cursor-pointer"
              >
                <Save className="w-4 h-4" /> Save Changes
              </button>
              <button
                onClick={handleCancel}
                className="bg-rose-50 dark:bg-rose-950/30 hover:bg-rose-100 dark:hover:bg-rose-950/50 border border-rose-200 dark:border-rose-900/50 text-rose-600 dark:text-rose-400 px-4 sm:px-5 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider flex items-center gap-2 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" /> Cancel
              </button>
            </div>
          ) : (
            <button
              onClick={() => setIsEditing(true)}
              className="self-end bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 text-white px-4 sm:px-5 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider flex items-center gap-2 shadow-sm transition-colors cursor-pointer"
            >
              <Edit2 className="w-4 h-4 text-amber-400" /> Edit Page Content
            </button>
          )}
        </motion.div>
      )}

      {/* 1. Institutional Hero & Key Figures */}
      <motion.section
        initial={{ opacity: 0, y: 16 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, margin: '-40px' }}
        transition={{ duration: 0.48, ease: [0.16, 1, 0.3, 1] }}
        className="bg-white dark:bg-slate-900 rounded-2xl sm:rounded-3xl p-5 sm:p-10 lg:p-14 border border-slate-200 dark:border-slate-800 shadow-sm relative overflow-hidden"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 -right-24 w-80 h-80 rounded-full bg-amber-400/10 dark:bg-amber-500/10 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 -left-24 w-72 h-72 rounded-full bg-[#1B4F72]/10 dark:bg-sky-500/10 blur-3xl"
        />
        <div className="relative z-10 grid grid-cols-1 lg:grid-cols-12 gap-7 sm:gap-8 lg:gap-12 items-center">
          <div className="lg:col-span-7 space-y-4 sm:space-y-5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400">
              <span className="text-[#1B4F72] dark:text-amber-400 font-bold">
                Estd. {excellenceMetrics.estYear} B.S.
              </span>
              <span aria-hidden="true">·</span>
              <span>{excellenceMetrics.yearsOfExcellence} Years of Academic Excellence</span>
              <span aria-hidden="true">·</span>
              <span>Karjanha-05, Bastipur, Siraha</span>
            </div>

            <h1 className="text-2xl sm:text-4xl lg:text-5xl font-display font-black leading-[1.14] bg-gradient-to-r from-[#0A223D] via-[#1B4F72] to-[#B45309] dark:from-amber-200 dark:via-yellow-400 dark:to-sky-300 bg-clip-text text-transparent tracking-tight text-balance">
              Shikshantar Academy
            </h1>

            <p className="text-sm sm:text-lg font-serif italic text-[#991b1b] dark:text-amber-400">
              “A School For Inspiring Minds”
            </p>

            {isEditing ? (
              <textarea
                className="w-full text-sm sm:text-base text-slate-700 dark:text-slate-200 leading-relaxed p-3.5 sm:p-4 border-2 border-indigo-300 dark:border-indigo-700 rounded-2xl focus:ring-4 focus:ring-indigo-100 dark:focus:ring-indigo-950/50 focus:bg-white dark:focus:bg-slate-950 focus:outline-none transition-all resize-y min-h-[140px] font-medium"
                value={tempContent.aboutUs}
                onChange={(e) => setTempContent({ ...tempContent, aboutUs: e.target.value })}
              />
            ) : (
              <p className="text-sm sm:text-base md:text-[17px] text-slate-600 dark:text-slate-300 leading-relaxed max-w-2xl">
                {content.aboutUs}
              </p>
            )}

            <div className="pt-1.5 sm:pt-2 flex flex-col sm:flex-row flex-wrap gap-2.5 sm:gap-3 items-stretch sm:items-center">
              <Link
                to="/admission"
                className="group relative overflow-hidden inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-[#1B4F72] hover:bg-[#F0A500] text-white hover:text-slate-950 rounded-xl text-xs font-bold uppercase tracking-wider shadow-sm hover:shadow-[0_8px_20px_rgba(240,165,0,0.35)] hover:-translate-y-0.5 transition-all duration-300 whitespace-nowrap"
              >
                <span className="pointer-events-none absolute inset-0 bg-gradient-to-r from-transparent via-white/25 to-transparent -translate-x-full group-hover:translate-x-full transition-transform duration-700" />
                <span className="relative z-10">Admissions & Enrollment</span>
                <ArrowRight className="relative z-10 w-4 h-4 group-hover:translate-x-1 transition-transform" />
              </Link>
              <Link
                to="/facilities"
                className="group relative overflow-hidden inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-slate-100 hover:bg-[#1B4F72] dark:bg-slate-800 dark:hover:bg-[#F0A500] text-slate-800 hover:text-white dark:text-slate-100 dark:hover:text-slate-950 border border-slate-200 dark:border-slate-700 hover:border-[#1B4F72] dark:hover:border-[#F0A500] rounded-xl text-xs font-bold uppercase tracking-wider hover:-translate-y-0.5 transition-all duration-300 whitespace-nowrap"
              >
                Explore School Facilities
              </Link>
              <a
                href="https://maps.app.goo.gl/Ykri7uu78Y22NVjd6"
                target="_blank"
                rel="noopener noreferrer"
                className="group inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-200/70 sm:border-transparent hover:border-amber-400/60 hover:bg-amber-50 dark:border-slate-800 dark:hover:bg-amber-950/40 text-slate-600 dark:text-slate-300 hover:text-[#991B1B] dark:hover:text-amber-300 text-xs font-semibold transition-all duration-200 whitespace-nowrap"
              >
                <MapPin className="h-4 w-4 text-amber-600 dark:text-amber-400 group-hover:scale-110 transition-transform" />
                View School on Map
              </a>
            </div>
          </div>

          {/* 3D Interactive Tilt Institutional Crest */}
          <div className="lg:col-span-5 flex flex-col items-center justify-center">
            <Tilt3DCard intensity={10} className="w-48 h-48 sm:w-72 sm:h-72 lg:w-80 lg:h-80">
              <div
                className="group relative w-full h-full rounded-2xl sm:rounded-3xl bg-gradient-to-br from-slate-50 via-white to-amber-50/40 dark:from-slate-950/80 dark:via-slate-900 dark:to-slate-950/60 border border-slate-200 dark:border-slate-800 hover:border-amber-400/60 flex items-center justify-center p-5 sm:p-6 shadow-md hover:shadow-2xl transition-all duration-300"
                style={{ transformStyle: 'preserve-3d' }}
              >
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-6 rounded-full bg-amber-400/15 blur-2xl opacity-60 group-hover:opacity-100 transition-opacity duration-300"
                />
                <img
                  src={transparentLogoWebp}
                  alt="Shikshantar Academy Crest"
                  referrerPolicy="no-referrer"
                  style={{ transform: 'translateZ(28px)' }}
                  className="relative z-10 w-full h-full object-contain drop-shadow-[0_18px_28px_rgba(15,23,42,0.24)] select-none pointer-events-none"
                  onError={(e) => {
                    const target = e.currentTarget;
                    if (target.src.endsWith(transparentLogoWebp)) {
                      target.src = transparentLogoPng;
                    } else if (target.src.endsWith(transparentLogoPng)) {
                      target.src = fallbackLogo;
                    }
                  }}
                />
              </div>
            </Tilt3DCard>
          </div>
        </div>

        {/* Key Institutional Figures Strip */}
        <div className="relative z-10 mt-7 sm:mt-10 pt-6 sm:pt-8 border-t border-slate-200 dark:border-slate-800 grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-6">
          <div className="group relative overflow-hidden p-3.5 sm:p-4 rounded-2xl bg-slate-50/70 dark:bg-slate-950/40 border border-slate-200/60 dark:border-slate-800/80 hover:border-[#1B4F72]/40 dark:hover:border-amber-400/40 transition-colors duration-300">
            <span className="pointer-events-none absolute top-0 left-0 right-0 h-0.5 bg-gradient-to-r from-[#1B4F72] to-amber-500 origin-left scale-x-0 group-hover:scale-x-100 transition-transform duration-300" />
            <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400">Established</p>
            <p className="text-lg sm:text-3xl font-display font-black text-slate-900 dark:text-white mt-1 tabular-nums origin-left group-hover:scale-[1.03] transition-transform duration-200">
              {excellenceMetrics.estYear} B.S.
            </p>
            <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 mt-0.5 sm:mt-1">
              {excellenceMetrics.yearsOfExcellence} Years in Karjanha
            </p>
          </div>
          <div className="group relative overflow-hidden p-3.5 sm:p-4 rounded-2xl bg-slate-50/70 dark:bg-slate-950/40 border border-slate-200/60 dark:border-slate-800/80 hover:border-[#0F766E]/40 dark:hover:border-teal-400/40 transition-colors duration-300">
            <span className="pointer-events-none absolute top-0 left-0 right-0 h-0.5 bg-gradient-to-r from-[#0F766E] to-emerald-400 origin-left scale-x-0 group-hover:scale-x-100 transition-transform duration-300" />
            <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400">Academic Programs</p>
            <p className="text-lg sm:text-3xl font-display font-black text-slate-900 dark:text-white mt-1 tabular-nums origin-left group-hover:scale-[1.03] transition-transform duration-200">
              PG — Class 10
            </p>
            <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 mt-0.5 sm:mt-1">
              English Medium · CDC Nepal
            </p>
          </div>
          <div className="group relative overflow-hidden p-3.5 sm:p-4 rounded-2xl bg-slate-50/70 dark:bg-slate-950/40 border border-slate-200/60 dark:border-slate-800/80 hover:border-[#991B1B]/40 dark:hover:border-rose-400/40 transition-colors duration-300">
            <span className="pointer-events-none absolute top-0 left-0 right-0 h-0.5 bg-gradient-to-r from-[#991B1B] to-amber-500 origin-left scale-x-0 group-hover:scale-x-100 transition-transform duration-300" />
            <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400">Faculty & Educators</p>
            <p className="text-lg sm:text-3xl font-display font-black text-slate-900 dark:text-white mt-1 tabular-nums origin-left group-hover:scale-[1.03] transition-transform duration-200">
              {String(homeStats.statsTeachers || '20').replace(/^20\+$/, '20')}
            </p>
            <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 mt-0.5 sm:mt-1">
              Qualified Subject Specialists
            </p>
          </div>
          <div className="group relative overflow-hidden p-3.5 sm:p-4 rounded-2xl bg-slate-50/70 dark:bg-slate-950/40 border border-slate-200/60 dark:border-slate-800/80 hover:border-amber-500/50 transition-colors duration-300">
            <span className="pointer-events-none absolute top-0 left-0 right-0 h-0.5 bg-gradient-to-r from-amber-500 to-[#1B4F72] origin-left scale-x-0 group-hover:scale-x-100 transition-transform duration-300" />
            <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-slate-400">SEE Board Track Record</p>
            <p className="text-lg sm:text-3xl font-display font-black text-[#1B4F72] dark:text-amber-400 mt-1 tabular-nums origin-left group-hover:scale-[1.03] transition-transform duration-200">
              100% Pass
            </p>
            <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 mt-0.5 sm:mt-1">
              Consistent Merit Distinctions
            </p>
          </div>
        </div>
      </motion.section>

      {/* 2. Principal's Desk / Leadership Message */}
      <motion.section
        initial={{ opacity: 0, y: 16 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, margin: '-70px' }}
        transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
        className="bg-white dark:bg-slate-900 rounded-2xl sm:rounded-3xl p-5 sm:p-10 lg:p-12 border border-slate-200 dark:border-slate-800 shadow-sm"
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-7 sm:gap-8 lg:gap-12 items-center">
          <div className="lg:col-span-4 flex flex-col items-center">
            <div className="group relative p-1.5">
              {/* Animated golden architectural corner brackets */}
              <span className="pointer-events-none absolute top-0 left-0 w-7 h-7 border-t-2 border-l-2 border-amber-500 rounded-tl-xl group-hover:-translate-x-1 group-hover:-translate-y-1 transition-transform duration-300" />
              <span className="pointer-events-none absolute bottom-0 right-0 w-7 h-7 border-b-2 border-r-2 border-[#1B4F72] dark:border-amber-400 rounded-br-xl group-hover:translate-x-1 group-hover:translate-y-1 transition-transform duration-300" />
              <div className="relative w-52 h-64 sm:w-68 sm:h-80 overflow-hidden rounded-2xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                <OptimizedImage
                  src={principalImg}
                  webpSrc={principalImgWebp}
                  alt="Principal Pappu Kumar Jha"
                  width={272}
                  height={320}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover object-[center_86%] group-hover:scale-105 transition-transform duration-500"
                />
                <div className="pointer-events-none absolute inset-0 bg-gradient-to-tr from-transparent via-white/20 to-transparent -translate-x-full group-hover:translate-x-full transition-transform duration-700" />
              </div>
            </div>

            <div className="text-center mt-3.5 sm:mt-4 w-full">
              {isEditing ? (
                <div className="space-y-2 max-w-xs mx-auto">
                  <input
                    type="text"
                    className="w-full text-base sm:text-lg font-bold text-slate-800 dark:text-white px-3 py-1.5 border-2 border-indigo-300 dark:border-indigo-700 rounded-xl focus:outline-none text-center"
                    value={tempContent.principalName}
                    onChange={(e) => setTempContent({ ...tempContent, principalName: e.target.value })}
                  />
                  <input
                    type="text"
                    className="w-full text-xs font-bold text-indigo-600 dark:text-indigo-400 px-3 py-1 border-2 border-indigo-300 dark:border-indigo-700 rounded-xl focus:outline-none text-center uppercase tracking-wider"
                    value={tempContent.principalTitle}
                    onChange={(e) => setTempContent({ ...tempContent, principalTitle: e.target.value })}
                  />
                </div>
              ) : (
                <>
                  <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">{content.principalName}</h3>
                  <p className="text-xs font-semibold text-[#1B4F72] dark:text-amber-400 mt-0.5">
                    {content.principalTitle} · Shikshantar Academy
                  </p>
                </>
              )}
            </div>
          </div>

          <div className="lg:col-span-8 flex flex-col justify-center space-y-4 sm:space-y-5">
            <p className="text-xs font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400 flex items-center gap-2">
              <Award className="w-4 h-4 shrink-0" />
              Message From Leadership
            </p>

            <h2 className="text-xl sm:text-3xl font-display font-bold text-slate-900 dark:text-white tracking-tight leading-snug text-balance">
              Educating Mind, Discipline, and Character
            </h2>

            {isEditing ? (
              <textarea
                className="w-full text-sm sm:text-base text-slate-700 dark:text-slate-300 leading-relaxed p-3.5 sm:p-4 border-2 border-indigo-300 dark:border-indigo-700 rounded-2xl focus:outline-none resize-y min-h-[140px] font-medium"
                value={tempContent.principalMessage}
                onChange={(e) => setTempContent({ ...tempContent, principalMessage: e.target.value })}
              />
            ) : (
              <blockquote className="text-sm sm:text-lg text-slate-700 dark:text-slate-200 leading-relaxed font-serif italic relative pl-3.5 sm:pl-4 border-l-2 border-amber-500/70">
                “{content.principalMessage}”
              </blockquote>
            )}

            <div className="border-t border-slate-200 dark:border-slate-800 pt-4 sm:pt-5 grid grid-cols-1 sm:grid-cols-2 gap-4 text-slate-600 dark:text-slate-400">
              <div className="group flex items-center gap-3">
                <div className="w-10 h-10 shrink-0 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-[#1B4F72] dark:text-amber-400 group-hover:scale-110 transition-transform duration-200">
                  <School className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Curriculum Affiliation</p>
                  <p className="text-xs font-bold text-slate-900 dark:text-white leading-snug">
                    Curriculum Development Centre (CDC), Gov. of Nepal
                  </p>
                </div>
              </div>
              <div className="group flex items-center gap-3">
                <div className="w-10 h-10 shrink-0 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-[#1B4F72] dark:text-amber-400 group-hover:scale-110 transition-transform duration-200">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">School Standard</p>
                  <p className="text-xs font-bold text-slate-900 dark:text-white leading-snug">
                    Safe Classrooms, BALA Learning & School Bus Network
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </motion.section>

      {/* 3. Mission & Vision (3D Tilt Cards) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5 sm:gap-6 items-stretch">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: '-70px' }}
          transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
        >
          <Tilt3DCard intensity={7}>
            <section className="group relative overflow-hidden h-full bg-white dark:bg-slate-900 rounded-2xl sm:rounded-3xl p-5 sm:p-8 border border-slate-200 dark:border-slate-800 shadow-sm hover:border-amber-400/60 transition-colors duration-300 flex flex-col justify-between">
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-transparent via-amber-400/10 to-transparent -translate-x-full group-hover:translate-x-full transition-transform duration-700" />
              <div className="relative z-10">
                <div className="relative w-11 h-11 sm:w-12 sm:h-12 mb-4 sm:mb-5 flex items-center justify-center">
                  <span className="absolute inset-0 rounded-xl border border-dashed border-amber-400/60 group-hover:rotate-45 group-hover:scale-110 transition-transform duration-500" />
                  <div className="w-10 h-10 sm:w-11 sm:h-11 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-400 rounded-xl flex items-center justify-center border border-amber-200/70 dark:border-amber-900/40">
                    <Target className="w-5 h-5" />
                  </div>
                </div>
                <h2 className="text-xl sm:text-2xl font-display font-bold text-slate-900 dark:text-white mb-2.5 sm:mb-3">
                  Our Mission
                </h2>
                {isEditing ? (
                  <textarea
                    className="w-full text-sm text-slate-700 dark:text-slate-200 leading-relaxed p-3.5 border-2 border-amber-200 dark:border-amber-800 rounded-xl focus:outline-none resize-y min-h-[130px] font-medium"
                    value={tempContent.mission}
                    onChange={(e) => setTempContent({ ...tempContent, mission: e.target.value })}
                  />
                ) : (
                  <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed">
                    {content.mission}
                  </p>
                )}
              </div>
              <span className="pointer-events-none absolute bottom-0 left-0 right-0 h-1 bg-gradient-to-r from-amber-500 to-amber-300 origin-left scale-x-0 group-hover:scale-x-100 transition-transform duration-300" />
            </section>
          </Tilt3DCard>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: '-70px' }}
          transition={{ duration: 0.45, delay: 0.08, ease: [0.16, 1, 0.3, 1] }}
        >
          <Tilt3DCard intensity={7}>
            <section className="group relative overflow-hidden h-full bg-white dark:bg-slate-900 rounded-2xl sm:rounded-3xl p-5 sm:p-8 border border-slate-200 dark:border-slate-800 shadow-sm hover:border-[#1B4F72]/60 dark:hover:border-sky-400/50 transition-colors duration-300 flex flex-col justify-between">
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-transparent via-sky-400/10 to-transparent -translate-x-full group-hover:translate-x-full transition-transform duration-700" />
              <div className="relative z-10">
                <div className="relative w-11 h-11 sm:w-12 sm:h-12 mb-4 sm:mb-5 flex items-center justify-center">
                  <span className="absolute inset-0 rounded-xl border border-dashed border-[#1B4F72]/50 dark:border-sky-400/60 group-hover:-rotate-45 group-hover:scale-110 transition-transform duration-500" />
                  <div className="w-10 h-10 sm:w-11 sm:h-11 bg-sky-50 dark:bg-sky-950/40 text-[#1B4F72] dark:text-sky-400 rounded-xl flex items-center justify-center border border-sky-200/70 dark:border-sky-900/40">
                    <Eye className="w-5 h-5" />
                  </div>
                </div>
                <h2 className="text-xl sm:text-2xl font-display font-bold text-slate-900 dark:text-white mb-2.5 sm:mb-3">
                  Our Vision
                </h2>
                {isEditing ? (
                  <textarea
                    className="w-full text-sm text-slate-700 dark:text-slate-200 leading-relaxed p-3.5 border-2 border-indigo-200 dark:border-indigo-800 rounded-xl focus:outline-none resize-y min-h-[130px] font-medium"
                    value={tempContent.vision}
                    onChange={(e) => setTempContent({ ...tempContent, vision: e.target.value })}
                  />
                ) : (
                  <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed">
                    {content.vision}
                  </p>
                )}
              </div>
              <span className="pointer-events-none absolute bottom-0 left-0 right-0 h-1 bg-gradient-to-r from-[#1B4F72] to-sky-400 origin-left scale-x-0 group-hover:scale-x-100 transition-transform duration-300" />
            </section>
          </Tilt3DCard>
        </motion.div>
      </div>

      {/* 4. Academic Wings & Programs (Deep 3D Perspective Flip Cards + Decorative Study Stationery) */}
      <motion.section
        initial={{ opacity: 0, y: 16 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, margin: '-70px' }}
        transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
        className="relative bg-white dark:bg-slate-900 rounded-2xl sm:rounded-3xl p-5 sm:p-10 border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden"
      >
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6 sm:mb-8">
          <div className="flex items-start gap-2.5 sm:gap-3">
            <StudySpiralNotebookSvg className="w-8 h-8 sm:w-10 sm:h-10 shrink-0 block drop-shadow-xs" />
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-[#1B4F72] dark:text-amber-400">
                Structured Learning Pathway
              </p>
              <h2 className="text-xl sm:text-3xl font-display font-bold text-slate-900 dark:text-white mt-0.5 sm:mt-1">
                Academic Wings & Programs
              </h2>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Link
              to="/fee-structure"
              className="group inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-100 hover:bg-[#1B4F72] dark:bg-slate-800 dark:hover:bg-[#F0A500] text-[#1B4F72] hover:text-white dark:text-amber-400 dark:hover:text-slate-950 text-xs font-bold transition-all duration-300 whitespace-nowrap"
            >
              View Class Fee Structure
              <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-5">
          {ACADEMIC_WINGS.map((wing) => (
            <AcademicWingFlipCard key={wing.index} wing={wing} />
          ))}
        </div>
      </motion.section>

      {/* 4B. Single Unified All-Photos Reel (Teachers, SEE Batches & Events combined in ONE Square/Rectangular Reel) */}
      <motion.section
        initial={{ opacity: 0, y: 16 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, margin: '-70px' }}
        transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
        className="w-full"
      >
        <UnifiedSchoolPhotoReel
          photos={unifiedReelPhotos}
          webpMap={GALLERY_WEBP_MAP}
          fallbackImg={teachersGroupImg}
        />
      </motion.section>

      {/* 5. Teachers & Faculty Preview (Original 3-Card Layout) */}
      <motion.section
        initial={{ opacity: 0, y: 16 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, margin: '-70px' }}
        transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
        className="bg-white dark:bg-slate-900 rounded-2xl sm:rounded-3xl p-5 sm:p-10 border border-slate-200 dark:border-slate-800 shadow-sm"
      >
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6 sm:mb-7">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-[#1B4F72] dark:text-amber-400 flex items-center gap-2">
              <Users className="w-4 h-4" />
              Educators & Mentors
            </p>
            <h2 className="text-xl sm:text-3xl font-display font-bold text-slate-900 dark:text-white mt-1">
              Our Teachers & Faculty Team
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 mt-1">
              Experienced, caring teachers dedicated to strong classroom foundations and personal student mentorship.
            </p>
          </div>
          <Link
            to="/gallery?tab=teachers"
            className="group relative overflow-hidden inline-flex items-center gap-2 px-4 py-2.5 bg-[#1B4F72] hover:bg-[#F0A500] text-white hover:text-slate-950 rounded-xl text-xs font-bold uppercase tracking-wider shadow-sm hover:shadow-[0_8px_20px_rgba(240,165,0,0.35)] hover:-translate-y-0.5 transition-all duration-300 shrink-0 whitespace-nowrap w-max"
          >
            <span className="pointer-events-none absolute inset-0 bg-gradient-to-r from-transparent via-white/25 to-transparent -translate-x-full group-hover:translate-x-full transition-transform duration-700" />
            <span className="relative z-10">See More in Gallery</span>
            <ArrowRight className="relative z-10 w-4 h-4 group-hover:translate-x-1 transition-transform" />
          </Link>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
          {visibleTeachers.map((teacher, idx) => (
            <Link
              key={teacher.id || idx}
              to="/gallery?tab=teachers"
              className="group rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 hover:-translate-y-1 hover:shadow-lg hover:border-[#1B4F72]/50 dark:hover:border-amber-400/50 transition-all duration-300 flex flex-col"
            >
              <div className="aspect-[4/3] w-full overflow-hidden bg-slate-200 dark:bg-slate-800 relative">
                <OptimizedImage
                  src={teacher.image || teachersGroupImg}
                  webpSrc={GALLERY_WEBP_MAP[teacher.image]}
                  fallbackSrc={teachersGroupImg}
                  alt={teacher.name || 'Shikshantar Academy Faculty'}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                />
              </div>
              <div className="p-4 flex-1 flex flex-col justify-between">
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white group-hover:text-[#1B4F72] dark:group-hover:text-amber-400 transition-colors">
                    {teacher.name || 'Faculty Member'}
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                    {teacher.role || 'Shikshantar Academy Teaching Staff'}
                  </p>
                </div>
              </div>
            </Link>
          ))}
        </div>
      </motion.section>

      {/* 6. SEE Graduating Batches & School Events */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-8 items-stretch">
        {/* Batches Showcase */}
        <motion.section
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: '-70px' }}
          transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
          className="lg:col-span-7 bg-white dark:bg-slate-900 rounded-2xl sm:rounded-3xl p-5 sm:p-8 border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col justify-between"
        >
          <div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5 sm:mb-6">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-[#1B4F72] dark:text-amber-400 flex items-center gap-2">
                  <GraduationCap className="w-4 h-4" />
                  Alumni & SEE Cohorts
                </p>
                <h2 className="text-xl sm:text-2xl font-display font-bold text-slate-900 dark:text-white mt-1">
                  Graduating SEE Batches
                </h2>
              </div>
              <Link
                to="/gallery?tab=batches"
                className="group inline-flex items-center gap-1.5 px-4 py-2 bg-slate-900 hover:bg-[#1B4F72] dark:bg-slate-800 dark:hover:bg-[#F0A500] text-white dark:hover:text-slate-950 rounded-xl text-xs font-bold hover:-translate-y-0.5 transition-all duration-300 w-max whitespace-nowrap"
              >
                See More Batches
                <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
              </Link>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {visibleBatches.map((batch, idx) => (
                <Link
                  key={idx}
                  to="/gallery?tab=batches"
                  className="group rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 hover:-translate-y-1 hover:shadow-md hover:border-[#1B4F72]/50 dark:hover:border-amber-400/50 transition-all duration-300"
                >
                  <div className="aspect-[16/10] w-full overflow-hidden bg-slate-200 dark:bg-slate-800">
                    <OptimizedImage
                      src={batch.image || batch2082Img}
                      webpSrc={GALLERY_WEBP_MAP[batch.image]}
                      fallbackSrc={batch2082Img}
                      alt={batch.year || 'Shikshantar Academy SEE Batch'}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                  </div>
                  <div className="p-3.5 flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                      {batch.year || 'SEE Batch'}
                    </span>
                    <span className="text-xs font-semibold text-[#1B4F72] dark:text-amber-400 shrink-0 group-hover:translate-x-0.5 transition-transform">
                      View →
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
            <span>Explore alumni profiles and SEE toppers</span>
            <Link to="/alumni" className="font-bold text-[#1B4F72] dark:text-amber-400 hover:underline whitespace-nowrap">
              Visit Alumni Directory →
            </Link>
          </div>
        </motion.section>

        {/* Events & School Celebrations */}
        <motion.section
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: '-70px' }}
          transition={{ duration: 0.45, delay: 0.08, ease: [0.16, 1, 0.3, 1] }}
          className="lg:col-span-5 bg-white dark:bg-slate-900 rounded-2xl sm:rounded-3xl p-5 sm:p-8 border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col justify-between"
        >
          <div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5 sm:mb-6">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400 flex items-center gap-2">
                  <Calendar className="w-4 h-4" />
                  School Life
                </p>
                <h2 className="text-xl sm:text-2xl font-display font-bold text-slate-900 dark:text-white mt-1">
                  Events & Celebrations
                </h2>
              </div>
              <Link
                to="/gallery?tab=events"
                className="group inline-flex items-center gap-1.5 px-4 py-2 bg-[#F0A500] hover:bg-[#1B4F72] text-slate-950 hover:text-white rounded-xl text-xs font-bold hover:-translate-y-0.5 transition-all duration-300 w-max whitespace-nowrap"
              >
                See More Events
                <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
              </Link>
            </div>

            <div className="space-y-3.5 sm:space-y-4">
              {visibleEvents.map((ev, idx) => (
                <Link
                  key={idx}
                  to="/gallery?tab=events"
                  className="group flex items-center gap-3 sm:gap-4 p-2.5 sm:p-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 hover:border-amber-400/60 transition-all"
                >
                  <div className="w-20 h-18 sm:w-24 sm:h-20 rounded-xl overflow-hidden bg-slate-200 dark:bg-slate-800 shrink-0">
                    <OptimizedImage
                      src={ev.image || tiharEventImg}
                      webpSrc={GALLERY_WEBP_MAP[ev.image]}
                      fallbackSrc={tiharEventImg}
                      alt={ev.title || 'School Event'}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h3 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white truncate group-hover:text-[#1B4F72] dark:group-hover:text-amber-400 transition-colors">
                      {ev.title || 'School Celebration'}
                    </h3>
                    <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 mt-0.5 sm:mt-1 line-clamp-1">
                      Cultural programs, festivals & student activities
                    </p>
                    <span className="inline-block text-[11px] sm:text-xs font-semibold text-[#1B4F72] dark:text-amber-400 mt-1">
                      Open in Gallery →
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
            <span>View full yearly schedule</span>
            <Link to="/academic-calendar" className="font-bold text-[#1B4F72] dark:text-amber-400 hover:underline whitespace-nowrap">
              B.S. Academic Calendar →
            </Link>
          </div>
        </motion.section>
      </div>

      {/* 7. Heritage & School Journey Timeline (Study Decor + Continuous Bus-to-School Scene BELOW) */}
      <motion.section
        initial={{ opacity: 0, y: 16 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, margin: '-70px' }}
        transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
        className="bg-white dark:bg-slate-900 rounded-2xl sm:rounded-3xl p-5 sm:p-10 border border-slate-200 dark:border-slate-800 shadow-sm"
      >
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between mb-6 sm:mb-8 gap-3 sm:gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 sm:w-11 sm:h-11 shrink-0 bg-slate-100 dark:bg-slate-800 text-[#1B4F72] dark:text-amber-400 rounded-xl flex items-center justify-center border border-slate-200 dark:border-slate-700">
              <HistoryIcon className="w-5 h-5" />
            </div>
            <div>
              <p className="text-[11px] sm:text-xs font-bold text-[#1B4F72] dark:text-amber-400 uppercase tracking-wider">
                Our Heritage · Since {excellenceMetrics.estYear} B.S.
              </p>
              <h2 className="text-xl sm:text-3xl font-display font-bold text-slate-900 dark:text-white">
                Our School Journey
              </h2>
            </div>
          </div>

          {/* Symbolic Books & Writing Our Journey */}
          <div className="flex items-center gap-2.5 self-start sm:self-auto" aria-hidden="true">
            <StudyBookStackSvg className="w-8 h-8 sm:w-9 sm:h-9 opacity-95" />
            <StudyJourneyWritingSvg className="w-8 h-8 sm:w-9 sm:h-9 opacity-95" />
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-8 items-start">
          <div className="lg:col-span-5 space-y-4 sm:space-y-5">
            {isEditing ? (
              <textarea
                className="w-full text-sm text-slate-700 dark:text-slate-200 leading-relaxed p-4 border-2 border-indigo-200 dark:border-indigo-800 rounded-2xl focus:outline-none resize-y min-h-[160px] font-medium"
                value={tempContent.history}
                onChange={(e) => setTempContent({ ...tempContent, history: e.target.value })}
              />
            ) : (
              <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-wrap">
                {content.history}
              </p>
            )}

            <div className="p-4 sm:p-5 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-2.5">
              <p className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                What Sets Our School Apart
              </p>
              <ul className="space-y-2 text-xs sm:text-sm text-slate-700 dark:text-slate-300">
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <span>Building as a Learning Aid (BALA) educational wall art across classrooms</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <span>Safe school bus routes serving Bastipur, Karjanha, and nearby Siraha villages</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <span>Transparent student fee ledger, digital receipts, and online exam results</span>
                </li>
              </ul>
            </div>
          </div>

          <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-3.5 sm:gap-4">
            {MILESTONES.map((m, i) => (
              <motion.div
                key={i}
                initial={{ opacity: 0, y: 12 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, margin: '-40px' }}
                transition={{ duration: 0.4, delay: i * 0.06 }}
                className="group relative overflow-hidden p-4 sm:p-5 pl-5 sm:pl-6 rounded-2xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 hover:border-[#1B4F72]/40 dark:hover:border-amber-400/40 transition-colors duration-300"
              >
                <span className="pointer-events-none absolute top-0 bottom-0 left-0 w-1 bg-gradient-to-b from-[#1B4F72] to-amber-500 origin-top scale-y-0 group-hover:scale-y-100 transition-transform duration-300" />
                <div className="flex items-center gap-2">
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-0 group-hover:opacity-75 group-hover:animate-ping" />
                    <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[#1B4F72] dark:bg-amber-400" />
                  </span>
                  <span className="text-xs font-mono font-bold text-[#1B4F72] dark:text-amber-400 tabular-nums">
                    {m.year}
                  </span>
                </div>
                <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white mt-2 mb-1 sm:mb-1.5 group-hover:text-[#1B4F72] dark:group-hover:text-amber-400 transition-colors">
                  {m.title}
                </h3>
                <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                  {m.desc}
                </p>
              </motion.div>
            ))}
          </div>
        </div>

        {/* Continuous Animated Bus-to-School Journey Scene (Positioned BELOW Our School Journey) */}
        <SchoolJourneyBusScene estYear={excellenceMetrics.estYear} />
      </motion.section>

      {/* 8. Core Values (3D Tilt Cards) & Institutional Charter */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 sm:gap-8 items-stretch">
        <motion.section
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: '-70px' }}
          transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
          className="lg:col-span-7 bg-white dark:bg-slate-900 rounded-2xl sm:rounded-3xl p-5 sm:p-8 border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col justify-between"
        >
          <div>
            <h2 className="text-xl sm:text-2xl font-display font-bold text-slate-900 dark:text-white mb-4 sm:mb-5">
              Our Core Educational Values
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 sm:gap-4">
              <Tilt3DCard intensity={6}>
                <div className="group relative overflow-hidden h-full p-4 sm:p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 hover:border-amber-400/60 transition-colors duration-300">
                  <span className="pointer-events-none select-none absolute -bottom-3 right-3 text-5xl font-display font-black text-amber-500/10 group-hover:text-amber-500/20 group-hover:scale-110 group-hover:-translate-y-1 transition-all duration-300">01</span>
                  <h3 className="font-bold text-amber-700 dark:text-amber-400 text-sm mb-1.5">01. Academic Excellence</h3>
                  <span className="block w-8 group-hover:w-16 h-0.5 bg-amber-500 rounded-full mb-2 transition-all duration-300" />
                  <p className="relative z-10 text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                    Encouraging every student to achieve strong conceptual mastery and consistent progress.
                  </p>
                </div>
              </Tilt3DCard>
              <Tilt3DCard intensity={6}>
                <div className="group relative overflow-hidden h-full p-4 sm:p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 hover:border-[#1B4F72]/60 transition-colors duration-300">
                  <span className="pointer-events-none select-none absolute -bottom-3 right-3 text-5xl font-display font-black text-[#1B4F72]/10 dark:text-sky-400/10 group-hover:text-[#1B4F72]/20 dark:group-hover:text-sky-400/20 group-hover:scale-110 group-hover:-translate-y-1 transition-all duration-300">02</span>
                  <h3 className="font-bold text-[#1B4F72] dark:text-sky-400 text-sm mb-1.5">02. Integrity & Honesty</h3>
                  <span className="block w-8 group-hover:w-16 h-0.5 bg-[#1B4F72] dark:bg-sky-400 rounded-full mb-2 transition-all duration-300" />
                  <p className="relative z-10 text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                    Instilling truthfulness, fairness, and personal accountability in daily school life.
                  </p>
                </div>
              </Tilt3DCard>
              <Tilt3DCard intensity={6}>
                <div className="group relative overflow-hidden h-full p-4 sm:p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 hover:border-emerald-400/60 transition-colors duration-300">
                  <span className="pointer-events-none select-none absolute -bottom-3 right-3 text-5xl font-display font-black text-emerald-500/10 group-hover:text-emerald-500/20 group-hover:scale-110 group-hover:-translate-y-1 transition-all duration-300">03</span>
                  <h3 className="font-bold text-emerald-700 dark:text-emerald-400 text-sm mb-1.5">03. Respect & Discipline</h3>
                  <span className="block w-8 group-hover:w-16 h-0.5 bg-emerald-500 rounded-full mb-2 transition-all duration-300" />
                  <p className="relative z-10 text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                    Fostering polite communication, care for peers, and respect for parents and teachers.
                  </p>
                </div>
              </Tilt3DCard>
              <Tilt3DCard intensity={6}>
                <div className="group relative overflow-hidden h-full p-4 sm:p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 hover:border-indigo-400/60 transition-colors duration-300">
                  <span className="pointer-events-none select-none absolute -bottom-3 right-3 text-5xl font-display font-black text-indigo-500/10 group-hover:text-indigo-500/20 group-hover:scale-110 group-hover:-translate-y-1 transition-all duration-300">04</span>
                  <h3 className="font-bold text-indigo-700 dark:text-indigo-400 text-sm mb-1.5">04. Practical Inquiry</h3>
                  <span className="block w-8 group-hover:w-16 h-0.5 bg-indigo-500 rounded-full mb-2 transition-all duration-300" />
                  <p className="relative z-10 text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                    Nurturing curiosity, question-asking, and hands-on discovery in labs and classrooms.
                  </p>
                </div>
              </Tilt3DCard>
            </div>
          </div>
        </motion.section>

        <motion.section
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: '-70px' }}
          transition={{ duration: 0.45, delay: 0.08, ease: [0.16, 1, 0.3, 1] }}
          className="relative overflow-hidden lg:col-span-5 bg-[#0A223D] text-white rounded-2xl sm:rounded-3xl p-6 sm:p-8 border border-[#1B4F72] shadow-md flex flex-col justify-between"
        >
          {/* Ambient radial glow + subtle translucent school crest watermark */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-16 -right-16 w-52 h-52 rounded-full bg-amber-400/15 blur-3xl"
          />
          <img
            src={transparentLogoWebp}
            alt=""
            aria-hidden="true"
            referrerPolicy="no-referrer"
            className="pointer-events-none select-none absolute -bottom-10 -right-10 w-48 h-48 sm:w-64 sm:h-64 object-contain opacity-[0.11] -rotate-6"
            onError={(e) => {
              const target = e.currentTarget;
              if (target.src.endsWith(transparentLogoWebp)) {
                target.src = transparentLogoPng;
              } else if (target.src.endsWith(transparentLogoPng)) {
                target.src = fallbackLogo;
              }
            }}
          />

          <div className="relative z-10 space-y-3.5 sm:space-y-4">
            <Quote className="w-7 h-7 sm:w-8 sm:h-8 text-amber-400 opacity-85" />
            <blockquote className="text-base sm:text-xl font-serif italic leading-relaxed text-slate-100">
              “Our teachers and school administration work together to support every student with care, discipline, and personal attention.”
            </blockquote>
          </div>

          <div className="relative z-10 pt-5 sm:pt-6 mt-5 sm:mt-6 border-t border-white/15 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <p className="font-bold text-white text-sm">Shikshantar Academic Board</p>
              <p className="text-xs text-sky-200/80 mt-0.5">Karjanha-05, Bastipur, Siraha</p>
            </div>
            <Link
              to="/faq"
              className="group relative overflow-hidden inline-flex items-center gap-1.5 px-4 py-2 bg-[#F0A500] hover:bg-white text-slate-950 hover:text-[#0A223D] rounded-xl text-xs font-bold shadow-sm hover:-translate-y-0.5 transition-all duration-300 w-max whitespace-nowrap"
            >
              Read School FAQs
              <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
            </Link>
          </div>
        </motion.section>
      </div>
    </motion.div>
  );
}
