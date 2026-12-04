import { doc, getDoc, getDocs, collection, query, where, setDoc, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase';
import { recordLedgerAuditLog } from './auditLogger';

/**
 * Versioned Fee Structure Engine
 * - Persists immutable fee structure snapshots at `fee_structure_versions/{academicYear}_v{n}`
 * - Editing live fee structures creates a NEW version snapshot and NEVER mutates historical bills
 * - Computes deterministic diffs between versions for Primary Admin audit trails
 */

export interface FeeStructureClassSnapshot {
  className: string;
  tuitionFee: number;
  admissionFee?: number;
  annualFee?: number;
  examFee?: number;
  computerFee?: number;
  labFee?: number;
  libraryFee?: number;
  transportFee?: number;
  otherFees?: Record<string, number>;
}

export interface FeeStructureVersionRecord {
  id: string; // e.g., "2083_v1"
  academicYear: string;
  versionNumber: number;
  versionTag: string; // e.g., "2083_v1"
  effectiveFromBS: string;
  effectiveFromIso: string;
  status: 'ACTIVE' | 'SUPERSEDED';
  classes: Record<string, FeeStructureClassSnapshot>;
  diffSummary: Array<{
    className: string;
    field: string;
    previousValue: number;
    newValue: number;
  }>;
  changeReason: string;
  approvedByName: string;
  approvedByEmail?: string;
  approvalRequestId?: string;
  createdAtIso: string;
}

export function sanitizeIntNpr(val: unknown): number {
  const n = Math.round(Number(val));
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export function normalizeClassFeeSnapshot(
  className: string,
  raw: Record<string, any>
): FeeStructureClassSnapshot {
  const otherFees: Record<string, number> = {};
  if (raw?.otherFees && typeof raw.otherFees === 'object') {
    for (const [k, v] of Object.entries(raw.otherFees)) {
      otherFees[k] = sanitizeIntNpr(v);
    }
  }
  return {
    className: String(className || raw?.className || raw?.class || '').trim(),
    tuitionFee: sanitizeIntNpr(raw?.tuitionFee ?? raw?.monthlyTuition ?? raw?.tuition ?? 0),
    admissionFee: sanitizeIntNpr(raw?.admissionFee ?? 0),
    annualFee: sanitizeIntNpr(raw?.annualFee ?? 0),
    examFee: sanitizeIntNpr(raw?.examFee ?? 0),
    computerFee: sanitizeIntNpr(raw?.computerFee ?? 0),
    labFee: sanitizeIntNpr(raw?.labFee ?? 0),
    libraryFee: sanitizeIntNpr(raw?.libraryFee ?? 0),
    transportFee: sanitizeIntNpr(raw?.transportFee ?? 0),
    otherFees
  };
}

export function computeFeeStructureDiff(
  previousClasses: Record<string, FeeStructureClassSnapshot>,
  nextClasses: Record<string, FeeStructureClassSnapshot>
): FeeStructureVersionRecord['diffSummary'] {
  const diffs: FeeStructureVersionRecord['diffSummary'] = [];
  const allClassKeys = Array.from(
    new Set([...Object.keys(previousClasses || {}), ...Object.keys(nextClasses || {})])
  ).sort();

  const numericFields: Array<keyof FeeStructureClassSnapshot> = [
    'tuitionFee',
    'admissionFee',
    'annualFee',
    'examFee',
    'computerFee',
    'labFee',
    'libraryFee',
    'transportFee'
  ];

  for (const cls of allClassKeys) {
    const prev = previousClasses?.[cls];
    const next = nextClasses?.[cls];
    for (const field of numericFields) {
      const pVal = sanitizeIntNpr(prev ? (prev as any)[field] : 0);
      const nVal = sanitizeIntNpr(next ? (next as any)[field] : 0);
      if (pVal !== nVal) {
        diffs.push({
          className: cls,
          field: String(field),
          previousValue: pVal,
          newValue: nVal
        });
      }
    }
  }
  return diffs;
}

export function buildNextFeeStructureVersion(params: {
  academicYear: string;
  previousVersion?: FeeStructureVersionRecord | null;
  nextClasses: Record<string, FeeStructureClassSnapshot>;
  effectiveFromBS: string;
  changeReason: string;
  approvedByName: string;
  approvedByEmail?: string;
  approvalRequestId?: string;
}): FeeStructureVersionRecord {
  const cleanYear = String(params.academicYear || '2083').replace(/[^0-9]/g, '') || '2083';
  const nextVersionNumber = (params.previousVersion?.versionNumber || 0) + 1;
  const versionTag = `${cleanYear}_v${nextVersionNumber}`;
  const diffSummary = computeFeeStructureDiff(
    params.previousVersion?.classes || {},
    params.nextClasses
  );

  return {
    id: versionTag,
    academicYear: cleanYear,
    versionNumber: nextVersionNumber,
    versionTag,
    effectiveFromBS: String(params.effectiveFromBS || '').trim(),
    effectiveFromIso: new Date().toISOString(),
    status: 'ACTIVE',
    classes: params.nextClasses,
    diffSummary,
    changeReason: String(params.changeReason || 'Fee structure updated').trim(),
    approvedByName: String(params.approvedByName || 'Administrator').trim(),
    approvedByEmail: params.approvedByEmail || '',
    approvalRequestId: params.approvalRequestId || '',
    createdAtIso: new Date().toISOString()
  };
}

export async function getLatestFeeStructureVersion(
  academicYear: string
): Promise<FeeStructureVersionRecord | null> {
  const cleanYear = String(academicYear || '2083').replace(/[^0-9]/g, '') || '2083';
  const snap = await getDocs(
    query(collection(db, 'fee_structure_versions'), where('academicYear', '==', cleanYear))
  );
  if (snap.empty) return null;
  const versions = snap.docs
    .map((d) => ({ id: d.id, ...(d.data() as any) }) as FeeStructureVersionRecord)
    .sort((a, b) => Number(b.versionNumber || 0) - Number(a.versionNumber || 0));
  return versions[0] || null;
}

export async function listFeeStructureVersions(
  academicYear?: string
): Promise<FeeStructureVersionRecord[]> {
  const col = collection(db, 'fee_structure_versions');
  const snap = academicYear
    ? await getDocs(query(col, where('academicYear', '==', String(academicYear).replace(/[^0-9]/g, ''))))
    : await getDocs(col);
  return snap.docs
    .map((d) => ({ id: d.id, ...(d.data() as any) }) as FeeStructureVersionRecord)
    .sort((a, b) => Number(b.versionNumber || 0) - Number(a.versionNumber || 0));
}

export async function publishFeeStructureVersion(params: {
  academicYear: string;
  classes: Record<string, Record<string, any>>;
  effectiveFromBS: string;
  changeReason: string;
  approvedByName: string;
  approvedByEmail?: string;
  approvalRequestId?: string;
}): Promise<FeeStructureVersionRecord> {
  const cleanYear = String(params.academicYear || '2083').replace(/[^0-9]/g, '') || '2083';
  const previousVersion = await getLatestFeeStructureVersion(cleanYear);

  const normalizedClasses: Record<string, FeeStructureClassSnapshot> = {};
  for (const [clsName, raw] of Object.entries(params.classes || {})) {
    normalizedClasses[clsName] = normalizeClassFeeSnapshot(clsName, raw);
  }

  const nextVersion = buildNextFeeStructureVersion({
    academicYear: cleanYear,
    previousVersion,
    nextClasses: normalizedClasses,
    effectiveFromBS: params.effectiveFromBS,
    changeReason: params.changeReason,
    approvedByName: params.approvedByName,
    approvedByEmail: params.approvedByEmail,
    approvalRequestId: params.approvalRequestId
  });

  // Mark previous version SUPERSEDED (without touching historical bills!)
  if (previousVersion?.id) {
    await setDoc(
      doc(db, 'fee_structure_versions', previousVersion.id),
      { status: 'SUPERSEDED', supersededBy: nextVersion.id, updatedAt: serverTimestamp() },
      { merge: true }
    );
  }

  // Write new immutable snapshot
  await setDoc(doc(db, 'fee_structure_versions', nextVersion.id), {
    ...nextVersion,
    createdAt: serverTimestamp()
  });

  await recordLedgerAuditLog({
    actionType: 'FEE_STRUCTURE_VERSION_PUBLISHED',
    category: 'fee_structure',
    targetType: 'fee_structure_version',
    targetId: nextVersion.id,
    academicYear: cleanYear,
    previousValue: previousVersion ? previousVersion.versionTag : 'NONE',
    newValue: nextVersion.versionTag,
    beforeState: previousVersion ? { versionTag: previousVersion.versionTag } : null,
    afterState: { versionTag: nextVersion.versionTag, diffCount: nextVersion.diffSummary.length },
    reason: params.changeReason,
    adminName: params.approvedByName
  });

  return nextVersion;
}

export async function getFeeStructureVersionById(
  versionId: string
): Promise<FeeStructureVersionRecord | null> {
  if (!versionId) return null;
  const snap = await getDoc(doc(db, 'fee_structure_versions', versionId));
  return snap.exists() ? ({ id: snap.id, ...(snap.data() as any) } as FeeStructureVersionRecord) : null;
}
