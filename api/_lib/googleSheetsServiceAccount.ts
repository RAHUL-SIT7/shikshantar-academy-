import crypto from 'crypto';
import {
  BACKUP_SHEET_TABS,
  BackupSnapshotBundle,
  EMPTY_SNAPSHOT_MESSAGE,
  buildGoogleSheetsFormattingRequests,
  buildReadmeMetadataMatrix,
  resolveTabHeaders,
  sanitizeSheetCellValue
} from '../../src/lib/backupExportEngine.js';

export interface ParsedServiceAccountCredentials {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

export class GoogleSheetsBackupError extends Error {
  status: number;
  errorCode: string;
  serviceAccountEmail: string | null;
  activationUrls: string[];
  retryCount: number;

  constructor(params: {
    message: string;
    status?: number;
    errorCode: string;
    serviceAccountEmail?: string | null;
    activationUrls?: string[];
    retryCount?: number;
  }) {
    super(params.message);
    this.name = 'GoogleSheetsBackupError';
    this.status = params.status || 500;
    this.errorCode = params.errorCode;
    this.serviceAccountEmail = params.serviceAccountEmail || null;
    this.activationUrls = params.activationUrls || [];
    this.retryCount = params.retryCount || 0;
  }
}

const TOKEN_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.file'
].join(' ');

const tokenCache = new Map<string, { accessToken: string; expiresAtMs: number }>();

export function resolveGoogleSheetsServiceAccount(): ParsedServiceAccountCredentials | null {
  const candidates = [
    process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_KEY,
    process.env.FIREBASE_SERVICE_ACCOUNT_KEY,
    process.env.GOOGLE_SERVICE_ACCOUNT_KEY
  ];

  for (const raw of candidates) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    try {
      const jsonText = trimmed.startsWith('{')
        ? trimmed
        : Buffer.from(trimmed, 'base64').toString('utf8');
      const parsed = JSON.parse(jsonText);
      if (parsed && typeof parsed === 'object' && parsed.client_email && parsed.private_key) {
        return {
          projectId: String(parsed.project_id || '').trim(),
          clientEmail: String(parsed.client_email).trim(),
          privateKey: String(parsed.private_key).replace(/\\n/g, '\n')
        };
      }
    } catch {
      // Try next candidate
    }
  }

  const clientEmail = String(process.env.FIREBASE_CLIENT_EMAIL || '').trim();
  const privateKey = String(process.env.FIREBASE_PRIVATE_KEY || '').trim();
  if (clientEmail && privateKey) {
    return {
      projectId: String(process.env.FIREBASE_PROJECT_ID || '').trim(),
      clientEmail,
      privateKey: privateKey.replace(/\\n/g, '\n')
    };
  }

  return null;
}

export function extractGoogleResourceId(rawInput: string, kind: 'spreadsheet' | 'folder'): string {
  const input = String(rawInput || '').trim();
  if (!input) return '';

  if (/^[a-zA-Z0-9_-]{15,120}$/.test(input)) {
    return input;
  }

  try {
    const parsedUrl = new URL(input);
    const host = parsedUrl.hostname.toLowerCase();
    if (host !== 'docs.google.com' && host !== 'drive.google.com') {
      throw new Error(`Unsupported Google URL host: ${host}`);
    }
    if (kind === 'spreadsheet') {
      const match = parsedUrl.pathname.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{15,120})/);
      if (match?.[1]) return match[1];
    } else {
      const folderMatch = parsedUrl.pathname.match(/\/folders\/([a-zA-Z0-9_-]{15,120})/);
      if (folderMatch?.[1]) return folderMatch[1];
      const idQuery = parsedUrl.searchParams.get('id') || '';
      if (/^[a-zA-Z0-9_-]{15,120}$/.test(idQuery)) return idQuery;
    }
  } catch {
    // Fall through to validation error
  }

  throw new GoogleSheetsBackupError({
    status: 400,
    errorCode: 'INVALID_GOOGLE_TARGET_ID',
    message:
      kind === 'spreadsheet'
        ? 'Invalid Google Sheet URL or ID. Paste a valid https://docs.google.com/spreadsheets/d/... URL or Spreadsheet ID.'
        : 'Invalid Google Drive Folder URL or ID. Paste a valid https://drive.google.com/drive/folders/... URL or Folder ID.'
  });
}

