import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  extractGoogleResourceId,
  GoogleSheetsBackupError,
  mintServiceAccountAccessToken,
  pushBackupSnapshotViaServiceAccount,
  resolveGoogleSheetsServiceAccount
} from '../../api/_lib/googleSheetsServiceAccount.js';
import { BACKUP_SHEET_TABS, buildStructuredBackupBundle } from '../../src/lib/backupExportEngine.js';

interface TestCase {
  name: string;
  fn: () => Promise<void> | void;
}

const tests: TestCase[] = [];
function register(name: string, fn: () => Promise<void> | void) {
  tests.push({ name, fn });
}

function makeSampleBundle() {
  return buildStructuredBackupBundle({
    academicYear: '2083',
    generatedBy: 'Primary Admin (rahulsah4534@gmail.com)',
    backupId: 'BKP_2083_SA_TEST_01',
    exportStatus: 'COMPLETED',
    generatedAtIso: '2026-12-07T10:00:00.000Z',
    rawDatasets: {
      students: [
        {
          id: 'stu_sa_1',
          permanentStudentId: 'STU000501',
          fullName: 'Prakash Gurung',
          role: 'student',
          class: '8',
          section: 'A',
          academicYear: '2083',
          status: 'active'
        }
      ],
      remit_bills: [
        {
          id: 'bill_sa_1',
          billNo: 'RMT-2083-00501',
          studentId: 'stu_sa_1',
          permanentStudentId: 'STU000501',
          studentName: 'Prakash Gurung',
          className: '8',
          academicYear: '2083',
          month: 'Baishakh',
          totalAmount: 5500,
          paidAmount: 5500,
          dueAmount: 0,
          status: 'paid',
          items: [{ title: 'Monthly Tuition', category: 'Tuition', amount: 5500 }]
        }
      ],
      transactions: [
        {
          id: 'tx_sa_1',
          receiptNo: 'RCP-2083-00501',
          studentId: 'stu_sa_1',
          permanentStudentId: 'STU000501',
          studentName: 'Prakash Gurung',
          academicYear: '2083',
          amount: 5500,
          cashTendered: 5500,
          changeReturned: 0,
          paymentMethod: 'CASH',
          status: 'SUCCESS',
          paymentDate: '2026-12-07T09:50:00.000Z'
        }
      ]
    }
  });
}

function createEphemeralServiceAccountEnv(): { email: string; privateKey: string; jsonEnv: string } {
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  const email = `sa-unit-${crypto.randomBytes(4).toString('hex')}@shikshantar-academy-staging.iam.gserviceaccount.com`;
  const jsonEnv = JSON.stringify({
    type: 'service_account',
    project_id: 'shikshantar-academy-staging',
    client_email: email,
    private_key: privateKey
  });
  return { email, privateKey, jsonEnv };
}

register('SA-01: extractGoogleResourceId validates Google URLs/IDs and rejects arbitrary hosts or traversal', () => {
  assert.equal(
    extractGoogleResourceId('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz1234567890/edit#gid=0', 'spreadsheet'),
    '1AbCdEfGhIjKlMnOpQrStUvWxYz1234567890'
  );
  assert.equal(
    extractGoogleResourceId('1AbCdEfGhIjKlMnOpQrStUvWxYz1234567890', 'spreadsheet'),
    '1AbCdEfGhIjKlMnOpQrStUvWxYz1234567890'
  );
  assert.equal(
    extractGoogleResourceId('https://drive.google.com/drive/folders/1FolderIdAbCdEfGhIjKlMnOpQr?usp=sharing', 'folder'),
    '1FolderIdAbCdEfGhIjKlMnOpQr'
  );
  assert.equal(
    extractGoogleResourceId('https://drive.google.com/open?id=1FolderIdViaQuery123456', 'folder'),
    '1FolderIdViaQuery123456'
  );

  assert.throws(
    () => extractGoogleResourceId('https://evil.example.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz123456', 'spreadsheet'),
    (err: any) => err instanceof GoogleSheetsBackupError && err.errorCode === 'INVALID_GOOGLE_TARGET_ID'
  );
  assert.throws(
    () => extractGoogleResourceId('../../etc/passwd', 'spreadsheet'),
    (err: any) => err instanceof GoogleSheetsBackupError && err.errorCode === 'INVALID_GOOGLE_TARGET_ID'
  );
  assert.throws(
    () => extractGoogleResourceId('short_id', 'folder'),
    (err: any) => err instanceof GoogleSheetsBackupError && err.errorCode === 'INVALID_GOOGLE_TARGET_ID'
  );
});

