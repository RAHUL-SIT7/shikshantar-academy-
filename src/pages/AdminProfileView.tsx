import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Camera, Edit2, Lock, MonitorSmartphone, Shield, CheckCircle2, ChevronRight, CircleUserRound, Check, X, Activity, GraduationCap, AlertCircle, Eye, EyeOff, Banknote, Copy } from 'lucide-react';
import { auth, db } from '../firebase';
import { updatePassword, EmailAuthProvider, reauthenticateWithCredential } from 'firebase/auth';
import { doc, getDoc, updateDoc, setDoc, collection, query, orderBy, limit, getDocs } from 'firebase/firestore';
import { getStorage, ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import SecuritySessionsPanel, { SecuritySessionsSummary } from '../components/SecuritySessionsPanel';
import { formatBSDateTime } from '../lib/nepaliDate';
import { normalizePermanentUserId } from '../lib/permanentIdentityEngine';

interface ActivityItem {
  id: string;
  kind: 'security' | 'fee';
  title: string;
  subtitle: string;
  timestampMs: number;
  status?: string;
}

function toTimestampMs(val: any): number {
  if (!val) return 0;
  if (typeof val === 'number') return val;
  if (typeof val === 'string') {
    const ms = Date.parse(val);
    return Number.isNaN(ms) ? 0 : ms;
  }
  if (typeof val?.toMillis === 'function') return val.toMillis();
  if (typeof val?.seconds === 'number') return val.seconds * 1000;
  return 0;
}

function formatActivityTime(ms: number, fallbackStr?: string): string {
  if (ms > 0) {
    try {
      return formatBSDateTime(new Date(ms));
    } catch {
      return new Date(ms).toLocaleString();
    }
  }
  return fallbackStr || 'Recent';
}

function formatAuditTitle(log: any): string {
  const action = String(log.action || '').toUpperCase();
  switch (action) {
    case 'LOGIN_SUCCESS':
      return 'Account signed in';
    case 'LOGIN_FAILED':
      return 'Failed sign-in attempt';
    case 'DEVICE_OTP_CHALLENGE_ISSUED':
      return 'New browser/device detected — 6-digit OTP sent';
    case 'DEVICE_OTP_VERIFIED':
      return 'New device verified via 6-digit email code';
    case 'DEVICE_OTP_FAILED':
      return 'Invalid 6-digit device verification attempt';
    case 'TRUSTED_DEVICE_REVOKED':
      return 'Trusted browser removed';
    case 'SESSION_REVOKED':
      return 'Remote session signed out';
    case 'LOGOUT_OTHER_SESSIONS':
      return 'Signed out all other active devices';
    case 'LOGOUT':
      return 'Signed out of portal';
    default:
      return action ? action.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase()) : 'System security event';
  }
}

