import ExcelJS from 'exceljs';
import { sha256HexSync } from './feePolicyEngine';

/**
 * One-Way Firestore -> Google Sheets Backup & Authorized Excel Snapshot Engine
 * - Strict 14-tab structured schema (Firestore is ALWAYS source of truth; zero sheet-to-DB writeback)
 * - Professional README_METADATA overview sheet with school info, backup ID, export status,
 *   per-tab record counts, empty-tab indicators, integrity checksums, and financial control totals
 * - Preserves expected column schema headers on empty tabs with explicit message:
 *   "No records available for this snapshot."
 * - Scrubs all sensitive keys (passwords, hashes, salts, tokens, PINs, secrets)
 * - Applies professional styling (navy headers, frozen row 1, basic filters, alternating row banding,
 *   sensible auto-resized column widths, text wrapping, date formatting, and integer NPR currency formatting)
 *   without altering any underlying financial or record values.
 */

export const BACKUP_SHEET_TABS = [
  'students',
  'fee_structures',
  'fee_structure_versions',
  'student_physical_registers',
  'remit_bills',
  'bill_items',
  'student_fees',
  'transactions',
  'student_advances',
  'refund_records',
  'cash_ledger',
  'daily_cash_closings',
  'fee_approval_requests',
  'audit_summary'
] as const;

export type BackupSheetTabName = (typeof BACKUP_SHEET_TABS)[number];

export const EMPTY_SNAPSHOT_MESSAGE = 'No records available for this snapshot.';

export const EXPECTED_TAB_SCHEMAS: Record<BackupSheetTabName, readonly string[]> = {
  students: [
    'id',
    'permanentStudentId',
    'fullName',
    'role',
    'class',
    'section',
    'rollNumber',
    'guardianName',
    'contactNumber',
    'academicYear',
    'status',
    'createdAt'
  ],
  fee_structures: [
    'id',
    'academicYear',
    'className',
    'tuition',
    'admission',
    'annual',
    'exam',
    'computer',
    'source',
    'updatedAt'
  ],
  fee_structure_versions: [
    'id',
    'academicYear',
    'versionNumber',
    'status',
    'effectiveFrom',
    'createdBy',
    'createdAt'
  ],
  student_physical_registers: [
    'id',
    'studentId',
    'permanentStudentId',
    'studentName',
    'academicYear',
    'registerName',
    'folioNumber',
    'openingBalance',
    'totalBilled',
    'totalPaid',
    'closingBalance',
    'updatedAt'
  ],
  remit_bills: [
    'id',
    'billNo',
    'studentId',
    'permanentStudentId',
    'studentName',
    'className',
    'academicYear',
    'month',
    'totalAmount',
    'paidAmount',
    'dueAmount',
    'status',
    'createdAt'
  ],
  bill_items: [
    'id',
    'billId',
    'billNo',
    'studentId',
    'academicYear',
    'title',
    'category',
    'amount'
  ],
  student_fees: [
    'id',
    'studentId',
    'academicYear',
    'title',
    'category',
    'amount',
    'paidAmount',
    'dueAmount',
    'status',
    'dueDate'
  ],
  transactions: [
    'id',
    'receiptNo',
    'studentId',
    'permanentStudentId',
    'studentName',
    'academicYear',
    'amount',
    'cashTendered',
    'changeReturned',
    'advanceApplied',
    'advanceCreated',
    'paymentMethod',
    'status',
    'paymentDate',
    'createdAt'
  ],
  student_advances: [
    'id',
    'studentId',
    'permanentStudentId',
    'academicYear',
    'originalAmount',
    'usedAmount',
    'remainingAmount',
    'status',
    'createdAt',
    'updatedAt'
  ],
  refund_records: [
    'id',
    'refundNo',
    'studentId',
    'transactionId',
    'receiptNo',
    'academicYear',
    'refundAmount',
    'reason',
    'approvedBy',
    'status',
    'createdAt'
  ],
  cash_ledger: [
    'id',
    'entryType',
    'type',
    'referenceId',
    'studentId',
    'academicYear',
    'amount',
    'balanceAfter',
    'description',
    'createdAt'
  ],
  daily_cash_closings: [
    'id',
    'dateBS',
    'academicYear',
    'expectedCash',
    'countedCash',
    'netCash',
    'variance',
    'status',
    'closedBy',
    'closedAt'
  ],
  fee_approval_requests: [
    'id',
    'operationType',
    'targetType',
    'targetId',
    'requestedAmount',
    'approvalAmount',
    'status',
    'requestedBy',
    'approvedBy',
    'createdAt',
    'consumedAt'
  ],
  audit_summary: [
    'id',
    'action',
    'category',
    'targetType',
    'targetId',
    'actorEmail',
    'actorRole',
    'academicYear',
    'result',
    'reason',
    'timestamp',
    'createdAt'
  ]
};

export const TAB_DESCRIPTIONS: Record<BackupSheetTabName, string> = {
  students: 'Master student directory with permanent STU000001 IDs, class/section enrollment, and guardian contact metadata',
  fee_structures: 'Class-wise NPR fee structure configuration (Tuition, Admission, Annual, Exam, Computer)',
  fee_structure_versions: 'Immutable version history of approved academic-year fee structure changes',
  student_physical_registers: 'Physical fee register book & folio mappings with historical ledger balance summaries',
  remit_bills: 'Issued student fee bills/invoices with total, paid, and outstanding due amounts in integer NPR',
  bill_items: 'Line-item charge breakdown derived from issued fee bills',
  student_fees: 'Individual student fee assignments, concessions, and obligation tracking',
  transactions: 'Physical cash collection receipts, tendered cash, change returned, and advance allocations',
  student_advances: 'Student advance credit ledger tracking original, utilized, and remaining advance balances',
  refund_records: 'Primary Admin PIN-authorized cash refunds and payment reversals',
  cash_ledger: 'Chronological double-checked cash movement and running balance ledger',
  daily_cash_closings: 'Daily physical NPR denomination counts, expected cash reconciliation, and day-lock records',
  fee_approval_requests: 'Primary Admin single-use amount-bound approval requests (tokens scrubbed)',
  audit_summary: 'Immutable financial and administrative governance audit trail'
};

const SENSITIVE_FIELD_PATTERN = /(password|passhash|pinhash|salt|token|secret|privatekey|apikey|cookie|sessionseal|otp)/i;

const NPR_CURRENCY_FIELD_PATTERN =
  /^(amount|totalAmount|paidAmount|dueAmount|refundAmount|originalAmount|usedAmount|remainingAmount|cashTendered|changeReturned|advanceApplied|advanceCreated|openingBalance|totalBilled|totalPaid|closingBalance|expectedCash|countedCash|netCash|variance|requestedAmount|approvalAmount|balanceAfter|tuition|admission|annual|exam|computer|library|sports|lab|transport|hostel|misc|totalFee|tuitionFee|admissionFee|annualFee|examFee|computerFee|libraryFee|sportsFee|labFee|transportFee|hostelFee|miscFee|monthlyFee|scholarshipAmount|fee|fineAmount|discountAmount|concessionAmount|netAmount|finalAmount)$/i;

const INTEGER_COUNT_FIELD_PATTERN =
  /^(versionNumber|retryCount|tabCount|totalRows|rollNumber|rollNo|folioNumber|monthOrder|count|recordCount)$/i;

const DATE_TIME_FIELD_PATTERN =
  /^(createdAt|updatedAt|generatedAtIso|exportedAtIso|completedAtIso|failedAtIso|timestamp|paymentDate|dueDate|effectiveFrom|closedAt|approvedAt|consumedAt|dateBS|dateAD|lastSuccessfulBackupIso)$/i;

const CENTER_CODE_FIELD_PATTERN =
  /^(permanentStudentId|academicYear|class|className|section|status|role|direction|paymentMethod|entryType|type|operationType|targetType|result|checksum|month)$/i;

export type ColumnFormatKind = 'CURRENCY_NPR' | 'INTEGER' | 'DATE_TIME' | 'CODE_CENTER' | 'TEXT_WRAP';