register('SA-02: resolveGoogleSheetsServiceAccount & mintServiceAccountAccessToken sign JWT and cache tokens', async () => {
  const prevKey = process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_KEY;
  const originalFetch = globalThis.fetch;
  let tokenFetchCalls = 0;

  try {
    const eph = createEphemeralServiceAccountEnv();
    process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_KEY = eph.jsonEnv;

    const resolved = resolveGoogleSheetsServiceAccount();
    assert.ok(resolved);
    assert.equal(resolved.clientEmail, eph.email);

    let capturedAssertion = '';
    (globalThis as any).fetch = async (url: string, init?: RequestInit) => {
      if (url === 'https://oauth2.googleapis.com/token') {
        tokenFetchCalls++;
        const params = new URLSearchParams(String(init?.body || ''));
        capturedAssertion = params.get('assertion') || '';
        return new Response(JSON.stringify({ access_token: 'mock_sa_access_token_01', expires_in: 3600 }), {
          status: 200
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    const tok1 = await mintServiceAccountAccessToken(resolved);
    const tok2 = await mintServiceAccountAccessToken(resolved);
    assert.equal(tok1, 'mock_sa_access_token_01');
    assert.equal(tok2, 'mock_sa_access_token_01');
    assert.equal(tokenFetchCalls, 1, 'Second call should return cached access token');
    assert.equal(capturedAssertion.split('.').length, 3, 'JWT assertion must have 3 segments');
  } finally {
    globalThis.fetch = originalFetch;
    if (prevKey === undefined) delete process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_KEY;
    else process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_KEY = prevKey;
  }
});

register('SA-03: Mode A (EXISTING_SHARED_SHEET) clears old filters/banding/values, adds missing tabs, maps dynamic sheetIds, and removes default Sheet1', async () => {
  const prevKey = process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_KEY;
  const originalFetch = globalThis.fetch;
  const capturedBatchUpdates: any[] = [];
  let capturedClearBody: any = null;
  let capturedValuesBody: any = null;

  try {
    const eph = createEphemeralServiceAccountEnv();
    process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_KEY = eph.jsonEnv;

    (globalThis as any).fetch = async (url: string, init?: RequestInit) => {
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok_mode_a', expires_in: 3600 }), { status: 200 });
      }
      if (url.startsWith('https://sheets.googleapis.com/v4/spreadsheets/1ExistingSharedSheetId123456?fields=')) {
        return new Response(
          JSON.stringify({
            spreadsheetId: '1ExistingSharedSheetId123456',
            spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/1ExistingSharedSheetId123456/edit',
            sheets: [
              { properties: { sheetId: 0, title: 'Sheet1' } },
              {
                properties: { sheetId: 404, title: 'students' },
                basicFilter: { range: { sheetId: 404 } },
                bandedRanges: [{ bandedRangeId: 777 }]
              }
            ]
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/values:batchClear')) {
        capturedClearBody = JSON.parse(String(init?.body || '{}'));
        return new Response(JSON.stringify({ clearedRanges: capturedClearBody.ranges }), { status: 200 });
      }
      if (url.endsWith('/values:batchUpdate')) {
        capturedValuesBody = JSON.parse(String(init?.body || '{}'));
        return new Response(JSON.stringify({ totalUpdatedCells: 200 }), { status: 200 });
      }
      if (url.endsWith(':batchUpdate')) {
        const body = JSON.parse(String(init?.body || '{}'));
        capturedBatchUpdates.push(body);
        const replies = (body.requests || []).map((r: any, idx: number) =>
          r.addSheet
            ? { addSheet: { properties: { sheetId: 1000 + idx, title: r.addSheet.properties.title } } }
            : {}
        );
        return new Response(JSON.stringify({ replies }), { status: 200 });
      }
      return new Response('Unexpected URL: ' + url, { status: 404 });
    };

    const res = await pushBackupSnapshotViaServiceAccount({
      bundle: makeSampleBundle(),
      targetSpreadsheetId: 'https://docs.google.com/spreadsheets/d/1ExistingSharedSheetId123456/edit'
    });

    assert.equal(res.writeStrategy, 'EXISTING_SHARED_SHEET');
    assert.equal(res.spreadsheetId, '1ExistingSharedSheetId123456');
    assert.equal(res.tabsWritten, 14);
    assert.equal(res.totalSheetsCreated, 15);
    assert.equal(res.formattingApplied, true);

    assert.equal(capturedClearBody.ranges.length, 15);
    assert.equal(capturedValuesBody.data.length, 15);

    // Prep batchUpdate: cleared basicFilter + deleted banding on existing `students`, added missing 14 tabs
    const prepReqs = capturedBatchUpdates[0].requests;
    assert.ok(prepReqs.some((r: any) => r.clearBasicFilter?.sheetId === 404));
    assert.ok(prepReqs.some((r: any) => r.deleteBanding?.bandedRangeId === 777));
    assert.equal(prepReqs.filter((r: any) => r.addSheet).length, 14);

    // Deleted unused default Sheet1 (sheetId 0)
    const deleteSheet1Call = capturedBatchUpdates.find((b) =>
      (b.requests || []).some((r: any) => r.deleteSheet?.sheetId === 0)
    );
    assert.ok(deleteSheet1Call, 'Must remove leftover default Sheet1');

    // Formatting batchUpdate uses dynamic sheetId 404 for `students`
    const fmtCall = capturedBatchUpdates[capturedBatchUpdates.length - 1];
    assert.ok(
      fmtCall.requests.some((r: any) => r.setBasicFilter?.filter?.range?.sheetId === 404),
      'Must bind formatting requests to existing sheetId 404 for students'
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (prevKey === undefined) delete process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_KEY;
    else process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_KEY = prevKey;
  }
});

register('SA-04: Mode B (NEW_SHEET_IN_SHARED_FOLDER) creates file via Drive API, writes 15 tabs, and grants writer permission', async () => {
  const prevKey = process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_KEY;
  const originalFetch = globalThis.fetch;
  let capturedDriveCreate: any = null;
  const sharedWith: string[] = [];

  try {
    const eph = createEphemeralServiceAccountEnv();
    process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_KEY = eph.jsonEnv;

    (globalThis as any).fetch = async (url: string, init?: RequestInit) => {
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok_mode_b', expires_in: 3600 }), { status: 200 });
      }
      if (url.startsWith('https://www.googleapis.com/drive/v3/files?supportsAllDrives=true')) {
        capturedDriveCreate = JSON.parse(String(init?.body || '{}'));
        return new Response(
          JSON.stringify({
            id: '1FolderCreatedSheet123456',
            webViewLink: 'https://docs.google.com/spreadsheets/d/1FolderCreatedSheet123456'
          }),
          { status: 200 }
        );
      }
      if (url.startsWith('https://sheets.googleapis.com/v4/spreadsheets/1FolderCreatedSheet123456?fields=')) {
        return new Response(
          JSON.stringify({
            spreadsheetId: '1FolderCreatedSheet123456',
            sheets: [{ properties: { sheetId: 0, title: 'Sheet1' } }]
          }),
          { status: 200 }
        );
      }
      if (url.includes('/permissions?')) {
        const perm = JSON.parse(String(init?.body || '{}'));
        sharedWith.push(perm.emailAddress);
        return new Response(JSON.stringify({ id: 'perm_1' }), { status: 200 });
      }
      if (url.endsWith('/values:batchUpdate')) {
        return new Response(JSON.stringify({ totalUpdatedCells: 100 }), { status: 200 });
      }
      if (url.endsWith(':batchUpdate')) {
        return new Response(JSON.stringify({ replies: [] }), { status: 200 });
      }
      return new Response('Unexpected URL: ' + url, { status: 404 });
    };

    const res = await pushBackupSnapshotViaServiceAccount({
      bundle: makeSampleBundle(),
      targetFolderId: 'https://drive.google.com/drive/folders/1SharedFolderId123456789',
      shareWithEmails: ['rahulsah4534@gmail.com', 'ignored@shikshantar.edu.np']
    });

    assert.equal(res.writeStrategy, 'NEW_SHEET_IN_SHARED_FOLDER');
    assert.deepEqual(capturedDriveCreate.parents, ['1SharedFolderId123456789']);
    assert.equal(capturedDriveCreate.mimeType, 'application/vnd.google-apps.spreadsheet');
    assert.deepEqual(sharedWith, ['rahulsah4534@gmail.com']);
    assert.equal(res.tabsWritten, BACKUP_SHEET_TABS.length);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevKey === undefined) delete process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_KEY;
    else process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_KEY = prevKey;
  }
});

register('SA-05: Structured error mapping covers SERVICE_DISABLED, storageQuotaExceeded, and sheet/folder permission denied', async () => {
  const prevKey = process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_KEY;
  const originalFetch = globalThis.fetch;

  try {
    const eph = createEphemeralServiceAccountEnv();
    process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_KEY = eph.jsonEnv;
    const bundle = makeSampleBundle();

    // 1. SERVICE_DISABLED with activation URL
    (globalThis as any).fetch = async (url: string) => {
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok_err', expires_in: 3600 }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          error: {
            code: 403,
            message: 'Google Sheets API has not been used in project 340395888264 before or it is disabled.',
            details: [
              {
                reason: 'SERVICE_DISABLED',
                metadata: {
                  activationUrl: 'https://console.developers.google.com/apis/api/sheets.googleapis.com/overview?project=340395888264'
                }
              }
            ]
          }
        }),
        { status: 403 }
      );
    };

    await assert.rejects(
      () => pushBackupSnapshotViaServiceAccount({ bundle }),
      (err: any) =>
        err instanceof GoogleSheetsBackupError &&
        err.errorCode === 'GOOGLE_API_DISABLED' &&
        err.activationUrls.includes('https://console.developers.google.com/apis/api/sheets.googleapis.com/overview?project=340395888264')
    );

    // 2. storageQuotaExceeded on standalone sheet create
    (globalThis as any).fetch = async (url: string) => {
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok_err', expires_in: 3600 }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          error: {
            code: 403,
            message: 'The user has exceeded their Drive storage quota.',
            errors: [{ reason: 'storageQuotaExceeded' }]
          }
        }),
        { status: 403 }
      );
    };

    await assert.rejects(
      () => pushBackupSnapshotViaServiceAccount({ bundle }),
      (err: any) =>
        err instanceof GoogleSheetsBackupError &&
        err.errorCode === 'SERVICE_ACCOUNT_STORAGE_QUOTA' &&
        err.serviceAccountEmail === eph.email
    );

    // 3. 403 on target shared sheet -> SPREADSHEET_ACCESS_DENIED
    (globalThis as any).fetch = async (url: string) => {
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok_err', expires_in: 3600 }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: { code: 403, message: 'The caller does not have permission' } }), {
        status: 403
      });
    };

    await assert.rejects(
      () => pushBackupSnapshotViaServiceAccount({ bundle, targetSpreadsheetId: '1UnsharedSheet1234567890' }),
      (err: any) => err instanceof GoogleSheetsBackupError && err.errorCode === 'SPREADSHEET_ACCESS_DENIED'
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (prevKey === undefined) delete process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_KEY;
    else process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_KEY = prevKey;
  }
});