export async function mintServiceAccountAccessToken(
  creds: ParsedServiceAccountCredentials,
  scopes: string = TOKEN_SCOPES
): Promise<string> {
  const cacheKey = `${creds.clientEmail}::${scopes}`;
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAtMs > Date.now() + 60_000) {
    return cached.accessToken;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const encode = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
    iss: creds.clientEmail,
    scope: scopes,
    aud: 'https://oauth2.googleapis.com/token',
    iat: nowSec,
    exp: nowSec + 3600
  })}`;

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  const signature = signer.sign(creds.privateKey).toString('base64url');
  const assertion = `${unsigned}.${signature}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion
      })
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      throw new GoogleSheetsBackupError({
        status: 502,
        errorCode: 'SERVICE_ACCOUNT_TOKEN_ERROR',
        serviceAccountEmail: creds.clientEmail,
        message: `Failed to obtain Google OAuth2 access token for Service Account (${data.error_description || data.error || res.status}).`
      });
    }
    const ttlMs = Math.max(300, Number(data.expires_in || 3600) - 180) * 1000;
    tokenCache.set(cacheKey, {
      accessToken: String(data.access_token),
      expiresAtMs: Date.now() + ttlMs
    });
    return String(data.access_token);
  } finally {
    clearTimeout(timer);
  }
}

function parseGoogleApiErrorPayload(rawText: string): {
  reason: string;
  message: string;
  activationUrls: string[];
} {
  try {
    const parsed = JSON.parse(rawText);
    const errObj = parsed?.error || {};
    const message = String(errObj.message || rawText);
    const details = Array.isArray(errObj.details) ? errObj.details : [];
    const errors = Array.isArray(errObj.errors) ? errObj.errors : [];
    let reason = String(errors[0]?.reason || '');
    const activationUrls: string[] = [];

    for (const d of details) {
      if (d?.reason && !reason) reason = String(d.reason);
      if (d?.metadata?.activationUrl) activationUrls.push(String(d.metadata.activationUrl));
      if (Array.isArray(d?.links)) {
        for (const l of d.links) {
          if (l?.url && String(l.url).includes('console.')) activationUrls.push(String(l.url));
        }
      }
    }
    return { reason, message, activationUrls };
  } catch {
    return { reason: '', message: rawText, activationUrls: [] };
  }
}

