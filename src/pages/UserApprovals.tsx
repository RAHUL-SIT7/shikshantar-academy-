import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { Shield, Search, CheckCircle2, AlertCircle, User, Mail, Smartphone, BadgeCheck, MoreHorizontal, Trash2, Edit3, X, Filter, UserPlus, Users, UserCheck, ShieldCheck, Lock, Eye, EyeOff, ChevronDown, Calendar, KeyRound, Copy, Check, AlertTriangle, BookOpen, Plus, Layers, GraduationCap, Briefcase, FileText, Printer, Download } from 'lucide-react';
import { db, auth } from '../firebase';
import { doc, onSnapshot, collection, updateDoc, deleteDoc, setDoc, getDoc, getDocs, query, where, runTransaction, serverTimestamp } from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { useAuth } from '../contexts/AuthContext';
import NepaliADDatePicker from '../components/NepaliADDatePicker';
import { checkDuplicateStudentRoll, checkDuplicateStudentRollInFirestore, extractStudentRoll } from '../lib/studentValidation';
import { recordAuditLog, buildAuthoritativeAuditPayload, getAuthoritativeActor } from '../lib/auditLogger';
import { generateNextTeacherId, generateNextAdminId, assertEmisIsUnique, recordStudentEnrollment, getCurrentBSAcademicYear, ensurePermanentIdentitiesForExistingUsers, normalizePermanentUserId } from '../lib/permanentIdentityEngine';
import { requestAssignPermanentStudentId, requestAtomicStudentApproval } from '../lib/feePolicyEngine';
import { formatBSDate, formatBSDateTime } from '../lib/nepaliDate';
import { showAppConfirm } from '../lib/appDialog';
import { escapeHtml, sanitizeCsvCell } from '../lib/htmlSanitize';
import {
  TeachingAssignment,
  TEACHER_CLASSES,
  STANDARD_SUBJECTS,
  normalizeClass,
  getClassConfiguredSubjects,
  validateTeachingAssignment,
  addTeachingAssignment,
  bulkAssignSubjectToClasses,
  removeTeachingAssignment,
  deriveLegacyAssignedClasses,
  deriveLegacyAssignedSubjects,
  groupAssignmentsByClass
} from '../lib/teacherAssignmentEngine';
import { createCustomSubject } from '../lib/customSubjectEngine';
import {
  generateStrongSystemPassword,
  executeAdminMergeSiblings,
  executeAdminUnmergeSibling,
  executeAdminSetUserPassword,
} from '../lib/siblingFamilyAccountEngine';

interface UserProfile {
  id: string;
  email?: string;
  authEmail?: string;
  role?: 'student' | 'teacher' | 'admin';
  adminTier?: 'primary' | 'secondary';
  fullName?: string;
  name?: string;
  dob?: string;
  dobBs?: string;
  phone?: string;
  studentId?: string;
  permanentStudentId?: string;
  legacyStudentId?: string;
  teacherId?: string;
  permanentTeacherId?: string;
  adminId?: string;
  permanentAdminId?: string;
  staffId?: string;
  emisNumber?: string;
  studentEmis?: string;
  class?: string;
  section?: string;
  rollNumber?: string;
  rollNo?: string;
  active?: boolean;
  status?: string;
  deleted?: boolean;
  fatherName?: string;
  motherName?: string;
  guardianName?: string;
  guardianEmail?: string;
  parentEmail?: string;
  caste?: string;
  disability?: string;
  gender?: string;
  address?: string;
  scholarshipStatus?: string;
  scholarshipAmount?: number;
  hasTransportation?: string;
  transportRoute?: string;
  transportFee?: number;
  hasComputer?: string;
  computerFee?: number;
  assignedClasses?: string[];
  assignedSubjects?: string[];
  teachingAssignments?: TeachingAssignment[];
  mainSubject?: string;
  specialization?: string;
  primaryClassTeacher?: string;
  qualification?: string;
  designation?: string;
  department?: string;
  joiningDate?: string;
  classAssignedYear?: string;
  createdAt?: string;
  familyId?: string | null;
  primarySiblingStudentId?: string | null;
  linkedSiblingUids?: string[];
  children?: any[];
  adminIssuedPassword?: string;
  passwordIssuedAt?: string;
}

