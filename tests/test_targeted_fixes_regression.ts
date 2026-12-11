/**
 * Shikshantar Academy ERP — Targeted Defect Fixes & Regression Verification Suite
 *
 * Exercises actual production helpers across Priorities 1–6:
 *   Tests A: Historical Result Data Preservation (hydrateAdminStudentResult + evaluateStudentResultCanonical)
 *   Tests B: Admin View/Manage PDF & ZIP Template Fallback (resolveActiveTemplateForRecords + needsActiveTemplateFallback)
 *   Tests C: Standalone Autosave Race Condition (createStandaloneAutosaveCoordinator + dirty state & distinct marks)
 *   Tests D: Class Result Export Feedback (runGuardedExportAction + loading/disabled/duplicate/error/recovery)
 *   Tests E: Report Card Designer & PDF Parity (buildReportCardPdf, buildReportCardPdfAsync, watermark, logo, fonts, regNo, custom elements, NG rules)
 *
 * Run with: npx tsx tests/test_targeted_fixes_regression.ts
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  hydrateAdminStudentResult,
  evaluateStudentResultCanonical,
} from '../src/lib/canonicalResultEvaluator';
import {
  buildReportCardPdf,
  buildReportCardPdfAsync,
  needsActiveTemplateFallback,
  resolveActiveTemplateForRecords,
  resolvePdfFontFamily,
  resolveTemplateFontCss,
} from '../src/lib/reportCardPdfGenerator';
import {
  createStandaloneAutosaveCoordinator,
  getDirtySubjectsForSave,
} from '../src/lib/standaloneMarksHelper';
import { finalizeMarkCellValue, parseMarkCellInput } from '../src/lib/markInputValidation';
import { runGuardedExportAction, ExportFeedback } from '../src/lib/exportActionRunner';
import { loadTemplateImageAsDataUrl } from '../src/lib/logoHelper';

let passed = 0;
let failed = 0;

async function test(group: string, name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  [${group}] ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  FAIL  [${group}] ${name} -> ${err?.message || err}`);
  }
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function runSuite() {
  console.log('\n=====================================================================');
  console.log('SHIKSHANTAR ACADEMY — TARGETED DEFECTS REGRESSION SUITE');
  console.log('=====================================================================');

  // =========================================================================
  // TESTS A: Historical Result Data Preservation (Priority 1)
  // =========================================================================
  await test('Tests A', 'Preserves templateSnapshot, historical rankAuthorized, and customized remark verbatim', () => {
    const snapshot = { schoolName: 'ARCHIVED ACADEMY SNAPSHOT', typography: { primaryColor: '#112233' } };
    const hydrated = hydrateAdminStudentResult(
      {
        studentUid: 'uid-1',
        studentId: 'STU-2080-01',
        studentName: 'Sita Gurung',
        class: '9',
        section: 'A',
        rollNo: '1',
        examType: 'Annual Examination',
        examId: 'ANNUAL_9_A_2080',
        academicYear: '2080',
        total: 175,
        fullTotal: 200,
        percentage: 87.5,
        grade: 'A',
        gpa: 3.6,
        rank: 2,
        rankAuthorized: true,
        isHistoricalSnapshot: true,
        registrationNo: 'REG-2080-901',
        personalizedRemark: 'Keep up your disciplined analytical effort.',
        templateSnapshot: snapshot,
        behavioralAssessments: [{ name: 'Punctuality', grade: 'A+' }],
      },
      {
        Math: { thMarks: 88, prMarks: null, thFull: 100, prFull: 0, hasTh: true, hasPr: false },
        Science: { thMarks: 65, prMarks: 22, thFull: 75, prFull: 25, hasTh: true, hasPr: true },
      },
      { published: true, templateSnapshot: { schoolName: 'EXAM FALLBACK SNAPSHOT' } }
    );

    assert.deepEqual(hydrated.templateSnapshot, snapshot);
    assert.equal(hydrated.gpa, 3.6);
    assert.equal(hydrated.rank, 2);
    assert.equal(hydrated.rankAuthorized, true);
    assert.equal(hydrated.isHistoricalSnapshot, true);
    assert.equal(hydrated.registrationNo, 'REG-2080-901');
    assert.equal(hydrated.personalizedRemark, 'Keep up your disciplined analytical effort.');
    assert.equal(hydrated.published, true);
  });

  await test('Tests A', 'Preserves nullable GPA as strict null (never coerced to 0) on NG records', () => {
    const hydrated = hydrateAdminStudentResult(
      {
        studentUid: 'uid-ng',
        studentId: 'STU-2082-09',
        studentName: 'Nabin Thapa',
        class: '10',
        examType: 'First Terminal Examination',
        examId: 'FIRST_10_A_2082',
        total: 112,
        fullTotal: 200,
        percentage: null,
        grade: 'NG',
        gpa: null,
        rank: null,
        rankAuthorized: false,
        isNg: true,
        failedSubjects: ['Mathematics'],
      },
      {
        English: { thMarks: 70, prMarks: 22, thFull: 75, prFull: 25, hasTh: true, hasPr: true },
        Mathematics: { thMarks: 20, prMarks: 0, thFull: 75, prFull: 25, hasTh: true, hasPr: true },
      },
      { published: true }
    );

    assert.equal(hydrated.gpa, null);
    assert.notEqual(hydrated.gpa, 0);
    assert.equal(hydrated.percentage, null);
    assert.equal(hydrated.rank, null);

    const evaluated = evaluateStudentResultCanonical(hydrated);
    assert.equal(evaluated.isNg, true);
    assert.equal(evaluated.overallGpa, null);
    assert.equal(evaluated.gpaDisplay, '-');
    assert.equal(evaluated.overallPercentage, null);
    assert.equal(evaluated.authorizedHistoricalRank, null);
  });

  await test('Tests A', 'Backward compatible when optional historical fields are omitted & never fabricates missing rank/snapshot', () => {
    const hydrated = hydrateAdminStudentResult(
      {
        studentId: 'LEGACY-101',
        studentName: 'Legacy Student',
        class: '8',
        examType: 'Final Terminal',
        examId: 'FINAL_8_A_2079',
        total: 80,
        fullTotal: 100,
        percentage: 80,
        grade: 'A',
        gpa: 3.2,
      },
      { Science: { thMarks: 60, prMarks: 20, thFull: 75, prFull: 25, hasTh: true, hasPr: true } }
    );

    assert.equal(hydrated.templateSnapshot, null);
    assert.equal(hydrated.rank, null);
    assert.equal(hydrated.registrationNo, undefined);
    assert.equal(hydrated.personalizedRemark, undefined);
  });

  // =========================================================================
  // TESTS B: Admin View/Manage PDF & ZIP Template Fallback (Priority 2)
  // =========================================================================
  await test('Tests B', 'Records WITH historical templateSnapshot skip active template fetch completely', async () => {
    let fetchCount = 0;
    const records = [
      { studentId: 'S1', templateSnapshot: { schoolName: 'SNAPSHOT A' } },
      { studentId: 'S2', templateSnapshot: { schoolName: 'SNAPSHOT B' } },
    ];
    assert.equal(needsActiveTemplateFallback(records), false);

    const fallback = await resolveActiveTemplateForRecords(records, async () => {
      fetchCount++;
      return { exists: true, data: { schoolName: 'ACTIVE TEMPLATE' } };
    });

    assert.equal(fetchCount, 0);
    assert.equal(fallback, null);
  });

  await test('Tests B', 'Records WITHOUT templateSnapshot trigger single fetch & mixed batch preserves snapshot while falling back cleanly', async () => {
    let fetchCount = 0;
    const historicalRecord = {
      studentName: 'Hist One',
      studentId: 'H1',
      class: '9',
      examType: 'Annual',
      rank: 1,
      rankAuthorized: true,
      templateSnapshot: { schoolName: 'FROZEN HISTORICAL ACADEMY' },
      subjects: { Math: { thMarks: 90, thFull: 100, hasTh: true, hasPr: false } },
    };
    const legacyRecord = {
      studentName: 'Legacy Two',
      studentId: 'L2',
      class: '9',
      examType: 'Annual',
      personalizedRemark: 'Exact preserved remark.',
      subjects: {
        English: { thMarks: 70, prMarks: 22, thFull: 75, prFull: 25, hasTh: true, hasPr: true },
        Math: { thMarks: 15, thFull: 100, hasTh: true, hasPr: false },
      },
    };

    assert.equal(needsActiveTemplateFallback([historicalRecord, legacyRecord]), true);
    const activeFallback = await resolveActiveTemplateForRecords([historicalRecord, legacyRecord], async () => {
      fetchCount++;
      return { exists: true, data: { schoolName: 'CURRENT ACTIVE TEMPLATE' } };
    });

    assert.equal(fetchCount, 1);
    assert.equal(activeFallback.schoolName, 'CURRENT ACTIVE TEMPLATE');

    const histPdf = buildReportCardPdf(historicalRecord, activeFallback).output();
    const legacyPdf = buildReportCardPdf(legacyRecord, activeFallback).output();

    assert.ok(histPdf.includes('FROZEN HISTORICAL ACADEMY'));
    assert.equal(histPdf.includes('CURRENT ACTIVE TEMPLATE'), false);
    assert.ok(legacyPdf.includes('CURRENT ACTIVE TEMPLATE'));
    assert.ok(legacyPdf.includes('NG / FAIL'));
    assert.ok(legacyPdf.includes('Exact preserved remark.'));
  });

  await test('Tests B', 'Template fallback failure rejects cleanly so ZIP/Single export aborts with error instead of silent fallback', async () => {
    await assert.rejects(
      () =>
        resolveActiveTemplateForRecords([{ studentId: 'L3', templateSnapshot: null }], async () => {
          throw new Error('Firestore permission-denied');
        }),
      /Firestore permission-denied/
    );
  });

  // =========================================================================
  // TESTS C: Standalone Autosave Race Condition (Priority 3)
  // =========================================================================
  await test('Tests C', 'Autosave triggers after debounce and clears dirty status cleanly when no newer edits occur', async () => {
    const executed: number[] = [];
    let currentValue = 61;
    const coord = createStandaloneAutosaveCoordinator({
      debounceMs: 40,
      onExecuteSave: async () => {
        executed.push(currentValue);
        await delay(15);
        return true;
      },
    });

    coord.markDirty();
    assert.equal(coord.getStatus(), 'unsaved');
    await delay(80);

    assert.deepEqual(executed, [61]);
    assert.equal(coord.getStatus(), 'saved');
  });

  await test('Tests C', 'Edit during in-flight slow save schedules serialized follow-up without overlap or data loss', async () => {
    const savedValues: number[] = [];
    let activeConcurrent = 0;
    let maxConcurrent = 0;
    let currentValue = 55;

    const coord = createStandaloneAutosaveCoordinator({
      debounceMs: 35,
      onExecuteSave: async () => {
        activeConcurrent++;
        maxConcurrent = Math.max(maxConcurrent, activeConcurrent);
        const snapVal = currentValue;
        await delay(90); // longer than 35ms debounce
        savedValues.push(snapVal);
        activeConcurrent--;
        return true;
      },
    });

    coord.markDirty();
    await delay(50); // First save is now in-flight (~15ms elapsed of 90ms)
    assert.equal(coord.isSaving(), true);

    // Edit happens during slow in-flight save; debounce expires BEFORE first save finishes!
    currentValue = 72;
    coord.markDirty();
    await delay(180);

    assert.equal(maxConcurrent, 1, 'Saves must never overlap concurrently');
    assert.deepEqual(savedValues, [55, 72], 'Latest edit after debounce expiry mid-flight must be persisted in follow-up save');
    assert.equal(coord.getStatus(), 'saved');
  });

  await test('Tests C', 'Rapid bursts coalesce into a single save with latest value', async () => {
    const savedValues: number[] = [];
    let currentValue = 10;
    const coord = createStandaloneAutosaveCoordinator({
      debounceMs: 45,
      onExecuteSave: async () => {
        savedValues.push(currentValue);
        return true;
      },
    });

    currentValue = 11;
    coord.markDirty();
    await delay(15);
    currentValue = 22;
    coord.markDirty();
    await delay(15);
    currentValue = 33;
    coord.markDirty();
    await delay(90);

    assert.deepEqual(savedValues, [33]);
    assert.equal(coord.getStatus(), 'saved');
  });

  await test('Tests C', 'Save failure halts autosave without infinite retry loops and manual retry recovers cleanly', async () => {
    let attempts = 0;
    let shouldFail = true;
    const coord = createStandaloneAutosaveCoordinator({
      debounceMs: 30,
      onExecuteSave: async () => {
        attempts++;
        if (shouldFail) return false;
        return true;
      },
    });

    coord.markDirty();
    await delay(90);
    assert.equal(attempts, 1, 'Failed save must NOT spawn an automatic retry loop');
    assert.equal(coord.getStatus(), 'error');

    shouldFail = false;
    const ok = await coord.triggerExplicitSave();
    assert.equal(ok, true);
    assert.equal(attempts, 2);
    assert.equal(coord.getStatus(), 'saved');
  });

  await test('Tests C', 'Explicit Save Draft while autosave is in flight queues serialized save & preserves 0 vs AB vs missing', async () => {
    const calls: boolean[] = [];
    const coord = createStandaloneAutosaveCoordinator({
      debounceMs: 25,
      onExecuteSave: async ({ isAutosave }) => {
        calls.push(isAutosave);
        await delay(60);
        return true;
      },
    });

    coord.markDirty();
    await delay(40); // Autosave is currently running
    assert.equal(coord.isSaving(), true);

    const queuedReturn = await coord.triggerExplicitSave();
    assert.equal(queuedReturn, false, 'Deferred explicit save returns immediately rather than running concurrently');
    await delay(140);

    assert.deepEqual(calls, [true, false], 'Explicit Save Draft executes immediately after in-flight autosave completes');
    assert.equal(coord.getStatus(), 'saved');

    // Verify 0, AB, missing, N/A remain distinct in dirty detection & finalization
    assert.equal(finalizeMarkCellValue('0', 75), '0');
    assert.equal(parseMarkCellInput('ab', 75).isAbsent, true);
    assert.equal(finalizeMarkCellValue('', 75), '');
    const dirty = getDirtySubjectsForSave(
      [
        {
          studentUid: 's1',
          subjectMarksTH: { Math: '0', Science: '40' },
          subjectMarksPR: { Math: '', Science: '15' },
          subjectAbsentsTH: { Math: false, Science: false },
          subjectAbsentsPR: { Math: true, Science: false },
        },
      ],
      {
        s1_Math: { th: '', pr: '', absTh: false, absPr: false },
        s1_Science: { th: '40', pr: '15', absTh: false, absPr: false },
      },
      ['Math', 'Science']
    );
    assert.deepEqual(dirty, ['Math']);
  });

  // =========================================================================
  // TESTS D: Class Result Export Feedback (Priority 4 & Priority 6)
  // =========================================================================
  await test('Tests D', 'Export runner prevents duplicate clicks, sets loading/feedback, and restores state on success and error', async () => {
    let locked = false;
    const loadingHistory: boolean[] = [];
    let feedback: ExportFeedback | null = null;

    const callbacks = {
      isLocked: () => locked,
      setLoading: (next: boolean) => {
        locked = next;
        loadingHistory.push(next);
      },
      setFeedback: (next: ExportFeedback | null) => {
        feedback = next;
      },
    };

    // Start slow export + try concurrent duplicate click
    const p1 = runGuardedExportAction(
      callbacks,
      async () => {
        await delay(50);
        return 'Downloaded Class 10 (First Terminal) PDF summary.';
      },
      'Could not export class PDF',
      'classPdf'
    );
    assert.equal(locked, true);
    const dupRes = await runGuardedExportAction(
      callbacks,
      async () => 'Should not run',
      'Could not export class PDF',
      'classPdf'
    );
    assert.equal(dupRes, false);

    const ok1 = await p1;
    assert.equal(ok1, true);
    assert.equal(locked, false);
    assert.deepEqual(loadingHistory, [true, false]);
    assert.equal(feedback?.type, 'success');
    assert.ok(feedback?.message.includes('Downloaded Class 10'));

    // Failing export emits visible error and restores unlocked state
    const ok2 = await runGuardedExportAction(
      callbacks,
      async () => {
        throw new Error('No published class records found');
      },
      'Could not export class Excel sheet',
      'excel'
    );
    assert.equal(ok2, false);
    assert.equal(locked, false);
    assert.equal(feedback?.type, 'error');
    assert.equal(feedback?.action, 'excel');
    assert.ok(feedback?.message.includes('No published class records found'));
  });

  // =========================================================================
  // TESTS E: Report Card Designer & PDF Parity (Priority 5)
  // =========================================================================
  await test('Tests E', 'Async PDF embeds /logo.png + GState watermark opacity/position and degrades safely on broken URLs', async () => {
    const logoDataUrl = await loadTemplateImageAsDataUrl('/logo.png');
    assert.ok(logoDataUrl && logoDataUrl.startsWith('data:image/png;base64,'), 'Expected /logo.png data URI in Node');

    const missingDataUrl = await loadTemplateImageAsDataUrl('/non-existent-logo-xyz.png');
    assert.equal(missingDataUrl, null, 'Missing image must safely return null');

    const baseStudent = {
      studentName: 'Aarav Sharma',
      studentId: 'STU-10042',
      rollNo: '04',
      class: '10',
      section: 'A',
      examType: 'First Terminal Examination',
      academicYear: '2083',
      personalizedRemark: 'Excellent quantitative precision.',
      subjects: {
        Mathematics: { thMarks: 88, thFull: 100, hasTh: true, hasPr: false },
      },
    };

    const withWatermark = (
      await buildReportCardPdfAsync(baseStudent, {
        schoolLogoUrl: '/logo.png',
        headerLogoAlign: 'center',
        headerLogoSize: 80,
        watermark: { enabled: true, logoUrl: '/logo.png', opacity: 0.14, size: 360, positionX: 30, positionY: 70 },
      })
    ).output();

    assert.ok(withWatermark.includes('/Subtype /Image'), 'Expected embedded PNG image XObject in PDF');
    assert.ok(withWatermark.includes('/CA 0.14') || withWatermark.includes('/ca 0.14'), 'Expected GState watermark opacity 0.14 in PDF');

    const withoutWatermark = (
      await buildReportCardPdfAsync(baseStudent, {
        schoolLogoUrl: '/missing-logo.png',
        watermark: { enabled: false, logoUrl: '/logo.png' },
      })
    ).output();

    assert.equal(withoutWatermark.includes('/Subtype /Image'), false, 'Disabled watermark + missing header logo should omit image XObjects safely');
  });

  await test('Tests E', 'Typography font mapping, registrationNo conditional rendering, custom (x, y) elements & divider parity', () => {
    assert.equal(resolvePdfFontFamily('sans-serif'), 'helvetica');
    assert.equal(resolvePdfFontFamily('serif'), 'times');
    assert.equal(resolvePdfFontFamily('monospace'), 'courier');
    assert.ok(resolveTemplateFontCss('serif').includes('Georgia'));
    assert.ok(resolveTemplateFontCss('monospace').includes('monospace'));

    const withRegAndPositioned = buildReportCardPdf(
      {
        studentName: 'Prakash Adhikari',
        studentId: 'STU-901',
        registrationNo: 'REG-2083-9901',
        rollNo: '11',
        class: '9',
        section: 'B',
        examType: 'Second Terminal',
        subjects: { Science: { thMarks: 60, prMarks: 22, thFull: 75, prFull: 25, hasTh: true, hasPr: true } },
      },
      {
        typography: { primaryFont: 'serif', primaryColor: '#1a2b4c', borderColor: '#1a2b4c', pinkHeaderBg: '#f0a4c2' },
        layoutElements: [
          { id: 'el-header', type: 'header', visible: true },
          { id: 'el-exam-heading', type: 'exam_heading', visible: true },
          { id: 'el-student-info', type: 'student_info', visible: true },
          { id: 'el-subject-table', type: 'subject_table', visible: true },
          { id: 'el-summary-cards', type: 'summary_cards', visible: true },
          { id: 'el-lower-section', type: 'lower_section', visible: true },
          { id: 'el-footer-signatures', type: 'footer', visible: true },
          { id: 'el-custom-seal', type: 'text', content: 'CONTROLLER VERIFIED', x: 150, y: 255, fontSize: 11, fontWeight: 'bold', visible: true },
          { id: 'el-custom-token', type: 'field', fieldToken: 'ID:{studentId} REG:{registrationNo}', x: 25, y: 255, fontSize: 10, fontWeight: 'normal', visible: true },
          { id: 'el-custom-div', type: 'divider', color: '#1a2b4c', visible: true },
        ],
      }
    ).output();

    assert.ok(withRegAndPositioned.includes('Times-Roman') || withRegAndPositioned.includes('Times-Bold'), 'Expected serif -> Times font family in PDF');
    assert.ok(withRegAndPositioned.includes('Student ID:') && withRegAndPositioned.includes('STU-901'), 'Expected Student ID rendered in student info box');
    assert.ok(withRegAndPositioned.includes('REG-2083-9901'), 'Expected {registrationNo} token rendered when present');
    assert.ok(withRegAndPositioned.includes('CONTROLLER VERIFIED'), 'Expected positioned custom text element in PDF');
    assert.ok(withRegAndPositioned.includes('ID:STU-901 REG:REG-2083-9901'), 'Expected positioned dynamic field token in PDF');

    const withoutReg = buildReportCardPdf({
      studentName: 'No Reg Student',
      studentId: 'STU-902',
      rollNo: '12',
      class: '9',
      examType: 'Second Terminal',
      subjects: { Science: { thMarks: 60, prMarks: 22, thFull: 75, prFull: 25, hasTh: true, hasPr: true } },
    }).output();
    assert.equal(withoutReg.includes('Regd No:'), false, 'Missing registrationNo must NOT be fabricated in PDF');
  });

  await test('Tests E & P6', 'ResultTemplateDesigner, ReportCardTemplate & Result.tsx export UI parity checks', () => {
    const designerSrc = fs.readFileSync(path.resolve('src/components/admin/ResultTemplateDesigner.tsx'), 'utf8');
    const templateSrc = fs.readFileSync(path.resolve('src/components/admin/ReportCardTemplate.tsx'), 'utf8');
    const resultSrc = fs.readFileSync(path.resolve('src/pages/Result.tsx'), 'utf8');

    assert.ok(designerSrc.includes('resolveTemplateFontCss'), 'ResultTemplateDesigner Edit Canvas must apply primaryFont');
    assert.ok(designerSrc.includes('NEPAL_CDC_GRADING_SCALE'), 'ResultTemplateDesigner Edit Canvas must render canonical Nepal CDC grading scale');
    assert.ok(designerSrc.includes('Reset to Flow'), 'ResultTemplateDesigner Inspector must expose coordinate editing & flow reset');
    assert.ok(templateSrc.includes('positionedCustomElements'), 'ReportCardTemplate must render positioned custom elements');
    assert.ok(resultSrc.includes('runGuardedExportAction'), 'Result.tsx Class exports must use runGuardedExportAction');
    assert.ok(resultSrc.includes('Exporting Excel...') && resultSrc.includes('Exporting PDF...'), 'Result.tsx buttons must show loading text');
    assert.ok(resultSrc.includes('disabled={exportingExcel || exportingClassPdf}'), 'Result.tsx export buttons must disable during export');
  });

  console.log('\n---------------------------------------------------------------------');
  console.log(`TARGETED REGRESSION RESULTS: ${passed}/${passed + failed} PASSED, ${failed} FAILED`);
  console.log('---------------------------------------------------------------------');

  if (failed > 0) {
    process.exit(1);
  }
}

runSuite().catch((err) => {
  console.error('Fatal suite error:', err);
  process.exit(1);
});
