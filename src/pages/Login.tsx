import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { 
  Lock, 
  Mail, 
  User, 
  ArrowLeft, 
  Eye, 
  EyeOff,
  CheckCircle2,
  ShieldAlert,
  RotateCw,
  Check
} from 'lucide-react';
import { auth, db, firebaseConfig } from '../firebase';
import { 
  GoogleAuthProvider,
  browserPopupRedirectResolver,
  signInWithPopup,
  signInWithEmailAndPassword, 
  sendPasswordResetEmail,
  confirmPasswordReset,
  signOut
} from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { motion } from 'motion/react';
import TurnstileWidget from '../components/common/TurnstileWidget';
import BrandedLoader from '../components/common/BrandedLoader';
import { useAuth } from '../contexts/AuthContext';
import { resolveLoginUsernameToAuthEmail } from '../lib/siblingFamilyAccountEngine';

const LOCK_STORAGE_KEY = 'shikshantar_login_lock_until';

function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

const BOOTSTRAP_OWNER_EMAIL = 'rahulsah4534@gmail.com';

const logoUrl = "/logo-transparent.webp";
const logoFallback = "/logo-transparent.png";

const ensureSafePassword = (pwd: string) => {
  if (pwd.length < 6) {
    return `${pwd}_shikshantar`;
  }
  return pwd;
};

type View = 'login' | 'forgot' | 'reset';

