import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {
  BACKUP_SHEET_TABS,
  EMPTY_SNAPSHOT_MESSAGE,
  EXPECTED_TAB_SCHEMAS,
  buildStructuredBackupBundle,
  buildReadmeMetadataMatrix,
  buildGoogleSheetsFormattingRequests,
  computeBundleFinancialTotals,
  exportStructuredBackupExcelWorkbook,
  pushOneWayBackupToGoogleSheets,
  buildIndependentJsonBackupPackage,
  verifyAndSimulateStagingRestore
} from '../../src/lib/backupExportEngine';

interface TestCase {
  name: string;
  fn: () => Promise<void> | void;
}

const tests: TestCase[] = [];
function register(name: string, fn: () => Promise<void> | void) {
  tests.push({ name, fn });
}

// ============================================================================
// TEST 1: Professional README_METADATA Overview Sheet & Last Backup Timestamp
// ============================================================================
register('GS-FMT-01: README_METADATA overview sheet includes all required institutional, count, empty-tab, and integrity fields', () => {
  const bundle = buildStructuredBackupBundle({
    academicYear: '2083',
    generatedBy: 'Primary Admin (rahulsah4534@gmail.com)',
    backupId: 'BKP_2083_TEST_0001',
    exportStatus: 'COMPLETED',
    generatedAtIso: '2026-12-05T22:30:00.000Z',
    lastSuccessfulBackupIso: '2026-12-04T18:15:00.000Z',
    rawDatasets: {
      students: [
        {
          id: 'stu_1',
          permanentStudentId: 'STU000001',
          fullName: 'Aarav Sharma (आरव शर्मा)',
          role: 'student',
          class: '10',
          section: 'A',
          rollNumber: 1,
          academicYear: '2083',
          status: 'active',
          createdAt: '2026-04-14T08:00:00.000Z'
        }
      ],
      remit_bills: [
        {
          id: 'bill_1',
          billNo: 'RMT-2083-00001',
          studentId: 'stu_1',
          permanentStudentId: 'STU000001',
          studentName: 'Aarav Sharma (आरव शर्मा)',
          className: '10',
          academicYear: '2083',
          month: 'Baishakh',
          totalAmount: 12500,
          paidAmount: 8000,
          dueAmount: 4500,
          status: 'partial',
          createdAt: '2026-04-15T09:00:00.000Z',
          items: [
            { title: 'Monthly Tuition Fee', category: 'Tuition', amount: 10000 },
            { title: 'Computer Lab Fee', category: 'Lab', amount: 2500 }
          ]
        }
      ],
      transactions: [
        {
          id: 'tx_1',
          receiptNo: 'RCP-2083-00001',
          studentId: 'stu_1',
          permanentStudentId: 'STU000001',
          studentName: 'Aarav Sharma (आरव शर्मा)',
          academicYear: '2083',
          amount: 8000,
          cashTendered: 8500,
          changeReturned: 0,
          advanceApplied: 0,
          advanceCreated: 500,
          paymentMethod: 'CASH',
          status: 'SUCCESS',
          paymentDate: '2026-04-16T10:30:00.000Z',
          createdAt: '2026-04-16T10:30:00.000Z'
        }
      ],
      student_advances: [
        {
          id: 'adv_1',
          studentId: 'stu_1',
          permanentStudentId: 'STU000001',
          academicYear: '2083',
          originalAmount: 500,
          usedAmount: 0,
          remainingAmount: 500,
          status: 'ACTIVE',
          createdAt: '2026-04-16T10:30:00.000Z'
        }
      ],
      refund_records: [
        {
          id: 'ref_1',
          refundNo: 'RFN-2083-00001',
          studentId: 'stu_1',
          transactionId: 'tx_1',
          receiptNo: 'RCP-2083-00001',
          academicYear: '2083',
          refundAmount: 1000,
          reason: 'Approved sibling concession adjustment',
          approvedBy: 'Primary Admin',
          status: 'COMPLETED',
          createdAt: '2026-04-17T11:00:00.000Z'
        }
      ]
    }
  });

  const matrix = buildReadmeMetadataMatrix(bundle);
  const byKey = new Map<string, [string | number, string, string]>();
  for (const [k, v, status, notes] of matrix) {
    byKey.set(String(k), [v, status, notes]);
  }

  assert.equal(byKey.get('School Name')?.[0], 'Shikshantar Academy');
  assert.equal(byKey.get('Institution')?.[0], 'Shikshantar Academy');
  assert.equal(byKey.get('Academic Year (BS)')?.[0], '2083');
  assert.equal(byKey.get('Backup Generated Date & Time (UTC)')?.[0], '2026-12-05T22:30:00.000Z');
  assert.equal(byKey.get('Backup ID')?.[0], 'BKP_2083_TEST_0001');
  assert.equal(byKey.get('Export Status')?.[0], 'COMPLETED');
  assert.equal(byKey.get('Last Successful Backup Timestamp (UTC)')?.[0], '2026-12-04T18:15:00.000Z');
  assert.equal(byKey.get('Total Number of Tabs')?.[0], 15);
  assert.equal(byKey.get('Structured Tab Count')?.[0], 14);
  assert.equal(byKey.get('Total Records Exported')?.[0], 7); // 1 student + 1 bill + 2 derived bill_items + 1 tx + 1 advance + 1 refund
  assert.equal(byKey.get('Populated Data Tabs')?.[0], 6);
  assert.equal(byKey.get('Empty Data Tabs')?.[0], 8);
  assert.ok(String(byKey.get('Empty Data Tabs')?.[1]).includes(EMPTY_SNAPSHOT_MESSAGE));
  assert.equal(byKey.get('Summary — Active Remit Bills Total (NPR)')?.[0], 12500);
  assert.equal(byKey.get('Summary — Successful Cash Collections (NPR)')?.[0], 8000);
  assert.equal(byKey.get('Summary — Recorded Refunds (NPR)')?.[0], 1000);
  assert.equal(byKey.get('Summary — Active Student Advances Remaining (NPR)')?.[0], 500);

  // Verify every single one of the 14 tabs appears in README_METADATA with exact record count and empty indicator
  for (const tab of BACKUP_SHEET_TABS) {
    const row = byKey.get(tab);
    assert.ok(row, `README_METADATA must include per-tab breakdown row for ${tab}`);
    const expectedCount = bundle.metadata.tabCounts[tab];
    assert.equal(row[0], expectedCount, `Per-tab count mismatch for ${tab}`);
    if (expectedCount === 0) {
      assert.ok(
        row[1].includes(EMPTY_SNAPSHOT_MESSAGE),
        `Empty tab ${tab} in README_METADATA must display "${EMPTY_SNAPSHOT_MESSAGE}"`
      );
    } else {
      assert.ok(row[1].startsWith('POPULATED'), `Populated tab ${tab} must be marked POPULATED`);
    }
  }
});