export function classifyColumnFormat(headerName: string): ColumnFormatKind {
  const key = String(headerName || '').trim();
  if (NPR_CURRENCY_FIELD_PATTERN.test(key)) return 'CURRENCY_NPR';
  if (INTEGER_COUNT_FIELD_PATTERN.test(key)) return 'INTEGER';
  if (DATE_TIME_FIELD_PATTERN.test(key) || /(At|AtIso|Date|Timestamp)$/.test(key)) return 'DATE_TIME';
  if (CENTER_CODE_FIELD_PATTERN.test(key)) return 'CODE_CENTER';
  return 'TEXT_WRAP';
}

export function resolveTabHeaders(tab: BackupSheetTabName, rows: Array<Record<string, any>>): string[] {
  const expected = EXPECTED_TAB_SCHEMAS[tab] || [];
  if (!Array.isArray(rows) || rows.length === 0) {
    return [...expected];
  }
  const presentKeys = new Set<string>();
  for (const row of rows) {
    if (row && typeof row === 'object') {
      for (const k of Object.keys(row)) {
        presentKeys.add(k);
      }
    }
  }
  const ordered: string[] = [];
  for (const k of expected) {
    if (presentKeys.has(k)) {
      ordered.push(k);
      presentKeys.delete(k);
    }
  }
  for (const k of presentKeys) {
    ordered.push(k);
  }
  return ordered.length > 0 ? ordered : [...expected];
}

export function scrubSensitiveFields<T>(input: T): T {
  if (input === null || input === undefined) return input;
  if (Array.isArray(input)) {
    return input.map((item) => scrubSensitiveFields(item)) as unknown as T;
  }
  if (typeof input === 'object') {
    const out: Record<string, any> = {};
    for (const [key, val] of Object.entries(input as Record<string, any>)) {
      if (SENSITIVE_FIELD_PATTERN.test(key)) continue;
      if (val && typeof val === 'object' && typeof (val as any).toDate === 'function') {
        out[key] = (val as any).toDate().toISOString();
      } else {
        out[key] = scrubSensitiveFields(val);
      }
    }
    return out as T;
  }
  return input;
}

export interface BackupSnapshotMetadata {
  institution: string;
  direction: 'ONE_WAY_FIRESTORE_TO_BACKUP';
  academicYear: string;
  generatedAtIso: string;
  generatedBy: string;
  backupId: string;
  exportStatus: string;
  lastSuccessfulBackupIso: string | null;
  totalSheetCount: number;
  tabCount: number;
  populatedTabCount: number;
  emptyTabCount: number;
  totalRows: number;
  checksum: string;
  sha256Checksum: string;
  tabCounts: Record<string, number>;
  emptyTabs: string[];
}

export interface BackupSnapshotBundle {
  metadata: BackupSnapshotMetadata;
  datasets: Record<BackupSheetTabName, Array<Record<string, any>>>;
}

export function computeBundleFinancialTotals(bundle: BackupSnapshotBundle): {
  activeBillsTotal: number;
  successfulCollectionsTotal: number;
  refundsTotal: number;
  advancesRemainingTotal: number;
} {
  const activeBills = (bundle.datasets.remit_bills || []).filter(
    (b) => !['void', 'cancelled', 'deleted'].includes(String(b.status || '').toLowerCase())
  );
  const activeBillsTotal = activeBills.reduce((s, b) => s + Math.round(Number(b.totalAmount || 0)), 0);
  const successfulCollectionsTotal = (bundle.datasets.transactions || [])
    .filter((t) => ['SUCCESS', 'OVERRIDE_SUCCESS'].includes(String(t.status || '').toUpperCase()))
    .reduce((s, t) => s + Math.round(Number(t.amount || 0)), 0);
  const refundsTotal = (bundle.datasets.refund_records || []).reduce(
    (s, r) => s + Math.round(Number(r.refundAmount || r.amount || 0)),
    0
  );
  const advancesRemainingTotal = (bundle.datasets.student_advances || []).reduce(
    (s, a) => s + Math.round(Number(a.remainingAmount || 0)),
    0
  );
  return {
    activeBillsTotal,
    successfulCollectionsTotal,
    refundsTotal,
    advancesRemainingTotal
  };
}

export function buildStructuredBackupBundle(params: {
  academicYear: string;
  generatedBy: string;
  rawDatasets: Partial<Record<BackupSheetTabName, Array<Record<string, any>>>>;
  backupId?: string;
  exportStatus?: string;
  lastSuccessfulBackupIso?: string | null;
  generatedAtIso?: string;
}): BackupSnapshotBundle {
  const datasets = {} as Record<BackupSheetTabName, Array<Record<string, any>>>;
  const tabCounts: Record<string, number> = {};

  for (const tab of BACKUP_SHEET_TABS) {
    const rawList = Array.isArray(params.rawDatasets?.[tab]) ? params.rawDatasets[tab]! : [];
    const cleaned = rawList.map((row) => scrubSensitiveFields(row));
    datasets[tab] = cleaned;
    tabCounts[tab] = cleaned.length;
  }

  // Derive bill_items automatically if remit_bills present and bill_items omitted
  if (datasets.bill_items.length === 0 && datasets.remit_bills.length > 0) {
    const derivedItems: Array<Record<string, any>> = [];
    for (const bill of datasets.remit_bills) {
      const items = Array.isArray(bill.items)
        ? bill.items
        : Array.isArray(bill.itemizedCharges)
        ? bill.itemizedCharges
        : [];
      items.forEach((it: any, idx: number) => {
        derivedItems.push(
          scrubSensitiveFields({
            id: `${bill.id || bill.billNo || 'bill'}_item_${idx}`,
            billId: bill.id || '',
            billNo: bill.billNo || '',
            studentId: bill.studentId || '',
            academicYear: bill.academicYear || params.academicYear,
            title: String(it?.title || it?.name || ''),
            category: String(it?.category || ''),
            amount: Math.round(Number(it?.amount ?? it?.finalAmount ?? 0))
          })
        );
      });
    }
    datasets.bill_items = derivedItems;
    tabCounts.bill_items = derivedItems.length;
  }

  const totalRows = Object.values(tabCounts).reduce((a, b) => a + b, 0);
  // Deterministic lightweight checksum for metadata verification
  let hashAcc = 2166136261;
  const payload = JSON.stringify({ academicYear: params.academicYear, tabCounts, totalRows });
  for (let i = 0; i < payload.length; i++) {
    hashAcc ^= payload.charCodeAt(i);
    hashAcc = Math.imul(hashAcc, 16777619) >>> 0;
  }
  const checksum = hashAcc.toString(16).padStart(8, '0').toUpperCase();
  const sha256Checksum = sha256HexSync(JSON.stringify(datasets));
  const generatedAtIso = params.generatedAtIso || new Date().toISOString();
  const emptyTabs = BACKUP_SHEET_TABS.filter((t) => (tabCounts[t] ?? 0) === 0);
  const populatedTabCount = BACKUP_SHEET_TABS.length - emptyTabs.length;
  const backupId =
    params.backupId ||
    `BKP_${String(params.academicYear || '2083')}_${generatedAtIso.replace(/[-:TZ.]/g, '').slice(0, 14)}_${checksum}`;

  return {
    metadata: {
      institution: 'Shikshantar Academy',
      direction: 'ONE_WAY_FIRESTORE_TO_BACKUP',
      academicYear: String(params.academicYear || '2083'),
      generatedAtIso,
      generatedBy: String(params.generatedBy || 'Administrator'),
      backupId,
      exportStatus: params.exportStatus || 'COMPLETED',
      lastSuccessfulBackupIso: params.lastSuccessfulBackupIso ?? null,
      totalSheetCount: BACKUP_SHEET_TABS.length + 1, // README_METADATA + 14 structured data tabs
      tabCount: BACKUP_SHEET_TABS.length,
      populatedTabCount,
      emptyTabCount: emptyTabs.length,
      totalRows,
      checksum,
      sha256Checksum,
      tabCounts,
      emptyTabs
    },
    datasets
  };
}

/**
 * Builds the 4-column structured matrix for the `README_METADATA` overview sheet.
 * Preserves legacy 2-column key-value lookup parity (`Institution`, `Summary — ...`)
 * while providing a full executive overview, per-tab record counts, empty-tab indicators,
 * and integrity metadata.
 */
