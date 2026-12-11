import React, { useState, useEffect, useMemo } from 'react';
import {
  ShieldCheck,
  BookOpen,
  Calculator,
  CalendarClock,
  Activity,
  Download,
  Lock,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  KeyRound,
  Search,
  UserCheck,
  Database,
  FileSpreadsheet,
  XCircle,
  ClipboardCheck,
  UserCog,
  UploadCloud,
  CheckSquare,
  Copy,
  ExternalLink,
} from 'lucide-react';
import { collection, doc, getDocs, limit, query, serverTimestamp, updateDoc } from 'firebase/firestore';
import { db } from '../../firebase';
import { useAuth } from '../../contexts/AuthContext';
import { useUnsavedWork, useUnsavedWorkContext } from '../../contexts/UnsavedWorkContext';
import { formatBSDateYMD } from '../../lib/nepaliDate';
import { recordLedgerAuditLog } from '../../lib/auditLogger';
import { StudentFeeLifecycleStatus } from '../../lib/feeApplicabilityEngine';
import {
  DEFAULT_FEE_POLICY,
  FeePolicyConfig,
  FeeApprovalRequestRecord,
  PrimaryPinStatus,
  fetchFeePolicy,
  updateFeePolicy,
  getPrimaryPinStatus,
  setPrimaryApprovalPin,
  listFeeApprovalRequests,
  approveFeeApprovalRequest,
  rejectFeeApprovalRequest,
  createFeeApprovalRequest,
  consumeFeeApprovalToken,
  requestAssignPermanentStudentId,
} from '../../lib/feePolicyEngine';
import {
  StudentPhysicalRegisterRecord,
  PhysicalPostingStatus,
  runPhysicalRegisterDiagnostics,
  searchPhysicalRegisters,
  saveStudentPhysicalRegisterMapping,
  updateFinancialEventPhysicalPostingStatus,
} from '../../lib/physicalRegisterEngine';
import {
  NPR_DENOMINATIONS,
  NprDenominationCount,
  DailyCashClosingRecord,
  computeDailyCashClosing,
  listDailyCashClosings,
  submitDailyCashClosing,
} from '../../lib/dailyCashClosingEngine';
import { previewAcademicYearRollover } from '../../lib/yearWiseLedgerEngine';
import {
  runFullReconciliationDiagnostics,
  FullReconciliationDiagnosticsReport,
} from '../../lib/financialReconciliation';
import {
  BACKUP_SHEET_TABS,
  StagingRestoreVerificationResult,
  SheetsBackupConfigResponse,
  buildStructuredBackupBundle,
  buildAuthorizedCsvSnapshotWithMetadata,
  downloadCsvFile,
  downloadStructuredBackupExcelWorkbook,
  buildIndependentJsonBackupPackage,
  downloadIndependentJsonBackup,
  verifyAndSimulateStagingRestore,
  persistRestoreRehearsalAudit,
  fetchSheetsBackupConfig,
  saveSheetsBackupConfig,
  pushServerServiceAccountGoogleSheets,
  requestServerBackupSnapshot,
  fetchServerBackupJobs,
} from '../../lib/backupExportEngine';

interface FeeControlCenterTabProps {
  students: any[];
  transactions: any[];
  remitBills: any[];
  cashEntries: any[];
  academicYear: string;
}

type SubView =
  | 'registers'
  | 'lifecycle'
  | 'governance'
  | 'daily_closing'
  | 'rollover'
  | 'reconciliation'
  | 'backup';

const EMPTY_DENOMS: NprDenominationCount = {
  1000: 0,
  500: 0,
  100: 0,
  50: 0,
  20: 0,
  10: 0,
  5: 0,
  2: 0,
  1: 0,
  coins: 0,
};

