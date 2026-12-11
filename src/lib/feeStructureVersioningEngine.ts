import { doc, getDoc, getDocs, collection, query, where } from 'firebase/firestore';
import { auth, db } from '../firebase';

/**
 * Versioned Fee Structure Engine
 * - Persists immutable append-only fee structure snapshots at `fee_structure_versions/{academicYear}_v{n}`
 * - Editing live fee structures creates a NEW version snapshot and NEVER mutates previous versions or historical bills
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
  previousVersionId?: string | null;
  supersededBy?: string | null;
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
    previousVersionId: params.previousVersion?.id || null,
    supersededBy: null,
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

/**
 * Pure append-only status resolver:
 * Because historical `fee_structure_versions` documents are strictly immutable (no update/delete allowed),
 * the highest versionNumber in each academicYear is dynamically resolved as ACTIVE and earlier ones as SUPERSEDED.
 */
export function resolveVersionStatuses(
  versions: FeeStructureVersionRecord[]
): FeeStructureVersionRecord[] {
  const byYear = new Map<string, FeeStructureVersionRecord[]>();
  for (const v of versions) {
    const yr = String(v.academicYear || '').trim();
    if (!byYear.has(yr)) byYear.set(yr, []);
    byYear.get(yr)!.push(v);
  }
  const resolved: FeeStructureVersionRecord[] = [];
  for (const [, list] of byYear.entries()) {
    const sorted = [...list].sort((a, b) => Number(b.versionNumber || 0) - Number(a.versionNumber || 0));
    sorted.forEach((v, idx) => {
      resolved.push({
        ...v,
        status: idx === 0 ? 'ACTIVE' : 'SUPERSEDED',
        supersededBy: idx === 0 ? null : sorted[idx - 1].id
      });
    });
  }
  return resolved.sort((a, b) => {
    if (a.academicYear !== b.academicYear) return b.academicYear.localeCompare(a.academicYear);
    return Number(b.versionNumber || 0) - Number(a.versionNumber || 0);
  });
}

export async function getLatestFeeStructureVersion(
  academicYear: string
): Promise<FeeStructureVersionRecord | null> {
  const cleanYear = String(academicYear || '2083').replace(/[^0-9]/g, '') || '2083';
  const snap = await getDocs(
    query(collection(db, 'fee_structure_versions'), where('academicYear', '==', cleanYear))
  );
  if (snap.empty) return null;
  const versions = resolveVersionStatuses(
    snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }) as FeeStructureVersionRecord)
  );
  return versions[0] || null;
}

export async function listFeeStructureVersions(
  academicYear?: string
): Promise<FeeStructureVersionRecord[]> {
  const col = collection(db, 'fee_structure_versions');
  const snap = academicYear
    ? await getDocs(query(col, where('academicYear', '==', String(academicYear).replace(/[^0-9]/g, ''))))
    : await getDocs(col);
  return resolveVersionStatuses(
    snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }) as FeeStructureVersionRecord)
  );
}

export class FeeStructurePublishError extends Error {
  code?: string;
  status?: number;
  suggestedTargetId?: string;
  academicYear?: string;
  nextVersionNumber?: number;
  versionTag?: string;
  effectiveFromBS?: string;
  structurePayloadHash?: string;

  constructor(message: string, details?: {
    code?: string;
    status?: number;
    suggestedTargetId?: string;
    academicYear?: string;
    nextVersionNumber?: number;
    versionTag?: string;
    effectiveFromBS?: string;
    structurePayloadHash?: string;
  }) {
    super(message);
    this.name = 'FeeStructurePublishError';
    this.code = details?.code;
    this.status = details?.status;
    this.suggestedTargetId = details?.suggestedTargetId;
    this.academicYear = details?.academicYear;
    this.nextVersionNumber = details?.nextVersionNumber;
    this.versionTag = details?.versionTag;
    this.effectiveFromBS = details?.effectiveFromBS;
    this.structurePayloadHash = details?.structurePayloadHash;
  }
}

export async function publishFeeStructureVersion(params: {
  academicYear: string;
  classes: Record<string, Record<string, any>>;
  effectiveFromBS: string;
  changeReason: string;
  approvedByName: string;
  approvedByEmail?: string;
  approvalRequestId?: string;
  approvalToken?: string;
  targetId?: string;
  idempotencyKey?: string;
  feeStructureSettings?: Record<string, any>;
}): Promise<FeeStructureVersionRecord> {
  const cleanYear = String(params.academicYear || '2083').replace(/[^0-9]/g, '') || '2083';
  const normalizedClasses: Record<string, FeeStructureClassSnapshot> = {};
  for (const [clsName, raw] of Object.entries(params.classes || {})) {
    normalizedClasses[clsName] = normalizeClassFeeSnapshot(clsName, raw);
  }

  // Strictly server-authoritative transactional endpoint (client direct creation is disabled)
  const user = auth.currentUser;
  if (!user || typeof fetch !== 'function') {
    throw new Error('Authentication required: Only signed-in administrators can publish fee structure versions through the server.');
  }
  const token = await user.getIdToken();
  const res = await fetch('/api/fees/structure-versions/publish', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({
      academicYear: cleanYear,
      classes: normalizedClasses,
      effectiveFromBS: params.effectiveFromBS,
      changeReason: params.changeReason,
      approvedByName: params.approvedByName,
      approvedByEmail: params.approvedByEmail || user.email || '',
      ...(params.approvalRequestId ? { approvalRequestId: params.approvalRequestId } : {}),
      ...(params.approvalToken ? { approvalToken: params.approvalToken } : {}),
      ...(params.targetId ? { targetId: params.targetId } : {}),
      ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : {}),
      ...(params.feeStructureSettings ? { feeStructureSettings: params.feeStructureSettings } : {})
    })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.version) {
    throw new FeeStructurePublishError(
      data?.error || `Failed to publish fee structure version (HTTP ${res.status})`,
      {
        code: data?.code,
        status: res.status,
        suggestedTargetId: data?.suggestedTargetId,
        academicYear: data?.academicYear,
        nextVersionNumber: data?.nextVersionNumber,
        versionTag: data?.versionTag,
        effectiveFromBS: data?.effectiveFromBS,
        structurePayloadHash: data?.structurePayloadHash
      }
    );
  }
  return data.version as FeeStructureVersionRecord;
}

export async function getFeeStructureVersionById(
  versionId: string
): Promise<FeeStructureVersionRecord | null> {
  if (!versionId) return null;
  const snap = await getDoc(doc(db, 'fee_structure_versions', versionId));
  return snap.exists() ? ({ id: snap.id, ...(snap.data() as any) } as FeeStructureVersionRecord) : null;
}
