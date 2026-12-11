import React, { useState, useEffect, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { formatBSDate, getBSYearMonthDate } from '../lib/nepaliDate';
import { Menu, X, Home, Building, Image, Calendar, User, FileText, LogOut, LogIn, Info, Settings, Upload, CreditCard, Shield, Bell, Megaphone, Check, CheckCircle, Users, MapPin, Phone, HelpCircle, GraduationCap, Award, Wallet, Sun, Moon, ChevronUp, Facebook, Globe, Mail, SmilePlus, LayoutDashboard, CheckCheck, AlertCircle, Clock, ExternalLink } from 'lucide-react';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { useNotices } from '../contexts/NoticeContext';
import { useAuth } from '../contexts/AuthContext';
import { useUnsavedWorkContext } from '../contexts/UnsavedWorkContext';
import { onAuthStateChanged } from 'firebase/auth';
import { collection, onSnapshot, query, orderBy, where, updateDoc, doc, getDoc, writeBatch, arrayUnion } from 'firebase/firestore';
import { motion, AnimatePresence } from 'motion/react';
import WhatsAppWidget from './WhatsAppWidget';
import CalculatorWidget from './CalculatorWidget';
import DOMPurify from 'isomorphic-dompurify';
import NoticePopup from './NoticePopup';
import Breadcrumbs from './Breadcrumbs';
import PublicHeader from './PublicHeader';
import Footer from './Footer';
import BrandedLoader from './common/BrandedLoader';
import SEOHead from './common/SEOHead';
import { HeaderExcellenceBanner, computeAcademicExcellenceMetrics } from './common/AcademicExcellenceBadge';
import { safeDispatchEvent } from '../lib/safeEvents';
const logoImageSrc = "/logo.png";

const logoImage = logoImageSrc || "/logo.png";
const logoFallback = "/logo.png";
const transparentLogoWebp = "/logo-transparent.webp";
const transparentLogoPng = "/logo-transparent.png";

interface Notice {
  id: string;
  title: string;
  priority: string;
  status: string;
  targets: string[];
  date: string;
  message?: string;
  attachmentUrl?: string;
  attachmentType?: string;
  attachmentName?: string;
  readBy?: string[];
  isAdmission?: boolean;
}

export interface PrivateNotification {
  id: string;
  recipientUid: string;
  recipientRole?: string;
  type: string;
  title: string;
  message: string;
  link?: string;
  read: boolean;
  createdAt?: any;
  readAt?: string;
  academicYearId?: string;
  examId?: string;
  classId?: string;
  sectionId?: string;
  subjectKey?: string;
  eventId?: string;
  metadata?: any;
}

export default function Layout({
  isAuthenticated,
  setIsAuthenticated: _setIsAuthenticated,
  userRole
}: {
  isAuthenticated: boolean;
  setIsAuthenticated?: (val: boolean) => void;
  userRole: string;
}) {
  const { logout } = useAuth();
  const [themeMode, setThemeMode] = useState<string>(() => localStorage.getItem('themeMode') || 'light');
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(true);
  
  interface FlyoutState {
    name: string;
    top: number;
    left: number;
  }
  const [flyoutState, setFlyoutState] = useState<FlyoutState | null>(null);
  const openTimeoutRef = React.useRef<NodeJS.Timeout | null>(null);
  const closeTimeoutRef = React.useRef<NodeJS.Timeout | null>(null);

  const clearFlyoutTimeouts = () => {
    if (openTimeoutRef.current) {
      clearTimeout(openTimeoutRef.current);
      openTimeoutRef.current = null;
    }
    if (closeTimeoutRef.current) {
      clearTimeout(closeTimeoutRef.current);
      closeTimeoutRef.current = null;
    }
  };

  const calculateFlyoutPosition = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const flyoutEstimatedHeight = 56;
    const padding = 12;
    const minTop = 80; // Below the top desktop header
    const maxTop = window.innerHeight - flyoutEstimatedHeight - padding;
    const idealTop = rect.top + (rect.height - flyoutEstimatedHeight) / 2;
    const clampedTop = Math.max(minTop, Math.min(maxTop, idealTop));
    const left = rect.right + 10;
    return { top: Math.round(clampedTop), left: Math.round(left) };
  };

  const handleNavMouseEnter = (name: string, el: HTMLElement) => {
    if (closeTimeoutRef.current) {
      clearTimeout(closeTimeoutRef.current);
      closeTimeoutRef.current = null;
    }

    const pos = calculateFlyoutPosition(el);

    if (flyoutState) {
      // If a flyout is already active, transition immediately to the hovered item
      if (openTimeoutRef.current) {
        clearTimeout(openTimeoutRef.current);
        openTimeoutRef.current = null;
      }
      setFlyoutState({ name, top: pos.top, left: pos.left });
    } else {
      // First open after brief grace period (~110ms)
      if (openTimeoutRef.current) {
        clearTimeout(openTimeoutRef.current);
      }
      openTimeoutRef.current = setTimeout(() => {
        setFlyoutState({ name, top: pos.top, left: pos.left });
      }, 110);
    }
  };

  const handleNavMouseLeave = () => {
    if (openTimeoutRef.current) {
      clearTimeout(openTimeoutRef.current);
      openTimeoutRef.current = null;
    }
    // Close grace period of 180ms
    closeTimeoutRef.current = setTimeout(() => {
      setFlyoutState(null);
    }, 180);
  };

  const handleFlyoutMouseEnter = () => {
    if (closeTimeoutRef.current) {
      clearTimeout(closeTimeoutRef.current);
      closeTimeoutRef.current = null;
    }
  };

  const handleFlyoutMouseLeave = () => {
    if (openTimeoutRef.current) {
      clearTimeout(openTimeoutRef.current);
      openTimeoutRef.current = null;
    }
    closeTimeoutRef.current = setTimeout(() => {
      setFlyoutState(null);
    }, 180);
  };

  const toggleSidebarCollapse = () => {
    clearFlyoutTimeouts();
    setFlyoutState(null);
    setIsSidebarCollapsed(prev => !prev);
  };

  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isBellOpen, setIsBellOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [activeBellTab, setActiveBellTab] = useState<'personal' | 'notices'>('personal');
  const [privateNotifications, setPrivateNotifications] = useState<PrivateNotification[]>([]);
  const [loadingPrivateNotifs, setLoadingPrivateNotifs] = useState(false);
  const [privateNotifsError, setPrivateNotifsError] = useState<string | null>(null);
  const [privateNotifsRetry, setPrivateNotifsRetry] = useState(0);
  const [liveToastNotif, setLiveToastNotif] = useState<PrivateNotification | null>(null);
  const [notifPermission, setNotifPermission] = useState<'default' | 'granted' | 'denied' | 'unsupported'>(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    return Notification.permission;
  });
  const seenPrivateNotifIdsRef = React.useRef<Set<string>>(new Set());
  const initialPrivateNotifLoadedRef = React.useRef<boolean>(false);
  const toastTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);

  const dispatchAppNotification = React.useCallback((item: PrivateNotification) => {
    if (typeof window === 'undefined') return;
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setLiveToastNotif(item);
    toastTimerRef.current = setTimeout(() => {
      setLiveToastNotif(null);
    }, 8500);

    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const notifTitle = item.title || 'Shikshantar Academy Notification';
    const notifOptions: NotificationOptions = {
      body: item.message || 'Open portal to view details.',
      icon: '/logo.png',
      badge: '/logo.png',
      tag: item.id,
      data: { link: item.link || '/admin?tab=prep' }
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.ready
        .then((registration) => {
          if (registration && typeof registration.showNotification === 'function') {
            return registration.showNotification(notifTitle, notifOptions);
          }
          new Notification(notifTitle, notifOptions);
          return undefined;
        })
        .catch(() => {
          try {
            new Notification(notifTitle, notifOptions);
          } catch (_) {}
        });
    } else {
      try {
        new Notification(notifTitle, notifOptions);
      } catch (_) {}
    }
  }, []);

  const requestAppNotificationPermission = React.useCallback(async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setNotifPermission('unsupported');
      return;
    }
    try {
      const result = await Notification.requestPermission();
      setNotifPermission(result);
    } catch {
      setNotifPermission(Notification.permission);
    }
  }, []);

  const {
    notices: recentNotices,
    unreadNoticesCount: contextUnreadCount,
    latestUnreadNotice: popupNotice,
    showNoticePopup,
    popupTimer,
    mainContentBlocked,
    dismissNotice,
  } = useNotices();

  const [pendingAdmissions, setPendingAdmissions] = useState<any[]>([]);
  const [pendingEnquiries, setPendingEnquiries] = useState<any[]>([]);
  const [pendingAlumniSubmissions, setPendingAlumniSubmissions] = useState<any[]>([]);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [studentClassState, setStudentClassState] = useState<string>(() => localStorage.getItem('studentClass') || '');

  const [userName, setUserName] = useState<string | null>(null);
  const [scrollProgress, setScrollProgress] = useState(0);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [isHeaderScrolled, setIsHeaderScrolled] = useState(false);

  const location = useLocation();
  const navigate = useNavigate();
  const { guardedNavigate } = useUnsavedWorkContext();
  const mainRef = React.useRef<HTMLDivElement>(null);

  // Determine if current route is an internal portal/ERP page vs public guest page
  const portalRoutes = [
    '/admin',
    '/user-approvals',
    '/student-profile',
    '/admin-admissions',
    '/account-admin',
    '/salary-admin',
    '/iemis',
    '/settings',
    '/profile',
    '/teacher-salary',
    '/account',
    '/result'
  ];

  const isPortalRoute = isAuthenticated && portalRoutes.some(route => 
    location.pathname === route || location.pathname.startsWith(route + '/')
  );

  // Contact Us / Social Links State
  const [socialData, setSocialData] = useState({
    facebookUrl: '',
    instagramUrl: '',
    tiktokUrl: '',
    whatsappNumber: '',
    websiteUrl: ''
  });

  useEffect(() => {
    const unsub = onSnapshot(doc(db, 'settings', 'contact_us'), (docSnap) => {
      if (docSnap.exists()) {
        const d = docSnap.data();
        setSocialData({
          facebookUrl: d.facebookUrl || '',
          instagramUrl: d.instagramUrl || '',
          tiktokUrl: d.tiktokUrl || '',
          whatsappNumber: d.whatsappNumber || '',
          websiteUrl: d.websiteUrl || ''
        });
      }
    }, (err) => {
      console.warn('Layout: contact_us subscription warning:', err?.message);
    });
    return () => unsub();
  }, []);

  const [homeExcellenceSettings, setHomeExcellenceSettings] = useState<{
    statsEstYear?: string;
    excellenceYearsOverride?: string;
    showExcellenceBadge?: string;
    excellenceSubtitle?: string;
  }>({
    statsEstYear: '2072 B.S.',
    excellenceYearsOverride: '',
    showExcellenceBadge: 'true',
    excellenceSubtitle: 'A Decade+ of Academic Trust',
  });

  useEffect(() => {
    const unsubHome = onSnapshot(
      doc(db, 'settings', 'home_content'),
      (docSnap) => {
        if (docSnap.exists()) {
          const d = docSnap.data();
          setHomeExcellenceSettings({
            statsEstYear: d.statsEstYear || '2072 B.S.',
            excellenceYearsOverride: d.excellenceYearsOverride || '',
            showExcellenceBadge: d.showExcellenceBadge !== undefined ? String(d.showExcellenceBadge) : 'true',
            excellenceSubtitle: d.excellenceSubtitle || 'A Decade+ of Academic Trust',
          });
        }
      },
      (err) => {
        console.warn('Layout: home_content subscription warning:', err?.message);
      }
    );
    return () => unsubHome();
  }, []);

  useEffect(() => {
    const root = window.document.documentElement;
    if (themeMode === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    localStorage.setItem('themeMode', themeMode);
  }, [themeMode]);

  const toggleThemeMode = () => {
    setThemeMode((prev) => (prev === 'light' ? 'dark' : 'light'));
  };

  // Calculate current NPT (Nepal Standard Time) date
  // Using Intl.DateTimeFormat for accurate timezone calculation
  const getNPTDate = () => {
    const now = new Date();
    try {
        const nepalTimeString = new Intl.DateTimeFormat('en-US', {
           timeZone: 'Asia/Kathmandu',
           year: 'numeric', month: 'numeric', day: 'numeric',
           hour: 'numeric', minute: 'numeric', second: 'numeric',
           hour12: false
        }).format(now);
        return new Date(nepalTimeString);
    } catch (e) {
        // Fallback if Intl is not supported
        const utcTime = now.getTime() + (now.getTimezoneOffset() * 60000);
        return new Date(utcTime + (345 * 60000));
    }
  };

  const [currentTime, setCurrentTime] = useState(getNPTDate());
  
  const role = userRole || 'student';
  const studentId = localStorage.getItem('studentId') || '';
  
  const logoUrl = logoImage;

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const target = e.currentTarget;
    const totalHeight = target.scrollHeight - target.clientHeight;
    if (totalHeight > 0) {
      setScrollProgress((target.scrollTop / totalHeight) * 100);
    } else {
      setScrollProgress(0);
    }
    
    if (target.scrollTop > 200) {
      setShowScrollTop(true);
    } else {
      setShowScrollTop(false);
    }

    if (target.scrollTop > 10) {
      setIsHeaderScrolled(true);
    } else {
      setIsHeaderScrolled(false);
    }
  };

  React.useEffect(() => {
    clearFlyoutTimeouts();
    setFlyoutState(null);
    setIsBellOpen(false);
    setIsProfileOpen(false);
    if (mainRef.current) {
      mainRef.current.scrollTop = 0;
    }
    window.scrollTo({ top: 0, behavior: 'instant' as any });
    setScrollProgress(0);
    setShowScrollTop(false);
    setIsHeaderScrolled(false);
  }, [location.pathname]);

  // Handle global page-level scroll for all screen sizes
  useEffect(() => {
    const handleGlobalScroll = () => {
      const scrollTop = window.scrollY || document.documentElement.scrollTop;
      const scrollHeight = document.documentElement.scrollHeight - window.innerHeight;
      
      if (scrollHeight > 0) {
        setScrollProgress((scrollTop / scrollHeight) * 100);
      } else {
        setScrollProgress(0);
      }
      
      if (scrollTop > 200) {
        setShowScrollTop(true);
      } else {
        setShowScrollTop(false);
      }

      if (scrollTop > 10) {
        setIsHeaderScrolled(true);
      } else {
        setIsHeaderScrolled(false);
      }
    };

    window.addEventListener('scroll', handleGlobalScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleGlobalScroll);
  }, []);

  // Prevent background scroll when mobile sliding drawer menu, notification dropdown, or avatar profile is open
  useEffect(() => {
    const isLocked = isMenuOpen || isBellOpen || isProfileOpen;
    if (isLocked) {
      document.body.style.overflow = 'hidden';
      document.body.style.height = '100%';
      document.documentElement.style.overflow = 'hidden';
      document.documentElement.style.height = '100%';
      if (mainRef.current) {
        mainRef.current.style.overflow = 'hidden';
      }
    } else {
      document.body.style.overflow = '';
      document.body.style.height = '';
      document.documentElement.style.overflow = '';
      document.documentElement.style.height = '';
      if (mainRef.current) {
        mainRef.current.style.overflow = '';
      }
    }
    return () => {
      document.body.style.overflow = '';
      document.body.style.height = '';
      document.documentElement.style.overflow = '';
      document.documentElement.style.height = '';
      if (mainRef.current) {
        mainRef.current.style.overflow = '';
      }
    };
  }, [isMenuOpen, isBellOpen, isProfileOpen]);

  // Close notification bell or avatar profile on Escape key
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsBellOpen(false);
        setIsProfileOpen(false);
      }
    };
    if (isBellOpen || isProfileOpen) {
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isBellOpen, isProfileOpen]);

  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(getNPTDate()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let unsubAdmissions = () => {};
    let unsubEnquiries = () => {};
    let unsubAlumni = () => {};
    let unsubNotifications = () => {};

    const unsubAuth = onAuthStateChanged(auth, (user) => {
      unsubAdmissions();
      unsubEnquiries();
      unsubAlumni();
      unsubNotifications();
      
      if (user) {
         try {
           getDoc(doc(db, 'users', user.uid)).then(userDoc => {
             if (userDoc.exists()) {
                const data = userDoc.data();
                setAvatarUrl(data.avatarUrl || null);
                setUserName(data.name || data.fullName || null);
                
                // Backfill/sync studentClass in localStorage and state dynamically on login
                const cls = data.class || data.studentClass || (data.children?.[0]?.studentClass) || '' ? ((data.role || role) === 'student' ? (data.class || data.studentClass || (data.children?.[0]?.studentClass) || '') : (localStorage.removeItem('studentClass'), setStudentClassState(''), '')) : '';
                if (cls) {
                   localStorage.setItem('studentClass', cls);
                   setStudentClassState(cls);
                }
             }
           }).catch(e => console.warn(e));
         } catch (e) { console.warn(e); }

         // Real-time private notifications listener strictly scoped to authenticated recipient UID
         seenPrivateNotifIdsRef.current = new Set();
         initialPrivateNotifLoadedRef.current = false;
         setLoadingPrivateNotifs(true);
         setPrivateNotifsError(null);
         const qNotifs = query(
           collection(db, 'notifications'),
           where('recipientUid', '==', user.uid)
         );
         unsubNotifications = onSnapshot(
           qNotifs,
           (snap) => {
             const items: PrivateNotification[] = snap.docs.map((docSnap) => {
               const d = docSnap.data();
               return {
                 id: docSnap.id,
                 recipientUid: d.recipientUid,
                 recipientRole: d.recipientRole,
                 type: d.type || 'NOTIFICATION',
                 title: d.title || 'Notification',
                 message: d.message || '',
                 link: d.link || '',
                 read: d.read === true,
                 createdAt: d.createdAt,
                 readAt: d.readAt,
                 academicYearId: d.academicYearId,
                 examId: d.examId,
                 classId: d.classId,
                 sectionId: d.sectionId,
                 subjectKey: d.subjectKey,
                 eventId: d.eventId,
                 metadata: d.metadata
               };
             });

             // Sort client-side by createdAt descending (supports Firestore Timestamp, ISO strings, numbers)
             items.sort((a, b) => {
               const getMs = (val: any) => {
                 if (!val) return 0;
                 if (typeof val === 'number') return val;
                 if (typeof val === 'string') {
                   const parsed = new Date(val).getTime();
                   return isNaN(parsed) ? 0 : parsed;
                 }
                 if (typeof val.toMillis === 'function') return val.toMillis();
                 if (typeof val.toDate === 'function') return val.toDate().getTime();
                 if (typeof val.seconds === 'number') return val.seconds * 1000;
                 return 0;
               };
               return getMs(b.createdAt) - getMs(a.createdAt);
             });

             if (!initialPrivateNotifLoadedRef.current) {
               items.forEach((item) => seenPrivateNotifIdsRef.current.add(item.id));
               initialPrivateNotifLoadedRef.current = true;
             } else {
               const newlyArrived = items.filter(
                 (item) => !item.read && !seenPrivateNotifIdsRef.current.has(item.id)
               );
               items.forEach((item) => seenPrivateNotifIdsRef.current.add(item.id));
               if (newlyArrived.length > 0) {
                 dispatchAppNotification(newlyArrived[0]);
               }
             }

             setPrivateNotifications(items);
             setLoadingPrivateNotifs(false);
             setPrivateNotifsError(null);
           },
           (err: any) => {
             console.warn('[NOTIFICATIONS] Listener error:', err);
             setPrivateNotifsError('Unable to load private notifications');
             setLoadingPrivateNotifs(false);
           }
         );
      } else {
         setAvatarUrl(null);
         setUserName(null);
         setStudentClassState('');
         localStorage.removeItem('studentClass');
         seenPrivateNotifIdsRef.current = new Set();
         initialPrivateNotifLoadedRef.current = false;
         setLiveToastNotif(null);
         setPrivateNotifications([]);
         setLoadingPrivateNotifs(false);
         setPrivateNotifsError(null);
         setActiveBellTab('notices');
      }

      const isAdmin = user && role === 'admin';

      if (isAdmin) {
        // Subscribe to Pending Admissions (Admin Only)
        const qAdmissions = query(collection(db, 'admissions'), where('status', '==', 'Pending'));
        unsubAdmissions = onSnapshot(qAdmissions, (snap) => {
          setPendingAdmissions(snap.docs.map(d => ({ id: d.id, ...d.data() })));
        }, (error: any) => {
          console.warn("Admissions fetch warning:", error);
        });

        // Subscribe to Unread Web Enquiries (Admin Only)
        const qEnquiries = query(collection(db, 'contact_enquiries'), where('status', '==', 'unread'));
        unsubEnquiries = onSnapshot(qEnquiries, (snap) => {
          setPendingEnquiries(snap.docs.map(d => ({ id: d.id, ...d.data() })));
        }, (error: any) => {
          console.warn("Web enquiries fetch warning:", error);
        });

        // Subscribe to Pending Alumni Submissions (Admin Only)
        const qAlumni = query(collection(db, 'alumni_submissions'), where('status', '==', 'pending'));
        unsubAlumni = onSnapshot(qAlumni, (snap) => {
          setPendingAlumniSubmissions(snap.docs.map(d => ({ id: d.id, ...d.data() })));
        }, (error: any) => {
          console.warn("Alumni submissions fetch warning:", error);
        });
      } else {
        setPendingAdmissions([]);
        setPendingEnquiries([]);
        setPendingAlumniSubmissions([]);
      }
    });

    return () => { 
      unsubAdmissions(); 
      unsubEnquiries();
      unsubAlumni();
      unsubNotifications();
      unsubAuth(); 
    };
  }, [role, studentClassState, privateNotifsRetry]);



  // Local Read Receipts for visual immediate update and guest users
  const [localReads, setLocalReads] = useState<string[]>([]);
  useEffect(() => {
     const handleStorageOrCustom = () => {
         try {
             const reads = JSON.parse(localStorage.getItem('localReadNotices') || '[]');
             setLocalReads(reads);
         } catch(e) {}
     };
     
     handleStorageOrCustom(); // Initial read
     window.addEventListener('localReadsChanged', handleStorageOrCustom);
     return () => window.removeEventListener('localReadsChanged', handleStorageOrCustom);
  }, []);

  // Merge notices, admissions, web enquiries, and alumni submissions for the bell
  // Only include items that the current user has NOT read.
  const currentUidForFilter = auth.currentUser?.uid || studentId || 'guest';
  const safeToIsoString = (val: any) => {
    if (!val) return new Date().toISOString();
    if (typeof val === 'string') return val;
    if (typeof val === 'number') return new Date(val).toISOString();
    if (typeof val === 'object' && val !== null) {
      if (typeof val.toDate === 'function') return val.toDate().toISOString();
      if (typeof val.seconds === 'number') return new Date(val.seconds * 1000).toISOString();
    }
    return new Date().toISOString();
  };

  const combinedBellItems = [
    ...pendingAdmissions.map(a => ({
      id: a.id,
      title: `Admission Request: ${a.studentName || 'Student'}`,
      priority: 'Urgent',
      date: safeToIsoString(a.submittedAt),
      isAdmission: true,
      isEnquiry: false,
      isAlumni: false,
      href: '/admin-admissions',
      readBy: a.readBy || []
    })),
    ...pendingEnquiries.map(e => ({
      id: e.id,
      title: `Web Enquiry: ${e.fullName || e.name || 'Anonymous'}`,
      priority: 'Enquiry',
      date: safeToIsoString(e.createdAt),
      isAdmission: false,
      isEnquiry: true,
      isAlumni: false,
      href: '/admin?tab=enquiries',
      readBy: e.readBy || []
    })),
    ...pendingAlumniSubmissions.map(al => ({
      id: al.id,
      title: `Alumni Story: ${al.name}`,
      priority: 'Alumni',
      date: safeToIsoString(al.createdAt),
      isAdmission: false,
      isEnquiry: false,
      isAlumni: true,
      href: '/alumni',
      readBy: al.readBy || []
    })),
    ...recentNotices.map(n => ({
      ...n,
      isAdmission: false,
      isEnquiry: false,
      isAlumni: false,
      href: '/notices',
      date: safeToIsoString(n.timestamp || n.date)
    }))
  ].sort((a, b) => {
    const dateA = typeof a.date === 'string' ? a.date : new Date().toISOString();
    const dateB = typeof b.date === 'string' ? b.date : new Date().toISOString();
    return new Date(dateB).getTime() - new Date(dateA).getTime();
  }).slice(0, 15); // Show up to 15 items

  // Calculate Academic Year based on current NPT Year and Month
  // Nepali New Year (Bysakh 1) typically falls in mid-April. 
  // For simplicity: If Gregorian month >= 4 (April), BS year = Gregorian + 57. Else + 56.
  const currentGregorianYear = currentTime.getFullYear();
  const currentGregorianMonth = currentTime.getMonth() + 1; // 1-12
  const currentGregorianDate = currentTime.getDate();

  let currentBSYear = currentGregorianYear + 56;
  try {
     currentBSYear = getBSYearMonthDate(new Date()).year;
  } catch(e){}
  const academicYearString = `${currentBSYear}-${currentBSYear + 1} B.S.`;
  const excellenceMetrics = computeAcademicExcellenceMetrics({
    statsEstYear: homeExcellenceSettings.statsEstYear,
    excellenceYearsOverride: homeExcellenceSettings.excellenceYearsOverride,
    currentBSYear,
  });

  const handleLogout = async () => {
    try {
      await logout();
      sessionStorage.clear();
    } catch (err) {
      console.error("Sign out error:", err);
    }
    navigate('/login?reason=manual');
  };

  // Base navigation for all roles
  const baseNavigation = [
    { name: 'Home', href: '/', icon: Home, group: 'Menu' },
    { name: 'Facilities', href: '/facilities', icon: Building, group: 'Menu' },
    { name: 'Photo Gallery', href: '/gallery', icon: Image, group: 'Menu' },
    { name: 'Fees & Scholarships', href: '/fee-structure', icon: CreditCard, group: 'Menu' },
    { name: 'Admission Form', href: '/admission', icon: FileText, group: 'Menu' },
    { name: 'Academic Calendar', href: '/calendar', icon: Calendar, group: 'Menu' },
    { name: 'Alumni / Success', href: '/alumni', icon: GraduationCap, group: 'Menu' },
    { name: 'Notice Board', href: '/notices', icon: Megaphone, group: 'Menu' },
    { name: 'About Us', href: '/about', icon: Info, group: 'Menu' },
    { name: 'FAQ', href: '/faq', icon: HelpCircle, group: 'Menu' },
    { name: 'Contact Us', href: '/contact', icon: Phone, group: 'Menu' },
  ];

  // Role specific navigation
  const getRoleNavigation = () => {
    // Add an index to preserve the original order within the same group
    let nav = [...baseNavigation].map((item, index) => ({ ...item, originalIndex: index }));
    
    if (!isAuthenticated) {
      return nav;
    }

    if (role === 'student') {
      nav.push({ name: 'My Results', href: '/result', icon: FileText, group: 'My Portal', originalIndex: nav.length });
      nav.push({ name: 'My Fee Status', href: '/account', icon: CreditCard, group: 'My Portal', originalIndex: nav.length });
    } else if (role === 'teacher') {
      nav.push({ name: 'My Salary', href: '/teacher-salary', icon: Wallet, group: 'My Portal', originalIndex: nav.length });
      nav.push({ name: 'Manage Results', href: '/admin', icon: Upload, group: 'Administration', originalIndex: nav.length });
    } else if (role === 'admin') {
      nav = nav.filter(item => item.name !== 'Fees & Scholarships');
      nav.push({ name: 'Manage Admissions', href: '/admin-admissions', icon: User, group: 'Administration', originalIndex: nav.length });
      nav.push({ name: 'Fee Management', href: '/account-admin', icon: CreditCard, group: 'Administration', originalIndex: nav.length });
      nav.push({ name: 'Salary Management', href: '/salary-admin', icon: Wallet, group: 'Administration', originalIndex: nav.length });
      nav.push({ name: 'Manage Results', href: '/admin', icon: Upload, group: 'Administration', originalIndex: nav.length });
      nav.push({ name: 'User Management', href: '/user-approvals', icon: Shield, group: 'Administration', originalIndex: nav.length });
      nav.push({ name: 'IEMIS Export', href: '/iemis', icon: FileText, group: 'Administration', originalIndex: nav.length });
      nav.push({ name: 'Settings', href: '/settings', icon: Settings, group: 'Administration', originalIndex: nav.length });
    }
    
    const groupOrder = ['Menu', 'My Portal', 'Administration'];
    return nav.sort((a, b) => {
      const groupDiff = groupOrder.indexOf(a.group) - groupOrder.indexOf(b.group);
      if (groupDiff !== 0) return groupDiff;
      return a.originalIndex - b.originalIndex;
    });
  };

  const navigation = getRoleNavigation();

  // Combine Unread counts
  const currentUid = auth.currentUser?.uid || studentId || 'guest';
  const unreadNoticesCount = recentNotices.filter(n => (!n.readBy || !n.readBy.includes(currentUid)) && !localReads.includes(n.id)).length;
  const unreadAdmissionsCount = pendingAdmissions.filter(a => (!a.readBy || !a.readBy.includes(currentUid)) && !localReads.includes(a.id)).length;
  const unreadEnquiriesCount = pendingEnquiries.filter(e => (!e.readBy || !e.readBy.includes(currentUid)) && !localReads.includes(e.id)).length;
  const unreadAlumniCount = pendingAlumniSubmissions.filter(al => (!al.readBy || !al.readBy.includes(currentUid)) && !localReads.includes(al.id)).length;

  // Safe internal navigation allowlist and normalization
  const SAFE_INTERNAL_PREFIXES = [
    '/',
    '/result',
    '/account',
    '/teacher-salary',
    '/admin',
    '/admin-admissions',
    '/user-approvals',
    '/profile',
    '/settings',
    '/calendar',
    '/notices',
    '/fee-structure',
    '/admission',
    '/facilities',
    '/gallery',
    '/alumni',
    '/about',
    '/contact',
    '/faq',
    '/iemis'
  ];

  const sanitizeAndValidateLink = (rawLink?: string): string | null => {
    if (!rawLink || typeof rawLink !== 'string') return null;
    let trimmed = rawLink.trim();
    if (!trimmed.startsWith('/')) return null;

    // Normalize legacy /results to /result
    if (trimmed === '/results' || trimmed.startsWith('/results?') || trimmed.startsWith('/results/')) {
      trimmed = trimmed.replace(/^\/results/, '/result');
    }

    const [path] = trimmed.split('?');
    if (SAFE_INTERNAL_PREFIXES.includes(path)) {
      return trimmed;
    }
    return null;
  };

  const getNotificationIcon = (type: string) => {
    const t = (type || '').toUpperCase();
    if (t === 'RESULT_PUBLISHED') {
      return <GraduationCap className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />;
    }
    if (t === 'CLASS_RESULT_READY') {
      return <CheckCircle className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />;
    }
    if (t === 'RESULT_PREP_REQUIRED' || t.includes('MARKS') || t.includes('SUBMISSION') || t.includes('REVIEW')) {
      return <Upload className="w-4 h-4 text-blue-600 dark:text-blue-400" />;
    }
    if (t.includes('FEE') || t.includes('BILL') || t.includes('PAYMENT')) {
      return <CreditCard className="w-4 h-4 text-amber-600 dark:text-amber-400" />;
    }
    if (t.includes('SALARY')) {
      return <Wallet className="w-4 h-4 text-purple-600 dark:text-purple-400" />;
    }
    return <Bell className="w-4 h-4 text-blue-600 dark:text-blue-400" />;
  };

  const formatNotificationTime = (createdAt: any) => {
    if (!createdAt) return '';
    try {
      let dateObj: Date;
      if (typeof createdAt === 'string') dateObj = new Date(createdAt);
      else if (typeof createdAt === 'number') dateObj = new Date(createdAt);
      else if (typeof createdAt.toDate === 'function') dateObj = createdAt.toDate();
      else if (typeof createdAt.seconds === 'number') dateObj = new Date(createdAt.seconds * 1000);
      else dateObj = new Date();

      const diffMs = Date.now() - dateObj.getTime();
      const diffMins = Math.floor(diffMs / 60000);
      const diffHours = Math.floor(diffMins / 60);
      const diffDays = Math.floor(diffHours / 24);

      if (diffMins < 1) return 'Just now';
      if (diffMins < 60) return `${diffMins}m ago`;
      if (diffHours < 24) return `${diffHours}h ago`;
      if (diffDays < 7) return `${diffDays}d ago`;
      return dateObj.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    } catch {
      return '';
    }
  };

  const unreadPrivateCount = privateNotifications.filter(n => !n.read).length;
  const unreadUrgentCount = unreadPrivateCount + ((role === 'admin') 
    ? unreadNoticesCount + unreadAdmissionsCount + unreadEnquiriesCount + unreadAlumniCount 
    : unreadNoticesCount);
  const unreadCurrentTabCount = activeBellTab === 'personal' ? unreadPrivateCount : (
    (role === 'admin') 
      ? unreadNoticesCount + unreadAdmissionsCount + unreadEnquiriesCount + unreadAlumniCount 
      : unreadNoticesCount
  );

  const markPrivateNotificationRead = async (notifId: string, rawLink?: string) => {
    setIsBellOpen(false);
    const target = privateNotifications.find(n => n.id === notifId);
    if (target && !target.read && auth.currentUser) {
      try {
        await updateDoc(doc(db, 'notifications', notifId), {
          read: true,
          readAt: new Date().toISOString()
        });
      } catch (err) {
        console.warn('Failed to mark private notification as read:', err);
      }
    }

    const safeLink = sanitizeAndValidateLink(rawLink);
    if (safeLink) {
      void guardedNavigate(safeLink);
    } else if (role === 'student') {
      void guardedNavigate('/result');
    } else if (role === 'teacher' || role === 'admin') {
      void guardedNavigate('/admin');
    }
  };

  const markAllPrivateNotificationsRead = async () => {
    const unreadItems = privateNotifications.filter(n => !n.read);
    if (unreadItems.length === 0 || !auth.currentUser) return;

    const nowIso = new Date().toISOString();
    const CHUNK_SIZE = 450;
    for (let i = 0; i < unreadItems.length; i += CHUNK_SIZE) {
      const chunk = unreadItems.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      for (const item of chunk) {
        batch.update(doc(db, 'notifications', item.id), {
          read: true,
          readAt: nowIso
        });
      }
      try {
        await batch.commit();
      } catch (err) {
        console.error('Failed to mark batch of notifications read:', err);
      }
    }
  };

  const markAsRead = async (
    noticeId: string, 
    type: 'admission' | 'enquiry' | 'alumni' | 'notice', 
    e: React.MouseEvent, 
    preventDefault = true
  ) => {
    if (preventDefault) {
      e.preventDefault();
      e.stopPropagation(); // prevent navigation
    }
    
    // Save locally
    if (!localReads.includes(noticeId)) {
       const newReads = [...localReads, noticeId];
       setLocalReads(newReads);
       localStorage.setItem('localReadNotices', JSON.stringify(newReads));
       safeDispatchEvent('localReadsChanged');
    }

    const uid = auth.currentUser?.uid || studentId || 'guest';
    const collectionName = 
      type === 'admission' ? 'admissions' :
      type === 'enquiry' ? 'contact_enquiries' :
      type === 'alumni' ? 'alumni_submissions' : 'notices';

    try {
        if (uid !== 'guest') {
            await updateDoc(doc(db, collectionName, noticeId), {
                readBy: arrayUnion(uid)
            });
        }
    } catch(err) {
        console.warn(`Could not mark ${collectionName} as read`, err);
    }
  };

  const markAllAsRead = () => {
    const uid = auth.currentUser?.uid || studentId || 'guest';
    const updates: any[] = [];
    const newReads = [...localReads];
    
    recentNotices.forEach(n => {
      if (!n.readBy || !n.readBy.includes(uid)) {
        if (!newReads.includes(n.id)) newReads.push(n.id);
        if (uid !== 'guest') {
            updates.push(
              updateDoc(doc(db, 'notices', n.id), {
                readBy: arrayUnion(uid)
              }).catch(err => {
                console.warn("Failed to mark notice read (expected for students):", err);
              })
            );
        }
      }
    });

    const isAdmin = role === 'admin';

    if (isAdmin) {
      pendingAdmissions.forEach(a => {
        if (!a.readBy || !a.readBy.includes(uid)) {
          if (!newReads.includes(a.id)) newReads.push(a.id);
          if (uid !== 'guest') {
              updates.push(
                updateDoc(doc(db, 'admissions', a.id), {
                  readBy: arrayUnion(uid)
                }).catch(err => {
                  console.warn("Failed to mark admission read:", err);
                })
              );
          }
        }
      });

      pendingEnquiries.forEach(e => {
        if (!e.readBy || !e.readBy.includes(uid)) {
          if (!newReads.includes(e.id)) newReads.push(e.id);
          if (uid !== 'guest') {
              updates.push(
                updateDoc(doc(db, 'contact_enquiries', e.id), {
                  readBy: arrayUnion(uid)
                }).catch(err => {
                  console.warn("Failed to mark enquiry read:", err);
                })
              );
          }
        }
      });

      pendingAlumniSubmissions.forEach(al => {
        if (!al.readBy || !al.readBy.includes(uid)) {
          if (!newReads.includes(al.id)) newReads.push(al.id);
          if (uid !== 'guest') {
              updates.push(
                updateDoc(doc(db, 'alumni_submissions', al.id), {
                  readBy: arrayUnion(uid)
                }).catch(err => {
                  console.warn("Failed to mark alumni submission read:", err);
                })
              );
          }
        }
      });
    }

    setLocalReads([...newReads]);
    localStorage.setItem('localReadNotices', JSON.stringify(newReads));
    safeDispatchEvent('localReadsChanged');
    setIsBellOpen(false);

    if (updates.length > 0) {
      Promise.all(updates).catch(err => {
        console.warn("Error marking all as read:", err);
      });
    }
  };

  const handleMarkAllRead = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (activeBellTab === 'personal') {
      await markAllPrivateNotificationsRead();
    } else {
      markAllAsRead();
    }
  };

  const renderNotificationDropdown = () => (
    <div 
      className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200/90 dark:border-slate-800 text-slate-900 dark:text-slate-100 overflow-hidden flex flex-col z-50 animate-in fade-in slide-in-from-top-2 duration-150"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-slate-50/80 dark:bg-slate-900/90">
        <div className="flex items-center gap-2">
          <Bell className="w-4 h-4 text-amber-500" />
          <span className="text-xs font-black tracking-wider uppercase text-slate-700 dark:text-slate-200">
            NOTIFICATIONS
          </span>
          {unreadUrgentCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-full text-[10px] font-black bg-red-500 text-white">
              {unreadUrgentCount}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {unreadCurrentTabCount > 0 && (
            <button
              onClick={handleMarkAllRead}
              className="erp-btn-ghost px-2 py-1 rounded-lg text-[11px] font-bold text-blue-700 dark:text-amber-300 cursor-pointer mr-1"
            >
              Mark all read
            </button>
          )}
          <button
            onClick={() => setIsBellOpen(false)}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            title="Close notifications"
            aria-label="Close notifications"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Tabs Header for Authenticated Users */}
      {isAuthenticated && (
        <div className="flex border-b border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/60 p-1 gap-1">
          <button
            onClick={(e) => {
              e.stopPropagation();
              setActiveBellTab('personal');
            }}
            className={`flex-1 py-1.5 px-2.5 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              activeBellTab === 'personal'
                ? 'bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Bell className="w-3.5 h-3.5" />
            <span>Personal Alerts</span>
            {unreadPrivateCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-[9px] font-black bg-blue-600 text-white">
                {unreadPrivateCount}
              </span>
            )}
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              setActiveBellTab('notices');
            }}
            className={`flex-1 py-1.5 px-2.5 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
              activeBellTab === 'notices'
                ? 'bg-white dark:bg-slate-800 text-blue-600 dark:text-blue-400 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <Megaphone className="w-3.5 h-3.5" />
            <span>Notice Board</span>
            {unreadNoticesCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-[9px] font-black bg-amber-500 text-white">
                {unreadNoticesCount}
              </span>
            )}
          </button>
        </div>
      )}

      {/* Content Area */}
      {(!isAuthenticated || activeBellTab === 'notices') ? (
        /* --- NOTICE BOARD TAB CONTENT --- */
        <>
          <div className="max-h-[340px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80 custom-scrollbar">
            {recentNotices.length > 0 ? (
              recentNotices.map((notice) => {
                const isRead = (notice.readBy && notice.readBy.includes(currentUid)) || localReads.includes(notice.id);
                const isUrgent = (notice.priority || '').toUpperCase() === 'URGENT';
                const isHigh = (notice.priority || '').toUpperCase() === 'HIGH';

                return (
                  <div
                    key={notice.id}
                    onClick={(e) => {
                      markAsRead(notice.id, 'notice', e, false);
                      setIsBellOpen(false);
                      void guardedNavigate('/notices');
                    }}
                    className={`p-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors cursor-pointer group text-left ${
                      !isRead ? 'bg-amber-50/30 dark:bg-amber-950/20' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-extrabold uppercase tracking-wider ${
                        isUrgent 
                          ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300' 
                          : isHigh
                          ? 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300'
                          : 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300'
                      }`}>
                        {notice.priority ? notice.priority.toUpperCase() : 'NORMAL'}
                      </span>
                      {!isRead && (
                        <span className="w-2 h-2 rounded-full bg-blue-600 shrink-0" />
                      )}
                    </div>
                    <div className="text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100 leading-snug group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">
                      {notice.title}
                    </div>
                    {notice.date && (
                      <div className="text-[10px] text-slate-400 dark:text-slate-500 font-medium mt-1">
                        {notice.date.split('T')[0]}
                      </div>
                    )}
                  </div>
                );
              })
            ) : (
              <div className="p-8 text-center text-slate-400 dark:text-slate-500">
                <Megaphone className="w-8 h-8 mx-auto mb-2 opacity-20" />
                <p className="text-xs font-semibold">No notices right now</p>
              </div>
            )}

            {/* Admin Pending Items */}
            {role === 'admin' && pendingAdmissions.map((adm) => (
              <div
                key={adm.id}
                onClick={(e) => {
                  markAsRead(adm.id, 'admission', e, false);
                  setIsBellOpen(false);
                  void guardedNavigate('/admin-admissions');
                }}
                className="p-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors cursor-pointer group bg-emerald-50/30 dark:bg-emerald-950/20 text-left"
              >
                <span className="inline-block px-2 py-0.5 rounded text-[10px] font-extrabold uppercase tracking-wider bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300 mb-1">
                  ADMISSION
                </span>
                <div className="text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100 leading-snug group-hover:text-emerald-600 transition-colors">
                  New Admission: {adm.studentName || `${adm.studentFirstName || ''} ${adm.studentLastName || ''}`.trim() || 'Student Application'}
                </div>
              </div>
            ))}
          </div>

          {/* Notice Board Footer */}
          <button
            onClick={() => {
              setIsBellOpen(false);
              void guardedNavigate('/notices');
            }}
            className="py-3 px-4 text-center font-bold text-sm text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors border-t border-slate-100 dark:border-slate-800 block w-full cursor-pointer"
          >
            Open Notice Board
          </button>
        </>
      ) : (
        /* --- PERSONAL ALERTS TAB CONTENT --- */
        <>
          {notifPermission === 'default' && (
            <div className="px-3.5 py-2 bg-blue-50/90 dark:bg-blue-950/40 border-b border-blue-100 dark:border-blue-900/50 flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-blue-800 dark:text-blue-200">
                Get instant alerts on your device / installed app
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  requestAppNotificationPermission();
                }}
                className="px-2.5 py-1 rounded-md text-[10px] font-extrabold bg-blue-600 hover:bg-blue-700 text-white shrink-0 cursor-pointer"
              >
                Enable App Alerts
              </button>
            </div>
          )}
          <div className="max-h-[340px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80 custom-scrollbar">
            {loadingPrivateNotifs ? (
              <div className="p-8 text-center text-slate-400 dark:text-slate-500">
                <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin mx-auto mb-2" />
                <p className="text-xs font-semibold">Loading notifications...</p>
              </div>
            ) : privateNotifsError ? (
              <div className="p-6 text-center text-red-600 space-y-2">
                <AlertCircle className="w-6 h-6 mx-auto opacity-80" />
                <p className="text-xs font-semibold">{privateNotifsError}</p>
                <button
                  type="button"
                  onClick={() => {
                    setPrivateNotifsError(null);
                    setLoadingPrivateNotifs(true);
                    setPrivateNotifsRetry((c) => c + 1);
                  }}
                  className="px-3 py-1 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-bold cursor-pointer"
                >
                  Retry
                </button>
              </div>
            ) : privateNotifications.length > 0 ? (
              privateNotifications.map((notif) => (
                <div
                  key={notif.id}
                  onClick={() => markPrivateNotificationRead(notif.id, notif.link)}
                  className={`p-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors cursor-pointer group text-left ${
                    !notif.read ? 'bg-blue-50/40 dark:bg-blue-950/20' : ''
                  }`}
                >
                  <div className="flex items-start gap-2.5">
                    <div className="p-2 rounded-lg bg-slate-100 dark:bg-slate-800 shrink-0 mt-0.5">
                      {getNotificationIcon(notif.type)}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <span className="text-[10px] font-extrabold uppercase tracking-wider text-primary truncate">
                          {(notif.type || 'ALERT').replace(/_/g, ' ')}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {formatNotificationTime(notif.createdAt) && (
                            <span className="text-[10px] text-slate-400 dark:text-slate-500 font-medium">
                              {formatNotificationTime(notif.createdAt)}
                            </span>
                          )}
                          {!notif.read && (
                            <span className="w-2 h-2 rounded-full bg-blue-600 shrink-0" title="Unread" />
                          )}
                        </div>
                      </div>
                      <div className="text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100 leading-snug group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">
                        {notif.title}
                      </div>
                      {notif.message && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 line-clamp-2 mt-0.5 leading-relaxed">
                          {notif.message}
                        </div>
                      )}
                      {(notif.classId || notif.sectionId || notif.academicYearId) && (
                        <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                          {notif.classId && (
                            <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                              Class {notif.classId}
                            </span>
                          )}
                          {notif.sectionId && (
                            <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                              Sec {notif.sectionId}
                            </span>
                          )}
                          {notif.academicYearId && (
                            <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                              BS {notif.academicYearId}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))
            ) : (
              <div className="p-8 text-center text-slate-400 dark:text-slate-500">
                <Bell className="w-8 h-8 mx-auto mb-2 opacity-20" />
                <p className="text-xs font-semibold">No personal alerts right now</p>
                <p className="text-[10px] text-slate-400 mt-1">Published exam results and private alerts will appear here</p>
              </div>
            )}
          </div>

          {/* Personal Alerts Footer */}
          <button
            onClick={() => {
              setIsBellOpen(false);
              if (role === 'student') void guardedNavigate('/result');
              else void guardedNavigate('/admin');
            }}
            className="py-3 px-4 text-center font-bold text-sm text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors border-t border-slate-100 dark:border-slate-800 block w-full cursor-pointer"
          >
            {role === 'student' ? 'View My Results' : 'Open Portal'}
          </button>
        </>
      )}
    </div>
  );

  const renderProfileDropdown = () => (
    <div 
      className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200/90 dark:border-slate-800 text-slate-900 dark:text-slate-100 overflow-hidden flex flex-col py-1.5 z-50 animate-in fade-in slide-in-from-top-2 duration-150"
      onClick={(e) => e.stopPropagation()}
    >
      {!isAuthenticated ? (
        <>
          {/* Guest Header */}
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/80 text-left flex items-center justify-between">
            <div>
              <div className="text-xs font-black text-slate-800 dark:text-slate-100">
                Guest User
              </div>
              <div className="text-[10px] text-amber-500 font-extrabold uppercase tracking-wider mt-0.5">
                Guest Portal
              </div>
            </div>
            <button
              onClick={() => setIsProfileOpen(false)}
              className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
              title="Close menu"
              aria-label="Close menu"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-1.5">
            <Link
              to="/login"
              onClick={() => setIsProfileOpen(false)}
              className="px-3.5 py-2.5 rounded-xl text-sm font-bold text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-slate-800 flex items-center gap-3 transition-colors text-left"
            >
              <div className="w-8 h-8 rounded-lg bg-amber-500/10 flex items-center justify-center shrink-0">
                <LogIn className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              </div>
              <div>
                <div className="leading-tight font-black">Portal Login</div>
                <div className="text-[10px] text-slate-400 font-normal">Admin, Teacher, Student</div>
              </div>
            </Link>
          </div>
        </>
      ) : (
        <>
          {/* Authenticated User Header */}
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/80 text-left flex items-center justify-between">
            <div className="min-w-0 pr-2">
              <div className="text-xs font-black text-slate-800 dark:text-slate-100 truncate">
                {userName || `Logged in as ${role}`}
              </div>
              <div className="flex items-center gap-1.5 mt-1">
                <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-primary text-white">
                  {role.toUpperCase()}
                </span>
                <span className="text-[10px] text-slate-400 font-medium">Portal</span>
              </div>
            </div>
            <button
              onClick={() => setIsProfileOpen(false)}
              className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
              title="Close menu"
              aria-label="Close menu"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-1.5 space-y-0.5 text-left">
            <Link
              to="/profile"
              onClick={() => setIsProfileOpen(false)}
              className="px-3.5 py-2.5 rounded-xl text-sm font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-3 transition-colors"
            >
              <User className="w-4 h-4 text-slate-400" />
              <span>My Profile</span>
            </Link>

            <Link
              to="/"
              onClick={() => setIsProfileOpen(false)}
              className="px-3.5 py-2.5 rounded-xl text-sm font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-3 transition-colors"
            >
              <LayoutDashboard className="w-4 h-4 text-amber-500" />
              <span>Portal Dashboard</span>
            </Link>

            <button
              onClick={() => {
                setIsProfileOpen(false);
                setShowLogoutConfirm(true);
              }}
              className="w-full text-left px-3.5 py-2.5 rounded-xl text-sm font-bold text-red-600 hover:bg-red-50 dark:hover:bg-red-950/25 flex items-center gap-3 transition-colors cursor-pointer border-t border-slate-100 dark:border-slate-800 mt-1"
            >
              <LogOut className="w-4 h-4" />
              <span>Logout</span>
            </button>
          </div>
        </>
      )}
    </div>
  );

  if (mainContentBlocked && popupNotice && showNoticePopup) {
    return (
      <NoticePopup
        notice={popupNotice}
        popupTimer={popupTimer}
        onClose={() => dismissNotice(popupNotice.id)}
        fullScreenBlock={true}
      />
    );
  }

  return (
    <div className={`min-h-screen lg:h-screen lg:h-[100dvh] lg:max-h-screen lg:max-h-[100dvh] w-full flex flex-col bg-[#f3f4f6] dark:bg-[#0b0f19] text-[#1f2937] dark:text-[#f8fafc] font-sans print:h-auto print:bg-white print:relative print:inset-auto lg:overflow-hidden ${(isMenuOpen || isBellOpen || isProfileOpen) ? 'h-screen max-h-screen overflow-hidden' : 'overflow-visible'}`}>
      <SEOHead />
      {/* Backdrop overlay when Notification Bell or Avatar Profile is open: locks screen scroll and provides click-outside dismissal */}
      {(isBellOpen || isProfileOpen) && (
        <div
          className="fixed inset-0 z-40 bg-black/20 dark:bg-black/40 backdrop-blur-[0.5px] transition-opacity cursor-default print:hidden"
          onClick={() => {
            setIsBellOpen(false);
            setIsProfileOpen(false);
          }}
          onTouchMove={(e) => e.preventDefault()}
          onWheel={(e) => e.preventDefault()}
        />
      )}

      {/* 1. Mobile & Tablet Header (Fixed Top) */}
      <div className="lg:hidden bg-primary text-white pl-1.5 pr-1 sm:px-3.5 py-2 flex justify-between items-center gap-1 sm:gap-2 shrink-0 print:hidden shadow-md fixed top-0 left-0 right-0 z-50 h-[56px] w-full">
        <Link to="/" className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1 md:flex-initial group">
          <div className="w-9 h-9 sm:w-12 sm:h-12 flex items-center justify-center shrink-0">
            <img 
              src={transparentLogoWebp} 
              alt="Shikshantar Academy Logo" 
              className="w-full h-full object-contain scale-110 drop-shadow-[0_2px_6px_rgba(0,0,0,0.45)]" 
              onError={(e) => {
                const target = e.currentTarget;
                if (target.src.endsWith(transparentLogoWebp)) {
                  target.src = transparentLogoPng;
                } else if (target.src.endsWith(transparentLogoPng)) {
                  target.src = logoFallback;
                }
              }}
            />
          </div>
          <div className="min-w-0 flex flex-col justify-center">
            <div className="font-serif font-black tracking-normal sm:tracking-wide text-[11.5px] min-[390px]:text-[12.5px] sm:text-[15px] leading-none whitespace-nowrap text-transparent bg-clip-text bg-gradient-to-r from-white via-sky-50 to-amber-100 drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]">
              SHIKSHANTAR
            </div>
            <div className="text-[8.5px] min-[390px]:text-[9.5px] sm:text-[10.5px] font-black uppercase tracking-[0.08em] sm:tracking-[0.12em] leading-none whitespace-nowrap text-transparent bg-clip-text bg-gradient-to-r from-[#FFE082] via-[#FFD166] to-[#F5B041] mt-1 drop-shadow-[0_1px_1px_rgba(0,0,0,0.3)]">
              ACADEMY<span className="hidden sm:inline"> BASTIPUR</span>
            </div>
          </div>
        </Link>

        {/* Center Animated Excellence Badge for Tablet / Medium Blue Header */}
        {homeExcellenceSettings.showExcellenceBadge !== 'false' && (
          <div className="hidden md:flex lg:hidden items-center justify-center mx-auto px-2">
            <HeaderExcellenceBanner
              years={excellenceMetrics.yearsOfExcellence}
              subtitle={homeExcellenceSettings.excellenceSubtitle}
              variant="tablet-blue"
            />
          </div>
        )}

        <div className="flex items-center gap-0.5 sm:gap-1.5 relative shrink-0">
           <div className="flex flex-col text-right mr-0 sm:mr-1 shrink-0 justify-center leading-none border-r border-white/20 pr-1 sm:pr-1.5">
              <span className="text-[0.56rem] min-[390px]:text-[0.6rem] sm:text-[0.65rem] font-bold text-white leading-none mb-0.5 whitespace-nowrap">
                 {currentTime.toLocaleTimeString('en-US', { hour: '2-digit', minute:'2-digit' })}
              </span>
              <span className="text-[0.46rem] min-[390px]:text-[0.5rem] sm:text-[0.55rem] text-white/80 font-mono tracking-tighter sm:tracking-tight leading-none whitespace-nowrap">
                 {formatBSDate(currentTime)}
              </span>
           </div>
           <button 
              onClick={toggleThemeMode} 
              className="p-1 sm:p-1.5 rounded-lg hover:bg-white/10 transition-colors flex items-center justify-center pointer-events-auto shrink-0"
              title={themeMode === 'dark' ? "Switch to Light Mode" : "Switch to Dark Mode"}
           >
              {themeMode === 'dark' ? <Sun className="w-[18px] h-[18px] sm:w-5 sm:h-5 text-yellow-400" /> : <Moon className="w-[18px] h-[18px] sm:w-5 sm:h-5 text-gray-200" />}
           </button>

           {/* Bell Button (Mobile & Tablet) */}
           <div className="relative">
             <button 
               onClick={() => {
                 setIsBellOpen(!isBellOpen);
                 setIsProfileOpen(false);
               }} 
               className="erp-btn-icon relative p-1 sm:p-1.5 rounded-lg hover:bg-amber-400/20 shrink-0"
               aria-label="Notifications"
               title="Notifications"
             >
                <Bell className="w-[18px] h-[18px] sm:w-5 sm:h-5" />
                {unreadUrgentCount > 0 && (
                   <span className="absolute top-0 right-0 w-3.5 h-3.5 bg-red-500 rounded-full text-[9px] font-bold flex items-center justify-center border border-primary text-white">
                      {unreadUrgentCount}
                   </span>
                )}
             </button>
             {isBellOpen && (
               <div className="fixed sm:absolute top-[52px] right-2 sm:right-0 w-[calc(100vw-16px)] max-w-[360px] z-50">
                 {renderNotificationDropdown()}
               </div>
             )}
           </div>
           
           {/* Profile Avatar Button (Mobile & Tablet) - Hidden on mobile for guest users to reduce congestion */}
           <div className={`relative ${!isAuthenticated ? 'hidden sm:block' : ''}`}>
             <button 
               onClick={() => {
                 setIsProfileOpen(!isProfileOpen);
                 setIsBellOpen(false);
               }} 
               className="w-6.5 h-6.5 sm:w-7.5 sm:h-7.5 rounded-full bg-white/20 flex items-center justify-center border border-white/30 overflow-hidden hover:ring-2 hover:ring-white/50 transition-all shadow-sm shrink-0"
               aria-label="User Profile"
               title="User Profile"
             >
                {avatarUrl ? (
                   <img src={avatarUrl} alt="Avatar" className="w-full h-full object-cover" />
                ) : (
                   <User className="w-3.5 h-3.5 text-white" />
                )}
             </button>
             {isProfileOpen && (
               <div className="fixed sm:absolute top-[52px] right-2 sm:right-0 w-60 z-50">
                 {renderProfileDropdown()}
               </div>
             )}
           </div>
           
           <button 
             onClick={() => {
               setIsMenuOpen(!isMenuOpen);
               setIsBellOpen(false);
               setIsProfileOpen(false);
             }} 
             className="p-1 sm:p-1.5 rounded-lg hover:bg-white/10 transition-colors shrink-0"
             aria-label="Menu"
           >
             {isMenuOpen ? <X className="w-5 h-5"/> : <Menu className="w-5 h-5"/>}
           </button>
        </div>
      </div>

      {/* Spacer for Fixed Mobile Header */}
      <div className="h-[56px] lg:hidden shrink-0 w-full" />

      {/* 2. Desktop Full-Width Top Header */}
      <header className={`w-full bg-white/95 dark:bg-slate-900/95 backdrop-blur-md px-4 py-2.5 justify-between items-center shrink-0 z-50 print:hidden hidden lg:flex border-b border-slate-200/80 dark:border-slate-800 transition-all duration-200 ${isHeaderScrolled ? 'shadow-md border-orange-500/30' : 'shadow-[0_1px_3px_rgba(0,0,0,0.05)]'}`}>
        {/* Left: Toggle + Logo + School Name + Page Title */}
        <div className="flex items-center gap-3">
          <button 
            type="button"
            onClick={toggleSidebarCollapse}
            className="p-2 rounded-xl text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-slate-800 hover:text-primary transition-all flex items-center justify-center cursor-pointer shadow-xs"
            title={isSidebarCollapsed ? "Expand Sidebar" : "Collapse Sidebar"}
            aria-label={isSidebarCollapsed ? "Expand Sidebar" : "Collapse Sidebar"}
          >
            <Menu className="w-5 h-5" />
          </button>

          <Link to="/" className="flex items-center gap-3 group shrink-0">
            <div className="w-[78px] h-[78px] flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
              <img 
                src={transparentLogoWebp} 
                alt="Shikshantar Academy Logo" 
                referrerPolicy="no-referrer" 
                className="w-full h-full object-contain scale-105 drop-shadow-[0_4px_10px_rgba(15,23,42,0.18)]" 
                loading="eager"
                onError={(e) => {
                  const target = e.currentTarget;
                  if (target.src.endsWith(transparentLogoWebp)) {
                    target.src = transparentLogoPng;
                  } else if (target.src.endsWith(transparentLogoPng)) {
                    target.src = logoFallback;
                  }
                }}
              />
            </div>
            <div className="flex flex-col justify-center">
              <span className="font-serif font-black text-[22px] text-[#0f284e] dark:text-white tracking-wide leading-none group-hover:text-primary transition-colors">
                SHIKSHANTAR
              </span>
              <span className="text-[13px] font-black tracking-[0.14em] uppercase text-transparent bg-clip-text bg-gradient-to-r from-[#D97706] via-[#F59E0B] to-[#B45309] dark:from-[#FFE082] dark:via-[#FFD166] dark:to-[#F5B041] mt-1 leading-none">
                ACADEMY BASTIPUR
              </span>
            </div>
          </Link>

          <div className="h-8 w-[1px] bg-slate-200 dark:bg-slate-700 mx-1.5" />

          <div className="text-sm font-bold text-[#1f2937] dark:text-white flex items-center gap-2 shrink-0">
            <LayoutDashboard className="w-4 h-4 text-primary" />
            <span>{navigation.find(n => n.href === location.pathname)?.name || (location.pathname === '/' ? 'Home' : 'Portal')}</span>
          </div>
        </div>

        {/* Center Animated Excellence Badge for Large Desktop Header */}
        {homeExcellenceSettings.showExcellenceBadge !== 'false' && (
          <div className="hidden lg:flex items-center justify-center mx-auto px-3">
            <HeaderExcellenceBanner
              years={excellenceMetrics.yearsOfExcellence}
              subtitle={homeExcellenceSettings.excellenceSubtitle}
              variant="desktop-light"
            />
          </div>
        )}

        {/* Right: Theme Toggle, Bell, User Status, Profile */}
        <div className="flex items-center gap-2 md:gap-4 lg:gap-5 shrink-0">
          <button 
            onClick={toggleThemeMode} 
            className="p-2 rounded-full bg-gray-100 hover:bg-gray-200 dark:bg-slate-800 dark:hover:bg-slate-700 transition-colors flex items-center justify-center text-gray-700 dark:text-gray-200 cursor-pointer"
            title={themeMode === 'dark' ? "Switch to Light Mode" : "Switch to Dark Mode"}
          >
             {themeMode === 'dark' ? <Sun className="w-4.5 h-4.5 text-yellow-500" /> : <Moon className="w-4.5 h-4.5 text-gray-600" />}
          </button>

          <div className="relative">
             <button 
               onClick={() => {
                 setIsBellOpen(!isBellOpen);
                 setIsProfileOpen(false);
               }} 
               className="erp-btn-icon p-2 rounded-full bg-gray-100 dark:bg-slate-800 relative cursor-pointer"
               aria-label="Notifications"
               title="Notifications"
             >
                <Bell className="w-4.5 h-4.5 text-gray-700 dark:text-gray-200" />
                {unreadUrgentCount > 0 && (
                   <span className="absolute top-0 right-0 w-4 h-4 bg-red-500 rounded-full text-[10px] font-bold flex items-center justify-center border-2 border-white dark:border-slate-900 text-white">
                      {unreadUrgentCount}
                   </span>
                )}
             </button>
             {isBellOpen && (
               <div className="absolute top-12 right-0 w-88 max-w-[380px] z-50">
                 {renderNotificationDropdown()}
               </div>
             )}
          </div>
          
          <div className="text-right">
            <div className="text-[0.75rem] font-bold flex items-center justify-end gap-2 text-[#1f2937] dark:text-gray-100">
              <span className="px-2 py-0.5 rounded-full bg-primary text-white text-[9.5px] uppercase font-black tracking-widest shadow-xs">
                 {isAuthenticated ? role.toUpperCase() : 'GUEST'}
              </span>
            </div>
            <div className="text-[11px] text-[#6b7280] dark:text-gray-400 font-mono mt-0.5 font-semibold flex flex-col items-end leading-tight">
              <span className="text-[13px] text-gray-800 dark:text-gray-200 tracking-wider font-bold">{currentTime.toLocaleTimeString('en-US', { hour: '2-digit', minute:'2-digit', second:'2-digit' })}</span>
              <span className="text-[10px] text-gray-500 dark:text-gray-400">{formatBSDate(currentTime, true)}</span>
            </div>
          </div>

          <div className="relative border-l border-gray-200 dark:border-slate-800 pl-3 md:pl-4">
            <button 
              onClick={() => {
                setIsProfileOpen(!isProfileOpen);
                setIsBellOpen(false);
              }} 
              className="w-9.5 h-9.5 rounded-full bg-[#f3f4f6] dark:bg-slate-800 flex items-center justify-center border border-[#e5e7eb] dark:border-slate-700 overflow-hidden shadow-xs hover:ring-2 hover:ring-primary/20 transition-all font-bold cursor-pointer"
              aria-label="User Profile"
              title="User Profile"
            >
              {avatarUrl ? (
                 <img src={avatarUrl} alt="Avatar" className="w-full h-full object-cover" />
              ) : (
                 <User className="w-4.5 h-4.5 text-[#6b7280] dark:text-gray-300" />
              )}
            </button>

            {isProfileOpen && (
              <div className="absolute top-12 right-0 w-60 z-50">
                {renderProfileDropdown()}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* 3. Main Body Container (Sidebar + Content Side-by-Side Under Top Header) */}
      <div className="flex-1 flex flex-row min-h-0 w-full overflow-hidden relative">
        {/* Desktop Sidebar Navigation */}
        <aside className={`bg-[var(--primary)] dark:bg-slate-950 border-r border-white/5 text-white flex-col py-4 hidden lg:flex shrink-0 print:hidden h-full max-h-full transition-all duration-300 ease-in-out relative z-40 ${isSidebarCollapsed ? 'w-[68px] overflow-visible px-2' : 'w-[245px] overflow-hidden px-3'}`}>
          {!isSidebarCollapsed ? (
            <>
              {/* Expanded User Profile Info */}
              <div className="px-3 flex items-center gap-3 py-2 shrink-0 bg-white/10 rounded-2xl border border-white/10 shadow-xs mb-2">
                <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center shrink-0 border border-white/25 overflow-hidden shadow-inner">
                  {avatarUrl ? (
                     <img src={avatarUrl} alt="Avatar" className="w-full h-full object-cover" />
                  ) : (
                     <User className="w-5 h-5 text-white/90" />
                  )}
                </div>
                <div className="overflow-hidden">
                  <div className="text-[0.82rem] font-extrabold truncate text-white">
                     {isAuthenticated ? (userName || `Logged in as ${role}`) : 'Guest User'}
                  </div>
                  <div className="text-[0.68rem] opacity-75 font-medium truncate capitalize text-slate-300">
                     {isAuthenticated ? role : 'Guest Portal'}
                  </div>
                </div>
              </div>

              {/* Bold line above the menu */}
              <div className="border-b-2 border-white/20 mx-2 my-2 shrink-0" />

              {/* Highlighted Menu Section with a different background color */}
              <div className="flex-1 flex flex-col min-h-0 bg-slate-950/65 dark:bg-slate-950/80 rounded-2xl p-1.5 border border-white/10 shadow-inner">
                <nav className="flex-1 overflow-y-auto custom-scrollbar overflow-x-hidden">
                  <ul className="list-none p-0 m-0 pb-4">
                    {navigation.map((item, index) => {
                      const Icon = item.icon;
                      const showGroupHeader = index === 0 || navigation[index - 1].group !== item.group;
                      return (
                        <React.Fragment key={item.name}>
                          {showGroupHeader && (
                            <li className={`px-4 py-2 text-[0.65rem] font-extrabold uppercase tracking-[1px] text-white/50 sticky top-0 z-10 bg-[var(--primary)]/95 backdrop-blur-sm ${index !== 0 ? 'mt-3 border-t border-white/5 pt-3' : ''}`}>
                              {item.group as string}
                            </li>
                          )}
                          <li>
                            <Link
                              to={item.href}
                              onClick={(e) => {
                                const navGuard = (window as any).__shikshantarNavigationGuard;
                                if (typeof navGuard === 'function' && location.pathname !== item.href && !navGuard(item.href, item.name)) {
                                  e.preventDefault();
                                }
                              }}
                              className={`px-3.5 py-2.5 text-[0.82rem] font-semibold cursor-pointer flex items-center gap-3 transition-all rounded-xl my-0.5 ${ 
                                location.pathname === item.href 
                                  ? 'bg-amber-500 text-slate-950 font-black shadow-md' 
                                  : 'text-white/80 hover:bg-white/10 hover:text-white' 
                              }`}
                            >
                              <Icon className="w-4 h-4 shrink-0" />
                              <span className="whitespace-nowrap">{item.name}</span>
                            </Link>
                          </li>
                        </React.Fragment>
                      );
                    })}
                  </ul>
                </nav>
              </div>
              
              <div className="shrink-0 px-4 py-2.5 border-t border-white/10 mt-auto bg-slate-950/20 rounded-xl">
                <div className="text-[0.62rem] text-white/60 uppercase tracking-wider font-bold">Academic Year</div>
                <div className="text-[0.82rem] font-bold text-white shadow-xs mt-0.5">{academicYearString}</div>
              </div>
            </>
          ) : (
            <>
              {/* Collapsed User Avatar */}
              <div className="flex items-center justify-center py-1 shrink-0" title={userName || `Logged in as ${role}`}>
                <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center shrink-0 border border-white/25 overflow-hidden shadow-inner">
                  {avatarUrl ? (
                     <img src={avatarUrl} alt="Avatar" className="w-full h-full object-cover" />
                  ) : (
                     <User className="w-5 h-5 text-white/90" />
                  )}
                </div>
              </div>

              <div className="border-b-2 border-white/20 mx-2 my-2 shrink-0" />

              {/* Collapsed Menu Icon Rail with Gmail-Style Hover Flyouts */}
              <div className="flex-1 flex flex-col min-h-0 bg-slate-950/65 dark:bg-slate-950/80 rounded-2xl p-1 border border-white/10 shadow-inner overflow-visible">
                <nav className="flex-1 overflow-y-auto custom-scrollbar overflow-x-visible">
                  <ul className="list-none p-0 m-0 pb-3 space-y-1">
                    {navigation.map((item, index) => {
                      const Icon = item.icon;
                      const isNewGroup = index > 0 && navigation[index - 1].group !== item.group;
                      const isItemActive = location.pathname === item.href;
                      const isCurrentHovered = flyoutState?.name === item.name;
                      return (
                        <React.Fragment key={item.name}>
                          {isNewGroup && (
                            <li className="my-1 border-t border-white/15 mx-1" />
                          )}
                          <li className="flex justify-center">
                            <Link
                              to={item.href}
                              onMouseEnter={(e) => handleNavMouseEnter(item.name, e.currentTarget)}
                              onMouseLeave={handleNavMouseLeave}
                              onFocus={(e) => handleNavMouseEnter(item.name, e.currentTarget)}
                              onBlur={handleNavMouseLeave}
                              onClick={(e) => {
                                clearFlyoutTimeouts();
                                setFlyoutState(null);
                                const navGuard = (window as any).__shikshantarNavigationGuard;
                                if (typeof navGuard === 'function' && location.pathname !== item.href && !navGuard(item.href, item.name)) {
                                  e.preventDefault();
                                }
                              }}
                              className={`w-10 h-10 rounded-xl flex items-center justify-center transition-all cursor-pointer ${ 
                                isItemActive 
                                  ? 'bg-amber-500 text-slate-950 font-black shadow-md' 
                                  : isCurrentHovered
                                  ? 'bg-white/20 text-white'
                                  : 'text-white/80 hover:bg-white/15 hover:text-white' 
                              }`}
                              aria-label={item.name}
                            >
                              <Icon className="w-4.5 h-4.5 shrink-0" />
                            </Link>
                          </li>
                        </React.Fragment>
                      );
                    })}
                  </ul>
                </nav>
              </div>

              {/* Collapsed Academic Year Badge */}
              <div className="shrink-0 py-2 border-t border-white/10 mt-auto bg-slate-950/20 text-center" title={`Academic Year: ${currentBSYear} B.S. (${academicYearString})`}>
                <span className="text-[0.65rem] font-black text-amber-400 bg-white/10 px-1.5 py-0.5 rounded-md">
                  {currentBSYear}
                </span>
              </div>
            </>
          )}
        </aside>

        {/* Main Content Area */}
        <div 
          ref={mainRef}
          data-portal-scroll-container="true"
          onScroll={handleScroll}
          className={`flex-1 flex flex-col min-w-0 min-h-0 h-full ${
            (isMenuOpen || isBellOpen || isProfileOpen) ? 'overflow-hidden' : 'overflow-y-auto overflow-x-hidden'
          } custom-scrollbar bg-[#F8FAFC] dark:bg-[#0b0f19] relative transition-all duration-300 print:h-auto print:overflow-visible`}
        >
          {/* Scroll Progress Bar */}
          <div className="sticky top-0 left-0 right-0 h-[3px] bg-slate-100/10 dark:bg-slate-800/10 z-50 print:hidden w-full">
            <motion.div 
              className="h-full bg-gradient-to-r from-orange-500 via-amber-500 to-yellow-400"
              style={{ width: `${scrollProgress}%` }}
              transition={{ type: "spring", stiffness: 150, damping: 25 }}
            />
          </div>

          <div className={`px-0 pb-24 sm:pb-5 w-full max-w-full min-w-0 flex-1 shrink-0 flex flex-col ${location.pathname === '/' && !isAuthenticated ? 'pt-0 sm:pt-3' : 'pt-3'}`}>
            <Breadcrumbs userRole={userRole} />
            <div className={`w-full max-w-[1680px] mx-auto flex-1 ${location.pathname === '/' && !isAuthenticated ? 'px-0 sm:px-6 lg:px-8' : 'px-3 sm:px-6 lg:px-8'}`}>
              <motion.div
                key={location.pathname}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.18, ease: 'easeOut' }}
                className="w-full min-h-full flex flex-col flex-1"
              >
                <Suspense
                  fallback={<BrandedLoader fullScreen={false} message="Loading..." />}
                >
                  <Outlet />
                </Suspense>
              </motion.div>
            </div>
          </div>

          {/* Institutional School Footer */}
          <Footer />
        </div>
      </div>

      {/* Mobile Sliding Drawer Menu */}
      <AnimatePresence>
        {isMenuOpen && (
          <div className="fixed inset-0 z-[60] lg:hidden">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsMenuOpen(false)}
              className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs"
            />
            <motion.div
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ type: 'spring', damping: 25, stiffness: 200 }}
              className="fixed top-0 bottom-0 left-0 w-[280px] bg-[var(--primary)] dark:bg-slate-950 text-white flex flex-col z-10 shadow-2xl overflow-hidden"
            >
              {/* Mobile Drawer Header */}
              <div className="p-4 flex items-center justify-between border-b border-white/10 shrink-0">
                <div className="flex items-center gap-2.5">
                  <div className="w-11 h-11 flex items-center justify-center shrink-0">
                    <img
                      src={transparentLogoWebp}
                      alt="Shikshantar Academy Logo"
                      className="w-full h-full object-contain scale-110 drop-shadow-[0_2px_5px_rgba(0,0,0,0.45)]"
                      onError={(e) => {
                        const target = e.currentTarget;
                        if (target.src.endsWith(transparentLogoWebp)) {
                          target.src = transparentLogoPng;
                        } else if (target.src.endsWith(transparentLogoPng)) {
                          target.src = logoFallback;
                        }
                      }}
                    />
                  </div>
                  <div>
                    <div className="font-extrabold text-sm text-white">SHIKSHANTAR</div>
                    <div className="text-[10px] text-amber-400 font-bold uppercase tracking-wider">Academy</div>
                  </div>
                </div>
                <button onClick={() => setIsMenuOpen(false)} className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/10">
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* User Info */}
              <div className="px-4 py-3 bg-white/5 flex items-center gap-3 border-b border-white/10 shrink-0">
                <div className="w-9 h-9 rounded-lg bg-white/15 flex items-center justify-center border border-white/20 overflow-hidden">
                  {avatarUrl ? <img src={avatarUrl} alt="Avatar" className="w-full h-full object-cover" /> : <User className="w-4 h-4 text-white" />}
                </div>
                <div>
                  <div className="text-xs font-bold text-white">{isAuthenticated ? (userName || `Logged in as ${role}`) : 'Guest User'}</div>
                  <div className="text-[10px] text-slate-300 capitalize">{isAuthenticated ? role : 'Guest Portal'}</div>
                </div>
              </div>

              {/* Navigation Links */}
              <nav className="flex-1 overflow-y-auto p-3 space-y-1 custom-scrollbar">
                {navigation.map((item, index) => {
                  const Icon = item.icon;
                  const showGroupHeader = index === 0 || navigation[index - 1].group !== item.group;
                  return (
                    <React.Fragment key={item.name}>
                      {showGroupHeader && (
                        <div className={`px-3 py-1.5 text-[10px] font-extrabold uppercase tracking-wider text-white/50 ${index !== 0 ? 'mt-2 pt-2 border-t border-white/10' : ''}`}>
                          {item.group as string}
                        </div>
                      )}
                      <Link
                        to={item.href}
                        onClick={(e) => {
                          setIsMenuOpen(false);
                          const navGuard = (window as any).__shikshantarNavigationGuard;
                          if (typeof navGuard === 'function' && location.pathname !== item.href && !navGuard(item.href, item.name)) {
                            e.preventDefault();
                          }
                        }}
                        className={`px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-3 transition-colors ${
                          location.pathname === item.href
                            ? 'bg-amber-500 text-slate-950 font-bold shadow'
                            : 'text-white/80 hover:bg-white/10 hover:text-white'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span>{item.name}</span>
                      </Link>
                    </React.Fragment>
                  );
                })}

                {/* Login to Portal for Guest Users (Moved from Mobile Header Avatar) */}
                {!isAuthenticated && (
                  <Link
                    to="/login"
                    onClick={() => setIsMenuOpen(false)}
                    className={`px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-3 transition-colors ${
                      location.pathname === '/login'
                        ? 'bg-amber-500 text-slate-950 font-bold shadow'
                        : 'text-white/80 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <LogIn className="w-4 h-4 shrink-0" />
                    <span>Login to Portal</span>
                  </Link>
                )}
              </nav>

              {/* Academic Year Footer */}
              <div className="p-3 border-t border-white/10 bg-slate-950/40 text-center shrink-0">
                <div className="text-[10px] text-white/60 uppercase font-bold">Academic Year</div>
                <div className="text-xs font-bold text-amber-300">{academicYearString}</div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
      {/* Click outside backdrop for notification and profile dropdowns */}
      {(isBellOpen || isProfileOpen) && (
        <div 
          className="fixed inset-0 z-40 bg-black/5 dark:bg-black/20" 
          onClick={() => {
            setIsBellOpen(false);
            setIsProfileOpen(false);
          }} 
        />
      )}



      {/* Scroll to Top with Circular Progress */}
      <AnimatePresence>
        {showScrollTop && (
          <motion.button
            initial={{ opacity: 0, scale: 0.8, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.8, y: 10 }}
            whileHover={{ scale: 1.1 }}
            whileTap={{ scale: 0.9 }}
            onClick={() => {
              if (mainRef.current) {
                mainRef.current.scrollTo({ top: 0, behavior: 'smooth' });
              }
            }}
            className="fixed bottom-24 right-6 z-50 p-2.5 rounded-full bg-white dark:bg-slate-800 text-orange-500 hover:text-orange-600 shadow-xl border border-gray-100 dark:border-slate-800 flex items-center justify-center cursor-pointer group transition-colors print:hidden"
            title="Scroll to top"
          >
            <div className="relative w-7 h-7 flex items-center justify-center">
              <svg className="absolute transform -rotate-90 w-full h-full">
                <circle
                  cx="14"
                  cy="14"
                  r="12"
                  className="stroke-gray-100 dark:stroke-slate-700/60 fill-none"
                  strokeWidth="2.5"
                />
                <circle
                  cx="14"
                  cy="14"
                  r="12"
                  className="stroke-orange-500 fill-none transition-all duration-100"
                  strokeWidth="2.5"
                  strokeDasharray={`${2 * Math.PI * 12}`}
                  strokeDashoffset={`${2 * Math.PI * 12 * (1 - scrollProgress / 100)}`}
                />
              </svg>
              <ChevronUp className="w-4 h-4 text-orange-500 group-hover:-translate-y-0.5 transition-transform" />
            </div>
          </motion.button>
        )}
      </AnimatePresence>
      


      {/* Floating interactive WhatsApp Support Widget */}
      <WhatsAppWidget />
      
      {/* Floating global Calculator Widget - Admin Only */}
      {isAuthenticated && role === 'admin' && (
        <CalculatorWidget />
      )}

      {/* Nepalese Government-style Official Notice Popup Overlay */}
      <AnimatePresence>
        {showNoticePopup && popupNotice && (
          <NoticePopup
            notice={popupNotice}
            popupTimer={popupTimer}
            onClose={() => dismissNotice(popupNotice.id)}
            fullScreenBlock={false}
          />
        )}
      </AnimatePresence>

      {/* Custom Logout Confirmation Modal */}
      <AnimatePresence>
        {showLogoutConfirm && (
          <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4">
            {/* Backdrop */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setShowLogoutConfirm(false)}
              className="absolute inset-0 bg-slate-950/60 backdrop-blur-sm"
            />
            
            {/* Modal Card */}
            <motion.div
              initial={{ scale: 0.95, opacity: 0, y: 10 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 10 }}
              className="relative w-full max-w-md bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-gray-200 dark:border-slate-800 p-6 overflow-hidden z-10"
            >
              {/* Decorative Accent Bar */}
              <div className="absolute top-0 left-0 right-0 h-1.5 bg-gradient-to-r from-red-500 via-orange-500 to-amber-500" />
              
              <div className="flex flex-col items-center text-center mt-2">
                {/* Logout Warning Circle */}
                <div className="w-12 h-12 rounded-full bg-red-50 dark:bg-red-950/30 flex items-center justify-center text-red-500 dark:text-red-400 mb-4">
                  <LogOut className="w-6 h-6" />
                </div>
                
                <h3 className="text-xl font-extrabold text-gray-900 dark:text-white tracking-tight mb-2">
                  Confirm Logout
                </h3>
                
                <p className="text-sm text-gray-500 dark:text-gray-400 font-medium leading-relaxed max-w-xs mb-6">
                  Are you sure you want to log out of your <span className="font-bold text-gray-700 dark:text-gray-200">Shikshantar Academy</span> portal session? Any unsaved changes will be lost.
                </p>
                
                {/* Action Buttons */}
                <div className="flex flex-col sm:flex-row gap-3 w-full">
                  <button
                    onClick={() => setShowLogoutConfirm(false)}
                    className="flex-1 px-4 py-2.5 bg-gray-100 hover:bg-gray-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-gray-700 dark:text-gray-200 text-xs font-black uppercase tracking-widest rounded-xl transition-all cursor-pointer text-center"
                  >
                    No, Cancel
                  </button>
                  <button
                    onClick={() => {
                      setShowLogoutConfirm(false);
                      handleLogout();
                    }}
                    className="flex-1 px-4 py-2.5 bg-red-600 hover:bg-red-700 text-white text-xs font-black uppercase tracking-widest rounded-xl transition-all shadow-md shadow-red-500/10 cursor-pointer text-center"
                  >
                    Yes, Log Out
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Gmail-Style Floating Hover Flyout for Collapsed Desktop Sidebar (Portaled to body to prevent overflow clipping) */}
      {flyoutState && isSidebarCollapsed && (() => {
        const activeItem = navigation.find(n => n.name === flyoutState.name);
        if (!activeItem) return null;
        const Icon = activeItem.icon;
        const isActive = location.pathname === activeItem.href;

        return createPortal(
          <div
            style={{
              position: 'fixed',
              top: `${flyoutState.top}px`,
              left: `${flyoutState.left}px`,
              zIndex: 9999
            }}
            className="pointer-events-auto transition-opacity duration-150 animate-in fade-in-50 zoom-in-95"
            onMouseEnter={handleFlyoutMouseEnter}
            onMouseLeave={handleFlyoutMouseLeave}
          >
            {/* Invisible mouse travel bridge between icon and flyout */}
            <div className="absolute -left-3.5 top-0 bottom-0 w-3.5 bg-transparent pointer-events-auto" />

            <Link
              to={activeItem.href}
              onClick={() => {
                clearFlyoutTimeouts();
                setFlyoutState(null);
              }}
              className={`relative flex items-center gap-3 px-3.5 py-2.5 rounded-xl shadow-2xl border text-left cursor-pointer transition-all min-w-[195px] max-w-[285px] group block ${
                isActive
                  ? 'bg-amber-500 text-slate-950 font-black border-amber-400 shadow-amber-500/25 ring-2 ring-amber-400/30'
                  : 'bg-slate-900/98 dark:bg-slate-950/98 text-white border-slate-700/80 hover:border-amber-400/80 shadow-black/60'
              }`}
            >
              {/* Subtle triangle arrow pointing towards the icon */}
              <div
                className={`absolute -left-1.5 top-1/2 -translate-y-1/2 w-0 h-0 border-y-[6px] border-y-transparent border-r-[6px] ${
                  isActive ? 'border-r-amber-500' : 'border-r-slate-900 dark:border-r-slate-950'
                }`}
              />

              <div
                className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                  isActive
                    ? 'bg-black/15 text-slate-950'
                    : 'bg-white/10 text-amber-400 group-hover:bg-amber-500 group-hover:text-slate-950 transition-colors'
                }`}
              >
                <Icon className="w-4.5 h-4.5 shrink-0" />
              </div>

              <div className="min-w-0 flex-1">
                <div
                  className={`text-xs font-bold truncate leading-tight ${
                    isActive ? 'text-slate-950' : 'text-white'
                  }`}
                >
                  {activeItem.name}
                </div>
                <div
                  className={`text-[9.5px] font-bold uppercase tracking-wider mt-0.5 ${
                    isActive ? 'text-slate-800' : 'text-slate-400'
                  }`}
                >
                  {activeItem.group}
                </div>
              </div>
            </Link>
          </div>,
          document.body
        );
      })()}

      {/* Real-time Floating In-Portal Toast Alert for New App / Bell Notifications */}
      {liveToastNotif && (
        <div className="fixed bottom-5 right-5 z-[9999] max-w-sm w-full px-4 sm:px-0 pointer-events-auto animate-in fade-in slide-in-from-bottom-4 duration-200">
          <div
            onClick={() => {
              const target = liveToastNotif;
              setLiveToastNotif(null);
              markPrivateNotificationRead(target.id, target.link);
            }}
            className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-blue-200 dark:border-blue-800 p-4 flex items-start gap-3 cursor-pointer hover:border-blue-400 transition-colors"
          >
            <div className="p-2 rounded-xl bg-blue-50 dark:bg-blue-950/60 shrink-0">
              {getNotificationIcon(liveToastNotif.type)}
            </div>
            <div className="flex-1 min-w-0 text-left">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                  {(liveToastNotif.type || 'ALERT').replace(/_/g, ' ')}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setLiveToastNotif(null);
                  }}
                  aria-label="Dismiss notification"
                  className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-0.5 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="text-xs font-bold text-slate-900 dark:text-white mt-0.5 leading-snug">
                {liveToastNotif.title}
              </div>
              {liveToastNotif.message && (
                <div className="text-[11px] text-slate-600 dark:text-slate-300 line-clamp-2 mt-0.5">
                  {liveToastNotif.message}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