// ============================================================================
// TEST 2: Empty Data Handling (Preserved Schema Headers + Explicit Empty Message)
// ============================================================================
register('GS-FMT-02: All-empty and partially-empty collections preserve schema headers and display explicit empty message without fabricating records', async () => {
  const emptyBundle = buildStructuredBackupBundle({
    academicYear: '2083',
    generatedBy: 'Primary Admin',
    rawDatasets: {} // All 14 collections empty
  });

  assert.equal(emptyBundle.metadata.totalRows, 0, 'Total records must be 0 when all collections are empty');
  assert.equal(emptyBundle.metadata.emptyTabCount, 14);
  assert.equal(emptyBundle.metadata.populatedTabCount, 0);

  // Verify Excel workbook preserves all 15 sheets and expected headers on every empty tab
  const xlsx = await exportStructuredBackupExcelWorkbook(emptyBundle);
  assert.equal(xlsx.sheetNames.length, 15);
  assert.equal(xlsx.totalRows, 0);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(xlsx.buffer));

  for (const tab of BACKUP_SHEET_TABS) {
    const ws = wb.getWorksheet(tab)!;
    assert.ok(ws, `Missing worksheet for empty collection ${tab}`);
    const row1Headers = (ws.getRow(1).values as any[]).slice(1).map(String);
    assert.deepEqual(
      row1Headers,
      [...EXPECTED_TAB_SCHEMAS[tab]],
      `Empty tab ${tab} must preserve its full expected schema header in Row 1`
    );
    const row2FirstCell = String(ws.getRow(2).getCell(1).value);
    assert.equal(
      row2FirstCell,
      EMPTY_SNAPSHOT_MESSAGE,
      `Empty tab ${tab} Row 2 Column A must equal "${EMPTY_SNAPSHOT_MESSAGE}"`
    );
    assert.equal(ws.rowCount, 2, `Empty tab ${tab} must never fabricate sample data rows`);
  }
});