function mapGoogleApiFailure(params: {
  status: number;
  rawText: string;
  serviceAccountEmail: string;
  targetSpreadsheetId?: string;
  targetFolderId?: string;
  retryCount: number;
}): GoogleSheetsBackupError {
  const { reason, message, activationUrls } = parseGoogleApiErrorPayload(params.rawText);

  if (reason === 'SERVICE_DISABLED' || reason === 'accessNotConfigured' || message.includes('has not been used in project')) {
    return new GoogleSheetsBackupError({
      status: 422,
      errorCode: 'GOOGLE_API_DISABLED',
      serviceAccountEmail: params.serviceAccountEmail,
      activationUrls,
      retryCount: params.retryCount,
      message: `${message}`
    });
  }

  if (reason === 'storageQuotaExceeded' || message.toLowerCase().includes('storage quota')) {
    return new GoogleSheetsBackupError({
      status: 422,
      errorCode: 'SERVICE_ACCOUNT_STORAGE_QUOTA',
      serviceAccountEmail: params.serviceAccountEmail,
      retryCount: params.retryCount,
      message:
        `Service Account (${params.serviceAccountEmail}) has 0 GB standalone Drive quota on personal Gmail. ` +
        `Create one Google Sheet in your own Google Drive, share it with ${params.serviceAccountEmail} as Editor, ` +
        `paste its URL/ID into "Target Shared Google Sheet" above, and click Push.`
    });
  }

  if (params.status === 403 || params.status === 404) {
    if (params.targetSpreadsheetId) {
      return new GoogleSheetsBackupError({
        status: 422,
        errorCode: 'SPREADSHEET_ACCESS_DENIED',
        serviceAccountEmail: params.serviceAccountEmail,
        retryCount: params.retryCount,
        message:
          `Service Account (${params.serviceAccountEmail}) cannot access Google Sheet ${params.targetSpreadsheetId}. ` +
          `Open that Google Sheet → Share → add ${params.serviceAccountEmail} as Editor, then retry.`
      });
    }
    if (params.targetFolderId) {
      return new GoogleSheetsBackupError({
        status: 422,
        errorCode: 'FOLDER_ACCESS_DENIED',
        serviceAccountEmail: params.serviceAccountEmail,
        retryCount: params.retryCount,
        message:
          `Service Account (${params.serviceAccountEmail}) cannot write into Drive Folder ${params.targetFolderId}. ` +
          `Share that folder with ${params.serviceAccountEmail} as Editor (Content Manager on Shared Drives), or paste a Shared Google Sheet URL directly.`
      });
    }
  }

  return new GoogleSheetsBackupError({
    status: params.status >= 400 && params.status < 600 ? params.status : 502,
    errorCode: 'GOOGLE_SHEETS_API_ERROR',
    serviceAccountEmail: params.serviceAccountEmail,
    activationUrls,
    retryCount: params.retryCount,
    message: `Google Sheets API error (${params.status}): ${message}`
  });
}

export function buildAllSheetValueRanges(bundle: BackupSnapshotBundle): {
  readmeMatrix: Array<[string, string | number, string, string]>;
  valueRanges: Array<{ range: string; values: any[][] }>;
} {
  const readmeMatrix = buildReadmeMetadataMatrix(bundle);
  const valueRanges: Array<{ range: string; values: any[][] }> = [
    { range: 'README_METADATA!A1', values: readmeMatrix }
  ];

  for (const tab of BACKUP_SHEET_TABS) {
    const rows = bundle.datasets[tab] || [];
    const headers = resolveTabHeaders(tab, rows);
    const matrix: any[][] =
      rows.length > 0
        ? [headers, ...rows.map((r) => headers.map((h) => sanitizeSheetCellValue((r as any)[h])))]
        : [headers, [EMPTY_SNAPSHOT_MESSAGE, ...Array(Math.max(0, headers.length - 1)).fill('')]];
    valueRanges.push({ range: `${tab}!A1`, values: matrix });
  }

  return { readmeMatrix, valueRanges };
}