export default function FeeControlCenterTab({
  students,
  transactions,
  remitBills,
  cashEntries,
  academicYear,
}: FeeControlCenterTabProps) {
  const { user, userProfile } = useAuth();
  const isPrimaryAdmin =
    String(userProfile?.adminTier || '').toLowerCase() === 'primary' ||
    String(user?.email || '').toLowerCase() === 'rahulsah4534@gmail.com';

  const actorUid = user?.uid || 'admin';
  const actorName = userProfile?.fullName || user?.displayName || user?.email || 'Administrator';
  const actorEmail = user?.email || '';

  const [subView, setSubView] = useState<SubView>('registers');
  const [banner, setBanner] = useState<{ type: 'success' | 'error' | 'info'; message: string } | null>(null);

  // 1. Physical Registers & Permanent IDs state
  const [registerRecords, setRegisterRecords] = useState<StudentPhysicalRegisterRecord[]>([]);
  const [regSearch, setRegSearch] = useState('');
  const [regForm, setRegForm] = useState({
    studentId: '',
    registerNo: '',
    folioPageNo: '',
    notes: '',
    reason: '',
  });
  const [savingRegister, setSavingRegister] = useState(false);
  const [assigningPermId, setAssigningPermId] = useState<string | null>(null);

  // 2. Governance, Policy & Approval PIN state
  const [policy, setPolicy] = useState<FeePolicyConfig>(DEFAULT_FEE_POLICY);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [pinStatus, setPinStatus] = useState<PrimaryPinStatus | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [savingPin, setSavingPin] = useState(false);
  const [approvalRequests, setApprovalRequests] = useState<FeeApprovalRequestRecord[]>([]);
  const [approvalPinPrompt, setApprovalPinPrompt] = useState('');
  const [processingApprovalId, setProcessingApprovalId] = useState<string | null>(null);

  // 3. Daily Cash Closing state
  const [closingDateBS, setClosingDateBS] = useState(() => formatBSDateYMD(new Date()) || '2083-01-01');
  const [openingCash, setOpeningCash] = useState<string>('0');
  const [denominations, setDenominations] = useState<NprDenominationCount>({ ...EMPTY_DENOMS });
  const [varianceExplanation, setVarianceExplanation] = useState('');
  const [handoverNote, setHandoverNote] = useState('');
  const [handedOverTo, setHandedOverTo] = useState('');
  const [varianceApprovalPin, setVarianceApprovalPin] = useState('');
  const [closingsHistory, setClosingsHistory] = useState<DailyCashClosingRecord[]>([]);
  const [submittingClosing, setSubmittingClosing] = useState(false);

  // 4. Year Rollover state
  const cleanYearNum = parseInt(String(academicYear || '2083').replace(/[^0-9]/g, ''), 10) || 2083;
  const [rolloverFromYear, setRolloverFromYear] = useState(String(cleanYearNum - 1));
  const [rolloverToYear, setRolloverToYear] = useState(String(cleanYearNum));
  const [advancesData, setAdvancesData] = useState<any[]>([]);
  const [studentFeesData, setStudentFeesData] = useState<any[]>([]);

  // 5. Read-Only Reconciliation state
  const [reconReport, setReconReport] = useState<FullReconciliationDiagnosticsReport | null>(null);
  const [runningRecon, setRunningRecon] = useState(false);

  // 6. Backup state
  const [backupJobs, setBackupJobs] = useState<any[]>([]);
  const [runningBackup, setRunningBackup] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [pushingSheets, setPushingSheets] = useState(false);
  const [restoreVerification, setRestoreVerification] = useState<StagingRestoreVerificationResult | null>(null);
  const [sheetsConfig, setSheetsConfig] = useState<SheetsBackupConfigResponse | null>(null);
  const [targetSpreadsheetInput, setTargetSpreadsheetInput] = useState('');
  const [targetFolderInput, setTargetFolderInput] = useState('');
  const [savingSheetsConfig, setSavingSheetsConfig] = useState(false);
  const [copiedSaEmail, setCopiedSaEmail] = useState(false);
  const [sheetsPushGuidance, setSheetsPushGuidance] = useState<{
    errorCode?: string | null;
    message: string;
    serviceAccountEmail?: string | null;
    activationUrls?: string[];
  } | null>(null);

  // 1b. Physical Posting Queue state
  const [postingFilter, setPostingFilter] = useState<'ALL' | PhysicalPostingStatus>('ALL');
  const [updatingPostingKey, setUpdatingPostingKey] = useState<string | null>(null);
  const [localPostingOverrides, setLocalPostingOverrides] = useState<Record<string, PhysicalPostingStatus>>({});

  // 1c. Student Fee Lifecycle & Applicability state
  const [lifecycleStudentId, setLifecycleStudentId] = useState('');
  const [lifecycleForm, setLifecycleForm] = useState<{
    feeLifecycleStatus: StudentFeeLifecycleStatus;
    admissionMonth: string;
    withdrawalMonth: string;
    reAdmissionMonth: string;
    transportStartMonth: string;
    transportEndMonth: string;
    scholarshipStartMonth: string;
    scholarshipEndMonth: string;
    reason: string;
  }>({
    feeLifecycleStatus: 'ACTIVE',
    admissionMonth: '',
    withdrawalMonth: '',
    reAdmissionMonth: '',
    transportStartMonth: '',
    transportEndMonth: '',
    scholarshipStartMonth: '',
    scholarshipEndMonth: '',
    reason: '',
  });
  const [savingLifecycle, setSavingLifecycle] = useState(false);
  const { confirmLeaveIfDirty } = useUnsavedWorkContext();

  const hasUnsavedControlWork =
    savingPolicy ||
    savingPin ||
    submittingClosing ||
    savingLifecycle ||
    runningBackup ||
    exportingExcel ||
    pushingSheets ||
    Boolean(regForm.studentId && (regForm.registerNo.trim() || regForm.folioPageNo.trim())) ||
    Boolean(pinInput || pinConfirm) ||
    Object.values(denominations).some((v) => Number(v) > 0) ||
    Boolean(varianceExplanation.trim() || handoverNote.trim() || handedOverTo.trim()) ||
    Boolean(lifecycleStudentId && (lifecycleForm.reason.trim() || lifecycleForm.withdrawalMonth || lifecycleForm.reAdmissionMonth));

  useUnsavedWork(
    'fee-control-center',
    hasUnsavedControlWork,
    'Fee Control Center'
  );

  const loadAuxiliaryCollections = async () => {
    try {
      const [regSnap, advSnap, sfSnap] = await Promise.all([
        getDocs(query(collection(db, 'student_physical_registers'), limit(1500))),
        getDocs(query(collection(db, 'student_advances'), limit(1500))),
        getDocs(query(collection(db, 'studentFees'), limit(2000))),
      ]);
      setRegisterRecords(regSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
      setAdvancesData(advSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
      setStudentFeesData(sfSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })));
    } catch (err) {
      console.warn('Could not load auxiliary fee control collections:', err);
    }
  };

  const loadGovernanceData = async () => {
    try {
      const [pol, pStat, reqs] = await Promise.all([
        fetchFeePolicy(),
        getPrimaryPinStatus(),
        listFeeApprovalRequests(),
      ]);
      setPolicy(pol);
      setPinStatus(pStat);
      setApprovalRequests(reqs);
    } catch (err) {
      console.warn('Could not load governance data:', err);
    }
  };

  const loadClosings = async () => {
    try {
      const list = await listDailyCashClosings();
      setClosingsHistory(list);
    } catch (err) {
      console.warn('Could not load daily cash closings:', err);
    }
  };

  const loadBackupJobs = async () => {
    try {
      const jobs = await fetchServerBackupJobs();
      setBackupJobs(jobs);
    } catch (err) {
      console.warn('Could not load backup jobs:', err);
    }
  };

  const loadSheetsConfig = async () => {
    try {
      const cfg = await fetchSheetsBackupConfig();
      setSheetsConfig(cfg);
      setTargetSpreadsheetInput(cfg.targetSpreadsheetId || '');
      setTargetFolderInput(cfg.targetFolderId || '');
    } catch (err) {
      console.warn('Could not load Sheets backup config:', err);
    }
  };

  useEffect(() => {
    loadAuxiliaryCollections();
    loadGovernanceData();
    loadClosings();
    loadBackupJobs();
    loadSheetsConfig();
  }, []);

  // Physical Register Diagnostics
  const registerDiagnostics = useMemo(
    () =>
      runPhysicalRegisterDiagnostics({
        academicYear,
        students: students.map((s) => ({
          id: s.id,
          fullName: s.name || s.fullName,
          class: s.class,
          permanentStudentId: s.permanentStudentId,
          active: true,
          status: 'approved',
        })),
        registerRecords,
      }),
    [academicYear, students, registerRecords]
  );

  const filteredRegisters = useMemo(
    () => searchPhysicalRegisters(registerRecords, regSearch),
    [registerRecords, regSearch]
  );

  const handleSaveRegisterMapping = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    const stu = students.find((s) => s.id === regForm.studentId);
    if (!stu) {
      setBanner({ type: 'error', message: 'Please select a student first.' });
      return;
    }
    setSavingRegister(true);
    try {
      await saveStudentPhysicalRegisterMapping({
        studentId: stu.id,
        permanentStudentId: stu.permanentStudentId || '',
        studentName: stu.name || stu.fullName || 'Student',
        className: stu.class || '',
        academicYear,
        registerNo: regForm.registerNo,
        folioPageNo: regForm.folioPageNo,
        notes: regForm.notes,
        reason: regForm.reason || 'Initial register mapping',
        actorUid,
        actorName,
      });
      setBanner({
        type: 'success',
        message: `Saved physical register mapping (Reg ${regForm.registerNo} / Page ${regForm.folioPageNo}) for ${stu.name}.`,
      });
      setRegForm({ studentId: '', registerNo: '', folioPageNo: '', notes: '', reason: '' });
      await loadAuxiliaryCollections();
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || 'Failed to save register mapping.' });
    } finally {
      setSavingRegister(false);
    }
  };

  const handleAssignPermanentId = async (studentUid: string) => {
    setBanner(null);
    setAssigningPermId(studentUid);
    try {
      const res = await requestAssignPermanentStudentId(studentUid);
      if (!res.success) {
        setBanner({ type: 'error', message: res.error || 'Could not assign permanent student ID.' });
      } else {
        setBanner({
          type: 'success',
          message: res.alreadyAssigned
            ? `Student already holds Permanent Ledger ID ${res.permanentStudentId}.`
            : `Assigned Permanent Student Ledger ID ${res.permanentStudentId}.`,
        });
      }
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || 'Permanent ID assignment failed.' });
    } finally {
      setAssigningPermId(null);
    }
  };

  // Physical Posting Queue computed list (recent bills & cash transactions)
  const postingQueueItems = useMemo(() => {
    const items: Array<{
      key: string;
      collectionName: 'remitBills' | 'transactions';
      docId: string;
      refNo: string;
      studentName: string;
      studentId: string;
      amount: number;
      dateLabel: string;
      status: PhysicalPostingStatus;
      physicalRegisterRef: string;
    }> = [];

    (remitBills || []).slice(0, 60).forEach((b) => {
      const key = `remitBills:${b.id}`;
      const rawStatus = (localPostingOverrides[key] || b.physicalPostingStatus || 'Pending') as PhysicalPostingStatus;
      items.push({
        key,
        collectionName: 'remitBills',
        docId: b.id,
        refNo: b.billNo || b.id,
        studentName: b.studentName || 'Student',
        studentId: b.studentId || '',
        amount: Math.round(Number(b.totalAmount || b.amount || 0)),
        dateLabel: b.dateBS || b.createdAtBS || '-',
        status: rawStatus,
        physicalRegisterRef: b.physicalRegisterRef || '',
      });
    });

    (transactions || []).slice(0, 60).forEach((t) => {
      const key = `transactions:${t.id}`;
      const rawStatus = (localPostingOverrides[key] || t.physicalPostingStatus || 'Pending') as PhysicalPostingStatus;
      items.push({
        key,
        collectionName: 'transactions',
        docId: t.id,
        refNo: t.receiptNo || t.receipt || t.id,
        studentName: t.studentName || 'Student',
        studentId: t.studentId || '',
        amount: Math.round(Number(t.amount || 0)),
        dateLabel: t.dateBS || t.date || '-',
        status: rawStatus,
        physicalRegisterRef: t.physicalRegisterRef || '',
      });
    });

    return postingFilter === 'ALL' ? items : items.filter((it) => it.status === postingFilter);
  }, [remitBills, transactions, postingFilter, localPostingOverrides]);

  const handleUpdatePostingStatus = async (
    item: (typeof postingQueueItems)[number],
    newStatus: PhysicalPostingStatus
  ) => {
    setBanner(null);
    setUpdatingPostingKey(item.key);
    try {
      const mappedReg = registerRecords.find((r) => r.studentId === item.studentId)?.physicalRegisterRef;
      const operationId = `CC_POST_${item.collectionName}_${item.docId}_${newStatus}_${Date.now()}`;
      await updateFinancialEventPhysicalPostingStatus({
        collectionName: item.collectionName,
        docId: item.docId,
        status: newStatus,
        actorUid,
        actorName,
        expectedStudentId: item.studentId || undefined,
        expectedRefNo: item.refNo || undefined,
        physicalRegisterRef: item.physicalRegisterRef || mappedReg || undefined,
        note: `Updated via Control Center Physical Posting Queue (${newStatus})`,
        idempotencyKey: operationId,
      });
      setLocalPostingOverrides((prev) => ({ ...prev, [item.key]: newStatus }));
      setBanner({
        type: 'success',
        message: `Marked ${item.refNo} (${item.studentName}) physical register posting as "${newStatus}".`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || 'Failed to update physical posting status.' });
    } finally {
      setUpdatingPostingKey(null);
    }
  };

  const handleSelectLifecycleStudent = (sid: string) => {
    setLifecycleStudentId(sid);
    const stu = students.find((s) => s.id === sid);
    if (!stu) return;
    setLifecycleForm({
      feeLifecycleStatus: (stu.feeLifecycleStatus || 'ACTIVE') as StudentFeeLifecycleStatus,
      admissionMonth: stu.admissionMonth || '',
      withdrawalMonth: stu.withdrawalMonth || '',
      reAdmissionMonth: stu.reAdmissionMonth || '',
      transportStartMonth: stu.transportStartMonth || '',
      transportEndMonth: stu.transportEndMonth || '',
      scholarshipStartMonth: stu.scholarshipStartMonth || '',
      scholarshipEndMonth: stu.scholarshipEndMonth || '',
      reason: '',
    });
  };

  const handleSaveStudentLifecycle = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    const stu = students.find((s) => s.id === lifecycleStudentId);
    if (!stu) {
      setBanner({ type: 'error', message: 'Please select a student first.' });
      return;
    }
    setSavingLifecycle(true);
    try {
      await updateDoc(doc(db, 'users', stu.id), {
        feeLifecycleStatus: lifecycleForm.feeLifecycleStatus,
        admissionMonth: lifecycleForm.admissionMonth || null,
        withdrawalMonth: lifecycleForm.withdrawalMonth || null,
        reAdmissionMonth: lifecycleForm.reAdmissionMonth || null,
        transportStartMonth: lifecycleForm.transportStartMonth || null,
        transportEndMonth: lifecycleForm.transportEndMonth || null,
        scholarshipStartMonth: lifecycleForm.scholarshipStartMonth || null,
        scholarshipEndMonth: lifecycleForm.scholarshipEndMonth || null,
        feeLifecycleUpdatedAtIso: new Date().toISOString(),
        feeLifecycleUpdatedBy: actorName,
        updatedAt: serverTimestamp(),
      });
      await recordLedgerAuditLog({
        actionType: 'STUDENT_FEE_LIFECYCLE_UPDATED',
        category: 'fee_governance',
        targetType: 'student_profile',
        targetId: stu.id,
        studentId: stu.id,
        studentName: stu.name || stu.fullName || 'Student',
        studentClass: stu.class || '',
        academicYear,
        previousValue: String(stu.feeLifecycleStatus || 'ACTIVE'),
        newValue: `${lifecycleForm.feeLifecycleStatus}${lifecycleForm.withdrawalMonth ? ` (Withdrawal: ${lifecycleForm.withdrawalMonth})` : ''}`,
        reason: lifecycleForm.reason || 'Updated student fee lifecycle & month applicability rules (historical bills preserved)',
        adminName: actorName,
      });
      setBanner({
        type: 'success',
        message: `Updated fee lifecycle for ${stu.name} to ${lifecycleForm.feeLifecycleStatus}. Historical bills remain intact.`,
      });
      setLifecycleForm((prev) => ({ ...prev, reason: '' }));
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || 'Failed to save student fee lifecycle settings.' });
    } finally {
      setSavingLifecycle(false);
    }
  };

  // Policy & PIN handlers
  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    setSavingPolicy(true);
    try {
      const res = await updateFeePolicy(policy);
      if (!res.success) {
        setBanner({ type: 'error', message: res.error || 'Failed to save policy.' });
      } else {
        if (res.policy) setPolicy(res.policy);
        setBanner({ type: 'success', message: 'Institutional fee governance policy updated and audited.' });
      }
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleSavePrimaryPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    setSavingPin(true);
    try {
      const res = await setPrimaryApprovalPin(pinInput, pinConfirm);
      if (!res.success) {
        setBanner({ type: 'error', message: res.error || 'Failed to configure Approval PIN.' });
      } else {
        setPinInput('');
        setPinConfirm('');
        setBanner({
          type: 'success',
          message: 'Primary Admin Approval PIN configured securely (salted scrypt hash stored server-side).',
        });
        await loadGovernanceData();
      }
    } finally {
      setSavingPin(false);
    }
  };

  const handleApproveRequest = async (req: FeeApprovalRequestRecord) => {
    setBanner(null);
    setProcessingApprovalId(req.id);
    try {
      const res = await approveFeeApprovalRequest({
        requestId: req.id,
        approveViaPrimarySession: isPrimaryAdmin && !approvalPinPrompt.trim(),
        approvalPin: approvalPinPrompt.trim() || undefined,
      });
      if (!res.success) {
        setBanner({ type: 'error', message: res.error || 'Could not approve request.' });
      } else {
        setApprovalPinPrompt('');
        setBanner({
          type: 'success',
          message: `Approved ${req.operationType} request (${req.id}). Single-use token issued.`,
        });
        await loadGovernanceData();
      }
    } finally {
      setProcessingApprovalId(null);
    }
  };

  const handleRejectRequest = async (req: FeeApprovalRequestRecord) => {
    setBanner(null);
    setProcessingApprovalId(req.id);
    try {
      const res = await rejectFeeApprovalRequest(req.id, 'Rejected by Primary Admin in Control Center');
      if (!res.success) {
        setBanner({ type: 'error', message: res.error || 'Could not reject request.' });
      } else {
        setBanner({ type: 'info', message: `Rejected approval request ${req.id}.` });
        await loadGovernanceData();
      }
    } finally {
      setProcessingApprovalId(null);
    }
  };

  // Daily Cash Closing computation
  const pettyExpensesForClosing = useMemo(
    () =>
      cashEntries.filter((c) => {
        const type = String(c.type || '').toLowerCase();
        const status = String(c.status || 'ACTIVE').toUpperCase();
        const cat = String(c.category || '');
        if (type !== 'expense' || status === 'CANCELLED' || status === 'VOID' || status === 'DELETED') return false;
        if (cat === 'Fee Refund' || cat === 'Excess Return to Guardian' || c.entryKind === 'REFUND_OUTFLOW') return false;
        return true;
      }),
    [cashEntries]
  );

  const closingComputation = useMemo(
    () =>
      computeDailyCashClosing({
        dateBS: closingDateBS,
        openingCashBalance: Math.max(0, Math.round(Number(openingCash) || 0)),
        transactions,
        pettyCashExpenses: pettyExpensesForClosing,
        denominations,
      }),
    [closingDateBS, openingCash, transactions, pettyExpensesForClosing, denominations]
  );

  const isSelectedDateAlreadyClosed = useMemo(
    () =>
      closingsHistory.some(
        (c) =>
          (c.dateBS === closingDateBS || c.id === closingDateBS.replace(/[^0-9-]/g, '')) &&
          (String(c.status || '').toUpperCase() === 'CLOSED' ||
            String(c.status || '').toUpperCase() === 'LOCKED' ||
            c.isLocked === true)
      ),
    [closingsHistory, closingDateBS]
  );

  const handleSubmitDailyClosing = async () => {
    setBanner(null);
    setSubmittingClosing(true);
    try {
      let approvalRequestId: string | undefined;
      let approvalToken: string | undefined;
      let approvedByName: string | undefined;

      if (closingComputation.variance !== 0) {
        if (!varianceExplanation.trim()) {
          throw new Error('A mandatory variance explanation is required whenever counted cash differs from expected cash.');
        }
        // Obtain server-verified single-use Primary Admin approval token bound to this exact closing variance
        const reqRes = await createFeeApprovalRequest({
          operationType: 'DAILY_CLOSING_VARIANCE',
          targetId: closingDateBS,
          amount: Math.abs(closingComputation.variance),
          reason: varianceExplanation.trim(),
          extra: {
            dateBS: closingDateBS,
            expectedClosingCash: closingComputation.expectedClosingCash,
            countedActualCash: closingComputation.countedActualCash,
            variance: closingComputation.variance,
          },
        });
        if (!reqRes.success || !reqRes.request) {
          throw new Error(reqRes.error || 'Failed to initiate Primary Admin variance approval.');
        }

        const appRes = await approveFeeApprovalRequest({
          requestId: reqRes.request.id,
          approveViaPrimarySession: isPrimaryAdmin && !varianceApprovalPin.trim(),
          approvalPin: varianceApprovalPin.trim() || undefined,
          note: varianceExplanation.trim(),
        });
        if (!appRes.success || !appRes.approvalToken) {
          throw new Error(appRes.error || 'Primary Admin variance approval failed. Enter valid Primary Approval PIN.');
        }

        approvalRequestId = reqRes.request.id;
        approvalToken = appRes.approvalToken;
        approvedByName = appRes.approvedByName || actorName;
      }

      await submitDailyCashClosing({
        computation: closingComputation,
        denominations,
        varianceExplanation: varianceExplanation.trim() || undefined,
        handoverNote: handoverNote.trim() || undefined,
        handedOverTo: handedOverTo.trim() || undefined,
        actorUid,
        actorName,
        actorEmail,
        primaryApprovalRequestId: approvalRequestId,
        primaryApprovalToken: approvalToken,
        primaryApprovedByName: approvedByName,
      });

      setVarianceApprovalPin('');
      setVarianceExplanation('');
      setHandoverNote('');
      setHandedOverTo('');
      setDenominations({ ...EMPTY_DENOMS });
      setBanner({
        type: 'success',
        message: `Daily Cash Closing for ${closingDateBS} locked as CLOSED. Backdated mutations on this date are now protected.`,
      });
      await loadClosings();
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || 'Daily cash closing failed.' });
    } finally {
      setSubmittingClosing(false);
    }
  };

  // Year Rollover Preview
  const rolloverPreview = useMemo(
    () =>
      previewAcademicYearRollover({
        fromYear: rolloverFromYear,
        toYear: rolloverToYear,
        students: students.map((s) => ({
          id: s.id,
          fullName: s.name || s.fullName,
          permanentStudentId: s.permanentStudentId,
        })),
        bills: remitBills,
        advances: advancesData,
      }),
    [rolloverFromYear, rolloverToYear, students, remitBills, advancesData]
  );

  // Read-Only Reconciliation
  const handleRunReconciliation = async () => {
    setRunningRecon(true);
    setBanner(null);
    try {
      await loadAuxiliaryCollections();
      const report = runFullReconciliationDiagnostics({
        students,
        remitBills,
        studentFees: studentFeesData,
        transactions,
        cashLedger: cashEntries,
        advances: advancesData,
        physicalRegisters: registerRecords,
      });
      setReconReport(report);
      setBanner({
        type: report.isHealthy ? 'success' : 'info',
        message: report.isHealthy
          ? 'Read-Only Diagnostics complete: Zero financial discrepancies detected (0 records mutated).'
          : `Read-Only Diagnostics complete: Found ${report.findings.length} item(s) for review (0 records mutated).`,
      });
    } finally {
      setRunningRecon(false);
    }
  };

  // Authoritative 14-dataset snapshot pulled from /api/fees/backup/sheets-export
  const fetchAuthoritativeBackupBundle = async () => {
    const serverSnapshot = await requestServerBackupSnapshot(academicYear);
    const fallbackLastCompleted =
      backupJobs.find((j: any) => String(j?.status || '').toUpperCase() === 'COMPLETED')?.completedAtIso ||
      backupJobs.find((j: any) => String(j?.status || '').toUpperCase() === 'COMPLETED')?.updatedAtIso ||
      null;
    const bundle = buildStructuredBackupBundle({
      academicYear,
      generatedBy: actorName,
      rawDatasets: serverSnapshot.datasets || {},
      backupId: serverSnapshot.jobId || undefined,
      exportStatus: 'COMPLETED',
      generatedAtIso: serverSnapshot.generatedAtIso || undefined,
      lastSuccessfulBackupIso: serverSnapshot.lastSuccessfulBackupIso || fallbackLastCompleted
    });
    loadBackupJobs().catch(() => {});
    return { bundle, serverSnapshot };
  };

  // Backup & Snapshot handlers
  const handleTriggerServerBackup = async () => {
    setRunningBackup(true);
    setBanner(null);
    try {
      const result = await requestServerBackupSnapshot(academicYear);
      setBanner({
        type: 'success',
        message: `One-way 14-tab backup job ${result.jobId} completed (${result.totalRows} rows scrubbed & archived across ${Object.keys(result.tabCounts || {}).length} datasets).`,
      });
      await loadBackupJobs();
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || 'Backup snapshot failed. Committed ERP financial records remain unaffected.' });
    } finally {
      setRunningBackup(false);
    }
  };

  const handleDownloadCsvSnapshot = async (datasetKey: 'transactions' | 'remit_bills' | 'student_physical_registers' | 'daily_cash_closings') => {
    setBanner(null);
    try {
      const { bundle } = await fetchAuthoritativeBackupBundle();
      const rows = bundle.datasets[datasetKey] || [];
      const csv = buildAuthorizedCsvSnapshotWithMetadata({
        title: `Shikshantar Academy — ${datasetKey}`,
        academicYear,
        generatedBy: actorName,
        rows,
        totalsSummary: { Checksum: bundle.metadata.checksum, Direction: 'ONE_WAY_SNAPSHOT' },
      });
      downloadCsvFile(`shikshantar_${datasetKey}_${academicYear}.csv`, csv);
      setBanner({
        type: 'success',
        message: `Downloaded authorized CSV snapshot for ${datasetKey} (${rows.length} scrubbed rows).`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || 'CSV snapshot export failed.' });
    }
  };

  const handleDownloadExcelWorkbook = async () => {
    setExportingExcel(true);
    setBanner(null);
    try {
      const { bundle } = await fetchAuthoritativeBackupBundle();
      const res = await downloadStructuredBackupExcelWorkbook(bundle);
      setBanner({
        type: 'success',
        message: `Exported complete 14-dataset Excel workbook ${res.filename} (${res.totalRows} scrubbed rows across all 14 tabs).`,
      });
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || 'Excel workbook export failed. Committed ERP records remain unaffected.' });
    } finally {
      setExportingExcel(false);
    }
  };

  const handleDownloadAndVerifyIndependentJson = async () => {
    setRunningBackup(true);
    setBanner(null);
    try {
      const { bundle, serverSnapshot } = await fetchAuthoritativeBackupBundle();
      const pkg = buildIndependentJsonBackupPackage(bundle);
      downloadIndependentJsonBackup(pkg);
      const verification = verifyAndSimulateStagingRestore(pkg, { expectedAcademicYear: academicYear });
      try {
        const auditRes = await persistRestoreRehearsalAudit({
          backupJobId: serverSnapshot?.jobId || bundle.metadata.backupId || 'MANUAL_JSON_REHEARSAL',
          rehearsalKey: verification.rehearsalKey,
          packageAcademicYear: bundle.metadata.academicYear,
          expectedAcademicYear: academicYear,
          sourceProjectId: serverSnapshot?.sourceProjectId,
          sourceDatabaseId: serverSnapshot?.sourceDatabaseId,
          checksumSha256: pkg.sha256PayloadChecksum,
          verification
        });
        const isPassed = verification.valid && auditRes.finalStatus === 'PASSED';
        const enrichedVerification: StagingRestoreVerificationResult = {
          ...verification,
          valid: isPassed,
          auditPersisted: true,
          auditId: auditRes.auditId,
          finalAuditStatus: auditRes.finalStatus
        };
        setRestoreVerification(enrichedVerification);
        await loadBackupJobs().catch(() => {});
        setBanner({
          type: isPassed ? 'success' : 'error',
          message: isPassed
            ? `Independent 14-dataset JSON backup downloaded, verified in isolated staging dry-run, and durably audited (${auditRes.auditId}: SHA-256 OK, Academic Year ${academicYear} BS matched, ${verification.totalRestoredRecords} records, 0 secrets leaked).`
            : `Backup integrity warning (Audit ${auditRes.auditId} recorded as FAILED): ${verification.errors.join(' ')}`,
        });
      } catch (auditErr: any) {
        const failedAuditMsg = auditErr?.message || 'Durable Firestore restore rehearsal audit persistence failed.';
        setRestoreVerification({
          ...verification,
          valid: false,
          auditPersisted: false,
          finalAuditStatus: 'FAILED',
          errors: [...verification.errors, `Audit Persistence Failure: ${failedAuditMsg}`]
        });
        setBanner({
          type: 'error',
          message: `Restore verification cannot be marked PASSED because durable audit persistence failed: ${failedAuditMsg}`,
        });
      }
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || 'Independent JSON backup failed.' });
    } finally {
      setRunningBackup(false);
    }
  };

  const handleRunStagingRestoreDryRun = async () => {
    setRunningBackup(true);
    setBanner(null);
    try {
      const { bundle, serverSnapshot } = await fetchAuthoritativeBackupBundle();
      const pkg = buildIndependentJsonBackupPackage(bundle);
      const verification = verifyAndSimulateStagingRestore(JSON.stringify(pkg), { expectedAcademicYear: academicYear });
      try {
        const auditRes = await persistRestoreRehearsalAudit({
          backupJobId: serverSnapshot?.jobId || bundle.metadata.backupId || 'MANUAL_JSON_REHEARSAL',
          rehearsalKey: verification.rehearsalKey,
          packageAcademicYear: bundle.metadata.academicYear,
          expectedAcademicYear: academicYear,
          sourceProjectId: serverSnapshot?.sourceProjectId,
          sourceDatabaseId: serverSnapshot?.sourceDatabaseId,
          checksumSha256: pkg.sha256PayloadChecksum,
          verification
        });
        const isPassed = verification.valid && auditRes.finalStatus === 'PASSED';
        const enrichedVerification: StagingRestoreVerificationResult = {
          ...verification,
          valid: isPassed,
          auditPersisted: true,
          auditId: auditRes.auditId,
          finalAuditStatus: auditRes.finalStatus
        };
        setRestoreVerification(enrichedVerification);
        await loadBackupJobs().catch(() => {});
        setBanner({
          type: isPassed ? 'success' : 'error',
          message: isPassed
            ? `Staging restore dry-run PASSED & durably audited (${auditRes.auditId}): SHA-256 verified, Academic Year ${academicYear} BS matched, all 14 datasets intact (${verification.totalRestoredRecords} records, 0 production writes).`
            : `Staging restore dry-run failed (Audit ${auditRes.auditId} recorded as FAILED): ${verification.errors.join(' ')}`,
        });
      } catch (auditErr: any) {
        const failedAuditMsg = auditErr?.message || 'Durable Firestore restore rehearsal audit persistence failed.';
        setRestoreVerification({
          ...verification,
          valid: false,
          auditPersisted: false,
          finalAuditStatus: 'FAILED',
          errors: [...verification.errors, `Audit Persistence Failure: ${failedAuditMsg}`]
        });
        setBanner({
          type: 'error',
          message: `Staging restore dry-run cannot be marked PASSED because durable audit persistence failed: ${failedAuditMsg}`,
        });
      }
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || 'Staging restore dry-run failed.' });
    } finally {
      setRunningBackup(false);
    }
  };

  const handleCopyServiceAccountEmail = async () => {
    const email = sheetsConfig?.serviceAccountEmail;
    if (!email) return;
    try {
      await navigator.clipboard.writeText(email);
      setCopiedSaEmail(true);
      setTimeout(() => setCopiedSaEmail(false), 2000);
    } catch {
      setBanner({ type: 'info', message: `Service Account Email: ${email}` });
    }
  };

  const handleSaveSheetsTarget = async () => {
    setSavingSheetsConfig(true);
    setBanner(null);
    setSheetsPushGuidance(null);
    try {
      const updated = await saveSheetsBackupConfig({
        targetSpreadsheetInput: targetSpreadsheetInput.trim(),
        targetFolderInput: targetFolderInput.trim(),
      });
      setSheetsConfig(updated);
      setTargetSpreadsheetInput(updated.targetSpreadsheetId || '');
      setTargetFolderInput(updated.targetFolderId || '');
      setBanner({
        type: 'success',
        message: updated.targetSpreadsheetId
          ? `Saved shared Google Sheet target (${updated.targetSpreadsheetId}). You can now push directly with zero OAuth popups.`
          : updated.targetFolderId
            ? `Saved shared Drive Folder target (${updated.targetFolderId}).`
            : 'Cleared custom Google Sheet/Folder target.',
      });
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || 'Failed to save Google Sheets backup target.' });
    } finally {
      setSavingSheetsConfig(false);
    }
  };

  const handlePushToGoogleSheets = async () => {
    setPushingSheets(true);
    setBanner(null);
    setSheetsPushGuidance(null);
    try {
      const result = await pushServerServiceAccountGoogleSheets(academicYear, {
        ...(targetSpreadsheetInput.trim() ? { targetSpreadsheetInput: targetSpreadsheetInput.trim() } : {}),
        ...(targetFolderInput.trim() ? { targetFolderInput: targetFolderInput.trim() } : {}),
      });
      await loadBackupJobs().catch(() => {});
      setBanner({
        type: 'success',
        message: `One-Way Google Sheets Backup completed via Server Service Account (${result.tabsWritten} tabs, ${result.totalRows} total rows, Spreadsheet ID: ${result.spreadsheetId}). Firestore remains sole source of truth.`,
      });
    } catch (err: any) {
      await loadBackupJobs().catch(() => {});
      const errMsg = err?.message || 'Server Google Sheets push failed.';
      setSheetsPushGuidance({
        errorCode: err?.errorCode || null,
        message: errMsg,
        serviceAccountEmail: err?.serviceAccountEmail || sheetsConfig?.serviceAccountEmail || null,
        activationUrls: Array.isArray(err?.activationUrls) ? err.activationUrls : [],
      });
      setBanner({
        type: 'error',
        message: `Google Sheets push did not complete (${errMsg}). All committed ERP financial records remain safely stored in Firestore.`,
      });
    } finally {
      setPushingSheets(false);
    }
  };

  const navItems: { id: SubView; label: string; icon: React.ReactNode }[] = [
    { id: 'registers', label: 'Physical Registers & Posting', icon: <BookOpen className="w-4 h-4" /> },
    { id: 'lifecycle', label: 'Student Fee Lifecycle', icon: <UserCog className="w-4 h-4" /> },
    { id: 'governance', label: 'Policy & Primary PIN', icon: <ShieldCheck className="w-4 h-4" /> },
    { id: 'daily_closing', label: 'Daily Cash Closing', icon: <Calculator className="w-4 h-4" /> },
    { id: 'rollover', label: 'Year Rollover Preview', icon: <CalendarClock className="w-4 h-4" /> },
    { id: 'reconciliation', label: 'Read-Only Diagnostics', icon: <Activity className="w-4 h-4" /> },
    { id: 'backup', label: 'Backup, Excel & Sheets', icon: <Database className="w-4 h-4" /> },
  ];

  return (
    <div className="space-y-6">
      {/* Sub-Navigation */}
      <div className="bg-white rounded-2xl border border-slate-200 p-2 flex flex-wrap gap-2 shadow-xs">
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={async () => {
              if (subView === item.id) return;
              const ok = await confirmLeaveIfDirty();
              if (!ok) return;
              setSubView(item.id);
              setBanner(null);
            }}
            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider transition ${
              subView === item.id
                ? 'bg-slate-900 text-white shadow-sm'
                : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            {item.icon}
            {item.label}
          </button>
        ))}
      </div>

      {/* Inline Feedback Banner */}
      {banner && (
        <div
          className={`p-4 rounded-2xl border text-xs font-bold flex items-center justify-between gap-3 ${
            banner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : banner.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : 'bg-blue-50 border-blue-200 text-blue-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{banner.message}</span>
          </div>
          <button type="button" onClick={() => setBanner(null)} className="text-xs underline opacity-75">
            Dismiss
          </button>
        </div>
      )}

      {/* 1. PHYSICAL REGISTERS & PERMANENT LEDGER IDS */}
      {subView === 'registers' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="bg-white p-5 rounded-2xl border border-slate-200">
              <p className="text-[10px] font-black uppercase text-slate-400">Active Students ({academicYear})</p>
              <p className="text-2xl font-black text-slate-900 mt-1">{registerDiagnostics.totalActiveStudents}</p>
            </div>
            <div className="bg-emerald-50 p-5 rounded-2xl border border-emerald-200">
              <p className="text-[10px] font-black uppercase text-emerald-700">Mapped to Physical Folio</p>
              <p className="text-2xl font-black text-emerald-900 mt-1">{registerDiagnostics.mappedCount}</p>
            </div>
            <div className="bg-amber-50 p-5 rounded-2xl border border-amber-200">
              <p className="text-[10px] font-black uppercase text-amber-700">Missing Permanent STU ID</p>
              <p className="text-2xl font-black text-amber-900 mt-1">
                {registerDiagnostics.missingPermanentIdStudents.length}
              </p>
            </div>
            <div className="bg-red-50 p-5 rounded-2xl border border-red-200">
              <p className="text-[10px] font-black uppercase text-red-700">Duplicate Folio Collisions</p>
              <p className="text-2xl font-black text-red-900 mt-1">{registerDiagnostics.duplicatePages.length}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Mapping Form */}
            <form
              onSubmit={handleSaveRegisterMapping}
              className="lg:col-span-5 bg-white p-6 rounded-2xl border border-slate-200 space-y-4"
            >
              <h3 className="text-sm font-black uppercase text-slate-900 flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-indigo-600" /> Map Student Physical Register ({academicYear} BS)
              </h3>
              <div>
                <label className="text-[11px] font-bold text-slate-600 block mb-1">Student</label>
                <select
                  value={regForm.studentId}
                  onChange={(e) => setRegForm({ ...regForm, studentId: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold bg-slate-50"
                  required
                >
                  <option value="">Select student...</option>
                  {students.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} — Class {s.class} ({s.permanentStudentId || 'No STU ID'})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-slate-600 block mb-1">Register No.</label>
                  <input
                    type="text"
                    value={regForm.registerNo}
                    onChange={(e) => setRegForm({ ...regForm, registerNo: e.target.value })}
                    placeholder="e.g. 04"
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-mono font-bold"
                    required
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-600 block mb-1">Folio / Page No.</label>
                  <input
                    type="text"
                    value={regForm.folioPageNo}
                    onChange={(e) => setRegForm({ ...regForm, folioPageNo: e.target.value })}
                    placeholder="e.g. 112"
                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-mono font-bold"
                    required
                  />
                </div>
              </div>
              <div>
                <label className="text-[11px] font-bold text-slate-600 block mb-1">Audit Reason (for edits)</label>
                <input
                  type="text"
                  value={regForm.reason}
                  onChange={(e) => setRegForm({ ...regForm, reason: e.target.value })}
                  placeholder="Initial assignment / Folio correction"
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs"
                />
              </div>
              <button
                type="submit"
                disabled={savingRegister}
                className="w-full py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-black uppercase tracking-wider disabled:opacity-50"
              >
                {savingRegister ? 'Saving Mapping...' : 'Save Physical Register Mapping'}
              </button>
            </form>

            {/* Directory & Missing STU IDs */}
            <div className="lg:col-span-7 bg-white p-6 rounded-2xl border border-slate-200 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <h3 className="text-sm font-black uppercase text-slate-900">Physical Register Directory</h3>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={regSearch}
                    onChange={(e) => setRegSearch(e.target.value)}
                    placeholder="Search STU ID, name, Reg, Page..."
                    className="pl-8 pr-3 py-1.5 border border-slate-200 rounded-lg text-xs"
                  />
                </div>
              </div>

              <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 border border-slate-100 rounded-xl">
                {filteredRegisters.length === 0 ? (
                  <p className="p-4 text-xs text-slate-400 text-center">No physical register mappings recorded yet.</p>
                ) : (
                  filteredRegisters.map((r) => (
                    <div key={r.id} className="p-3 flex items-center justify-between text-xs">
                      <div>
                        <p className="font-bold text-slate-900">
                          {r.studentName}{' '}
                          <span className="font-mono text-[10px] text-indigo-600">{r.permanentStudentId || '-'}</span>
                        </p>
                        <p className="text-[11px] text-slate-500">
                          Class {r.className} • Year {r.academicYear} • Edits: {r.editHistory?.length || 0}
                        </p>
                      </div>
                      <span className="px-2.5 py-1 rounded-lg bg-slate-100 font-mono font-black text-slate-800">
                        {r.physicalRegisterRef}
                      </span>
                    </div>
                  ))
                )}
              </div>

              {registerDiagnostics.missingPermanentIdStudents.length > 0 && (
                <div className="pt-3 border-t border-slate-100 space-y-2">
                  <p className="text-[11px] font-black uppercase text-amber-700">
                    Students Awaiting Permanent Ledger ID (STU######)
                  </p>
                  <div className="max-h-40 overflow-y-auto space-y-1.5">
                    {registerDiagnostics.missingPermanentIdStudents.slice(0, 15).map((ms) => (
                      <div
                        key={ms.studentId}
                        className="flex items-center justify-between bg-amber-50/70 px-3 py-2 rounded-lg text-xs"
                      >
                        <span className="font-semibold text-slate-800">
                          {ms.studentName} (Class {ms.className})
                        </span>
                        <button
                          type="button"
                          disabled={assigningPermId === ms.studentId}
                          onClick={() => handleAssignPermanentId(ms.studentId)}
                          className="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-md text-[10px] font-black uppercase flex items-center gap-1 disabled:opacity-50"
                        >
                          <UserCheck className="w-3 h-3" />
                          {assigningPermId === ms.studentId ? 'Assigning...' : 'Assign STU ID'}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Physical Ledger Posting Status Queue */}
          <div className="bg-white p-6 rounded-2xl border border-slate-200 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-black uppercase text-slate-900 flex items-center gap-2">
                  <ClipboardCheck className="w-4 h-4 text-emerald-600" /> Physical Ledger Posting Status Queue
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Track paper register posting state (Pending / Posted / Correction Required) on bills and cash receipts with full audit trail.
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(['ALL', 'Pending', 'Posted', 'Correction Required'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setPostingFilter(st)}
                    className={`px-3 py-1.5 rounded-lg text-[10px] font-black uppercase ${
                      postingFilter === st
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 border border-slate-100 rounded-xl">
              {postingQueueItems.length === 0 ? (
                <p className="p-5 text-xs text-slate-400 text-center">No financial events match this physical posting filter.</p>
              ) : (
                postingQueueItems.slice(0, 40).map((it) => (
                  <div key={it.key} className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-black text-slate-900">{it.refNo}</span>
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-bold uppercase">
                          {it.collectionName === 'remitBills' ? 'Bill' : 'Receipt'}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                            it.status === 'Posted'
                              ? 'bg-emerald-100 text-emerald-800'
                              : it.status === 'Correction Required'
                              ? 'bg-red-100 text-red-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {it.status}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {it.studentName} • NPR {it.amount.toLocaleString()} • {it.dateLabel}
                        {it.physicalRegisterRef ? ` • Folio: ${it.physicalRegisterRef}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {it.status !== 'Posted' && (
                        <button
                          type="button"
                          disabled={updatingPostingKey === it.key}
                          onClick={() => handleUpdatePostingStatus(it, 'Posted')}
                          className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-black uppercase disabled:opacity-50"
                        >
                          Mark Posted
                        </button>
                      )}
                      {it.status !== 'Correction Required' && (
                        <button
                          type="button"
                          disabled={updatingPostingKey === it.key}
                          onClick={() => handleUpdatePostingStatus(it, 'Correction Required')}
                          className="px-2.5 py-1 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded-lg text-[10px] font-black uppercase disabled:opacity-50"
                        >
                          Flag Correction
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* 1B. STUDENT FEE LIFECYCLE & APPLICABILITY RULES */}
      {subView === 'lifecycle' && (
        <form onSubmit={handleSaveStudentLifecycle} className="bg-white p-6 rounded-2xl border border-slate-200 space-y-5">
          <div>
            <h3 className="text-sm font-black uppercase text-slate-900 flex items-center gap-2">
              <UserCog className="w-4 h-4 text-indigo-600" /> Student Fee Lifecycle & Month Applicability Controls
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Configure withdrawal cutoff, mid-year admission, re-admission, transport, and scholarship effective months. Changes apply to future billing only — historical bills are strictly preserved.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="text-[11px] font-bold text-slate-600 block mb-1">Select Student</label>
              <select
                value={lifecycleStudentId}
                onChange={(e) => handleSelectLifecycleStudent(e.target.value)}
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold bg-slate-50"
                required
              >
                <option value="">Choose student...</option>
                {students.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} — Class {s.class} ({s.permanentStudentId || 'Pending ID'}) [{s.feeLifecycleStatus || 'ACTIVE'}]
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="text-[11px] font-bold text-slate-600 block mb-1">Fee Lifecycle Status</label>
              <select
                value={lifecycleForm.feeLifecycleStatus}
                onChange={(e) => setLifecycleForm({ ...lifecycleForm, feeLifecycleStatus: e.target.value as StudentFeeLifecycleStatus })}
                className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-bold bg-white"
              >
                <option value="ACTIVE">ACTIVE (Normal Monthly Billing)</option>
                <option value="WITHDRAWN">WITHDRAWN (Stop Future Billing After Cutoff)</option>
                <option value="TRANSFERRED">TRANSFERRED (Left School)</option>
                <option value="GRADUATED">GRADUATED (Passed Out)</option>
                <option value="SUSPENDED">SUSPENDED (Billing Paused)</option>
                <option value="BILLING_HOLD">BILLING_HOLD (Temporary Hold)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            {[
              { key: 'admissionMonth', label: 'Mid-Year Admission Month' },
              { key: 'withdrawalMonth', label: 'Withdrawal Cutoff Month' },
              { key: 'reAdmissionMonth', label: 'Re-Admission Month' },
              { key: 'transportStartMonth', label: 'Transport Start Month' },
              { key: 'transportEndMonth', label: 'Transport End Month' },
              { key: 'scholarshipStartMonth', label: 'Scholarship Start Month' },
              { key: 'scholarshipEndMonth', label: 'Scholarship End Month' },
            ].map((field) => (
              <div key={field.key}>
                <label className="text-[11px] font-bold text-slate-600 block mb-1">{field.label}</label>
                <select
                  value={(lifecycleForm as any)[field.key]}
                  onChange={(e) => setLifecycleForm({ ...lifecycleForm, [field.key]: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs bg-white"
                >
                  <option value="">Not Set (Full Year)</option>
                  {['Baisakh', 'Jestha', 'Asar', 'Shrawan', 'Bhadra', 'Ashwin', 'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'].map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
              </div>
            ))}
          </div>

          <div>
            <label className="text-[11px] font-bold text-slate-600 block mb-1">Audit Reason</label>
            <input
              type="text"
              value={lifecycleForm.reason}
              onChange={(e) => setLifecycleForm({ ...lifecycleForm, reason: e.target.value })}
              placeholder="e.g. Student transferred after Kartik / Transport opted in from Shrawan"
              className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs"
            />
          </div>

          <button
            type="submit"
            disabled={savingLifecycle || !lifecycleStudentId}
            className="px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-black uppercase disabled:opacity-50"
          >
            {savingLifecycle ? 'Saving Lifecycle Rules...' : 'Save Student Fee Lifecycle & Applicability'}
          </button>
        </form>
      )}

      {/* 2. GOVERNANCE, POLICY & PRIMARY ADMIN APPROVAL PIN */}
      {subView === 'governance' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleSavePolicy}
            className="lg:col-span-6 bg-white p-6 rounded-2xl border border-slate-200 space-y-4"
          >
            <h3 className="text-sm font-black uppercase text-slate-900 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-600" /> Configurable Governance Thresholds (NPR)
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="text-[11px] font-bold text-slate-600 block mb-1">Concession Threshold (NPR)</label>
                <input
                  type="number"
                  min={0}
                  value={policy.concessionApprovalThreshold}
                  onChange={(e) =>
                    setPolicy({ ...policy, concessionApprovalThreshold: Math.max(0, Math.round(Number(e.target.value))) })
                  }
                  disabled={!isPrimaryAdmin}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-mono font-bold"
                />
              </div>
              <div>
                <label className="text-[11px] font-bold text-slate-600 block mb-1">Petty Cash Review (NPR)</label>
                <input
                  type="number"
                  min={0}
                  value={policy.pettyCashReviewThreshold}
                  onChange={(e) =>
                    setPolicy({ ...policy, pettyCashReviewThreshold: Math.max(0, Math.round(Number(e.target.value))) })
                  }
                  disabled={!isPrimaryAdmin}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-mono font-bold"
                />
              </div>
              <div>
                <label className="text-[11px] font-bold text-slate-600 block mb-1">Undo Window (Hours)</label>
                <input
                  type="number"
                  min={1}
                  max={72}
                  value={policy.undoWindowHours}
                  onChange={(e) =>
                    setPolicy({ ...policy, undoWindowHours: Math.max(1, Math.round(Number(e.target.value))) })
                  }
                  disabled={!isPrimaryAdmin}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-mono font-bold"
                />
              </div>
            </div>
            <p className="text-[11px] text-slate-500">
              Physical Cash Only Mode: <strong>{policy.cashOnlyMode ? 'ENFORCED (Whole Integer NPR)' : 'Off'}</strong> •
              Only Primary Admin can modify thresholds.
            </p>
            {isPrimaryAdmin && (
              <button
                type="submit"
                disabled={savingPolicy}
                className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-black uppercase"
              >
                {savingPolicy ? 'Saving Policy...' : 'Save Governance Policy'}
              </button>
            )}
          </form>

          <form
            onSubmit={handleSavePrimaryPin}
            className="lg:col-span-6 bg-white p-6 rounded-2xl border border-slate-200 space-y-4"
          >
            <h3 className="text-sm font-black uppercase text-slate-900 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-amber-600" /> Dedicated Primary Admin Approval PIN
            </h3>
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs flex flex-wrap gap-3 justify-between">
              <span>
                Status:{' '}
                <strong className={pinStatus?.configured ? 'text-emerald-700' : 'text-amber-700'}>
                  {pinStatus?.configured ? 'CONFIGURED (Salted scrypt)' : 'NOT SET'}
                </strong>
              </span>
              <span>
                Lockout:{' '}
                <strong className={pinStatus?.locked ? 'text-red-600' : 'text-slate-700'}>
                  {pinStatus?.locked ? `LOCKED (${Math.ceil((pinStatus.remainingLockMs || 0) / 60000)}m)` : 'Active'}
                </strong>
              </span>
              <span>
                Failed Attempts: <strong>{pinStatus?.failedAttempts ?? 0}/{pinStatus?.maxPinFailures ?? 5}</strong>
              </span>
            </div>
            {isPrimaryAdmin ? (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <input
                    type="password"
                    inputMode="numeric"
                    placeholder="New 6-12 digit PIN"
                    value={pinInput}
                    onChange={(e) => setPinInput(e.target.value)}
                    className="px-3 py-2 border border-slate-200 rounded-xl text-xs font-mono"
                    required
                  />
                  <input
                    type="password"
                    inputMode="numeric"
                    placeholder="Confirm Approval PIN"
                    value={pinConfirm}
                    onChange={(e) => setPinConfirm(e.target.value)}
                    className="px-3 py-2 border border-slate-200 rounded-xl text-xs font-mono"
                    required
                  />
                </div>
                <button
                  type="submit"
                  disabled={savingPin}
                  className="px-4 py-2.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-black uppercase"
                >
                  {savingPin ? 'Hashing & Saving...' : pinStatus?.configured ? 'Rotate Approval PIN' : 'Set Primary Approval PIN'}
                </button>
              </>
            ) : (
              <p className="text-xs text-slate-500">
                Only the Primary Admin can set or rotate the institutional Approval PIN.
              </p>
            )}
          </form>

          {/* Pending Approvals Queue */}
          <div className="lg:col-span-12 bg-white p-6 rounded-2xl border border-slate-200 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h3 className="text-sm font-black uppercase text-slate-900">
                Sensitive Operation Approval Queue ({approvalRequests.length})
              </h3>
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  placeholder="Optional Primary PIN"
                  value={approvalPinPrompt}
                  onChange={(e) => setApprovalPinPrompt(e.target.value)}
                  className="px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-mono"
                />
                <button
                  type="button"
                  onClick={loadGovernanceData}
                  className="p-2 border border-slate-200 rounded-lg hover:bg-slate-50"
                  title="Refresh queue"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {approvalRequests.length === 0 ? (
              <p className="text-xs text-slate-400 text-center py-6">No sensitive approval requests logged.</p>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-100 rounded-xl">
                {approvalRequests.slice(0, 25).map((req) => (
                  <div key={req.id} className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-black text-slate-900">{req.operationType}</span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                            req.status === 'PENDING'
                              ? 'bg-amber-100 text-amber-800'
                              : req.status === 'APPROVED' || req.status === 'EXECUTED'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-red-100 text-red-800'
                          }`}
                        >
                          {req.status}
                        </span>
                        <span className="font-mono font-bold text-slate-700">NPR {Math.round(req.amount).toLocaleString()}</span>
                      </div>
                      <p className="text-slate-500 mt-0.5">
                        Requested by {req.requestedByName} • Target: {req.targetId || req.studentId || '-'} • {req.reason}
                      </p>
                    </div>
                    {req.status === 'PENDING' && (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={processingApprovalId === req.id}
                          onClick={() => handleApproveRequest(req)}
                          className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-black uppercase"
                        >
                          Approve
                        </button>
                        {isPrimaryAdmin && (
                          <button
                            type="button"
                            disabled={processingApprovalId === req.id}
                            onClick={() => handleRejectRequest(req)}
                            className="px-3 py-1.5 bg-red-50 hover:bg-red-100 text-red-700 rounded-lg text-[11px] font-black uppercase flex items-center gap-1"
                          >
                            <XCircle className="w-3.5 h-3.5" /> Reject
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 3. DAILY CASH CLOSING & HANDOVER */}
      {subView === 'daily_closing' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 bg-white p-6 rounded-2xl border border-slate-200 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h3 className="text-sm font-black uppercase text-slate-900 flex items-center gap-2">
                <Calculator className="w-4 h-4 text-blue-600" /> Physical Cash Drawer Closing & Denomination Count
              </h3>
              {isSelectedDateAlreadyClosed && (
                <span className="px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black uppercase flex items-center gap-1">
                  <Lock className="w-3 h-3" /> CLOSED & LOCKED
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-[11px] font-bold text-slate-600 block mb-1">BS Date (YYYY-MM-DD)</label>
                <input
                  type="text"
                  value={closingDateBS}
                  onChange={(e) => setClosingDateBS(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-mono font-bold"
                />
              </div>
              <div>
                <label className="text-[11px] font-bold text-slate-600 block mb-1">Opening Cash Balance (NPR)</label>
                <input
                  type="number"
                  min={0}
                  value={openingCash}
                  onChange={(e) => setOpeningCash(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-mono font-bold"
                />
              </div>
            </div>

            {/* NPR Denomination Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
              {NPR_DENOMINATIONS.map((denom) => (
                <div key={denom} className="bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                  <label className="text-[10px] font-black text-slate-500 block">NPR {denom} ×</label>
                  <input
                    type="number"
                    min={0}
                    value={denominations[denom]}
                    onChange={(e) =>
                      setDenominations({
                        ...denominations,
                        [denom]: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                      })
                    }
                    className="w-full mt-1 px-2 py-1 bg-white border border-slate-200 rounded-lg text-xs font-mono font-bold"
                  />
                </div>
              ))}
              <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                <label className="text-[10px] font-black text-slate-500 block">Loose Coins (NPR)</label>
                <input
                  type="number"
                  min={0}
                  value={denominations.coins || 0}
                  onChange={(e) =>
                    setDenominations({
                      ...denominations,
                      coins: Math.max(0, Math.round(Number(e.target.value) || 0)),
                    })
                  }
                  className="w-full mt-1 px-2 py-1 bg-white border border-slate-200 rounded-lg text-xs font-mono font-bold"
                />
              </div>
            </div>

            {/* Expected vs Counted Summary */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                <span className="text-[10px] font-bold text-emerald-700 uppercase block">Gross Collections</span>
                <strong className="font-mono text-sm text-emerald-900">
                  NPR {closingComputation.grossFeeCashCollections.toLocaleString()}
                </strong>
              </div>
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200">
                <span className="text-[10px] font-bold text-rose-700 uppercase block">Refunds + Petty</span>
                <strong className="font-mono text-sm text-rose-900">
                  NPR {(closingComputation.refundsOutflow + closingComputation.pettyCashOutflow).toLocaleString()}
                </strong>
              </div>
              <div className="p-3 rounded-xl bg-blue-50 border border-blue-200">
                <span className="text-[10px] font-bold text-blue-700 uppercase block">Expected Closing</span>
                <strong className="font-mono text-sm text-blue-900">
                  NPR {closingComputation.expectedClosingCash.toLocaleString()}
                </strong>
              </div>
              <div
                className={`p-3 rounded-xl border ${
                  closingComputation.variance === 0
                    ? 'bg-emerald-50 border-emerald-200'
                    : 'bg-amber-50 border-amber-300'
                }`}
              >
                <span className="text-[10px] font-bold uppercase block">Counted / Variance</span>
                <strong className="font-mono text-sm">
                  NPR {closingComputation.countedActualCash.toLocaleString()} ({closingComputation.variance >= 0 ? '+' : ''}
                  {closingComputation.variance.toLocaleString()})
                </strong>
              </div>
            </div>

            {closingComputation.variance !== 0 && (
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 space-y-3">
                <p className="text-xs font-black text-amber-900 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4" /> Non-Zero Cash Variance Detected — Primary Admin Approval Required
                </p>
                <input
                  type="text"
                  placeholder="Mandatory variance explanation (required)"
                  value={varianceExplanation}
                  onChange={(e) => setVarianceExplanation(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-amber-300 rounded-xl text-xs"
                />
                {!isPrimaryAdmin && (
                  <input
                    type="password"
                    inputMode="numeric"
                    placeholder="Primary Admin Approval PIN"
                    value={varianceApprovalPin}
                    onChange={(e) => setVarianceApprovalPin(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-amber-300 rounded-xl text-xs font-mono"
                  />
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="text"
                placeholder="Handed Over To (Name / Role)"
                value={handedOverTo}
                onChange={(e) => setHandedOverTo(e.target.value)}
                className="px-3 py-2 border border-slate-200 rounded-xl text-xs"
              />
              <input
                type="text"
                placeholder="Handover Note (optional)"
                value={handoverNote}
                onChange={(e) => setHandoverNote(e.target.value)}
                className="px-3 py-2 border border-slate-200 rounded-xl text-xs"
              />
            </div>

            <button
              type="button"
              disabled={submittingClosing || isSelectedDateAlreadyClosed}
              onClick={handleSubmitDailyClosing}
              className="w-full py-3 bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 text-white rounded-xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2"
            >
              <Lock className="w-4 h-4" />
              {isSelectedDateAlreadyClosed
                ? `Date ${closingDateBS} Already Closed`
                : submittingClosing
                ? 'Locking Daily Closing...'
                : `Submit & Lock Daily Cash Closing (${closingDateBS})`}
            </button>
          </div>

          <div className="lg:col-span-5 bg-white p-6 rounded-2xl border border-slate-200 space-y-4">
            <h3 className="text-sm font-black uppercase text-slate-900">Closed Days Audit History</h3>
            <div className="max-h-96 overflow-y-auto divide-y divide-slate-100 border border-slate-100 rounded-xl">
              {closingsHistory.length === 0 ? (
                <p className="p-4 text-xs text-slate-400 text-center">No daily cash closings locked yet.</p>
              ) : (
                closingsHistory.map((c) => (
                  <div key={c.id} className="p-3 text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-black text-slate-900">{c.dateBS}</span>
                      <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black">
                        {c.status}
                      </span>
                    </div>
                    <p className="text-slate-600">
                      Expected: <strong>NPR {Math.round(c.expectedClosingCash).toLocaleString()}</strong> • Counted:{' '}
                      <strong>NPR {Math.round(c.countedActualCash).toLocaleString()}</strong> • Variance:{' '}
                      <strong className={c.variance === 0 ? 'text-emerald-700' : 'text-amber-700'}>
                        {c.variance >= 0 ? '+' : ''}
                        {Math.round(c.variance).toLocaleString()}
                      </strong>
                    </p>
                    <p className="text-[11px] text-slate-400">
                      Closed by {c.closedByName} {c.handedOverTo ? `• Handed to: ${c.handedOverTo}` : ''}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* 4. YEAR-WISE ROLLOVER DRY-RUN PREVIEW */}
      {subView === 'rollover' && (
        <div className="bg-white p-6 rounded-2xl border border-slate-200 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-black uppercase text-slate-900 flex items-center gap-2">
                <CalendarClock className="w-4 h-4 text-indigo-600" /> Safe Academic Year Rollover Preview (Dry-Run)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Carries forward unpaid balances as Opening Liabilities linked to original bill refs (zero duplicate revenue or bills).
              </p>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <input
                type="text"
                value={rolloverFromYear}
                onChange={(e) => setRolloverFromYear(e.target.value)}
                className="w-20 px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono font-bold text-center"
              />
              <span className="font-bold text-slate-400">&rarr;</span>
              <input
                type="text"
                value={rolloverToYear}
                onChange={(e) => setRolloverToYear(e.target.value)}
                className="w-20 px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono font-bold text-center"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 text-xs">
            <div className="p-4 rounded-xl bg-red-50 border border-red-200">
              <span className="text-[10px] font-black uppercase text-red-700 block">Students w/ Opening Due</span>
              <strong className="text-xl font-black text-red-900">{rolloverPreview.totalStudentsWithOpeningDue}</strong>
            </div>
            <div className="p-4 rounded-xl bg-red-50 border border-red-200">
              <span className="text-[10px] font-black uppercase text-red-700 block">Total Opening Liability</span>
              <strong className="text-xl font-black font-mono text-red-900">
                NPR {rolloverPreview.totalOpeningDueLiability.toLocaleString()}
              </strong>
            </div>
            <div className="p-4 rounded-xl bg-blue-50 border border-blue-200">
              <span className="text-[10px] font-black uppercase text-blue-700 block">Carried Advance Credits</span>
              <strong className="text-xl font-black font-mono text-blue-900">
                NPR {rolloverPreview.totalOpeningAdvanceCredit.toLocaleString()}
              </strong>
            </div>
            <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200">
              <span className="text-[10px] font-black uppercase text-emerald-700 block">Duplicate Revenue Created</span>
              <strong className="text-xl font-black font-mono text-emerald-900">NPR 0 (Guaranteed)</strong>
            </div>
          </div>

          <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 border border-slate-100 rounded-xl">
            {rolloverPreview.studentPreviews.length === 0 ? (
              <p className="p-5 text-xs text-slate-400 text-center">
                No unpaid balances or advance credits to carry forward from {rolloverFromYear} to {rolloverToYear}.
              </p>
            ) : (
              rolloverPreview.studentPreviews.map((p) => (
                <div key={p.studentId} className="p-3.5 flex items-center justify-between text-xs">
                  <div>
                    <p className="font-bold text-slate-900">
                      {p.studentName}{' '}
                      <span className="font-mono text-[10px] text-slate-500">{p.permanentStudentId || '-'}</span>
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Unpaid Bills Referenced: {p.unpaidBillCount} (
                      {p.unpaidBillRefs.map((r) => r.billNo).slice(0, 4).join(', ')})
                    </p>
                  </div>
                  <div className="text-right font-mono">
                    <span className="block font-black text-red-700">
                      Due: NPR {p.openingDueLiability.toLocaleString()}
                    </span>
                    {p.openingAdvanceCredit > 0 && (
                      <span className="block text-[11px] font-bold text-blue-700">
                        Adv: NPR {p.openingAdvanceCredit.toLocaleString()}
                      </span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* 5. READ-ONLY FINANCIAL RECONCILIATION DIAGNOSTICS */}
      {subView === 'reconciliation' && (
        <div className="bg-white p-6 rounded-2xl border border-slate-200 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-black uppercase text-slate-900 flex items-center gap-2">
                <Activity className="w-4 h-4 text-emerald-600" /> Read-Only Integrity & Reconciliation Diagnostics
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Strictly read-only scan (mutates 0 records). Produces dry-run findings for Primary Admin review.
              </p>
            </div>
            <button
              type="button"
              disabled={runningRecon}
              onClick={handleRunReconciliation}
              className="px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-black uppercase flex items-center gap-2"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${runningRecon ? 'animate-spin' : ''}`} />
              {runningRecon ? 'Scanning...' : 'Run Read-Only Diagnostics'}
            </button>
          </div>

          {reconReport && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs flex flex-wrap gap-4 justify-between">
                <span>
                  Mode: <strong className="text-emerald-700">STRICTLY READ-ONLY (Mutated: {reconReport.mutatedRecords})</strong>
                </span>
                <span>
                  Scanned: <strong>{reconReport.counts.students}</strong> students,{' '}
                  <strong>{reconReport.counts.remitBills}</strong> bills,{' '}
                  <strong>{reconReport.counts.transactions}</strong> receipts
                </span>
                <span>
                  Findings: <strong>{reconReport.findings.length}</strong>
                </span>
              </div>

              {reconReport.findings.length === 0 ? (
                <div className="p-6 text-center bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 text-xs font-bold">
                  All scanned ledgers, bills, advances, cash entries, permanent IDs, and physical folios passed integrity verification.
                </div>
              ) : (
                <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-xl">
                  {reconReport.findings.map((f, idx) => (
                    <div key={`${f.code}_${idx}`} className="p-3.5 text-xs space-y-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`px-2 py-0.5 rounded-md text-[10px] font-black ${
                            f.severity === 'HIGH'
                              ? 'bg-red-100 text-red-800'
                              : f.severity === 'MEDIUM'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {f.severity}
                        </span>
                        <span className="font-black text-slate-900">{f.title}</span>
                        <span className="font-mono text-[10px] text-slate-400">[{f.code}]</span>
                      </div>
                      <p className="text-slate-600">{f.details}</p>
                      <p className="text-[11px] font-semibold text-indigo-700">
                        Dry-Run Proposal: {f.proposedDryRunAction}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 6. ONE-WAY BACKUP & AUTHORIZED CSV SNAPSHOTS */}
      {subView === 'backup' && (
        <div className="space-y-6">
          <div className="bg-white p-6 rounded-2xl border border-slate-200 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-black uppercase text-slate-900 flex items-center gap-2">
                  <Database className="w-4 h-4 text-blue-600" /> One-Way Firestore Backup & Authorized Snapshots
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Strict one-way export ({BACKUP_SHEET_TABS.length} structured tabs). Sensitive credentials/PINs/tokens are scrubbed; Firestore remains sole source of truth.
                </p>
              </div>
              <button
                type="button"
                disabled={runningBackup}
                onClick={handleTriggerServerBackup}
                className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-black uppercase flex items-center gap-2 disabled:opacity-50"
              >
                <FileSpreadsheet className="w-4 h-4" />
                {runningBackup ? 'Generating Snapshot...' : 'Run 14-Tab Server Backup Job'}
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              {BACKUP_SHEET_TABS.map((tab) => (
                <span
                  key={tab}
                  className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 font-mono text-[10px] font-bold"
                >
                  {tab}
                </span>
              ))}
            </div>

            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div>
                  <p className="text-xs font-black uppercase text-slate-900">
                    Server-Side Google Service Account Export (Zero OAuth Popups)
                  </p>
                  <p className="text-[11px] text-slate-600">
                    Share one Google Sheet (recommended) or Shared Drive folder as <strong>Editor</strong> with this Service Account email, paste its link below once, then click Push anytime.
                  </p>
                </div>
                {sheetsConfig?.targetSpreadsheetUrl && (
                  <a
                    href={sheetsConfig.targetSpreadsheetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[11px] font-black inline-flex items-center gap-1.5 shrink-0"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open Configured Sheet
                  </a>
                )}
              </div>

              {sheetsConfig?.serviceAccountEmail && (
                <div className="flex flex-wrap items-center gap-2 bg-white px-3 py-2 rounded-lg border border-slate-200">
                  <span className="text-[10px] font-black uppercase text-slate-500">Service Account:</span>
                  <code className="text-[11px] font-mono font-bold text-slate-800 break-all">
                    {sheetsConfig.serviceAccountEmail}
                  </code>
                  <button
                    type="button"
                    onClick={handleCopyServiceAccountEmail}
                    className="ml-auto px-2.5 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-800 text-[10px] font-black uppercase inline-flex items-center gap-1"
                  >
                    <Copy className="w-3 h-3" />
                    {copiedSaEmail ? 'Copied!' : 'Copy Email'}
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[10px] font-black uppercase text-slate-600 mb-1">
                    Target Shared Google Sheet URL or ID (Recommended)
                  </label>
                  <input
                    type="text"
                    value={targetSpreadsheetInput}
                    onChange={(e) => setTargetSpreadsheetInput(e.target.value)}
                    disabled={!isPrimaryAdmin || Boolean(sheetsConfig?.hasEnvSpreadsheetOverride)}
                    placeholder="https://docs.google.com/spreadsheets/d/..."
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-black uppercase text-slate-600 mb-1">
                    Or Shared Google Drive Folder URL / ID (Optional)
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={targetFolderInput}
                      onChange={(e) => setTargetFolderInput(e.target.value)}
                      disabled={!isPrimaryAdmin || Boolean(sheetsConfig?.hasEnvFolderOverride)}
                      placeholder="https://drive.google.com/drive/folders/..."
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 disabled:bg-slate-100"
                    />
                    {isPrimaryAdmin && (
                      <button
                        type="button"
                        disabled={savingSheetsConfig}
                        onClick={handleSaveSheetsTarget}
                        className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-black shrink-0 disabled:opacity-50"
                      >
                        {savingSheetsConfig ? 'Saving...' : 'Save Target'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="pt-3 border-t border-slate-100 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={exportingExcel}
                onClick={handleDownloadExcelWorkbook}
                className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black flex items-center gap-1.5 disabled:opacity-50"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                {exportingExcel ? 'Building .xlsx...' : 'Download 14-Tab Excel (.xlsx)'}
              </button>
              <button
                type="button"
                disabled={pushingSheets}
                onClick={handlePushToGoogleSheets}
                className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-black flex items-center gap-1.5 disabled:opacity-50"
              >
                <UploadCloud className="w-3.5 h-3.5" />
                {pushingSheets ? 'Pushing via Service Account...' : 'Push One-Way Google Sheet'}
              </button>
              <button
                type="button"
                onClick={handleDownloadAndVerifyIndependentJson}
                className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-black flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" /> Independent JSON + SHA-256
              </button>
              <button
                type="button"
                onClick={handleRunStagingRestoreDryRun}
                className="px-3.5 py-2 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 rounded-xl text-xs font-black flex items-center gap-1.5"
              >
                <CheckSquare className="w-3.5 h-3.5" /> Verify Backup (Staging Dry-Run)
              </button>
              <button
                type="button"
                onClick={() => handleDownloadCsvSnapshot('transactions')}
                className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-xs font-bold flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" /> Transactions CSV
              </button>
              <button
                type="button"
                onClick={() => handleDownloadCsvSnapshot('remit_bills')}
                className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-xs font-bold flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" /> Remit Bills CSV
              </button>
              <button
                type="button"
                onClick={() => handleDownloadCsvSnapshot('student_physical_registers')}
                className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-xs font-bold flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" /> Physical Registers CSV
              </button>
              <button
                type="button"
                onClick={() => handleDownloadCsvSnapshot('daily_cash_closings')}
                className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-xs font-bold flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" /> Daily Closings CSV
              </button>
            </div>

            {banner && (
              <div
                className={`p-3.5 rounded-xl border text-xs font-bold flex items-center gap-2 ${
                  banner.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : banner.type === 'error'
                      ? 'bg-red-50 border-red-200 text-red-800'
                      : 'bg-blue-50 border-blue-200 text-blue-800'
                }`}
              >
                {banner.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                )}
                <span>{banner.message}</span>
              </div>
            )}

            {sheetsPushGuidance && (
              <div className="p-4 rounded-xl border border-amber-300 bg-amber-50 text-amber-950 text-xs space-y-2">
                <p className="font-black uppercase text-amber-900">
                  Google Cloud / Sharing Setup Needed ({sheetsPushGuidance.errorCode || 'ACTION_REQUIRED'})
                </p>
                <p className="leading-relaxed">{sheetsPushGuidance.message}</p>
                {sheetsPushGuidance.serviceAccountEmail && (
                  <p className="font-mono text-[11px] bg-white px-2.5 py-1.5 rounded border border-amber-200 break-all">
                    Service Account Email: <strong>{sheetsPushGuidance.serviceAccountEmail}</strong>
                  </p>
                )}
                {sheetsPushGuidance.activationUrls && sheetsPushGuidance.activationUrls.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {sheetsPushGuidance.activationUrls.map((url) => (
                      <a
                        key={url}
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-3 py-1.5 rounded-lg bg-amber-900 hover:bg-amber-950 text-white text-[11px] font-black inline-flex items-center gap-1.5"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Enable Required Google API
                      </a>
                    ))}
                  </div>
                )}
              </div>
            )}

            {restoreVerification && (
              <div
                className={`p-4 rounded-xl border text-xs space-y-1.5 ${
                  restoreVerification.valid
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-red-50 border-red-200 text-red-900'
                }`}
              >
                <p className="font-black uppercase">
                  Staging Restore Rehearsal: {restoreVerification.valid ? 'PASSED (0 Production Writes)' : 'FAILED'}
                </p>
                <p>
                  SHA-256 Checksum: <strong>{restoreVerification.checksumMatched ? 'VERIFIED' : 'MISMATCH'}</strong> • 14-Tab Schema:{' '}
                  <strong>{restoreVerification.schemaComplete ? 'COMPLETE' : 'INCOMPLETE'}</strong> • Academic Year:{' '}
                  <strong>{restoreVerification.academicYearMatched ? `${restoreVerification.packageAcademicYear || academicYear} BS MATCHED` : 'MISMATCH'}</strong> • Secret Scan:{' '}
                  <strong>{restoreVerification.zeroSensitiveKeysDetected ? '0 LEAKS' : 'LEAK DETECTED'}</strong> • Records:{' '}
                  <strong>{restoreVerification.totalRestoredRecords}</strong> • Audit:{' '}
                  <strong>{restoreVerification.auditPersisted ? `PERSISTED (${restoreVerification.auditId || restoreVerification.finalAuditStatus})` : 'NOT PERSISTED'}</strong>
                </p>
                <p className="font-mono text-[11px]">
                  Staged Totals — Active Bills: NPR {restoreVerification.financialTotals.activeBillsTotal.toLocaleString()} • Collections: NPR{' '}
                  {restoreVerification.financialTotals.successfulCollectionsTotal.toLocaleString()} • Refunds: NPR{' '}
                  {restoreVerification.financialTotals.refundsTotal.toLocaleString()}
                </p>
              </div>
            )}
          </div>

          <div className="bg-white p-6 rounded-2xl border border-slate-200 space-y-3">
            <h3 className="text-sm font-black uppercase text-slate-900">Server Backup Job Outbox History</h3>
            {backupJobs.length === 0 ? (
              <p className="text-xs text-slate-400 text-center py-4">No server backup jobs recorded yet.</p>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-100 rounded-xl">
                {backupJobs.slice(0, 15).map((job) => {
                  const sheetHref =
                    job.spreadsheetUrl ||
                    (job.spreadsheetId ? `https://docs.google.com/spreadsheets/d/${job.spreadsheetId}` : null);
                  return (
                    <div key={job.id} className="p-3 text-xs flex items-center justify-between gap-2">
                      <div>
                        <p className="font-mono font-bold text-slate-900">
                          {job.id} • {job.academicYear} BS
                          {job.sourceProjectId ? ` • [${job.sourceProjectId}]` : ''}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          By {job.initiatedByEmail || job.triggeredByEmail || job.initiatedByUid || job.triggeredByName || 'Admin'} • {job.tabCount || 14} tabs • {job.totalRows || 0}{' '}
                          rows{Number(job.retryCount || 0) > 0 ? ` • ${job.retryCount} retries` : ''}
                          {job.spreadsheetId ? ` • Sheet ID: ${job.spreadsheetId}` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        {sheetHref && (
                          <a
                            href={sheetHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[10px] font-black uppercase transition-colors"
                          >
                            Open Google Sheet ↗
                          </a>
                        )}
                        <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-black ${
                          job.status === 'FAILED'
                            ? 'bg-red-100 text-red-800'
                            : job.status === 'READY_FOR_CLIENT_SYNC'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-emerald-100 text-emerald-800'
                        }`}>
                          {job.status || 'COMPLETED'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