export default function AdminProfileView() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [successToast, setSuccessToast] = useState('');
  
  // User data state
  const [adminId, setAdminId] = useState('ADM000001');
  const [copiedId, setCopiedId] = useState(false);
  const [avatarUrl, setAvatarUrl] = useState('');
  const [fullName, setFullName] = useState('School Administrator');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [dob, setDob] = useState('');
  const [address, setAddress] = useState('');
  const [gender, setGender] = useState('Male');
  
  const [isEditingPersonal, setIsEditingPersonal] = useState(false);
  const [activities, setActivities] = useState<ActivityItem[]>([]);
  const [sessionSummary, setSessionSummary] = useState<SecuritySessionsSummary | null>(null);
  const [quickStats, setQuickStats] = useState({
    feesRecorded: 0,
    noticesPosted: 0,
    admissionsApproved: 0,
    resultsPublished: 0,
    loaded: false
  });

  // Security state
  const [showPasswordSection, setShowPasswordSection] = useState(false);
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [passwordLastChanged, setPasswordLastChanged] = useState('Unknown');

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwdLoading, setPwdLoading] = useState(false);
  const [pwdError, setPwdError] = useState('');
  const [isActivityLogOpen, setIsActivityLogOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleSessionsSummary = useCallback((summaryData: SecuritySessionsSummary) => {
    setSessionSummary(summaryData);
  }, []);

  useEffect(() => {
    const fetchAdminData = async () => {
      if (auth.currentUser) {
        try {
          setEmail(auth.currentUser.email || '');
          const docRef = doc(db, 'users', auth.currentUser.uid);
          const docSnap = await getDoc(docRef);
          if (docSnap.exists()) {
            const data = docSnap.data();
            const rawAdminId = normalizePermanentUserId(data.permanentAdminId || data.adminId || '');
            const canonicalAdminId = /^ADM[A-Z0-9]{4,8}$/i.test(rawAdminId) ? rawAdminId.toUpperCase() : 'ADM000001';
            setAdminId(canonicalAdminId);
            if (data.permanentAdminId !== canonicalAdminId || data.adminId !== canonicalAdminId) {
              updateDoc(docRef, {
                permanentAdminId: canonicalAdminId,
                adminId: canonicalAdminId,
              }).catch(() => {});
            }
            setFullName(data.fullName || data.name || auth.currentUser.displayName || 'School Administrator');
            setPhone(data.phone || '');
            setDob(data.dob || '');
            setAddress(data.address || '');
            setGender(data.gender || 'Male');
            setAvatarUrl(data.avatarUrl || '');
            if (data.passwordUpdatedAt) {
              const d = new Date(data.passwordUpdatedAt);
              const diff = Math.floor((new Date().getTime() - d.getTime()) / (1000 * 3600 * 24));
              setPasswordLastChanged(diff === 0 ? 'Today' : `${diff} days ago`);
            } else {
              setPasswordLastChanged('Unknown');
            }
          } else {
            setAdminId('ADM000001');
            setDoc(docRef, {
              permanentAdminId: 'ADM000001',
              adminId: 'ADM000001',
              role: 'admin',
              email: auth.currentUser.email || '',
              fullName: auth.currentUser.displayName || 'School Administrator',
            }, { merge: true }).catch(() => {});
          }
        } catch (e) {
          console.error("Error fetching admin profile", e);
        }

        // Fetch real Recent Activity (audit_logs + transactions merged newest-first)
        const merged: ActivityItem[] = [];
        try {
          let auditSnap;
          try {
            auditSnap = await getDocs(query(collection(db, 'audit_logs'), orderBy('timestamp', 'desc'), limit(25)));
          } catch {
            auditSnap = await getDocs(query(collection(db, 'audit_logs'), limit(40)));
          }
          auditSnap.docs.forEach((d) => {
            const log = d.data() || {};
            const tsMs = toTimestampMs(log.timestamp || log.createdAt);
            const reasonText = typeof log.reason === 'string' && log.reason.trim() ? log.reason.trim() : '';
            const actorText = log.actorEmail ? ` • ${log.actorEmail}` : '';
            merged.push({
              id: `audit_${d.id}`,
              kind: 'security',
              title: formatAuditTitle(log),
              subtitle: `${formatActivityTime(tsMs)}${actorText}${reasonText ? ` — ${reasonText}` : ''}`,
              timestampMs: tsMs,
              status: log.result || 'INFO'
            });
          });
        } catch {
          // Ignore if audit_logs unavailable
        }

        try {
          let txSnap;
          try {
            txSnap = await getDocs(query(collection(db, 'transactions'), orderBy('createdAt', 'desc'), limit(15)));
          } catch {
            txSnap = await getDocs(query(collection(db, 'transactions'), limit(20)));
          }
          txSnap.docs.forEach((d) => {
            const tx = d.data() || {};
            const tsMs = toTimestampMs(tx.createdAt || tx.date);
            merged.push({
              id: `tx_${d.id}`,
              kind: 'fee',
              title: `Recorded fee payment for ${tx.studentName || 'Student'} (NRs. ${Number(tx.amount || 0).toLocaleString()})`,
              subtitle: `${formatActivityTime(tsMs, tx.date)}${tx.method ? ` • ${tx.method}` : ''}`,
              timestampMs: tsMs
            });
          });
        } catch {
          // Ignore if transactions unavailable
        }

        merged.sort((a, b) => b.timestampMs - a.timestampMs);
        setActivities(merged.slice(0, 30));

        // Fetch live Quick Stats from Firestore (no fake numbers)
        try {
          const [txAllSnap, noticesSnap, admissionsSnap, examsSnap] = await Promise.all([
            getDocs(collection(db, 'transactions')).catch(() => null),
            getDocs(collection(db, 'notices')).catch(() => null),
            getDocs(collection(db, 'admissions')).catch(() => null),
            getDocs(collection(db, 'exams')).catch(() => null)
          ]);

          let feesTotal = 0;
          txAllSnap?.docs.forEach((d) => {
            const data = d.data() || {};
            if (String(data.status || '').toUpperCase() !== 'VOIDED' && data.voided !== true) {
              feesTotal += Number(data.amount || 0);
            }
          });

          let approvedAdmissions = 0;
          admissionsSnap?.docs.forEach((d) => {
            const st = String(d.data()?.status || '').toLowerCase();
            if (st === 'approved' || st === 'admitted' || st === 'enrolled') {
              approvedAdmissions++;
            }
          });

          let publishedExams = 0;
          examsSnap?.docs.forEach((d) => {
            const data = d.data() || {};
            const st = String(data.status || '').toUpperCase();
            if (data.published === true || st === 'PUBLISHED') {
              publishedExams++;
            }
          });

          setQuickStats({
            feesRecorded: feesTotal,
            noticesPosted: noticesSnap?.size || 0,
            admissionsApproved: approvedAdmissions,
            resultsPublished: publishedExams,
            loaded: true
          });
        } catch {
          setQuickStats((prev) => ({ ...prev, loaded: true }));
        }
      }
      setLoading(false);
    };
    fetchAdminData();
  }, []);

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !auth.currentUser) return;
    
    // Quick preview
    const objectUrl = URL.createObjectURL(file);
    setAvatarUrl(objectUrl);

    try {
      const storage = getStorage();
      const storageRef = ref(storage, `avatars/${auth.currentUser.uid}_${Date.now()}`);
      await uploadBytes(storageRef, file);
      const downloadURL = await getDownloadURL(storageRef);
      setAvatarUrl(downloadURL);
      
      const userRef = doc(db, 'users', auth.currentUser.uid);
      await updateDoc(userRef, { avatarUrl: downloadURL });
      showToast('Profile photo updated successfully');
    } catch (err: any) {
      console.error("Error uploading photo", err);
      // fallback to original or show error?
      showToast('Error uploading photo');
    }
  };

  const handlePhotoDelete = async () => {
    if (!auth.currentUser) return;
    try {
      const userRef = doc(db, 'users', auth.currentUser.uid);
      await updateDoc(userRef, { avatarUrl: null });
      setAvatarUrl('');
      showToast('Profile photo removed successfully');
    } catch (err: any) {
      console.error("Error removing photo", err);
      showToast('Error removing photo');
    }
  };

  const handleSavePersonal = async () => {
    if (!auth.currentUser) return;
    setSaving(true);
    try {
      const userRef = doc(db, 'users', auth.currentUser.uid);
      await updateDoc(userRef, {
        fullName,
        phone,
        dob,
        address,
        gender
      });
      setIsEditingPersonal(false);
      showToast('Personal information updated successfully');
    } catch (err: any) {
      console.error("Error saving profile", err);
    } finally {
      setSaving(false);
    }
  };

  const showToast = (msg: string) => {
    setSuccessToast(msg);
    setTimeout(() => setSuccessToast(''), 3000);
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdError('');
    setPwdLoading(true);

    try {
      const user = auth.currentUser;
      if (!user) throw new Error('No authenticated user found');
      if (!user.email) throw new Error('User email not found');
      if (!currentPassword) throw new Error('Current password is required');
      if (!newPassword) throw new Error('New password cannot be empty');
      if (newPassword !== confirmPassword) throw new Error('New passwords do not match');
      
      if (newPassword.length < 8) throw new Error('New password must be at least 8 characters');
      if (!/[A-Z]/.test(newPassword)) throw new Error('New password must contain at least one uppercase letter');
      if (!/[a-z]/.test(newPassword)) throw new Error('New password must contain at least one lowercase letter');
      if (!/[0-9]/.test(newPassword)) throw new Error('New password must contain at least one number');

      const credential = EmailAuthProvider.credential(user.email, currentPassword);
      try {
        await reauthenticateWithCredential(user, credential);
      } catch (authErr) {
        throw new Error('Current password does not match.');
      }

      await updatePassword(user, newPassword);
      
      const userRef = doc(db, 'users', user.uid);
      await updateDoc(userRef, { passwordUpdatedAt: new Date().toISOString() });
      setPasswordLastChanged('Today');
      
      showToast('Password updated successfully');
      setShowPasswordSection(false);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      
    } catch (err: any) {
      setPwdError(err.message || 'Failed to update password.');
    } finally {
      setPwdLoading(false);
    }
  };


  const getInitials = (nameStr: string) => {
    const parts = nameStr.split(' ').filter(Boolean);
    if (parts.length === 0) return 'A';
    if (parts.length === 1) return parts[0][0].toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  };

  const evalPasswordStrength = (pwd: string) => {
    let score = 0;
    if (pwd.length >= 8) score++;
    if (/[A-Z]/.test(pwd)) score++;
    if (/[0-9]/.test(pwd)) score++;
    if (/[!@#$%^&*(),.?":{}|<>]/.test(pwd)) score++; // user requirement: special character is now required
    if (pwd.length > 12) score++;

    if (score <= 1) return { label: 'Weak 🔴', color: 'text-red-500' };
    if (score === 2) return { label: 'Fair 🟡', color: 'text-orange-500' };
    if (score === 3) return { label: 'Strong 🟢', color: 'text-emerald-500' };
    return { label: 'Very Strong 💪', color: 'text-emerald-600' };
  };

  const strength = evalPasswordStrength(newPassword);

  if (loading) {
    return <div className="p-8 text-center text-gray-500 font-bold animate-pulse">Loading Profile...</div>;
  }

  return (
    <div className="max-w-[1200px] mx-auto pb-12 animate-in fade-in duration-500 relative">
      
      {/* Toast */}
      {successToast && (
        <div className="fixed top-4 right-4 z-50 bg-emerald-50 border border-emerald-200 text-emerald-700 px-4 py-3 rounded-lg shadow-lg flex items-center gap-2 font-bold animate-in slide-in-from-top-4">
          <CheckCircle2 className="w-5 h-5 text-emerald-500" />
          {successToast}
        </div>
      )}

      {/* SECTION 1 - HERO CARD */}
      <div className="bg-primary bg-gradient-to-br from-primary to-[#1e243b] text-white rounded-2xl p-6 md:p-8 shadow-lg flex flex-col md:flex-row items-start md:items-center gap-6 relative overflow-hidden mb-6">
         {/* Background decoration */}
         <div className="absolute top-0 right-0 w-96 h-96 bg-white/5 rounded-full blur-3xl -mr-20 -mt-20 pointer-events-none"></div>
         <div className="absolute bottom-0 left-1/4 w-64 h-64 bg-[#4f46e5]/20 rounded-full blur-3xl mb-[-100px] pointer-events-none"></div>

         {/* Avatar & Upload */}
         <div className="flex flex-col items-center gap-3 relative z-10 shrink-0">
           <div className="w-[100px] h-[100px] rounded-full border-4 border-white/20 bg-primary shadow-xl overflow-hidden flex items-center justify-center relative group">
              {avatarUrl ? (
                <img src={avatarUrl} alt={fullName} className="w-full h-full object-cover" />
              ) : (
                <span className="text-3xl font-black text-white">{getInitials(fullName)}</span>
              )}
           </div>
           
           <input type="file" ref={fileInputRef} className="hidden" accept=".jpg,.png,.webp" onChange={handlePhotoUpload} />
           <div className="flex gap-2 items-center justify-center">
               <button onClick={() => fileInputRef.current?.click()} className="bg-white text-primary text-xs font-bold px-3 py-1.5 rounded-full shadow-md border border-gray-100 hover:bg-gray-50 transition-colors flex items-center gap-1.5">
                  <Camera className="w-3.5 h-3.5" />
                  {avatarUrl ? 'Change' : 'Upload Photo'}
               </button>
               {avatarUrl && (
                  <button onClick={handlePhotoDelete} className="bg-white text-red-500 text-xs font-bold w-7 h-7 flex justify-center items-center rounded-full shadow-md border border-gray-100 hover:bg-red-50 transition-colors" title="Remove Photo">
                      <X className="w-3 h-3" />
                  </button>
               )}
           </div>
         </div>

         {/* Basic Info */}
         <div className="flex-1 relative z-10">
            <div className="flex flex-col md:flex-row md:items-center gap-3 mb-1">
               <h1 className="text-3xl md:text-4xl font-black text-white tracking-tight">{fullName}</h1>
               <span className="bg-white border-primary text-primary text-[10px] uppercase font-black tracking-widest px-2.5 py-1 rounded-full border border-gray-200 shadow-sm w-max">
                 ADMIN
               </span>
               <button
                 type="button"
                 onClick={() => {
                   navigator.clipboard.writeText(adminId);
                   setCopiedId(true);
                   showToast(`Copied Unique User ID: ${adminId}`);
                   setTimeout(() => setCopiedId(false), 2000);
                 }}
                 className="inline-flex items-center gap-1.5 bg-amber-400/20 hover:bg-amber-400/30 text-amber-200 border border-amber-300/40 text-xs font-mono font-black tracking-wider px-3 py-1 rounded-full transition-colors cursor-pointer w-max"
                 title="Click to copy your Permanent Login User ID"
               >
                 <span>USER ID: {adminId}</span>
                 {copiedId ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Copy className="w-3.5 h-3.5 opacity-80" />}
               </button>
            </div>
            <p className="text-gray-300 font-medium text-sm mb-4">School Administrator • Shikshantar Academy | Siraha</p>

            {/* Status row */}
            <div className="flex flex-wrap gap-3 text-xs font-bold text-gray-300 items-center">
               <div className="flex items-center gap-1.5 bg-black/20 px-3 py-1.5 rounded-full border border-white/10">
                 <div className="w-2 h-2 rounded-full bg-emerald-400"></div>
                 {sessionSummary
                   ? `${sessionSummary.totalActiveSessions} Active ${sessionSummary.totalActiveSessions === 1 ? 'Session' : 'Sessions'}`
                   : 'Active Session'}
               </div>
               <button 
                 type="button"
                 onClick={() => {
                   if (typeof (window as any).triggerSessionTimeoutWarning === 'function') {
                     (window as any).triggerSessionTimeoutWarning();
                   }
                 }}
                 className="bg-white/10 hover:bg-white/20 text-white text-[10px] font-black px-3 py-1.5 rounded-full border border-white/10 transition-all flex items-center gap-1 cursor-pointer"
                 title="Manually simulate and preview the session timeout warning modal (30-second countdown)"
               >
                 <span>⚡ Test Timeout Warning</span>
               </button>
               <div className="flex items-center gap-1.5 bg-black/20 px-3 py-1.5 rounded-full border border-white/10">
                 <MonitorSmartphone className="w-3.5 h-3.5 text-blue-300" />
                 Last Login:{' '}
                 {sessionSummary?.lastLoginAt
                   ? formatActivityTime(toTimestampMs(sessionSummary.lastLoginAt))
                   : 'Loading...'}
               </div>
               <div className="flex items-center gap-1.5 bg-black/20 px-3 py-1.5 rounded-full border border-white/10">
                 <Shield className="w-3.5 h-3.5 text-orange-300" /> Password updated {passwordLastChanged}
               </div>
            </div>
         </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
        {/* SECTION 2 LEFT: Personal Info */}
        <div className="bg-white rounded-2xl shadow-[0_2px_8px_rgba(0,0,0,0.08)] overflow-hidden flex flex-col">
          <div className="p-5 border-b border-gray-100 flex items-center justify-between text-primary">
             <h2 className="text-[15px] font-bold text-gray-900 flex items-center gap-2">
                <CircleUserRound className="w-5 h-5 text-primary" /> Personal Information
             </h2>
             {!isEditingPersonal && (
               <button 
                 onClick={() => setIsEditingPersonal(true)}
                 className="text-xs font-bold border-primary text-primary hover:text-blue-700 flex items-center gap-1 bg-white border border-gray-200 px-3 py-1.5 rounded-lg shadow-sm transition-colors"
               >
                 <Edit2 className="w-3.5 h-3.5" /> Edit
               </button>
             )}
          </div>
          <div className="p-6 flex-1">
             {isEditingPersonal ? (
               <div className="space-y-4">
                  <div className="space-y-1.5">
                     <label className="text-xs font-bold text-gray-500 uppercase">Full Name</label>
                     <input type="text" value={fullName} onChange={e => setFullName(e.target.value)} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm font-semibold outline-none focus:ring-primary focus:ring-1 focus:ring-primary" />
                  </div>
                  <div className="space-y-1.5">
                     <label className="text-xs font-bold text-gray-500 uppercase">Email</label>
                     <input type="email" value={email} readOnly className="w-full px-3 py-2 border-primary text-primary border border-gray-200 rounded-lg text-sm font-semibold text-gray-500 outline-none cursor-not-allowed" />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                     <div className="space-y-1.5">
                        <label className="text-xs font-bold text-gray-500 uppercase">Phone</label>
                        <input type="text" value={phone} onChange={e => setPhone(e.target.value)} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm font-semibold outline-none focus:ring-primary focus:ring-1 focus:ring-primary" />
                     </div>
                     <div className="space-y-1.5">
                        <label className="text-xs font-bold text-gray-500 uppercase">Date of Birth</label>
                        <input type="date" value={dob} onChange={e => setDob(e.target.value)} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm font-semibold outline-none focus:ring-primary focus:ring-1 focus:ring-primary" />
                     </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                        <label className="text-xs font-bold text-gray-500 uppercase">Gender</label>
                        <select value={gender} onChange={e => setGender(e.target.value)} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm font-semibold outline-none focus:ring-primary focus:ring-1 focus:ring-primary">
                          <option value="Male">Male</option>
                          <option value="Female">Female</option>
                          <option value="Other">Other</option>
                        </select>
                     </div>
                     <div className="space-y-1.5">
                        <label className="text-xs font-bold text-gray-500 uppercase">Address</label>
                        <input type="text" value={address} onChange={e => setAddress(e.target.value)} className="w-full px-3 py-2 border border-gray-200 rounded-lg text-sm font-semibold outline-none focus:ring-primary focus:ring-1 focus:ring-primary" />
                     </div>
                  </div>
                  
                  <div className="pt-4 flex gap-3">
                     <button onClick={handleSavePersonal} disabled={saving} className="bg-primary text-white text-sm font-bold px-5 py-2.5 rounded-lg shadow-sm hover:bg-primary-dark transition-colors disabled:opacity-50">
                        {saving ? 'Saving...' : 'Save Changes'}
                     </button>
                     <button onClick={() => setIsEditingPersonal(false)} className="bg-white border border-gray-200 text-gray-700 text-sm font-bold px-5 py-2.5 rounded-lg hover:text-primary transition-colors">
                        Cancel
                     </button>
                  </div>
               </div>
             ) : (
               <div className="grid grid-cols-1 md:grid-cols-2 gap-y-6 gap-x-4">
                  <div>
                    <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-1">Unique User ID (Login ID)</p>
                    <p className="text-sm font-mono font-black text-blue-700 bg-blue-50 border border-blue-200 px-2.5 py-1 rounded inline-block">{adminId}</p>
                  </div>
                  <div>
                    <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-1">Full Name</p>
                    <p className="text-sm font-bold text-gray-900">{fullName}</p>
                  </div>
                  <div>
                    <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-1">Email</p>
                    <p className="text-sm font-bold text-gray-900">{email || '-'}</p>
                  </div>
                  <div>
                    <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-1">Phone</p>
                    <p className="text-sm font-bold text-gray-900">{phone || '-'}</p>
                  </div>
                  <div>
                     <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-1">Date of Birth</p>
                     <p className="text-sm font-bold text-gray-900">{dob || '-'}</p>
                  </div>
                  <div>
                     <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-1">Gender</p>
                     <p className="text-sm font-bold text-gray-900">{gender}</p>
                  </div>
                  <div className="col-span-full">
                    <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-1">Address</p>
                    <p className="text-sm font-bold text-gray-900">{address || '-'}</p>
                  </div>
               </div>
             )}
          </div>
        </div>

        {/* SECTION 2 RIGHT: School Info */}
        <div className="bg-white rounded-2xl shadow-[0_2px_8px_rgba(0,0,0,0.08)] overflow-hidden flex flex-col">
          <div className="p-5 border-b border-gray-100 flex items-center justify-between text-primary">
             <h2 className="text-[15px] font-bold text-gray-900 flex items-center gap-2">
                <GraduationCap className="w-5 h-5 text-primary" /> School Information
             </h2>
          </div>
          <div className="p-6 flex-1 flex flex-col h-full">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-y-6 gap-x-4 mb-auto">
               <div>
                 <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-1">Role</p>
                 <span className="text-xs font-bold border-primary text-primary bg-blue-50 border border-blue-100 px-2 py-0.5 rounded uppercase">Admin</span>
               </div>
               <div>
                 <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-1">Permanent User ID</p>
                 <p className="text-sm font-mono font-black text-gray-900">{adminId}</p>
               </div>
               <div>
                 <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-1">Position</p>
                 <p className="text-sm font-bold text-gray-900">School Administrator</p>
               </div>
               <div>
                 <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-1">Department</p>
                 <p className="text-sm font-bold text-gray-900">Administration</p>
               </div>
               <div>
                  <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-1">Joining Date</p>
                  <p className="text-sm font-bold text-gray-900">1 Shrawan 2080 B.S.</p>
               </div>
               <div>
                 <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-1">Academic Year</p>
                 <p className="text-sm font-bold text-gray-900">2082-2083 B.S.</p>
               </div>
               <div className="col-span-full">
                 <p className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-1">Reporting To</p>
                 <p className="text-sm font-bold text-gray-900">Principal</p>
               </div>
            </div>
            
            <div className="mt-8 bg-blue-50/50 rounded-lg p-3 border border-blue-100 flex items-start gap-2">
               <AlertCircle className="w-4 h-4 text-blue-500 shrink-0 mt-0.5" />
               <p className="text-xs text-blue-800 font-medium leading-relaxed">
                 School information can only be updated by the Super Admin via the system console.
               </p>
            </div>
          </div>
        </div>
      </div>

      {/* SECTION 3: SECURITY SETTINGS */}
      <div className="bg-white rounded-2xl shadow-[0_2px_8px_rgba(0,0,0,0.08)] overflow-hidden mb-6">
        <div className="p-5 border-b border-gray-100 text-primary">
           <h2 className="text-[15px] font-bold text-gray-900 flex items-center gap-2">
              <Lock className="w-5 h-5 text-primary" /> Security & Password
           </h2>
        </div>
        <div className="p-6">
           <div className="flex flex-col md:flex-row gap-8">
              {/* Left Side: Passwords */}
              <div className="flex-1">
                 <div className="mb-4">
                   <h3 className="text-sm font-bold text-gray-900 mb-1">Account Password</h3>
                   <div className="flex items-center gap-2">
                     <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
                     <p className="text-xs font-bold text-gray-500">Last changed: {passwordLastChanged}</p>
                   </div>
                 </div>

                 {!showPasswordSection ? (
                   <button 
                     onClick={() => setShowPasswordSection(true)} 
                     className="bg-white border border-gray-300 text-gray-700 text-sm font-bold px-4 py-2 rounded-lg shadow-sm hover:text-primary transition-colors flex items-center gap-2"
                   >
                      <Lock className="w-4 h-4" /> Change Password
                   </button>
                 ) : (
                   <form onSubmit={handleUpdatePassword} className="border-primary text-primary border border-gray-100 p-5 rounded-xl space-y-4 animate-in slide-in-from-top-2">
                      {pwdError && (
                        <div className="p-3 bg-red-50 text-red-700 text-xs font-bold rounded-lg border border-red-200">
                          {pwdError}
                        </div>
                      )}
                      <div className="space-y-1.5 relative">
                         <label className="text-[11px] font-bold text-gray-500 uppercase">Current Password</label>
                         <div className="relative">
                           <input type={showCurrentPassword ? "text" : "password"} value={currentPassword} onChange={e => setCurrentPassword(e.target.value)} required className="w-full px-3 py-2 pr-10 bg-white border border-gray-200 rounded-lg text-sm font-semibold outline-none focus:ring-primary focus:ring-1 focus:ring-primary" />
                           <button type="button" onClick={() => setShowCurrentPassword(!showCurrentPassword)} className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-400 hover:text-gray-600 focus:outline-none">
                             {showCurrentPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                           </button>
                         </div>
                      </div>
                      <div className="space-y-1.5 relative">
                         <label className="text-[11px] font-bold text-gray-500 uppercase">New Password</label>
                         <div className="relative">
                           <input type={showNewPassword ? "text" : "password"} value={newPassword} onChange={e => setNewPassword(e.target.value)} required className="w-full px-3 py-2 pr-10 bg-white border border-gray-200 rounded-lg text-sm font-semibold outline-none focus:ring-primary focus:ring-1 focus:ring-primary" />
                           <button type="button" onClick={() => setShowNewPassword(!showNewPassword)} className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-400 hover:text-gray-600 focus:outline-none">
                             {showNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                           </button>
                         </div>
                         {newPassword && (
                           <div className="flex items-center justify-between pt-1">
                             <div className="flex gap-1">
                               <div className={`w-10 h-1.5 rounded-full ${newPassword.length >= 8 ? 'bg-emerald-500' : 'bg-gray-200'}`}></div>
                               <div className={`w-10 h-1.5 rounded-full ${/[A-Z]/.test(newPassword) ? 'bg-emerald-500' : 'bg-gray-200'}`}></div>
                               <div className={`w-10 h-1.5 rounded-full ${/[0-9]/.test(newPassword) ? 'bg-emerald-500' : 'bg-gray-200'}`}></div>
                               <div className={`w-10 h-1.5 rounded-full ${/[!@#$]/.test(newPassword) ? 'bg-red-500' : 'bg-gray-200'}`}></div>
                             </div>
                             <span className={`text-xs font-bold ${strength.color}`}>{strength.label}</span>
                           </div>
                         )}
                         <div className="bg-white p-3 rounded border border-gray-100 mt-2">
                           <ul className="text-[10px] space-y-1.5 font-bold text-gray-500">
                             <li className="flex gap-1.5"><Check className={`w-3.5 h-3.5 ${newPassword.length >= 8 ? 'text-emerald-500' : 'text-gray-300'}`}/> At least 8 characters</li>
                             <li className="flex gap-1.5"><Check className={`w-3.5 h-3.5 ${/[A-Z]/.test(newPassword) ? 'text-emerald-500' : 'text-gray-300'}`}/> Contains uppercase letter</li>
                             <li className="flex gap-1.5"><Check className={`w-3.5 h-3.5 ${/[0-9]/.test(newPassword) ? 'text-emerald-500' : 'text-gray-300'}`}/> Contains number</li>
                             <li className="flex gap-1.5"><Check className={`w-3.5 h-3.5 ${/[!@#$%^&*(),.?":{}|<>]/.test(newPassword) ? 'text-emerald-500' : 'text-gray-300'}`} /> Contains special character</li>
                           </ul>
                         </div>
                      </div>
                      <div className="space-y-1.5 relative mb-4">
                         <label className="text-[11px] font-bold text-gray-500 uppercase">Confirm New Password</label>
                         <div className="relative">
                           <input type={showConfirmPassword ? "text" : "password"} value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} required className="w-full px-3 py-2 pr-10 bg-white border border-gray-200 rounded-lg text-sm font-semibold outline-none focus:ring-primary focus:ring-1 focus:ring-primary" />
                           <button type="button" onClick={() => setShowConfirmPassword(!showConfirmPassword)} className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-400 hover:text-gray-600 focus:outline-none">
                             {showConfirmPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                           </button>
                         </div>
                         {confirmPassword && newPassword === confirmPassword && (
                           <p className="text-[11px] text-emerald-600 font-bold flex items-center gap-1 mt-1"><CheckCircle2 className="w-3.5 h-3.5"/> Passwords match</p>
                         )}
                      </div>
                      
                      <div className="pt-2 flex gap-3">
                         <button type="submit" disabled={pwdLoading || !newPassword || newPassword !== confirmPassword || newPassword.length < 8 || !/[0-9]/.test(newPassword) || !/[A-Z]/.test(newPassword) || !/[!@#$%^&*(),.?":{}|<>]/.test(newPassword)} className="bg-primary text-white text-sm font-bold px-5 py-2.5 rounded-lg shadow-sm hover:bg-primary-dark transition-colors w-full disabled:opacity-50 flex items-center justify-center gap-2">
                            {pwdLoading ? 'Updating...' : 'Update Password'}
                         </button>
                         <button type="button" onClick={() => setShowPasswordSection(false)} className="bg-white border border-gray-200 text-gray-700 text-sm font-bold px-5 py-2.5 rounded-lg hover:text-primary transition-colors">
                            Cancel
                         </button>
                      </div>
                   </form>
                 )}
              </div>
              
              {/* Spacer on Desktop */}
              <div className="hidden md:block w-px bg-gray-100"></div>

               {/* Right Side: Security Summary */}
               <div className="flex-1 md:pt-0 pt-6 md:border-t-0 border-t border-gray-100">
                  <h3 className="text-sm font-bold text-gray-900 mb-3">New-Device Verification & Trust</h3>
                  <div className="rounded-xl bg-emerald-50/70 border border-emerald-200/80 p-4 space-y-2">
                    <div className="flex items-center gap-2 text-emerald-800 font-bold text-xs">
                      <Shield className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span>6-Digit Email OTP Protection Enabled</span>
                    </div>
                    <p className="text-xs text-emerald-900/80 leading-relaxed">
                      Whenever this account signs in from a new browser or unrecognized device, a 6-digit verification code is sent to <strong>{email}</strong> before access is granted.
                    </p>
                    {sessionSummary && (
                      <div className="flex flex-wrap gap-3 pt-1 text-[11px] font-bold text-emerald-900">
                        <span>Active Devices: {sessionSummary.totalActiveSessions}</span>
                        <span>•</span>
                        <span>Trusted Browsers: {sessionSummary.totalTrustedDevices}</span>
                      </div>
                    )}
                  </div>
               </div>
            </div>
         </div>
       </div>

       {/* SECTION 3B: REAL ACTIVE SESSIONS, LOGIN HISTORY & TRUSTED BROWSERS */}
       <div className="mb-6">
         <SecuritySessionsPanel onSummaryLoaded={handleSessionsSummary} />
       </div>

       {/* SECTION 4: RECENT ACTIVITY (Admin Only) */}
       <div className="bg-white rounded-2xl shadow-[0_2px_8px_rgba(0,0,0,0.08)] overflow-hidden mb-6">
         <div className="p-5 border-b border-gray-100 text-primary flex items-center justify-between">
            <h2 className="text-[15px] font-bold text-gray-900 flex items-center gap-2">
               <Activity className="w-5 h-5 text-primary" /> Recent Activity
            </h2>
            <span className="text-[11px] font-bold text-gray-400">
              {activities.length} {activities.length === 1 ? 'event' : 'events'}
            </span>
         </div>
         <div className="p-2 md:p-4">
            {/* Timeline */}
            <div className="relative pl-4 pr-4 py-2">
               {activities.length > 0 && (
                 <div className="absolute left-6 top-6 bottom-6 w-px bg-gray-200"></div>
               )}
               
               {activities.slice(0, 6).map((act, i) => (
                 <div className={`relative flex gap-4 items-start ${i < Math.min(activities.length, 6) - 1 ? 'mb-5' : ''}`} key={act.id}>
                    <div className={`w-4 h-4 rounded-full border-2 border-white shadow-sm shrink-0 mt-1 relative z-10 ${act.kind === 'fee' ? 'bg-emerald-500' : 'bg-blue-600'}`}></div>
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-gray-800">{act.title}</p>
                      <p className="text-[11px] font-semibold text-gray-500 mt-0.5 break-words">{act.subtitle}</p>
                    </div>
                 </div>
               ))}
               {activities.length === 0 && (
                 <p className="text-gray-500 font-bold text-sm text-center italic py-4">No recent activity found.</p>
               )}
            </div>
         </div>
         <div className="border-t border-gray-100 p-4">
            <button onClick={() => setIsActivityLogOpen(true)} className="text-sm font-bold text-primary hover:text-blue-700 flex items-center gap-1 mx-auto cursor-pointer">
              View Full Activity Log <ChevronRight className="w-4 h-4" />
            </button>
         </div>
       </div>

       {/* SECTION 5: LIVE SCHOOL QUICK STATS */}
       <h2 className="text-sm font-bold text-gray-500 uppercase tracking-widest pl-1 mb-3">Live Overview Stats</h2>
       <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white p-4 rounded-xl shadow-[0_2px_8px_rgba(0,0,0,0.08)]">
             <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1">Total Fees Recorded</p>
             <p className="text-xl md:text-2xl font-black text-gray-900">
               {quickStats.loaded ? `NRs. ${quickStats.feesRecorded.toLocaleString()}` : '...'}
             </p>
          </div>
          <div className="bg-white p-4 rounded-xl shadow-[0_2px_8px_rgba(0,0,0,0.08)]">
             <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1">Notices Posted</p>
             <p className="text-xl md:text-2xl font-black text-gray-900">
               {quickStats.loaded ? quickStats.noticesPosted : '...'} <span className="text-xs text-gray-400 font-bold ml-1">total</span>
             </p>
          </div>
          <div className="bg-white p-4 rounded-xl shadow-[0_2px_8px_rgba(0,0,0,0.08)]">
             <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1">Admissions Appr.</p>
             <p className="text-xl md:text-2xl font-black text-gray-900">
               {quickStats.loaded ? quickStats.admissionsApproved : '...'}
             </p>
          </div>
          <div className="bg-white p-4 rounded-xl shadow-[0_2px_8px_rgba(0,0,0,0.08)]">
             <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest mb-1">Results Published</p>
             <p className="text-xl md:text-2xl font-black text-gray-900">
               {quickStats.loaded ? quickStats.resultsPublished : '...'} <span className="text-xs text-gray-400 font-bold ml-1">exams</span>
             </p>
          </div>
       </div>

       {isActivityLogOpen && (
         <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4 animate-in fade-in duration-200">
           <div className="bg-white rounded-3xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col animate-in zoom-in-95 duration-200">
             <div className="px-6 py-5 border-b border-gray-100 flex justify-between items-center text-primary shrink-0">
               <div className="flex items-center gap-3">
                 <div className="w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center text-blue-600">
                   <Activity className="w-5 h-5" />
                 </div>
                 <div>
                   <h3 className="text-xl font-black text-gray-900">Activity Log</h3>
                   <p className="text-xs font-bold text-gray-500 uppercase tracking-widest mt-0.5">Recent security & financial actions</p>
                 </div>
               </div>
               <button 
                 onClick={() => setIsActivityLogOpen(false)}
                 className="p-2 text-gray-400 hover:text-gray-900 hover:bg-gray-100 rounded-full transition-colors cursor-pointer"
               >
                 <X className="w-5 h-5" />
               </button>
             </div>
             
              <div className="p-6 overflow-y-auto space-y-6">
                <div className="relative border-l-2 border-gray-100 pl-6 ml-3 space-y-6">
                  {activities.length > 0 ? activities.map(act => (
                    <div className="relative" key={act.id}>
                       <div className={`absolute -left-[31px] top-1 rounded-full border-4 border-white p-1.5 shadow-sm ${act.kind === 'fee' ? 'bg-emerald-500' : 'bg-blue-600'}`}>
                         {act.kind === 'fee' ? <Banknote className="w-3 h-3 text-white" /> : <Shield className="w-3 h-3 text-white" />}
                       </div>
                       <div>
                         <p className="text-sm font-bold text-gray-800">{act.title}</p>
                         <p className="text-[11px] font-semibold text-gray-500 mt-0.5 break-words">{act.subtitle}</p>
                       </div>
                    </div>
                  )) : (
                    <p className="text-gray-500 font-bold text-sm text-center italic py-4">No recent activity found.</p>
                  )}
                </div>
              </div>
             <div className="px-6 py-4 text-primary border-t border-gray-100 flex justify-end shrink-0">
               <button 
                 onClick={() => setIsActivityLogOpen(false)}
                 className="px-5 py-2.5 bg-gray-200 text-gray-700 font-bold rounded-xl text-sm hover:bg-gray-300 transition-colors"
               >
                 Close
               </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
