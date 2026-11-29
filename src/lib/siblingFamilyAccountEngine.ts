/**
 * Authoritative Sibling Account Merge ("Mobile Banking Style" Multi-Child Switcher),
 * Permanent User ID Login Resolution & Strong System Password Engine
 * Shikshantar Academy School ERP
 */

import { db, auth } from '../firebase';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  writeBatch
} from 'firebase/firestore';

export interface LinkedSiblingChild {
  uid: string;
  studentId: string; // Permanent STU-XXXXXX
  name: string;
  studentClass: string;
  section: string;
  rollNumber: string;
  academicStatus?: string;
}

export type SiblingChildSummary = LinkedSiblingChild;

export interface FamilyMergeGroup {
  familyId: string;
  primaryStudentId: string;
  primaryStudentUid: string;
  guardianName: string;
  guardianPhone: string;
  guardianEmail?: string;
  children: LinkedSiblingChild[];
  mergedAt: string;
}

const ACTIVE_SIBLING_STORAGE_KEY = 'shikshantar_active_sibling_uid';
const ACTIVE_SIBLING_STD_ID_KEY = 'studentId';
export const SIBLING_SWITCH_EVENT = 'shikshantar:sibling-switched';

/**
 * Generates a high-entropy, non-guessable system password meeting all security criteria:
 * - Uppercase, lowercase, digits, and special characters
 * - Avoids ambiguous characters (I, l, 1, O, 0)
 */
export function generateStrongSystemPassword(length: number = 10): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const special = '@#$!%&*';
  const all = upper + lower + digits + special;

  const getRandomInt = (max: number): number => {
    if (typeof window !== 'undefined' && window.crypto && window.crypto.getRandomValues) {
      const arr = new Uint32Array(1);
      window.crypto.getRandomValues(arr);
      return arr[0] % max;
    }
    return Math.floor(Math.random() * max);
  };

  // Prefix with SA# and guarantee at least one of each character class
  const required = [
    upper[getRandomInt(upper.length)],
    lower[getRandomInt(lower.length)],
    digits[getRandomInt(digits.length)],
    special[getRandomInt(special.length)],
    upper[getRandomInt(upper.length)],
    digits[getRandomInt(digits.length)]
  ];

  const remainingLen = Math.max(2, length - required.length - 2);
  for (let i = 0; i < remainingLen; i++) {
    required.push(all[getRandomInt(all.length)]);
  }

  // Shuffle required characters
  for (let i = required.length - 1; i > 0; i--) {
    const j = getRandomInt(i + 1);
    const temp = required[i];
    required[i] = required[j];
    required[j] = temp;
  }

  return `SA${required.join('')}`;
}

/**
 * Resolves a login username (STU-000001, TCH-000001, ADM-000001, or email)
 * to the underlying Firebase Auth email address via the server endpoint.
 */
export async function resolveLoginUsernameToAuthEmail(rawIdentifier: string): Promise<string> {
  const clean = (rawIdentifier || '').trim();
  if (!clean) return '';
  if (clean.includes('@')) return clean.toLowerCase();

  try {
    const res = await fetch('/api/auth/resolve-identifier', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: clean })
    });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data && typeof data.authEmail === 'string' && data.authEmail.includes('@')) {
        return data.authEmail.trim().toLowerCase();
      }
    }
  } catch {
    // Fallback to synthetic domain format if endpoint unreachable
  }

  return `${clean.toLowerCase()}@shikshantar.edu.np`;
}

/**
 * Fetches all linked sibling accounts for the currently logged-in student account.
 * Supports both `userData.children` array and `familyId` / `linkedSiblingUids` linkage.
 */
export async function fetchLinkedSiblingsForUser(
  currentUid: string,
  userData?: Record<string, any> | null
): Promise<{
  familyId: string | null;
  primaryStudentId: string | null;
  siblings: LinkedSiblingChild[];
}> {
  if (!currentUid) return { familyId: null, primaryStudentId: null, siblings: [] };

  try {
    let profile = userData;
    if (!profile) {
      const snap = await getDoc(doc(db, 'users', currentUid));
      if (!snap.exists()) return { familyId: null, primaryStudentId: null, siblings: [] };
      profile = snap.data();
    }
    if (!profile || profile.role !== 'student') {
      return { familyId: null, primaryStudentId: null, siblings: [] };
    }

    const familyId = String(profile.familyId || '').trim() || null;
    const primaryStudentId = String(profile.primarySiblingStudentId || profile.permanentStudentId || profile.studentId || '').trim() || null;

    // 1. Check if `children` array is already populated on the student profile
    if (Array.isArray(profile.children) && profile.children.length > 1) {
      return {
        familyId,
        primaryStudentId,
        siblings: profile.children.map((c: any) => ({
          uid: c.uid || c.id || c.studentId,
          studentId: c.permanentStudentId || c.studentId || '',
          name: c.name || c.fullName || 'Student',
          studentClass: String(c.studentClass || c.class || ''),
          section: String(c.section || 'A'),
          rollNumber: String(c.rollNumber || c.rollNo || ''),
          academicStatus: String(c.academicStatus || 'ACTIVE')
        }))
      };
    }

    // 2. Check if `familyId` is present and query siblings with the same familyId
    if (familyId) {
      const qFam = query(collection(db, 'users'), where('familyId', '==', familyId));
      const snapFam = await getDocs(qFam);
      const siblings: LinkedSiblingChild[] = [];
      snapFam.forEach(d => {
        const u = d.data();
        if (u.deleted === true || u.active === false) return;
        siblings.push({
          uid: d.id,
          studentId: u.permanentStudentId || u.studentId || d.id,
          name: u.fullName || u.name || 'Student',
          studentClass: String(u.class || ''),
          section: String(u.section || 'A'),
          rollNumber: String(u.rollNumber || u.rollNo || ''),
          academicStatus: String(u.academicStatus || 'ACTIVE')
        });
      });
      if (siblings.length > 1) {
        siblings.sort((a, b) => a.studentId.localeCompare(b.studentId));
        return { familyId, primaryStudentId, siblings };
      }
    }
  } catch (err) {
    console.warn('Could not load linked siblings:', err);
  }

  return { familyId: null, primaryStudentId: null, siblings: [] };
}