export function buildReadmeMetadataMatrix(bundle: BackupSnapshotBundle): Array<[string, string | number, string, string]> {
  const { activeBillsTotal, successfulCollectionsTotal, refundsTotal, advancesRemainingTotal } =
    computeBundleFinancialTotals(bundle);

  const emptyTabsCount = bundle.metadata.emptyTabs?.length ?? BACKUP_SHEET_TABS.filter((t) => (bundle.metadata.tabCounts[t] ?? 0) === 0).length;
  const populatedCount = bundle.metadata.tabCount - emptyTabsCount;
  const lastBackupDisplay = bundle.metadata.lastSuccessfulBackupIso
    ? bundle.metadata.lastSuccessfulBackupIso
    : 'Not available (First recorded snapshot in current session)';

  const rows: Array<[string, string | number, string, string]> = [
    ['Property / Overview Field', 'Value / Count', 'Status / Empty-Tab Indicator', 'Governance & Integrity Notes'],
    ['School Name', bundle.metadata.institution, 'VERIFIED', 'Official School ERP Financial & Academic One-Way Backup'],
    ['Institution', bundle.metadata.institution, 'VERIFIED', 'Authoritative institution identifier'],
    ['Academic Year (BS)', bundle.metadata.academicYear, 'ACTIVE_SESSION', 'Bikram Sambat academic year for this snapshot'],
    ['Backup Generated Date & Time (UTC)', bundle.metadata.generatedAtIso, 'TIMESTAMP_LOCKED', 'ISO-8601 UTC generation timestamp'],
    ['Backup ID', bundle.metadata.backupId, 'UNIQUE_SNAPSHOT_ID', 'Unique backup snapshot identifier'],
    ['Export Status', bundle.metadata.exportStatus || 'COMPLETED', 'SUCCESS', 'Empty collections are valid 0-record states and NOT export failures'],
    ['Backup Direction', bundle.metadata.direction, 'ONE_WAY_READ_ONLY', 'Firestore is the sole source of truth; never import edits back'],
    ['Generated By', bundle.metadata.generatedBy, 'AUTHORIZED_ADMIN', 'Administrator account that generated this snapshot'],
    ['Last Successful Backup Timestamp (UTC)', lastBackupDisplay, bundle.metadata.lastSuccessfulBackupIso ? 'AVAILABLE' : 'INITIAL_SNAPSHOT', 'Most recent verified backup completion timestamp'],
    ['Total Number of Tabs', bundle.metadata.totalSheetCount || BACKUP_SHEET_TABS.length + 1, '1 OVERVIEW + 14 DATA TABS', 'Includes README_METADATA overview tab + 14 structured dataset tabs'],
    ['Structured Tab Count', bundle.metadata.tabCount, '14_STRUCTURED_DATASETS', 'Machine-readable structured backup dataset tabs'],
    ['Total Records Exported', bundle.metadata.totalRows, bundle.metadata.totalRows > 0 ? 'RECORDS_VERIFIED' : EMPTY_SNAPSHOT_MESSAGE, 'Exact sum of exported records across all 14 structured tabs'],
    ['Populated Data Tabs', populatedCount, `${populatedCount} of ${bundle.metadata.tabCount} tabs populated`, 'Structured tabs containing 1 or more records'],
    ['Empty Data Tabs', emptyTabsCount, emptyTabsCount > 0 ? `${emptyTabsCount} empty tab(s) — ${EMPTY_SNAPSHOT_MESSAGE}` : '0 empty tabs (all 14 populated)', 'Empty tabs preserve their schema headers and display an explicit empty-state notice'],
    ['Snapshot Checksum', bundle.metadata.checksum, 'INTEGRITY_OK', 'Deterministic FNV-1a metadata & row-count checksum'],
    ['Dataset SHA-256 Integrity Digest', bundle.metadata.sha256Checksum, 'SHA256_VERIFIED', '64-char SHA-256 cryptographic digest of scrubbed datasets'],
    ['Sensitive-Field Scrubbing Status', 'VERIFIED (0 secrets exported)', 'SCRUBBED', 'Passwords, PIN hashes, salts, OAuth tokens, and private keys removed'],
    ['Summary — Active Remit Bills Total (NPR)', activeBillsTotal, 'INTEGER_NPR', 'Sum of totalAmount across active (non-void, non-cancelled) remit_bills'],
    ['Summary — Successful Cash Collections (NPR)', successfulCollectionsTotal, 'INTEGER_NPR', 'Sum of amount across SUCCESS and OVERRIDE_SUCCESS transactions'],
    ['Summary — Recorded Refunds (NPR)', refundsTotal, 'INTEGER_NPR', 'Sum of refundAmount across refund_records'],
    ['Summary — Active Student Advances Remaining (NPR)', advancesRemainingTotal, 'INTEGER_NPR', 'Sum of remainingAmount across student_advances'],
    ['Governance Notice', 'ONE-WAY READ-ONLY SNAPSHOT. Firestore is sole source of truth.', 'MANDATORY_POLICY', 'Do not alter values expecting sync back to Firestore'],
    ['Per-Tab Record Count Breakdown', 'Exact Record Count', 'Collection Status / Empty Indicator', 'Dataset Description & Schema Role']
  ];

  for (const tab of BACKUP_SHEET_TABS) {
    const count = bundle.metadata.tabCounts[tab] ?? (bundle.datasets[tab]?.length || 0);
    const statusIndicator =
      count > 0
        ? `POPULATED (${count} record${count === 1 ? '' : 's'})`
        : `EMPTY (0 records) — ${EMPTY_SNAPSHOT_MESSAGE}`;
    rows.push([tab, count, statusIndicator, TAB_DESCRIPTIONS[tab]]);
  }

  return rows;
}

function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  const str = typeof val === 'object' ? JSON.stringify(val) : String(val);
  // Prevent CSV formula injection (=, +, -, @)
  const safeStr = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safeStr)) {
    return `"${safeStr.replace(/"/g, '""')}"`;
  }
  return safeStr;
}

export function buildAuthorizedCsvSnapshotWithMetadata(params: {
  title: string;
  academicYear: string;
  generatedBy: string;
  rows: Array<Record<string, any>>;
  totalsSummary?: Record<string, number | string>;
}): string {
  const cleanRows = (params.rows || []).map((r) => scrubSensitiveFields(r));
  const headersSet = new Set<string>();
  for (const row of cleanRows) {
    Object.keys(row || {}).forEach((k) => headersSet.add(k));
  }
  const headers = Array.from(headersSet);

  const lines: string[] = [];
  lines.push(`# Institution,${escapeCsvCell('Shikshantar Academy')}`);
  lines.push(`# Report Title,${escapeCsvCell(params.title)}`);
  lines.push(`# Academic Year,${escapeCsvCell(params.academicYear)}`);
  lines.push(`# Generated At (UTC),${escapeCsvCell(new Date().toISOString())}`);
  lines.push(`# Generated By,${escapeCsvCell(params.generatedBy)}`);
  lines.push(`# Row Count,${cleanRows.length}`);
  if (params.totalsSummary) {
    for (const [k, v] of Object.entries(params.totalsSummary)) {
      lines.push(`# Total - ${escapeCsvCell(k)},${escapeCsvCell(v)}`);
    }
  }
  lines.push('');

  if (headers.length > 0) {
    lines.push(headers.map(escapeCsvCell).join(','));
    for (const row of cleanRows) {
      lines.push(headers.map((h) => escapeCsvCell((row as any)[h])).join(','));
    }
  }
  return lines.join('\r\n');
}

