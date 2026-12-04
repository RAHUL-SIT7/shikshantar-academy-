import ExcelJS from 'exceljs';
import { auth } from '../firebase';
import { sha256HexSync } from './feePolicyEngine';

/**
 * One-Way Firestore -> Google Sheets Backup & Authorized Excel Snapshot Engine
 * - Strict 14-tab structured schema (Firestore is ALWAYS source of truth; zero sheet-to-DB writeback)
 * - Scrubs all sensitive keys (passwords, hashes, salts, tokens, PINs, secrets)
 * - Exports authorized multi-tab Excel/CSV snapshots with institutional metadata headers & checksums
 * - Supports Google Sheets push with retry + exponential backoff when OAuth access token is supplied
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

const SENSITIVE_FIELD_PATTERN = /(password|passhash|pinhash|salt|token|secret|privatekey|apikey|cookie|sessionseal|otp)/i;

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
  tabCount: number;
  totalRows: number;
  checksum: string;
  tabCounts: Record<string, number>;
}

export interface BackupSnapshotBundle {
  metadata: BackupSnapshotMetadata;
  datasets: Record<BackupSheetTabName, Array<Record<string, any>>>;
}

export function buildStructuredBackupBundle(params: {
  academicYear: string;
  generatedBy: string;
  rawDatasets: Partial<Record<BackupSheetTabName, Array<Record<string, any>>>>;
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

  return {
    metadata: {
      institution: 'Shikshantar Academy',
      direction: 'ONE_WAY_FIRESTORE_TO_BACKUP',
      academicYear: String(params.academicYear || '2083'),
      generatedAtIso: new Date().toISOString(),
      generatedBy: String(params.generatedBy || 'Administrator'),
      tabCount: BACKUP_SHEET_TABS.length,
      totalRows,
      checksum,
      tabCounts
    },
    datasets
  };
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

export async function pushOneWayBackupToGoogleSheets(params: {
  accessToken: string;
  bundle: BackupSnapshotBundle;
  maxRetries?: number;
}): Promise<{ spreadsheetId: string; spreadsheetUrl: string; tabsWritten: number }> {
  const { accessToken, bundle, maxRetries = 3 } = params;
  const title = `Shikshantar Academy Fee Backup — ${bundle.metadata.academicYear} BS (${bundle.metadata.generatedAtIso.slice(0, 10)})`;

  const fetchWithRetry = async (url: string, init: RequestInit): Promise<Response> => {
    let lastErr: any;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        const res = await fetch(url, init);
        if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 429)) {
          return res;
        }
        lastErr = new Error(`HTTP ${res.status}`);
      } catch (err) {
        lastErr = err;
      }
      await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
    }
    throw lastErr || new Error('Google Sheets request failed after retries.');
  };

  // 1. Create spreadsheet with all 14 structured tabs + README_METADATA
  const sheetDefs = [
    { properties: { title: 'README_METADATA' } },
    ...BACKUP_SHEET_TABS.map((t) => ({ properties: { title: t } }))
  ];

  const createRes = await fetchWithRetry('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ properties: { title }, sheets: sheetDefs })
  });
  if (!createRes.ok) {
    throw new Error(`Google Sheets creation failed: ${await createRes.text()}`);
  }
  const created = await createRes.json();
  const spreadsheetId = created.spreadsheetId;
  const spreadsheetUrl = created.spreadsheetUrl;

  // 2. Batch write metadata + all 14 tabs (one-way only)
  const valueRanges: Array<{ range: string; values: any[][] }> = [
    {
      range: 'README_METADATA!A1',
      values: [
        ['Shikshantar Academy — One-Way Firestore Financial Backup'],
        ['Direction', bundle.metadata.direction],
        ['Academic Year', bundle.metadata.academicYear],
        ['Generated At (UTC)', bundle.metadata.generatedAtIso],
        ['Generated By', bundle.metadata.generatedBy],
        ['Tab Count', bundle.metadata.tabCount],
        ['Total Rows', bundle.metadata.totalRows],
        ['Checksum', bundle.metadata.checksum],
        ['Warning', 'READ-ONLY BACKUP. Firestore is the sole source of truth. Never import edits back from this sheet.']
      ]
    }
  ];

  for (const tab of BACKUP_SHEET_TABS) {
    const rows = bundle.datasets[tab] || [];
    const headerSet = new Set<string>();
    rows.forEach((r) => Object.keys(r || {}).forEach((k) => headerSet.add(k)));
    const headers = Array.from(headerSet);
    const matrix: any[][] = headers.length > 0
      ? [
          headers,
          ...rows.map((r) =>
            headers.map((h) => {
              const v = (r as any)[h];
              if (v === null || v === undefined) return '';
              return typeof v === 'object' ? JSON.stringify(v) : v;
            })
          )
        ]
      : [['No records in snapshot']];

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
    throw new Error(`Google Sheets batchUpdate failed: ${await batchRes.text()}`);
  }

  return { spreadsheetId, spreadsheetUrl, tabsWritten: BACKUP_SHEET_TABS.length };
}

export async function requestServerBackupSnapshot(academicYear: string): Promise<any> {
  const token = await auth.currentUser?.getIdToken();
  const res = await fetch('/api/fees/backup/sheets-export', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify({ academicYear, mode: 'SNAPSHOT' })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Failed to generate backup snapshot.');
  return data;
}

export async function fetchServerBackupJobs(): Promise<any[]> {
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
 * README_METADATA + all 14 structured financial backup tabs with totals & checksum.
 * Pure buffer builder — works in both Browser and Node.js verification tests.
 */
