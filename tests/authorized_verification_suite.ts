/**
 * Shikshantar Academy — Authorized Implementation Full Automated Verification Suite
 * Covers Sections 6A through 6G (and checks 6H environment).
 *
 * STRICT SAFETY GUARANTEE:
 * - Zero writes to production Firestore or Auth.
 * - Zero emails sent to real users.
 * - HTTP security negative tests send only unauthenticated / malformed / blocked requests to local server.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  parseMarkCellInput,
  finalizeMarkCellValue,
  shouldAllowArrowCellJump
} from '../src/lib/markInputValidation.js';

import {
  calculateSubjectResult,
  validateMarkValue,
  computeMinPassMarks,
  isValidSchoolClass,
  ALLOWED_SCHOOL_CLASSES
} from '../src/lib/nepalGradingEngine.js';

import {
  evaluateSubjectEntryCanonical,
  evaluateStudentResultCanonical
} from '../src/lib/canonicalResultEvaluator.js';

import {
  aggregateFlatResultDocsByStudent,
  lookupAggregatedSubjectRecord,
  generateTestExamInstanceId,
  buildStandaloneExamId,
  getDirtySubjectsForSave
} from '../src/lib/standaloneMarksHelper.js';

import {
  canPublishClassResult,
  validatePrePublication,
  computeSubjectWorkflowStatus
} from '../src/lib/resultPreparationEngine.js';

import { generateClassResultMatrix } from '../src/lib/classResultMatrixEngine.js';

import {
  suggestStudentRemark,
  resolveStudentRemark,
  PERFORMANCE_REMARK_PRESETS
} from '../src/lib/studentRemarksEngine.js';

import { buildReportCardPdf } from '../src/lib/reportCardPdfGenerator.js';

import { resolveResultNotificationRecipientEmail } from '../api/_lib/auth.js';

interface TestResult {
  section: string;
  name: string;
  passed: boolean;
  error?: string;
}

const results: TestResult[] = [];

async function test(section: string, name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ section, name, passed: true });
  } catch (err: any) {
    results.push({ section, name, passed: false, error: err?.message || String(err) });
  }
}

async function runSuite() {
  // =========================================================================
  // SECTION 6A: MARKS INPUT & CRITICAL ZERO-INPUT REGRESSION TESTS
  // =========================================================================
  await test('6A', 'Zero ("0") is accepted as a valid numeric mark', () => {
    const r = parseMarkCellInput('0', 75, false);
    assert.equal(r.accept, true);
    assert.equal(r.displayValue, '0');
    assert.equal(r.isAbsent, false);
    assert.equal(r.error, null);
  });

  await test('6A', 'Backspace on "0" produces empty string "" and never traps zero', () => {
    const afterBackspace = parseMarkCellInput('', 75, false);
    assert.equal(afterBackspace.accept, true);
    assert.equal(afterBackspace.displayValue, '');
    assert.equal(afterBackspace.isAbsent, false);
    assert.equal(finalizeMarkCellValue('', 75), '');
  });

  await test('6A', 'Replacing "0" by typing "5" cleanly yields "5" (not "05")', () => {
    const r = parseMarkCellInput('05', 75, false);
    assert.equal(r.accept, true);
    assert.equal(r.displayValue, '5');
  });

  await test('6A', 'Changing positive mark "50" -> "" -> "0" saves valid numeric zero', () => {
    assert.equal(parseMarkCellInput('', 75, false).displayValue, '');
    const zeroed = parseMarkCellInput('0', 75, false);
    assert.equal(zeroed.accept, true);
    assert.equal(zeroed.displayValue, '0');
    assert.equal(finalizeMarkCellValue('0', 75), '0');
    assert.equal(validateMarkValue(0, 75, false).valid, true);
  });

  await test('6A', 'Decimal typing progression ("26." -> "26.25" and "." -> "0." -> "0.5") works', () => {
    assert.equal(parseMarkCellInput('26.', 75, false).displayValue, '26.');
    assert.equal(parseMarkCellInput('26.25', 75, false).displayValue, '26.25');
    assert.equal(parseMarkCellInput('.', 25, false).displayValue, '0.');
    assert.equal(parseMarkCellInput('0.5', 25, false).displayValue, '0.5');
    assert.equal(finalizeMarkCellValue('26.', 75), '26');
    assert.equal(finalizeMarkCellValue('0.', 75), '0');
  });

  await test('6A', 'Negative marks are strictly rejected', () => {
    const r1 = parseMarkCellInput('-1', 75, false);
    assert.equal(r1.accept, false);
    assert.ok(r1.error && r1.error.toLowerCase().includes('negative'));
    assert.equal(parseMarkCellInput('-0.5', 25, false).accept, false);
    assert.equal(validateMarkValue(-1, 75, false).valid, false);
  });

  await test('6A', 'Marks strictly above full marks are rejected', () => {
    assert.equal(parseMarkCellInput('75.01', 75, false).accept, false);
    assert.equal(parseMarkCellInput('26', 25, false).accept, false);
    assert.equal(validateMarkValue(75.5, 75, false).valid, false);
  });

  await test('6A', 'Non-numeric junk and double decimal points are rejected', () => {
    assert.equal(parseMarkCellInput('xyz', 75, false).accept, false);
    assert.equal(parseMarkCellInput('12.3.4', 75, false).accept, false);
    assert.equal(parseMarkCellInput('..', 75, false).accept, false);
  });

  await test('6A', 'AB typing ("A" -> "AB") and Backspace clearing AB ("AB" -> "A" -> "") works cleanly', () => {
    const stepA = parseMarkCellInput('a', 75, false);
    assert.equal(stepA.accept, true);
    assert.equal(stepA.displayValue, 'A');
    assert.equal(stepA.isAbsent, false);

    const stepAB = parseMarkCellInput('ab', 75, false);
    assert.equal(stepAB.accept, true);
    assert.equal(stepAB.isAbsent, true);

    const backspaceAB = parseMarkCellInput('A', 75, true);
    assert.equal(backspaceAB.accept, true);
    assert.equal(backspaceAB.isAbsent, false);
    assert.equal(backspaceAB.displayValue, '');

    assert.equal(finalizeMarkCellValue('A', 75), '');
  });

  await test('6A', 'Typing a digit directly over AB replaces AB with numeric value', () => {
    const typed = parseMarkCellInput('AB7', 75, true);
    assert.equal(typed.accept, true);
    assert.equal(typed.isAbsent, false);
    assert.equal(typed.displayValue, '7');
  });

  await test('6A', 'ArrowLeft/ArrowRight does not hijack cursor inside multi-character mark value', () => {
    assert.equal(shouldAllowArrowCellJump('ArrowLeft', 1, 1, 2), false);
    assert.equal(shouldAllowArrowCellJump('ArrowRight', 1, 1, 2), false);
    assert.equal(shouldAllowArrowCellJump('ArrowLeft', 0, 2, 2), false);
    assert.equal(shouldAllowArrowCellJump('ArrowLeft', 0, 0, 2), true);
    assert.equal(shouldAllowArrowCellJump('ArrowRight', 2, 2, 2), true);
  });

  // =========================================================================
  // SECTION 6B: NEPAL CDC 35% GRADING POLICY & SCHOOL CLASS ALLOWLIST
  // =========================================================================
  await test('6B', 'Exact 35% pass threshold helper computes 26.25/75 and 8.75/25 (never 40%/45%/Math.ceil)', () => {
    assert.equal(computeMinPassMarks(75), 26.25);
    assert.equal(computeMinPassMarks(25), 8.75);
    assert.equal(computeMinPassMarks(100), 35);
    assert.equal(computeMinPassMarks(50), 17.5);
  });

  await test('6B', 'Exact 35% boundary (26.25/75 TH + 8.75/25 PR) PASSES with D (GP 1.6)', () => {
    const res = calculateSubjectResult(
      'Math',
      'Mathematics',
      { theoryMarks: 26.25, practicalMarks: 8.75, isAbsentTheory: false, isAbsentPractical: false },
      { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 }
    );
    assert.equal(res.isNg, false);
    assert.equal(res.subjectGrade, 'D');
    assert.equal(res.subjectGradePoint, 1.6);
  });

  await test('6B', 'Below 35% Theory (26.24/75) + Full Practical (25/25) MUST be NG despite 51.24% combined', () => {
    const res = calculateSubjectResult(
      'Math',
      'Mathematics',
      { theoryMarks: 26.24, practicalMarks: 25, isAbsentTheory: false, isAbsentPractical: false },
      { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 }
    );
    assert.equal(res.isNg, true);
    assert.equal(res.subjectGrade, 'NG');
  });

  await test('6B', 'Full Theory (75/75) + Below 35% Practical (8.74/25) MUST be NG despite 83.74% combined', () => {
    const res = calculateSubjectResult(
      'Science',
      'Science',
      { theoryMarks: 75, practicalMarks: 8.74, isAbsentTheory: false, isAbsentPractical: false },
      { hasTh: true, hasPr: true, thFullMarks: 75, prFullMarks: 25, thPassMarks: 26.25, prPassMarks: 8.75 }
    );
    assert.equal(res.isNg, true);
    assert.equal(res.subjectGrade, 'NG');
  });

  await test('6B', 'Zero (0) mark is evaluated as numeric 0 -> NG (distinct from AB and Missing)', () => {
    const evalSub = evaluateSubjectEntryCanonical('English', {
      thMarks: 0,
      prMarks: 20,
      thFull: 75,
      prFull: 25,
      hasTh: true,
      hasPr: true
    });
    assert.equal(evalSub.isMissing, false);
    assert.equal(evalSub.isAbsent, false);
    assert.equal(evalSub.isNg, true);
    assert.equal(evalSub.thMarks, 0);
    assert.equal(evalSub.totalObtained, 20);
    assert.equal(evalSub.finalGrade, 'NG');
  });

  await test('6B', 'AB (Absent) mark is NG and remains distinct from numeric 0 and Missing', () => {
    const evalSub = evaluateSubjectEntryCanonical('Nepali', {
      thMarks: 'AB',
      prMarks: 'AB',
      thFull: 75,
      prFull: 25,
      hasTh: true,
      hasPr: true
    });
    assert.equal(evalSub.isMissing, false);
    assert.equal(evalSub.isAbsent, true);
    assert.equal(evalSub.isNg, true);
    assert.equal(evalSub.displayObtained, 'AB');
    assert.equal(evalSub.finalGrade, 'NG');
  });

  await test('6B', 'Missing mark (null) produces INCOMPLETE and is distinct from 0 and AB', () => {
    const evalSub = evaluateSubjectEntryCanonical('Social', {
      thMarks: null,
      prMarks: 20,
      thFull: 75,
      prFull: 25,
      hasTh: true,
      hasPr: true
    });
    assert.equal(evalSub.isMissing, true);
    assert.equal(evalSub.isAbsent, false);
    assert.equal(evalSub.displayObtained, '-');
  });

  await test('6B', 'Practical Not Applicable (hasPr=false) passes cleanly at 35/100 TH', () => {
    const evalSub = evaluateSubjectEntryCanonical('OptMath', {
      thMarks: 35,
      prMarks: null,
      thFull: 100,
      prFull: 0,
      hasTh: true,
      hasPr: false
    });
    assert.equal(evalSub.isMissing, false);
    assert.equal(evalSub.isNg, false);
    assert.equal(evalSub.finalGrade, 'D');
  });

  await test('6B', 'Strict NG Aggregate: 1 NG subject with 80%+ combined MUST yield NG, null GPA ("-"), null % ("-"), and list failed subject', () => {
    const evaluated = evaluateStudentResultCanonical({
      studentName: 'Test Student',
      class: '10',
      subjects: {
        English: { thMarks: 72, prMarks: 24, thFull: 75, prFull: 25, hasTh: true, hasPr: true },
        Nepali: { thMarks: 70, prMarks: 24, thFull: 75, prFull: 25, hasTh: true, hasPr: true },
        Science: { thMarks: 71, prMarks: 25, thFull: 75, prFull: 25, hasTh: true, hasPr: true },
        Social: { thMarks: 68, prMarks: 23, thFull: 75, prFull: 25, hasTh: true, hasPr: true },
        Mathematics: { thMarks: 25, prMarks: 24, thFull: 75, prFull: 25, hasTh: true, hasPr: true }
      }
    });
    assert.equal(evaluated.overallStatus, 'NG');
    assert.equal(evaluated.isNg, true);
    assert.equal(evaluated.isPassed, false);
    assert.equal(evaluated.overallGrade, 'NG');
    assert.equal(evaluated.overallGpa, null);
    assert.equal(evaluated.gpaDisplay, '-');
    assert.equal(evaluated.overallPercentage, null);
    assert.equal(evaluated.percentageDisplay, '-');
    assert.deepEqual(evaluated.failedSubjects, ['Mathematics']);
  });

  await test('6B', 'All subjects passed yields valid canonical GPA, percentage, and empty failedSubjects', () => {
    const evaluated = evaluateStudentResultCanonical({
      studentName: 'Passed Student',
      class: '8',
      subjects: {
        English: { thMarks: 65, prMarks: 22, thFull: 75, prFull: 25, hasTh: true, hasPr: true },
        Mathematics: { thMarks: 60, prMarks: 20, thFull: 75, prFull: 25, hasTh: true, hasPr: true }
      }
    });
    assert.equal(evaluated.overallStatus, 'PASSED');
    assert.equal(evaluated.isPassed, true);
    assert.equal(evaluated.isNg, false);
    assert.ok(evaluated.overallGpa !== null && evaluated.overallGpa > 0);
    assert.equal(evaluated.overallPercentage, 83.5);
    assert.equal(evaluated.percentageDisplay, '83.50%');
    assert.deepEqual(evaluated.failedSubjects, []);
  });

  await test('6B', 'School class allowlist strictly permits PG through Grade 10 and rejects Grades 11/12', () => {
    assert.equal(ALLOWED_SCHOOL_CLASSES.length, 14);
    for (const cls of ['PG', 'Nursery', 'LKG', 'UKG', '1', '5', '10', 'Class 10']) {
      assert.equal(isValidSchoolClass(cls), true, `Expected ${cls} to be valid`);
    }
    for (const invalid of ['11', '12', 'Grade 11', 'Class 12', 'Bachelor']) {
      assert.equal(isValidSchoolClass(invalid), false, `Expected ${invalid} to be rejected`);
    }
  });

  // =========================================================================
  // SECTION 6C: STANDALONE MARKS PERSISTENCE, UNIQUE TEST IDS & AUTOSAVE
  // =========================================================================
  await test('6C', 'DEF-01: Flat per-subject result docs aggregate cleanly per student preserving 0, AB, and decimals across refresh', () => {
    const flatDocs = [
      { studentUid: 'u1', studentId: 'SA-01', subject: 'Mathematics', thMarks: 0, prMarks: 15, thFull: 75, prFull: 25 },
      { studentUid: 'u1', studentId: 'SA-01', subject: 'English', thMarks: 'AB', prMarks: 22.5, thFull: 75, prFull: 25 },
      { studentUid: 'u2', studentId: 'SA-02', subject: 'Mathematics', thMarks: 26.25, prMarks: 8.75, thFull: 75, prFull: 25 }
    ];
    const agg = aggregateFlatResultDocsByStudent(flatDocs);
    const u1Math = lookupAggregatedSubjectRecord(agg['u1'], 'Mathematics');
    const u1Eng = lookupAggregatedSubjectRecord(agg['u1'], 'English');
    const u2Math = lookupAggregatedSubjectRecord(agg['u2'], 'Mathematics');

    assert.equal(u1Math?.thMarks, 0);
    assert.equal(u1Math?.prMarks, 15);
    assert.equal(u1Eng?.thMarks, 'AB');
    assert.equal(u1Eng?.prMarks, 22.5);
    assert.equal(u2Math?.thMarks, 26.25);
    assert.equal(u2Math?.prMarks, 8.75);
  });

  await test('6C', 'DEF-02: Creating two same-name Test exams produces distinct examInstanceIds preventing overwrite', () => {
    const id1 = generateTestExamInstanceId();
    const id2 = generateTestExamInstanceId();
    assert.notEqual(id1, id2);

    const examId1 = buildStandaloneExamId({
      examCategory: 'Test',
      examType: 'Unit Test',
      selectedClass: '5',
      academicYear: '2083',
      selectedSection: 'A',
      testExamInstanceId: id1
    });
    const examId2 = buildStandaloneExamId({
      examCategory: 'Test',
      examType: 'Unit Test',
      selectedClass: '5',
      academicYear: '2083',
      selectedSection: 'A',
      testExamInstanceId: id2
    });
    assert.notEqual(examId1, examId2);
  });

  await test('6C', 'DEF-03: Dirty subject autosave selector returns only modified subjects without touching clean ones', () => {
    const dirty = getDirtySubjectsForSave(
      [
        {
          studentUid: 'u1',
          subjectMarksTH: { English: '50', Mathematics: '60', Science: '70' },
          subjectMarksPR: { English: '20', Mathematics: '22', Science: '20' },
          subjectAbsentsTH: {},
          subjectAbsentsPR: {}
        }
      ],
      {
        u1_English: { th: '50', pr: '20', absTh: false, absPr: false },
        u1_Mathematics: { th: '55', pr: '22', absTh: false, absPr: false },
        u1_Science: { th: '70', pr: '20', absTh: false, absPr: false }
      },
      ['English', 'Mathematics', 'Science']
    );
    assert.deepEqual(dirty, ['Mathematics']);
  });

  // =========================================================================
  // SECTION 6D: CONNECTED WORKFLOW LIFECYCLE, COMPLETENESS GATE & RBAC
  // =========================================================================
  await test('6D', 'Only Admin is permitted to publish class results (Teacher/Student rejected)', () => {
    assert.equal(canPublishClassResult('admin'), true);
    assert.equal(canPublishClassResult('teacher'), false);
    assert.equal(canPublishClassResult('student'), false);
  });

  await test('6D', 'Pre-publication validation blocks publish when any student has missing marks', () => {
    const report = validatePrePublication({
      userRole: 'admin',
      targetClass: '10',
      examType: 'First Terminal Examination',
      academicYear: '2083',
      targetSection: 'A',
      subjects: ['Mathematics'],
      subjectConfigs: {
        Mathematics: { hasTh: true, thFullMarks: 75, thPassMarks: 26.25, hasPr: true, prFullMarks: 25, prPassMarks: 8.75 }
      },
      students: [
        {
          studentUid: 's1',
          studentId: 'SA-1',
          studentName: 'Aarav',
          rollNo: '1',
          class: '10',
          section: 'A',
          academicYear: '2083',
          subjectMarksTH: { Mathematics: '' },
          subjectMarksPR: { Mathematics: '20' },
          subjectAbsentsTH: {},
          subjectAbsentsPR: {}
        }
      ],
      examPublished: false
    });
    assert.equal(report.valid, false);
    assert.ok(report.errors.length > 0);
  });

  await test('6D', 'Connected Class Result Matrix preserves ZERO vs ABSENT vs MISSING vs N/A and Strict NG', () => {
    const matrix = generateClassResultMatrix({
      enrolledStudents: [
        { studentUid: 's1', studentId: 'SA-1', studentName: 'Zero Student', rollNo: '1' },
        { studentUid: 's2', studentId: 'SA-2', studentName: 'Absent Student', rollNo: '2' },
        { studentUid: 's3', studentId: 'SA-3', studentName: 'Missing Student', rollNo: '3' }
      ],
      configuredSubjects: ['Mathematics'],
      subjectConfigs: {
        Mathematics: { hasTh: true, thFullMarks: 75, thPassMarks: 26.25, hasPr: false, prFullMarks: 0, prPassMarks: 0 }
      },
      savedMarks: [
        { studentUid: 's1', subject: 'Mathematics', thMarks: 0, prMarks: null },
        { studentUid: 's2', subject: 'Mathematics', thMarks: 'AB', prMarks: null }
      ],
      context: { class: '9', examType: 'First Terminal Examination', academicYear: '2083', isPublished: false }
    });
    const rowZero = matrix.students.find((s) => s.studentUid === 's1')!;
    const rowAbs = matrix.students.find((s) => s.studentUid === 's2')!;
    const rowMiss = matrix.students.find((s) => s.studentUid === 's3')!;

    assert.equal(rowZero.cells['Mathematics'].thStatus, 'ZERO');
    assert.equal(rowZero.cells['Mathematics'].prStatus, 'NOT_APPLICABLE');
    assert.equal(rowZero.overallStatus, 'NG');

    assert.equal(rowAbs.cells['Mathematics'].thStatus, 'ABSENT');
    assert.equal(rowAbs.overallStatus, 'NG');

    assert.equal(rowMiss.cells['Mathematics'].thStatus, 'MISSING');
    assert.equal(rowMiss.isComplete, false);
  });

  await test('6D', 'Subject workflow status resolves DRAFT -> SUBMITTED -> CORRECTION_REQUESTED -> APPROVED accurately', () => {
    const baseStudent = [
      {
        studentUid: 's1',
        studentId: 'SA-1',
        studentName: 'Student 1',
        rollNo: '1',
        class: '10',
        section: 'A',
        academicYear: '2083',
        subjectMarksTH: { Math: '50' },
        subjectMarksPR: { Math: '20' },
        subjectAbsentsTH: {},
        subjectAbsentsPR: {}
      }
    ];
    const baseCfg = {
      Math: { hasTh: true, thFullMarks: 75, thPassMarks: 26.25, hasPr: true, prFullMarks: 25, prPassMarks: 8.75 }
    };

    const incompleteStudent = [
      {
        ...baseStudent[0],
        subjectMarksTH: { Math: '' },
        subjectMarksPR: { Math: '' }
      }
    ];

    assert.equal(
      computeSubjectWorkflowStatus({ subject: 'Math', students: incompleteStudent, subjectConfigs: baseCfg, examDocData: { subjectStatus: {} } }).status,
      'NOT_STARTED'
    );
    assert.equal(
      computeSubjectWorkflowStatus({ subject: 'Math', students: baseStudent, subjectConfigs: baseCfg, examDocData: { subjectStatus: {} } }).status,
      'MARKS_COMPLETE'
    );
    assert.equal(
      computeSubjectWorkflowStatus({ subject: 'Math', students: baseStudent, subjectConfigs: baseCfg, examDocData: { subjectStatus: { Math: { status: 'SUBMITTED' } } } }).status,
      'SUBMITTED'
    );
    assert.equal(
      computeSubjectWorkflowStatus({ subject: 'Math', students: baseStudent, subjectConfigs: baseCfg, examDocData: { subjectStatus: { Math: { status: 'CORRECTION_REQUESTED' } } } }).status,
      'CORRECTION_REQUESTED'
    );
    assert.equal(
      computeSubjectWorkflowStatus({ subject: 'Math', students: baseStudent, subjectConfigs: baseCfg, examDocData: { subjectStatus: { Math: { status: 'RESUBMITTED' } } } }).status,
      'SUBMITTED'
    );
    assert.equal(
      computeSubjectWorkflowStatus({ subject: 'Math', students: baseStudent, subjectConfigs: baseCfg, examDocData: { subjectStatus: { Math: { status: 'APPROVED' } } } }).status,
      'APPROVED'
    );
  });

  // =========================================================================
  // SECTION 6F: PERSONALIZED REMARKS & VECTOR PDF BYTE INSPECTION
  // =========================================================================
  await test('6F', 'Performance remark suggestions match Excellent/Good/Average/Weak tiers accurately', () => {
    assert.equal(PERFORMANCE_REMARK_PRESETS.length, 4);
    assert.equal(
      suggestStudentRemark({ isComplete: true, evaluatedSubjectCount: 5, overallStatus: 'PASSED', aggregatePercentage: 88, aggregateGpa: 3.6 }),
      'Keep it up! Continue your excellent work.'
    );
    assert.equal(
      suggestStudentRemark({ isComplete: true, evaluatedSubjectCount: 5, overallStatus: 'PASSED', aggregatePercentage: 68, aggregateGpa: 2.9 }),
      'Very good effort. Keep improving.'
    );
    assert.equal(
      suggestStudentRemark({ isComplete: true, evaluatedSubjectCount: 5, overallStatus: 'PASSED', aggregatePercentage: 50, aggregateGpa: 2.2 }),
      'Need more practice to improve your performance.'
    );
    assert.equal(
      suggestStudentRemark({ isComplete: true, evaluatedSubjectCount: 5, overallStatus: 'NG', aggregatePercentage: null, aggregateGpa: null }),
      'Work harder and focus more on your studies.'
    );
  });

  await test('6F', 'Remarks engine NEVER fabricates remarks when marks are incomplete or missing', () => {
    assert.equal(
      suggestStudentRemark({ isComplete: false, evaluatedSubjectCount: 0, overallStatus: 'INCOMPLETE', aggregatePercentage: null, aggregateGpa: null }),
      ''
    );
    assert.equal(
      resolveStudentRemark('', { isComplete: false, evaluatedSubjectCount: 3, overallStatus: 'INCOMPLETE', aggregatePercentage: null, aggregateGpa: null }),
      ''
    );
  });

  await test('6F', 'Teacher/Admin customized remark takes priority and is preserved in published snapshot', () => {
    const custom = 'Strong improvement in Science practicals this term.';
    const resolved = resolveStudentRemark(custom, {
      isComplete: true,
      evaluatedSubjectCount: 5,
      overallStatus: 'PASSED',
      aggregatePercentage: 72,
      aggregateGpa: 3.2
    });
    assert.equal(resolved, custom);
  });

  await test('6F', 'Generated PDF renders personalized remark using explicit Helvetica-Bold font in PDF stream', () => {
    const customRemark = 'Keep it up! Continue your excellent work.';
    const pdf = buildReportCardPdf({
      studentName: 'Sita Sharma',
      studentId: 'SA-2083-001',
      rollNo: '1',
      class: '10',
      section: 'A',
      examType: 'First Terminal Examination',
      academicYear: '2083',
      personalizedRemark: customRemark,
      subjects: {
        English: { thMarks: 70, prMarks: 23, thFull: 75, prFull: 25, hasTh: true, hasPr: true },
        Mathematics: { thMarks: 68, prMarks: 24, thFull: 75, prFull: 25, hasTh: true, hasPr: true }
      }
    });
    const rawPdf = pdf.output();
    assert.ok(rawPdf.includes('/BaseFont /Helvetica-Bold'), 'Expected Helvetica-Bold font in PDF');
    assert.ok(rawPdf.includes(customRemark), 'Expected personalized remark text in generated PDF');
    const boldObjMatch = rawPdf.match(/(\d+)\s+0\s+obj[\s\S]*?\/Name\s+\/(F\d+)[\s\S]*?\/BaseFont\s+\/Helvetica-Bold/);
    const altObjMatch = rawPdf.match(/(\d+)\s+0\s+obj[\s\S]*?\/BaseFont\s+\/Helvetica-Bold/);
    assert.ok(boldObjMatch || altObjMatch, 'Expected Helvetica-Bold font object in PDF');
    const boldAlias = boldObjMatch
      ? boldObjMatch[2]
      : (rawPdf.match(new RegExp(`/(F\\d+)\\s+${altObjMatch![1]}\\s+0\\s+R`))?.[1] || 'F2');
    const remarkIdx = rawPdf.indexOf(customRemark);
    const streamWindowBeforeRemark = rawPdf.slice(Math.max(0, remarkIdx - 260), remarkIdx);
    assert.ok(
      streamWindowBeforeRemark.includes(`/${boldAlias} `),
      `Expected bold font switch /${boldAlias} before remark text in PDF content stream`
    );
    assert.equal(rawPdf.includes('HISTORICAL RANK'), false);
  });

  await test('6F', 'Generated NG PDF hides overall percentage, displays GPA "-", and lists failed subjects clearly', () => {
    const pdf = buildReportCardPdf({
      studentName: 'Bikash Yadav',
      studentId: 'SA-2083-002',
      rollNo: '2',
      class: '10',
      section: 'A',
      examType: 'First Terminal Examination',
      academicYear: '2083',
      subjects: {
        English: { thMarks: 70, prMarks: 24, thFull: 75, prFull: 25, hasTh: true, hasPr: true },
        Mathematics: { thMarks: 20, prMarks: 24, thFull: 75, prFull: 25, hasTh: true, hasPr: true }
      }
    });
    const rawPdf = pdf.output();
    assert.ok(rawPdf.includes('NG / FAIL'), 'Expected NG / FAIL status in PDF');
    assert.ok(
      rawPdf.includes('NG \\(Non-Graded\\) - Failed Subjects: Mathematics') ||
      rawPdf.includes('NG (Non-Graded) - Failed Subjects: Mathematics'),
      'Expected failed subject listed in PDF'
    );
    assert.ok(rawPdf.includes('(GPA \\(CDC\\))') || rawPdf.includes('GPA (CDC)'), 'Expected GPA card in PDF');
    assert.ok(rawPdf.includes('(-) Tj'), 'Expected "-" value for GPA and Percentage on NG PDF');
    assert.equal(rawPdf.includes('69.00%'), false, 'NG PDF must NOT display combined percentage');
  });

  await test('6F', 'Generated historical PDF preserves immutable templateSnapshot & authorized historical rank (> 0)', () => {
    const pdf = buildReportCardPdf(
      {
        studentName: 'Historical Student',
        studentId: 'SA-2080-007',
        rollNo: '7',
        class: '9',
        examType: 'Annual Examination',
        academicYear: '2080',
        rank: 2,
        rankAuthorized: true,
        personalizedRemark: 'Archived historical remark.',
        templateSnapshot: {
          schoolName: 'SHIKSHANTAR ARCHIVE SNAPSHOT',
          schoolAddress: 'Historical Snapshot Address'
        },
        subjects: {
          Science: { thMarks: 65, prMarks: 22, thFull: 75, prFull: 25, hasTh: true, hasPr: true }
        }
      },
      { schoolName: 'NEW ACTIVE TEMPLATE NAME' }
    );
    const rawPdf = pdf.output();
    assert.ok(rawPdf.includes('SHIKSHANTAR ARCHIVE SNAPSHOT'), 'Expected historical template snapshot school name');
    assert.equal(rawPdf.includes('NEW ACTIVE TEMPLATE NAME'), false, 'Active template must not overwrite historical snapshot');
    assert.ok(rawPdf.includes('HISTORICAL RANK') && rawPdf.includes('#2'), 'Expected authorized historical rank in PDF');
    assert.ok(rawPdf.includes('Archived historical remark.'), 'Expected immutable historical remark in PDF');
  });

  await test('6F', 'Vector PDF honors layoutElements visibility toggles & resolves custom text/field tokens', () => {
    const pdf = buildReportCardPdf(
      {
        studentName: 'Kabir Thapa',
        studentId: 'SA-2083-010',
        rollNo: '10',
        class: '8',
        section: 'B',
        examType: 'Second Terminal Examination',
        academicYear: '2083',
        personalizedRemark: 'Keep it up! Continue your excellent work.',
        subjects: {
          English: { thMarks: 65, prMarks: 22, thFull: 75, prFull: 25, hasTh: true, hasPr: true }
        }
      },
      {
        schoolName: 'SHIKSHANTAR DESIGNER SYNC',
        layoutElements: [
          { id: 'el-footer-signatures', visible: false },
          { id: 'custom-note-1', type: 'text', label: 'Notice', content: 'CUSTOM VERIFIED NOTICE', visible: true, x: 50, y: 120 },
          { id: 'custom-field-1', type: 'field', label: 'Student ID', fieldToken: 'ID: {studentId}', visible: true, x: 50, y: 130 }
        ]
      }
    );
    const rawPdf = pdf.output();
    assert.ok(rawPdf.includes('SHIKSHANTAR DESIGNER SYNC'));
    assert.equal(rawPdf.includes('CLASS TEACHER'), false, 'Hidden footer signature block must not render');
    assert.ok(rawPdf.includes('CUSTOM VERIFIED NOTICE'), 'Custom text element should render in PDF');
    assert.ok(rawPdf.includes('ID: SA-2083-010'), 'Custom field token should resolve in PDF');
  });

  await test('6F', 'Admin Individual Result, Student Portal & Template Designer use canonical vector PDF & live ReportCardTemplate preview', () => {
    const indSrc = fs.readFileSync(path.resolve('src/components/admin/IndividualStudentResultTab.tsx'), 'utf8');
    const resSrc = fs.readFileSync(path.resolve('src/pages/Result.tsx'), 'utf8');
    const desSrc = fs.readFileSync(path.resolve('src/components/admin/ResultTemplateDesigner.tsx'), 'utf8');
    assert.ok(indSrc.includes('buildReportCardPdf'), 'IndividualStudentResultTab must use canonical buildReportCardPdf');
    assert.equal(indSrc.includes('toCanvas'), false, 'IndividualStudentResultTab must not rasterize PDF via toCanvas');
    assert.ok(resSrc.includes('buildReportCardPdf'), 'Student Result portal must use canonical buildReportCardPdf');
    assert.equal(resSrc.includes('toCanvas'), false, 'Student Result portal must not rasterize PDF via toCanvas');
    assert.ok(desSrc.includes('<ReportCardTemplate'), 'ResultTemplateDesigner Live Preview Mode must render ReportCardTemplate');
  });

  // =========================================================================
  // SECTION 6G: NOTIFICATIONS — GUARDIAN-ONLY, NO STUDENT FALLBACK, IDEMPOTENCY
  // =========================================================================
  await test('6G', 'Guardian email is selected when present (never student login email)', () => {
    const r = resolveResultNotificationRecipientEmail({
      guardianEmail: 'parent.real@gmail.com',
      email: 'student.login@gmail.com',
      studentEmail: 'student.other@gmail.com'
    });
    assert.equal(r.email, 'parent.real@gmail.com');
    assert.equal(r.source, 'guardian');
  });

  await test('6G', 'Missing guardian email returns empty string — NEVER falls back to student login email', () => {
    const r = resolveResultNotificationRecipientEmail({
      email: 'student.login@gmail.com',
      registeredEmail: 'student.reg@gmail.com',
      studentEmail: 'student.alt@gmail.com'
    });
    assert.equal(r.email, '');
    assert.equal(r.source, '');
  });

  await test('6G', 'Synthetic @shikshantar.edu.np address is blocked from guardian email dispatch', () => {
    const r = resolveResultNotificationRecipientEmail({
      guardianEmail: 'sa2083001@shikshantar.edu.np'
    });
    assert.equal(r.email, '');
    assert.equal(r.source, '');
  });

  await test('6G', 'Alternative parent/father/mother guardian email fields are supported cleanly', () => {
    assert.equal(resolveResultNotificationRecipientEmail({ parentEmail: 'mom.guardian@gmail.com' }).email, 'mom.guardian@gmail.com');
    assert.equal(resolveResultNotificationRecipientEmail({ fatherEmail: 'dad.guardian@gmail.com' }).email, 'dad.guardian@gmail.com');
    assert.equal(resolveResultNotificationRecipientEmail({ motherEmail: 'mother.guardian@gmail.com' }).email, 'mother.guardian@gmail.com');
  });

  await test('6G', 'Server publication email pipeline enforces atomic lock & zero direct duplicate client fetch', () => {
    const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
    const prepSrc = fs.readFileSync(path.resolve('src/components/admin/ResultPreparationTab.tsx'), 'utf8');
    assert.ok(serverSrc.includes('dispatchRef.create(claimPayload)'), 'Expected atomic dispatchRef.create in server.ts');
    assert.ok(serverSrc.includes('uidDispatchRef.create(claimPayload)'), 'Expected atomic uidDispatchRef.create in server.ts outbox');
    assert.ok(serverSrc.includes('SKIPPED_NO_RECIPIENT_EMAIL'), 'Expected safe missing-guardian-email skip status in server.ts');
    assert.equal(
      prepSrc.includes('/api/results/send-publication-emails'),
      false,
      'ResultPreparationTab must not fire competing direct send-publication-emails call alongside outbox'
    );
  });

  await test('6G', 'Zero client writeBatch/deleteDoc mutations remain in ViewManageTab.tsx', () => {
    const vmSrc = fs.readFileSync(path.resolve('src/components/admin/ViewManageTab.tsx'), 'utf8');
    assert.equal(/\bwriteBatch\s*\(/.test(vmSrc), false, 'ViewManageTab must not call client writeBatch()');
    assert.equal(/\bdeleteDoc\s*\(/.test(vmSrc), false, 'ViewManageTab must not call client deleteDoc()');
    assert.equal(/from ['"]firebase\/firestore['"]/.test(vmSrc), false, 'ViewManageTab must not import client Firestore write SDK');
    assert.ok(vmSrc.includes('/api/results/unpublish'), 'ViewManageTab must route unpublish via server API');
    assert.ok(vmSrc.includes('/api/results/delete-draft'), 'ViewManageTab must route draft delete via server API');
  });

  // =========================================================================
  // SECTION 6E: LIVE HTTP SECURITY NEGATIVE TESTS (LOCALHOST:3000 ONLY)
  // =========================================================================
  let serverReachable = false;
  try {
    const ping = await fetch('http://127.0.0.1:3000/api/health');
    serverReachable = ping.status < 500;
  } catch {
    serverReachable = false;
  }

  if (serverReachable) {
    await test('6E', 'DEF-11: Anonymous POST /api/public/dispatch-email with arbitrary external recipient returns 403', async () => {
      const res = await fetch('http://127.0.0.1:3000/api/public/dispatch-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          toEmail: 'external-victim@gmail.com',
          templateParams: {
            type: 'CONTACT',
            subject: 'Relay Probe',
            message: 'Unauthorized relay probe'
          }
        })
      });
      assert.equal(res.status, 403, `Expected 403 blocking arbitrary recipient, got ${res.status}`);
    });

    await test('6E', 'DEF-11: CRLF header injection in POST /api/public/dispatch-email is rejected with 400/403', async () => {
      const res = await fetch('http://127.0.0.1:3000/api/public/dispatch-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          templateParams: {
            type: 'CONTACT',
            subject: 'Hello\r\nBcc: attacker@gmail.com',
            message: 'Header injection test'
          }
        })
      });
      assert.ok(res.status === 400 || res.status === 403, `Expected 400/403 rejecting header injection, got ${res.status}`);
    });

    await test('6E', 'Unauthenticated POST /api/results/save-marks is rejected with 401', async () => {
      const res = await fetch('http://127.0.0.1:3000/api/results/save-marks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ examId: 'probe_exam', subject: 'Math', students: [] })
      });
      assert.equal(res.status, 401);
    });

    await test('6E', 'Unauthenticated POST /api/results/publish is rejected with 401', async () => {
      const res = await fetch('http://127.0.0.1:3000/api/results/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ examId: 'probe_exam' })
      });
      assert.equal(res.status, 401);
    });

    await test('6E', 'Unauthenticated POST /api/results/unpublish is rejected with 401', async () => {
      const res = await fetch('http://127.0.0.1:3000/api/results/unpublish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ examId: 'probe_exam', reason: 'probe reason test 123' })
      });
      assert.equal(res.status, 401);
    });

    await test('6E', 'Unauthenticated POST /api/results/delete-draft is rejected with 401', async () => {
      const res = await fetch('http://127.0.0.1:3000/api/results/delete-draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ examId: 'probe_exam' })
      });
      assert.equal(res.status, 401);
    });

    await test('6E', 'Invalid Bearer token on POST /api/templates/activate is rejected with 401', async () => {
      const res = await fetch('http://127.0.0.1:3000/api/templates/activate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer invalid.jwt.token'
        },
        body: JSON.stringify({ template: { schoolName: 'Hijack' } })
      });
      assert.equal(res.status, 401);
    });

    await test('6E', 'Unauthenticated POST /api/results/send-publication-emails is rejected with 401', async () => {
      const res = await fetch('http://127.0.0.1:3000/api/results/send-publication-emails', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ examId: 'probe', students: [] })
      });
      assert.equal(res.status, 401);
    });

    await test('6E', 'DEF-12: POST /api/auth/password-reset with missing Turnstile is rejected safely without sending email', async () => {
      const res = await fetch('http://127.0.0.1:3000/api/auth/password-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'sa2083001@shikshantar.edu.np' })
      });
      assert.ok(res.status === 400 || res.status === 200 || res.status === 429, `Unexpected status ${res.status}`);
    });
  } else {
    results.push({
      section: '6E',
      name: 'Live HTTP server check (http://127.0.0.1:3000)',
      passed: false,
      error: 'Local server not reachable at http://127.0.0.1:3000'
    });
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;

  console.log('\n=====================================================================');
  console.log('SHIKSHANTAR ACADEMY — AUTOMATED VERIFICATION SUITE RESULTS');
  console.log('=====================================================================');

  const sections = Array.from(new Set(results.map((r) => r.section)));
  for (const sec of sections) {
    const secItems = results.filter((r) => r.section === sec);
    const secPass = secItems.filter((r) => r.passed).length;
    console.log(`\n[Section ${sec}] ${secPass}/${secItems.length} passed`);
    for (const item of secItems) {
      if (item.passed) {
        console.log(`  PASS  ${item.name}`);
      } else {
        console.log(`  FAIL  ${item.name} -> ${item.error}`);
      }
    }
  }

  console.log('\n---------------------------------------------------------------------');
  console.log(`TOTAL: ${passed}/${results.length} PASSED, ${failed} FAILED`);
  console.log('---------------------------------------------------------------------\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runSuite().catch((err) => {
  console.error('Fatal test suite error:', err);
  process.exit(1);
});