export function downloadCsvFile(filename: string, csvContent: string): void {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function sanitizeSheetCellValue(val: unknown): string | number | boolean {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (typeof val === 'boolean') return val;
  const str = typeof val === 'object' ? JSON.stringify(val) : String(val);
  return /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
}

function computeColumnPixelWidth(header: string, rows: Array<Record<string, any>>, maxPixelWidth = 320): number {
  let maxChars = Math.max(12, String(header || '').length + 4);
  const sampleLimit = Math.min(rows.length, 50);
  for (let i = 0; i < sampleLimit; i++) {
    const raw = rows[i]?.[header];
    if (raw === null || raw === undefined) continue;
    const str = typeof raw === 'object' ? JSON.stringify(raw) : String(raw);
    if (str.length > maxChars) {
      maxChars = str.length;
    }
  }
  const estimatedPx = maxChars * 8 + 24;
  return Math.min(maxPixelWidth, Math.max(115, estimatedPx));
}

/**
 * Builds the Google Sheets API `spreadsheets.batchUpdate` styling requests for
 * README_METADATA (sheetId 0) and all 14 structured backup tabs (sheetIds 1..14).
 */
export function buildGoogleSheetsFormattingRequests(
  bundle: BackupSnapshotBundle,
  readmeRowCount: number,
  sheetIdMap?: Record<string, number>
): any[] {
  const requests: any[] = [];
  const navyHeaderColor = { red: 0.118, green: 0.227, blue: 0.373 }; // #1E3A5F
  const subHeaderColor = { red: 0.176, green: 0.314, blue: 0.49 }; // #2D507D
  const whiteColor = { red: 1, green: 1, blue: 1 };
  const zebraAltColor = { red: 0.957, green: 0.969, blue: 0.984 }; // #F4F7FB
  const emptyNoticeBg = { red: 0.973, green: 0.98, blue: 0.988 }; // #F8FAFC
  const mutedTextColor = { red: 0.278, green: 0.333, blue: 0.412 }; // #475569
  const readmeSheetId = typeof sheetIdMap?.README_METADATA === 'number' ? sheetIdMap.README_METADATA : 0;

  // 1. Format README_METADATA
  requests.push(
    {
      updateSheetProperties: {
        properties: {
          sheetId: readmeSheetId,
          gridProperties: { frozenRowCount: 1 }
        },
        fields: 'gridProperties.frozenRowCount'
      }
    },
    {
      repeatCell: {
        range: { sheetId: readmeSheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 4 },
        cell: {
          userEnteredFormat: {
            backgroundColor: navyHeaderColor,
            textFormat: { bold: true, foregroundColor: whiteColor, fontSize: 10 },
            horizontalAlignment: 'LEFT',
            verticalAlignment: 'MIDDLE',
            wrapStrategy: 'WRAP'
          }
        },
        fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment,verticalAlignment,wrapStrategy)'
      }
    },
    // Bold property labels in Column A of README_METADATA
    {
      repeatCell: {
        range: { sheetId: readmeSheetId, startRowIndex: 1, endRowIndex: readmeRowCount, startColumnIndex: 0, endColumnIndex: 1 },
        cell: {
          userEnteredFormat: {
            textFormat: { bold: true },
            verticalAlignment: 'MIDDLE',
            wrapStrategy: 'WRAP'
          }
        },
        fields: 'userEnteredFormat(textFormat,verticalAlignment,wrapStrategy)'
      }
    },
    // Wrap text on Columns B, C, D of README_METADATA
    {
      repeatCell: {
        range: { sheetId: readmeSheetId, startRowIndex: 1, endRowIndex: readmeRowCount, startColumnIndex: 1, endColumnIndex: 4 },
        cell: {
          userEnteredFormat: {
            verticalAlignment: 'MIDDLE',
            wrapStrategy: 'WRAP'
          }
        },
        fields: 'userEnteredFormat(verticalAlignment,wrapStrategy)'
      }
    },
    // Format NPR financial control total rows (rows 18..21, 0-indexed) in README_METADATA Column B
    {
      repeatCell: {
        range: { sheetId: readmeSheetId, startRowIndex: 18, endRowIndex: 22, startColumnIndex: 1, endColumnIndex: 2 },
        cell: {
          userEnteredFormat: {
            numberFormat: { type: 'CURRENCY', pattern: '"NPR "#,##0;-"NPR "#,##0;"NPR "0' },
            horizontalAlignment: 'RIGHT',
            textFormat: { bold: true }
          }
        },
        fields: 'userEnteredFormat(numberFormat,horizontalAlignment,textFormat)'
      }
    },
    // Sub-header row for Per-Tab Record Count Breakdown (row index 23)
    {
      repeatCell: {
        range: { sheetId: readmeSheetId, startRowIndex: 23, endRowIndex: 24, startColumnIndex: 0, endColumnIndex: 4 },
        cell: {
          userEnteredFormat: {
            backgroundColor: subHeaderColor,
            textFormat: { bold: true, foregroundColor: whiteColor },
            verticalAlignment: 'MIDDLE'
          }
        },
        fields: 'userEnteredFormat(backgroundColor,textFormat,verticalAlignment)'
      }
    },
    // Alternating row colors on README_METADATA
    {
      addBanding: {
        bandedRange: {
          range: { sheetId: readmeSheetId, startRowIndex: 0, endRowIndex: readmeRowCount, startColumnIndex: 0, endColumnIndex: 4 },
          rowProperties: {
            headerColor: navyHeaderColor,
            firstBandColor: whiteColor,
            secondBandColor: zebraAltColor
          }
        }
      }
    }
  );

  // Set sensible column widths on README_METADATA (Columns A..D)
  const readmeColWidths = [260, 260, 300, 420];
  readmeColWidths.forEach((px, colIdx) => {
    requests.push({
      updateDimensionProperties: {
        range: { sheetId: readmeSheetId, dimension: 'COLUMNS', startIndex: colIdx, endIndex: colIdx + 1 },
        properties: { pixelSize: px },
        fields: 'pixelSize'
      }
    });
  });

  // 2. Format each of the 14 structured dataset tabs
  BACKUP_SHEET_TABS.forEach((tab, idx) => {
    const sheetId = typeof sheetIdMap?.[tab] === 'number' ? sheetIdMap[tab] : idx + 1;
    const rows = bundle.datasets[tab] || [];
    const headers = resolveTabHeaders(tab, rows);
    const colCount = Math.max(1, headers.length);
    const totalRowCount = rows.length > 0 ? rows.length + 1 : 2; // Header row + data rows (or 1 empty-notice row)

    // Freeze row 1 + enable basic filter across all headers
    requests.push(
      {
        updateSheetProperties: {
          properties: {
            sheetId,
            gridProperties: { frozenRowCount: 1 }
          },
          fields: 'gridProperties.frozenRowCount'
        }
      },
      {
        setBasicFilter: {
          filter: {
            range: {
              sheetId,
              startRowIndex: 0,
              endRowIndex: totalRowCount,
              startColumnIndex: 0,
              endColumnIndex: colCount
            }
          }
        }
      },
      // Style header row
      {
        repeatCell: {
          range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: colCount },
          cell: {
            userEnteredFormat: {
              backgroundColor: navyHeaderColor,
              textFormat: { bold: true, foregroundColor: whiteColor, fontSize: 10 },
              horizontalAlignment: 'CENTER',
              verticalAlignment: 'MIDDLE',
              wrapStrategy: 'WRAP'
            }
          },
          fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment,verticalAlignment,wrapStrategy)'
        }
      },
      // Alternating row banding
      {
        addBanding: {
          bandedRange: {
            range: { sheetId, startRowIndex: 0, endRowIndex: totalRowCount, startColumnIndex: 0, endColumnIndex: colCount },
            rowProperties: {
              headerColor: navyHeaderColor,
              firstBandColor: whiteColor,
              secondBandColor: zebraAltColor
            }
          }
        }
      }
    );

    if (rows.length === 0) {
      // Explicit empty-state styling for Row 2 ("No records available for this snapshot.")
      requests.push({
        repeatCell: {
          range: { sheetId, startRowIndex: 1, endRowIndex: 2, startColumnIndex: 0, endColumnIndex: colCount },
          cell: {
            userEnteredFormat: {
              backgroundColor: emptyNoticeBg,
              textFormat: { italic: true, foregroundColor: mutedTextColor },
              horizontalAlignment: 'LEFT',
              verticalAlignment: 'MIDDLE',
              wrapStrategy: 'WRAP'
            }
          },
          fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment,verticalAlignment,wrapStrategy)'
        }
      });
    } else {
      // Per-column alignment, wrapping, currency/integer/date formatting
      headers.forEach((h, colIdx) => {
        const kind = classifyColumnFormat(h);
        const userEnteredFormat: Record<string, any> = {
          verticalAlignment: 'MIDDLE',
          wrapStrategy: 'WRAP'
        };
        const fieldList = ['verticalAlignment', 'wrapStrategy', 'horizontalAlignment'];

        if (kind === 'CURRENCY_NPR') {
          userEnteredFormat.horizontalAlignment = 'RIGHT';
          userEnteredFormat.numberFormat = {
            type: 'CURRENCY',
            pattern: '"NPR "#,##0;-"NPR "#,##0;"NPR "0'
          };
          fieldList.push('numberFormat');
        } else if (kind === 'INTEGER') {
          userEnteredFormat.horizontalAlignment = 'RIGHT';
          userEnteredFormat.numberFormat = {
            type: 'NUMBER',
            pattern: '#,##0'
          };
          fieldList.push('numberFormat');
        } else if (kind === 'DATE_TIME') {
          userEnteredFormat.horizontalAlignment = 'CENTER';
          userEnteredFormat.numberFormat = {
            type: 'DATE_TIME',
            pattern: 'yyyy-mm-dd hh:mm:ss'
          };
          fieldList.push('numberFormat');
        } else if (kind === 'CODE_CENTER') {
          userEnteredFormat.horizontalAlignment = 'CENTER';
        } else {
          userEnteredFormat.horizontalAlignment = 'LEFT';
        }

        requests.push({
          repeatCell: {
            range: {
              sheetId,
              startRowIndex: 1,
              endRowIndex: totalRowCount,
              startColumnIndex: colIdx,
              endColumnIndex: colIdx + 1
            },
            cell: { userEnteredFormat },
            fields: `userEnteredFormat(${fieldList.join(',')})`
          }
        });
      });
    }

    // Auto-resize columns with sensible maximum pixel width (115px..320px)
    headers.forEach((h, colIdx) => {
      const px = computeColumnPixelWidth(h, rows, 320);
      requests.push({
        updateDimensionProperties: {
          range: { sheetId, dimension: 'COLUMNS', startIndex: colIdx, endIndex: colIdx + 1 },
          properties: { pixelSize: px },
          fields: 'pixelSize'
        }
      });
    });
  });

  return requests;
}