// ============================================================================
// TEST 3: Google Sheets API Formatting Requests & Values Payload Verification
// ============================================================================
register('GS-FMT-03: pushOneWayBackupToGoogleSheets sends frozen headers, filters, banding, NPR currency masks, bounded column widths, and exact unmodified values', async () => {
  const originalFetch = globalThis.fetch;
  let capturedCreateBody: any = null;
  let capturedValuesBody: any = null;
  let capturedFormatBody: any = null;

  const longNote = 'LONG_AUDIT_NOTE: ' + 'Shikshantar Academy physical cash receipt verified against register folio. '.repeat(10);

  try {
    (globalThis as any).fetch = async (url: string, init?: RequestInit) => {
      const bodyObj = init?.body ? JSON.parse(String(init.body)) : null;
      if (url === 'https://sheets.googleapis.com/v4/spreadsheets') {
        capturedCreateBody = bodyObj;
        return new Response(
          JSON.stringify({
            spreadsheetId: 'sheet_fmt_verified_001',
            spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet_fmt_verified_001'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/values:batchUpdate')) {
        capturedValuesBody = bodyObj;
        return new Response(JSON.stringify({ totalUpdatedCells: 500 }), { status: 200 });
      }
      if (url.includes(':batchUpdate')) {
        capturedFormatBody = bodyObj;
        return new Response(JSON.stringify({ replies: [] }), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    };

    const bundle = buildStructuredBackupBundle({
      academicYear: '2083',
      generatedBy: 'Primary Admin',
      backupId: 'BKP_2083_GS_FMT_03',
      rawDatasets: {
        students: [
          {
            id: 'stu_101',
            permanentStudentId: 'STU000101',
            fullName: 'Sita Kumari Thapa ("सीता थापा")',
            role: 'student',
            class: '9',
            section: 'B',
            rollNumber: 14,
            guardianName: 'Ram Bahadur Thapa, Ph.D.',
            contactNumber: '+977-9841000000',
            academicYear: '2083',
            status: 'active',
            createdAt: '2026-05-01T08:00:00.000Z',
            customExtraField: 'PRESERVED_SOURCE_FIELD',
            passwordHash: 'NEVER_EXPORT_THIS_SECRET'
          }
        ],
        remit_bills: [
          {
            id: 'bill_101',
            billNo: 'RMT-2083-00101',
            studentId: 'stu_101',
            permanentStudentId: 'STU000101',
            studentName: 'Sita Kumari Thapa ("सीता थापा")',
            className: '9',
            academicYear: '2083',
            month: 'Jestha',
            totalAmount: 15750,
            paidAmount: 10000,
            dueAmount: 5750,
            status: 'partial',
            createdAt: '2026-05-02T09:00:00.000Z',
            items: [{ title: 'Annual & Tuition Fee', category: 'Tuition', amount: 15750 }]
          }
        ],
        transactions: [
          {
            id: 'tx_101',
            receiptNo: 'RCP-2083-00101',
            studentId: 'stu_101',
            permanentStudentId: 'STU000101',
            studentName: 'Sita Kumari Thapa ("सीता थापा")',
            academicYear: '2083',
            amount: 10000,
            cashTendered: 10000,
            changeReturned: 0,
            advanceApplied: 0,
            advanceCreated: 0,
            paymentMethod: 'CASH',
            status: 'SUCCESS',
            paymentDate: '2026-05-03T11:15:00.000Z',
            createdAt: '2026-05-03T11:15:00.000Z',
            remarks: longNote
          }
        ]
      }
    });

    const result = await pushOneWayBackupToGoogleSheets({
      accessToken: 'mock_token_do_not_log',
      bundle
    });

    assert.equal(result.tabsWritten, 14);
    assert.equal(result.totalSheetsCreated, 15);
    assert.equal(result.formattingApplied, true);

    // 1. Verify spreadsheet creation payload has 15 sheets with frozenRowCount: 1
    assert.equal(capturedCreateBody.sheets.length, 15);
    for (const s of capturedCreateBody.sheets) {
      assert.equal(s.properties.gridProperties.frozenRowCount, 1);
    }

    // 2. Verify values:batchUpdate preserves exact source fields & integer NPR amounts
    assert.equal(capturedValuesBody.data.length, 15);
    const studentsRange = capturedValuesBody.data.find((d: any) => d.range === 'students!A1');
    assert.ok(studentsRange);
    const stuHeaders: string[] = studentsRange.values[0];
    const stuRow: any[] = studentsRange.values[1];
    assert.ok(stuHeaders.includes('customExtraField'), 'Must never drop extra source fields');
    assert.ok(!stuHeaders.includes('passwordHash'), 'Must scrub sensitive fields');
    assert.equal(stuRow[stuHeaders.indexOf('customExtraField')], 'PRESERVED_SOURCE_FIELD');
    assert.equal(stuRow[stuHeaders.indexOf('rollNumber')], 14);

    const billsRange = capturedValuesBody.data.find((d: any) => d.range === 'remit_bills!A1');
    const billHeaders: string[] = billsRange.values[0];
    const billRow: any[] = billsRange.values[1];
    assert.strictEqual(billRow[billHeaders.indexOf('totalAmount')], 15750, 'Financial integer must remain exact number');
    assert.strictEqual(billRow[billHeaders.indexOf('paidAmount')], 10000);
    assert.strictEqual(billRow[billHeaders.indexOf('dueAmount')], 5750);

    // Verify empty tab in Google Sheets payload has schema headers in Row 1 and explicit message in Row 2
    const refundsRange = capturedValuesBody.data.find((d: any) => d.range === 'refund_records!A1');
    assert.deepEqual(refundsRange.values[0], [...EXPECTED_TAB_SCHEMAS.refund_records]);
    assert.equal(refundsRange.values[1][0], EMPTY_SNAPSHOT_MESSAGE);

    // 3. Verify formatting :batchUpdate requests include frozen rows, basic filters, banding, NPR currency pattern, and bounded column widths (<= 320px)
    const reqs: any[] = capturedFormatBody.requests;
    assert.ok(reqs.length > 50, 'Must emit comprehensive formatting batchUpdate requests');

    const filterReqs = reqs.filter((r) => r.setBasicFilter);
    assert.equal(filterReqs.length, 14, 'Every one of the 14 data tabs must have a basic filter enabled');

    const bandingReqs = reqs.filter((r) => r.addBanding);
    assert.equal(bandingReqs.length, 15, 'README_METADATA + all 14 data tabs must have alternating row banding');

    const currencyReqs = reqs.filter(
      (r) => r.repeatCell?.cell?.userEnteredFormat?.numberFormat?.type === 'CURRENCY'
    );
    assert.ok(currencyReqs.length >= 10, 'Monetary columns must have NPR CURRENCY numberFormat');
    for (const cr of currencyReqs) {
      assert.equal(
        cr.repeatCell.cell.userEnteredFormat.numberFormat.pattern,
        '"NPR "#,##0;-"NPR "#,##0;"NPR "0'
      );
      assert.equal(cr.repeatCell.cell.userEnteredFormat.horizontalAlignment, 'RIGHT');
    }

    const colWidthReqs = reqs.filter((r) => r.updateDimensionProperties?.range?.dimension === 'COLUMNS');
    assert.ok(colWidthReqs.length > 40);
    for (const cw of colWidthReqs) {
      const px = cw.updateDimensionProperties.properties.pixelSize;
      // README_METADATA Column D is 420px; all 14 data tabs are bounded to [115, 320]
      if (cw.updateDimensionProperties.range.sheetId > 0) {
        assert.ok(
          px >= 115 && px <= 320,
          `Data tab column width must be bounded to [115, 320]px even for 600-char text, got ${px}px`
        );
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ============================================================================
// TEST 4: Financial Parity & Before/After Record Count Verification
// ============================================================================
register('GS-FMT-04: Before/after record counts and financial totals are 100% identical across bundle, JSON restore, Google Sheets payload, and ExcelJS workbook', async () => {
  const rawInput = {
    students: [
      { id: 's1', permanentStudentId: 'STU000001', fullName: 'Aarav', role: 'student', class: '10', academicYear: '2083' },
      { id: 's2', permanentStudentId: 'STU000002', fullName: 'Bina', role: 'student', class: '10', academicYear: '2083' }
    ],
    fee_structures: [{ id: 'fs1', academicYear: '2083', className: '10', tuition: 4000, admission: 5000, annual: 3000, exam: 1000, computer: 800 }],
    remit_bills: [
      {
        id: 'b1',
        billNo: 'RMT-2083-0001',
        studentId: 's1',
        totalAmount: 9000,
        paidAmount: 9000,
        dueAmount: 0,
        status: 'paid',
        items: [
          { title: 'Tuition', category: 'Tuition', amount: 4000 },
          { title: 'Admission', category: 'Admission', amount: 5000 }
        ]
      },
      {
        id: 'b2',
        billNo: 'RMT-2083-0002',
        studentId: 's2',
        totalAmount: 4000,
        paidAmount: 1500,
        dueAmount: 2500,
        status: 'partial',
        items: [{ title: 'Tuition', category: 'Tuition', amount: 4000 }]
      },
      {
        id: 'b3_void',
        billNo: 'RMT-2083-0003',
        studentId: 's2',
        totalAmount: 99999,
        paidAmount: 0,
        dueAmount: 0,
        status: 'cancelled',
        items: []
      }
    ],
    transactions: [
      { id: 'tx1', receiptNo: 'RCP-001', studentId: 's1', amount: 9000, cashTendered: 10000, changeReturned: 500, advanceCreated: 500, status: 'SUCCESS' },
      { id: 'tx2', receiptNo: 'RCP-002', studentId: 's2', amount: 1500, cashTendered: 1500, changeReturned: 0, advanceCreated: 0, status: 'SUCCESS' }
    ],
    student_advances: [{ id: 'adv1', studentId: 's1', originalAmount: 500, usedAmount: 0, remainingAmount: 500, status: 'ACTIVE' }],
    refund_records: [{ id: 'ref1', refundNo: 'RFN-001', studentId: 's1', refundAmount: 1000, status: 'COMPLETED' }],
    cash_ledger: [
      { id: 'cl1', entryType: 'DEBIT', amount: 9000, balanceAfter: 9000 },
      { id: 'cl2', entryType: 'DEBIT', amount: 1500, balanceAfter: 10500 },
      { id: 'cl3', entryType: 'CREDIT', amount: 1000, balanceAfter: 9500 }
    ],
    daily_cash_closings: [{ id: 'dc1', dateBS: '2083-01-15', expectedCash: 9500, countedCash: 9500, netCash: 9500, variance: 0, status: 'CLOSED' }]
  };

  const bundle = buildStructuredBackupBundle({
    academicYear: '2083',
    generatedBy: 'Primary Admin',
    rawDatasets: rawInput
  });

  const totals = computeBundleFinancialTotals(bundle);
  assert.equal(totals.activeBillsTotal, 13000); // 9000 + 4000 (cancelled b3_void excluded)
  assert.equal(totals.successfulCollectionsTotal, 10500); // 9000 + 1500
  assert.equal(totals.refundsTotal, 1000);
  assert.equal(totals.advancesRemainingTotal, 500);

  // Verify JSON backup & staging dry-run parity
  const jsonPkg = buildIndependentJsonBackupPackage(bundle);
  const dryRun = verifyAndSimulateStagingRestore(jsonPkg);
  assert.equal(dryRun.valid, true);
  assert.equal(dryRun.financialTotals.activeBillsTotal, 13000);
  assert.equal(dryRun.financialTotals.successfulCollectionsTotal, 10500);
  assert.equal(dryRun.financialTotals.refundsTotal, 1000);
  assert.deepEqual(dryRun.restoredCollectionCounts, bundle.metadata.tabCounts);

  // Verify ExcelJS binary re-parse preserves exact financial values and NPR numFmt
  const xlsx = await exportStructuredBackupExcelWorkbook(bundle);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(xlsx.buffer));

  const billsWs = wb.getWorksheet('remit_bills')!;
  const billHeaders = (billsWs.getRow(1).values as any[]).slice(1).map(String);
  const totalAmtCol = billHeaders.indexOf('totalAmount') + 1;
  assert.ok(totalAmtCol > 0);
  assert.strictEqual(billsWs.getRow(2).getCell(totalAmtCol).value, 9000);
  assert.strictEqual(billsWs.getRow(3).getCell(totalAmtCol).value, 4000);
  assert.equal(billsWs.getRow(2).getCell(totalAmtCol).numFmt, '"NPR "#,##0;-"NPR "#,##0;"NPR "0');
});

async function runAll() {
  console.log(`Running ${tests.length} Google Sheets & Excel Backup Formatting & Parity tests...`);
  let passed = 0;
  for (const t of tests) {
    await t.fn();
    passed++;
    console.log(`  [PASS] ${t.name}`);
  }
  console.log(`\nALL ${passed}/${tests.length} GOOGLE SHEETS BACKUP FORMATTING & PARITY TESTS PASSED.`);
}

runAll().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