export async function pushBackupSnapshotViaServiceAccount(params: {
  bundle: BackupSnapshotBundle;
  targetSpreadsheetId?: string;
  targetFolderId?: string;
  shareWithEmails?: string[];
  maxRetries?: number;
}): Promise<{
  spreadsheetId: string;
  spreadsheetUrl: string;
  tabsWritten: number;
  totalSheetsCreated: number;
  retryCount: number;
  formattingApplied: boolean;
  serviceAccountEmail: string;
  writeStrategy: 'EXISTING_SHARED_SHEET' | 'NEW_SHEET_IN_SHARED_FOLDER' | 'NEW_SERVICE_ACCOUNT_SHEET';
}> {
  const creds = resolveGoogleSheetsServiceAccount();
  if (!creds) {
    throw new GoogleSheetsBackupError({
      status: 500,
      errorCode: 'SERVICE_ACCOUNT_MISSING',
      message:
        'Server Google Service Account credentials are not configured (set GOOGLE_SHEETS_SERVICE_ACCOUNT_KEY or FIREBASE_SERVICE_ACCOUNT_KEY).'
    });
  }

  const targetSpreadsheetId = params.targetSpreadsheetId
    ? extractGoogleResourceId(params.targetSpreadsheetId, 'spreadsheet')
    : '';
  const targetFolderId = params.targetFolderId
    ? extractGoogleResourceId(params.targetFolderId, 'folder')
    : '';

  const accessToken = await mintServiceAccountAccessToken(creds);
  const maxRetries = Math.max(1, params.maxRetries || 3);
  let totalRetries = 0;

  const fetchGoogle = async (url: string, init: RequestInit): Promise<Response> => {
    let lastErr: any;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      if (attempt > 0) totalRetries++;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);
      try {
        const res = await fetch(url, { ...init, signal: controller.signal });
        clearTimeout(timer);
        if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 429)) {
          return res;
        }
        lastErr = new Error(`HTTP ${res.status}`);
      } catch (err: any) {
        clearTimeout(timer);
        lastErr = err?.name === 'AbortError'
          ? new Error('Google Sheets API request timed out after 30s.')
          : err;
      }
      if (attempt < maxRetries - 1) {
        await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
      }
    }
    throw new GoogleSheetsBackupError({
      status: 502,
      errorCode: 'GOOGLE_SHEETS_NETWORK_ERROR',
      serviceAccountEmail: creds.clientEmail,
      retryCount: totalRetries,
      message: lastErr?.message || 'Google Sheets API request failed after retries.'
    });
  };

  const title = `Shikshantar Academy Fee Backup — ${params.bundle.metadata.academicYear} BS (${params.bundle.metadata.generatedAtIso.slice(0, 10)})`;
  const requiredTabNames = ['README_METADATA', ...BACKUP_SHEET_TABS];
  const { readmeMatrix, valueRanges } = buildAllSheetValueRanges(params.bundle);

  let spreadsheetId = targetSpreadsheetId;
  let spreadsheetUrl = spreadsheetId ? `https://docs.google.com/spreadsheets/d/${spreadsheetId}` : '';
  let writeStrategy: 'EXISTING_SHARED_SHEET' | 'NEW_SHEET_IN_SHARED_FOLDER' | 'NEW_SERVICE_ACCOUNT_SHEET' =
    'EXISTING_SHARED_SHEET';
  let sheetIdMap: Record<string, number> = {};

  if (spreadsheetId) {
    // Mode A: Overwrite/sync into an existing shared school Google Sheet (zero Service Account Drive quota required)
    const metaRes = await fetchGoogle(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=spreadsheetId,spreadsheetUrl,properties.title,sheets(properties(sheetId,title),bandedRanges(bandedRangeId),basicFilter)`,
      { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!metaRes.ok) {
      throw mapGoogleApiFailure({
        status: metaRes.status,
        rawText: await metaRes.text(),
        serviceAccountEmail: creds.clientEmail,
        targetSpreadsheetId: spreadsheetId,
        retryCount: totalRetries
      });
    }
    const metaJson: any = await metaRes.json();
    spreadsheetUrl = String(metaJson.spreadsheetUrl || spreadsheetUrl);

    const existingSheets = Array.isArray(metaJson.sheets) ? metaJson.sheets : [];
    const existingByTitle = new Map<string, any>();
    for (const s of existingSheets) {
      const t = String(s?.properties?.title || '');
      if (t) existingByTitle.set(t, s);
    }

    const prepRequests: any[] = [];
    for (const tabName of requiredTabNames) {
      const existing = existingByTitle.get(tabName);
      if (existing) {
        const sid = Number(existing.properties.sheetId);
        sheetIdMap[tabName] = sid;
        if (existing.basicFilter) {
          prepRequests.push({ clearBasicFilter: { sheetId: sid } });
        }
        if (Array.isArray(existing.bandedRanges)) {
          for (const br of existing.bandedRanges) {
            if (typeof br?.bandedRangeId === 'number') {
              prepRequests.push({ deleteBanding: { bandedRangeId: br.bandedRangeId } });
            }
          }
        }
      } else {
        prepRequests.push({
          addSheet: {
            properties: {
              title: tabName,
              gridProperties: { frozenRowCount: 1 }
            }
          }
        });
      }
    }

    if (prepRequests.length > 0) {
      const prepRes = await fetchGoogle(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ requests: prepRequests })
        }
      );
      if (!prepRes.ok) {
        throw mapGoogleApiFailure({
          status: prepRes.status,
          rawText: await prepRes.text(),
          serviceAccountEmail: creds.clientEmail,
          targetSpreadsheetId: spreadsheetId,
          retryCount: totalRetries
        });
      }
      const prepJson: any = await prepRes.json();
      const replies = Array.isArray(prepJson.replies) ? prepJson.replies : [];
      for (const rep of replies) {
        const addedProps = rep?.addSheet?.properties;
        if (addedProps?.title && typeof addedProps?.sheetId === 'number') {
          sheetIdMap[String(addedProps.title)] = addedProps.sheetId;
        }
      }
    }

    // Clear existing cell contents on all 15 backup tabs so stale trailing rows never persist
    const clearRes = await fetchGoogle(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchClear`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ranges: requiredTabNames.map((t) => `${t}!A1:ZZ`) })
      }
    );
    if (!clearRes.ok) {
      throw mapGoogleApiFailure({
        status: clearRes.status,
        rawText: await clearRes.text(),
        serviceAccountEmail: creds.clientEmail,
        targetSpreadsheetId: spreadsheetId,
        retryCount: totalRetries
      });
    }

    // Best-effort removal of unused default "Sheet1" if it still exists and isn't one of our 15 tabs
    const sheet1 = existingByTitle.get('Sheet1');
    if (sheet1 && typeof sheet1?.properties?.sheetId === 'number' && requiredTabNames.every((t) => typeof sheetIdMap[t] === 'number')) {
      await fetchGoogle(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ requests: [{ deleteSheet: { sheetId: sheet1.properties.sheetId } }] })
      }).catch(() => {});
    }
  } else if (targetFolderId) {
    // Mode B: Create new Google Sheet inside a shared Drive folder / Shared Drive
    writeStrategy = 'NEW_SHEET_IN_SHARED_FOLDER';
    const driveCreateRes = await fetchGoogle(
      'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id,webViewLink',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: title,
          mimeType: 'application/vnd.google-apps.spreadsheet',
          parents: [targetFolderId]
        })
      }
    );
    if (!driveCreateRes.ok) {
      throw mapGoogleApiFailure({
        status: driveCreateRes.status,
        rawText: await driveCreateRes.text(),
        serviceAccountEmail: creds.clientEmail,
        targetFolderId,
        retryCount: totalRetries
      });
    }
    const driveCreated: any = await driveCreateRes.json();
    spreadsheetId = String(driveCreated.id);
    spreadsheetUrl = String(driveCreated.webViewLink || `https://docs.google.com/spreadsheets/d/${spreadsheetId}`);

    const metaRes = await fetchGoogle(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=spreadsheetId,spreadsheetUrl,sheets(properties(sheetId,title))`,
      { method: 'GET', headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (!metaRes.ok) {
      throw mapGoogleApiFailure({
        status: metaRes.status,
        rawText: await metaRes.text(),
        serviceAccountEmail: creds.clientEmail,
        targetSpreadsheetId: spreadsheetId,
        retryCount: totalRetries
      });
    }
    const metaJson: any = await metaRes.json();
    spreadsheetUrl = String(metaJson.spreadsheetUrl || spreadsheetUrl);
    const defaultSheet = Array.isArray(metaJson.sheets) ? metaJson.sheets[0] : null;
    const defaultSheetId = typeof defaultSheet?.properties?.sheetId === 'number' ? defaultSheet.properties.sheetId : null;

    const addReqs = requiredTabNames.map((t, idx) => ({
      addSheet: {
        properties: {
          sheetId: idx + 100,
          title: t,
          gridProperties: { frozenRowCount: 1 }
        }
      }
    }));
    const addRes = await fetchGoogle(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requests: defaultSheetId !== null ? [...addReqs, { deleteSheet: { sheetId: defaultSheetId } }] : addReqs
        })
      }
    );
    if (!addRes.ok) {
      throw mapGoogleApiFailure({
        status: addRes.status,
        rawText: await addRes.text(),
        serviceAccountEmail: creds.clientEmail,
        targetSpreadsheetId: spreadsheetId,
        retryCount: totalRetries
      });
    }
    requiredTabNames.forEach((t, idx) => {
      sheetIdMap[t] = idx + 100;
    });
  } else {
    // Mode C: Create standalone spreadsheet as Service Account and share read-only with configured admin email(s)
    writeStrategy = 'NEW_SERVICE_ACCOUNT_SHEET';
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

    const createRes = await fetchGoogle('https://sheets.googleapis.com/v4/spreadsheets', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ properties: { title }, sheets: sheetDefs })
    });
    if (!createRes.ok) {
      throw mapGoogleApiFailure({
        status: createRes.status,
        rawText: await createRes.text(),
        serviceAccountEmail: creds.clientEmail,
        retryCount: totalRetries
      });
    }
    const created: any = await createRes.json();
    spreadsheetId = String(created.spreadsheetId);
    spreadsheetUrl = String(created.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}`);
    sheetIdMap = { README_METADATA: 0 };
    BACKUP_SHEET_TABS.forEach((t, idx) => {
      sheetIdMap[t] = idx + 1;
    });
  }

  // Write README_METADATA + all 14 structured tabs (one-way authoritative snapshot)
  const batchWriteRes = await fetchGoogle(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchUpdate`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ valueInputOption: 'RAW', data: valueRanges })
    }
  );
  if (!batchWriteRes.ok) {
    throw mapGoogleApiFailure({
      status: batchWriteRes.status,
      rawText: await batchWriteRes.text(),
      serviceAccountEmail: creds.clientEmail,
      targetSpreadsheetId: spreadsheetId,
      retryCount: totalRetries
    });
  }

  // Apply formatting across all 15 sheets
  let formattingApplied = false;
  const formattingRequests = buildGoogleSheetsFormattingRequests(params.bundle, readmeMatrix.length, sheetIdMap);
  const formatRes = await fetchGoogle(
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
    throw mapGoogleApiFailure({
      status: formatRes.status,
      rawText: await formatRes.text(),
      serviceAccountEmail: creds.clientEmail,
      targetSpreadsheetId: spreadsheetId,
      retryCount: totalRetries
    });
  }

  // Share newly created Service Account sheets with school admin emails (best-effort)
  if (writeStrategy !== 'EXISTING_SHARED_SHEET' && Array.isArray(params.shareWithEmails) && params.shareWithEmails.length > 0) {
    const uniqueEmails = Array.from(
      new Set(
        params.shareWithEmails
          .map((e) => String(e || '').trim().toLowerCase())
          .filter((e) => e && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && !e.endsWith('@shikshantar.edu.np'))
      )
    );
    for (const email of uniqueEmails) {
      await fetchGoogle(
        `https://www.googleapis.com/drive/v3/files/${spreadsheetId}/permissions?supportsAllDrives=true&sendNotificationEmail=false`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: 'user', role: 'writer', emailAddress: email })
        }
      ).catch(() => {});
    }
  }

  return {
    spreadsheetId,
    spreadsheetUrl,
    tabsWritten: BACKUP_SHEET_TABS.length,
    totalSheetsCreated: BACKUP_SHEET_TABS.length + 1,
    retryCount: totalRetries,
    formattingApplied,
    serviceAccountEmail: creds.clientEmail,
    writeStrategy
  };
}