export default function UserApprovals() {
  const location = useLocation();
  const navigate = useNavigate();
  const [status, setStatus] = useState<{ type: 'success' | 'error' | null, message: string }>({ type: null, message: '' });
  const [usersList, setUsersList] = useState<UserProfile[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [classFilter, setClassFilter] = useState<string>('all');
  const [isUsersLoading, setIsUsersLoading] = useState(true);
  const [editingUser, setEditingUser] = useState<UserProfile | null>(null);
  const [viewingUser, setViewingUser] = useState<UserProfile | null>(null);
  const [userToDelete, setUserToDelete] = useState<{ id: string, name: string, role?: string, adminTier?: string } | null>(null);
  const [deleteConfirmationText, setDeleteConfirmationText] = useState('');
  const [selectedUsers, setSelectedUsers] = useState<string[]>([]);
  const [bulkActionOpen, setBulkActionOpen] = useState(false);
  const [academicYear, setAcademicYear] = useState<string>('2083');
  const [isCreatingUser, setIsCreatingUser] = useState(false);

  // Sibling Merge ("Mobile Banking Style") & Admin Set/Reset Password Modal States
  const [isMergeSiblingsOpen, setIsMergeSiblingsOpen] = useState(false);
  const [siblingSearchQuery, setSiblingSearchQuery] = useState('');
  const [selectedSiblingUids, setSelectedSiblingUids] = useState<string[]>([]);
  const [primarySiblingUid, setPrimarySiblingUid] = useState<string>('');
  const [sharedFamilyPassword, setSharedFamilyPassword] = useState<string>(() => generateStrongSystemPassword(10));
  const [isMergingSiblings, setIsMergingSiblings] = useState(false);
  const [copiedFamilyPassword, setCopiedFamilyPassword] = useState(false);

  const [passwordResetTarget, setPasswordResetTarget] = useState<UserProfile | null>(null);
  const [adminNewPassword, setAdminNewPassword] = useState<string>(() => generateStrongSystemPassword(10));
  const [isUpdatingPassword, setIsUpdatingPassword] = useState(false);
  const [copiedResetPassword, setCopiedResetPassword] = useState(false);

  // Master Credentials Directory (User ID & Password List / Export / Print)
  const [isCredentialsSheetOpen, setIsCredentialsSheetOpen] = useState(false);
  const [credRoleFilter, setCredRoleFilter] = useState<string>('all');
  const [credClassFilter, setCredClassFilter] = useState<string>('all');
  const [credSearchQuery, setCredSearchQuery] = useState<string>('');
  const [isBulkIssuingPasswords, setIsBulkIssuingPasswords] = useState(false);
  const [copiedCredId, setCopiedCredId] = useState<string>('');

  const { isPrimaryAdmin } = useAuth();

  useEffect(() => {
    const unsub = onSnapshot(doc(db, 'settings', 'fee_structure'), (docSnap) => {
      if (docSnap.exists()) {
        const data = docSnap.data();
        if (data.academicYear) {
          setAcademicYear(data.academicYear);
        }
      }
    }, (err) => {
      console.warn('UserApprovals: fee_structure subscription warning:', err?.message);
    });
    return () => unsub();
  }, []);

  const getStudentCurrentClass = (user: UserProfile, currentYearStr?: string) => {
    if (user.role !== 'student' || !user.class) return user.class || '';
    return user.class;
  };

  // Handle incoming deep-links from dedicated StudentProfileView (e.g. ?editUserId=... or ?deleteUserId=...)
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const editId = params.get('editUserId');
    const deleteId = params.get('deleteUserId');

    if (editId && usersList.length > 0) {
      const u = usersList.find(x => x.id === editId || x.permanentStudentId === editId || x.studentId === editId);
      if (u) {
        setEditingUser(u);
        setAdminNewPassword(u.adminIssuedPassword || generateStrongSystemPassword(10));
        setCopiedResetPassword(false);
        navigate(location.pathname, { replace: true });
      }
    } else if (deleteId && usersList.length > 0) {
      const u = usersList.find(x => x.id === deleteId || x.permanentStudentId === deleteId || x.studentId === deleteId);
      if (u) {
        setUserToDelete({ id: u.id, name: u.fullName || u.email || 'User', role: u.role, adminTier: u.adminTier });
        navigate(location.pathname, { replace: true });
      }
    }
  }, [location.search, usersList, navigate]);

  // Ensure student profiles never open in a modal: automatically redirect to the dedicated full page
  useEffect(() => {
    if (viewingUser && viewingUser.role === 'student') {
      const studentTargetId = viewingUser.id;
      setViewingUser(null);
      navigate(`/student-profile/${encodeURIComponent(studentTargetId)}`);
    }
  }, [viewingUser, navigate]);

  useEffect(() => {
    let unsubUsers = () => {};
    const unsubAuth = onAuthStateChanged(auth, (user) => {
      unsubUsers();
      
      if (user) {
        unsubUsers = onSnapshot(collection(db, 'users'), (snapshot) => {
          const uList: UserProfile[] = [];
          snapshot.forEach((docSnap) => {
            const raw = { id: docSnap.id, ...docSnap.data() } as UserProfile;
            if (raw.permanentStudentId) raw.permanentStudentId = normalizePermanentUserId(raw.permanentStudentId);
            if (raw.studentId) raw.studentId = normalizePermanentUserId(raw.studentId);
            if (raw.permanentTeacherId) raw.permanentTeacherId = normalizePermanentUserId(raw.permanentTeacherId);
            if (raw.teacherId) raw.teacherId = normalizePermanentUserId(raw.teacherId);
            if (raw.permanentAdminId) raw.permanentAdminId = normalizePermanentUserId(raw.permanentAdminId);
            if (raw.adminId) raw.adminId = normalizePermanentUserId(raw.adminId);
            if (raw.staffId) raw.staffId = normalizePermanentUserId(raw.staffId);
            uList.push(raw);
          });
          setUsersList(uList);
          setIsUsersLoading(false);
        }, (error) => {
          console.error("Firebase read users error:", error);
          setStatus({ type: 'error', message: 'Failed to fetch users database.' });
          setIsUsersLoading(false);
        });
      } else {
        setUsersList([]);
        setIsUsersLoading(false);
      }
    });

    return () => { unsubUsers(); unsubAuth(); };
  }, []);

  const isUserPrimaryAdmin = (u?: UserProfile | null): boolean => {
    if (!u || u.role !== 'admin') return false;
    const emailLower = String(u.email || '').trim().toLowerCase();
    if (emailLower === 'rahulsah4534@gmail.com') return true;
    return u.adminTier === 'primary';
  };

  // Intercept top Breadcrumb Back button when a modal or sub-filter (like Admin / Add User) is active
  useEffect(() => {
    const onBreadcrumbBack = (e: Event) => {
      if (isCreatingUser) {
        e.preventDefault();
        setIsCreatingUser(false);
        return;
      }
      if (editingUser) {
        e.preventDefault();
        setEditingUser(null);
        return;
      }
      if (viewingUser) {
        e.preventDefault();
        setViewingUser(null);
        return;
      }
      if (isMergeSiblingsOpen) {
        e.preventDefault();
        setIsMergeSiblingsOpen(false);
        return;
      }
      if (passwordResetTarget) {
        e.preventDefault();
        setPasswordResetTarget(null);
        return;
      }
      if (userToDelete) {
        e.preventDefault();
        setUserToDelete(null);
        return;
      }
      if (roleFilter !== 'all' || classFilter !== 'all' || searchQuery.trim() !== '') {
        e.preventDefault();
        setRoleFilter('all');
        setClassFilter('all');
        setSearchQuery('');
        return;
      }
    };
    window.addEventListener('shikshantar:breadcrumb-back', onBreadcrumbBack);
    return () => window.removeEventListener('shikshantar:breadcrumb-back', onBreadcrumbBack);
  }, [
    isCreatingUser,
    editingUser,
    viewingUser,
    isMergeSiblingsOpen,
    passwordResetTarget,
    userToDelete,
    roleFilter,
    classFilter,
    searchQuery,
  ]);

  // Bootstrap owner self-healing when verified Firebase owner is missing a Firestore profile or primary tier
  useEffect(() => {
    const runSelfHeal = async () => {
      if (!auth.currentUser || isUsersLoading) return;
      const emailLower = (auth.currentUser.email || '').trim().toLowerCase();
      if (emailLower !== 'rahulsah4534@gmail.com' || auth.currentUser.emailVerified !== true) return;

      const adminInList = usersList.find(u => u.id === auth.currentUser?.uid || String(u.email || '').trim().toLowerCase() === 'rahulsah4534@gmail.com');
      if (!adminInList && auth.currentUser) {
        try {
          await setDoc(doc(db, 'users', auth.currentUser.uid), {
            email: auth.currentUser.email || 'rahulsah4534@gmail.com',
            fullName: auth.currentUser.displayName || 'Administrator',
            role: 'admin',
            adminTier: 'primary',
            status: 'approved',
            active: true,
            createdAt: new Date().toISOString()
          }, { merge: true });
        } catch (err) {
          console.error("Failed to self-heal verified bootstrap owner document:", err);
        }
      } else if (adminInList && adminInList.adminTier !== 'primary') {
        try {
          await setDoc(doc(db, 'users', adminInList.id), {
            role: 'admin',
            adminTier: 'primary'
          }, { merge: true });
        } catch (err) {
          console.error("Failed to heal primary adminTier on bootstrap owner document:", err);
        }
      }
    };

    runSelfHeal();
  }, [auth.currentUser, isUsersLoading, usersList]);

  // Safe idempotent migration effect: Ensures all existing active users have permanent IDs without overwriting existing IDs or inventing EMIS
  const migrationRanRef = React.useRef(false);
  useEffect(() => {
    if (!auth.currentUser || isUsersLoading || !isPrimaryAdmin || migrationRanRef.current) return;
    migrationRanRef.current = true;
    ensurePermanentIdentitiesForExistingUsers().then(res => {
      if (res.migratedCount > 0) {
        console.log(`[Identity Engine] Migrated ${res.migratedCount} existing user records with permanent identities.`);
      }
    }).catch(err => {
      console.warn("[Identity Engine] Backfill check error:", err);
    });
  }, [auth.currentUser, isUsersLoading, isPrimaryAdmin]);

  const handleUpdateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;

    // Validate that names do not contain numbers
    if (editingUser.fullName && /\d/.test(editingUser.fullName)) {
      setStatus({ type: 'error', message: 'Full Legal Name cannot contain numbers.' });
      setTimeout(() => setStatus({ type: null, message: '' }), 3000);
      return;
    }
    if (editingUser.role === 'student') {
      if (editingUser.fatherName && /\d/.test(editingUser.fatherName)) {
        setStatus({ type: 'error', message: "Father's Name cannot contain numbers." });
        setTimeout(() => setStatus({ type: null, message: '' }), 3000);
        return;
      }
      if (editingUser.motherName && /\d/.test(editingUser.motherName)) {
        setStatus({ type: 'error', message: "Mother's Name cannot contain numbers." });
        setTimeout(() => setStatus({ type: null, message: '' }), 3000);
        return;
      }
      if (editingUser.guardianName && /\d/.test(editingUser.guardianName)) {
        setStatus({ type: 'error', message: "Guardian's Name cannot contain numbers." });
        setTimeout(() => setStatus({ type: null, message: '' }), 3000);
        return;
      }
    }

    const originalUser = usersList.find(u => u.id === editingUser.id);

    // Edit Protection: Permanent identities are authoritative and immutable
    if (editingUser.role === 'student') {
      const permId = originalUser?.permanentStudentId || originalUser?.studentId || editingUser.permanentStudentId || editingUser.studentId || '';
      editingUser.permanentStudentId = permId;
      editingUser.studentId = permId;

      const cleanEmis = (editingUser.emisNumber || '').trim();
      if (cleanEmis) {
        try {
          await assertEmisIsUnique(cleanEmis, editingUser.id);
          editingUser.emisNumber = cleanEmis;
          editingUser.studentEmis = cleanEmis;
        } catch (emisErr: any) {
          setStatus({ type: 'error', message: emisErr.message || 'Duplicate EMIS Number detected.' });
          setTimeout(() => setStatus({ type: null, message: '' }), 5000);
          return;
        }
      }

      if (!editingUser.address?.trim()) {
        setStatus({ type: 'error', message: 'Address is a permanent field and is mandatory for students.' });
        setTimeout(() => setStatus({ type: null, message: '' }), 3000);
        return;
      }
    } else if (editingUser.role === 'teacher') {
      const permTchId = originalUser?.teacherId || originalUser?.permanentTeacherId || editingUser.teacherId || editingUser.permanentTeacherId || '';
      editingUser.teacherId = permTchId;
      editingUser.permanentTeacherId = permTchId;
      editingUser.staffId = permTchId;
    } else if (editingUser.role === 'admin') {
      const permAdmId = originalUser?.adminId || originalUser?.permanentAdminId || editingUser.adminId || editingUser.permanentAdminId || '';
      editingUser.adminId = permAdmId;
      editingUser.permanentAdminId = permAdmId;
      editingUser.staffId = permAdmId;
    }

    try {
      const { id, ...rawUpdateData } = editingUser;
      
      // Keep track of class assignment year for automatic promotion baseline
      if (editingUser.role === 'student') {
        if (originalUser && originalUser.class !== editingUser.class) {
          rawUpdateData.classAssignedYear = academicYear;
        } else if (!editingUser.classAssignedYear) {
          rawUpdateData.classAssignedYear = academicYear;
        }
        rawUpdateData.permanentStudentId = editingUser.permanentStudentId;
        rawUpdateData.studentId = editingUser.permanentStudentId;
        if (editingUser.emisNumber) {
          rawUpdateData.emisNumber = editingUser.emisNumber.trim();
          rawUpdateData.studentEmis = editingUser.emisNumber.trim();
        }
        if (editingUser.rollNumber !== undefined) {
          rawUpdateData.rollNumber = editingUser.rollNumber;
          rawUpdateData.rollNo = editingUser.rollNumber;
        }
        if (editingUser.email !== undefined && editingUser.email.trim()) {
          const cleanMail = editingUser.email.trim().toLowerCase();
          rawUpdateData.email = cleanMail;
          rawUpdateData.guardianEmail = cleanMail;
          rawUpdateData.parentEmail = cleanMail;
        }
        if (editingUser.guardianEmail !== undefined && editingUser.guardianEmail.trim()) {
          const cleanGuardianMail = editingUser.guardianEmail.trim().toLowerCase();
          rawUpdateData.guardianEmail = cleanGuardianMail;
          rawUpdateData.parentEmail = cleanGuardianMail;
        }
      } else if (editingUser.role === 'teacher') {
        rawUpdateData.permanentTeacherId = editingUser.permanentTeacherId;
        rawUpdateData.teacherId = editingUser.teacherId;
        rawUpdateData.staffId = editingUser.teacherId;
        rawUpdateData.primaryClassTeacher = editingUser.primaryClassTeacher || editingUser.class || '';
        rawUpdateData.class = editingUser.primaryClassTeacher || editingUser.class || '';
        rawUpdateData.mainSubject = editingUser.mainSubject || '';
        rawUpdateData.specialization = editingUser.mainSubject || '';
        rawUpdateData.qualification = editingUser.qualification || '';
        rawUpdateData.designation = editingUser.designation || 'Teacher / Faculty';
        rawUpdateData.department = editingUser.department || 'Academics';
        rawUpdateData.teachingAssignments = editingUser.teachingAssignments || [];
        rawUpdateData.assignedClasses = deriveLegacyAssignedClasses(editingUser.teachingAssignments || [], editingUser.primaryClassTeacher || editingUser.class);
        rawUpdateData.assignedSubjects = deriveLegacyAssignedSubjects(editingUser.teachingAssignments || [], editingUser.mainSubject);
      } else if (editingUser.role === 'admin') {
        rawUpdateData.permanentAdminId = editingUser.permanentAdminId;
        rawUpdateData.adminId = editingUser.adminId;
        rawUpdateData.staffId = editingUser.adminId;
      }

      if (rawUpdateData.role === 'admin') {
        if (!rawUpdateData.adminTier) rawUpdateData.adminTier = 'secondary';
        if (!isPrimaryAdmin && rawUpdateData.adminTier === 'primary' && id !== auth.currentUser?.uid) {
           rawUpdateData.adminTier = 'secondary'; // Prevent privilege escalation hack
        }
      } else {
        rawUpdateData.adminTier = null as any;
      }

      // Deep clean of any undefined values to prevent Firestore database exceptions
      const updateData: any = {};
      Object.entries(rawUpdateData).forEach(([key, val]) => {
        if (val !== undefined) {
          updateData[key] = val;
        }
      });

      // Fail-closed authorization check
      const authoritativeActor = await getAuthoritativeActor();
      if (authoritativeActor.actorRole !== 'admin') {
        setStatus({ type: 'error', message: 'Unauthorized: Only administrators can update user profiles.' });
        return;
      }

      const stableRequestId = Math.random().toString(36).slice(2, 9);
      const opId = `OP_USER_EDIT_${id}_${stableRequestId}`;
      const userRef = doc(db, 'users', id);

      let capturedBeforeState: Record<string, any> | null = null;
      let capturedAfterState: Record<string, any> | null = null;

      await runTransaction(db, async (tx) => {
        const userSnap = await tx.get(userRef);
        if (!userSnap.exists()) {
          throw new Error('User profile record not found.');
        }
        const currentData = userSnap.data();
        const beforeState = {
          fullName: currentData.fullName || '',
          email: currentData.email || '',
          class: currentData.class || '',
          rollNumber: currentData.rollNumber || '',
          role: currentData.role || ''
        };
        const afterState = {
          fullName: updateData.fullName !== undefined ? updateData.fullName : beforeState.fullName,
          email: updateData.email !== undefined ? updateData.email : beforeState.email,
          class: updateData.class !== undefined ? updateData.class : beforeState.class,
          rollNumber: updateData.rollNumber !== undefined ? updateData.rollNumber : beforeState.rollNumber,
          role: updateData.role !== undefined ? updateData.role : beforeState.role
        };

        // Idempotency: If state is unchanged, do not perform redundant write
        const isIdentical = Object.keys(afterState).every(
          (k) => (beforeState as any)[k] === (afterState as any)[k]
        );
        if (isIdentical) {
          return;
        }

        capturedBeforeState = beforeState;
        capturedAfterState = afterState;
        tx.update(userRef, updateData);
      });

      if (editingUser.role === 'student' && !editingUser.permanentStudentId) {
        const idRes = await requestAssignPermanentStudentId(id);
        if (!idRes.success || !idRes.permanentStudentId) {
          throw new Error(idRes.error || 'Failed to assign authoritative Permanent Student Ledger ID.');
        }
      }

      if (capturedBeforeState && capturedAfterState) {
        const bState = capturedBeforeState as Record<string, any>;
        const aState = capturedAfterState as Record<string, any>;
        void recordAuditLog({
          category: 'security',
          actionType: 'USER_PROFILE_UPDATED',
          action: 'USER_PROFILE_UPDATED',
          targetType: 'user',
          targetId: id,
          studentId: id,
          studentName: editingUser.fullName || editingUser.email || 'User',
          beforeState: bState,
          afterState: aState,
          previousValue: `Class: ${bState.class || '-'}, Roll: ${bState.rollNumber || '-'}, Name: ${bState.fullName}`,
          newValue: `Class: ${aState.class || '-'}, Roll: ${aState.rollNumber || '-'}, Name: ${aState.fullName}`,
          reason: 'Administrator updated user profile information',
          operationId: opId
        });
      }

      setStatus({ type: 'success', message: `User ${editingUser.fullName || editingUser.email} updated successfully.` });
      setEditingUser(null);
    } catch (error: any) {
      console.error("Failed to update user profile info:", error);
      setStatus({ type: 'error', message: `Failed to update user details. ${error.message || ''}` });
    }
    setTimeout(() => setStatus({ type: null, message: '' }), 3000);
  };

  const setRole = async (userId: string, newRole: 'admin' | 'teacher' | 'student') => {
    try {
      // Fail-closed authorization check
      const authoritativeActor = await getAuthoritativeActor();
      if (authoritativeActor.actorRole !== 'admin') {
        setStatus({ type: 'error', message: 'Unauthorized: Administrator privileges required.' });
        return;
      }

      if (newRole === 'admin' && authoritativeActor.adminTier !== 'primary') {
        setStatus({ type: 'error', message: 'Only Primary Administrators can assign admin roles.' });
        setTimeout(() => setStatus({ type: null, message: '' }), 3000);
        return;
      }

      const target = usersList.find(u => u.id === userId);
      const stableRequestId = Math.random().toString(36).slice(2, 9);
      const opId = `OP_ROLE_CHANGE_${userId}_${stableRequestId}`;
      const userRef = doc(db, 'users', userId);

      let roleAuditMeta: { currentRole: string; currentTier: any; newTier: any; targetName: string } | null = null;
      await runTransaction(db, async (tx) => {
        const userSnap = await tx.get(userRef);
        if (!userSnap.exists()) {
          throw new Error('User record not found.');
        }
        const currentData = userSnap.data();
        const currentRole = currentData.role || 'user';
        const currentTier = currentData.adminTier || null;
        const newTier = newRole === 'admin' ? 'secondary' : null;

        // Idempotency check: If user already has the requested role and tier, do not perform mutation
        if (currentRole === newRole && currentTier === newTier) {
          return;
        }

        if (newRole === 'admin') {
          tx.update(userRef, { role: newRole, adminTier: 'secondary' });
        } else {
          tx.update(userRef, { role: newRole, adminTier: null });
        }

        roleAuditMeta = {
          currentRole,
          currentTier,
          newTier,
          targetName: currentData.fullName || currentData.email || 'User'
        };
      });

      if (roleAuditMeta) {
        const meta = roleAuditMeta as { currentRole: string; currentTier: any; newTier: any; targetName: string };
        void recordAuditLog({
          category: 'security',
          actionType: 'ROLE_CHANGED',
          action: 'ROLE_CHANGED',
          targetType: 'user',
          targetId: userId,
          studentId: userId,
          studentName: meta.targetName,
          beforeState: { role: meta.currentRole, adminTier: meta.currentTier },
          afterState: { role: newRole, adminTier: meta.newTier },
          previousValue: `Role: ${meta.currentRole}`,
          newValue: `Role: ${newRole} (Tier: ${newRole === 'admin' ? 'secondary' : 'none'})`,
          reason: `Administrator updated role to ${newRole}`,
          operationId: opId,
          meta: { userId, previousRole: meta.currentRole, newRole }
        });
      }

      setStatus({ type: 'success', message: `Role changed to ${newRole}.` });
    } catch (error: any) {
      console.error("Failed to update role:", error);
      setStatus({ type: 'error', message: `Update failed: ${error?.message || error}` });
    }
    setTimeout(() => setStatus({ type: null, message: '' }), 3000);
  };

  const setAdminTier = async (userId: string, tier: 'primary' | 'secondary') => {
    try {
      // Fail-closed authorization check
      const authoritativeActor = await getAuthoritativeActor();
      if (authoritativeActor.actorRole !== 'admin' || authoritativeActor.adminTier !== 'primary') {
        setStatus({ type: 'error', message: 'Unauthorized: Only Primary (1°) Administrators can change admin tiers.' });
        return;
      }

      const target = usersList.find(u => u.id === userId);
      const stableRequestId = Math.random().toString(36).slice(2, 9);
      const opId = `OP_TIER_CHANGE_${userId}_${stableRequestId}`;
      const userRef = doc(db, 'users', userId);

      let tierAuditMeta: { currentTier: string; targetName: string } | null = null;
      await runTransaction(db, async (tx) => {
        const userSnap = await tx.get(userRef);
        if (!userSnap.exists()) {
          throw new Error('User record not found.');
        }
        const currentData = userSnap.data();
        const currentTier = currentData.adminTier || 'primary';

        // Idempotency check: If user already has the requested tier, return cleanly
        if (currentTier === tier) {
          return;
        }

        tx.update(userRef, { adminTier: tier });
        tierAuditMeta = {
          currentTier,
          targetName: currentData.fullName || currentData.email || 'Administrator'
        };
      });

      if (tierAuditMeta) {
        const meta = tierAuditMeta as { currentTier: string; targetName: string };
        void recordAuditLog({
          category: 'security',
          actionType: 'ADMIN_TIER_CHANGED',
          action: 'ADMIN_TIER_CHANGED',
          targetType: 'user',
          targetId: userId,
          studentId: userId,
          studentName: meta.targetName,
          beforeState: { adminTier: meta.currentTier },
          afterState: { adminTier: tier },
          previousValue: `Admin Tier: ${meta.currentTier} (${meta.currentTier === 'primary' ? '1° Admin' : '2° Admin'})`,
          newValue: `Admin Tier: ${tier} (${tier === 'primary' ? '1° Admin' : '2° Admin'})`,
          reason: `Primary Administrator changed governance tier to ${tier === 'primary' ? '1° Admin (Primary)' : '2° Admin (Secondary)'}`,
          operationId: opId,
          meta: { userId, previousTier: meta.currentTier, newTier: tier }
        });
      }

      setStatus({ type: 'success', message: `Admin tier updated to ${tier}.` });
    } catch (error: any) {
      console.error("Failed to update admin tier:", error);
      setStatus({ type: 'error', message: `Update failed: ${error?.message || error}` });
    }
    setTimeout(() => setStatus({ type: null, message: '' }), 3000);
  };

  const confirmDeleteUser = async () => {
    if (!userToDelete) return;
    
    // Check if user is trying to delete self
    if (auth.currentUser && userToDelete.id === auth.currentUser.uid) {
      setStatus({ type: 'error', message: 'You cannot delete your own account.' });
      return;
    }

    if (deleteConfirmationText !== 'DELETE') {
      setStatus({ type: 'error', message: 'Please type DELETE to confirm.' });
      setTimeout(() => setStatus({ type: null, message: '' }), 3000);
      return;
    }

    try {
      // Step 1: Resolve authoritative actor and verify admin permissions fail-closed
      const authoritativeActor = await getAuthoritativeActor();
      if (authoritativeActor.actorRole !== 'admin') {
        setStatus({ type: 'error', message: 'Unauthorized: Only administrators can delete users.' });
        return;
      }

      // Secondary admin cannot delete another admin
      if (authoritativeActor.adminTier !== 'primary' && userToDelete.role === 'admin') {
        setStatus({ type: 'error', message: 'Secondary administrators cannot delete other administrators.' });
        return;
      }

      const stableRequestId = Math.random().toString(36).slice(2, 9);
      const opId = `OP_USER_DEL_${userToDelete.id}_${stableRequestId}`;
      const userRef = doc(db, 'users', userToDelete.id);

      // Snapshot authoritative pre-delete user data
      const preSnap = await getDoc(userRef);
      if (!preSnap.exists() || preSnap.data().status === 'DELETED' || preSnap.data().deleted === true) {
        setStatus({ type: 'success', message: 'User record is already deleted.' });
        setUserToDelete(null);
        setDeleteConfirmationText('');
        return;
      }
      const preData = preSnap.data();

      // PHASE 1: Mark user status as DELETION_PENDING and record initial audit event
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(userRef);
        if (!snap.exists()) return;
        const currentData = snap.data();
        if (currentData.status === 'DELETED' || currentData.deleted === true) return;

        tx.update(userRef, {
          status: 'DELETION_PENDING',
          deletionOperationId: opId,
          deletionRequestedBy: authoritativeActor.actorUid,
          deletionRequestedAt: serverTimestamp(),
          lastAttemptAt: serverTimestamp()
        });
      });

      void recordAuditLog({
        category: 'security',
        actionType: 'USER_DELETION_REQUESTED',
        action: 'USER_DELETION_REQUESTED',
        targetType: 'user',
        targetId: userToDelete.id,
        studentId: userToDelete.id,
        studentName: preData.fullName || preData.email || 'User',
        beforeState: {
          id: userToDelete.id,
          email: preData.email || '',
          fullName: preData.fullName || '',
          role: preData.role || '',
          adminTier: preData.adminTier || null,
          status: preData.status || 'active'
        },
        afterState: {
          status: 'DELETION_PENDING',
          deletionOperationId: opId
        },
        previousValue: `Status: ${preData.status || 'active'} | User: ${preData.fullName || preData.email}`,
        newValue: 'Status: DELETION_PENDING (Phase 1 initiated)',
        reason: 'Administrator requested user account deletion',
        operationId: `${opId}_REQ`
      });

      // PHASE 2: Delete Firebase Authentication account via backend API
      const idToken = await auth.currentUser?.getIdToken();
      let resData: any = {};
      let response: Response | null = null;
      let authErrorMsg: string | null = null;

      try {
        response = await fetch('/api/users/delete-auth', {
          method: 'POST',
          headers: { 
            'Content-Type': 'application/json',
            ...(idToken ? { 'Authorization': `Bearer ${idToken}` } : {})
          },
          body: JSON.stringify({ uid: userToDelete.id })
        });
        const responseText = await response.text();
        try {
          resData = JSON.parse(responseText);
        } catch {
          resData = { error: responseText.slice(0, 150) || `HTTP ${response?.status}` };
        }
      } catch (fetchErr: any) {
        authErrorMsg = fetchErr.message || 'Auth endpoint unreachable';
      }

      // PHASE 3A: Firebase Auth Deletion FAILED
      if (authErrorMsg || !response || !response.ok || resData.error) {
        const finalErrorMsg = authErrorMsg || resData.error || `HTTP ${response?.status || 500}`;
        console.error("Auth deletion failed:", finalErrorMsg);

        // Transition user document to DELETION_FAILED
        try {
          await runTransaction(db, async (tx) => {
            const snap = await tx.get(userRef);
            if (!snap.exists()) return;
            tx.update(userRef, {
              status: 'DELETION_FAILED',
              deletionError: finalErrorMsg,
              lastAttemptAt: serverTimestamp()
            });
          });
          void recordAuditLog({
            category: 'security',
            actionType: 'USER_AUTH_DELETE_FAILED',
            action: 'USER_AUTH_DELETE_FAILED',
            targetType: 'user',
            targetId: userToDelete.id,
            studentId: userToDelete.id,
            studentName: preData.fullName || preData.email || 'User',
            beforeState: { status: 'DELETION_PENDING' },
            afterState: { status: 'DELETION_FAILED', error: finalErrorMsg },
            previousValue: 'Status: DELETION_PENDING',
            newValue: `Status: DELETION_FAILED (${finalErrorMsg})`,
            reason: `Firebase Auth deletion failed: ${finalErrorMsg}`,
            operationId: `${opId}_FAIL`
          });
        } catch (dbErr) {
          console.warn("Could not record DELETION_FAILED state in Firestore:", dbErr);
        }

        setStatus({ 
          type: 'error', 
          message: `Deletion could not be completed. The account remains protected and is marked for retry (${finalErrorMsg}).` 
        });
        setUserToDelete(null);
        setDeleteConfirmationText('');
        return;
      }

      // PHASE 3B: Firebase Auth Deletion SUCCEEDED -> Finalize Soft-Deleted Tombstone
      await runTransaction(db, async (tx) => {
        const freshSnap = await tx.get(userRef);
        if (!freshSnap.exists()) return;

        // Controlled soft-deleted tombstone retaining minimal historical metadata
        tx.set(userRef, {
          id: userToDelete.id,
          fullName: preData.fullName || preData.name || 'Deleted User',
          email: preData.email || '',
          role: preData.role || '',
          class: preData.class || '',
          studentId: preData.studentId || preData.admissionNumber || '',
          status: 'DELETED',
          deleted: true,
          authDeleted: true,
          deletedAt: serverTimestamp(),
          deletedBy: authoritativeActor.actorUid,
          deletedByName: authoritativeActor.actorName,
          deletionOperationId: opId,
          reconciliationRequired: false,
          updatedAt: serverTimestamp()
        }, { merge: false });
      });

      void recordAuditLog({
        category: 'security',
        actionType: 'USER_DELETED',
        action: 'USER_DELETED',
        targetType: 'user',
        targetId: userToDelete.id,
        studentId: userToDelete.id,
        studentName: preData.fullName || preData.email || 'User',
        beforeState: {
          id: userToDelete.id,
          email: preData.email || '',
          fullName: preData.fullName || '',
          role: preData.role || '',
          adminTier: preData.adminTier || null,
          status: preData.status || 'active'
        },
        afterState: { 
          status: 'DELETED', 
          deleted: true, 
          authDeleted: true,
          deletionOperationId: opId 
        },
        previousValue: `User: ${preData.fullName || preData.email} | Role: ${preData.role} | Tier: ${preData.adminTier || 'none'}`,
        newValue: 'Account deleted from Firebase Auth and tombstoned in Firestore',
        reason: 'Administrator confirmed deletion of user account and profile',
        operationId: opId
      });

      setStatus({ type: 'success', message: 'User account and profile deleted successfully.' });
    } catch (error: any) {
      console.error("Failed to execute deletion state machine:", error);
      setStatus({ type: 'error', message: `Deletion failed: ${error.message || error}` });
    }
    setUserToDelete(null);
    setDeleteConfirmationText('');
    setTimeout(() => setStatus({ type: null, message: '' }), 6000);
  };

  const getFilteredUsers = () => {
    return usersList.filter(u => {
      // Exclude soft-deleted/tombstone users from the active roster
      if (u.status === 'DELETED' || u.deleted === true || u.status === 'AUTH_DELETED_PENDING_FINALIZATION') {
        return false;
      }

      const q = searchQuery.toLowerCase().trim();
      const matchesSearch = 
        String(u.email || '').toLowerCase().includes(q) ||
        String(u.fullName || u.name || '').toLowerCase().includes(q) ||
        String(u.studentId || '').toLowerCase().includes(q) ||
        String(u.permanentStudentId || '').toLowerCase().includes(q) ||
        String(u.emisNumber || u.studentEmis || '').toLowerCase().includes(q) ||
        String(u.teacherId || '').toLowerCase().includes(q) ||
        String(u.adminId || '').toLowerCase().includes(q) ||
        String(u.staffId || '').toLowerCase().includes(q) ||
        String(u.phone || '').toLowerCase().includes(q) ||
        String(u.class || '').toLowerCase().includes(q) ||
        String(u.section || '').toLowerCase().includes(q) ||
        String(u.rollNo || u.rollNumber || '').toLowerCase().includes(q);
      
      const isPending = u.status === 'pending';
      let matchesRole = false;
      if (roleFilter === 'all') matchesRole = (u.role === 'teacher' || u.role === 'admin' || u.role === 'student') && !isPending;
      else if (roleFilter === 'pending') matchesRole = isPending;
      else matchesRole = u.role === roleFilter && !isPending;
      
      let matchesClass = true;
      if (roleFilter === 'student' && classFilter !== 'all') {
        matchesClass = u.class === classFilter;
      }
      
      return matchesSearch && matchesRole && matchesClass;
    });
  };

  const availableClasses = Array.from(new Set(usersList.filter(u => u.role === 'student' && u.class).map(u => u.class))).sort((a, b) => {
    const numA = parseInt(a as string);
    const numB = parseInt(b as string);
    if (!isNaN(numA) && !isNaN(numB)) return numA - numB;
    return String(a).localeCompare(String(b));
  });

  const toggleSelectAll = () => {
    const filteredIds = getFilteredUsers().map(u => u.id);
    if (selectedUsers.length === filteredIds.length && filteredIds.length > 0) {
      setSelectedUsers([]);
    } else {
      setSelectedUsers(filteredIds);
    }
  };

  const toggleSelectUser = (id: string) => {
    setSelectedUsers(prev => 
      prev.includes(id) ? prev.filter(uid => uid !== id) : [...prev, id]
    );
  };
  
  const approvePendingUserWithPermanentId = async (u: UserProfile): Promise<{ ok: boolean; permanentStudentId?: string; error?: string }> => {
    try {
      const approveRes = await requestAtomicStudentApproval(u.id);
      if (!approveRes.success) {
        return { ok: false, error: approveRes.error || `Failed to approve ${u.fullName || u.email}.` };
      }

      const assignedPermanentId: string | undefined = approveRes.permanentStudentId || u.permanentStudentId || u.studentId;
      // Phase 10 Step 7 (NEW-05): Initial Admission & Baisakh studentFees are now seeded atomically
      // inside POST /api/students/approve on the trusted server.

      return { ok: true, permanentStudentId: assignedPermanentId };
    } catch (err: any) {
      return { ok: false, error: err?.message || `Failed to approve ${u.fullName || u.email}.` };
    }
  };

  const handleBulkApprove = async () => {
    if (!selectedUsers.length) return;
    try {
      const filteredSelected = usersList.filter(u => selectedUsers.includes(u.id) && u.status === 'pending');
      const failures: string[] = [];
      let approvedCount = 0;

      for (const u of filteredSelected) {
        const outcome = await approvePendingUserWithPermanentId(u);
        if (outcome.ok) {
          approvedCount++;
        } else {
          failures.push(outcome.error || `Failed for ${u.fullName || u.id}`);
        }
      }

      if (failures.length > 0) {
        setStatus({
          type: 'error',
          message: `Approved ${approvedCount}/${filteredSelected.length}. Errors: ${failures.join(' | ')}`
        });
      } else {
        setStatus({ type: 'success', message: `Approved ${approvedCount} user(s) with authoritative Permanent Ledger IDs.` });
      }
      setSelectedUsers([]);
      setBulkActionOpen(false);
    } catch (err: any) {
      setStatus({ type: 'error', message: err?.message || 'Failed to approve selected users.' });
    }
    setTimeout(() => setStatus({ type: null, message: '' }), 6000);
  };

  const handleBulkDelete = async () => {
    if (!selectedUsers.length) return;
    
    // Validate if secondary admin is trying to delete an admin, or trying to delete self
    const usersToDelete = usersList.filter(u => selectedUsers.includes(u.id));
    const isDeletingSelf = usersToDelete.some(u => u.id === auth.currentUser?.uid);
    if (isDeletingSelf) {
      setStatus({ type: 'error', message: 'You cannot delete your own account in bulk actions.' });
      setTimeout(() => setStatus({ type: null, message: '' }), 3000);
      return;
    }
    
    // Fail-closed admin check
    const authoritativeActor = await getAuthoritativeActor();
    if (authoritativeActor.actorRole !== 'admin') {
      setStatus({ type: 'error', message: 'Unauthorized: Only administrators can bulk delete users.' });
      return;
    }

    if (authoritativeActor.adminTier !== 'primary') {
      const isDeletingAdmin = usersToDelete.some(u => u.role === 'admin');
      if (isDeletingAdmin) {
        setStatus({ type: 'error', message: 'Secondary administrators cannot delete other administrators.' });
        setTimeout(() => setStatus({ type: null, message: '' }), 3000);
        return;
      }
    }

    if (!(await showAppConfirm(`Are you sure you want to delete ${selectedUsers.length} users?`))) return;
    try {
      // 1. Call backend to delete Firebase Authentication accounts in bulk first
      const idToken = await auth.currentUser?.getIdToken();
      let resData: any = {};
      let response: Response;
      try {
        response = await fetch('/api/users/delete-auth-bulk', {
          method: 'POST',
          headers: { 
            'Content-Type': 'application/json',
            ...(idToken ? { 'Authorization': `Bearer ${idToken}` } : {})
          },
          body: JSON.stringify({ uids: selectedUsers })
        });
        const responseText = await response.text();
        try {
          resData = JSON.parse(responseText);
        } catch {
          resData = { error: responseText.slice(0, 150) || `HTTP ${response.status} ${response.statusText}` };
        }
      } catch (authErr: any) {
        setStatus({ type: 'error', message: `Bulk authentication deletion failed: Service unreachable (${authErr.message || authErr}). Deletion aborted.` });
        return;
      }

      if (!response.ok || resData.error) {
        setStatus({ type: 'error', message: `Bulk auth deletion failed: ${resData.error || `HTTP ${response.status}`}. Deletion aborted.` });
        return;
      }

      // 2. Controlled soft-deletion / tombstone of Firestore profiles for all selected users
      await Promise.all(selectedUsers.map(async (id) => {
        const target = usersList.find(u => u.id === id);
        return setDoc(doc(db, 'users', id), {
          id,
          fullName: target?.fullName || 'Deleted User',
          email: target?.email || '',
          role: target?.role || '',
          class: target?.class || '',
          studentId: target?.studentId || '',
          status: 'DELETED',
          deleted: true,
          authDeleted: true,
          deletedAt: serverTimestamp(),
          deletedBy: authoritativeActor.actorUid,
          deletedByName: authoritativeActor.actorName,
          updatedAt: serverTimestamp()
        }, { merge: false });
      }));

      setStatus({ type: 'success', message: `All ${selectedUsers.length} users and their login accounts deleted successfully.` });
      setSelectedUsers([]);
      setBulkActionOpen(false);
    } catch(err: any) {
      console.error("Bulk delete failed:", err);
      setStatus({ type: 'error', message: `Failed to complete bulk delete operation: ${err.message || err}` });
    }
    setTimeout(() => setStatus({ type: null, message: '' }), 5000);
  };

  const handleBulkSetRole = async (role: 'admin' | 'teacher' | 'student') => {
    if (!selectedUsers.length) return;
    
    if (role === 'admin' && !isPrimaryAdmin) {
      setStatus({ type: 'error', message: 'Only Primary Administrators can assign admin roles.' });
      setTimeout(() => setStatus({ type: null, message: '' }), 3000);
      return;
    }

    try {
      await Promise.all(selectedUsers.map(async (id) => {
        if (role === 'admin') {
          await updateDoc(doc(db, 'users', id), { role, adminTier: 'secondary' });
          return;
        }
        await updateDoc(doc(db, 'users', id), { role, adminTier: null });
        if (role === 'student') {
          const target = usersList.find(u => u.id === id);
          if (!target?.permanentStudentId) {
            const idRes = await requestAssignPermanentStudentId(id);
            if (!idRes.success || !idRes.permanentStudentId) {
              throw new Error(idRes.error || `Failed to assign Permanent Student Ledger ID for ${target?.fullName || id}.`);
            }
          }
        }
      }));
      setStatus({ type: 'success', message: `Selected users role changed to ${role}.` });
      setSelectedUsers([]);
      setBulkActionOpen(false);
    } catch(err: any) {
      setStatus({ type: 'error', message: err?.message || 'Failed to update roles.' });
    }
    setTimeout(() => setStatus({ type: null, message: '' }), 3000);
  };

  const CLASS_ORDER = [
    'Play Group',
    'Nursery',
    'LKG',
    'UKG',
    '1',
    '2',
    '3',
    '4',
    '5',
    '6',
    '7',
    '8',
    '9',
    '10',
    'Passed Out'
  ];

  const handlePromoteStudent = async (userId: string, currentClass?: string) => {
    if (!currentClass) {
      setStatus({ type: 'error', message: 'Cannot promote: Student has no current class set.' });
      setTimeout(() => setStatus({ type: null, message: '' }), 3000);
      return;
    }
    
    const normalized = currentClass.trim();
    const idx = CLASS_ORDER.findIndex(c => c.toLowerCase() === normalized.toLowerCase());
    if (idx === -1) {
      setStatus({ type: 'error', message: `Unknown current class "${currentClass}"` });
      setTimeout(() => setStatus({ type: null, message: '' }), 3000);
      return;
    }

    if (idx === CLASS_ORDER.length - 1) {
      setStatus({ type: 'error', message: 'Student is already in the highest level (Passed Out).' });
      setTimeout(() => setStatus({ type: null, message: '' }), 3000);
      return;
    }

    const nextClass = CLASS_ORDER[idx + 1];
    const targetUser = usersList.find(u => u.id === userId);
    const currentBSYear = getCurrentBSAcademicYear(academicYear);
    const nextBSYear = currentBSYear + 1;
    const nextAcademicYearStr = `${nextBSYear}-${nextBSYear + 1} B.S.`;

    try {
      let authoritativeId = targetUser?.permanentStudentId || targetUser?.studentId;
      if (!authoritativeId) {
        const idRes = await requestAssignPermanentStudentId(userId);
        if (!idRes.success || !idRes.permanentStudentId) {
          throw new Error(idRes.error || 'Could not assign Permanent Student Ledger ID before promotion.');
        }
        authoritativeId = idRes.permanentStudentId;
      }

      await updateDoc(doc(db, 'users', userId), { 
        class: nextClass,
        classAssignedYear: nextAcademicYearStr 
      });

      // Record immutable academic enrollment record for the new academic year
      await recordStudentEnrollment({
        studentUid: userId,
        studentId: authoritativeId,
        emisNumber: targetUser?.emisNumber || targetUser?.studentEmis || '',
        bsYear: nextBSYear,
        className: nextClass,
        sectionName: targetUser?.section || 'A',
        rollNumber: targetUser?.rollNumber || targetUser?.rollNo || '',
        status: 'promoted'
      });

      setStatus({ type: 'success', message: `Promoted student to Class ${nextClass} successfully!` });
    } catch (err: any) {
      console.error(err);
      setStatus({ type: 'error', message: `Failed to promote student. ${err.message}` });
    }
    setTimeout(() => setStatus({ type: null, message: '' }), 3000);
  };

  const handleBulkPromote = async () => {
    if (!selectedUsers.length) return;
    
    const selectedStudentsList = usersList.filter(u => selectedUsers.includes(u.id) && u.role === 'student');
    
    if (selectedStudentsList.length === 0) {
      setStatus({ type: 'error', message: 'Bulk Promotion only applies to student accounts.' });
      setTimeout(() => setStatus({ type: null, message: '' }), 3000);
      return;
    }

    let promotedCount = 0;
    let failedCount = 0;
    const currentBSYear = getCurrentBSAcademicYear(academicYear);
    const nextBSYear = currentBSYear + 1;
    const nextAcademicYearStr = `${nextBSYear}-${nextBSYear + 1} B.S.`;

    try {
      await Promise.all(selectedStudentsList.map(async (std) => {
        const currentClass = getStudentCurrentClass(std, academicYear);
        if (!currentClass) {
          failedCount++;
          return;
        }
        const normalized = currentClass.trim();
        const idx = CLASS_ORDER.findIndex(c => c.toLowerCase() === normalized.toLowerCase());
        if (idx !== -1 && idx < CLASS_ORDER.length - 1) {
          const nextClass = CLASS_ORDER[idx + 1];
          let authoritativeId = std.permanentStudentId || std.studentId;
          if (!authoritativeId) {
            const idRes = await requestAssignPermanentStudentId(std.id);
            if (!idRes.success || !idRes.permanentStudentId) {
              failedCount++;
              return;
            }
            authoritativeId = idRes.permanentStudentId;
          }

          await updateDoc(doc(db, 'users', std.id), { 
            class: nextClass,
            classAssignedYear: nextAcademicYearStr 
          });

          await recordStudentEnrollment({
            studentUid: std.id,
            studentId: authoritativeId,
            emisNumber: std.emisNumber || std.studentEmis || '',
            bsYear: nextBSYear,
            className: nextClass,
            sectionName: std.section || 'A',
            rollNumber: std.rollNumber || std.rollNo || '',
            status: 'promoted'
          });

          promotedCount++;
        } else {
          failedCount++;
        }
      }));

      setStatus({ 
        type: 'success', 
        message: `Bulk promotion completed. Promoted: ${promotedCount} students. Skipped/Failed: ${failedCount}.` 
      });
      setSelectedUsers([]);
      setBulkActionOpen(false);
    } catch (err: any) {
      console.error(err);
      setStatus({ type: 'error', message: 'Some student promotions failed.' });
    }
    setTimeout(() => setStatus({ type: null, message: '' }), 3000);
  };

  const stats = {
    total: usersList.filter(u => u.status !== 'pending').length,
    teachers: usersList.filter(u => u.role === 'teacher' && u.status !== 'pending').length,
    admins: usersList.filter(u => u.role === 'admin' && u.status !== 'pending').length,
    students: usersList.filter(u => u.role === 'student' && u.status !== 'pending').length,
    pending: usersList.filter(u => u.status === 'pending').length,
  };

  const [showTempPassword, setShowTempPassword] = useState(false);
  const [newUser, setNewUser] = useState<any>({
    email: '',
    password: '',
    fullName: '',
    dob: '',
    dobBs: '',
    role: 'teacher',
    phone: '',
    class: '',
    studentId: '',
    rollNumber: '',
    guardianName: '',
    address: '',
    section: '',
    scholarshipStatus: 'Not Provided',
    scholarshipAmount: 0,
    assignedClasses: [] as string[],
    assignedSubjects: [] as string[],
    teachingAssignments: [] as TeachingAssignment[],
    mainSubject: '',
    primaryClassTeacher: '',
    qualification: '',
    designation: 'Teacher / Faculty',
    department: 'Academics',
    emisNumber: '',
    fatherName: '',
    motherName: '',
    caste: '',
    disability: '',
    gender: '',
    hasTransportation: 'No',
    transportRoute: '',
    transportFee: 0,
    hasComputer: 'No',
    computerFee: 0
  });
  const [isCreating, setIsCreating] = useState(false);
  const [copiedPassword, setCopiedPassword] = useState(false);

  // Teacher Assignment UI State for New Teacher
  const [newAssignClass, setNewAssignClass] = useState('1');
  const [newAssignSubject, setNewAssignSubject] = useState('Mathematics');
  const [newAssignSection, setNewAssignSection] = useState('All');
  const [newBulkSubject, setNewBulkSubject] = useState('Mathematics');
  const [newBulkClasses, setNewBulkClasses] = useState<string[]>([]);
  const [newShowBulk, setNewShowBulk] = useState(false);
  const [newCustomSubject, setNewCustomSubject] = useState('');
  const [customSubjectsList, setCustomSubjectsList] = useState<string[]>([]);

  // Teacher Assignment UI State for Edit Teacher
  const [editAssignClass, setEditAssignClass] = useState('1');
  const [editAssignSubject, setEditAssignSubject] = useState('Mathematics');
  const [editAssignSection, setEditAssignSection] = useState('All');
  const [editBulkSubject, setEditBulkSubject] = useState('Mathematics');
  const [editBulkClasses, setEditBulkClasses] = useState<string[]>([]);
  const [editShowBulk, setEditShowBulk] = useState(false);
  const [editCustomSubject, setEditCustomSubject] = useState('');

  // Helper to auto-generate a strong password satisfying all criteria
  const generateStrongPassword = () => {
    const uppers = "ABCDEFGHJKLMNPQRSTUVWXYZ";
    const lowers = "abcdefghijkmnopqrstuvwxyz";
    const numbers = "23456789";
    const specials = "@#$%&*!";
    const allChars = uppers + lowers + numbers + specials;

    // Guaranteed required character types (2 of each for entropy)
    const pwdChars = [
      uppers[Math.floor(Math.random() * uppers.length)],
      uppers[Math.floor(Math.random() * uppers.length)],
      lowers[Math.floor(Math.random() * lowers.length)],
      lowers[Math.floor(Math.random() * lowers.length)],
      numbers[Math.floor(Math.random() * numbers.length)],
      numbers[Math.floor(Math.random() * numbers.length)],
      specials[Math.floor(Math.random() * specials.length)],
      specials[Math.floor(Math.random() * specials.length)],
      allChars[Math.floor(Math.random() * allChars.length)],
      allChars[Math.floor(Math.random() * allChars.length)],
      allChars[Math.floor(Math.random() * allChars.length)],
      allChars[Math.floor(Math.random() * allChars.length)],
    ];

    // Shuffle characters using Fisher-Yates
    for (let i = pwdChars.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pwdChars[i], pwdChars[j]] = [pwdChars[j], pwdChars[i]];
    }

    return pwdChars.join('');
  };

  const handleAutoGeneratePassword = () => {
    const generated = generateStrongPassword();
    setNewUser(prev => ({ ...prev, password: generated }));
    setShowTempPassword(true);
  };

  const handleCopyPassword = async () => {
    if (!newUser.password) return;
    try {
      await navigator.clipboard.writeText(newUser.password);
      setCopiedPassword(true);
      setTimeout(() => setCopiedPassword(false), 2000);
    } catch (err) {
      console.error('Failed to copy password:', err);
    }
  };

  useEffect(() => {
    let unsub: any;
    try {
      unsub = onSnapshot(collection(db, 'custom_subjects'), (snap) => {
        const activeNames: string[] = [];
        snap.forEach(d => {
          const data = d.data();
          if (data.status === 'ACTIVE' && data.name) {
            activeNames.push(data.name.trim());
          }
        });
        setCustomSubjectsList(activeNames);
      }, (err) => {
        console.warn('UserApprovals: custom_subjects subscription warning:', err?.message);
      });
    } catch (e) {
      console.warn('Failed to listen to custom_subjects:', e);
    }
    return () => {
      if (unsub) unsub();
    };
  }, []);

  useEffect(() => {
    if (location.state && location.state.prefillAdmission) {
      const adm = location.state.prefillAdmission;
      let rawPhone = adm.contactNumber || '';
      rawPhone = rawPhone.replace(/^\+977\s?/, '').replace(/^\+977-/, '').trim();
      
      let mappedClass = adm.gradeAppliedFor || adm.grade || '';
      if (mappedClass.toLowerCase().startsWith('class ')) {
        mappedClass = mappedClass.substring(6).trim();
      }

      setNewUser({
        email: adm.email || '',
        password: '',
        fullName: adm.studentName || `${adm.studentFirstName || ''} ${adm.studentLastName || ''}`.trim(),
        dob: '',
        dobBs: adm.dateOfBirth || '',
        role: 'student' as const,
        phone: rawPhone,
        class: mappedClass,
        studentId: '',
        guardianName: adm.parentName || `${adm.parentFirstName || ''} ${adm.parentLastName || ''}`.trim(),
        address: adm.address || '',
        section: '',
        scholarshipStatus: adm.scholarshipStatus || 'Not Provided',
        scholarshipAmount: 0,
        assignedClasses: [],
        assignedSubjects: [] as string[],
        emisNumber: adm.emisNumber || '',
        fatherName: adm.fatherName || '',
        motherName: adm.motherName || '',
        caste: adm.caste || '',
        disability: adm.disability || '',
        gender: adm.gender || '',
        hasTransportation: 'No',
        transportRoute: '',
        transportFee: 0,
        hasComputer: 'No',
        computerFee: 0
      });
      setIsCreatingUser(true);
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [location, navigate]);

  const generateInitialFee = async (userId: string, _studentClass?: string, _scholarshipStatus?: string, _scholarshipAmount?: number) => {
    try {
      const currentUser = auth.currentUser;
      if (!currentUser) {
        console.warn('Skipping initial fee seed: no active authenticated admin session.');
        return;
      }
      const idToken = await currentUser.getIdToken();
      const response = await fetch('/api/fees/student-fees/levy', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({
          mode: 'initial_admission_seed',
          studentId: userId,
          academicYear: String(getCurrentBSAcademicYear(academicYear) || '2083'),
          idempotencyKey: `INIT_SEED_${userId}_${Date.now()}`
        })
      });
      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        console.error('Server initial fee seeding failed:', errData?.error || response.status);
      }
    } catch (e) {
      console.error('Failed to generate initial fee via server endpoint:', e);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUser.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newUser.email)) {
      setStatus({ type: 'error', message: 'A valid Email is mandatory.' });
      return;
    }

    if (!newUser.password || newUser.password.length < 8 || !/[A-Z]/.test(newUser.password) || !/[a-z]/.test(newUser.password) || !/[0-9]/.test(newUser.password) || !/[!@#$%^&*(),.?":{}|<>]/.test(newUser.password)) {
       setStatus({ type: 'error', message: 'Password must be at least 8 characters long, and contain an uppercase letter, lowercase letter, a number, and a special character (such as @, !, #, or $).' });
       return;
    }

    if (!newUser.fullName) {
      setStatus({ type: 'error', message: 'Full Legal Name is mandatory.' });
      return;
    }

    // Validate that names do not contain numbers
    if (/\d/.test(newUser.fullName)) {
      setStatus({ type: 'error', message: 'Full Legal Name cannot contain numbers.' });
      return;
    }
    if (newUser.role === 'student') {
      if (newUser.fatherName && /\d/.test(newUser.fatherName)) {
        setStatus({ type: 'error', message: "Father's Name cannot contain numbers." });
        return;
      }
      if (newUser.motherName && /\d/.test(newUser.motherName)) {
        setStatus({ type: 'error', message: "Mother's Name cannot contain numbers." });
        return;
      }
      if (newUser.guardianName && /\d/.test(newUser.guardianName)) {
        setStatus({ type: 'error', message: "Guardian Name cannot contain numbers." });
        return;
      }
    }

    const rawPhone = newUser.phone?.trim() || '';
    if (!rawPhone || rawPhone.length !== 10 || !/^9\d{9}$/.test(rawPhone)) {
      setStatus({ type: 'error', message: 'Phone number is mandatory and must be a valid 10-digit Nepali mobile number starting with 9 (e.g. 98********, 97********).' });
      return;
    }

    if (newUser.role === 'student') {
      if (!newUser.class) {
        setStatus({ type: 'error', message: 'Assigned Class is mandatory for students.' });
        return;
      }
      if (!newUser.address?.trim()) {
        setStatus({ type: 'error', message: 'Address is a permanent field and is mandatory for students.' });
        return;
      }
      if (!newUser.guardianName?.trim()) {
        setStatus({ type: 'error', message: "Guardian / Parent's Name is mandatory." });
        return;
      }
      const cleanEmis = (newUser.emisNumber || '').trim();
      if (!cleanEmis) {
        setStatus({ type: 'error', message: 'EMIS Number is mandatory for new student registration.' });
        return;
      }
      // Assert EMIS uniqueness at authoritative database layer
      try {
        await assertEmisIsUnique(cleanEmis);
      } catch (emisErr: any) {
        setStatus({ type: 'error', message: emisErr.message || 'Duplicate EMIS Number detected.' });
        return;
      }
    }

    setIsCreating(true);
    try {
      // Students receive their Permanent Student Ledger ID strictly from the server transaction in /api/users/create (FIX-03)
      let generatedTeacherId = '';
      let generatedAdminId = '';

      if (newUser.role === 'teacher') {
        generatedTeacherId = await generateNextTeacherId();
      } else if (newUser.role === 'admin') {
        generatedAdminId = await generateNextAdminId();
      }

      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) {
        throw new Error('Authentication session expired. Please log in again.');
      }

      const permanentId = newUser.role === 'student' ? undefined : (generatedTeacherId || generatedAdminId);
      const createPayload: Record<string, any> = {
        email: newUser.email.trim().toLowerCase(),
        password: newUser.password,
        fullName: newUser.fullName.trim(),
        role: newUser.role,
        adminTier: newUser.role === 'admin' ? 'secondary' : undefined,
        ...(permanentId ? { permanentId } : {}),
        dob: newUser.dob || undefined,
        dobBs: newUser.dobBs || undefined,
        phone: rawPhone ? `+977-${rawPhone}` : undefined,
        address: newUser.address || undefined,
        academicYear
      };

      if (newUser.role === 'student') {
        const cleanEmis = (newUser.emisNumber || '').trim();
        Object.assign(createPayload, {
          emisNumber: cleanEmis,
          class: newUser.class,
          section: newUser.section || 'A',
          rollNumber: newUser.rollNumber || '',
          linkedTeacherId: newUser.linkedTeacherId || '',
          guardianName: newUser.guardianName,
          fatherName: newUser.fatherName || '',
          motherName: newUser.motherName || '',
          caste: newUser.caste,
          disability: newUser.disability,
          gender: newUser.gender,
          hasTransportation: newUser.hasTransportation || 'No',
          transportRoute: newUser.transportRoute || '',
          transportFee: newUser.hasTransportation === 'Yes' ? Number(newUser.transportFee || 0) : 0,
          hasComputer: newUser.hasComputer || 'No',
          computerFee: newUser.hasComputer === 'Yes' ? Number(newUser.computerFee || 0) : 0,
          scholarshipStatus: newUser.scholarshipStatus,
          scholarshipAmount: newUser.scholarshipStatus === 'Provided' ? (Number(newUser.scholarshipAmount) || 0) : 0
        });
      } else if (newUser.role === 'teacher') {
        Object.assign(createPayload, {
          primaryClassTeacher: newUser.primaryClassTeacher || newUser.class || '',
          mainSubject: newUser.mainSubject || '',
          qualification: newUser.qualification || '',
          designation: newUser.designation || 'Teacher / Faculty',
          department: newUser.department || 'Academics',
          teachingAssignments: newUser.teachingAssignments || [],
          assignedClasses: deriveLegacyAssignedClasses(newUser.teachingAssignments || [], newUser.primaryClassTeacher || newUser.class),
          assignedSubjects: deriveLegacyAssignedSubjects(newUser.teachingAssignments || [], newUser.mainSubject)
        });
      }

      const createRes = await fetch('/api/users/create', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify(createPayload)
      });
      const createData = await createRes.json().catch(() => ({}));
      if (!createRes.ok || !createData.success || !createData.uid) {
        throw new Error(createData.error || 'Failed to create user account via trusted server.');
      }

      const docId = createData.uid;
      const authoritativePermanentId = createData.permanentId || permanentId;

      try {
        await updateDoc(doc(db, 'users', docId), {
          adminIssuedPassword: newUser.password,
          passwordIssuedAt: new Date().toISOString()
        });
      } catch (_) {}

      if (newUser.role === 'student') {
        await recordStudentEnrollment({
          studentUid: docId,
          studentId: authoritativePermanentId,
          emisNumber: (newUser.emisNumber || '').trim(),
          bsYear: getCurrentBSAcademicYear(academicYear),
          className: newUser.class,
          sectionName: newUser.section || 'A',
          rollNumber: newUser.rollNumber || '',
          status: 'active'
        });

        if (newUser.class) {
          await generateInitialFee(docId, newUser.class, newUser.scholarshipStatus, Number(newUser.scholarshipAmount) || 0);
        }
      }

      setStatus({ 
        type: 'success', 
        message: `${newUser.role.toUpperCase()} account created successfully with ID: ${authoritativePermanentId}. They can now log in.` 
      });
      setIsCreatingUser(false);
      setNewUser({ 
        email: '', password: '', fullName: '', dob: '', dobBs: '', role: 'teacher', 
        phone: '', class: '', studentId: '', rollNumber: '', guardianName: '', address: '', 
        section: '', scholarshipStatus: 'Not Provided', scholarshipAmount: 0, 
        assignedClasses: [], assignedSubjects: [], teachingAssignments: [], mainSubject: '',
        primaryClassTeacher: '', qualification: '', designation: 'Teacher / Faculty', department: 'Academics',
        emisNumber: '', fatherName: '', 
        motherName: '', caste: '', disability: '', gender: '', hasTransportation: 'No', 
        transportRoute: '', transportFee: 0, hasComputer: 'No', computerFee: 0 
      });
    } catch (error: any) {
      let errMsg = error.message || 'Failed to create user account.';
      if (error.code === 'auth/email-already-in-use' || String(error.message).includes('auth/email-already-in-use')) {
         errMsg = 'An account with this email address already exists. Please use a different email.';
         console.warn("Attempted to register an email that is already taken:", newUser.email);
      } else {
         console.error("User creation error:", error);
      }
      setStatus({ type: 'error', message: errMsg });
    } finally {
      setIsCreating(false);
    }
    setTimeout(() => setStatus({ type: null, message: '' }), 4000);
  };

  return (
    <div className="flex flex-col gap-6 w-full max-w-7xl mx-auto min-w-0">
      {/* Header & Stats */}
      <div className="flex flex-col xl:flex-row justify-between items-start xl:items-end gap-5 w-full min-w-0">
        <div className="min-w-0 max-w-2xl">
          <h1 className="text-2xl sm:text-3xl font-black text-primary flex items-center gap-2.5 flex-wrap">
            <Shield className="w-8 h-8 text-orange-500 shrink-0" />
            <span>Administrative User Management</span>
          </h1>
          <p className="text-gray-500 font-medium text-sm sm:text-base mt-1">Control system access, roles, and administrative privileges.</p>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2.5 sm:gap-3 w-full xl:w-auto shrink-0">
          <div className="bg-white px-3 py-2.5 sm:px-4 sm:py-3 rounded-2xl border border-gray-100 shadow-[0_2px_10px_-3px_rgba(6,81,237,0.1)] flex flex-col items-center justify-center cursor-pointer hover:shadow-md hover:-translate-y-0.5 transition-all min-h-[76px]" onClick={() => { setRoleFilter('all'); setClassFilter('all'); }}>
            <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-gray-50 flex items-center justify-center mb-1">
              <Users className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-gray-400" />
            </div>
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">Total</p>
            <p className="text-xl sm:text-2xl font-black text-gray-800 leading-none mt-1">{stats.total}</p>
          </div>
          <div className="bg-gradient-to-br from-red-50 to-orange-50 px-3 py-2.5 sm:px-4 sm:py-3 rounded-2xl border border-red-100/50 shadow-sm flex flex-col items-center justify-center cursor-pointer hover:shadow-md hover:-translate-y-0.5 transition-all min-h-[76px]" onClick={() => setRoleFilter('pending')}>
            <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-red-100 flex items-center justify-center mb-1">
              <UserCheck className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-red-500" />
            </div>
            <p className="text-[10px] font-bold text-red-500 uppercase tracking-widest">Pending</p>
            <p className="text-xl sm:text-2xl font-black text-red-600 leading-none mt-1">{stats.pending}</p>
          </div>
          <div className="bg-gradient-to-br from-blue-50 to-indigo-50 px-3 py-2.5 sm:px-4 sm:py-3 rounded-2xl border border-blue-100/50 shadow-sm flex flex-col items-center justify-center cursor-pointer hover:shadow-md hover:-translate-y-0.5 transition-all min-h-[76px]" onClick={() => setRoleFilter('teacher')}>
            <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-blue-100 flex items-center justify-center mb-1">
              <User className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-blue-500" />
            </div>
            <p className="text-[10px] font-bold text-blue-500 uppercase tracking-widest">Teachers</p>
            <p className="text-xl sm:text-2xl font-black text-blue-600 leading-none mt-1">{stats.teachers}</p>
          </div>
          <div className="bg-gradient-to-br from-orange-50 to-amber-50 px-3 py-2.5 sm:px-4 sm:py-3 rounded-2xl border border-orange-100/50 shadow-sm flex flex-col items-center justify-center cursor-pointer hover:shadow-md hover:-translate-y-0.5 transition-all min-h-[76px]" onClick={() => setRoleFilter('admin')}>
            <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-orange-100 flex items-center justify-center mb-1">
              <ShieldCheck className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-orange-500" />
            </div>
            <p className="text-[10px] font-bold text-orange-500 uppercase tracking-widest">Admins</p>
            <p className="text-xl sm:text-2xl font-black text-orange-600 leading-none mt-1">{stats.admins}</p>
          </div>
          <div className="bg-gradient-to-br from-emerald-50 to-teal-50 px-3 py-2.5 sm:px-4 sm:py-3 rounded-2xl border border-emerald-100/50 shadow-sm flex flex-col items-center justify-center cursor-pointer hover:shadow-md hover:-translate-y-0.5 transition-all col-span-2 sm:col-span-1 min-h-[76px]" onClick={() => { setRoleFilter('student'); setClassFilter('all'); }}>
            <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-emerald-100 flex items-center justify-center mb-1">
              <Users className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-emerald-600" />
            </div>
            <p className="text-[10px] font-bold text-emerald-600 uppercase tracking-widest">Students</p>
            <p className="text-xl sm:text-2xl font-black text-emerald-700 leading-none mt-1">{stats.students}</p>
          </div>
        </div>
      </div>

      {status.type && (
        <div className={`fixed top-8 left-1/2 -translate-x-1/2 z-[200] p-4 min-w-[300px] max-w-[90vw] rounded-xl flex items-center justify-between text-sm font-bold shadow-2xl animate-in slide-in-from-top duration-300 ${ status.type === 'success' ? 'bg-[#ecfdf5] text-[#065f46] border border-[#a7f3d0]' : 'bg-red-50 text-red-700 border border-red-200' }`}>
          <div className="flex items-center gap-2">
            {status.type === 'success' ? <CheckCircle2 className="w-5 h-5 shrink-0" /> : <AlertCircle className="w-5 h-5 flex-shrink-0" />}
            <span className="break-words">{status.message}</span>
          </div>
          <button type="button" onClick={() => setStatus({type: null, message: ''})} className="ml-4 p-1 hover:bg-black/5 rounded shrink-0"><X className="w-4 h-4"/></button>
        </div>
      )}

      {/* Main Container */}
      <section className="bg-white rounded-2xl sm:rounded-[2rem] shadow-[0_8px_30px_rgb(0,0,0,0.04)] border border-gray-100/80 overflow-hidden w-full min-w-0">
        {/* Filters Bar */}
        <div className="p-4 sm:p-5 text-primary border-b border-gray-100 flex flex-col lg:flex-row gap-3.5 justify-between items-stretch lg:items-center bg-gray-50/50 w-full min-w-0">
          <div className="relative w-full lg:w-96 min-w-0">
            <Search className="w-4 h-4 text-gray-400 absolute left-4 top-1/2 -translate-y-1/2" />
            <input 
              type="text" 
              placeholder="Search by name, email, ID or phone..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-11 pr-4 py-2.5 sm:py-3 bg-white border border-gray-200/80 rounded-xl sm:rounded-2xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/20 shadow-sm text-gray-700 font-medium placeholder:text-gray-400"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto relative z-10">
            {selectedUsers.length > 0 && (
              <div className="relative">
                <button 
                  onClick={() => setBulkActionOpen(!bulkActionOpen)}
                  className="flex items-center gap-2 bg-indigo-50 border border-indigo-200 text-indigo-700 px-3.5 py-2.5 rounded-xl font-bold text-xs sm:text-sm hover:bg-indigo-100 transition-all shadow-sm h-full"
                >
                  <span>Bulk Actions ({selectedUsers.length})</span>
                  <ChevronDown className="w-4 h-4" />
                </button>
                {bulkActionOpen && (
                  <div className="absolute right-0 sm:left-0 sm:right-auto mt-2 w-48 bg-white rounded-xl shadow-2xl border border-gray-100 overflow-hidden z-30">
                    <button onClick={handleBulkApprove} className="w-full text-left px-4 py-3 text-sm font-bold text-gray-700 hover:bg-gray-50 flex items-center gap-2">
                       <CheckCircle2 className="w-4 h-4 text-green-500"/> Approve Selected
                    </button>
                    <div className="bg-gray-50 px-4 text-[10px] font-black uppercase text-gray-400 py-2 border-y border-gray-100">Change Role To</div>
                    <button onClick={() => handleBulkSetRole('admin')} className="w-full text-left px-4 py-2 text-sm font-bold text-orange-600 hover:bg-orange-50 border-b border-gray-50">Admin</button>
                    <button onClick={() => handleBulkSetRole('teacher')} className="w-full text-left px-4 py-2 text-sm font-bold text-blue-600 hover:bg-blue-50 border-b border-gray-50">Teacher</button>
                    <button onClick={() => handleBulkSetRole('student')} className="w-full text-left px-4 py-2 text-sm font-bold text-emerald-600 hover:bg-emerald-50">Student</button>
                    <div className="w-full h-px bg-gray-100"></div>
                    <div className="bg-gray-50 px-4 text-[10px] font-black uppercase text-gray-400 py-2 border-y border-gray-100">Academic</div>
                    <button onClick={async () => { if (await showAppConfirm("Are you sure you want to promote all selected students?")) handleBulkPromote(); }} className="w-full text-left px-4 py-3 text-sm font-bold text-teal-600 hover:bg-teal-50 flex items-center gap-2 border-b border-gray-100">
                       <BadgeCheck className="w-4 h-4 text-teal-500" /> Promote Selected
                    </button>
                    <button onClick={handleBulkDelete} className="w-full text-left px-4 py-3 text-sm font-bold text-red-600 hover:bg-red-50 flex items-center gap-2">
                       <Trash2 className="w-4 h-4" /> Delete Selected
                    </button>
                  </div>
                )}
              </div>
            )}
            <button 
              onClick={() => {
                setNewUser((prev: any) => ({ ...prev, password: generateStrongSystemPassword(10) }));
                setShowTempPassword(true);
                setIsCreatingUser(true);
              }}
              className="flex items-center gap-2 bg-primary text-white px-4 sm:px-5 py-2.5 sm:py-3 rounded-xl sm:rounded-2xl font-bold text-xs sm:text-sm hover:bg-primary-dark transition-all shadow-md shadow-primary/20 hover:shadow-lg hover:-translate-y-0.5 active:translate-y-0 disabled:opacity-50 cursor-pointer"
            >
              <UserPlus className="w-4 h-4" />
              <span>Add New User</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSharedFamilyPassword(generateStrongSystemPassword(10));
                setSelectedSiblingUids([]);
                setPrimarySiblingUid('');
                setSiblingSearchQuery('');
                setIsMergeSiblingsOpen(true);
              }}
              className="flex items-center gap-2 bg-blue-600 text-white px-4 sm:px-5 py-2.5 sm:py-3 rounded-xl sm:rounded-2xl font-bold text-xs sm:text-sm hover:bg-blue-700 transition-all shadow-md shadow-blue-600/20 hover:shadow-lg hover:-translate-y-0.5 active:translate-y-0 cursor-pointer"
              title="Merge 2 or more sibling student accounts who share the same Parent Name and Parent Email"
            >
              <Layers className="w-4 h-4" />
              <span>Merge Sibling Accounts</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setCredRoleFilter(roleFilter === 'pending' ? 'all' : roleFilter);
                setCredClassFilter(classFilter);
                setCredSearchQuery('');
                setIsCredentialsSheetOpen(true);
              }}
              className="flex items-center gap-2 bg-emerald-600 text-white px-4 sm:px-5 py-2.5 sm:py-3 rounded-xl sm:rounded-2xl font-bold text-xs sm:text-sm hover:bg-emerald-700 transition-all shadow-md shadow-emerald-600/20 hover:shadow-lg hover:-translate-y-0.5 active:translate-y-0 cursor-pointer"
              title="View, Export (CSV/Excel), or Print the Master User Login Credentials List (Permanent User IDs & Passwords)"
            >
              <KeyRound className="w-4 h-4" />
              <span>Credentials List (ID & Passwords)</span>
            </button>
            {roleFilter !== 'all' && (
              <button
                type="button"
                onClick={() => {
                  setRoleFilter('all');
                  setClassFilter('all');
                }}
                className="flex items-center gap-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 px-3.5 py-2.5 sm:py-3 rounded-xl sm:rounded-2xl font-bold text-xs sm:text-sm transition-colors cursor-pointer"
                title="Return to All Users view"
              >
                <span>← All Users</span>
              </button>
            )}
            <div className="flex items-center gap-2 bg-white px-3.5 py-2.5 sm:py-3 border border-gray-200/80 shadow-sm rounded-xl sm:rounded-2xl focus-within:ring-2 focus-within:ring-blue-500/20">
              <Filter className="w-4 h-4 text-gray-400 shrink-0" />
              <select 
                value={roleFilter}
                onChange={(e) => {
                  setRoleFilter(e.target.value);
                  if (e.target.value !== 'student') setClassFilter('all');
                }}
                className="text-xs sm:text-sm font-bold text-gray-700 focus:outline-none bg-transparent appearance-none pr-3 cursor-pointer"
              >
                <option value="all">All Roles</option>
                <option value="pending">Pending Approvals</option>
                <option value="admin">Administrators</option>
                <option value="teacher">Teachers</option>
                <option value="student">Students</option>
              </select>
            </div>
            {roleFilter === 'student' && (
              <div className="flex items-center gap-2 bg-white px-3.5 py-2.5 sm:py-3 border border-emerald-200 shadow-sm rounded-xl sm:rounded-2xl focus-within:ring-2 focus-within:ring-emerald-500/20 animate-in fade-in slide-in-from-right-4">
                <select 
                  value={classFilter}
                  onChange={(e) => setClassFilter(e.target.value)}
                  className="text-xs sm:text-sm font-bold text-emerald-700 focus:outline-none bg-transparent appearance-none pr-3 cursor-pointer"
                >
                  <option value="all">All Classes</option>
                  {['Play Group', 'Nursery', 'LKG', 'UKG', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'].map(cls => {
                    const count = usersList.filter(u => u.role === 'student' && u.class === cls && u.status !== 'pending').length;
                    return (
                      <option key={cls} value={cls}>Class {cls} ({count})</option>
                    );
                  })}
                </select>
              </div>
            )}
          </div>
        </div>

        {/* Student & Class Statistics Banner */}
        {roleFilter === 'student' && (
          <div className="mx-6 my-4 bg-emerald-50/60 rounded-2xl p-4 border border-emerald-100/80 animate-in fade-in duration-200">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-3">
              <div>
                <h3 className="text-xs font-black text-emerald-950 uppercase tracking-widest flex items-center gap-1.5">
                  <Users className="w-4 h-4 text-emerald-600" />
                  Class-wise Student Enrollment
                </h3>
                <p className="text-[10px] font-bold text-emerald-700/90 uppercase tracking-wider mt-0.5">
                  Total Students in School: <span className="font-black text-emerald-950">{stats.students}</span>
                </p>
              </div>
              <div>
                <span className="bg-emerald-600 text-white font-black text-[10px] uppercase tracking-wider px-3 py-1 rounded-xl shadow-sm">
                  {classFilter === 'all' 
                    ? `Showing: All Classes (${stats.students} students)` 
                    : `Showing: Class ${classFilter} (${usersList.filter(u => u.role === 'student' && u.class === classFilter && u.status !== 'pending').length} students)`}
                </span>
              </div>
            </div>
            
            {/* Interactive Grid */}
            <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-8 gap-1.5">
              {['Play Group', 'Nursery', 'LKG', 'UKG', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'].map(cls => {
                const count = usersList.filter(u => u.role === 'student' && u.class === cls && u.status !== 'pending').length;
                const isSelected = classFilter === cls;
                return (
                  <button
                    type="button"
                    key={cls}
                    onClick={() => setClassFilter(cls)}
                    className={`flex flex-col items-center justify-center py-1.5 px-2 rounded-xl border text-center transition-all cursor-pointer ${
                      isSelected 
                        ? 'bg-emerald-600 border-emerald-600 text-white shadow-md shadow-emerald-100' 
                        : 'bg-white hover:bg-emerald-50 border-slate-200/65 text-slate-800'
                    }`}
                  >
                    <span className="text-[9px] font-bold uppercase tracking-wider block opacity-75">Class {cls}</span>
                    <span className={`text-sm font-black ${isSelected ? 'text-white' : 'text-slate-900'}`}>{count}</span>
                  </button>
                );
              })}
              
              <button
                type="button"
                onClick={() => setClassFilter('all')}
                className={`col-span-3 sm:col-span-2 md:col-span-2 flex flex-col items-center justify-center py-1.5 px-2 rounded-xl border text-center transition-all cursor-pointer ${
                  classFilter === 'all'
                    ? 'bg-emerald-600 border-emerald-600 text-white shadow-md shadow-emerald-100'
                    : 'bg-white hover:bg-emerald-50 border-slate-200/65 text-slate-800'
                }`}
              >
                <span className="text-[9px] font-bold uppercase tracking-wider block opacity-75">All Classes</span>
                <span className="text-sm font-black">{stats.students}</span>
              </button>
            </div>
          </div>
        )}

        {/* Table / Cards Area */}
        <div className="w-full min-w-0">
          {isUsersLoading ? (
            <div className="w-full p-6">
               <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
                 <div className="border-b border-gray-100 bg-gray-50 px-6 py-4 flex gap-4">
                    <div className="w-1/4 h-4 bg-gray-200 rounded animate-pulse"></div>
                    <div className="w-1/4 h-4 bg-gray-200 rounded animate-pulse"></div>
                    <div className="w-1/4 h-4 bg-gray-200 rounded animate-pulse"></div>
                 </div>
                 <div className="divide-y divide-gray-100">
                    {[1, 2, 3, 4, 5].map((i) => (
                      <div key={i} className="px-6 py-4 flex gap-4 items-center animate-pulse">
                         <div className="w-10 h-10 rounded-full bg-gray-200"></div>
                         <div className="flex-1 space-y-2">
                           <div className="w-1/3 h-4 bg-gray-200 rounded"></div>
                           <div className="w-1/4 h-3 bg-gray-100 rounded"></div>
                         </div>
                         <div className="w-24 h-6 bg-gray-200 rounded-full"></div>
                         <div className="w-20 h-8 bg-gray-200 rounded-lg"></div>
                      </div>
                    ))}
                 </div>
               </div>
            </div>
          ) : (
            <>
              {/* Mobile View: Clean Card Layout (<sm) */}
              <div className="block sm:hidden divide-y divide-gray-100 w-full">
                {getFilteredUsers().length === 0 ? (
                  <div className="p-8 text-center text-gray-400">
                    <Users className="w-10 h-10 mx-auto mb-2 opacity-20" />
                    <p className="font-bold text-sm">No users found matching your filters</p>
                  </div>
                ) : (
                  getFilteredUsers().map(user => (
                    <div key={user.id} className={`p-4 space-y-3 transition-colors ${selectedUsers.includes(user.id) ? 'bg-indigo-50/25' : 'bg-white'}`}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <input 
                            type="checkbox" 
                            className="w-4 h-4 text-blue-600 rounded border-gray-300 focus:ring-blue-500 cursor-pointer mt-0.5 shrink-0"
                            checked={selectedUsers.includes(user.id)}
                            onChange={() => toggleSelectUser(user.id)}
                          />
                          <div className={`w-9 h-9 rounded-full flex items-center justify-center font-bold text-white text-sm shadow-sm shrink-0 ${ user.role === 'admin' ? 'bg-orange-500' : user.role === 'teacher' ? 'bg-blue-500' : 'bg-emerald-500' }`}>
                            {user.fullName ? user.fullName.charAt(0) : user.email?.charAt(0).toUpperCase()}
                          </div>
                          <div className="min-w-0">
                            <p className="font-bold text-gray-800 text-sm truncate flex items-center gap-1">
                              {user.fullName || 'New User'}
                              {user.role === 'admin' && <ShieldCheck className="w-3.5 h-3.5 text-orange-500 shrink-0" />}
                            </p>
                            <p className="text-xs text-gray-400 truncate flex items-center gap-1"><Mail className="w-3 h-3 shrink-0" /> {user.email}</p>
                          </div>
                        </div>
                        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[9px] font-black uppercase tracking-wider shrink-0 border ${ user.status === 'pending' ? 'bg-red-50 text-red-700 border-red-200' : user.role === 'admin' ? 'bg-orange-50 text-orange-700 border-orange-200' : user.role === 'teacher' ? 'bg-blue-50 text-blue-700 border-blue-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200' }`}>
                          {user.status === 'pending' ? 'PENDING' : user.role}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between text-xs text-gray-600 gap-2 bg-gray-50/80 p-2.5 rounded-xl">
                        <div>
                          <span className="text-gray-400 font-medium">
                            {user.role === 'student' ? 'Student ID' : user.role === 'admin' ? 'Admin ID' : 'Teacher ID'}:
                          </span>{' '}
                          <span className="text-blue-600 font-mono font-bold uppercase">
                            {user.role === 'student' 
                              ? (user.permanentStudentId || user.studentId || 'N/A')
                              : user.role === 'admin'
                              ? (user.permanentAdminId || user.adminId || user.staffId || 'N/A')
                              : (user.permanentTeacherId || user.teacherId || user.staffId || 'N/A')}
                          </span>
                          {user.role === 'student' && (user.emisNumber || user.studentEmis) && (
                            <span className="ml-2 text-[11px] text-gray-500 font-mono">
                              (EMIS: {user.emisNumber || user.studentEmis})
                            </span>
                          )}
                          {user.role === 'admin' && (
                            <span className="ml-2 text-[10px] font-black text-orange-600 uppercase">
                              [{isUserPrimaryAdmin(user) ? '1° Admin' : '2° Admin'}]
                            </span>
                          )}
                        </div>
                        {user.phone && (
                          <div className="flex items-center gap-1 text-gray-500">
                            <Smartphone className="w-3 h-3" /> {user.phone}
                          </div>
                        )}
                        {user.class && (
                          <div className="text-emerald-700 font-bold">
                            Class {user.role === 'teacher' ? `${user.class} (Teacher)` : getStudentCurrentClass(user, academicYear)}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
                        <button 
                          onClick={() => {
                            if (user.role === 'student') {
                              navigate(`/student-profile/${encodeURIComponent(user.id)}`);
                            } else {
                              setViewingUser(user);
                            }
                          }}
                          className="p-1.5 bg-gray-100 hover:bg-emerald-100 text-gray-600 hover:text-emerald-700 rounded-lg transition-all text-xs font-bold flex items-center gap-1 px-2.5 cursor-pointer"
                          title="View Profile"
                        >
                          <Eye className="w-3.5 h-3.5" /> View
                        </button>
                        <button 
                          onClick={() => {
                            setEditingUser(user);
                            setAdminNewPassword(user.adminIssuedPassword || generateStrongSystemPassword(10));
                            setCopiedResetPassword(false);
                          }}
                          className="p-1.5 bg-gray-100 hover:bg-blue-100 text-gray-600 hover:text-blue-700 rounded-lg transition-all text-xs font-bold flex items-center gap-1 px-2.5 cursor-pointer"
                          title="Edit Profile & Login Password"
                        >
                          <Edit3 className="w-3.5 h-3.5" /> Edit
                        </button>
                        {user.role === 'student' && user.status === 'active' && (
                          <button 
                            onClick={async () => {
                              const activeClass = getStudentCurrentClass(user, academicYear);
                              if (await showAppConfirm(`Are you sure you want to promote ${user.fullName || 'this student'} to the next class?`)) {
                                handlePromoteStudent(user.id, activeClass);
                              }
                            }}
                            className="p-1.5 bg-emerald-50 hover:bg-emerald-500 text-emerald-600 hover:text-white rounded-lg transition-all text-xs font-bold flex items-center gap-1 px-2.5 shadow-sm"
                          >
                            <BadgeCheck className="w-3.5 h-3.5" /> Promote
                          </button>
                        )}
                        {user.status === 'pending' ? (
                          <button
                            onClick={async () => {
                              const outcome = await approvePendingUserWithPermanentId(user);
                              if (outcome.ok) {
                                setStatus({
                                  type: 'success',
                                  message: user.role === 'student' && outcome.permanentStudentId
                                    ? `Student approved with Permanent Ledger ID: ${outcome.permanentStudentId}`
                                    : 'User approved securely.'
                                });
                              } else {
                                setStatus({ type: 'error', message: outcome.error || 'Failed to approve.' });
                              }
                              setTimeout(() => setStatus({ type: null, message: '' }), 6000);
                            }}
                            className="px-3 py-1.5 bg-green-600 text-white font-bold text-xs rounded-lg hover:bg-green-700 transition-colors shadow-sm"
                          >
                            Approve
                          </button>
                        ) : user.role === 'student' && !user.permanentStudentId ? (
                          <button
                            onClick={async () => {
                              try {
                                const res = await requestAssignPermanentStudentId(user.id);
                                if (!res.success || !res.permanentStudentId) {
                                  throw new Error(res.error || 'Failed to assign Permanent Student Ledger ID.');
                                }
                                setStatus({ type: 'success', message: `Assigned Permanent Ledger ID: ${res.permanentStudentId}` });
                              } catch (err: any) {
                                setStatus({ type: 'error', message: err?.message || 'Retry failed. Please try again.' });
                              }
                              setTimeout(() => setStatus({ type: null, message: '' }), 6000);
                            }}
                            className="px-2.5 py-1.5 bg-amber-500 text-white font-bold text-xs rounded-lg hover:bg-amber-600 transition-colors shadow-sm"
                          >
                            Assign ID
                          </button>
                        ) : null}
                        { (user.role !== 'admin' || (isPrimaryAdmin && user.id !== auth.currentUser?.uid)) && (
                          <button 
                            onClick={() => setUserToDelete({ id: user.id, name: user.fullName || user.email || '', role: user.role, adminTier: user.adminTier })}
                            className="p-1.5 bg-red-50 hover:bg-red-500 text-red-500 hover:text-white rounded-lg transition-all shadow-sm"
                            title={user.role === 'student' ? "Delete Student Account" : "Delete Account"}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>

              {/* Desktop / Tablet View: Table (hidden <sm, block sm+) */}
              <div className="hidden sm:block overflow-x-auto custom-scrollbar w-full">
                <table className="w-full text-left whitespace-nowrap min-w-[680px]">
                  <thead>
                  <tr className="text-primary text-[11px] font-black text-gray-400 uppercase tracking-widest border-b border-gray-100 bg-gray-50/30">
                    <th className="p-4 px-6 w-12 text-center">
                      <input 
                        type="checkbox" 
                        className="w-4 h-4 text-blue-600 rounded border-gray-300 focus:ring-blue-500 cursor-pointer"
                        checked={selectedUsers.length > 0 && selectedUsers.length === getFilteredUsers().length}
                        onChange={toggleSelectAll}
                      />
                    </th>
                    <th className="p-4 px-6 uppercase tracking-wider">User Information</th>
                    <th className="p-4 px-6 uppercase tracking-wider">Contact & ID</th>
                    <th className="p-4 px-6 uppercase tracking-wider">System Role</th>
                    <th className="p-4 px-6 text-right uppercase tracking-wider">Management</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {getFilteredUsers().length === 0 ? (
                    <tr>
                      <td colSpan={5} className="p-20 text-center text-gray-400">
                         <Users className="w-12 h-12 mx-auto mb-4 opacity-10" />
                         <p className="font-bold">No users found matching your filters</p>
                      </td>
                    </tr>
                  ) : getFilteredUsers().map(user => (
                    <tr key={user.id} className={`hover:bg-blue-50/30 transition-colors group ${selectedUsers.includes(user.id) ? 'bg-indigo-50/20' : ''}`}>
                      <td className="p-4 px-6 w-12 text-center">
                         <input 
                           type="checkbox" 
                           className="w-4 h-4 text-blue-600 rounded border-gray-300 focus:ring-blue-500 cursor-pointer"
                           checked={selectedUsers.includes(user.id)}
                           onChange={() => toggleSelectUser(user.id)}
                         />
                      </td>
                      <td className="p-4 px-6">
                        <div className="flex items-center gap-3">
                          <div className={`w-10 h-10 rounded-full flex items-center justify-center font-bold text-white shadow-sm shrink-0 ${ user.role === 'admin' ? 'bg-orange-500' : user.role === 'teacher' ? 'bg-blue-500' : 'bg-emerald-500' }`}>
                            {user.fullName ? user.fullName.charAt(0) : user.email?.charAt(0).toUpperCase()}
                          </div>
                          <div>
                            <p className="font-bold text-gray-800 text-[0.9rem] flex items-center gap-1">
                              {user.fullName || 'New User'}
                              {user.role === 'admin' && <ShieldCheck className="w-3 h-3 text-orange-500" />}
                            </p>
                            <p className="text-xs text-gray-400 flex items-center gap-1"><Mail className="w-3 h-3" /> {user.email}</p>
                          </div>
                        </div>
                      </td>
                      <td className="p-4 px-6">
                        <div className="text-xs space-y-1">
                          <p className="font-bold text-gray-600 flex items-center gap-1"><Smartphone className="w-3 h-3 text-gray-400" /> {user.phone || '--'}</p>
                          <p className="text-gray-400">
                            {user.role === 'student' ? 'Student ID' : user.role === 'admin' ? 'Admin ID' : 'Teacher ID'}:{' '}
                            <span className="text-blue-600 font-mono font-bold uppercase">
                              {user.role === 'student' 
                                ? (user.permanentStudentId || user.studentId || 'N/A')
                                : user.role === 'admin'
                                ? (user.permanentAdminId || user.adminId || user.staffId || 'N/A')
                                : (user.permanentTeacherId || user.teacherId || user.staffId || 'N/A')}
                            </span>
                          </p>
                          {user.role === 'student' && (user.emisNumber || user.studentEmis) && (
                            <p className="text-[11px] text-gray-500 font-mono">
                              EMIS: <span className="font-bold text-gray-700">{user.emisNumber || user.studentEmis}</span>
                            </p>
                          )}
                          {user.role === 'admin' && (
                            <p className="text-[10px] font-black uppercase text-orange-600">
                              {isUserPrimaryAdmin(user) ? '1° Primary Admin' : '2° Secondary Admin'}
                            </p>
                          )}
                          {user.role === 'student' && user.familyId && (
                            <p className="text-[10px] font-black uppercase text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-md w-fit">
                              Merged Sibling Account ({user.familyId})
                            </p>
                          )}
                        </div>
                      </td>
                      <td className="p-4 px-6">
                        <div className="flex flex-col gap-1">
                          <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wider w-fit border ${ user.status === 'pending' ? 'bg-red-50 text-red-700 border-red-200' : user.role === 'admin' ? 'bg-orange-50 text-orange-700 border-orange-200' : user.role === 'teacher' ? 'bg-blue-50 text-blue-700 border-blue-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200' }`}>
                            {user.status === 'pending' ? 'PENDING APPROVAL' : user.role}
                          </span>
                          {user.class && (
                            <span className="text-[10px] text-gray-400 font-bold ml-1">
                              {user.role === 'teacher' 
                                ? `Class ${user.class} (Class Teacher)` 
                                : `Class ${getStudentCurrentClass(user, academicYear)}`}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="p-4 px-6 text-right">
                         <div className="flex justify-end items-center gap-1.5 opacity-100 transition-opacity">
                            <button 
                              onClick={() => {
                                if (user.role === 'student') {
                                  navigate(`/student-profile/${encodeURIComponent(user.id)}`);
                                } else {
                                  setViewingUser(user);
                                }
                              }}
                              className="p-1.5 bg-gray-100 hover:bg-emerald-100 text-gray-500 hover:text-emerald-700 rounded-lg transition-all cursor-pointer"
                              title="View Profile"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            
                            <button 
                              onClick={() => {
                                setEditingUser(user);
                                setAdminNewPassword(user.adminIssuedPassword || generateStrongSystemPassword(10));
                                setCopiedResetPassword(false);
                              }}
                              className="p-1.5 bg-gray-100 hover:bg-blue-100 text-gray-500 hover:text-blue-700 rounded-lg transition-all cursor-pointer"
                              title="Edit Profile & Login Password"
                            >
                              <Edit3 className="w-4 h-4" />
                            </button>
                            
                            {user.role === 'student' && user.status === 'active' && (
                              <button 
                                onClick={async () => {
                                  const activeClass = getStudentCurrentClass(user, academicYear);
                                  if (await showAppConfirm(`Are you sure you want to promote ${user.fullName || 'this student'} to the next class?`)) {
                                    handlePromoteStudent(user.id, activeClass);
                                  }
                                }}
                                className="p-1.5 bg-emerald-50 hover:bg-emerald-500 text-emerald-600 hover:text-white rounded-lg transition-all ml-1 shadow-sm flex items-center gap-1 text-[10px] font-black uppercase tracking-wider"
                                title={`Promote to Next Class (Current: ${getStudentCurrentClass(user, academicYear)})`}
                              >
                                <BadgeCheck className="w-3.5 h-3.5 text-emerald-500" /> Promote
                              </button>
                            )}
                            
                            <div className="w-px h-4 bg-gray-200 mx-1"></div>
                            
                            {user.status === 'pending' ? (
                              <button
                                onClick={async () => {
                                  const outcome = await approvePendingUserWithPermanentId(user);
                                  if (outcome.ok) {
                                    setStatus({
                                      type: 'success',
                                      message: user.role === 'student' && outcome.permanentStudentId
                                        ? `Student approved with Permanent Ledger ID: ${outcome.permanentStudentId}`
                                        : 'User approved securely.'
                                    });
                                  } else {
                                    setStatus({ type: 'error', message: outcome.error || 'Failed to approve.' });
                                  }
                                  setTimeout(() => setStatus({ type: null, message: '' }), 6000);
                                }}
                                className="px-3 py-1 bg-green-500 text-white font-bold text-xs rounded-lg hover:bg-green-600 transition-colors"
                              >
                                Approve
                              </button>
                            ) : user.role === 'student' && !user.permanentStudentId ? (
                              <button
                                onClick={async () => {
                                  try {
                                    const res = await requestAssignPermanentStudentId(user.id);
                                    if (!res.success || !res.permanentStudentId) {
                                      throw new Error(res.error || 'Failed to assign Permanent Student Ledger ID.');
                                    }
                                    setStatus({ type: 'success', message: `Assigned Permanent Ledger ID: ${res.permanentStudentId}` });
                                  } catch (err: any) {
                                    setStatus({ type: 'error', message: err?.message || 'Retry failed. Please try again.' });
                                  }
                                  setTimeout(() => setStatus({ type: null, message: '' }), 6000);
                                }}
                                className="px-2.5 py-1 bg-amber-500 text-white font-bold text-xs rounded-lg hover:bg-amber-600 transition-colors"
                                title="Retry server-authoritative Permanent Student Ledger ID assignment"
                              >
                                Assign ID
                              </button>
                            ) : user.role === 'admin' ? (
                               <div className="flex gap-1 items-center">
                                {isPrimaryAdmin && user.id !== auth.currentUser?.uid && String(user.email || '').trim().toLowerCase() !== 'rahulsah4534@gmail.com' ? (
                                   <select 
                                     value={isUserPrimaryAdmin(user) ? 'primary' : 'secondary'}
                                     onChange={(e) => setAdminTier(user.id, e.target.value as 'primary' | 'secondary')}
                                     className="px-2 py-1 bg-orange-50 text-orange-700 font-bold text-[10px] uppercase rounded-lg border border-orange-200 outline-none cursor-pointer"
                                   >
                                     <option value="primary">1° Admin</option>
                                     <option value="secondary">2° Admin</option>
                                   </select>
                                ) : (
                                   <div className="px-3 py-1 bg-orange-50 text-orange-600 font-bold text-[10px] uppercase tracking-wider rounded-lg border border-orange-100">
                                     {isUserPrimaryAdmin(user) ? '1° Admin' : '2° Admin'}
                                   </div>
                                )}
                              </div>
                            ) : null}

                            { (user.role !== 'admin' || (isPrimaryAdmin && user.id !== auth.currentUser?.uid)) && (
                              <button 
                                onClick={() => setUserToDelete({ id: user.id, name: user.fullName || user.email || '', role: user.role, adminTier: user.adminTier })}
                                className="p-1.5 bg-red-50 hover:bg-red-500 text-red-500 hover:text-white rounded-lg transition-all ml-1 shadow-sm"
                                title={user.role === 'student' ? "Delete Student Account" : "Delete Account"}
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                         </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </>
          )}
        </div>
      </section>

      {/* View User Modal (Only for Teachers and Administrators; Students open dedicated full page) */}
      {viewingUser && (viewingUser.role as string) !== 'student' && createPortal(
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-xl max-h-[90vh] overflow-hidden flex flex-col animate-in zoom-in-95 duration-200">
            <div className={`p-6 relative text-white ${
              viewingUser.role === 'admin' 
                ? 'bg-gradient-to-r from-orange-600 to-amber-600' 
                : viewingUser.role === 'teacher' 
                ? 'bg-gradient-to-r from-blue-700 to-indigo-700' 
                : 'bg-gradient-to-r from-emerald-600 to-teal-600'
            }`}>
              <h2 className="text-xl font-black flex items-center gap-2">
                <User className="w-6 h-6" /> {viewingUser.role === 'student' ? 'Student Profile' : viewingUser.role === 'teacher' ? 'Teacher Profile' : 'Admin Profile'}
              </h2>
              <p className="text-white/80 text-xs font-medium mt-1">Detailed institutional identity record</p>
              <button 
                onClick={() => setViewingUser(null)} 
                className="absolute top-6 right-6 p-2 bg-white/10 hover:bg-white/20 rounded-full transition-colors cursor-pointer"
              >
                <X className="w-5 h-5"/>
              </button>
            </div>

            <div className="p-6 md:p-8 space-y-6 overflow-y-auto max-h-[calc(90vh-160px)] custom-scrollbar">
              <div className="flex items-center gap-4 border-b border-gray-100 pb-6">
                <div className={`w-16 h-16 rounded-2xl flex items-center justify-center text-2xl font-black text-white shadow-sm shrink-0 ${ viewingUser.role === 'admin' ? 'bg-orange-500' : viewingUser.role === 'teacher' ? 'bg-blue-600' : 'bg-emerald-600' }`}>
                  {viewingUser.fullName ? viewingUser.fullName.charAt(0) : viewingUser.email?.charAt(0).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <h3 className="text-xl font-bold text-gray-900 truncate">{viewingUser.fullName || 'No Name Provided'}</h3>
                  <div className="flex flex-wrap gap-2 items-center mt-1">
                    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wider border ${ viewingUser.role === 'admin' ? 'bg-orange-50 text-orange-700 border-orange-200' : viewingUser.role === 'teacher' ? 'bg-blue-50 text-blue-700 border-blue-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200' }`}>
                      {viewingUser.role}
                    </span>
                    {viewingUser.role === 'student' && viewingUser.class && (
                      <span className="text-[10px] bg-gray-100 text-gray-700 border border-gray-200 px-2.5 py-0.5 rounded-full font-bold">
                        Class {viewingUser.class} {viewingUser.section ? `• Sec ${viewingUser.section}` : ''} {viewingUser.rollNumber || viewingUser.rollNo ? `• Roll ${viewingUser.rollNumber || viewingUser.rollNo}` : ''}
                      </span>
                    )}
                    {viewingUser.role === 'teacher' && viewingUser.class && (
                      <span className="text-[10px] bg-blue-50 text-blue-700 border border-blue-200 px-2.5 py-0.5 rounded-full font-bold">Class {viewingUser.class} (Class Teacher)</span>
                    )}
                    {viewingUser.role === 'admin' && (
                      <span className="text-[10px] bg-orange-100 text-orange-800 border border-orange-300 px-2.5 py-0.5 rounded-full font-bold uppercase">
                        {isUserPrimaryAdmin(viewingUser) ? '1° Primary Admin' : '2° Secondary Admin'}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Identity & Basic Info Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div>
                  <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Email Address</p>
                  <p className="font-medium text-gray-800 flex items-center gap-2 text-sm truncate"><Mail className="w-4 h-4 text-gray-400 shrink-0"/> {viewingUser.email}</p>
                </div>
                
                <div>
                  <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Permanent Identifier</p>
                  <p className="font-mono font-bold text-blue-700 flex items-center gap-2 text-sm">
                    <BadgeCheck className="w-4 h-4 text-blue-500 shrink-0"/> 
                    {viewingUser.role === 'student' 
                      ? (viewingUser.permanentStudentId || viewingUser.studentId || 'N/A')
                      : viewingUser.role === 'admin'
                      ? (viewingUser.permanentAdminId || viewingUser.adminId || viewingUser.staffId || 'ADM000001')
                      : (viewingUser.permanentTeacherId || viewingUser.teacherId || viewingUser.staffId || 'N/A')}
                  </p>
                  {viewingUser.role === 'student' && (viewingUser.emisNumber || viewingUser.studentEmis) && (
                    <p className="text-xs text-gray-500 mt-0.5 font-mono">
                      EMIS: <span className="font-bold text-gray-800">{viewingUser.emisNumber || viewingUser.studentEmis}</span>
                    </p>
                  )}
                </div>

                <div>
                  <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Contact Phone</p>
                  <p className="font-medium text-gray-800 flex items-center gap-2 text-sm"><Smartphone className="w-4 h-4 text-gray-400 shrink-0"/> {viewingUser.phone || 'N/A'}</p>
                </div>

                <div>
                  <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Date of Birth</p>
                  <p className="font-medium text-gray-800 flex flex-col gap-0.5 text-xs">
                     <span className="flex items-center gap-2"><Calendar className="w-3.5 h-3.5 text-gray-400 shrink-0"/> {viewingUser.dob || 'Not Provided'} (A.D.)</span>
                     {viewingUser.dobBs && <span className="flex items-center gap-2 text-gray-600"><Calendar className="w-3.5 h-3.5 text-gray-400 shrink-0"/> {viewingUser.dobBs} (B.S.)</span>}
                  </p>
                </div>

                <div>
                  <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Permanent Address</p>
                  <p className="font-medium text-gray-800 text-sm">{viewingUser.address || 'Not Provided'}</p>
                </div>

                <div>
                  <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Gender</p>
                  <p className="font-medium text-gray-800 text-sm">{viewingUser.gender || 'Not Specified'}</p>
                </div>
              </div>

              {/* Student-Specific Section */}
              {viewingUser.role === 'student' && (
                <div className="pt-4 border-t border-gray-100 space-y-4">
                  <p className="text-xs font-black text-emerald-800 uppercase tracking-wider flex items-center gap-1.5">
                    🎓 Academic & Guardian Details
                  </p>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-emerald-50/40 p-4 rounded-2xl border border-emerald-100/60">
                    <div>
                      <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest mb-0.5">Father's Name</p>
                      <p className="font-bold text-gray-800 text-xs">{viewingUser.fatherName || 'N/A'}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest mb-0.5">Mother / Guardian</p>
                      <p className="font-bold text-gray-800 text-xs">{viewingUser.motherName || viewingUser.guardianName || 'N/A'}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest mb-0.5">Guardian Phone</p>
                      <p className="font-bold text-gray-800 text-xs">{viewingUser.phone || 'N/A'}</p>
                    </div>
                    <div>
                      <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest mb-0.5">Scholarship Status</p>
                      <p className="font-bold text-gray-800 text-xs">{viewingUser.scholarshipStatus === 'Provided' ? `Provided (NRs. ${viewingUser.scholarshipAmount || 0})` : 'None'}</p>
                    </div>
                  </div>
                </div>
              )}

              {/* Teacher-Specific Comprehensive Sections */}
              {viewingUser.role === 'teacher' && (
                <>
                  {/* Professional & Faculty Credentials */}
                  <div className="pt-4 border-t border-gray-100 space-y-4">
                    <p className="text-xs font-black text-blue-800 uppercase tracking-wider flex items-center gap-1.5">
                      💼 Professional & Employment Details
                    </p>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 bg-blue-50/40 p-4 rounded-2xl border border-blue-100/60">
                      <div>
                        <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest mb-0.5">Designation</p>
                        <p className="font-bold text-gray-800 text-xs">{viewingUser.designation || 'Teacher / Faculty'}</p>
                      </div>
                      <div>
                        <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest mb-0.5">Department</p>
                        <p className="font-bold text-gray-800 text-xs">{viewingUser.department || 'Academics'}</p>
                      </div>
                      <div>
                        <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest mb-0.5">Educational Qualification</p>
                        <p className="font-bold text-gray-800 text-xs">{viewingUser.qualification || 'Not Specified'}</p>
                      </div>
                      {viewingUser.createdAt && (
                        <div className="md:col-span-3 pt-2 border-t border-blue-100/60 flex items-center justify-between text-xs text-gray-600">
                          <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Account Created / Joining</span>
                          <span className="font-bold text-gray-700">{formatBSDate(viewingUser.createdAt)}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Teaching & Academic Responsibilities */}
                  <div className="pt-4 border-t border-gray-100 space-y-4">
                    <p className="text-xs font-black text-indigo-800 uppercase tracking-wider flex items-center gap-1.5">
                      👨‍🏫 Teaching & Academic Responsibilities
                    </p>
                    <div className="space-y-4 bg-indigo-50/40 p-4 rounded-2xl border border-indigo-100/60">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="bg-white p-3 rounded-xl border border-indigo-100">
                          <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest mb-1">Main / Specialization Subject</p>
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-indigo-900 text-sm">
                              {viewingUser.mainSubject || viewingUser.specialization || 'Not Specified'}
                            </span>
                            <span className="text-[10px] text-gray-400 font-medium">(Informational)</span>
                          </div>
                        </div>

                        <div className="bg-white p-3 rounded-xl border border-indigo-100">
                          <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest mb-1">Primary Class Teacher Of</p>
                          <p className="font-bold text-gray-900 text-sm">
                            {viewingUser.primaryClassTeacher || viewingUser.class 
                              ? (normalizeClass(viewingUser.primaryClassTeacher || viewingUser.class || '').startsWith('Class')
                                  ? viewingUser.primaryClassTeacher || viewingUser.class 
                                  : `Class ${normalizeClass(viewingUser.primaryClassTeacher || viewingUser.class || '')}`)
                              : 'No Primary Class Assigned'}
                          </p>
                        </div>
                      </div>

                      {/* Authoritative Teaching Assignments */}
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <p className="text-[10px] font-black text-gray-500 uppercase tracking-widest">Exact Teaching Assignments</p>
                          <span className="text-[10px] bg-indigo-100 text-indigo-800 px-2 py-0.5 rounded-full font-black">
                            {viewingUser.teachingAssignments?.length || 0} active pairing(s)
                          </span>
                        </div>

                        {viewingUser.teachingAssignments && viewingUser.teachingAssignments.length > 0 ? (
                          <div className="space-y-2.5">
                            {Object.entries(groupAssignmentsByClass(viewingUser.teachingAssignments)).map(([cls, items]) => (
                              <div key={cls} className="bg-white p-3 rounded-xl border border-indigo-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <span className="text-xs font-black text-indigo-900 bg-indigo-50 px-2.5 py-1 rounded-lg border border-indigo-200">
                                    {cls.startsWith('Class') || cls === 'Play Group' || cls === 'Nursery' || cls === 'LKG' || cls === 'UKG' ? cls : `Class ${cls}`}
                                  </span>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  {items.map((assign, idx) => (
                                    <span key={idx} className="bg-indigo-500 text-white text-[11px] font-bold px-2.5 py-1 rounded-lg shadow-2xs flex items-center gap-1">
                                      {assign.subject}
                                      {assign.section && assign.section !== 'All' && (
                                        <span className="bg-indigo-700/60 text-[9px] px-1 rounded">Sec {assign.section}</span>
                                      )}
                                    </span>
                                  ))}
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          /* Legacy Fallback if exact pairing not yet configured */
                          <div className="bg-white/80 p-3 rounded-xl border border-gray-200 space-y-2">
                            <p className="text-[11px] text-amber-700 font-medium">
                              Legacy profile — edit this teacher to configure exact Class → Subject teaching assignments.
                            </p>
                            <div className="flex flex-wrap gap-1">
                              {(viewingUser.assignedClasses || []).map((c, i) => (
                                <span key={i} className="bg-gray-100 text-gray-700 text-[10px] font-bold px-2 py-0.5 rounded">
                                  {c.startsWith('Class') ? c : `Class ${c}`}
                                </span>
                              ))}
                              {(viewingUser.assignedSubjects || []).map((s, i) => (
                                <span key={i} className="bg-blue-100 text-blue-800 text-[10px] font-bold px-2 py-0.5 rounded">
                                  {s}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* Admin-Specific Section */}
              {viewingUser.role === 'admin' && (
                <div className="pt-4 border-t border-gray-100 space-y-3">
                  <p className="text-xs font-black text-orange-800 uppercase tracking-wider flex items-center gap-1.5">
                    🛡️ System Governance & Permissions
                  </p>
                  <div className="bg-orange-50/50 p-4 rounded-2xl border border-orange-100 space-y-2">
                    <p className="text-xs font-bold text-orange-900">
                      Tier: <span className="font-black uppercase">{isUserPrimaryAdmin(viewingUser) ? '1° Primary Admin (Full Governance)' : '2° Secondary Admin (Operational)'}</span>
                    </p>
                    <p className="text-[11px] text-gray-600 leading-relaxed">
                      {isUserPrimaryAdmin(viewingUser)
                        ? 'Authorized for user approvals, governance role assignments, fee management, and system security controls.' 
                        : 'Authorized for routine administrative duties, user reviews, and academic records.'}
                    </p>
                  </div>
                </div>
              )}

              {/* Login Credentials Summary in View Modal */}
              <div className="pt-4 border-t border-gray-100">
                <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-1">
                    <p className="text-[10px] font-black text-slate-500 uppercase tracking-widest flex items-center gap-1.5">
                      <KeyRound className="w-3.5 h-3.5 text-blue-600" />
                      Portal Login Credentials (Username & Issued Password)
                    </p>
                    <div className="flex flex-wrap items-center gap-4 text-xs">
                      <div>
                        <span className="text-slate-500 font-semibold">Login User ID: </span>
                        <span className="font-mono font-black text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded">
                          {viewingUser.role === 'student'
                            ? (viewingUser.permanentStudentId || viewingUser.studentId || 'N/A')
                            : viewingUser.role === 'admin'
                            ? (viewingUser.permanentAdminId || viewingUser.adminId || viewingUser.staffId || 'ADM000001')
                            : (viewingUser.permanentTeacherId || viewingUser.teacherId || viewingUser.staffId || 'N/A')}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 font-semibold">Issued Password: </span>
                        <span className="font-mono font-black text-slate-900 bg-white border border-slate-200 px-2 py-0.5 rounded">
                          {viewingUser.adminIssuedPassword || 'Set / Reset via Edit Profile'}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Action Buttons Toolbar */}
              <div className="pt-4 border-t border-gray-100 flex flex-wrap gap-2.5 items-center justify-end">
                {viewingUser.role === 'student' && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const targetId = viewingUser.permanentStudentId || viewingUser.studentId || viewingUser.id;
                        setViewingUser(null);
                        navigate(`/result?studentId=${encodeURIComponent(targetId)}`);
                      }}
                      className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-black text-xs rounded-xl shadow-sm transition-all flex items-center gap-1.5 cursor-pointer"
                    >
                      📊 Result
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setViewingUser(null);
                        navigate(`/account-admin?tab=student_laser&studentId=${encodeURIComponent(viewingUser.id)}`);
                      }}
                      className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs rounded-xl shadow-sm transition-all flex items-center gap-1.5 cursor-pointer"
                    >
                      💳 Fee Status
                    </button>
                  </>
                )}

                <button 
                  type="button"
                  onClick={() => {
                    const u = viewingUser;
                    setViewingUser(null);
                    setEditingUser(u);
                    setAdminNewPassword(u.adminIssuedPassword || generateStrongSystemPassword(10));
                    setCopiedResetPassword(false);
                  }}
                  className="px-4 py-2.5 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 font-black text-xs rounded-xl border border-indigo-200 transition-all flex items-center gap-1.5 cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5" /> Edit Profile & Password
                </button>

                {(viewingUser.role !== 'admin' || (isPrimaryAdmin && viewingUser.id !== auth.currentUser?.uid)) && (
                  <button 
                    type="button"
                    onClick={() => {
                      const toDel = { id: viewingUser.id, name: viewingUser.fullName || viewingUser.email || '', role: viewingUser.role, adminTier: viewingUser.adminTier };
                      setViewingUser(null);
                      setUserToDelete(toDel);
                    }}
                    className="px-4 py-2.5 bg-red-50 text-red-600 hover:bg-red-600 hover:text-white font-black text-xs rounded-xl border border-red-200 transition-all flex items-center gap-1.5 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Delete Account
                  </button>
                )}

                <button 
                  type="button"
                  onClick={() => setViewingUser(null)} 
                  className="px-4 py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold text-xs rounded-xl transition-all ml-auto cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Edit User Modal */}
      {editingUser && createPortal(
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-4xl max-h-[90vh] overflow-hidden flex flex-col animate-in zoom-in-95 duration-200">
            <div className="bg-primary text-white p-6 relative shrink-0">
              <h2 className="text-xl font-black">Edit User Profile & Login Credentials</h2>
              <p className="text-blue-200 text-xs font-medium">
                Login User ID:{' '}
                <span className="font-mono font-black text-white">
                  {editingUser.role === 'student'
                    ? (editingUser.permanentStudentId || editingUser.studentId || 'N/A')
                    : editingUser.role === 'admin'
                    ? (editingUser.permanentAdminId || editingUser.adminId || editingUser.staffId || 'ADM000001')
                    : (editingUser.permanentTeacherId || editingUser.teacherId || editingUser.staffId || 'N/A')}
                </span>{' '}
                • {editingUser.email}
              </p>
              <button 
                onClick={() => setEditingUser(null)} 
                className="absolute top-6 right-6 p-2 bg-white/10 hover:bg-white/20 rounded-full transition-colors"
              >
                <X className="w-5 h-5"/>
              </button>
            </div>

            {status.type && (
              <div className="px-8 pt-4 shrink-0">
                <div className={`p-4 rounded-xl flex items-start justify-between text-sm font-bold border animate-in slide-in-from-top-4 duration-200 ${ status.type === 'success' ? 'bg-[#ecfdf5] text-[#065f46] border-[#a7f3d0]' : 'bg-red-50 text-red-700 border-red-200' }`}>
                  <div className="flex items-start gap-2">
                    {status.type === 'success' ? <CheckCircle2 className="w-5 h-5 shrink-0" /> : <AlertCircle className="w-5 h-5 shrink-0" />}
                    <span className="leading-tight">{status.message}</span>
                  </div>
                  <button type="button" onClick={() => setStatus({type: null, message: ''})} className="ml-4 p-1 hover:bg-black/5 rounded shrink-0"><X className="w-4 h-4"/></button>
                </div>
              </div>
            )}
            
            <form onSubmit={handleUpdateUser} className="flex-1 min-h-0 p-8 space-y-6 overflow-y-auto">
              {/* Embedded Login Credentials & System Password Manager inside Edit Profile */}
              <div className="bg-gradient-to-r from-blue-50/90 via-indigo-50/70 to-slate-50 border border-blue-200 rounded-2xl p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-blue-200/70 pb-3">
                  <div>
                    <h3 className="text-xs font-black text-blue-950 uppercase tracking-wider flex items-center gap-2">
                      <KeyRound className="w-4 h-4 text-blue-700" />
                      <span>Login Username (Permanent ID) & System Password</span>
                    </h3>
                    <p className="text-[11px] text-slate-600 font-medium mt-0.5">
                      Users log in with their Permanent User ID and the system password issued below.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-black uppercase text-slate-500">Login ID:</span>
                    <span className="font-mono font-black text-sm text-blue-800 bg-white border border-blue-300 px-3 py-1 rounded-xl shadow-2xs">
                      {editingUser.role === 'student'
                        ? (editingUser.permanentStudentId || editingUser.studentId || 'N/A')
                        : editingUser.role === 'admin'
                        ? (editingUser.permanentAdminId || editingUser.adminId || editingUser.staffId || 'ADM000001')
                        : (editingUser.permanentTeacherId || editingUser.teacherId || editingUser.staffId || 'N/A')}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                  <div className="md:col-span-6 space-y-1">
                    <div className="flex items-center justify-between">
                      <label className="text-[10px] font-black text-slate-600 uppercase tracking-wider">
                        Set / Reset Login Password
                      </label>
                      {editingUser.adminIssuedPassword && (
                        <span className="text-[10px] font-bold text-emerald-700">
                          Current Issued: <strong className="font-mono">{editingUser.adminIssuedPassword}</strong>
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      value={adminNewPassword}
                      onChange={(e) => setAdminNewPassword(e.target.value)}
                      placeholder="Enter or auto-generate strong password"
                      className="w-full px-4 py-2.5 bg-white border border-blue-300 rounded-xl font-mono font-black text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                    />
                  </div>
                  <div className="md:col-span-6 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setAdminNewPassword(generateStrongSystemPassword(10));
                        setCopiedResetPassword(false);
                      }}
                      className="px-3.5 py-2.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-xl text-xs font-bold cursor-pointer"
                    >
                      Auto-Generate
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const loginId =
                          editingUser.role === 'student'
                            ? (editingUser.permanentStudentId || editingUser.studentId || 'N/A')
                            : editingUser.role === 'admin'
                            ? (editingUser.permanentAdminId || editingUser.adminId || editingUser.staffId || 'ADM000001')
                            : (editingUser.permanentTeacherId || editingUser.teacherId || editingUser.staffId || 'N/A');
                        navigator.clipboard.writeText(`Login ID: ${loginId} | Password: ${adminNewPassword}`);
                        setCopiedResetPassword(true);
                        setTimeout(() => setCopiedResetPassword(false), 2000);
                      }}
                      className="px-3.5 py-2.5 bg-white hover:bg-blue-50 text-blue-700 border border-blue-200 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      {copiedResetPassword ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedResetPassword ? 'Copied ID & Pass' : 'Copy ID & Pass'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={isUpdatingPassword || adminNewPassword.trim().length < 8}
                      onClick={async () => {
                        setIsUpdatingPassword(true);
                        try {
                          const cleanPass = adminNewPassword.trim();
                          const res = await executeAdminSetUserPassword(
                            editingUser.id,
                            cleanPass,
                            true
                          );
                          setEditingUser({ ...editingUser, adminIssuedPassword: cleanPass });
                          setStatus({
                            type: 'success',
                            message:
                              res.updatedCount > 1
                                ? `Password updated & saved to Credentials List (synchronized across ${res.updatedCount} linked sibling accounts)!`
                                : `Password updated & saved to Credentials List for ${editingUser.fullName || 'user'}!`,
                          });
                        } catch (err: any) {
                          setStatus({ type: 'error', message: err.message || 'Failed to update password.' });
                        } finally {
                          setIsUpdatingPassword(false);
                          setTimeout(() => setStatus({ type: null, message: '' }), 5000);
                        }
                      }}
                      className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-black shadow-sm disabled:opacity-50 cursor-pointer"
                    >
                      {isUpdatingPassword ? 'Saving...' : 'Update Password'}
                    </button>
                  </div>
                </div>
                {editingUser.familyId && (
                  <p className="text-[11px] font-bold text-blue-800 bg-blue-100/70 border border-blue-200 px-3 py-1.5 rounded-xl">
                    ✓ Family Linked Account ({editingUser.familyId}): Clicking &ldquo;Update Password&rdquo; automatically synchronizes this password across all linked siblings.
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">Full Name</label>
                  <input 
                    type="text" 
                    value={editingUser.fullName || ''}
                    onChange={e => setEditingUser({...editingUser, fullName: e.target.value.replace(/\d/g, '')})}
                    className="w-full text-primary border border-gray-200 rounded-xl px-4 py-3 focus:ring-2 focus:ring-blue-500 font-bold text-gray-700 bg-white shadow-sm" 
                    placeholder="Enter full name"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">
                    {editingUser.role === 'student' ? 'Parent / Guardian Email (Used for Sibling Merge & Notices)' : 'Official Email Address'}
                  </label>
                  <input
                    type="email"
                    value={editingUser.guardianEmail || editingUser.parentEmail || editingUser.email || ''}
                    onChange={e => {
                      const val = e.target.value;
                      if (editingUser.role === 'student') {
                        setEditingUser({
                          ...editingUser,
                          email: val,
                          guardianEmail: val,
                          parentEmail: val,
                        });
                      } else {
                        setEditingUser({ ...editingUser, email: val });
                      }
                    }}
                    className="w-full text-primary border border-gray-200 rounded-xl px-4 py-3 focus:ring-2 focus:ring-blue-500 font-bold text-gray-700 bg-white shadow-sm"
                    placeholder="parent@gmail.com"
                  />
                </div>
                <div className="space-y-1 md:col-span-2">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1 block mb-1">Date of Birth</label>
                  <NepaliADDatePicker
                    dob={editingUser.dob || ''}
                    dobBs={editingUser.dobBs || ''}
                    onChange={(dates) => setEditingUser({ ...editingUser, dob: dates.dob, dobBs: dates.dobBs })}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">Phone Number</label>
                  <input 
                    type="text" 
                    value={editingUser.phone || ''}
                    onChange={e => setEditingUser({...editingUser, phone: e.target.value})}
                    className="w-full text-primary border border-gray-200 rounded-xl px-4 py-3 focus:ring-2 focus:ring-blue-500 font-bold text-gray-700 bg-white shadow-sm" 
                    placeholder="+977-..."
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">
                    Address {editingUser.role === 'student' ? '(Required)' : '(Optional)'}
                  </label>
                  <input 
                    type="text" 
                    required={editingUser.role === 'student'}
                    value={editingUser.address || ''}
                    onChange={e => setEditingUser({...editingUser, address: e.target.value})}
                    className="w-full text-primary border border-gray-200 rounded-xl px-4 py-3 focus:ring-2 focus:ring-blue-500 font-bold text-gray-700 bg-white shadow-sm" 
                    placeholder="Enter permanent address"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">System Role</label>
                  <select 
                    value={editingUser.role}
                    onChange={e => setEditingUser({...editingUser, role: e.target.value as any})}
                    className="w-full text-primary border border-gray-200 rounded-xl px-4 py-3 focus:ring-2 focus:ring-blue-500 font-bold text-gray-700 appearance-none bg-white shadow-sm disabled:opacity-75"
                    disabled={!isPrimaryAdmin && editingUser.role === 'admin'}
                  >
                    <option value="student">Student</option>
                    <option value="teacher">Teacher</option>
                    <option value="admin" disabled={!isPrimaryAdmin && editingUser.role !== 'admin'}>Administrator</option>
                  </select>
                  {(!isPrimaryAdmin && editingUser.role !== 'admin') && <p className="text-[9px] text-red-500 font-bold px-1 mt-1">Requires 1° Admin</p>}
                </div>
                {editingUser.role === 'admin' && (
                  <div className="space-y-1">
                    <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1 flex items-center justify-between">
                      <span>Admin Tier</span>
                      <span className="text-orange-500">Security</span>
                    </label>
                    <select 
                      value={editingUser.adminTier || 'primary'}
                      onChange={e => setEditingUser({...editingUser, adminTier: e.target.value as any})}
                      disabled={!isPrimaryAdmin || editingUser.id === auth.currentUser?.uid}
                      className="w-full text-orange-700 bg-orange-50 border border-orange-200 rounded-xl px-4 py-3 focus:ring-2 focus:ring-orange-500 font-bold disabled:opacity-70 disabled:cursor-not-allowed appearance-none"
                    >
                      <option value="primary">Primary (1° Admin)</option>
                      <option value="secondary">Secondary (2° Admin)</option>
                    </select>
                  </div>
                )}
                {editingUser.role === 'teacher' && (
                  <div className="space-y-5 bg-blue-50/40 border border-blue-100/60 p-5 rounded-2xl col-span-2">
                    <div className="flex items-center justify-between border-b border-blue-100 pb-3">
                      <p className="text-xs font-black text-blue-900 uppercase tracking-wider flex items-center gap-1.5">
                        👨‍🏫 Teacher Credentials & Exact Teaching Assignments
                      </p>
                      <span className="text-[10px] bg-blue-100 text-blue-800 font-black px-2 py-0.5 rounded-full">
                        {editingUser.teachingAssignments?.length || 0} Assignment(s)
                      </span>
                    </div>

                    {/* Professional Credentials */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="space-y-1">
                        <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest pl-1">Designation</label>
                        <input
                          type="text"
                          value={editingUser.designation || ''}
                          onChange={e => setEditingUser({ ...editingUser, designation: e.target.value })}
                          placeholder="e.g. Teacher / Faculty"
                          className="w-full border border-gray-200 rounded-xl px-3 py-2 text-xs font-bold text-gray-800 bg-white"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest pl-1">Department</label>
                        <input
                          type="text"
                          value={editingUser.department || ''}
                          onChange={e => setEditingUser({ ...editingUser, department: e.target.value })}
                          placeholder="e.g. Academics / Science"
                          className="w-full border border-gray-200 rounded-xl px-3 py-2 text-xs font-bold text-gray-800 bg-white"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest pl-1">Qualification</label>
                        <input
                          type="text"
                          value={editingUser.qualification || ''}
                          onChange={e => setEditingUser({ ...editingUser, qualification: e.target.value })}
                          placeholder="e.g. M.Sc, B.Ed"
                          className="w-full border border-gray-200 rounded-xl px-3 py-2 text-xs font-bold text-gray-800 bg-white"
                        />
                      </div>
                    </div>

                    {/* Main Subject & Primary Class Teacher */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-blue-100/60">
                      <div className="space-y-1">
                        <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest pl-1 flex items-center justify-between">
                          <span>Main / Specialization Subject</span>
                          <span className="text-[9px] text-gray-400 font-normal">Informational</span>
                        </label>
                        <select
                          value={editingUser.mainSubject || editingUser.specialization || ''}
                          onChange={e => setEditingUser({ ...editingUser, mainSubject: e.target.value, specialization: e.target.value })}
                          className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-xs font-bold text-gray-800 bg-white shadow-xs"
                        >
                          <option value="">-- Select Main Subject --</option>
                          {Array.from(new Set([...STANDARD_SUBJECTS, ...customSubjectsList, ...(editingUser.assignedSubjects || [])])).map(subj => (
                            <option key={subj} value={subj}>{subj}</option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest pl-1">Primary Class Teacher Of</label>
                        <select
                          value={editingUser.primaryClassTeacher || editingUser.class || ''}
                          onChange={e => {
                            const val = e.target.value;
                            setEditingUser({ ...editingUser, class: val, primaryClassTeacher: val });
                          }}
                          className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-xs font-bold text-gray-800 bg-white shadow-xs"
                        >
                          <option value="">-- No Primary Class --</option>
                          {TEACHER_CLASSES.map(cls => (
                            <option key={cls} value={cls}>{cls === 'Play Group' || cls === 'Nursery' || cls === 'LKG' || cls === 'UKG' ? cls : `Class ${cls}`}</option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {/* Exact Teaching Assignments Builder */}
                    <div className="space-y-3 pt-3 border-t border-blue-100/60">
                      <div className="flex items-center justify-between">
                        <p className="text-[11px] font-black text-indigo-900 uppercase tracking-wider flex items-center gap-1.5">
                          <Plus className="w-3.5 h-3.5 text-indigo-600" /> Add Teaching Assignment (Class + Subject)
                        </p>
                        <button
                          type="button"
                          onClick={() => setEditShowBulk(!editShowBulk)}
                          className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1 rounded-lg border border-indigo-200 flex items-center gap-1 cursor-pointer transition-colors"
                        >
                          <Layers className="w-3 h-3" />
                          {editShowBulk ? 'Close Bulk Assign' : 'Bulk Assign Subject'}
                        </button>
                      </div>

                      {/* Bulk Assign Panel */}
                      {editShowBulk ? (
                        <div className="bg-indigo-50/70 p-4 rounded-xl border border-indigo-200 space-y-3">
                          <p className="text-xs font-bold text-indigo-950">Assign One Subject to Multiple Classes:</p>
                          <div className="space-y-1">
                            <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest">Select Subject</label>
                            <select
                              value={editBulkSubject}
                              onChange={e => setEditBulkSubject(e.target.value)}
                              className="w-full border border-indigo-200 rounded-lg px-3 py-2 text-xs font-bold bg-white"
                            >
                              {Array.from(new Set([...STANDARD_SUBJECTS, ...customSubjectsList, ...(editingUser.assignedSubjects || [])])).map(subj => (
                                <option key={subj} value={subj}>{subj}</option>
                              ))}
                            </select>
                          </div>

                          <div className="space-y-1">
                            <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest">Select Target Classes</label>
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-white p-2.5 rounded-lg border border-indigo-100 max-h-[120px] overflow-y-auto">
                              {TEACHER_CLASSES.map(cls => {
                                const checked = editBulkClasses.includes(cls);
                                return (
                                  <label key={cls} className="flex items-center gap-1.5 text-[11px] font-bold text-gray-700 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() => {
                                        setEditBulkClasses(prev => checked ? prev.filter(c => c !== cls) : [...prev, cls]);
                                      }}
                                      className="rounded text-indigo-600"
                                    />
                                    <span>{cls.startsWith('Class') || cls === 'Play Group' || cls === 'Nursery' || cls === 'LKG' || cls === 'UKG' ? cls : `Class ${cls}`}</span>
                                  </label>
                                );
                              })}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => {
                              if (!editBulkSubject || editBulkClasses.length === 0) {
                                setStatus({ type: 'error', message: 'Select a subject and at least one class.' });
                                setTimeout(() => setStatus({ type: null, message: '' }), 3000);
                                return;
                              }
                              const res = bulkAssignSubjectToClasses(editingUser.teachingAssignments || [], editBulkSubject, editBulkClasses);
                              setEditingUser({ ...editingUser, teachingAssignments: res.assignments });
                              setEditBulkClasses([]);
                              setEditShowBulk(false);
                              setStatus({ type: 'success', message: `Added ${res.addedCount} new assignment(s) for ${editBulkSubject}.` });
                              setTimeout(() => setStatus({ type: null, message: '' }), 3000);
                            }}
                            className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs py-2 rounded-lg shadow-xs cursor-pointer"
                          >
                            Apply Bulk Assignments
                          </button>
                        </div>
                      ) : (
                        /* Individual Assignment Inputs */
                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 bg-white p-3 rounded-xl border border-gray-200 items-end">
                          <div className="sm:col-span-4 space-y-1">
                            <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest pl-1">Class</label>
                            <select
                              value={editAssignClass}
                              onChange={e => {
                                const newCls = e.target.value;
                                setEditAssignClass(newCls);
                                const available = getClassConfiguredSubjects(newCls, customSubjectsList);
                                if (!available.includes(editAssignSubject)) {
                                  setEditAssignSubject(available[0] || 'Mathematics');
                                }
                              }}
                              className="w-full border border-gray-200 rounded-lg px-2.5 py-1.5 text-xs font-bold text-gray-800 bg-white"
                            >
                              {TEACHER_CLASSES.map(cls => (
                                <option key={cls} value={cls}>{cls === 'Play Group' || cls === 'Nursery' || cls === 'LKG' || cls === 'UKG' ? cls : `Class ${cls}`}</option>
                              ))}
                            </select>
                          </div>

                          <div className="sm:col-span-5 space-y-1">
                            <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest pl-1">Configured Subject</label>
                            <select
                              value={editAssignSubject}
                              onChange={e => setEditAssignSubject(e.target.value)}
                              className="w-full border border-gray-200 rounded-lg px-2.5 py-1.5 text-xs font-bold text-gray-800 bg-white"
                            >
                              {getClassConfiguredSubjects(editAssignClass, customSubjectsList).map(subj => (
                                <option key={subj} value={subj}>{subj}</option>
                              ))}
                            </select>
                          </div>

                          <div className="sm:col-span-3">
                            <button
                              type="button"
                              onClick={() => {
                                if (!editAssignClass || !editAssignSubject) return;
                                const res = addTeachingAssignment(editingUser.teachingAssignments || [], {
                                  class: editAssignClass,
                                  subject: editAssignSubject,
                                  section: editAssignSection || 'All'
                                });
                                if (!res.success) {
                                  setStatus({ type: 'error', message: res.error || 'Duplicate assignment rejected.' });
                                  setTimeout(() => setStatus({ type: null, message: '' }), 3500);
                                  return;
                                }
                                setEditingUser({ ...editingUser, teachingAssignments: res.assignments });
                              }}
                              className="w-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-black py-2 rounded-lg transition-colors cursor-pointer shadow-xs"
                            >
                              + Add
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Custom Subject Addition */}
                      <div className="flex gap-2">
                        <input
                          type="text"
                          placeholder="Add Custom Subject to Curriculum"
                          value={editCustomSubject}
                          onChange={e => setEditCustomSubject(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              const val = editCustomSubject.trim();
                              if (val) {
                                createCustomSubject({ name: val, targetClass: editAssignClass }).catch(() => {});
                                if (!customSubjectsList.includes(val)) {
                                  setCustomSubjectsList(prev => [...prev, val]);
                                }
                                setEditAssignSubject(val);
                                setEditCustomSubject('');
                              }
                            }
                          }}
                          className="flex-1 text-xs border border-gray-200 rounded-lg px-3 py-1.5 font-bold bg-white"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const val = editCustomSubject.trim();
                            if (val) {
                              createCustomSubject({ name: val, targetClass: editAssignClass }).catch(() => {});
                              if (!customSubjectsList.includes(val)) {
                                setCustomSubjectsList(prev => [...prev, val]);
                              }
                              setEditAssignSubject(val);
                              setEditCustomSubject('');
                            }
                          }}
                          className="bg-gray-100 hover:bg-gray-200 text-gray-800 text-[11px] font-extrabold px-3 py-1.5 rounded-lg uppercase cursor-pointer"
                        >
                          + Custom
                        </button>
                      </div>

                      {/* Authoritative Current Assignments List */}
                      <div className="space-y-2 pt-2">
                        <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest pl-1 block">
                          Current Teaching Assignments ({editingUser.teachingAssignments?.length || 0})
                        </label>
                        {editingUser.teachingAssignments && editingUser.teachingAssignments.length > 0 ? (
                          <div className="space-y-2 max-h-[180px] overflow-y-auto pr-1">
                            {Object.entries(groupAssignmentsByClass(editingUser.teachingAssignments)).map(([cls, items]) => (
                              <div key={cls} className="bg-white p-2.5 rounded-xl border border-blue-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shadow-2xs">
                                <span className="text-xs font-black text-blue-900 bg-blue-50 px-2.5 py-1 rounded-md border border-blue-200">
                                  {cls.startsWith('Class') || cls === 'Play Group' || cls === 'Nursery' || cls === 'LKG' || cls === 'UKG' ? cls : `Class ${cls}`}
                                </span>
                                <div className="flex flex-wrap gap-1.5 items-center">
                                  {items.map((assign, idx) => (
                                    <span key={idx} className="bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs font-bold px-2 py-0.5 rounded-md flex items-center gap-1.5">
                                      {assign.subject}
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const updated = removeTeachingAssignment(editingUser.teachingAssignments || [], assign);
                                          setEditingUser({ ...editingUser, teachingAssignments: updated });
                                        }}
                                        title="Remove this assignment"
                                        className="text-red-500 hover:text-red-700 font-black hover:bg-red-50 p-0.5 rounded cursor-pointer"
                                      >
                                        <X className="w-3 h-3" />
                                      </button>
                                    </span>
                                  ))}
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="p-3 bg-white rounded-xl border border-dashed border-gray-300 text-center text-xs text-gray-500 font-medium">
                            No exact teaching assignments assigned yet. Use the selector above to assign subjects per class.
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {editingUser.role === 'student' && (
                  <>

                    <div className="space-y-1 col-span-2">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">
                        Designated Class
                      </label>
                      <input 
                        type="text" 
                        value={editingUser.class || ''}
                        onChange={e => setEditingUser({...editingUser, class: e.target.value})}
                        className="w-full text-primary border border-gray-200 rounded-xl px-4 py-3 focus:ring-2 focus:ring-blue-500 font-bold text-gray-700 bg-white shadow-sm" 
                        placeholder="e.g. 10"
                      />
                    </div>
                  </>
                )}
              </div>

              <div className="space-y-1">
                <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">
                  {editingUser.role === 'student' ? 'Permanent Student ID (Immutable)' : editingUser.role === 'admin' ? 'Permanent Admin ID (Immutable)' : 'Permanent Teacher ID (Immutable)'}
                </label>
                <input 
                  disabled
                  readOnly
                  type="text" 
                  value={editingUser.role === 'student' ? (editingUser.permanentStudentId || editingUser.studentId || '') : editingUser.role === 'admin' ? (editingUser.permanentAdminId || editingUser.adminId || editingUser.staffId || '') : (editingUser.permanentTeacherId || editingUser.teacherId || editingUser.staffId || '')}
                  className="w-full text-primary border border-gray-200 rounded-xl px-4 py-3 font-mono font-bold text-gray-500 bg-gray-100 cursor-not-allowed shadow-inner" 
                />
                <p className="text-[10px] font-bold text-gray-400 ml-1 mt-0.5">
                  System-generated permanent institutional identity. Cannot be altered or tampered with.
                </p>
              </div>

              {editingUser.role === 'student' && (
                <div className="space-y-1">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">
                    Class Roll Number
                  </label>
                  <input 
                    type="text" 
                    value={editingUser.rollNumber || editingUser.rollNo || ''}
                    onChange={e => setEditingUser({...editingUser, rollNumber: e.target.value, rollNo: e.target.value})}
                    className="w-full text-primary border border-gray-200 rounded-xl px-4 py-3 focus:ring-2 focus:ring-blue-500 font-mono font-bold text-blue-600 bg-white shadow-sm" 
                    placeholder="e.g. 1, 2, 24"
                  />
                  <p className="text-[10px] font-bold text-gray-400 ml-1 mt-0.5">
                    Class-specific roll number for this student.
                  </p>
                </div>
              )}

              {editingUser.role === 'student' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">Transportation Facility</label>
                      <select 
                        value={editingUser.hasTransportation || 'No'}
                        onChange={e => {
                          const val = e.target.value;
                          setEditingUser({
                            ...editingUser, 
                            hasTransportation: val,
                            transportRoute: val === 'No' ? '' : (editingUser.transportRoute || 'Karjanha/Bastipur'),
                            transportFee: val === 'No' ? 0 : (editingUser.transportFee || 400)
                          });
                        }}
                        className="w-full text-primary border rounded-xl px-4 py-3 focus:ring-2 focus:ring-blue-500 font-bold text-gray-700 appearance-none bg-white border-gray-200"
                      >
                        <option value="No">No</option>
                        <option value="Yes">Yes</option>
                      </select>
                    </div>

                    {editingUser.hasTransportation === 'Yes' && (
                      <div className="space-y-1">
                        <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">Transport Destination</label>
                        <select 
                          value={editingUser.transportRoute || 'Karjanha/Bastipur'}
                          onChange={e => {
                            const routeName = e.target.value;
                            let f = 400;
                            if (routeName === 'Betaha') f = 500;
                            else if (['Thalha', 'Simara/Mareba (South)', 'Simara/Mareba (North)', 'Manharwa'].includes(routeName)) f = 600;
                            setEditingUser({
                              ...editingUser,
                              transportRoute: routeName,
                              transportFee: f
                            });
                          }}
                          className="w-full text-primary border rounded-xl px-4 py-3 focus:ring-2 focus:ring-blue-500 font-bold text-gray-700 appearance-none bg-white border-gray-200"
                        >
                          <option value="Karjanha/Bastipur">Karjanha/Bastipur (NRs. 400)</option>
                          <option value="Badahara Mirchaiya">Badahara Mirchaiya (NRs. 400)</option>
                          <option value="Bagaha/Bhulkiya">Bagaha/Bhulkiya (NRs. 400)</option>
                          <option value="Betaha">Betaha (NRs. 500)</option>
                          <option value="Thalha">Thalha (NRs. 600)</option>
                          <option value="Simara/Mareba (South)">Simara/Mareba (South) (NRs. 600)</option>
                          <option value="Simara/Mareba (North)">Simara/Mareba (North) (NRs. 600)</option>
                          <option value="Manharwa">Manharwa (NRs. 600)</option>
                        </select>
                      </div>
                    )}

                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">Section</label>
                      <input 
                        type="text" 
                        value={editingUser.section || ''}
                        onChange={e => setEditingUser({...editingUser, section: e.target.value})}
                        className="w-full text-primary border rounded-xl px-4 py-3 focus:ring-2 focus:ring-blue-500 font-bold text-gray-700 border-gray-200" 
                        placeholder="e.g. A"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">
                        EMIS Number (Institutional Record)
                      </label>
                      <input 
                        type="text" 
                        value={editingUser.emisNumber || ''}
                        onChange={e => setEditingUser({...editingUser, emisNumber: e.target.value, studentEmis: e.target.value})}
                        className="w-full text-primary border rounded-xl px-4 py-3 focus:ring-2 focus:ring-blue-500 font-mono font-bold text-gray-700 border-gray-200" 
                        placeholder="Enter EMIS number"
                      />
                      <p className="text-[10px] font-bold text-gray-400 ml-1 mt-0.5">
                        Correction of EMIS is verified for uniqueness. Duplicate EMIS numbers are strictly blocked.
                      </p>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">Father's Name</label>
                      <input 
                        type="text" 
                        value={editingUser.fatherName || ''}
                        onChange={e => setEditingUser({...editingUser, fatherName: e.target.value.replace(/\d/g, '')})}
                        className="w-full text-primary border rounded-xl px-4 py-3 focus:ring-2 focus:ring-blue-500 font-bold text-gray-700 border-gray-200" 
                        placeholder="Father's name"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">Mother's Name</label>
                      <input 
                        type="text" 
                        value={editingUser.motherName || ''}
                        onChange={e => setEditingUser({...editingUser, motherName: e.target.value.replace(/\d/g, '')})}
                        className="w-full text-primary border rounded-xl px-4 py-3 focus:ring-2 focus:ring-blue-500 font-bold text-gray-700 border-gray-200" 
                        placeholder="Mother's name"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">Guardian Name</label>
                      <input 
                        type="text" 
                        value={editingUser.guardianName || ''}
                        onChange={e => setEditingUser({...editingUser, guardianName: e.target.value.replace(/\d/g, '')})}
                        className="w-full text-primary border rounded-xl px-4 py-3 focus:ring-2 focus:ring-blue-500 font-bold text-gray-700 border-gray-200" 
                        placeholder="Guardian / Parent's name"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">Gender</label>
                      <select 
                        value={editingUser.gender || ''}
                        onChange={e => setEditingUser({...editingUser, gender: e.target.value})}
                        className="w-full text-primary border rounded-xl px-4 py-3 focus:ring-2 focus:ring-blue-500 font-bold text-gray-700 appearance-none bg-white border-gray-200"
                      >
                        <option value="">Select Gender</option>
                        <option value="Male">Male</option>
                        <option value="Female">Female</option>
                        <option value="Other">Other</option>
                      </select>
                    </div>



                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">Disability Status</label>
                      <select 
                        value={editingUser.disability || ''}
                        onChange={e => setEditingUser({...editingUser, disability: e.target.value})}
                        className="w-full text-primary border rounded-xl px-4 py-3 focus:ring-2 focus:ring-blue-500 font-bold text-gray-700 appearance-none bg-white border-gray-200"
                      >
                        <option value="">Select Status</option>
                        <option value="No">No</option>
                        <option value="Visual">Visual</option>
                        <option value="Hearing">Hearing</option>
                        <option value="Physical">Physical</option>
                        <option value="Other">Other</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">Scholarship Status</label>
                      <select 
                        value={editingUser.scholarshipStatus || 'Not Provided'}
                        onChange={e => {
                          const statusVal = e.target.value;
                          setEditingUser({
                            ...editingUser,
                            scholarshipStatus: statusVal,
                            scholarshipAmount: statusVal === 'Not Provided' ? 0 : (editingUser.scholarshipAmount || 0)
                          });
                        }}
                        className="w-full text-primary border rounded-xl px-4 py-3 focus:ring-2 focus:ring-blue-500 font-bold text-gray-700 appearance-none bg-white border-gray-200"
                      >
                        <option value="Not Provided">Not Provided</option>
                        <option value="Provided">Provided</option>
                      </select>
                    </div>

                    {editingUser.scholarshipStatus === 'Provided' && (
                      <div className="space-y-1">
                        <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">Scholarship Amount (Monthly NRs.)</label>
                        <input 
                          type="number" 
                          value={editingUser.scholarshipAmount || 0}
                          onChange={e => setEditingUser({...editingUser, scholarshipAmount: Number(e.target.value)})}
                          className="w-full text-primary border rounded-xl px-4 py-3 focus:ring-2 focus:ring-blue-500 font-bold text-gray-700 border-gray-200" 
                          placeholder="Amount in NRs."
                        />
                      </div>
                    )}


                  </div>
                </div>
              )}

              <div className="flex gap-4 pt-4">
                <button 
                  type="button"
                  onClick={() => setEditingUser(null)} 
                  className="flex-1 py-4 text-sm font-bold text-gray-500 hover:bg-gray-100 rounded-2xl transition-colors"
                >
                  Discard Changes
                </button>
                <button 
                  type="submit"
                  className="flex-1 py-4 text-sm font-black bg-primary text-white rounded-2xl shadow-lg hover:bg-primary-dark transition-transform active:scale-95"
                >
                  Save Profile Info
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* Create User Modal */}
      {isCreatingUser && createPortal(
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-4xl h-full md:max-h-[92vh] overflow-hidden flex flex-col animate-in zoom-in-95 duration-200">
            <div className="bg-primary text-white p-6 relative shrink-0">
              <button 
                onClick={() => setIsCreatingUser(false)} 
                className="absolute top-4 right-4 p-2 bg-black/20 hover:bg-black/30 rounded-full transition-colors z-10"
              >
                <X className="w-5 h-5"/>
              </button>
              <h3 className="text-xl font-black pr-10">Register New System Profile</h3>
              <p className="text-white/70 text-xs font-bold uppercase tracking-widest mt-1">Initialize account for student or staff</p>
            </div>

            {status.type && (
              <div className="px-8 pt-4 shrink-0">
                <div className={`p-4 rounded-xl flex items-start justify-between text-sm font-bold border animate-in slide-in-from-top-4 duration-200 ${ status.type === 'success' ? 'bg-[#ecfdf5] text-[#065f46] border-[#a7f3d0]' : 'bg-red-50 text-red-700 border-red-200' }`}>
                  <div className="flex items-start gap-2">
                    {status.type === 'success' ? <CheckCircle2 className="w-5 h-5 shrink-0" /> : <AlertCircle className="w-5 h-5 shrink-0" />}
                    <span className="leading-tight">{status.message}</span>
                  </div>
                  <button type="button" onClick={() => setStatus({type: null, message: ''})} className="ml-4 p-1 hover:bg-black/5 rounded shrink-0"><X className="w-4 h-4"/></button>
                </div>
              </div>
            )}
            
            <form onSubmit={handleCreateUser} className="flex-1 min-h-0 p-8 space-y-6 overflow-y-auto">
              {/* Top Login Identity & Credentials Banner */}
              <div className="bg-gradient-to-r from-blue-50/90 via-indigo-50/70 to-slate-50 border border-blue-200 rounded-2xl p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-blue-200/70 pb-3">
                  <div>
                    <h4 className="text-xs font-black text-blue-950 uppercase tracking-wider flex items-center gap-2">
                      <KeyRound className="w-4 h-4 text-blue-700" />
                      <span>1. System Role & Auto-Assigned Login Credentials</span>
                    </h4>
                    <p className="text-[11px] text-slate-600 font-medium mt-0.5">
                      Every user logs in with their Permanent User ID (`STU000001` / `TCH000001` / `ADM000001`) and Initial Password.Both are automatically saved to the Master Credentials List for printing/export.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  <div className="space-y-1">
                    <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest ml-1">System Role *</label>
                    <select 
                      value={newUser.role}
                      onChange={e => setNewUser({...newUser, role: e.target.value as any})}
                      className="w-full bg-white border border-blue-200 rounded-2xl px-5 py-3.5 text-sm font-bold text-gray-800 focus:ring-2 focus:ring-blue-500 transition-all outline-none disabled:opacity-75"
                    >
                      <option value="student">Student</option>
                      <option value="teacher">Teacher</option>
                      <option value="admin" disabled={!isPrimaryAdmin}>Administrator</option>
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-black text-blue-900 uppercase tracking-widest ml-1">
                      Login Username (Permanent User ID — Auto-Generated)
                    </label>
                    <div className="w-full bg-white border border-blue-300 rounded-2xl px-4 py-3 flex items-center justify-between">
                      <div>
                        <span className="font-mono font-black text-sm text-blue-800 block">
                          {newUser.role === 'student'
                            ? 'STU000001 Format (Next Sequential Student ID)'
                            : newUser.role === 'admin'
                            ? 'ADM000001 Format (Next Sequential Admin ID)'
                            : 'TCH000001 Format (Next Sequential Teacher ID)'}
                        </span>
                        <span className="text-[10px] font-bold text-slate-500">
                          Assigned automatically on registration & shown on User Profile / ID Card
                        </span>
                      </div>
                      <BadgeCheck className="w-5 h-5 text-blue-600 shrink-0" />
                    </div>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-1 relative">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest ml-1 flex items-center gap-1">
                      <Lock className="w-3 h-3 text-[#0a3d62]" /> Initial Login Password (Required) *
                    </label>
                    <button
                      type="button"
                      onClick={handleAutoGeneratePassword}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 rounded-lg text-[11px] font-black tracking-wide transition-all border border-amber-300 shadow-xs cursor-pointer active:scale-95"
                      title="Click to automatically create a strong password meeting all criteria"
                    >
                      <KeyRound className="w-3.5 h-3.5 text-amber-600" />
                      <span>Auto-Generate</span>
                    </button>
                  </div>
                  <div className="relative">
                    <input 
                      required
                      type={showTempPassword ? "text" : "password"}
                      value={newUser.password}
                      onChange={e => setNewUser({...newUser, password: e.target.value})}
                      placeholder="Set initial password or click Auto-Generate"
                      className="w-full border-primary text-primary border-gray-100 rounded-2xl px-5 py-4 pr-24 text-sm font-bold text-gray-800 focus:ring-2 focus:ring-blue-500 transition-all border outline-none font-mono"
                    />
                    <div className="absolute inset-y-0 right-0 pr-3 flex items-center gap-1.5">
                      {newUser.password && (
                        <button
                          type="button"
                          onClick={handleCopyPassword}
                          className="p-1.5 text-slate-400 hover:text-[#0a3d62] hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                          title="Copy password to clipboard"
                        >
                          {copiedPassword ? (
                            <span className="flex items-center gap-1 text-[10px] font-black text-emerald-600 bg-emerald-50 px-1.5 py-0.5 rounded">
                              <Check className="w-3.5 h-3.5" /> Copied
                            </span>
                          ) : (
                            <Copy className="w-4 h-4" />
                          )}
                        </button>
                      )}
                      <button 
                        type="button" 
                        onClick={() => setShowTempPassword(!showTempPassword)} 
                        className="p-1.5 text-gray-400 hover:text-blue-600 focus:outline-none rounded-lg cursor-pointer"
                        title={showTempPassword ? "Hide password" : "Show password"}
                      >
                        {showTempPassword ? <EyeOff className="w-4.5 h-4.5" /> : <Eye className="w-4.5 h-4.5" />}
                      </button>
                    </div>
                  </div>
                  <p className="text-[10px] font-bold text-emerald-700 ml-1 mt-1">
                    ✓ This password will be saved in the Credentials List so you can view, print, or export it anytime.
                  </p>
                  
                  {/* Real-time Dynamic Password Strength Checklist */}
                  {newUser.password && (
                    <div className="bg-slate-50 border border-slate-100/65 rounded-xl p-3 mt-1.5 space-y-1.5 text-[11px] font-sans">
                      <div className="flex items-center justify-between">
                        <p className="font-extrabold text-slate-500 text-[9px] uppercase tracking-wider">Password Strength:</p>
                        {newUser.password.length >= 8 &&
                          /[A-Z]/.test(newUser.password) &&
                          /[a-z]/.test(newUser.password) &&
                          /[0-9]/.test(newUser.password) &&
                          /[!@#$%^&*(),.?":{}|<>]/.test(newUser.password) && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-black text-emerald-700 bg-emerald-100/80 px-2 py-0.5 rounded-full">
                              <CheckCircle2 className="w-3 h-3" /> Strong (All Criteria Met)
                            </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest ml-1">
                    {newUser.role === 'student'
                      ? 'Parent / Guardian Email Address (Required for Result & Fee Bill Emails) *'
                      : 'Official / Personal Email Address (Required) *'}
                  </label>
                  <input 
                    required
                    type="email" 
                    value={newUser.email}
                    onChange={e => setNewUser({...newUser, email: e.target.value})}
                    placeholder={newUser.role === 'student' ? 'parent@gmail.com' : 'staff@gmail.com'}
                    className="w-full border-primary text-primary border-gray-100 rounded-2xl px-5 py-4 text-sm font-bold text-gray-800 focus:ring-2 focus:ring-blue-500 transition-all border outline-none"
                  />
                  <p className="text-[10px] font-bold text-gray-400 ml-1 mt-0.5">
                    {newUser.role === 'student'
                      ? 'Siblings of the same parent should use the exact same Parent Email for Sibling Account Merge & Consolidated Bill Emails.'
                      : 'Used for official notifications, OTP verification, and account recovery.'}
                  </p>
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest ml-1">Full Legal Name (Required) *</label>
                  <input 
                    required
                    type="text" 
                    value={newUser.fullName}
                    onChange={e => setNewUser({...newUser, fullName: e.target.value.replace(/\d/g, '')})}
                    placeholder="Enter full legal name"
                    className="w-full border-primary text-primary border-gray-100 rounded-2xl px-5 py-4 text-sm font-bold text-gray-800 focus:ring-2 focus:ring-blue-500 transition-all border outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest ml-1">
                    {newUser.role === 'student' ? 'Parent / Guardian Mobile Number (+977) (Required) *' : 'Contact Mobile Number (+977) (Required) *'}
                  </label>
                  <div className="flex border-primary text-primary border-gray-100 border rounded-2xl overflow-hidden focus-within:ring-2 focus-within:ring-blue-500 transition-all">
                    <div className="px-4 py-4 bg-gray-100 text-gray-500 font-bold text-sm border-r border-gray-200">
                      +977
                    </div>
                    <input 
                      required
                      type="text" 
                      value={newUser.phone}
                      onChange={e => setNewUser({...newUser, phone: e.target.value.replace(/\D/g, '').slice(0, 10)})}
                      placeholder="98********"
                      className="w-full bg-transparent px-5 py-4 text-sm font-bold text-gray-800 outline-none"
                    />
                  </div>
                </div>

                <div className="space-y-1 md:col-span-2">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1 block mb-1">Date of Birth (B.S. Recommended)</label>
                  <NepaliADDatePicker
                    dob={newUser.dob || ''}
                    dobBs={newUser.dobBs || ''}
                    required={true}
                    onChange={(dates) => setNewUser({ ...newUser, dob: dates.dob, dobBs: dates.dobBs })}
                  />
                </div>

                {newUser.role === 'student' && (
                  <>
                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1">Assigned Class (Required for Students) *</label>
                      <input 
                        type="text" 
                        value={newUser.class}
                        onChange={e => setNewUser({...newUser, class: e.target.value})}
                        placeholder="e.g. 10"
                        className="w-full border-primary text-primary border-gray-100 rounded-2xl px-5 py-4 text-sm font-bold text-gray-800 focus:ring-2 focus:ring-blue-500 transition-all border outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1">
                        Class Roll Number (Optional)
                      </label>
                      <input 
                        type="text" 
                        value={newUser.rollNumber || ''}
                        onChange={e => setNewUser({ ...newUser, rollNumber: e.target.value, rollNo: e.target.value })}
                        placeholder="e.g. 1, 2, 24"
                        className="w-full border-primary text-primary border-gray-100 rounded-2xl px-5 py-4 text-sm font-bold text-gray-800 focus:ring-2 focus:ring-blue-500 transition-all border outline-none font-mono"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1">Section (Optional)</label>
                      <input 
                        type="text" 
                        value={newUser.section}
                        onChange={e => setNewUser({...newUser, section: e.target.value})}
                        placeholder="e.g. A"
                        className="w-full border-primary text-primary border-gray-100 rounded-2xl px-5 py-4 text-sm font-bold text-gray-800 focus:ring-2 focus:ring-blue-500 transition-all border outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1">
                        EMIS Number (Required for Students) *
                      </label>
                      <input 
                        required
                        type="text" 
                        value={newUser.emisNumber}
                        onChange={e => setNewUser({...newUser, emisNumber: e.target.value})}
                        placeholder="Enter Government EMIS number"
                        className="w-full border-primary text-primary border-gray-100 rounded-2xl px-5 py-4 text-sm font-bold text-gray-800 focus:ring-2 focus:ring-blue-500 transition-all border outline-none font-mono"
                      />
                      <p className="text-[10px] font-bold text-gray-400 ml-1 mt-0.5">
                        Mandatory government EMIS code. Must be strictly unique across all students.
                      </p>
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1">Father's Name (Required) *</label>
                      <input 
                        required
                        type="text" 
                        value={newUser.fatherName}
                        onChange={e => setNewUser({...newUser, fatherName: e.target.value.replace(/\d/g, '')})}
                        placeholder="Enter father's name"
                        className="w-full border-primary text-primary border-gray-100 rounded-2xl px-5 py-4 text-sm font-bold text-gray-800 focus:ring-2 focus:ring-blue-500 transition-all border outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1">Mother's Name (Required) *</label>
                      <input 
                        required
                        type="text" 
                        value={newUser.motherName}
                        onChange={e => setNewUser({...newUser, motherName: e.target.value.replace(/\d/g, '')})}
                        placeholder="Enter mother's name"
                        className="w-full border-primary text-primary border-gray-100 rounded-2xl px-5 py-4 text-sm font-bold text-gray-800 focus:ring-2 focus:ring-blue-500 transition-all border outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1">Guardian / Parent's Name (Required) *</label>
                      <input 
                        required
                        type="text" 
                        value={newUser.guardianName}
                        onChange={e => setNewUser({...newUser, guardianName: e.target.value.replace(/\d/g, '')})}
                        placeholder="Enter parent's name"
                        className="w-full border-primary text-primary border-gray-100 rounded-2xl px-5 py-4 text-sm font-bold text-gray-800 focus:ring-2 focus:ring-blue-500 transition-all border outline-none"
                      />
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 md:col-span-2">
                        <div className="space-y-1">
                            <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">Gender</label>
                            <select 
                            value={newUser.gender}
                            onChange={e => setNewUser({...newUser, gender: e.target.value})}
                            className="w-full border-primary text-primary border-gray-100 rounded-2xl px-5 py-4 text-sm font-bold text-gray-800 focus:ring-2 focus:ring-blue-500 transition-all border outline-none"
                            >
                            <option value="">Select Gender</option>
                            <option value="Male">Male</option>
                            <option value="Female">Female</option>
                            <option value="Other">Other</option>
                            </select>
                        </div>
                        <div className="space-y-1">
                            <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">Disability Status</label>
                            <select 
                            value={newUser.disability}
                            onChange={e => setNewUser({...newUser, disability: e.target.value})}
                            className="w-full border-primary text-primary border-gray-100 rounded-2xl px-5 py-4 text-sm font-bold text-gray-800 focus:ring-2 focus:ring-blue-500 transition-all border outline-none"
                            >
                            <option value="">Select Status</option>
                            <option value="No">No</option>
                            <option value="Visual">Visual</option>
                            <option value="Hearing">Hearing</option>
                            <option value="Physical">Physical</option>
                            <option value="Other">Other</option>
                            </select>
                        </div>
                    </div>
                  </>
                )}
                <div className="space-y-1 md:col-span-2">
                  <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1">
                    Permanent Address {newUser.role === 'student' ? '(Required) *' : '(Optional)'}
                  </label>
                  <input 
                    type="text" 
                    required={newUser.role === 'student'}
                    value={newUser.address}
                    onChange={e => setNewUser({...newUser, address: e.target.value})}
                    placeholder="Enter permanent address (e.g. Karjanha-03, Siraha)"
                    className="w-full border-primary text-primary border-gray-100 rounded-2xl px-5 py-4 text-sm font-bold text-gray-800 focus:ring-2 focus:ring-blue-500 transition-all border outline-none"
                  />
                </div>
              </div>

              {newUser.role === 'teacher' && (
                <div className="space-y-6 bg-blue-50/40 border border-blue-100/60 p-6 rounded-2xl md:col-span-2">
                  <div className="flex items-center justify-between border-b border-blue-100 pb-3">
                    <p className="text-xs font-black text-blue-900 uppercase tracking-wider flex items-center gap-1.5">
                      👨‍🏫 Teacher Faculty Details & Exact Teaching Assignments
                    </p>
                    <span className="text-[10px] bg-blue-100 text-blue-800 font-black px-2.5 py-0.5 rounded-full">
                      {newUser.teachingAssignments?.length || 0} Assignment(s)
                    </span>
                  </div>

                  {/* Professional Faculty Details */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest pl-1">Designation</label>
                      <input
                        type="text"
                        value={newUser.designation}
                        onChange={e => setNewUser({ ...newUser, designation: e.target.value })}
                        placeholder="e.g. Teacher / Faculty"
                        className="w-full border-primary text-primary border-gray-100 rounded-2xl px-4 py-3 text-sm font-bold text-gray-800 bg-white border outline-none"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest pl-1">Department</label>
                      <input
                        type="text"
                        value={newUser.department}
                        onChange={e => setNewUser({ ...newUser, department: e.target.value })}
                        placeholder="e.g. Academics"
                        className="w-full border-primary text-primary border-gray-100 rounded-2xl px-4 py-3 text-sm font-bold text-gray-800 bg-white border outline-none"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest pl-1">Educational Qualification</label>
                      <input
                        type="text"
                        value={newUser.qualification}
                        onChange={e => setNewUser({ ...newUser, qualification: e.target.value })}
                        placeholder="e.g. B.Ed, M.Sc"
                        className="w-full border-primary text-primary border-gray-100 rounded-2xl px-4 py-3 text-sm font-bold text-gray-800 bg-white border outline-none"
                      />
                    </div>
                  </div>

                  {/* Main Subject & Primary Class Teacher */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-blue-100/60">
                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest pl-1 flex items-center justify-between">
                        <span>Main / Specialization Subject</span>
                        <span className="text-[9px] text-gray-400 font-normal">Informational</span>
                      </label>
                      <select
                        value={newUser.mainSubject}
                        onChange={e => setNewUser({ ...newUser, mainSubject: e.target.value, specialization: e.target.value })}
                        className="w-full border-primary text-primary border-gray-100 rounded-2xl px-4 py-3.5 text-sm font-bold text-gray-800 bg-white border outline-none"
                      >
                        <option value="">-- Select Main Subject --</option>
                        {Array.from(new Set([...STANDARD_SUBJECTS, ...customSubjectsList])).map(subj => (
                          <option key={subj} value={subj}>{subj}</option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest pl-1">Primary Class Teacher Of</label>
                      <select
                        value={newUser.primaryClassTeacher || newUser.class || ''}
                        onChange={e => {
                          const val = e.target.value;
                          setNewUser({ ...newUser, class: val, primaryClassTeacher: val });
                        }}
                        className="w-full border-primary text-primary border-gray-100 rounded-2xl px-4 py-3.5 text-sm font-bold text-gray-800 bg-white border outline-none"
                      >
                        <option value="">-- No Primary Class --</option>
                        {TEACHER_CLASSES.map(cls => (
                          <option key={cls} value={cls}>{cls === 'Play Group' || cls === 'Nursery' || cls === 'LKG' || cls === 'UKG' ? cls : `Class ${cls}`}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Exact Teaching Assignments Builder */}
                  <div className="space-y-4 pt-3 border-t border-blue-100/60">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-black text-indigo-900 uppercase tracking-wider flex items-center gap-1.5">
                        <Plus className="w-4 h-4 text-indigo-600" /> Exact Teaching Assignments (Teacher + Class + Subject)
                      </p>
                      <button
                        type="button"
                        onClick={() => setNewShowBulk(!newShowBulk)}
                        className="text-xs font-bold text-indigo-600 hover:text-indigo-800 bg-indigo-50 hover:bg-indigo-100 px-3 py-1.5 rounded-xl border border-indigo-200 flex items-center gap-1.5 cursor-pointer transition-colors"
                      >
                        <Layers className="w-3.5 h-3.5" />
                        {newShowBulk ? 'Close Bulk Assign' : 'Bulk Assign Subject'}
                      </button>
                    </div>

                    {/* Bulk Assign Tool */}
                    {newShowBulk ? (
                      <div className="bg-indigo-50/70 p-5 rounded-2xl border border-indigo-200 space-y-4">
                        <p className="text-xs font-bold text-indigo-950">Assign One Subject Across Multiple Classes in One Click:</p>
                        <div className="space-y-1">
                          <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest">Select Subject</label>
                          <select
                            value={newBulkSubject}
                            onChange={e => setNewBulkSubject(e.target.value)}
                            className="w-full border border-indigo-200 rounded-xl px-4 py-2.5 text-xs font-bold bg-white"
                          >
                            {Array.from(new Set([...STANDARD_SUBJECTS, ...customSubjectsList])).map(subj => (
                              <option key={subj} value={subj}>{subj}</option>
                            ))}
                          </select>
                        </div>

                        <div className="space-y-1">
                          <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest">Select Target Classes</label>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-white p-3 rounded-xl border border-indigo-100 max-h-[140px] overflow-y-auto">
                            {TEACHER_CLASSES.map(cls => {
                              const checked = newBulkClasses.includes(cls);
                              return (
                                <label key={cls} className="flex items-center gap-2 text-xs font-bold text-gray-700 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => {
                                      setNewBulkClasses(prev => checked ? prev.filter(c => c !== cls) : [...prev, cls]);
                                    }}
                                    className="rounded text-indigo-600 w-3.5 h-3.5"
                                  />
                                  <span>{cls.startsWith('Class') || cls === 'Play Group' || cls === 'Nursery' || cls === 'LKG' || cls === 'UKG' ? cls : `Class ${cls}`}</span>
                                </label>
                              );
                            })}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            if (!newBulkSubject || newBulkClasses.length === 0) {
                              setStatus({ type: 'error', message: 'Select a subject and at least one class.' });
                              setTimeout(() => setStatus({ type: null, message: '' }), 3000);
                              return;
                            }
                            const res = bulkAssignSubjectToClasses(newUser.teachingAssignments || [], newBulkSubject, newBulkClasses);
                            setNewUser({ ...newUser, teachingAssignments: res.assignments });
                            setNewBulkClasses([]);
                            setNewShowBulk(false);
                            setStatus({ type: 'success', message: `Added ${res.addedCount} new assignment(s) for ${newBulkSubject}.` });
                            setTimeout(() => setStatus({ type: null, message: '' }), 3000);
                          }}
                          className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs py-2.5 rounded-xl shadow-xs cursor-pointer"
                        >
                          Apply Bulk Assignments
                        </button>
                      </div>
                    ) : (
                      /* Individual Add Row */
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 bg-white p-4 rounded-2xl border border-gray-100 items-end">
                        <div className="sm:col-span-4 space-y-1">
                          <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest pl-1">Class</label>
                          <select
                            value={newAssignClass}
                            onChange={e => {
                              const newCls = e.target.value;
                              setNewAssignClass(newCls);
                              const available = getClassConfiguredSubjects(newCls, customSubjectsList);
                              if (!available.includes(newAssignSubject)) {
                                setNewAssignSubject(available[0] || 'Mathematics');
                              }
                            }}
                            className="w-full border border-gray-200 rounded-xl px-3 py-2 text-xs font-bold text-gray-800 bg-white"
                          >
                            {TEACHER_CLASSES.map(cls => (
                              <option key={cls} value={cls}>{cls === 'Play Group' || cls === 'Nursery' || cls === 'LKG' || cls === 'UKG' ? cls : `Class ${cls}`}</option>
                            ))}
                          </select>
                        </div>

                        <div className="sm:col-span-5 space-y-1">
                          <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest pl-1">Configured Subject</label>
                          <select
                            value={newAssignSubject}
                            onChange={e => setNewAssignSubject(e.target.value)}
                            className="w-full border border-gray-200 rounded-xl px-3 py-2 text-xs font-bold text-gray-800 bg-white"
                          >
                            {getClassConfiguredSubjects(newAssignClass, customSubjectsList).map(subj => (
                              <option key={subj} value={subj}>{subj}</option>
                            ))}
                          </select>
                        </div>

                        <div className="sm:col-span-3">
                          <button
                            type="button"
                            onClick={() => {
                              if (!newAssignClass || !newAssignSubject) return;
                              const res = addTeachingAssignment(newUser.teachingAssignments || [], {
                                class: newAssignClass,
                                subject: newAssignSubject,
                                section: newAssignSection || 'All'
                              });
                              if (!res.success) {
                                setStatus({ type: 'error', message: res.error || 'Duplicate assignment rejected.' });
                                setTimeout(() => setStatus({ type: null, message: '' }), 3500);
                                return;
                              }
                              setNewUser({ ...newUser, teachingAssignments: res.assignments });
                            }}
                            className="w-full bg-blue-600 hover:bg-blue-700 text-white text-xs font-black py-2.5 rounded-xl transition-colors cursor-pointer shadow-xs"
                          >
                            + Add
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Custom Subject Addition */}
                    <div className="flex gap-2">
                      <input
                        type="text"
                        placeholder="Add Custom Subject to School Curriculum"
                        value={newCustomSubject}
                        onChange={e => setNewCustomSubject(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            const val = newCustomSubject.trim();
                            if (val) {
                              createCustomSubject({ name: val, targetClass: newAssignClass }).catch(() => {});
                              if (!customSubjectsList.includes(val)) {
                                setCustomSubjectsList(prev => [...prev, val]);
                              }
                              setNewAssignSubject(val);
                              setNewCustomSubject('');
                            }
                          }
                        }}
                        className="flex-1 text-xs border border-gray-200 rounded-xl px-4 py-2 font-bold bg-white"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const val = newCustomSubject.trim();
                          if (val) {
                            createCustomSubject({ name: val, targetClass: newAssignClass }).catch(() => {});
                            if (!customSubjectsList.includes(val)) {
                              setCustomSubjectsList(prev => [...prev, val]);
                            }
                            setNewAssignSubject(val);
                            setNewCustomSubject('');
                          }
                        }}
                        className="bg-gray-100 hover:bg-gray-200 text-gray-800 text-[11px] font-extrabold px-4 py-2 rounded-xl uppercase cursor-pointer"
                      >
                        + Custom
                      </button>
                    </div>

                    {/* Current Authoritative Teaching Assignments */}
                    <div className="space-y-2 pt-2">
                      <label className="text-[10px] font-black text-gray-500 uppercase tracking-widest pl-1 block">
                        Assigned Teaching Roles ({newUser.teachingAssignments?.length || 0})
                      </label>
                      {newUser.teachingAssignments && newUser.teachingAssignments.length > 0 ? (
                        <div className="space-y-2 max-h-[200px] overflow-y-auto pr-1">
                          {Object.entries(groupAssignmentsByClass(newUser.teachingAssignments)).map(([cls, items]) => (
                            <div key={cls} className="bg-white p-3 rounded-2xl border border-blue-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shadow-2xs">
                              <span className="text-xs font-black text-blue-900 bg-blue-50 px-3 py-1 rounded-lg border border-blue-200">
                                {cls.startsWith('Class') || cls === 'Play Group' || cls === 'Nursery' || cls === 'LKG' || cls === 'UKG' ? cls : `Class ${cls}`}
                              </span>
                              <div className="flex flex-wrap gap-1.5 items-center">
                                {items.map((assign, idx) => (
                                  <span key={idx} className="bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs font-bold px-2.5 py-1 rounded-lg flex items-center gap-1.5">
                                    {assign.subject}
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const updated = removeTeachingAssignment(newUser.teachingAssignments || [], assign);
                                        setNewUser({ ...newUser, teachingAssignments: updated });
                                      }}
                                      title="Remove assignment"
                                      className="text-red-500 hover:text-red-700 font-black hover:bg-red-50 p-0.5 rounded cursor-pointer"
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  </span>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="p-4 bg-white rounded-2xl border border-dashed border-gray-300 text-center text-xs text-gray-500 font-medium">
                          No teaching assignments configured yet. Add individual or bulk assignments above.
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {newUser.role === 'student' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-1">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">Transportation Facility</label>
                      <select 
                        value={newUser.hasTransportation || 'No'}
                        onChange={e => {
                          const val = e.target.value;
                          setNewUser({
                            ...newUser, 
                            hasTransportation: val,
                            transportRoute: val === 'No' ? '' : (newUser.transportRoute || 'Karjanha/Bastipur'),
                            transportFee: val === 'No' ? 0 : (newUser.transportFee || 400)
                          });
                        }}
                        className="w-full border-primary text-primary border-gray-100 rounded-2xl px-5 py-4 text-sm font-bold text-gray-800 focus:ring-2 focus:ring-blue-500 transition-all border outline-none appearance-none"
                      >
                        <option value="No">No</option>
                        <option value="Yes">Yes</option>
                      </select>
                    </div>

                    {newUser.hasTransportation === 'Yes' && (
                      <div className="space-y-1">
                        <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest pl-1">Transport Destination</label>
                        <select 
                          value={newUser.transportRoute || 'Karjanha/Bastipur'}
                          onChange={e => {
                            const routeName = e.target.value;
                            let f = 400;
                            if (routeName === 'Betaha') f = 500;
                            else if (['Thalha', 'Simara/Mareba (South)', 'Simara/Mareba (North)', 'Manharwa'].includes(routeName)) f = 600;
                            setNewUser({
                              ...newUser,
                              transportRoute: routeName,
                              transportFee: f
                            });
                          }}
                          className="w-full border-primary text-primary border-gray-100 rounded-2xl px-5 py-4 text-sm font-bold text-gray-800 focus:ring-2 focus:ring-blue-500 transition-all border outline-none appearance-none"
                        >
                          <option value="Karjanha/Bastipur">Karjanha/Bastipur (NRs. 400)</option>
                          <option value="Badahara Mirchaiya">Badahara Mirchaiya (NRs. 400)</option>
                          <option value="Bagaha/Bhulkiya">Bagaha/Bhulkiya (NRs. 400)</option>
                          <option value="Betaha">Betaha (NRs. 500)</option>
                          <option value="Thalha">Thalha (NRs. 600)</option>
                          <option value="Simara/Mareba (South)">Simara/Mareba (South) (NRs. 600)</option>
                          <option value="Simara/Mareba (North)">Simara/Mareba (North) (NRs. 600)</option>
                          <option value="Manharwa">Manharwa (NRs. 600)</option>
                        </select>
                      </div>
                    )}


                  </div>
                </div>
              )}

              <div className="flex gap-4 pt-4">
                <button 
                  type="button"
                  onClick={() => setIsCreatingUser(false)} 
                  className="flex-1 py-4 text-sm font-bold text-gray-500 hover:bg-gray-100 rounded-2xl transition-colors disabled:opacity-50"
                  disabled={isCreating}
                >
                  Cancel
                </button>
                <button 
                  type="submit"
                  disabled={isCreating}
                  className="flex-1 py-4 text-sm font-black bg-primary text-white rounded-2xl shadow-lg hover:bg-primary-dark transition-transform active:scale-95 disabled:opacity-70"
                >
                  {isCreating ? 'Creating...' : 'Initialize User Account'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}
      {/* Delete Confirmation Modal */}
      {userToDelete && createPortal(
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-md overflow-hidden flex flex-col animate-in zoom-in-95 duration-200">
            <div className="bg-red-50 p-6 flex flex-col items-center border-b border-red-100">
              <div className="w-16 h-16 bg-red-100 text-red-600 rounded-full flex items-center justify-center mb-4">
                <AlertCircle className="w-8 h-8" />
              </div>
              <h3 className="text-xl font-black text-gray-900 text-center">Delete User Account</h3>
              <p className="text-sm font-medium text-gray-600 text-center mt-2">
                Are you sure you want to permanently delete the profile for <strong>{userToDelete.name}</strong>?
              </p>
            </div>
            <div className="p-6 space-y-4">
              {userToDelete.role === 'student' && (
                <div className="bg-amber-50 p-4 rounded-xl text-xs font-bold text-amber-800 border border-amber-100/70">
                  ⚠️ Note: Deleting a student user will remove their login and system access profile. Active ledger records (such as remit bills or results) will remain in place to maintain academic & audit trail consistency.
                </div>
              )}
              <div className="bg-red-50/50 p-4 rounded-xl text-xs font-bold text-red-800 text-center border border-red-100 relative">
                 <Lock className="w-4 h-4 text-red-400 absolute top-4 left-4" />
                 <span className="ml-4">To confirm deletion, type <strong>DELETE</strong> below.</span>
              </div>
              <input
                type="text"
                placeholder="Type DELETE here"
                value={deleteConfirmationText}
                onChange={(e) => setDeleteConfirmationText(e.target.value.toUpperCase())}
                className="w-full px-4 py-3 bg-white border border-gray-200 rounded-xl text-center font-black tracking-widest text-red-600 focus:outline-none focus:ring-2 focus:ring-red-500/20 uppercase placeholder:text-gray-300 placeholder:font-normal placeholder:tracking-normal placeholder:text-sm"
              />
            </div>
            <div className="p-6 pt-0 flex flex-col sm:flex-row gap-3">
              <button 
                onClick={() => {
                  setUserToDelete(null);
                  setDeleteConfirmationText('');
                }}
                className="flex-1 py-3 text-sm font-bold text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-xl transition-colors"
              >
                Cancel
              </button>
              <button 
                onClick={confirmDeleteUser}
                disabled={deleteConfirmationText !== 'DELETE'}
                className="flex-1 py-3 text-sm font-black text-white bg-red-500 hover:bg-red-600 rounded-xl transition-colors shadow-sm shadow-red-200 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Delete Profile
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Admin 1-Click Set / Reset System Password Modal */}
      {passwordResetTarget && createPortal(
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[120] flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl shadow-2xl w-full max-w-md overflow-hidden flex flex-col animate-in zoom-in-95 duration-200">
            <div className="bg-gradient-to-r from-blue-700 to-indigo-700 p-6 text-white relative">
              <h3 className="text-lg font-black flex items-center gap-2">
                <KeyRound className="w-5 h-5 text-amber-300" />
                Issue / Reset User Password
              </h3>
              <p className="text-xs text-blue-100 mt-1">
                Generate a strong system password for <strong>{passwordResetTarget.fullName || passwordResetTarget.name}</strong>
              </p>
              <button
                type="button"
                onClick={() => setPasswordResetTarget(null)}
                className="absolute top-5 right-5 p-1.5 bg-white/10 hover:bg-white/20 rounded-full cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-xs space-y-1">
                <div className="flex justify-between">
                  <span className="text-slate-500 font-semibold">User Name:</span>
                  <span className="font-bold text-slate-900">{passwordResetTarget.fullName || passwordResetTarget.name}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 font-semibold">Permanent Login User ID:</span>
                  <span className="font-mono font-black text-blue-700">
                    {passwordResetTarget.role === 'student'
                      ? (passwordResetTarget.permanentStudentId || passwordResetTarget.studentId || 'N/A')
                      : passwordResetTarget.role === 'admin'
                      ? (passwordResetTarget.permanentAdminId || passwordResetTarget.adminId || 'ADM000001')
                      : (passwordResetTarget.permanentTeacherId || passwordResetTarget.teacherId || 'N/A')}
                  </span>
                </div>
                {passwordResetTarget.familyId && (
                  <div className="pt-1.5 mt-1.5 border-t border-slate-200 text-blue-700 font-bold">
                    ✓ Family Linked ({passwordResetTarget.familyId}): Updating this password will automatically synchronize across all linked sibling accounts.
                  </div>
                )}
              </div>

              <div>
                <label className="block text-[11px] font-black text-slate-600 uppercase tracking-wider mb-1.5">
                  System-Generated Strong Password
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={adminNewPassword}
                    onChange={(e) => setAdminNewPassword(e.target.value)}
                    className="flex-1 px-3.5 py-2.5 border border-slate-300 rounded-xl font-mono font-black text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setAdminNewPassword(generateStrongSystemPassword(10));
                      setCopiedResetPassword(false);
                    }}
                    className="px-3 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
                    title="Generate another strong password"
                  >
                    Regenerate
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(adminNewPassword);
                      setCopiedResetPassword(true);
                      setTimeout(() => setCopiedResetPassword(false), 2000);
                    }}
                    className="px-3 py-2.5 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded-xl text-xs font-bold flex items-center gap-1 cursor-pointer"
                  >
                    {copiedResetPassword ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                    <span>{copiedResetPassword ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <p className="text-[11px] text-slate-500 mt-1.5">
                  Contains uppercase, lowercase, numbers, and special characters for high account security.
                </p>
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setPasswordResetTarget(null)}
                  className="flex-1 py-3 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isUpdatingPassword || adminNewPassword.trim().length < 8}
                  onClick={async () => {
                    setIsUpdatingPassword(true);
                    try {
                      const res = await executeAdminSetUserPassword(
                        passwordResetTarget.id,
                        adminNewPassword.trim(),
                        true
                      );
                      setStatus({
                        type: 'success',
                        message:
                          res.updatedCount > 1
                            ? `Password updated and synchronized across ${res.updatedCount} linked sibling accounts!`
                            : `Password updated successfully for ${passwordResetTarget.fullName || 'user'}!`,
                      });
                      setPasswordResetTarget(null);
                    } catch (err: any) {
                      setStatus({ type: 'error', message: err.message || 'Failed to update password.' });
                    } finally {
                      setIsUpdatingPassword(false);
                      setTimeout(() => setStatus({ type: null, message: '' }), 5000);
                    }
                  }}
                  className="flex-1 py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-black shadow-md disabled:opacity-50 cursor-pointer"
                >
                  {isUpdatingPassword ? 'Applying...' : 'Save & Apply Password'}
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Sibling Account Merge Modal */}
      {isMergeSiblingsOpen && (() => {
        const getGuardianName = (u?: UserProfile | null) =>
          String(u?.guardianName || u?.fatherName || '').trim();
        const getGuardianEmail = (u?: UserProfile | null) =>
          String(u?.guardianEmail || u?.parentEmail || u?.email || '').trim().toLowerCase();

        const selectedStudentObjs = selectedSiblingUids
          .map((uid) => usersList.find((u) => u.id === uid))
          .filter(Boolean) as UserProfile[];

        const firstSelected = selectedStudentObjs[0] || null;
        const firstGuardianNameNorm = getGuardianName(firstSelected)
          .toLowerCase()
          .replace(/\s+/g, ' ');
        const firstGuardianEmailNorm = getGuardianEmail(firstSelected);

        let mergeValidation: {
          valid: boolean;
          errorMessage: string;
          matchedGuardianName?: string;
          matchedGuardianEmail?: string;
          mismatchedStudent?: UserProfile;
        } = { valid: true, errorMessage: '' };

        if (selectedStudentObjs.length >= 2) {
          for (const stu of selectedStudentObjs) {
            const gName = getGuardianName(stu);
            const gEmail = getGuardianEmail(stu);
            const stuCode = stu.permanentStudentId || stu.studentId || stu.id;

            if (!gName || gName.toLowerCase() === 'not specified') {
              mergeValidation = {
                valid: false,
                errorMessage: `Cannot merge: Parent / Guardian Name is missing for "${stu.fullName || stu.name}" (${stuCode}). Both Parent Name and Parent Email must match across all siblings.`,
                mismatchedStudent: stu,
              };
              break;
            }
            if (!gEmail || !gEmail.includes('@')) {
              mergeValidation = {
                valid: false,
                errorMessage: `Cannot merge: Parent / Guardian Email is missing for "${stu.fullName || stu.name}" (${stuCode}). Both Parent Name and Parent Email must match across all siblings.`,
                mismatchedStudent: stu,
              };
              break;
            }
          }

          if (mergeValidation.valid && firstSelected) {
            for (let i = 1; i < selectedStudentObjs.length; i++) {
              const stu = selectedStudentObjs[i];
              const gNameNorm = getGuardianName(stu).toLowerCase().replace(/\s+/g, ' ');
              const gEmailNorm = getGuardianEmail(stu);
              const nameMatches = gNameNorm === firstGuardianNameNorm;
              const emailMatches = gEmailNorm === firstGuardianEmailNorm;

              if (!nameMatches && !emailMatches) {
                mergeValidation = {
                  valid: false,
                  errorMessage: `Parent Name & Parent Email Mismatch: "${firstSelected.fullName || firstSelected.name}" (Guardian: "${getGuardianName(firstSelected)}", Email: "${firstGuardianEmailNorm}") and "${stu.fullName || stu.name}" (Guardian: "${getGuardianName(stu)}", Email: "${gEmailNorm}") do not share the same parent details. Both Parent Name and Parent Email must match to merge sibling accounts.`,
                  mismatchedStudent: stu,
                };
                break;
              } else if (!nameMatches) {
                mergeValidation = {
                  valid: false,
                  errorMessage: `Parent / Guardian Name Mismatch: "${firstSelected.fullName || firstSelected.name}" has Guardian "${getGuardianName(firstSelected)}", whereas "${stu.fullName || stu.name}" has Guardian "${getGuardianName(stu)}". Both Parent Name and Parent Email must match.`,
                  mismatchedStudent: stu,
                };
                break;
              } else if (!emailMatches) {
                mergeValidation = {
                  valid: false,
                  errorMessage: `Parent / Guardian Email Mismatch: "${firstSelected.fullName || firstSelected.name}" has Parent Email "${firstGuardianEmailNorm}", whereas "${stu.fullName || stu.name}" has Parent Email "${gEmailNorm}". Different parent emails cannot be merged.`,
                  mismatchedStudent: stu,
                };
                break;
              }
            }
          }

          if (mergeValidation.valid && firstSelected) {
            mergeValidation.matchedGuardianName = getGuardianName(firstSelected);
            mergeValidation.matchedGuardianEmail = firstGuardianEmailNorm;
          }
        }

        return createPortal(
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[120] flex items-center justify-center p-4 animate-in fade-in duration-200">
            <div className="bg-white rounded-3xl shadow-2xl w-full max-w-3xl max-h-[90vh] overflow-hidden flex flex-col animate-in zoom-in-95 duration-200">
              <div className="bg-gradient-to-r from-blue-800 via-blue-700 to-indigo-700 p-6 text-white relative">
                <h3 className="text-xl font-black flex items-center gap-2.5">
                  <Layers className="w-6 h-6 text-sky-300" />
                  <span>Merge Sibling Accounts</span>
                </h3>
                <p className="text-xs text-blue-100 mt-1">
                  Link 2 or more student accounts of the same parent (verified by matching Parent/Guardian Name and Parent Email) under one shared Family Password. Each student retains their own Permanent Student ID (STU000001).
                </p>
                <button
                  type="button"
                  onClick={() => setIsMergeSiblingsOpen(false)}
                  className="absolute top-6 right-6 p-2 bg-white/10 hover:bg-white/20 rounded-full cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 overflow-y-auto space-y-5 flex-1 custom-scrollbar">
                {/* Step 1: Select 2+ Existing Student Accounts */}
                <div>
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
                    <label className="text-xs font-black text-slate-700 uppercase tracking-wider">
                      1. Search & Select Sibling Student Accounts ({selectedSiblingUids.length} Selected)
                    </label>
                    <div className="relative w-full sm:w-72">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={siblingSearchQuery}
                        onChange={(e) => setSiblingSearchQuery(e.target.value)}
                        placeholder="Search by Name, STU-ID, Parent Name or Email..."
                        className="w-full pl-9 pr-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500/20"
                      />
                    </div>
                  </div>

                  <div className="border border-slate-200 rounded-2xl max-h-60 overflow-y-auto divide-y divide-slate-100">
                    {usersList
                      .filter((u) => u.role === 'student' && !u.deleted && u.status !== 'DELETED')
                      .filter((u) => {
                        if (!siblingSearchQuery.trim()) return true;
                        const q = siblingSearchQuery.toLowerCase();
                        const sId = (u.permanentStudentId || u.studentId || '').toLowerCase();
                        const name = (u.fullName || u.name || '').toLowerCase();
                        const parent = getGuardianName(u).toLowerCase();
                        const parentMail = getGuardianEmail(u);
                        const cls = (u.class || '').toLowerCase();
                        return (
                          sId.includes(q) ||
                          name.includes(q) ||
                          parent.includes(q) ||
                          parentMail.includes(q) ||
                          cls.includes(q)
                        );
                      })
                      .slice(0, 60)
                      .map((stu) => {
                        const stuId = stu.permanentStudentId || stu.studentId || 'N/A';
                        const isChecked = selectedSiblingUids.includes(stu.id);
                        const stuGName = getGuardianName(stu);
                        const stuGEmail = getGuardianEmail(stu);
                        const matchesFirstSelected =
                          firstSelected &&
                          stu.id !== firstSelected.id &&
                          firstGuardianNameNorm.length > 0 &&
                          firstGuardianEmailNorm.length > 0 &&
                          stuGName.toLowerCase().replace(/\s+/g, ' ') === firstGuardianNameNorm &&
                          stuGEmail === firstGuardianEmailNorm;

                        return (
                          <div
                            key={stu.id}
                            onClick={() => {
                              setSelectedSiblingUids((prev) => {
                                const next = prev.includes(stu.id)
                                  ? prev.filter((id) => id !== stu.id)
                                  : [...prev, stu.id];
                                if (next.length > 0 && !next.includes(primarySiblingUid)) {
                                  setPrimarySiblingUid(next[0]);
                                } else if (next.length === 0) {
                                  setPrimarySiblingUid('');
                                }
                                return next;
                              });
                            }}
                            className={`p-3 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                              isChecked ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                            }`}
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() => {}}
                                className="w-4 h-4 text-blue-600 rounded border-slate-300"
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-xs font-black text-slate-900">
                                    {stu.fullName || stu.name}
                                  </span>
                                  <span className="text-[11px] font-mono font-black text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded">
                                    {stuId}
                                  </span>
                                  <span className="text-[11px] font-bold text-emerald-700">
                                    Class {stu.class || '-'}{' '}
                                    {stu.rollNumber || stu.rollNo
                                      ? `(Roll ${stu.rollNumber || stu.rollNo})`
                                      : ''}
                                  </span>
                                  {matchesFirstSelected && (
                                    <span className="text-[10px] font-black text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
                                      Matching Parent & Email
                                    </span>
                                  )}
                                  {stu.familyId && (
                                    <span className="text-[10px] font-black text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                                      Merged: {stu.familyId}
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11px] text-slate-600 truncate mt-0.5">
                                  Guardian:{' '}
                                  <strong className={stuGName ? 'text-slate-800' : 'text-rose-600'}>
                                    {stuGName || 'Not specified'}
                                  </strong>{' '}
                                  • Parent Email:{' '}
                                  <strong className={stuGEmail ? 'text-blue-700 font-mono' : 'text-rose-600'}>
                                    {stuGEmail || 'Not specified'}
                                  </strong>{' '}
                                  • Phone: {stu.phone || '-'}
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setIsMergeSiblingsOpen(false);
                                  setEditingUser(stu);
                                }}
                                className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-[10px] font-bold cursor-pointer"
                                title="Edit Guardian Name or Parent Email for this student"
                              >
                                Edit Parent Info
                              </button>
                              {stu.familyId && (
                                <button
                                  type="button"
                                  onClick={async (e) => {
                                    e.stopPropagation();
                                    if (
                                      !(await showAppConfirm(
                                        `Unlink ${stu.fullName || stuId} from Family Group ${stu.familyId}?`
                                      ))
                                    )
                                      return;
                                    try {
                                      await executeAdminUnmergeSibling(stu.id);
                                      setStatus({
                                        type: 'success',
                                        message: `Unlinked ${stu.fullName || stuId} from sibling family group.`,
                                      });
                                    } catch (err: any) {
                                      setStatus({
                                        type: 'error',
                                        message: err.message || 'Failed to unlink sibling.',
                                      });
                                    }
                                  }}
                                  className="px-2.5 py-1 bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 rounded-lg text-[10px] font-black uppercase cursor-pointer"
                                >
                                  Unlink
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                  </div>
                </div>

                {/* Live Validation Status Banner (Parent Name + Parent Email Primary Key) */}
                {selectedSiblingUids.length >= 2 && (
                  <div>
                    {!mergeValidation.valid ? (
                      <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-rose-800">
                        <div className="flex items-start gap-2.5">
                          <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                          <div className="text-xs">
                            <p className="font-black uppercase tracking-wider text-rose-900">
                              Parent Name & Parent Email Verification Failed
                            </p>
                            <p className="font-semibold mt-0.5 leading-relaxed">
                              {mergeValidation.errorMessage}
                            </p>
                          </div>
                        </div>
                        {mergeValidation.mismatchedStudent && (
                          <button
                            type="button"
                            onClick={() => {
                              const target = mergeValidation.mismatchedStudent!;
                              setIsMergeSiblingsOpen(false);
                              setEditingUser(target);
                            }}
                            className="px-3 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-[11px] font-black shrink-0 cursor-pointer"
                          >
                            Edit {mergeValidation.mismatchedStudent.fullName || 'Student'} →
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-2xl flex items-center gap-2.5 text-emerald-900 text-xs">
                        <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                        <div>
                          <p className="font-black uppercase tracking-wider text-[11px] text-emerald-800">
                            Parent Identity Verified (Primary Key Matched)
                          </p>
                          <p className="font-semibold">
                            Guardian Name: <strong>{mergeValidation.matchedGuardianName}</strong> •
                            Parent Email:{' '}
                            <strong className="font-mono">
                              {mergeValidation.matchedGuardianEmail}
                            </strong>
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Step 2: Choose Primary Student Account & Shared Family Password */}
                {selectedSiblingUids.length >= 2 && (
                  <div className="bg-blue-50/60 border border-blue-200 rounded-2xl p-4 space-y-4">
                    <div>
                      <label className="block text-xs font-black text-blue-950 uppercase tracking-wider mb-1.5">
                        2. Select Primary Student ID (Default Child on Login)
                      </label>
                      <select
                        value={primarySiblingUid}
                        onChange={(e) => setPrimarySiblingUid(e.target.value)}
                        className="w-full px-3.5 py-2.5 bg-white border border-blue-200 rounded-xl text-xs font-bold text-slate-800"
                      >
                        {selectedSiblingUids.map((uid) => {
                          const s = usersList.find((u) => u.id === uid);
                          const sId = s?.permanentStudentId || s?.studentId || uid;
                          return (
                            <option key={uid} value={uid}>
                              {s?.fullName || s?.name} — {sId} (Class {s?.class || '-'})
                            </option>
                          );
                        })}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-black text-blue-950 uppercase tracking-wider mb-1.5">
                        3. Shared System-Generated Strong Family Password
                      </label>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={sharedFamilyPassword}
                          onChange={(e) => setSharedFamilyPassword(e.target.value)}
                          className="flex-1 min-w-[180px] px-3.5 py-2.5 bg-white border border-blue-300 rounded-xl font-mono font-black text-sm text-slate-900"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setSharedFamilyPassword(generateStrongSystemPassword(10));
                            setCopiedFamilyPassword(false);
                          }}
                          className="px-3.5 py-2.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-xl text-xs font-bold cursor-pointer"
                        >
                          Generate Strong Password
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const selectedDetails = selectedSiblingUids
                              .map((uid) => {
                                const s = usersList.find((u) => u.id === uid);
                                return `${s?.fullName || 'Student'}: ${s?.permanentStudentId || s?.studentId}`;
                              })
                              .join(' | ');
                            navigator.clipboard.writeText(
                              `Shikshantar Academy Linked Sibling Login\nStudent IDs: ${selectedDetails}\nShared Family Password: ${sharedFamilyPassword}`
                            );
                            setCopiedFamilyPassword(true);
                            setTimeout(() => setCopiedFamilyPassword(false), 2500);
                          }}
                          className="px-3.5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          {copiedFamilyPassword ? (
                            <Check className="w-4 h-4" />
                          ) : (
                            <Copy className="w-4 h-4" />
                          )}
                          <span>
                            {copiedFamilyPassword
                              ? 'Copied Credentials'
                              : 'Copy Family Credentials'}
                          </span>
                        </button>
                      </div>
                      <p className="text-[11px] text-blue-800 font-medium mt-1.5">
                        This password will be synchronized across all {selectedSiblingUids.length}{' '}
                        selected sibling accounts so the parent can log in using any child&apos;s
                        Student ID (`STU000001`) with this single password.
                      </p>
                    </div>
                  </div>
                )}
              </div>

              <div className="p-5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setIsMergeSiblingsOpen(false)}
                  className="px-5 py-2.5 bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    selectedSiblingUids.length < 2 ||
                    !mergeValidation.valid ||
                    isMergingSiblings ||
                    sharedFamilyPassword.trim().length < 8
                  }
                  onClick={async () => {
                    if (!mergeValidation.valid) {
                      setStatus({
                        type: 'error',
                        message: mergeValidation.errorMessage,
                      });
                      return;
                    }
                    setIsMergingSiblings(true);
                    try {
                      const res = await executeAdminMergeSiblings({
                        studentUids: selectedSiblingUids,
                        primaryStudentUid: primarySiblingUid || selectedSiblingUids[0],
                        sharedPassword: sharedFamilyPassword.trim(),
                        guardianName: mergeValidation.matchedGuardianName,
                        guardianEmail: mergeValidation.matchedGuardianEmail,
                      });
                      setStatus({
                        type: 'success',
                        message: `Merged ${res.siblings.length} sibling accounts under Family ID ${res.familyId} with synchronized password!`,
                      });
                      setIsMergeSiblingsOpen(false);
                    } catch (err: any) {
                      setStatus({
                        type: 'error',
                        message: err.message || 'Failed to merge sibling accounts.',
                      });
                    } finally {
                      setIsMergingSiblings(false);
                      setTimeout(() => setStatus({ type: null, message: '' }), 5000);
                    }
                  }}
                  className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-black shadow-md disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  {isMergingSiblings
                    ? 'Merging Accounts...'
                    : `Merge ${selectedSiblingUids.length} Sibling Accounts`}
                </button>
              </div>
            </div>
          </div>,
          document.body
        );
      })()}

      {/* Master Login Credentials Directory Sheet Modal (ID & Passwords — Filter, Print, Export CSV) */}
      {isCredentialsSheetOpen &&
        createPortal(
          <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[1300] flex items-center justify-center p-3 sm:p-6">
            <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 max-w-6xl w-full max-h-[92vh] overflow-hidden flex flex-col">
              {/* Header */}
              <div className="p-5 sm:p-6 bg-gradient-to-r from-indigo-700 via-blue-700 to-indigo-800 text-white flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h3 className="text-lg sm:text-xl font-black flex items-center gap-2">
                    <FileText className="w-5 h-5 text-amber-300" />
                    <span>Master Login Credentials Sheet (Permanent User ID &amp; Passwords)</span>
                  </h3>
                  <p className="text-xs text-indigo-100 mt-1">
                    View, issue, print, or download login credentials (`STU000001`, `TCH000001`, `ADM000001`) and passwords for distribution to students, parents, teachers, and admins.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsCredentialsSheetOpen(false)}
                  className="p-2 rounded-full bg-white/15 hover:bg-white/25 text-white cursor-pointer self-end sm:self-auto"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {(() => {
                const getUserCanonicalLoginId = (u: UserProfile) => {
                  const rawId =
                    u.role === 'student'
                      ? u.permanentStudentId || u.studentId || u.id
                      : u.role === 'teacher'
                      ? u.permanentTeacherId || u.teacherId || u.staffId || u.id
                      : u.permanentAdminId || u.adminId || u.staffId || u.id;
                  return normalizePermanentUserId(rawId);
                };

                const filteredCredentialsUsers = usersList
                  .filter((u) => {
                    if (u.status === 'pending') return false;
                    if (credRoleFilter !== 'all' && u.role !== credRoleFilter) return false;
                    if (credRoleFilter === 'student' && credClassFilter !== 'all') {
                      if (String(u.class || '').replace(/^Class\s+/i, '').trim() !== String(credClassFilter).replace(/^Class\s+/i, '').trim()) {
                        return false;
                      }
                    }
                    if (credSearchQuery.trim()) {
                      const q = credSearchQuery.trim().toLowerCase();
                      const uid = getUserCanonicalLoginId(u).toLowerCase();
                      const name = (u.fullName || '').toLowerCase();
                      const guardian = (u.guardianName || '').toLowerCase();
                      const email = (u.guardianEmail || u.parentEmail || u.email || '').toLowerCase();
                      const phone = (u.phone || '').toLowerCase();
                      return (
                        uid.includes(q) ||
                        name.includes(q) ||
                        guardian.includes(q) ||
                        email.includes(q) ||
                        phone.includes(q)
                      );
                    }
                    return true;
                  })
                  .sort((a, b) => {
                    const idA = getUserCanonicalLoginId(a);
                    const idB = getUserCanonicalLoginId(b);
                    return idA.localeCompare(idB);
                  });

                const missingPasswordUsers = filteredCredentialsUsers.filter(
                  (u) => !u.adminIssuedPassword
                );

                const handleExportCredentialsCsv = () => {
                  const headers = [
                    'S.N.',
                    'Full Name',
                    'Role',
                    'Class',
                    'Section',
                    'Roll No',
                    'Guardian Name',
                    'Email Address',
                    'Mobile Phone',
                    'Login User ID (Username)',
                    'Issued System Password',
                  ];
                  const rows = filteredCredentialsUsers.map((u, idx) => [
                    idx + 1,
                    sanitizeCsvCell(u.fullName || ''),
                    sanitizeCsvCell((u.role || '').toUpperCase()),
                    sanitizeCsvCell(u.role === 'student' ? `Class ${u.class || '-'}` : u.designation || '-'),
                    sanitizeCsvCell(u.role === 'student' ? u.section || 'A' : '-'),
                    sanitizeCsvCell(u.role === 'student' ? u.rollNumber || '-' : '-'),
                    sanitizeCsvCell(u.guardianName || '-'),
                    sanitizeCsvCell(u.guardianEmail || u.parentEmail || u.email || '-'),
                    sanitizeCsvCell(u.phone || '-'),
                    sanitizeCsvCell(getUserCanonicalLoginId(u)),
                    sanitizeCsvCell(u.adminIssuedPassword || 'Not Recorded — Click Issue Password'),
                  ]);
                  const csvContent =
                    'data:text/csv;charset=utf-8,\uFEFF' +
                    [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
                  const encodedUri = encodeURI(csvContent);
                  const link = document.createElement('a');
                  link.setAttribute('href', encodedUri);
                  link.setAttribute(
                    'download',
                    `Shikshantar_Credentials_${credRoleFilter.toUpperCase()}_${credClassFilter !== 'all' ? 'Class_' + credClassFilter : 'ALL'}.csv`
                  );
                  document.body.appendChild(link);
                  link.click();
                  document.body.removeChild(link);
                };

                const handlePrintCredentialsSheet = () => {
                  const printArea = document.getElementById('printable-credentials-sheet-table');
                  if (!printArea) return;
                  const iframe = document.createElement('iframe');
                  iframe.style.position = 'fixed';
                  iframe.style.right = '0';
                  iframe.style.bottom = '0';
                  iframe.style.width = '0';
                  iframe.style.height = '0';
                  iframe.style.border = '0';
                  document.body.appendChild(iframe);
                  const docWin = iframe.contentWindow?.document;
                  if (!docWin) return;
                  docWin.open();
                  docWin.write(`
                    <html>
                      <head>
                        <title>Shikshantar Academy - Official Portal Login Credentials Sheet</title>
                        <style>
                          body { font-family: Arial, sans-serif; padding: 24px; color: #0f172a; }
                          h1 { font-size: 20px; margin: 0 0 4px 0; }
                          p { font-size: 12px; color: #475569; margin: 0 0 16px 0; }
                          table { width: 100%; border-collapse: collapse; font-size: 11px; }
                          th, td { border: 1px solid #cbd5e1; padding: 8px 10px; text-align: left; }
                          th { background: #f1f5f9; font-weight: bold; text-transform: uppercase; font-size: 10px; }
                          .mono { font-family: monospace; font-weight: bold; font-size: 12px; }
                        </style>
                      </head>
                      <body>
                        <h1>Shikshantar Academy — Portal Login Credentials Sheet</h1>
                        <p>Filter: Role = ${escapeHtml(credRoleFilter.toUpperCase())} ${credRoleFilter === 'student' && credClassFilter !== 'all' ? '| Class ' + escapeHtml(credClassFilter) : ''} | Total Users: ${filteredCredentialsUsers.length}</p>
                        <table>
                          <thead>
                            <tr>
                              <th>S.N.</th>
                              <th>Full Name</th>
                              <th>Role / Class &amp; Roll</th>
                              <th>Guardian &amp; Contact</th>
                              <th>Login User ID (Username)</th>
                              <th>Issued Password</th>
                            </tr>
                          </thead>
                          <tbody>
                            ${filteredCredentialsUsers
                              .map(
                                (u, i) => `
                              <tr>
                                <td>${i + 1}</td>
                                <td><strong>${escapeHtml(u.fullName || '-')}</strong></td>
                                <td>${
                                  u.role === 'student'
                                    ? `STUDENT — Class ${escapeHtml(u.class || '-')} (${escapeHtml(u.section || 'A')}) | Roll: ${escapeHtml(u.rollNumber || '-')}`
                                    : `${escapeHtml((u.role || '').toUpperCase())} ${u.designation ? '— ' + escapeHtml(u.designation) : ''}`
                                }</td>
                                <td>${u.guardianName ? escapeHtml(u.guardianName) + '<br/>' : ''}${escapeHtml(u.guardianEmail || u.parentEmail || u.email || '-')}<br/>${escapeHtml(u.phone || '-')}</td>
                                <td class="mono">${escapeHtml(getUserCanonicalLoginId(u))}</td>
                                <td class="mono">${escapeHtml(u.adminIssuedPassword || 'Set via Edit Profile')}</td>
                              </tr>
                            `
                              )
                              .join('')}
                          </tbody>
                        </table>
                      </body>
                    </html>
                  `);
                  docWin.close();
                  setTimeout(() => {
                    iframe.contentWindow?.focus();
                    iframe.contentWindow?.print();
                    setTimeout(() => document.body.removeChild(iframe), 1500);
                  }, 300);
                };

                return (
                  <>
                    {/* Filters & Action Toolbar */}
                    <div className="p-4 sm:p-5 bg-slate-50 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto">
                        {/* Role Filter */}
                        <select
                          value={credRoleFilter}
                          onChange={(e) =>
                            setCredRoleFilter(e.target.value as 'all' | 'student' | 'teacher' | 'admin')
                          }
                          className="w-full sm:w-auto px-3.5 py-2 bg-white border border-slate-300 rounded-xl text-xs font-black text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
                        >
                          <option value="all">All Roles ({usersList.filter((u) => u.status !== 'pending').length})</option>
                          <option value="student">
                            Students Only ({usersList.filter((u) => u.role === 'student' && u.status !== 'pending').length})
                          </option>
                          <option value="teacher">
                            Teachers Only ({usersList.filter((u) => u.role === 'teacher' && u.status !== 'pending').length})
                          </option>
                          <option value="admin">
                            Administrators Only ({usersList.filter((u) => u.role === 'admin' && u.status !== 'pending').length})
                          </option>
                        </select>

                        {/* Class Filter when Student or All */}
                        {(credRoleFilter === 'student' || credRoleFilter === 'all') && (
                          <select
                            value={credClassFilter}
                            onChange={(e) => setCredClassFilter(e.target.value)}
                            className="w-full sm:w-auto px-3.5 py-2 bg-white border border-slate-300 rounded-xl text-xs font-black text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500"
                          >
                            <option value="all">All Classes</option>
                            {availableClasses.map((cls) => (
                              <option key={cls} value={cls}>
                                Class {cls}
                              </option>
                            ))}
                          </select>
                        )}

                        {/* Search */}
                        <div className="relative">
                          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            value={credSearchQuery}
                            onChange={(e) => setCredSearchQuery(e.target.value)}
                            placeholder="Search Name, STU000001, Email..."
                            className="pl-8 pr-3 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-800 outline-none focus:ring-2 focus:ring-indigo-500 w-56 sm:w-64"
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {missingPasswordUsers.length > 0 && (
                          <button
                            type="button"
                            disabled={isBulkIssuingPasswords}
                            onClick={async () => {
                              setIsBulkIssuingPasswords(true);
                              try {
                                let issuedCount = 0;
                                for (const u of missingPasswordUsers) {
                                  const pwd = generateStrongSystemPassword(10);
                                  await executeAdminSetUserPassword(u.id, pwd, true);
                                  issuedCount++;
                                }
                                setStatus({
                                  type: 'success',
                                  message: `Successfully generated & saved passwords for ${issuedCount} accounts!`,
                                });
                              } catch (err: any) {
                                setStatus({
                                  type: 'error',
                                  message: err.message || 'Failed to issue missing passwords.',
                                });
                              } finally {
                                setIsBulkIssuingPasswords(false);
                                setTimeout(() => setStatus({ type: null, message: '' }), 5000);
                              }
                            }}
                            className="px-3.5 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-black flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-50"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            <span>
                              {isBulkIssuingPasswords
                                ? 'Issuing Passwords...'
                                : `Issue Missing Passwords (${missingPasswordUsers.length})`}
                            </span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={handleExportCredentialsCsv}
                          className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black flex items-center gap-1.5 shadow-sm cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Export CSV / Excel</span>
                        </button>

                        <button
                          type="button"
                          onClick={handlePrintCredentialsSheet}
                          className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-black flex items-center gap-1.5 shadow-sm cursor-pointer"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          <span>Print Credentials Sheet</span>
                        </button>
                      </div>
                    </div>

                    {/* Table Body */}
                    <div
                      id="printable-credentials-sheet-table"
                      className="flex-1 overflow-y-auto p-4 sm:p-6"
                    >
                      <div className="overflow-x-auto border border-slate-200 rounded-2xl">
                        <table className="w-full text-left border-collapse">
                          <thead>
                            <tr className="bg-slate-100 border-b border-slate-200 text-[10px] font-black uppercase tracking-wider text-slate-600">
                              <th className="py-3 px-3.5">S.N.</th>
                              <th className="py-3 px-3.5">Full Name</th>
                              <th className="py-3 px-3.5">Role / Class &amp; Roll</th>
                              <th className="py-3 px-3.5">Guardian / Email &amp; Phone</th>
                              <th className="py-3 px-3.5">Login User ID (Username)</th>
                              <th className="py-3 px-3.5">Issued System Password</th>
                              <th className="py-3 px-3.5 text-right">Quick Action</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200 text-xs">
                            {filteredCredentialsUsers.length === 0 ? (
                              <tr>
                                <td colSpan={7} className="py-10 text-center text-slate-400 font-bold">
                                  No user records match the selected filters.
                                </td>
                              </tr>
                            ) : (
                              filteredCredentialsUsers.map((u, idx) => {
                                const loginId = getUserCanonicalLoginId(u);
                                const contactEmail =
                                  u.guardianEmail || u.parentEmail || u.email || '—';
                                return (
                                  <tr key={u.id} className="hover:bg-slate-50/80 transition-colors">
                                    <td className="py-3 px-3.5 font-bold text-slate-500">
                                      {idx + 1}
                                    </td>
                                    <td className="py-3 px-3.5 font-black text-slate-900">
                                      {u.fullName}
                                      {u.familyId && (
                                        <span className="ml-1.5 inline-block px-1.5 py-0.5 bg-blue-50 text-blue-700 border border-blue-200 rounded text-[9px] font-black">
                                          Family Linked
                                        </span>
                                      )}
                                    </td>
                                    <td className="py-3 px-3.5">
                                      <span
                                        className={`inline-block px-2 py-0.5 rounded text-[10px] font-black uppercase ${
                                          u.role === 'student'
                                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                            : u.role === 'teacher'
                                            ? 'bg-blue-50 text-blue-700 border border-blue-200'
                                            : 'bg-amber-50 text-amber-700 border border-amber-200'
                                        }`}
                                      >
                                        {u.role}
                                      </span>
                                      {u.role === 'student' && (
                                        <span className="ml-2 font-bold text-slate-700">
                                          Class {u.class || '-'} ({u.section || 'A'}) • Roll{' '}
                                          {u.rollNumber || '-'}
                                        </span>
                                      )}
                                    </td>
                                    <td className="py-3 px-3.5 text-slate-600">
                                      {u.role === 'student' && u.guardianName && (
                                        <div className="font-bold text-slate-800">
                                          {u.guardianName}
                                        </div>
                                      )}
                                      <div className="text-[11px] truncate max-w-[210px]">
                                        {contactEmail}
                                      </div>
                                      {u.phone && (
                                        <div className="text-[11px] font-mono text-slate-500">
                                          {u.phone}
                                        </div>
                                      )}
                                    </td>
                                    <td className="py-3 px-3.5">
                                      <span className="px-2.5 py-1 bg-indigo-50 text-indigo-900 border border-indigo-200 rounded-lg font-mono font-black text-xs select-all">
                                        {loginId}
                                      </span>
                                    </td>
                                    <td className="py-3 px-3.5">
                                      {u.adminIssuedPassword ? (
                                        <span className="px-2.5 py-1 bg-emerald-50 text-emerald-900 border border-emerald-200 rounded-lg font-mono font-black text-xs select-all">
                                          {u.adminIssuedPassword}
                                        </span>
                                      ) : (
                                        <span className="text-[11px] text-amber-700 font-bold italic">
                                          Not Recorded Yet
                                        </span>
                                      )}
                                    </td>
                                    <td className="py-3 px-3.5 text-right">
                                      <div className="flex items-center justify-end gap-1.5">
                                        {u.adminIssuedPassword ? (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              navigator.clipboard?.writeText(
                                                `Shikshantar Academy Login\nName: ${u.fullName}\nLogin User ID: ${loginId}\nPassword: ${u.adminIssuedPassword}`
                                              );
                                              setCopiedCredId(u.id);
                                              setTimeout(() => setCopiedCredId(null), 2000);
                                            }}
                                            className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                                          >
                                            {copiedCredId === u.id ? (
                                              <>
                                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                                                <span>Copied</span>
                                              </>
                                            ) : (
                                              <>
                                                <Copy className="w-3.5 h-3.5" />
                                                <span>Copy</span>
                                              </>
                                            )}
                                          </button>
                                        ) : null}
                                        <button
                                          type="button"
                                          onClick={async () => {
                                            const newPwd = generateStrongSystemPassword(10);
                                            try {
                                              await executeAdminSetUserPassword(u.id, newPwd, true);
                                              setStatus({
                                                type: 'success',
                                                message: `Issued password (${newPwd}) for ${u.fullName} (${loginId})`,
                                              });
                                            } catch (err: any) {
                                              setStatus({
                                                type: 'error',
                                                message:
                                                  err.message || 'Failed to issue user password.',
                                              });
                                            }
                                            setTimeout(
                                              () => setStatus({ type: null, message: '' }),
                                              4000
                                            );
                                          }}
                                          className="px-2.5 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-lg text-[11px] font-black flex items-center gap-1 cursor-pointer"
                                        >
                                          <KeyRound className="w-3 h-3" />
                                          <span>
                                            {u.adminIssuedPassword ? 'Regenerate' : 'Issue Password'}
                                          </span>
                                        </button>
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    {/* Footer */}
                    <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
                      <span>
                        Showing <strong>{filteredCredentialsUsers.length}</strong> user accounts
                      </span>
                      <button
                        type="button"
                        onClick={() => setIsCredentialsSheetOpen(false)}
                        className="px-5 py-2 bg-slate-800 hover:bg-slate-900 text-white rounded-xl font-black cursor-pointer"
                      >
                        Close Sheet
                      </button>
                    </div>
                  </>
                );
              })()}
            </div>
          </div>,
          document.body
        )}

    </div>
  );
}