register('SA-06: Live HTTP endpoints enforce admin authentication and staging isolation', async () => {
  const healthRes = await fetch('http://127.0.0.1:3000/api/health');
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.activeFirebaseProjectId, 'shikshantar-academy-staging');

  const cfgGet = await fetch('http://127.0.0.1:3000/api/fees/backup/sheets-config');
  assert.equal(cfgGet.status, 401);

  const cfgPost = await fetch('http://127.0.0.1:3000/api/fees/backup/sheets-config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetSpreadsheetInput: '1AbCdEfGhIjKlMnOpQrStUvWxYz' })
  });
  assert.equal(cfgPost.status, 401);

  const pushUnauth = await fetch('http://127.0.0.1:3000/api/fees/backup/sheets-export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ academicYear: '2083', mode: 'SERVICE_ACCOUNT_PUSH' })
  });
  assert.equal(pushUnauth.status, 401);
});

async function runAll() {
  console.log(`Running ${tests.length} Service Account Google Sheets Backup tests...`);
  let passed = 0;
  for (const t of tests) {
    await t.fn();
    passed++;
    console.log(`  [PASS] ${t.name}`);
  }
  console.log(`\nALL ${passed}/${tests.length} SERVICE ACCOUNT GOOGLE SHEETS BACKUP TESTS PASSED.`);
}

runAll().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