export default function Login({ setIsAuthenticated }: { setIsAuthenticated?: (val: boolean) => void }) {
  const { refreshProfile } = useAuth();
  const [searchParams] = useSearchParams();
  const [view, setView] = useState<View>('login');
  
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [focusedField, setFocusedField] = useState<string | null>(null);
  
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const [stagingGoogleLoading, setStagingGoogleLoading] = useState(false);
  const [isSigningInRedirect, setIsSigningInRedirect] = useState(false);
  
  // Server-verified Cloudflare Turnstile token + reset keys
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [forgotTurnstileResetKey, setForgotTurnstileResetKey] = useState(0);
  const readStoredLockoutMs = (): number => {
    try {
      const localVal = Number(localStorage.getItem(LOCK_STORAGE_KEY) || 0);
      const sessionVal = Number(sessionStorage.getItem(LOCK_STORAGE_KEY) || 0);
      const saved = Math.max(localVal, sessionVal);
      return saved > Date.now() ? saved : 0;
    } catch {
      return 0;
    }
  };

  const clearStoredLockout = () => {
    try {
      localStorage.removeItem(LOCK_STORAGE_KEY);
    } catch {}
    try {
      sessionStorage.removeItem(LOCK_STORAGE_KEY);
    } catch {}
  };

  const [lockedUntilMs, setLockedUntilMs] = useState<number>(() => readStoredLockoutMs());
  const [lockRemainingSeconds, setLockRemainingSeconds] = useState<number>(() => {
    const saved = readStoredLockoutMs();
    return saved > Date.now() ? Math.ceil((saved - Date.now()) / 1000) : 0;
  });
  const [remainingAttempts, setRemainingAttempts] = useState<number | null>(null);
  const [oobCode, setOobCode] = useState<string | null>(null);

  const usernameInputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  const applyLockoutUntil = (untilMs: number, customMsg?: string) => {
    const safeUntil = untilMs > Date.now() ? untilMs : Date.now() + 5 * 60 * 1000;
    setLockedUntilMs(safeUntil);
    setLockRemainingSeconds(Math.max(1, Math.ceil((safeUntil - Date.now()) / 1000)));
    setRemainingAttempts(0);
    try {
      localStorage.setItem(LOCK_STORAGE_KEY, String(safeUntil));
    } catch {}
    try {
      sessionStorage.setItem(LOCK_STORAGE_KEY, String(safeUntil));
    } catch {}
    if (customMsg) {
      setError(customMsg);
    }
  };

  useEffect(() => {
    const onStorageSync = (e: StorageEvent) => {
      if (e.key === LOCK_STORAGE_KEY) {
        const nextMs = readStoredLockoutMs();
        setLockedUntilMs(nextMs);
        setLockRemainingSeconds(nextMs > Date.now() ? Math.ceil((nextMs - Date.now()) / 1000) : 0);
      }
    };
    window.addEventListener('storage', onStorageSync);
    return () => window.removeEventListener('storage', onStorageSync);
  }, []);

  useEffect(() => {
    if (!lockedUntilMs || lockedUntilMs <= Date.now()) {
      setLockRemainingSeconds(0);
      clearStoredLockout();
      return;
    }

    const tick = () => {
      const diff = lockedUntilMs - Date.now();
      if (diff <= 0) {
        setLockedUntilMs(0);
        setLockRemainingSeconds(0);
        setRemainingAttempts(null);
        setError('');
        clearStoredLockout();
      } else {
        setLockRemainingSeconds(Math.ceil(diff / 1000));
      }
    };

    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [lockedUntilMs]);

  useEffect(() => {
    const mode = searchParams.get('mode');
    const code = searchParams.get('oobCode');
    if (mode === 'resetPassword' && code) {
      setOobCode(code);
      setView('reset');
    }
    
    const reason = searchParams.get('reason');
    if (reason === 'expired') {
      setError('Your session has expired due to inactivity. Please sign in again.');
    } else if (reason === 'manual') {
      setMessage('You have been signed out successfully.');
    } else if (reason === 'device_verification_cancelled') {
      setMessage('Device verification was cancelled. You have been signed out safely.');
    } else if (reason === 'device_verification_error') {
      setError('Device verification could not be completed. Please sign in again.');
    }
  }, [searchParams]);

  const handleContinueAsGuest = () => {
    localStorage.removeItem('userRole');
    localStorage.removeItem('userRoleOverride');
    localStorage.setItem('isGuest', 'true');
    localStorage.removeItem('studentId');
    localStorage.removeItem('studentClass');
    localStorage.removeItem('adminSearchStudentId');
    localStorage.removeItem('teacherSubjects');
    setIsAuthenticated?.(false);
    navigate('/');
  };

  const resetLoginTurnstile = () => {
    setTurnstileToken('');
    setTurnstileResetKey(k => k + 1);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (lockRemainingSeconds > 0) {
      setError(`Account temporarily locked. Please wait ${formatCountdown(lockRemainingSeconds)} before trying again.`);
      return;
    }

    if (!turnstileToken) {
      setError('Please complete the Cloudflare Turnstile security verification before signing in.');
      return;
    }

    localStorage.removeItem('userRole');
    localStorage.removeItem('studentId');
    localStorage.removeItem('studentClass');
    localStorage.removeItem('adminSearchStudentId');
    localStorage.removeItem('isGuest');
    localStorage.removeItem('teacherSubjects');
    
    setLoading(true);

    try {
      const emailInput = email.trim();
      let emailToAuth = emailInput;

      if (!emailToAuth.includes('@')) {
        emailToAuth = await resolveLoginUsernameToAuthEmail(emailInput);
      }

      const cleanEmail = emailToAuth.trim().toLowerCase();

      // 1. Fail-closed server-side brute-force lockout & Cloudflare Turnstile verification gate
      try {
        const precheckRes = await fetch('/api/auth/login-precheck', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            identifier: cleanEmail,
            turnstileToken,
            action: 'login'
          })
        });
        const precheckData = await precheckRes.json().catch(() => ({}));
        if (precheckRes.status === 429 || precheckData.locked) {
          const untilMs = precheckData.lockedUntil
            ? Date.parse(precheckData.lockedUntil)
            : Date.now() + Number(precheckData.retryAfterSeconds || 300) * 1000;
          applyLockoutUntil(
            untilMs,
            precheckData.error || 'Account temporarily locked after 4 consecutive failed attempts. Please wait 5 minutes.'
          );
          resetLoginTurnstile();
          setLoading(false);
          return;
        }
        if (!precheckRes.ok || precheckData.allowed !== true) {
          if (precheckData.error) {
            setError(precheckData.error);
          } else if (precheckRes.status >= 500) {
            setError(`Login security service is temporarily unavailable (HTTP ${precheckRes.status}). Please wait a few seconds and try again.`);
          } else {
            setError('Cloudflare Turnstile security verification failed. Please verify again.');
          }
          resetLoginTurnstile();
          setLoading(false);
          return;
        }
      } catch {
        setError('Security verification service is unreachable. Login blocked for your protection. Please try again.');
        resetLoginTurnstile();
        setLoading(false);
        return;
      }

      // Keep Turnstile widget steady on success; reset only on auth failure/block branches below

      let userCredential;
      // Firebase Auth requires at least 6 characters; if user entered a legacy <6-char PIN, pad immediately on first call
      const primaryPasswordCandidate = password.length < 6 ? ensureSafePassword(password) : password;
      try {
        userCredential = await signInWithEmailAndPassword(auth, cleanEmail, primaryPasswordCandidate);
      } catch (signInErr: any) {
        const errCode = String(signInErr?.code || '');
        if (errCode === 'auth/network-request-failed' || errCode === 'auth/too-many-requests') {
          throw signInErr;
        }

        // Only try legacy/trimmed fallback variations when input had surrounding spaces or _shikshantar suffix
        const trimmedPwd = password.trim();
        const fallbackCandidates: string[] = [];
        if (trimmedPwd && trimmedPwd !== password) {
          fallbackCandidates.push(trimmedPwd.length < 6 ? ensureSafePassword(trimmedPwd) : trimmedPwd);
        }
        if (password.endsWith('_shikshantar')) {
          const stripped = password.replace(/_shikshantar$/, '');
          if (stripped.length >= 6) fallbackCandidates.push(stripped);
        }
        const attempts = fallbackCandidates.filter(
          (p, idx, arr) => p !== primaryPasswordCandidate && arr.indexOf(p) === idx
        );

        let resolved = false;
        for (const candidate of attempts) {
          try {
            userCredential = await signInWithEmailAndPassword(auth, cleanEmail, candidate);
            resolved = true;
            break;
          } catch (fallbackErr: any) {
            const fbCode = String(fallbackErr?.code || '');
            if (fbCode === 'auth/network-request-failed' || fbCode === 'auth/too-many-requests') {
              throw fallbackErr;
            }
          }
        }
        if (!resolved) {
          try {
            const failRes = await fetch('/api/auth/login-attempt', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ identifier: cleanEmail, outcome: 'FAILURE' })
            });
            const failData = await failRes.json().catch(() => ({}));
            if (failRes.status === 429 || failData.locked) {
              const untilMs = failData.lockedUntil
                ? Date.parse(failData.lockedUntil)
                : Date.now() + Number(failData.retryAfterSeconds || 300) * 1000;
              applyLockoutUntil(
                untilMs,
                failData.error || 'Account temporarily locked for 5 minutes after 4 consecutive failed password attempts.'
              );
              resetLoginTurnstile();
              setLoading(false);
              return;
            }
            if (typeof failData.remainingAttemptsBeforeCooldown === 'number') {
              setRemainingAttempts(failData.remainingAttemptsBeforeCooldown);
              setError(
                `Invalid username or password. ${failData.remainingAttemptsBeforeCooldown} attempt${failData.remainingAttemptsBeforeCooldown === 1 ? '' : 's'} remaining before temporary 5-minute lock.`
              );
              resetLoginTurnstile();
              setLoading(false);
              return;
            }
          } catch {
            // fall through to generic invalid credential error
          }
          throw signInErr;
        }
      }

      // Reset server-side failed login counter using verified Firebase ID token
      try {
        const idToken = await userCredential.user.getIdToken();
        const resetAttemptRes = await fetch('/api/auth/login-attempt', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${idToken}`
          },
          body: JSON.stringify({ identifier: cleanEmail, outcome: 'SUCCESS' })
        });
        if (resetAttemptRes.status === 423) {
          const lockData = await resetAttemptRes.json().catch(() => ({}));
          await signOut(auth);
          const untilMs = lockData.lockedUntil
            ? Date.parse(lockData.lockedUntil)
            : Date.now() + Number(lockData.retryAfterSeconds || 300) * 1000;
          applyLockoutUntil(
            untilMs,
            lockData.error || 'Account is temporarily locked. Please wait before signing in.'
          );
          resetLoginTurnstile();
          setLoading(false);
          return;
        }
      } catch {
        // non-blocking
      }

      setRemainingAttempts(null);
      setLockedUntilMs(0);
      setLockRemainingSeconds(0);
      clearStoredLockout();
      
      const userSnap = await getDoc(doc(db, 'users', userCredential.user.uid));
      const isVerifiedOwner =
        (userCredential.user.email || '').trim().toLowerCase() === BOOTSTRAP_OWNER_EMAIL &&
        userCredential.user.emailVerified === true;

      if (userSnap.exists()) {
        const userData = userSnap.data();
        const stUpper = String(userData.status || '').trim().toUpperCase();
        if (stUpper === 'PENDING') {
          await signOut(auth);
          setError('Invalid username or password.');
          resetLoginTurnstile();
          setLoading(false);
          return;
        }

        if (
          userData.deleted === true ||
          userData.active === false ||
          ['BLOCKED', 'REJECTED', 'SUSPENDED', 'INACTIVE', 'DELETED', 'ARCHIVED', 'AUTH_DELETED_PENDING_FINALIZATION', 'DELETION_PENDING'].includes(stUpper)
        ) {
          await signOut(auth);
          setError('Your account has been deactivated. Please contact school administration.');
          resetLoginTurnstile();
          setLoading(false);
          return;
        }

        if (!userData.role && !isVerifiedOwner) {
          await signOut(auth);
          setError('Invalid username or password.');
          resetLoginTurnstile();
          setLoading(false);
          return;
        }

        if (userData.children && userData.children.length > 0) {
          localStorage.setItem('studentId', userData.children[0].studentId);
        } else if (userData.studentId) {
          localStorage.setItem('studentId', userData.studentId);
        }
      } else if (!isVerifiedOwner) {
        await signOut(auth);
        setError('Invalid username or password.');
        resetLoginTurnstile();
        setLoading(false);
        return;
      }

      try {
        localStorage.setItem('shikshantar_last_activity', Date.now().toString());
      } catch {}

      setIsSigningInRedirect(true);
      await refreshProfile().catch(() => {});
      setIsAuthenticated?.(true);
      navigate('/');
    } catch (err: any) {
      setIsSigningInRedirect(false);
      if (
        err.code === 'auth/wrong-password' || 
        err.code === 'auth/user-not-found' || 
        err.code === 'auth/invalid-credential' || 
        err.code === 'auth/invalid-email' ||
        String(err.message).includes('auth/invalid-credential') ||
        String(err.message).includes('auth/user-not-found')
      ) {
         setError('Invalid username or password.');
      } else if (err.code === 'auth/too-many-requests' || String(err.message).includes('too-many-requests')) {
         setError('Access to this account has been temporarily disabled due to many failed login attempts. Please try again later.');
      } else if (err.code === 'auth/network-request-failed' || String(err.message).includes('network-request-failed')) {
         setError('Network connection failed. Please check your internet connection and try again.');
      } else {
         setError('Invalid username or password.');
      }
      resetLoginTurnstile();
    } finally {
      setLoading(false);
    }
  };

  const isStagingPortalActive = firebaseConfig.projectId !== 'project-4b410c97-a152-49e7-940';

  const handleStagingGoogleSignIn = async () => {
    if (!isStagingPortalActive || stagingGoogleLoading || loading) return;
    setError('');
    setMessage('');
    setStagingGoogleLoading(true);
    try {
      const stagingProvider = new GoogleAuthProvider();
      stagingProvider.setCustomParameters({ prompt: 'select_account' });

      const result = await Promise.race([
        signInWithPopup(auth, stagingProvider, browserPopupRedirectResolver),
        new Promise<never>((_, reject) =>
          setTimeout(() => {
            const timeoutErr: any = new Error('Google sign-in popup timed out or was blocked by the browser.');
            timeoutErr.code = 'auth/popup-timeout';
            reject(timeoutErr);
          }, 90000)
        )
      ]);

      if (!result?.user) {
        setError('Google sign-in did not complete.');
        return;
      }

      const signedUser = result.user;
      const isVerifiedOwner =
        (signedUser.email || '').trim().toLowerCase() === BOOTSTRAP_OWNER_EMAIL &&
        signedUser.emailVerified === true;

      let hasUserDoc = false;
      try {
        const userSnap = await Promise.race([
          getDoc(doc(db, 'users', signedUser.uid)),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Staging profile lookup timed out')), 8000)
          )
        ]);
        hasUserDoc = userSnap.exists();
      } catch (lookupErr) {
        if (!isVerifiedOwner) {
          throw lookupErr;
        }
      }

      if (!hasUserDoc && !isVerifiedOwner) {
        await signOut(auth);
        setError('Your Google account does not have an active staging profile.');
        return;
      }

      try {
        localStorage.setItem('shikshantar_last_activity', Date.now().toString());
      } catch {}
      setIsSigningInRedirect(true);
      await Promise.race([
        refreshProfile().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 6000))
      ]);
      setIsAuthenticated?.(true);
      navigate('/');
    } catch (err: any) {
      setIsSigningInRedirect(false);
      const code = String(err?.code || '');
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setError('Google sign-in popup was closed before completion. Please try again.');
      } else if (code === 'auth/popup-blocked') {
        setError('Popup was blocked by your browser. Please allow popups for this site and try again.');
      } else if (code === 'auth/popup-timeout') {
        setError('Google sign-in timed out. Please allow popups, ensure you are not blocking third-party auth popups, and try again.');
      } else if (code === 'auth/unauthorized-domain') {
        setError(`This domain (${window.location.hostname}) is not authorized in staging Firebase Auth.`);
      } else {
        setError(err?.message || 'Staging Google sign-in failed.');
      }
    } finally {
      setStagingGoogleLoading(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMessage('');
    
    const inputIdentifier = email.trim();
    if (!inputIdentifier) {
      setError('Please enter your username or registered email address.');
      return;
    }

    if (!turnstileToken) {
      setError('Please complete the Cloudflare Turnstile security verification before requesting a password reset.');
      return;
    }

    setLoading(true);
    try {
      let emailToSend = inputIdentifier;
      if (!emailToSend.includes('@')) {
        emailToSend = await resolveLoginUsernameToAuthEmail(inputIdentifier);
      }

      const resetCheckRes = await fetch('/api/auth/password-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          identifier: emailToSend,
          turnstileToken
        })
      });
      const resetCheckData = await resetCheckRes.json().catch(() => ({}));
      setTurnstileToken('');
      setForgotTurnstileResetKey(k => k + 1);
      if (resetCheckRes.status === 429) {
        setError(resetCheckData.error || 'Password reset limit reached (maximum 2 requests per 5 minutes). Please wait before trying again.');
        setLoading(false);
        return;
      }
      if (!resetCheckRes.ok) {
        setError(resetCheckData.error || 'Security verification failed. Please complete Turnstile again.');
        setLoading(false);
        return;
      }

      const isSyntheticStudent = !inputIdentifier.includes('@') || emailToSend.toLowerCase().endsWith('@shikshantar.edu.np');
      if (resetCheckData?.allowClientFallback === true && !isSyntheticStudent) {
        await sendPasswordResetEmail(auth, emailToSend).catch(() => {});
      }

      setMessage(
        resetCheckData?.message ||
          'If an account is registered with those details, password reset instructions have been sent. Student accounts without a linked guardian recovery email should contact the school administration office for assistance.'
      );
    } catch (err: any) {
      setTurnstileToken('');
      setForgotTurnstileResetKey(k => k + 1);
      if (err.code === 'auth/too-many-requests') {
        setError('Too many requests. Please try again later.');
      } else {
        setMessage('If an account is registered with those details, password reset instructions have been sent.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMessage('');

    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    const validatePasswordRule = (pass: string) => {
      if (pass.length < 8) return 'Password must be at least 8 characters long.';
      if (!/[A-Z]/.test(pass)) return 'Password must contain at least one uppercase letter.';
      if (!/[a-z]/.test(pass)) return 'Password must contain at least one lowercase letter.';
      if (!/[0-9]/.test(pass)) return 'Password must contain at least one number.';
      if (!/[!@#$%^&*(),.?":{}|<>]/.test(pass)) return 'Password must contain at least one special character.';
      return null;
    };

    const passwordValidationError = validatePasswordRule(password);
    if (passwordValidationError) {
      setError(passwordValidationError);
      return;
    }

    if (!oobCode) {
      setError('Invalid or missing password reset link.');
      return;
    }

    setLoading(true);
    try {
      await confirmPasswordReset(auth, oobCode, ensureSafePassword(password));
      setMessage('Password has been reset successfully! You can now log in.');
      setTimeout(() => {
        setView('login');
        setPassword('');
        setConfirmPassword('');
        setMessage('');
      }, 2500);
    } catch (err: any) {
      setError('Failed to reset password. The link might be expired or already used.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-[#0f131c] text-slate-100 flex flex-col justify-center items-center relative overflow-x-hidden font-sans selection:bg-amber-500 selection:text-slate-900 py-8 px-4 sm:px-6">
      {isSigningInRedirect && view === 'login' && (
        <BrandedLoader fullScreen message="Signing in securely..." />
      )}

      {/* ========================================================================= */}
      {/* LAYER 1: LUMINOUS STUDIO CORNER-GLOW INSTITUTIONAL BACKGROUND             */}
      {/* ========================================================================= */}
      <div className="absolute inset-0 bg-gradient-to-br from-[#162033] via-[#101829] to-[#0b1120] z-0 pointer-events-none" />

      {/* 4-Corner Soft Luminous Light Washes reflecting gently inward toward the crest */}
      <div
        className="absolute inset-0 z-0 pointer-events-none"
        style={{
          backgroundImage: [
            'radial-gradient(ellipse 46% 48% at 0% 0%, rgba(37, 99, 235, 0.34) 0%, rgba(37, 99, 235, 0.09) 48%, transparent 78%)',
            'radial-gradient(ellipse 46% 48% at 100% 0%, rgba(245, 158, 11, 0.26) 0%, rgba(245, 158, 11, 0.07) 48%, transparent 78%)',
            'radial-gradient(ellipse 46% 48% at 0% 100%, rgba(185, 28, 28, 0.28) 0%, rgba(185, 28, 28, 0.08) 48%, transparent 78%)',
            'radial-gradient(ellipse 46% 48% at 100% 100%, rgba(14, 165, 233, 0.30) 0%, rgba(14, 165, 233, 0.08) 48%, transparent 78%)',
          ].join(', '),
        }}
      />
      
      {/* Subtle Dot Grid Pattern Overlay */}
      <div 
        className="absolute inset-0 z-0 opacity-[0.14] pointer-events-none"
        style={{
          backgroundImage: 'radial-gradient(rgba(255, 255, 255, 0.38) 1px, transparent 1px)',
          backgroundSize: '26px 26px'
        }}
      />

      {/* Soft Center Crest Reflection Aura */}
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[760px] h-[760px] rounded-full bg-red-900/16 blur-[150px] pointer-events-none z-0" />
      <div className="absolute top-1/3 left-1/2 -translate-x-1/2 w-[540px] h-[540px] rounded-full bg-amber-400/12 blur-[120px] pointer-events-none z-0" />

      {/* ========================================================================= */}
      {/* LAYER 2: SHIKSHANTAR ACADEMY EMBLEM AS PROMINENT WATERMARK BACKGROUND      */}
      {/* ========================================================================= */}
      <div className="absolute inset-0 z-0 flex items-center justify-center pointer-events-none select-none overflow-hidden">
        <div className="relative w-[370px] h-[370px] sm:w-[700px] sm:h-[700px] lg:w-[860px] lg:h-[860px] flex items-center justify-center">
          {/* Subtle Ambient Halo behind Background Logo */}
          <div className="absolute inset-10 rounded-full bg-gradient-to-tr from-red-800/15 via-amber-400/10 to-slate-300/10 blur-3xl pointer-events-none" />
          
          <img 
            src={logoUrl} 
            alt="Shikshantar Academy Background Crest" 
            className="w-full h-full object-contain filter contrast-110 saturate-110 drop-shadow-[0_0_70px_rgba(0,0,0,0.55)] opacity-[0.55]"
            onError={(e) => {
              const target = e.currentTarget;
              if (target.src !== logoFallback) {
                target.src = logoFallback;
              }
            }}
          />
        </div>
      </div>

      {/* ========================================================================= */}
      {/* LAYER 3: MASTER LOGIN CARD                                                */}
      {/* ========================================================================= */}
      <div className="relative z-10 w-full max-w-[460px] sm:max-w-[490px] my-auto">
        
        {/* Outer Aura Glow Ring (Royal Blue / Sky / Academic Gold Glow) */}
        <div 
          className="absolute -inset-2 rounded-[42px] bg-gradient-to-tr from-blue-500/45 via-sky-400/45 to-amber-400/45 opacity-90 blur-xl pointer-events-none"
          aria-hidden="true"
        />

        <motion.div
          initial={{ opacity: 0, y: 15 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: "easeOut" }}
          className="relative w-full rounded-[34px] sm:rounded-[38px] p-[5px] sm:p-[6px] shadow-[0_30px_80px_rgba(0,0,0,0.65),0_0_60px_rgba(37,99,235,0.28)] overflow-hidden bg-transparent ring-1 ring-white/25"
        >
          {/* Rotating High-Visibility Blue & Gold Outer Box Border Line (masked strictly to outer rim so center remains genuinely translucent) */}
          <div
            className="absolute inset-0 rounded-[34px] sm:rounded-[38px] p-[5px] sm:p-[6px] overflow-hidden pointer-events-none z-0"
            style={{
              WebkitMask: 'linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)',
              WebkitMaskComposite: 'xor',
              maskComposite: 'exclude',
            }}
            aria-hidden="true"
          >
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[1150px] h-[1150px] animate-login-border-spin" />
          </div>

          {/* Form Content — Frosted Translucent Glass Surface */}
          <div className="relative z-10 flex flex-col w-full rounded-[29px] sm:rounded-[32px] bg-white/56 backdrop-blur-[4px] text-[#061e40] p-5 sm:p-8 overflow-hidden shadow-[inset_0_1px_1px_rgba(255,255,255,0.85)] border border-white/60">
            
            {/* Header School Logo & Identity Row */}
            <div className="flex items-center gap-3.5 sm:gap-4 mb-5">
              <div className="w-20 h-20 sm:w-24 sm:h-24 shrink-0 flex items-center justify-center">
                <img 
                  src={logoUrl} 
                  alt="Shikshantar Academy Crest" 
                  className="w-full h-full object-contain filter contrast-105 drop-shadow-[0_6px_14px_rgba(15,23,42,0.24)]"
                  onError={(e) => {
                    const target = e.currentTarget;
                    if (target.src !== logoFallback) {
                      target.src = logoFallback;
                    }
                  }}
                />
              </div>
              <div className="flex flex-col min-w-0 flex-1">
                <h1 className="text-[19px] sm:text-[23px] font-serif font-black tracking-wide leading-[1.12] [text-shadow:0_1px_2px_rgba(255,255,255,0.95),0_0_12px_rgba(255,255,255,0.85)]">
                  <span className="text-[#0c3278] block">
                    SHIKSHANTAR
                  </span>
                  <span className="text-[#991b1b] block">
                    ACADEMY
                  </span>
                </h1>
                <p className="text-[11px] sm:text-xs font-serif italic font-semibold text-slate-800 tracking-wide mt-0.5 [text-shadow:0_1px_2px_rgba(255,255,255,0.9)]">
                  A School For Inspiring Minds
                </p>
                <div className="h-[2.5px] w-24 rounded-full bg-gradient-to-r from-[#0c3278] via-[#991b1b] to-[#d97706] my-1.5 shadow-[0_1px_4px_rgba(255,255,255,0.75)]" />
                <p className="text-sm sm:text-[15px] font-extrabold text-[#111827] tracking-tight flex items-center gap-1.5 [text-shadow:0_1px_2px_rgba(255,255,255,0.95)]">
                  <span>Welcome Back</span>
                  <span className="text-base sm:text-lg leading-none" role="img" aria-label="Namaste">🙏</span>
                </p>
              </div>
            </div>

            {/* Title Section */}
            <div className="mb-5 text-left">
              {view !== 'login' && (
                <h2 className="text-2xl sm:text-[28px] font-serif font-black text-[#061e40] tracking-tight leading-tight mb-1 [text-shadow:0_1px_2px_rgba(255,255,255,0.9)]">
                  {view === 'forgot' && 'Reset Password'}
                  {view === 'reset' && 'Create New Password'}
                </h2>
              )}
              <p className="text-xs sm:text-sm text-[#061e40] font-bold [text-shadow:0_1px_2px_rgba(255,255,255,0.9)]">
                {view === 'login' && 'Sign in to access your academy portal securely'}
                {view === 'forgot' && 'Enter your username or email to receive password reset instructions.'}
                {view === 'reset' && 'Enter your new secure password below.'}
              </p>
            </div>

            {/* Feedback Messages & Lockout Countdown */}
            {lockRemainingSeconds > 0 && view === 'login' && (
              <div className="mb-4 p-3.5 bg-amber-50 border border-amber-300 text-amber-900 rounded-2xl text-xs font-bold flex items-center justify-between gap-3 shadow-xs">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 shrink-0 text-amber-600" />
                  <span>Temporary security lockout active. Please wait before signing in again.</span>
                </div>
                <span className="font-mono text-sm font-black px-2.5 py-1 rounded-lg bg-amber-100 text-amber-900 border border-amber-300 shrink-0">
                  {formatCountdown(lockRemainingSeconds)}
                </span>
              </div>
            )}

            {error && (
              <div className="mb-4 p-3 bg-red-50 border border-red-200 text-red-700 rounded-2xl text-xs font-bold flex items-center gap-2 shadow-xs">
                <ShieldAlert className="w-4 h-4 shrink-0 text-red-600" />
                <span>{error}</span>
              </div>
            )}

            {remainingAttempts !== null && remainingAttempts > 0 && remainingAttempts < 4 && lockRemainingSeconds === 0 && view === 'login' && (
              <div className="mb-4 px-3 py-2 bg-slate-100 border border-slate-200 text-slate-700 rounded-xl text-[11px] font-semibold">
                Security Notice: {remainingAttempts} failed attempt{remainingAttempts === 1 ? '' : 's'} left before a 5-minute cooldown lock.
              </div>
            )}

            {message && (
              <div className="mb-4 p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-2xl text-xs font-bold flex items-center gap-2 shadow-xs">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                <span>{message}</span>
              </div>
            )}

            {/* --- 1. LOGIN VIEW FORM --- */}
            {view === 'login' && (
              <form onSubmit={handleLogin} className="space-y-4">
                
                {/* USERNAME INPUT WITH REVOLVING MULTI-COLOR BORDER ON FOCUS */}
                <div>
                  <label className="block text-[11px] font-extrabold text-[#092b4c] tracking-wider mb-1.5 uppercase">
                    USERNAME
                  </label>
                  
                  <div className="relative rounded-2xl p-[2px] overflow-hidden transition-all duration-300">
                    {/* Multi-color revolving gradient border when selected */}
                    {focusedField === 'username' ? (
                      <div 
                        className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[300%] h-[300%] animate-rainbow-spin pointer-events-none"
                        style={{
                          background: 'conic-gradient(from 0deg, #3b82f6, #06b6d4, #10b981, #f59e0b, #ef4444, #8b5cf6, #3b82f6)'
                        }}
                      />
                    ) : (
                      <div className="absolute inset-0 border border-slate-500/45 rounded-2xl pointer-events-none" />
                    )}

                    {/* Inner Input Card — translucent when idle, solid highlighted tint when active/filled */}
                    <div
                      className={`relative flex items-center rounded-[14px] overflow-hidden z-10 transition-colors duration-200 ${
                        focusedField === 'username' || email.length > 0
                          ? 'bg-[#eaf3ff]/95 shadow-inner'
                          : 'bg-white/55 backdrop-blur-xs'
                      }`}
                    >
                      <div className="pl-4 pr-1 flex items-center pointer-events-none">
                        <User className={`w-4.5 h-4.5 transition-colors ${focusedField === 'username' || email.length > 0 ? 'text-[#1d4ed8]' : 'text-slate-600'}`} />
                      </div>
                      <input
                        ref={usernameInputRef}
                        type="text"
                        required
                        value={email}
                        onFocus={() => setFocusedField('username')}
                        onBlur={() => setFocusedField(null)}
                        onChange={(e) => setEmail(e.target.value)}
                        className={`w-full py-3.5 pr-4 pl-2 text-sm bg-transparent border-0 focus:outline-none placeholder:text-slate-600/80 transition-colors ${
                          focusedField === 'username' || email.length > 0
                            ? 'text-[#0c2d6b] font-bold caret-[#1d4ed8]'
                            : 'text-slate-900 font-semibold'
                        }`}
                        placeholder="Enter User ID (e.g. STU000001) or Email"
                      />
                    </div>
                  </div>
                </div>

                {/* PASSWORD INPUT WITH REVOLVING MULTI-COLOR BORDER & BOLD CHARACTERS */}
                <div>
                  <label className="block text-[11px] font-extrabold text-[#092b4c] tracking-wider mb-1.5 uppercase">
                    PASSWORD
                  </label>
                  
                  <div className="relative rounded-2xl p-[2px] overflow-hidden transition-all duration-300">
                    {/* Multi-color revolving gradient border when selected */}
                    {focusedField === 'password' ? (
                      <div 
                        className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[300%] h-[300%] animate-rainbow-spin pointer-events-none"
                        style={{
                          background: 'conic-gradient(from 0deg, #3b82f6, #06b6d4, #10b981, #f59e0b, #ef4444, #8b5cf6, #3b82f6)'
                        }}
                      />
                    ) : (
                      <div className="absolute inset-0 border border-slate-500/45 rounded-2xl pointer-events-none" />
                    )}

                    {/* Inner Input Card — translucent when idle, solid highlighted tint when active/filled */}
                    <div
                      className={`relative flex items-center rounded-[14px] overflow-hidden z-10 transition-colors duration-200 ${
                        focusedField === 'password' || password.length > 0
                          ? 'bg-[#eaf3ff]/95 shadow-inner'
                          : 'bg-white/55 backdrop-blur-xs'
                      }`}
                    >
                      <div className="pl-4 pr-1 flex items-center pointer-events-none">
                        <Lock className={`w-4.5 h-4.5 transition-colors ${focusedField === 'password' || password.length > 0 ? 'text-[#1d4ed8]' : 'text-slate-600'}`} />
                      </div>
                      <input
                        type={showPassword ? "text" : "password"}
                        required
                        value={password}
                        onFocus={() => setFocusedField('password')}
                        onBlur={() => setFocusedField(null)}
                        onChange={(e) => setPassword(e.target.value)}
                        className={`w-full py-3.5 pr-11 pl-2 bg-transparent border-0 focus:outline-none placeholder:text-slate-600/80 transition-colors ${
                          password.length > 0
                            ? 'font-extrabold tracking-widest text-[#0c2d6b] text-base caret-[#1d4ed8]'
                            : focusedField === 'password'
                              ? 'font-bold text-[#0c2d6b] text-sm caret-[#1d4ed8]'
                              : 'font-semibold text-slate-900 text-sm'
                        }`}
                        placeholder="••••••••"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-3.5 text-slate-600 hover:text-[#1d4ed8] focus:outline-none p-1 transition-colors cursor-pointer"
                        title={showPassword ? "Hide password" : "Show password"}
                      >
                        {showPassword ? <EyeOff className="w-4.5 h-4.5" /> : <Eye className="w-4.5 h-4.5" />}
                      </button>
                    </div>
                  </div>
                </div>

                {/* FORGOT PASSWORD LINK */}
                <div className="flex justify-end pt-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      setView('forgot');
                      setError('');
                      setMessage('');
                      setTurnstileToken('');
                      setForgotTurnstileResetKey(k => k + 1);
                    }}
                    className="text-xs font-extrabold text-[#0c4a9c] hover:text-[#06285a] hover:underline transition-colors cursor-pointer [text-shadow:0_1px_2px_rgba(255,255,255,0.9)]"
                  >
                    Forgot Password?
                  </button>
                </div>

                {/* CLOUDFLARE TURNSTILE ANTI-BOT VERIFICATION */}
                <TurnstileWidget
                  action="login"
                  resetKey={turnstileResetKey}
                  onVerify={(token) => setTurnstileToken(token)}
                  onExpire={() => setTurnstileToken('')}
                  onError={() => setTurnstileToken('')}
                />

                {/* SIGN IN TO PORTAL BUTTON */}
                <button
                  type="submit"
                  disabled={loading || stagingGoogleLoading || lockRemainingSeconds > 0}
                  aria-busy={loading}
                  data-btn-variant="primary"
                  className="erp-btn erp-btn-primary w-full mt-2 py-3.5 px-6 rounded-2xl font-black text-sm tracking-wider uppercase flex items-center justify-center gap-2.5 relative overflow-hidden"
                >
                  <span>
                    {lockRemainingSeconds > 0
                      ? `LOCKED (${formatCountdown(lockRemainingSeconds)})`
                      : (loading ? 'AUTHENTICATING...' : 'SIGN IN TO PORTAL')}
                  </span>
                </button>

                {/* STAGING-ONLY GOOGLE SIGN-IN (Never rendered in production) */}
                {isStagingPortalActive && (
                  <button
                    type="button"
                    onClick={handleStagingGoogleSignIn}
                    disabled={loading || stagingGoogleLoading}
                    aria-busy={stagingGoogleLoading}
                    className="w-full py-3.5 px-6 rounded-2xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs sm:text-sm font-black uppercase tracking-wider flex items-center justify-center gap-3 shadow-sm transition cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    <svg className="w-4 h-4 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
                      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                    </svg>
                    <span>{stagingGoogleLoading ? 'SIGNING IN WITH GOOGLE...' : 'Sign in with Google (Staging)'}</span>
                  </button>
                )}

                {/* CONTINUE AS GUEST USER BUTTON */}
                <button
                  type="button"
                  onClick={handleContinueAsGuest}
                  data-btn-variant="secondary"
                  className="erp-btn erp-btn-secondary w-full py-3.5 px-6 rounded-2xl text-xs sm:text-sm font-black uppercase tracking-wider flex items-center justify-center gap-2 shadow-sm"
                >
                  <User className="w-4 h-4" />
                  <span>CONTINUE AS GUEST USER</span>
                </button>

              </form>
            )}

            {/* --- 2. FORGOT PASSWORD VIEW --- */}
            {view === 'forgot' && (
              <form onSubmit={handleForgotPassword} className="space-y-4">
                <div>
                  <label className="block text-[11px] font-extrabold text-[#092b4c] tracking-wider mb-1.5 uppercase">
                    USERNAME / EMAIL
                  </label>
                  <div className="relative rounded-2xl p-[2px] overflow-hidden transition-all duration-300">
                    {focusedField === 'forgot-email' ? (
                      <div 
                        className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[300%] h-[300%] animate-rainbow-spin pointer-events-none"
                        style={{
                          background: 'conic-gradient(from 0deg, #3b82f6, #06b6d4, #10b981, #f59e0b, #ef4444, #8b5cf6, #3b82f6)'
                        }}
                      />
                    ) : (
                      <div className="absolute inset-0 border border-slate-500/45 rounded-2xl pointer-events-none" />
                    )}
                    <div
                      className={`relative flex items-center rounded-[14px] overflow-hidden z-10 transition-colors duration-200 ${
                        focusedField === 'forgot-email' || email.length > 0
                          ? 'bg-[#eaf3ff]/95 shadow-inner'
                          : 'bg-white/55 backdrop-blur-xs'
                      }`}
                    >
                      <div className="pl-4 pr-1 flex items-center pointer-events-none">
                        <Mail className={`w-4.5 h-4.5 transition-colors ${focusedField === 'forgot-email' || email.length > 0 ? 'text-[#1d4ed8]' : 'text-slate-600'}`} />
                      </div>
                      <input
                        type="text"
                        required
                        value={email}
                        onFocus={() => setFocusedField('forgot-email')}
                        onBlur={() => setFocusedField(null)}
                        onChange={(e) => setEmail(e.target.value)}
                        className={`w-full py-3.5 pr-4 pl-2 text-sm bg-transparent border-0 focus:outline-none placeholder:text-slate-600/80 transition-colors ${
                          focusedField === 'forgot-email' || email.length > 0
                            ? 'text-[#0c2d6b] font-bold caret-[#1d4ed8]'
                            : 'text-slate-900 font-semibold'
                        }`}
                        placeholder="Enter User ID (e.g. STU000001) or Email"
                      />
                    </div>
                  </div>
                  <div className="mt-2.5 p-3 rounded-xl bg-blue-50/90 border border-blue-200 text-[11px] text-blue-900 font-semibold leading-relaxed">
                    <span className="font-black uppercase tracking-wider text-blue-700 block mb-0.5">
                      Institute / School Administrator Assistance
                    </span>
                    If you can reset your password via your registered recovery email, enter your User ID or Email above. Otherwise, please <strong>contact your Institute / School Administrator Office</strong> to generate a new secure password for your User ID.
                  </div>
                </div>

                <TurnstileWidget
                  action="password_reset"
                  resetKey={forgotTurnstileResetKey}
                  onVerify={(token) => setTurnstileToken(token)}
                  onExpire={() => setTurnstileToken('')}
                  onError={() => setTurnstileToken('')}
                />

                <button
                  type="submit"
                  disabled={loading}
                  aria-busy={loading}
                  data-btn-variant="primary"
                  className="erp-btn erp-btn-primary w-full py-3.5 px-6 rounded-2xl font-bold text-sm tracking-wider uppercase flex items-center justify-center gap-2"
                >
                  <span>{loading ? 'SENDING INSTRUCTIONS...' : 'SEND RESET INSTRUCTIONS'}</span>
                </button>

                <div className="text-center pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setView('login');
                      setError('');
                      setMessage('');
                      setTurnstileToken('');
                      setTurnstileResetKey(k => k + 1);
                    }}
                    className="text-xs font-bold text-[#092b4c] hover:underline flex items-center justify-center gap-1.5 mx-auto cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" /> Back to Login
                  </button>
                </div>
              </form>
            )}

            {/* --- 3. RESET PASSWORD VIEW --- */}
            {view === 'reset' && (
              <form onSubmit={handleResetPassword} className="space-y-4">
                <div>
                  <label className="block text-[11px] font-extrabold text-[#092b4c] tracking-wider mb-1.5 uppercase">
                    NEW PASSWORD
                  </label>
                  <div className="relative rounded-2xl p-[2px] overflow-hidden transition-all duration-300">
                    {focusedField === 'new-pass' ? (
                      <div 
                        className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[300%] h-[300%] animate-rainbow-spin pointer-events-none"
                        style={{
                          background: 'conic-gradient(from 0deg, #3b82f6, #06b6d4, #10b981, #f59e0b, #ef4444, #8b5cf6, #3b82f6)'
                        }}
                      />
                    ) : (
                      <div className="absolute inset-0 border border-slate-500/45 rounded-2xl pointer-events-none" />
                    )}
                    <div
                      className={`relative flex items-center rounded-[14px] overflow-hidden z-10 transition-colors duration-200 ${
                        focusedField === 'new-pass' || password.length > 0
                          ? 'bg-[#eaf3ff]/95 shadow-inner'
                          : 'bg-white/55 backdrop-blur-xs'
                      }`}
                    >
                      <div className="pl-4 pr-1 flex items-center pointer-events-none">
                        <Lock className={`w-4.5 h-4.5 transition-colors ${focusedField === 'new-pass' || password.length > 0 ? 'text-[#1d4ed8]' : 'text-slate-600'}`} />
                      </div>
                      <input
                        type={showPassword ? "text" : "password"}
                        required
                        value={password}
                        onFocus={() => setFocusedField('new-pass')}
                        onBlur={() => setFocusedField(null)}
                        onChange={(e) => setPassword(e.target.value)}
                        className={`w-full py-3.5 pr-11 pl-2 bg-transparent border-0 focus:outline-none placeholder:text-slate-600/80 transition-colors ${
                          password.length > 0
                            ? 'font-extrabold tracking-widest text-[#0c2d6b] text-base caret-[#1d4ed8]'
                            : focusedField === 'new-pass'
                              ? 'font-bold text-[#0c2d6b] text-sm caret-[#1d4ed8]'
                              : 'font-semibold text-slate-900 text-sm'
                        }`}
                        placeholder="••••••••"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-3.5 text-slate-600 hover:text-[#1d4ed8] focus:outline-none p-1 cursor-pointer"
                      >
                        {showPassword ? <EyeOff className="w-4.5 h-4.5" /> : <Eye className="w-4.5 h-4.5" />}
                      </button>
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-extrabold text-[#092b4c] tracking-wider mb-1.5 uppercase">
                    CONFIRM NEW PASSWORD
                  </label>
                  <div className="relative rounded-2xl p-[2px] overflow-hidden transition-all duration-300">
                    {focusedField === 'confirm-pass' ? (
                      <div 
                        className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[300%] h-[300%] animate-rainbow-spin pointer-events-none"
                        style={{
                          background: 'conic-gradient(from 0deg, #3b82f6, #06b6d4, #10b981, #f59e0b, #ef4444, #8b5cf6, #3b82f6)'
                        }}
                      />
                    ) : (
                      <div className="absolute inset-0 border border-slate-500/45 rounded-2xl pointer-events-none" />
                    )}
                    <div
                      className={`relative flex items-center rounded-[14px] overflow-hidden z-10 transition-colors duration-200 ${
                        focusedField === 'confirm-pass' || confirmPassword.length > 0
                          ? 'bg-[#eaf3ff]/95 shadow-inner'
                          : 'bg-white/55 backdrop-blur-xs'
                      }`}
                    >
                      <div className="pl-4 pr-1 flex items-center pointer-events-none">
                        <Lock className={`w-4.5 h-4.5 transition-colors ${focusedField === 'confirm-pass' || confirmPassword.length > 0 ? 'text-[#1d4ed8]' : 'text-slate-600'}`} />
                      </div>
                      <input
                        type={showConfirmPassword ? "text" : "password"}
                        required
                        value={confirmPassword}
                        onFocus={() => setFocusedField('confirm-pass')}
                        onBlur={() => setFocusedField(null)}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        className={`w-full py-3.5 pr-11 pl-2 bg-transparent border-0 focus:outline-none placeholder:text-slate-600/80 transition-colors ${
                          confirmPassword.length > 0
                            ? 'font-extrabold tracking-widest text-[#0c2d6b] text-base caret-[#1d4ed8]'
                            : focusedField === 'confirm-pass'
                              ? 'font-bold text-[#0c2d6b] text-sm caret-[#1d4ed8]'
                              : 'font-semibold text-slate-900 text-sm'
                        }`}
                        placeholder="••••••••"
                      />
                      <button
                        type="button"
                        onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                        className="absolute right-3.5 text-slate-600 hover:text-[#1d4ed8] focus:outline-none p-1 cursor-pointer"
                      >
                        {showConfirmPassword ? <EyeOff className="w-4.5 h-4.5" /> : <Eye className="w-4.5 h-4.5" />}
                      </button>
                    </div>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3.5 px-6 rounded-2xl bg-gradient-to-b from-[#1c4b78] to-[#0d2847] hover:from-[#173e63] hover:to-[#0a1f38] text-white font-bold text-sm tracking-wider uppercase flex items-center justify-center gap-2 shadow-md transition-all cursor-pointer"
                >
                  <span>{loading ? 'UPDATING PASSWORD...' : 'CHANGE PASSWORD'}</span>
                </button>

                <div className="text-center pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setView('login');
                      setError('');
                      setMessage('');
                    }}
                    className="text-xs font-bold text-[#092b4c] hover:underline flex items-center justify-center gap-1.5 mx-auto cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" /> Back to Login
                  </button>
                </div>
              </form>
            )}

          </div>
        </motion.div>

      </div>

    </div>
  );
}