export async function pushOneWayBackupToGoogleSheets(params: {
  accessToken: string;
  bundle: BackupSnapshotBundle;
  maxRetries?: number;
}): Promise<{
  spreadsheetId: string;
  spreadsheetUrl: string;
  tabsWritten: number;
  totalSheetsCreated: number;
  retryCount: number;
  formattingApplied: boolean;
}> {
  const { accessToken, bundle, maxRetries = 3 } = params;
  const title = `Shikshantar Academy Fee Backup — ${bundle.metadata.academicYear} BS (${bundle.metadata.generatedAtIso.slice(0, 10)})`;
  let totalRetries = 0;

  const fetchWithRetry = async (url: string, init: RequestInit): Promise<Response> => {
    let lastErr: any;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      if (attempt > 0) {
        totalRetries++;
      }
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30000);
      try {
        const res = await fetch(url, { ...init, signal: controller.signal });
        clearTimeout(timeoutId);
        if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 429)) {
          return res;
        }
        lastErr = new Error(`HTTP ${res.status}`);
      } catch (err: any) {
        clearTimeout(timeoutId);
        lastErr = err?.name === 'AbortError'
          ? new Error('Google Sheets API request timed out after 30s.')
          : err;
      }
      if (attempt < maxRetries - 1) {
        await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
      }
    }
    const finalErr: any = lastErr || new Error('Google Sheets request failed after retries.');
    finalErr.retryCount = totalRetries;
    throw finalErr;
  };

  // 1. Create spreadsheet with README_METADATA (sheetId: 0) + all 14 structured tabs (sheetIds: 1..14)
  //    Pre-configure frozenRowCount: 1 on every sheet right at creation time
  const sheetDefs = [
    {
      properties: {
        sheetId: 0,
        title: 'README_METADATA',
        gridProperties: { frozenRowCount: 1 }
      }
    },
    ...BACKUP_SHEET_TABS.map((t, idx) => ({
      properties: {
        sheetId: idx + 1,
        title: t,
        gridProperties: { frozenRowCount: 1 }
      }
    }))
  ];

  const createRes = await fetchWithRetry('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ properties: { title }, sheets: sheetDefs })
  });
  if (!createRes.ok) {
    const err: any = new Error(`Google Sheets creation failed: ${await createRes.text()}`);
    err.retryCount = totalRetries;
    throw err;
  }
  const created = await createRes.json();
  const spreadsheetId = created.spreadsheetId;
  const spreadsheetUrl = created.spreadsheetUrl;

  // 2. Batch write README_METADATA overview + all 14 structured tabs (one-way only)
  const readmeMatrix = buildReadmeMetadataMatrix(bundle);
  const valueRanges: Array<{ range: string; values: any[][] }> = [
    {
      range: 'README_METADATA!A1',
      values: readmeMatrix
    }
  ];

  for (const tab of BACKUP_SHEET_TABS) {
    const rows = bundle.datasets[tab] || [];
    const headers = resolveTabHeaders(tab, rows);
    const matrix: any[][] =
      rows.length > 0
        ? [
            headers,
            ...rows.map((r) =>
              headers.map((h) => sanitizeSheetCellValue((r as any)[h]))
            )
          ]
        : [
            headers,
            [EMPTY_SNAPSHOT_MESSAGE, ...Array(Math.max(0, headers.length - 1)).fill('')]
          ];

    valueRanges.push({ range: `${tab}!A1`, values: matrix });
  }

  const batchRes = await fetchWithRetry(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchUpdate`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ valueInputOption: 'RAW', data: valueRanges })
    }
  );
  if (!batchRes.ok) {
    const err: any = new Error(`Google Sheets batchUpdate failed: ${await batchRes.text()}`);
    err.retryCount = totalRetries;
    throw err;
  }

  // 3. Apply professional Google Sheets styling (headers, filters, banding, NPR currency, column widths, wrapping)
  const formattingRequests = buildGoogleSheetsFormattingRequests(bundle, readmeMatrix.length);
  let formattingApplied = false;
  const formatRes = await fetchWithRetry(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ requests: formattingRequests })
    }
  );
  if (formatRes.ok) {
    formattingApplied = true;
  } else if (formatRes.status !== 404) {
    const err: any = new Error(`Google Sheets formatting batchUpdate failed: ${await formatRes.text()}`);
    err.retryCount = totalRetries;
    throw err;
  }

  return {
    spreadsheetId,
    spreadsheetUrl,
    tabsWritten: BACKUP_SHEET_TABS.length,
    totalSheetsCreated: BACKUP_SHEET_TABS.length + 1,
    retryCount: totalRetries,
    formattingApplied
  };
}

export interface SheetsBackupConfigResponse {
  configured: boolean;
  serviceAccountEmail: string | null;
  activeProjectId: string;
  targetSpreadsheetId: string;
  targetSpreadsheetUrl: string | null;
  targetFolderId: string;
  hasEnvSpreadsheetOverride: boolean;
  hasEnvFolderOverride: boolean;
}

export async function fetchSheetsBackupConfig(): Promise<SheetsBackupConfigResponse> {
  const { auth } = await import('../firebase');
  const token = await auth.currentUser?.getIdToken();
  const res = await fetch('/api/fees/backup/sheets-config', {
    method: 'GET',
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Failed to load Google Sheets backup configuration.');
  return data;
}

export async function saveSheetsBackupConfig(params: {
  targetSpreadsheetInput: string;
  targetFolderInput: string;
}): Promise<SheetsBackupConfigResponse> {
  const { auth } = await import('../firebase');
  const token = await auth.currentUser?.getIdToken();
  const res = await fetch('/api/fees/backup/sheets-config', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify(params)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Failed to save Google Sheets backup target.');
  return data;
}

export async function pushServerServiceAccountGoogleSheets(
  academicYear: string,
  options?: { targetSpreadsheetInput?: string; targetFolderInput?: string }
): Promise<any> {
  const { auth } = await import('../firebase');
  const token = await auth.currentUser?.getIdToken();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 60000);
  try {
    const res = await fetch('/api/fees/backup/sheets-export', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify({
        academicYear,
        mode: 'SERVICE_ACCOUNT_PUSH',
        ...(options?.targetSpreadsheetInput ? { targetSpreadsheetInput: options.targetSpreadsheetInput } : {}),
        ...(options?.targetFolderInput ? { targetFolderInput: options.targetFolderInput } : {})
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err: any = new Error(data.error || 'Server Google Sheets push failed.');
      err.errorCode = data.errorCode || null;
      err.serviceAccountEmail = data.serviceAccountEmail || null;
      err.activationUrls = Array.isArray(data.activationUrls) ? data.activationUrls : [];
      err.jobId = data.jobId || null;
      throw err;
    }
    return data;
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error('Server Google Sheets backup request timed out after 60s.');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function requestServerBackupSnapshot(academicYear: string): Promise<any> {
  const { auth } = await import('../firebase');
  const token = await auth.currentUser?.getIdToken();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch('/api/fees/backup/sheets-export', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify({ academicYear, mode: 'SNAPSHOT' })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Failed to generate backup snapshot.');
    return data;
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error('Server backup snapshot request timed out after 30s.');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function fetchServerBackupJobs(): Promise<any[]> {
  const { auth } = await import('../firebase');
  const token = await auth.currentUser?.getIdToken();
  const res = await fetch('/api/fees/backup/status', {
    method: 'GET',
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  if (!res.ok) return [];
  const data = await res.json().catch(() => ({}));
  return Array.isArray(data.jobs) ? data.jobs : [];
}

function sanitizeExcelCellValue(val: unknown): string | number | boolean {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (typeof val === 'boolean') return val;
  const str = typeof val === 'object' ? JSON.stringify(val) : String(val);
  return /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
}

/**
 * Generates an authorized, read-only multi-sheet Excel (.xlsx) workbook containing
 * README_METADATA + all 14 structured financial backup tabs with professional formatting,
 * frozen header rows, auto-filters, alternating row colors, NPR currency formatting,
 * preserved schema headers for empty collections, and integrity checksums.
 * Pure buffer builder — works in both Browser and Node.js verification tests.
 */
export async function exportStructuredBackupExcelWorkbook(
  bundle: BackupSnapshotBundle
): Promise<{ buffer: Uint8Array; filename: string; sheetNames: string[]; totalRows: number }> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = bundle.metadata.generatedBy || 'Shikshantar Academy Administration';
  workbook.created = new Date(bundle.metadata.generatedAtIso || Date.now());

  // 1. README_METADATA Overview & Totals Cover Sheet
  const metaSheet = workbook.addWorksheet('README_METADATA', {
    views: [{ state: 'frozen', ySplit: 1 }]
  });
  metaSheet.columns = [
    { header: 'Property / Overview Field', key: 'prop', width: 38 },
    { header: 'Value / Count', key: 'val', width: 38 },
    { header: 'Status / Empty-Tab Indicator', key: 'status', width: 44 },
    { header: 'Governance & Integrity Notes', key: 'notes', width: 58 }
  ];

  const readmeMatrix = buildReadmeMetadataMatrix(bundle);
  // Skip index 0 since metaSheet.columns already creates Row 1 headers
  for (let i = 1; i < readmeMatrix.length; i++) {
    const [prop, val, status, notes] = readmeMatrix[i];
    metaSheet.addRow({ prop, val, status, notes });
  }

  metaSheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: readmeMatrix.length, column: 4 }
  };

  metaSheet.eachRow((row, rowNumber) => {
    const isHeader = rowNumber === 1;
    const isSectionSubHeader = String(row.getCell(1).value) === 'Per-Tab Record Count Breakdown';
    row.height = isHeader || isSectionSubHeader ? 24 : 20;

    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.alignment = {
        vertical: 'middle',
        horizontal: colNumber === 2 && typeof cell.value === 'number' ? 'right' : 'left',
        wrapText: true
      };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFD9E2EC' } },
        bottom: { style: 'thin', color: { argb: 'FFD9E2EC' } },
        left: { style: 'thin', color: { argb: 'FFD9E2EC' } },
        right: { style: 'thin', color: { argb: 'FFD9E2EC' } }
      };

      if (isHeader) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
      } else if (isSectionSubHeader) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2D507D' } };
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      } else {
        const isEven = rowNumber % 2 === 0;
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: isEven ? 'FFFFFFFF' : 'FFF4F7FB' }
        };
        if (colNumber === 1) {
          cell.font = { bold: true, color: { argb: 'FF1E293B' }, size: 10 };
        } else {
          cell.font = { color: { argb: 'FF334155' }, size: 10 };
        }
      }
    });

    // Apply NPR currency formatting on financial summary rows in README_METADATA without mutating numeric value
    const propLabel = String(row.getCell(1).value || '');
    if (propLabel.startsWith('Summary — ') && typeof row.getCell(2).value === 'number') {
      row.getCell(2).numFmt = '"NPR "#,##0;-"NPR "#,##0;"NPR "0';
      row.getCell(2).font = { bold: true, color: { argb: 'FF0F172A' }, size: 10 };
    } else if (typeof row.getCell(2).value === 'number') {
      row.getCell(2).numFmt = '#,##0';
    }
  });

  // 2. All 14 structured dataset tabs
  for (const tab of BACKUP_SHEET_TABS) {
    const ws = workbook.addWorksheet(tab.slice(0, 31), {
      views: [{ state: 'frozen', ySplit: 1 }]
    });
    const rows = bundle.datasets[tab] || [];
    const headers = resolveTabHeaders(tab, rows);

    ws.columns = headers.map((h) => {
      // Compute sensible column width bounded to [14, 45] characters
      let maxLen = Math.max(14, h.length + 4);
      const sampleCount = Math.min(rows.length, 50);
      for (let i = 0; i < sampleCount; i++) {
        const v = rows[i]?.[h];
        if (v !== null && v !== undefined) {
          const strLen = (typeof v === 'object' ? JSON.stringify(v) : String(v)).length;
          if (strLen + 3 > maxLen) maxLen = strLen + 3;
        }
      }
      return {
        header: h,
        key: h,
        width: Math.min(45, Math.max(14, maxLen))
      };
    });

    // Style Row 1 Header
    const headerRow = ws.getRow(1);
    headerRow.height = 24;
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    headerRow.eachCell({ includeEmpty: true }, (cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FF1E3A5F' } },
        bottom: { style: 'medium', color: { argb: 'FF0F172A' } },
        left: { style: 'thin', color: { argb: 'FF334E68' } },
        right: { style: 'thin', color: { argb: 'FF334E68' } }
      };
    });

    if (rows.length === 0) {
      // Preserve schema headers in Row 1 and display explicit empty-state message in Row 2
      const emptyRowValues: Record<string, any> = {};
      headers.forEach((h, i) => {
        emptyRowValues[h] = i === 0 ? EMPTY_SNAPSHOT_MESSAGE : '';
      });
      const emptyRow = ws.addRow(emptyRowValues);
      emptyRow.height = 22;
      emptyRow.eachCell({ includeEmpty: true }, (cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
        cell.font = { italic: true, color: { argb: 'FF475569' }, size: 10 };
        cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFD9E2EC' } },
          bottom: { style: 'thin', color: { argb: 'FFD9E2EC' } },
          left: { style: 'thin', color: { argb: 'FFD9E2EC' } },
          right: { style: 'thin', color: { argb: 'FFD9E2EC' } }
        };
      });
      ws.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: 2, column: Math.max(1, headers.length) }
      };
      continue;
    }

    const colFormats = headers.map((h) => classifyColumnFormat(h));

    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
      const row = rows[rIdx];
      const sanitizedRow: Record<string, any> = {};
      for (const h of headers) {
        sanitizedRow[h] = sanitizeExcelCellValue((row as any)[h]);
      }
      const addedRow = ws.addRow(sanitizedRow);
      const isEven = (rIdx + 2) % 2 === 0;

      addedRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        const formatKind = colFormats[colNumber - 1] || 'TEXT_WRAP';
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: isEven ? 'FFFFFFFF' : 'FFF4F7FB' }
        };
        cell.font = { color: { argb: 'FF1E293B' }, size: 10 };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFD9E2EC' } },
          bottom: { style: 'thin', color: { argb: 'FFD9E2EC' } },
          left: { style: 'thin', color: { argb: 'FFD9E2EC' } },
          right: { style: 'thin', color: { argb: 'FFD9E2EC' } }
        };

        if (formatKind === 'CURRENCY_NPR') {
          cell.alignment = { vertical: 'middle', horizontal: 'right', wrapText: false };
          if (typeof cell.value === 'number') {
            cell.numFmt = '"NPR "#,##0;-"NPR "#,##0;"NPR "0';
          }
        } else if (formatKind === 'INTEGER') {
          cell.alignment = { vertical: 'middle', horizontal: 'right', wrapText: false };
          if (typeof cell.value === 'number') {
            cell.numFmt = '#,##0';
          }
        } else if (formatKind === 'DATE_TIME') {
          cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: false };
          cell.numFmt = 'yyyy-mm-dd hh:mm:ss';
        } else if (formatKind === 'CODE_CENTER') {
          cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        } else {
          cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
        }
      });
    }

    ws.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: rows.length + 1, column: Math.max(1, headers.length) }
    };
  }

  const rawBuf = await workbook.xlsx.writeBuffer();
  const buffer = new Uint8Array(rawBuf as ArrayBuffer);
  const filename = `Shikshantar_Academy_Fee_Backup_${bundle.metadata.academicYear}BS_${bundle.metadata.generatedAtIso.slice(0, 10)}.xlsx`;
  return {
    buffer,
    filename,
    sheetNames: workbook.worksheets.map((w) => w.name),
    totalRows: bundle.metadata.totalRows
  };
}

export async function downloadStructuredBackupExcelWorkbook(
  bundle: BackupSnapshotBundle
): Promise<{ filename: string; totalRows: number }> {
  const { buffer, filename, totalRows } = await exportStructuredBackupExcelWorkbook(bundle);
  const blob = new Blob([buffer as unknown as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return { filename, totalRows };
}

export interface IndependentJsonBackupPackage {
  schemaVersion: '1.0';
  institution: string;
  direction: 'ONE_WAY_INDEPENDENT_BACKUP';
  exportedAtIso: string;
  sha256PayloadChecksum: string;
  bundle: BackupSnapshotBundle;
}

export function buildIndependentJsonBackupPackage(bundle: BackupSnapshotBundle): IndependentJsonBackupPackage {
  // Scrub defensively again so independent JSON backups never contain credentials/secrets
  const cleanBundle: BackupSnapshotBundle = {
    metadata: { ...bundle.metadata },
    datasets: scrubSensitiveFields(bundle.datasets)
  };
  const sha256PayloadChecksum = sha256HexSync(JSON.stringify(cleanBundle));
  return {
    schemaVersion: '1.0',
    institution: 'Shikshantar Academy',
    direction: 'ONE_WAY_INDEPENDENT_BACKUP',
    exportedAtIso: new Date().toISOString(),
    sha256PayloadChecksum,
    bundle: cleanBundle
  };
}

export function downloadIndependentJsonBackup(pkg: IndependentJsonBackupPackage): void {
  const json = JSON.stringify(pkg, null, 2);
  const blob = new Blob([json], { type: 'application/json;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `shikshantar_independent_backup_${pkg.bundle.metadata.academicYear}BS_${pkg.exportedAtIso.slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export interface StagingRestoreVerificationResult {
  valid: boolean;
  checksumMatched: boolean;
  schemaComplete: boolean;
  academicYearMatched: boolean;
  packageAcademicYear: string;
  expectedAcademicYear: string | null;
  zeroSensitiveKeysDetected: boolean;
  restoredCollectionCounts: Record<string, number>;
  totalRestoredRecords: number;
  financialTotals: {
    activeBillsTotal: number;
    successfulCollectionsTotal: number;
    refundsTotal: number;
  };
  errors: string[];
  mode: 'ISOLATED_IN_MEMORY_STAGING_DRY_RUN';
  rehearsalKey?: string;
  auditPersisted?: boolean;
  auditId?: string;
  finalAuditStatus?: 'PASSED' | 'FAILED';
}

export interface PersistRestoreRehearsalAuditInput {
  backupJobId: string;
  rehearsalKey?: string;
  packageAcademicYear: string;
  expectedAcademicYear: string;
  sourceProjectId?: string;
  sourceDatabaseId?: string;
  checksumSha256?: string;
  verification: StagingRestoreVerificationResult;
}

export interface PersistRestoreRehearsalAuditResponse {
  success: boolean;
  auditId: string;
  deduplicated: boolean;
  finalStatus: 'PASSED' | 'FAILED';
  timestampIso: string;
  sourceProjectId: string;
  sourceDatabaseId: string;
  record: Record<string, any>;
}

/**
 * Verifies an independent JSON backup package and performs an isolated in-memory staging
 * restore rehearsal (zero writes to production Firestore).
 */
export function verifyAndSimulateStagingRestore(
  input: string | IndependentJsonBackupPackage,
  options?: { expectedAcademicYear?: string } | string
): StagingRestoreVerificationResult {
  const errors: string[] = [];
  let parsed: IndependentJsonBackupPackage;
  const rawExpectedYear =
    typeof options === 'string' ? options : options?.expectedAcademicYear;
  const cleanExpectedYear = rawExpectedYear ? String(rawExpectedYear).trim() : null;

  try {
    parsed = typeof input === 'string' ? JSON.parse(input) : input;
  } catch {
    return {
      valid: false,
      checksumMatched: false,
      schemaComplete: false,
      academicYearMatched: false,
      packageAcademicYear: '',
      expectedAcademicYear: cleanExpectedYear,
      zeroSensitiveKeysDetected: true,
      restoredCollectionCounts: {},
      totalRestoredRecords: 0,
      financialTotals: { activeBillsTotal: 0, successfulCollectionsTotal: 0, refundsTotal: 0 },
      errors: ['Invalid JSON backup payload.'],
      mode: 'ISOLATED_IN_MEMORY_STAGING_DRY_RUN'
    };
  }

  const expectedHash = sha256HexSync(JSON.stringify(parsed?.bundle || {}));
  const checksumMatched = Boolean(parsed?.sha256PayloadChecksum && expectedHash === parsed.sha256PayloadChecksum);
  if (!checksumMatched) {
    errors.push('SHA-256 payload checksum mismatch — backup file may be corrupted or tampered.');
  }

  const datasets = parsed?.bundle?.datasets || ({} as Record<string, any[]>);
  const missingTabs = BACKUP_SHEET_TABS.filter((tab) => !Array.isArray((datasets as any)[tab]));
  const schemaComplete = missingTabs.length === 0;
  if (!schemaComplete) {
    errors.push(`Missing required backup tabs: ${missingTabs.join(', ')}`);
  }

  const pkgYearRaw = String(parsed?.bundle?.metadata?.academicYear || '').trim();
  const normPkgYear = pkgYearRaw.replace(/\D/g, '').trim();
  let academicYearMatched = Boolean(normPkgYear);

  if (cleanExpectedYear) {
    const normExpectedYear = cleanExpectedYear.replace(/\D/g, '').trim();
    if (!normPkgYear || normPkgYear !== normExpectedYear) {
      academicYearMatched = false;
      errors.push(
        `Academic year mismatch: backup package metadata is "${pkgYearRaw || 'unspecified'}", but target restore session expects "${cleanExpectedYear}".`
      );
    }

    // Row-level academicYear consistency check across financial datasets
    const yearScopedTabs = [
      'remit_bills',
      'student_fees',
      'transactions',
      'student_advances',
      'refund_records',
      'daily_cash_closings',
      'fee_structure_versions'
    ];
    const mismatchedRowDetails: string[] = [];
    for (const tab of yearScopedTabs) {
      const rows = Array.isArray((datasets as any)[tab]) ? (datasets as any)[tab] : [];
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const rowYearRaw = String(row?.academicYear ?? '').trim();
        if (!rowYearRaw) continue;
        const normRowYear = rowYearRaw.replace(/\D/g, '').trim();
        if (normRowYear && normRowYear !== normExpectedYear) {
          academicYearMatched = false;
          if (mismatchedRowDetails.length < 3) {
            const rowId = String(row?.id || row?.billNo || row?.receiptNo || `${tab}[${i}]`);
            mismatchedRowDetails.push(`${tab}/${rowId} (academicYear="${rowYearRaw}")`);
          }
        }
      }
    }
    if (mismatchedRowDetails.length > 0) {
      errors.push(
        `Row-level academic year mismatch against expected session "${cleanExpectedYear}": ${mismatchedRowDetails.join(', ')}.`
      );
    }
  }

  // Deep scan for leaked sensitive keys
  let sensitiveFound = false;
  const scanSecrets = (obj: any) => {
    if (!obj || typeof obj !== 'object') return;
    if (Array.isArray(obj)) {
      obj.forEach(scanSecrets);
      return;
    }
    for (const [k, v] of Object.entries(obj)) {
      if (SENSITIVE_FIELD_PATTERN.test(k)) {
        sensitiveFound = true;
      }
      scanSecrets(v);
    }
  };
  scanSecrets(datasets);
  if (sensitiveFound) {
    errors.push('Sensitive credential/secret field detected inside backup dataset.');
  }

  // Isolated in-memory staging restore map (never touches Firestore)
  const stagingStore = new Map<string, Map<string, Record<string, any>>>();
  const restoredCollectionCounts: Record<string, number> = {};
  let totalRestoredRecords = 0;

  for (const tab of BACKUP_SHEET_TABS) {
    const colMap = new Map<string, Record<string, any>>();
    const rows = Array.isArray((datasets as any)[tab]) ? (datasets as any)[tab] : [];
    rows.forEach((row: Record<string, any>, idx: number) => {
      const docKey = String(row?.id || row?.billNo || row?.receiptNo || `${tab}_${idx}`);
      colMap.set(docKey, { ...row });
    });
    stagingStore.set(tab, colMap);
    restoredCollectionCounts[tab] = colMap.size;
    totalRestoredRecords += colMap.size;
  }

  const stagedBills = Array.from(stagingStore.get('remit_bills')?.values() || []);
  const activeBillsTotal = stagedBills
    .filter((b) => !['void', 'cancelled', 'deleted'].includes(String(b.status || '').toLowerCase()))
    .reduce((s, b) => s + Math.round(Number(b.totalAmount || 0)), 0);

  const stagedTx = Array.from(stagingStore.get('transactions')?.values() || []);
  const successfulCollectionsTotal = stagedTx
    .filter((t) => ['SUCCESS', 'OVERRIDE_SUCCESS'].includes(String(t.status || '').toUpperCase()))
    .reduce((s, t) => s + Math.round(Number(t.amount || 0)), 0);

  const stagedRefunds = Array.from(stagingStore.get('refund_records')?.values() || []);
  const refundsTotal = stagedRefunds.reduce(
    (s, r) => s + Math.round(Number(r.refundAmount || r.amount || 0)),
    0
  );

  const backupId = String(parsed?.bundle?.metadata?.backupId || 'UNSPECIFIED_JOB');
  const rehearsalKey = sha256HexSync(
    `${backupId}::${parsed?.sha256PayloadChecksum || expectedHash}::${cleanExpectedYear || pkgYearRaw}::${errors.length === 0 ? 'VALID' : 'INVALID'}`
  ).slice(0, 24);

  return {
    valid: errors.length === 0,
    checksumMatched,
    schemaComplete,
    academicYearMatched,
    packageAcademicYear: pkgYearRaw,
    expectedAcademicYear: cleanExpectedYear,
    zeroSensitiveKeysDetected: !sensitiveFound,
    restoredCollectionCounts,
    totalRestoredRecords,
    financialTotals: {
      activeBillsTotal,
      successfulCollectionsTotal,
      refundsTotal
    },
    errors,
    mode: 'ISOLATED_IN_MEMORY_STAGING_DRY_RUN',
    rehearsalKey
  };
}

async function getBackupAuthHeaders(explicitToken?: string): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  let token = explicitToken;
  if (!token) {
    try {
      const { auth } = await import('../firebase');
      token = await auth.currentUser?.getIdToken();
    } catch {
      token = undefined;
    }
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

/**
 * Persists a durable restore-rehearsal verification audit event to Firestore via the server endpoint
 * `/api/fees/backup/restore-rehearsal-audit`.
 * - Includes automatic retry on transient network/5xx errors.
 * - Uses a deterministic `rehearsalKey` so retries are idempotently deduplicated on the server.
 * - Fail-closed: if persistence fails after retries, throws an explicit error so the caller never
 *   falsely claims a persisted verified rehearsal.
 */
export async function persistRestoreRehearsalAudit(
  input: PersistRestoreRehearsalAuditInput,
  options?: { idToken?: string; maxRetries?: number; endpointUrl?: string; customFetch?: typeof fetch }
): Promise<PersistRestoreRehearsalAuditResponse> {
  const maxRetries = Math.max(0, options?.maxRetries ?? 2);
  const fetchFn = options?.customFetch || fetch;
  const endpoint = options?.endpointUrl || '/api/fees/backup/restore-rehearsal-audit';
  const headers = await getBackupAuthHeaders(options?.idToken);

  const backupJobId = String(input.backupJobId || 'MANUAL_JSON_REHEARSAL').trim();
  const rehearsalKey =
    String(input.rehearsalKey || input.verification.rehearsalKey || '').trim() ||
    sha256HexSync(`${backupJobId}::${input.checksumSha256 || ''}::${input.expectedAcademicYear}`).slice(0, 24);

  const payload = {
    backupJobId,
    rehearsalKey,
    academicYear: String(input.packageAcademicYear || input.verification.packageAcademicYear || '').trim(),
    expectedAcademicYear: String(input.expectedAcademicYear || input.verification.expectedAcademicYear || '').trim(),
    sourceProjectId: input.sourceProjectId ? String(input.sourceProjectId).trim() : undefined,
    sourceDatabaseId: input.sourceDatabaseId ? String(input.sourceDatabaseId).trim() : undefined,
    checksumSha256: input.checksumSha256 ? String(input.checksumSha256).trim() : undefined,
    valid: Boolean(input.verification.valid),
    checksumMatched: Boolean(input.verification.checksumMatched),
    schemaComplete: Boolean(input.verification.schemaComplete),
    academicYearMatched: Boolean(input.verification.academicYearMatched),
    zeroSensitiveKeysDetected: Boolean(input.verification.zeroSensitiveKeysDetected),
    totalRestoredRecords: Math.max(0, Math.round(Number(input.verification.totalRestoredRecords || 0))),
    restoredCollectionCounts: input.verification.restoredCollectionCounts || {},
    financialTotals: {
      activeBillsTotal: Math.round(Number(input.verification.financialTotals?.activeBillsTotal || 0)),
      successfulCollectionsTotal: Math.round(Number(input.verification.financialTotals?.successfulCollectionsTotal || 0)),
      refundsTotal: Math.round(Number(input.verification.financialTotals?.refundsTotal || 0))
    },
    errors: Array.isArray(input.verification.errors) ? input.verification.errors.slice(0, 20) : []
  };

  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data?.error || `Failed to persist restore rehearsal audit (HTTP ${res.status})`;
        if (res.status >= 500 && attempt < maxRetries) {
          lastError = new Error(msg);
          await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
          continue;
        }
        throw new Error(msg);
      }
      return data as PersistRestoreRehearsalAuditResponse;
    } catch (err: any) {
      lastError = err instanceof Error ? err : new Error(String(err));
      const isClientRejection =
        lastError.message.includes('HTTP 400') ||
        lastError.message.includes('HTTP 401') ||
        lastError.message.includes('HTTP 403') ||
        lastError.message.includes('HTTP 404');
      if (isClientRejection || attempt >= maxRetries) {
        throw lastError;
      }
      await new Promise((r) => setTimeout(r, 150 * (attempt + 1)));
    }
  }
  throw lastError || new Error('Failed to persist restore rehearsal audit after retries.');
}

