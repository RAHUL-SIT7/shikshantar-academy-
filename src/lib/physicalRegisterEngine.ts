import { doc, getDoc, getDocs, collection, query, where, setDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { recordLedgerAuditLog } from './auditLogger';

/**
 * Physical Register & Folio/Page Mapping Engine
 * - Maps each student per academic year to their physical paper register & folio/page number
 *   in `student_physical_registers/{studentId}_{academicYear}`
 * - Detects duplicate register+page collisions and missing mappings
 * - Tracks audited folio corrections with full edit history
 * - Tracks physical ledger posting status (`Pending | Posted | Correction Required`) on financial events
 */

export type PhysicalPostingStatus = 'Pending' | 'Posted' | 'Correction Required';

export interface PhysicalRegisterEditEntry {
  editedAtIso: string;
  editedByUid: string;
  editedByName: string;
  previousRegisterNo: string;
  previousFolioPageNo: string;
  newRegisterNo: string;
  newFolioPageNo: string;
  reason: string;
}

export interface StudentPhysicalRegisterRecord {
  id: string; // `${studentId}_${academicYear}`
  studentId: string;
  permanentStudentId: string;
  studentName: string;
  className: string;
  academicYear: string;
  registerNo: string;
  folioPageNo: string;
  physicalRegisterRef: string; // e.g. "Reg 04 / Page 112"
  notes?: string;
  editHistory: PhysicalRegisterEditEntry[];
  updatedAtIso: string;
  updatedByName?: string;
}

export function buildPhysicalRegisterDocId(studentId: string, academicYear: string): string {
  const cleanYear = String(academicYear || '2083').replace(/[^0-9]/g, '') || '2083';
  const cleanStudent = String(studentId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${cleanStudent}_${cleanYear}`;
}

export function formatPhysicalRegisterRef(registerNo?: string, folioPageNo?: string): string {
  const reg = String(registerNo || '').trim();
  const page = String(folioPageNo || '').trim();
  if (!reg && !page) return '';
  if (reg && page) return `Reg ${reg} / Page ${page}`;
  return reg ? `Reg ${reg}` : `Page ${page}`;
}

export interface PhysicalRegisterDiagnostics {
  academicYear: string;
  totalActiveStudents: number;
  mappedCount: number;
  missingStudents: Array<{ studentId: string; studentName: string; permanentStudentId: string; className: string }>;
  duplicatePages: Array<{
    key: string;
    registerNo: string;
    folioPageNo: string;
    students: Array<{ studentId: string; studentName: string; permanentStudentId: string }>;
  }>;
  missingPermanentIdStudents: Array<{ studentId: string; studentName: string; className: string }>;
}

export function runPhysicalRegisterDiagnostics(params: {
  academicYear: string;
  students: Array<{
    id: string;
    fullName?: string;
    class?: string;
    permanentStudentId?: string;
    active?: boolean;
    isDeleted?: boolean;
    status?: string;
  }>;
  registerRecords: StudentPhysicalRegisterRecord[];
}): PhysicalRegisterDiagnostics {
  const cleanYear = String(params.academicYear || '2083').replace(/[^0-9]/g, '') || '2083';
  const activeStudents = (params.students || []).filter(
    (s) => s.active !== false && s.isDeleted !== true && String(s.status || 'approved').toLowerCase() !== 'pending'
  );

  const yearRecords = (params.registerRecords || []).filter(
    (r) => String(r.academicYear || '').replace(/[^0-9]/g, '') === cleanYear
  );
  const byStudent = new Map<string, StudentPhysicalRegisterRecord>();
  for (const r of yearRecords) {
    byStudent.set(r.studentId, r);
  }

  const missingStudents: PhysicalRegisterDiagnostics['missingStudents'] = [];
  const missingPermanentIdStudents: PhysicalRegisterDiagnostics['missingPermanentIdStudents'] = [];

  for (const s of activeStudents) {
    const rec = byStudent.get(s.id);
    if (!rec || !String(rec.registerNo || '').trim() || !String(rec.folioPageNo || '').trim()) {
      missingStudents.push({
        studentId: s.id,
        studentName: String(s.fullName || 'Student'),
        permanentStudentId: String(s.permanentStudentId || ''),
        className: String(s.class || '')
      });
    }
    if (!String(s.permanentStudentId || '').trim() || !/^STU\d{6,}$/.test(String(s.permanentStudentId || '').trim())) {
      missingPermanentIdStudents.push({
        studentId: s.id,
        studentName: String(s.fullName || 'Student'),
        className: String(s.class || '')
      });
    }
  }

  // Detect duplicate (registerNo + folioPageNo) assigned to >1 student in the same academic year
  const pageGroups = new Map<
    string,
    { registerNo: string; folioPageNo: string; students: Array<{ studentId: string; studentName: string; permanentStudentId: string }> }
  >();
  for (const r of yearRecords) {
    const reg = String(r.registerNo || '').trim().toUpperCase();
    const page = String(r.folioPageNo || '').trim().toUpperCase();
    if (!reg || !page) continue;
    const key = `${cleanYear}::${reg}::${page}`;
    if (!pageGroups.has(key)) {
      pageGroups.set(key, { registerNo: r.registerNo, folioPageNo: r.folioPageNo, students: [] });
    }
    pageGroups.get(key)!.students.push({
      studentId: r.studentId,
      studentName: r.studentName,
      permanentStudentId: r.permanentStudentId
    });
  }

  const duplicatePages: PhysicalRegisterDiagnostics['duplicatePages'] = [];
  for (const [key, grp] of pageGroups.entries()) {
    const uniqueStudentIds = new Set(grp.students.map((s) => s.studentId));
    if (uniqueStudentIds.size > 1) {
      duplicatePages.push({ key, ...grp });
    }
  }

  return {
    academicYear: cleanYear,
    totalActiveStudents: activeStudents.length,
    mappedCount: activeStudents.length - missingStudents.length,
    missingStudents,
    duplicatePages,
    missingPermanentIdStudents
  };
}

export function searchPhysicalRegisters(
  records: StudentPhysicalRegisterRecord[],
  term: string
): StudentPhysicalRegisterRecord[] {
  const q = String(term || '').trim().toLowerCase();
  if (!q) return records;
  return records.filter((r) => {
    return (
      String(r.permanentStudentId || '').toLowerCase().includes(q) ||
      String(r.studentName || '').toLowerCase().includes(q) ||
      String(r.registerNo || '').toLowerCase().includes(q) ||
      String(r.folioPageNo || '').toLowerCase().includes(q) ||
      String(r.physicalRegisterRef || '').toLowerCase().includes(q) ||
      String(r.className || '').toLowerCase().includes(q)
    );
  });
}

export async function saveStudentPhysicalRegisterMapping(params: {
  studentId: string;
  permanentStudentId?: string;
  studentName: string;
  className: string;
  academicYear: string;
  registerNo: string;
  folioPageNo: string;
  notes?: string;
  reason?: string;
  actorUid: string;
  actorName: string;
}): Promise<StudentPhysicalRegisterRecord> {
  const cleanYear = String(params.academicYear || '2083').replace(/[^0-9]/g, '') || '2083';
  const cleanReg = String(params.registerNo || '').trim();
  const cleanPage = String(params.folioPageNo || '').trim();
  if (!cleanReg || !cleanPage) {
    throw new Error('Both Register Number and Folio/Page Number are required.');
  }

  const docId = buildPhysicalRegisterDocId(params.studentId, cleanYear);
  const ref = doc(db, 'student_physical_registers', docId);
  const prevSnap = await getDoc(ref);
  const prevData = prevSnap.exists() ? (prevSnap.data() as StudentPhysicalRegisterRecord) : null;
  const nowIso = new Date().toISOString();

  const editHistory: PhysicalRegisterEditEntry[] = Array.isArray(prevData?.editHistory)
    ? [...prevData.editHistory]
    : [];

  if (prevData && (prevData.registerNo !== cleanReg || prevData.folioPageNo !== cleanPage)) {
    editHistory.push({
      editedAtIso: nowIso,
      editedByUid: params.actorUid,
      editedByName: params.actorName,
      previousRegisterNo: prevData.registerNo || '',
      previousFolioPageNo: prevData.folioPageNo || '',
      newRegisterNo: cleanReg,
      newFolioPageNo: cleanPage,
      reason: String(params.reason || 'Physical register folio updated').trim()
    });
  }

  const record: StudentPhysicalRegisterRecord = {
    id: docId,
    studentId: params.studentId,
    permanentStudentId: String(params.permanentStudentId || prevData?.permanentStudentId || '').trim(),
    studentName: params.studentName,
    className: params.className,
    academicYear: cleanYear,
    registerNo: cleanReg,
    folioPageNo: cleanPage,
    physicalRegisterRef: formatPhysicalRegisterRef(cleanReg, cleanPage),
    notes: String(params.notes || '').trim(),
    editHistory,
    updatedAtIso: nowIso,
    updatedByName: params.actorName
  };

  await setDoc(ref, { ...record, updatedAt: serverTimestamp() }, { merge: true });

  await recordLedgerAuditLog({
    actionType: prevData ? 'PHYSICAL_REGISTER_UPDATED' : 'PHYSICAL_REGISTER_ASSIGNED',
    category: 'physical_register',
    targetType: 'student_physical_register',
    targetId: docId,
    studentId: params.studentId,
    studentName: params.studentName,
    studentClass: params.className,
    academicYear: cleanYear,
    previousValue: prevData ? prevData.physicalRegisterRef : 'UNASSIGNED',
    newValue: record.physicalRegisterRef,
    reason: params.reason || 'Updated student physical ledger register & folio page mapping',
    adminName: params.actorName
  });

  return record;
}

export async function listPhysicalRegistersForYear(
  academicYear: string
): Promise<StudentPhysicalRegisterRecord[]> {
  const cleanYear = String(academicYear || '2083').replace(/[^0-9]/g, '') || '2083';
  const snap = await getDocs(
    query(collection(db, 'student_physical_registers'), where('academicYear', '==', cleanYear))
  );
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }) as StudentPhysicalRegisterRecord);
}

export interface PhysicalPostingStatusUpdateResult {
  success: boolean;
  collectionName: 'remitBills' | 'transactions' | 'refund_records' | 'cash_ledger';
  docId: string;
  refNo: string;
  previousStatus: PhysicalPostingStatus;
  status: PhysicalPostingStatus;
  physicalRegisterRef?: string;
  physicalPostedByUid?: string;
  physicalPostedByName?: string;
  physicalPostedAtIso?: string;
  auditId?: string;
}

export async function updateFinancialEventPhysicalPostingStatus(params: {
  collectionName: 'remitBills' | 'transactions' | 'refund_records' | 'cash_ledger';
  docId: string;
  status: PhysicalPostingStatus;
  actorUid?: string;
  actorName?: string;
  expectedStudentId?: string;
  expectedRefNo?: string;
  physicalRegisterRef?: string;
  note?: string;
  idempotencyKey?: string;
  idToken?: string;
}): Promise<PhysicalPostingStatusUpdateResult> {
  const token = params.idToken || (await auth.currentUser?.getIdToken());
  if (!token) {
    throw new Error('Authentication required to update physical posting status.');
  }

  const operationId =
    params.idempotencyKey ||
    `POSTING_${params.collectionName}_${params.docId}_${params.status}_${Date.now()}_${Math.random()
      .toString(36)
      .slice(2, 8)}`;

  const res = await fetch('/api/fees/physical-register/posting-status', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'x-operation-id': operationId
    },
    body: JSON.stringify({
      collectionName: params.collectionName,
      docId: params.docId,
      status: params.status,
      expectedStudentId: params.expectedStudentId || undefined,
      expectedRefNo: params.expectedRefNo || undefined,
      physicalRegisterRef: params.physicalRegisterRef || undefined,
      note: params.note || undefined,
      idempotencyKey: operationId
    })
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Failed to update physical posting status (HTTP ${res.status}).`);
  }

  return data as PhysicalPostingStatusUpdateResult;
}