export async function exportStructuredBackupExcelWorkbook(
  bundle: BackupSnapshotBundle
): Promise<{ buffer: Uint8Array; filename: string; sheetNames: string[]; totalRows: number }> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = bundle.metadata.generatedBy || 'Shikshantar Academy Administration';
  workbook.created = new Date(bundle.metadata.generatedAtIso || Date.now());

  // 1. Metadata & Totals Cover Sheet
  const metaSheet = workbook.addWorksheet('README_METADATA');
  metaSheet.columns = [
    { header: 'Property', key: 'prop', width: 32 },
    { header: 'Value', key: 'val', width: 64 }
  ];

  const activeBills = (bundle.datasets.remit_bills || []).filter(
    (b) => !['void', 'cancelled', 'deleted'].includes(String(b.status || '').toLowerCase())
  );
  const totalBilled = activeBills.reduce((s, b) => s + Math.round(Number(b.totalAmount || 0)), 0);
  const totalTxCollected = (bundle.datasets.transactions || [])
    .filter((t) => ['SUCCESS', 'OVERRIDE_SUCCESS'].includes(String(t.status || '').toUpperCase()))
    .reduce((s, t) => s + Math.round(Number(t.amount || 0)), 0);
  const totalRefunds = (bundle.datasets.refund_records || []).reduce(
    (s, r) => s + Math.round(Number(r.refundAmount || r.amount || 0)),
    0
  );

  metaSheet.addRows([
    { prop: 'Institution', val: bundle.metadata.institution },
    { prop: 'Backup Direction', val: bundle.metadata.direction },
    { prop: 'Academic Year (BS)', val: bundle.metadata.academicYear },
    { prop: 'Generated At (UTC)', val: bundle.metadata.generatedAtIso },
    { prop: 'Generated By', val: bundle.metadata.generatedBy },
    { prop: 'Structured Tab Count', val: bundle.metadata.tabCount },
    { prop: 'Total Exported Rows', val: bundle.metadata.totalRows },
    { prop: 'Snapshot Checksum', val: bundle.metadata.checksum },
    { prop: 'Summary — Active Remit Bills Total (NPR)', val: totalBilled },
    { prop: 'Summary — Successful Cash Collections (NPR)', val: totalTxCollected },
    { prop: 'Summary — Recorded Refunds (NPR)', val: totalRefunds },
    { prop: 'Governance Notice', val: 'ONE-WAY READ-ONLY SNAPSHOT. Firestore is sole source of truth.' }
  ]);
  metaSheet.getRow(1).font = { bold: true };

  // 2. All 14 structured dataset tabs
  for (const tab of BACKUP_SHEET_TABS) {
    const ws = workbook.addWorksheet(tab.slice(0, 31));
    const rows = bundle.datasets[tab] || [];
    const headerSet = new Set<string>();
    rows.forEach((r) => Object.keys(r || {}).forEach((k) => headerSet.add(k)));
    const headers = Array.from(headerSet);

    if (headers.length === 0) {
      ws.addRow(['No records in snapshot for this academic year']);
      continue;
    }

    ws.columns = headers.map((h) => ({ header: h, key: h, width: Math.min(36, Math.max(14, h.length + 4)) }));
    ws.getRow(1).font = { bold: true };
    for (const row of rows) {
      const sanitizedRow: Record<string, any> = {};
      for (const h of headers) {
        sanitizedRow[h] = sanitizeExcelCellValue((row as any)[h]);
      }
      ws.addRow(sanitizedRow);
    }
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

export async function downloadStructuredBackupExcelWorkbook(bundle: BackupSnapshotBundle): Promise<{ filename: string; totalRows: number }> {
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
}

/**
 * Verifies an independent JSON backup package and performs an isolated in-memory staging
 * restore rehearsal (zero writes to production Firestore).
 */
export function verifyAndSimulateStagingRestore(
  input: string | IndependentJsonBackupPackage
): StagingRestoreVerificationResult {
  const errors: string[] = [];
  let parsed: IndependentJsonBackupPackage;
  try {
    parsed = typeof input === 'string' ? JSON.parse(input) : input;
  } catch {
    return {
      valid: false,
      checksumMatched: false,
      schemaComplete: false,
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

  return {
    valid: errors.length === 0,
    checksumMatched,
    schemaComplete,
    zeroSensitiveKeysDetected: !sensitiveFound,
    restoredCollectionCounts,
    totalRestoredRecords,
    financialTotals: {
      activeBillsTotal,
      successfulCollectionsTotal,
      refundsTotal
    },
    errors,
    mode: 'ISOLATED_IN_MEMORY_STAGING_DRY_RUN'
  };
}