/**
 * Gets the currently active sibling UID in the Mobile Banking Switcher
 */
export function getActiveSiblingUid(fallbackUid: string, siblings?: LinkedSiblingChild[]): string {
  try {
    const saved = localStorage.getItem(ACTIVE_SIBLING_STORAGE_KEY);
    if (saved && saved.trim()) {
      if (!siblings || siblings.length === 0 || siblings.some(s => s.uid === saved.trim())) {
        return saved.trim();
      }
    }
    return fallbackUid;
  } catch {
    return fallbackUid;
  }
}

/**
 * Switches the active sibling in the Student Portal and notifies all open views (Account, Result, Profile, Layout)
 */
export function setActiveSiblingChild(child: LinkedSiblingChild): void {
  try {
    localStorage.setItem(ACTIVE_SIBLING_STORAGE_KEY, child.uid);
    if (child.studentId) {
      localStorage.setItem(ACTIVE_SIBLING_STD_ID_KEY, child.studentId);
    }
    if (child.studentClass) {
      localStorage.setItem('studentClass', child.studentClass);
    }
    window.dispatchEvent(
      new CustomEvent(SIBLING_SWITCH_EVENT, {
        detail: child
      })
    );
  } catch (err) {
    console.warn('Failed to switch active sibling:', err);
  }
}

/**
 * Clears active sibling selection on logout
 */
export function clearActiveSiblingSelection(): void {
  try {
    localStorage.removeItem(ACTIVE_SIBLING_STORAGE_KEY);
  } catch {}
}

/**
 * Executes Admin Sibling Account Merge (links 2+ existing student accounts into a Mobile Banking style Family Group
 * and synchronizes one shared system-generated password across all linked accounts).
 */
export async function executeAdminMergeSiblings(params: {
  studentUids: string[];
  primaryStudentUid: string;
  sharedPassword: string;
  guardianName?: string;
  guardianPhone?: string;
  guardianEmail?: string;
}): Promise<{
  success: boolean;
  familyId: string;
  primaryStudentId: string;
  sharedPassword: string;
  mergedCount: number;
  siblings: LinkedSiblingChild[];
  passwordSyncedInAuth: boolean;
  message: string;
}> {
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) {
    throw new Error('Administrator authentication required.');
  }

  const res = await fetch('/api/users/merge-siblings', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`
    },
    body: JSON.stringify(params)
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) {
    throw new Error(data.error || 'Failed to merge sibling accounts.');
  }

  // Also ensure client Firestore documents reflect adminIssuedPassword immediately
  try {
    const batch = writeBatch(db);
    const nowIso = new Date().toISOString();
    params.studentUids.forEach((uid) => {
      if (uid) {
        batch.set(
          doc(db, 'users', uid),
          {
            adminIssuedPassword: params.sharedPassword,
            passwordIssuedAt: nowIso
          },
          { merge: true }
        );
      }
    });
    await batch.commit();
  } catch {
    // Non-fatal if already persisted by server
  }

  return {
    ...data,
    siblings: Array.isArray(data.siblings) ? data.siblings : new Array(Number(data.mergedCount || params.studentUids.length))
  };
}

/**
 * Unlinks a student account from a merged Family Group without losing any student records
 */
export async function executeAdminUnmergeSibling(studentUid: string): Promise<{
  success: boolean;
  message: string;
}> {
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) {
    throw new Error('Administrator authentication required.');
  }

  const res = await fetch('/api/users/unmerge-sibling', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`
    },
    body: JSON.stringify({ studentUid })
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) {
    throw new Error(data.error || 'Failed to unlink student from family group.');
  }

  return data;
}

/**
 * Admin 1-Click Set/Reset Secure System Password for any user (and auto-syncs across siblings if merged)
 */
export async function executeAdminSetUserPassword(
  targetUid: string,
  newPassword: string,
  syncSiblings: boolean = true
): Promise<{
  success: boolean;
  syncedSiblingCount: number;
  updatedCount: number;
  message: string;
}> {
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) {
    throw new Error('Administrator authentication required.');
  }

  const res = await fetch('/api/users/admin-set-password', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`
    },
    body: JSON.stringify({ targetUid, newPassword, syncSiblings })
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) {
    throw new Error(data.error || 'Failed to update user password.');
  }

  try {
    const nowIso = new Date().toISOString();
    const batch = writeBatch(db);
    batch.set(
      doc(db, 'users', targetUid),
      {
        adminIssuedPassword: newPassword,
        passwordIssuedAt: nowIso,
        passwordUpdatedAt: nowIso
      },
      { merge: true }
    );
    await batch.commit();
  } catch {
    // Non-fatal if already persisted by server
  }

  const count = Number(data.updatedCount || data.syncedSiblingCount || 1);
  return {
    ...data,
    syncedSiblingCount: count,
    updatedCount: count
  };
}
