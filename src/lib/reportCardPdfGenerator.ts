/**
 * Official Academic Progress Report Vector PDF Generator (jsPDF)
 *
 * Produces a clean, printable A4 PDF using canonical Nepal CDC 35% grading:
 * - Independent Theory & Practical 35% thresholds
 * - Strict NG policy: Overall status NG, no overall percentage ('-'), GPA '-',
 *   failed subjects listed clearly
 * - Authorized historical rank rendered ONLY when present (> 0)
 * - Personalized student remark rendered explicitly in BOLD (`bold`)
 * - Honors immutable published `templateSnapshot` (or active templateConfig)
 * - Parity with ResultTemplateDesigner & ReportCardTemplate:
 *   header logo & alignment, watermark opacity/size/position, typography font family & colors,
 *   section visibility, dynamic field tokens, custom text/field/divider & (x, y) coordinates.
 */

import { jsPDF } from 'jspdf';
import { evaluateStudentResultCanonical } from './canonicalResultEvaluator';
import { loadTemplateImageAsDataUrl } from './logoHelper';
import {
  NOTO_SANS_DEVANAGARI_REGULAR_BASE64,
  NOTO_SANS_DEVANAGARI_BOLD_BASE64,
} from './notoDevanagariFonts';

const DEVANAGARI_CHAR_RE = /[\u0900-\u097F]/;
const DEVANAGARI_RUN_SPLIT_RE = /([\u0900-\u097F\u200C\u200D]+)/g;
const DEVANAGARI_FONT_FAMILY = 'NotoSansDevanagari';

function resolveDevanagariStyle(style: string): 'normal' | 'bold' {
  return style === 'bold' || style === 'bolditalic' ? 'bold' : 'normal';
}

function ensureDevanagariFontRegistered(pdf: jsPDF): void {
  const marked = pdf as jsPDF & { __notoDevanagariRegistered?: boolean };
  if (marked.__notoDevanagariRegistered) return;
  const fontList = pdf.getFontList();
  if (!fontList[DEVANAGARI_FONT_FAMILY]) {
    pdf.addFileToVFS('NotoSansDevanagari-Regular.ttf', NOTO_SANS_DEVANAGARI_REGULAR_BASE64);
    pdf.addFont('NotoSansDevanagari-Regular.ttf', DEVANAGARI_FONT_FAMILY, 'normal');
    pdf.addFileToVFS('NotoSansDevanagari-Bold.ttf', NOTO_SANS_DEVANAGARI_BOLD_BASE64);
    pdf.addFont('NotoSansDevanagari-Bold.ttf', DEVANAGARI_FONT_FAMILY, 'bold');
  }
  marked.__notoDevanagariRegistered = true;
}

function measureMixedTextWidth(
  pdf: jsPDF,
  text: string,
  latinFont: 'helvetica' | 'times' | 'courier',
  style: 'normal' | 'bold' | 'italic' | 'bolditalic'
): number {
  if (!text) return 0;
  if (!DEVANAGARI_CHAR_RE.test(text)) {
    pdf.setFont(latinFont, style);
    return pdf.getTextWidth(text);
  }
  ensureDevanagariFontRegistered(pdf);
  const parts = text.split(DEVANAGARI_RUN_SPLIT_RE).filter(Boolean);
  let width = 0;
  for (const part of parts) {
    if (DEVANAGARI_CHAR_RE.test(part)) {
      pdf.setFont(DEVANAGARI_FONT_FAMILY, resolveDevanagariStyle(style));
    } else {
      pdf.setFont(latinFont, style);
    }
    width += pdf.getTextWidth(part);
  }
  pdf.setFont(latinFont, style);
  return width;
}

function drawMixedText(
  pdf: jsPDF,
  text: string,
  x: number,
  y: number,
  latinFont: 'helvetica' | 'times' | 'courier',
  style: 'normal' | 'bold' | 'italic' | 'bolditalic',
  options?: { align?: 'left' | 'center' | 'right' }
): void {
  if (!text) return;
  if (!DEVANAGARI_CHAR_RE.test(text)) {
    pdf.setFont(latinFont, style);
    if (options?.align && options.align !== 'left') {
      pdf.text(text, x, y, { align: options.align });
    } else {
      pdf.text(text, x, y);
    }
    return;
  }
  ensureDevanagariFontRegistered(pdf);
  const totalWidth = measureMixedTextWidth(pdf, text, latinFont, style);
  let curX = x;
  if (options?.align === 'center') curX = x - totalWidth / 2;
  else if (options?.align === 'right') curX = x - totalWidth;

  const parts = text.split(DEVANAGARI_RUN_SPLIT_RE).filter(Boolean);
  for (const part of parts) {
    if (DEVANAGARI_CHAR_RE.test(part)) {
      pdf.setFont(DEVANAGARI_FONT_FAMILY, resolveDevanagariStyle(style));
    } else {
      pdf.setFont(latinFont, style);
    }
    pdf.text(part, curX, y);
    curX += pdf.getTextWidth(part);
  }
  pdf.setFont(latinFont, style);
}

function splitMixedTextToSize(
  pdf: jsPDF,
  text: string,
  maxWidthMm: number,
  latinFont: 'helvetica' | 'times' | 'courier',
  style: 'normal' | 'bold' | 'italic' | 'bolditalic'
): string[] {
  if (!text) return [];
  if (!DEVANAGARI_CHAR_RE.test(text)) {
    pdf.setFont(latinFont, style);
    return pdf.splitTextToSize(text, maxWidthMm);
  }
  ensureDevanagariFontRegistered(pdf);
  const lines: string[] = [];
  const paragraphs = text.split(/\r?\n/);
  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let currentLine = '';
    for (const word of words) {
      const candidate = currentLine ? `${currentLine} ${word}` : word;
      if (measureMixedTextWidth(pdf, candidate, latinFont, style) <= maxWidthMm) {
        currentLine = candidate;
      } else {
        if (currentLine) lines.push(currentLine);
        if (measureMixedTextWidth(pdf, word, latinFont, style) <= maxWidthMm) {
          currentLine = word;
        } else {
          // Break oversized unspaced token cleanly by character
          let chunk = '';
          for (const ch of Array.from(word)) {
            const nextChunk = chunk + ch;
            if (chunk && measureMixedTextWidth(pdf, nextChunk, latinFont, style) > maxWidthMm) {
              lines.push(chunk);
              chunk = ch;
            } else {
              chunk = nextChunk;
            }
          }
          currentLine = chunk;
        }
      }
    }
    if (currentLine) lines.push(currentLine);
  }
  return lines;
}

function truncateMixedText(
  pdf: jsPDF,
  text: string,
  maxWidthMm: number,
  latinFont: 'helvetica' | 'times' | 'courier',
  style: 'normal' | 'bold' | 'italic' | 'bolditalic'
): string {
  if (measureMixedTextWidth(pdf, text, latinFont, style) <= maxWidthMm) {
    return text;
  }
  let trimmed = Array.from(text);
  while (trimmed.length > 1 && measureMixedTextWidth(pdf, `${trimmed.join('')}...`, latinFont, style) > maxWidthMm) {
    trimmed.pop();
  }
  return `${trimmed.join('').trim()}...`;
}

export interface ReportCardPdfAssets {
  schoolLogoDataUrl?: string | null;
  watermarkLogoDataUrl?: string | null;
}

export function hexToRgb(hex: string | undefined, fallback: [number, number, number]): [number, number, number] {
  if (!hex || typeof hex !== 'string') return fallback;
  const clean = hex.replace('#', '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fallback;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

export function resolvePdfFontFamily(primaryFont?: string): 'helvetica' | 'times' | 'courier' {
  const normalized = String(primaryFont || '').trim().toLowerCase();
  if (normalized === 'serif' || normalized === 'times' || normalized === 'georgia') {
    return 'times';
  }
  if (normalized === 'mono' || normalized === 'monospace' || normalized === 'courier') {
    return 'courier';
  }
  return 'helvetica';
}

export function resolveTemplateFontCss(primaryFont?: string): string {
  const normalized = String(primaryFont || '').trim().toLowerCase();
  if (normalized === 'serif' || normalized === 'times' || normalized === 'georgia') {
    return 'Georgia, "Times New Roman", serif';
  }
  if (normalized === 'mono' || normalized === 'monospace' || normalized === 'courier') {
    return 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
  }
  return 'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
}

export function needsActiveTemplateFallback(records: any[]): boolean {
  return Array.isArray(records) && records.some((r) => !r?.templateSnapshot || typeof r.templateSnapshot !== 'object');
}

/**
 * Resolves the active template fallback ONLY when at least one record lacks an embedded `templateSnapshot`.
 * Throws cleanly on fetch/load failures so callers abort instead of generating a misleading report.
 */
export async function resolveActiveTemplateForRecords(
  records: any[],
  loadActiveTemplate: () => Promise<{ exists: boolean; data: any } | any>
): Promise<any> {
  if (!needsActiveTemplateFallback(records)) {
    return null;
  }
  const res = await loadActiveTemplate();
  if (res && typeof res === 'object' && 'exists' in res) {
    if (!res.exists) return null;
    if (!res.data || typeof res.data !== 'object') {
      throw new Error('Loaded active report card template data is invalid.');
    }
    return res.data;
  }
  return res ?? null;
}

function detectImageFormat(dataUrl: string): 'PNG' | 'JPEG' {
  const lower = dataUrl.slice(0, 40).toLowerCase();
  if (lower.includes('image/jpeg') || lower.includes('image/jpg')) {
    return 'JPEG';
  }
  return 'PNG';
}

function resolveInlineDataUrl(provided: string | null | undefined, templateUrl: unknown): string | null {
  if (typeof provided === 'string' && provided.startsWith('data:image/')) {
    return provided;
  }
  if (typeof templateUrl === 'string' && templateUrl.trim().startsWith('data:image/')) {
    return templateUrl.trim();
  }
  return null;
}

export function buildReportCardPdf(
  student: any,
  templateOverride?: any,
  assets?: ReportCardPdfAssets
): jsPDF {
  const tpl = student?.templateSnapshot || templateOverride || {};
  const evaluation = evaluateStudentResultCanonical(student);

  const fontFamily = resolvePdfFontFamily(tpl?.typography?.primaryFont);
  const primaryRgb = hexToRgb(tpl?.typography?.primaryColor, [26, 43, 76]);
  const borderRgb = hexToRgb(tpl?.typography?.borderColor, primaryRgb);
  const headerFillRgb = hexToRgb(tpl?.typography?.pinkHeaderBg, [240, 164, 194]);

  const schoolName = String(tpl?.schoolName || 'SHIKSHANTAR ACADEMY').toUpperCase();
  const schoolMotto = typeof tpl?.schoolMotto === 'string' ? tpl.schoolMotto.trim() : '';
  const schoolAddress = String(tpl?.schoolAddress || 'Bastipur, Karjanha-05, Siraha, Nepal');

  const headerLogoAlign: 'left' | 'center' = tpl?.headerLogoAlign === 'center' ? 'center' : 'left';
  const rawLogoPx = Number(tpl?.headerLogoSize);
  const headerLogoMm = Math.max(12, Math.min(26, (Number.isFinite(rawLogoPx) && rawLogoPx > 0 ? rawLogoPx : 88) * 0.22));
  const schoolLogoDataUrl = resolveInlineDataUrl(assets?.schoolLogoDataUrl, tpl?.schoolLogoUrl);

  const watermarkEnabled = tpl?.watermark?.enabled !== false;
  const watermarkOpacity = (() => {
    const raw = Number(tpl?.watermark?.opacity);
    if (!Number.isFinite(raw)) return 0.08;
    return Math.max(0.02, Math.min(0.4, raw));
  })();
  const watermarkSizeMm = (() => {
    const raw = Number(tpl?.watermark?.size);
    const px = Number.isFinite(raw) && raw > 0 ? raw : 420;
    return Math.max(24, Math.min(148, px * 0.24));
  })();
  const watermarkPosX = (() => {
    const raw = Number(tpl?.watermark?.positionX);
    return Number.isFinite(raw) ? Math.max(10, Math.min(90, raw)) : 50;
  })();
  const watermarkPosY = (() => {
    const raw = Number(tpl?.watermark?.positionY);
    return Number.isFinite(raw) ? Math.max(10, Math.min(90, raw)) : 50;
  })();
  const watermarkLogoDataUrl = resolveInlineDataUrl(
    assets?.watermarkLogoDataUrl,
    tpl?.watermark?.logoUrl || tpl?.schoolLogoUrl
  );

  const layoutElements: any[] = Array.isArray(tpl?.layoutElements) ? tpl.layoutElements : [];
  const isSectionVisible = (id: string) => {
    if (layoutElements.length === 0) return true;
    const el = layoutElements.find((item) => item?.id === id);
    return el ? el.visible !== false : true;
  };
  const customElements = layoutElements.filter(
    (el) =>
      el &&
      ![
        'el-header',
        'el-exam-heading',
        'el-student-info',
        'el-subject-table',
        'el-summary-cards',
        'el-lower-section',
        'el-footer-signatures',
      ].includes(el.id) &&
      el.visible !== false
  );
  const positionedCustomElements = customElements.filter(
    (el) => typeof el.x === 'number' || typeof el.y === 'number'
  );
  const flowCustomElements = customElements.filter(
    (el) => typeof el.x !== 'number' && typeof el.y !== 'number'
  );

  const percentageDisplay = evaluation.isNg ? '-' : evaluation.percentageDisplay;
  const regNoValue = String(student?.registrationNo || student?.regdNo || '').trim();
  const resolveDynamicToken = (tokenStr?: string) => {
    if (!tokenStr) return '';
    return String(tokenStr)
      .replace(/\{studentName\}/g, String(student?.studentName || ''))
      .replace(/\{class\}/g, String(student?.class || ''))
      .replace(/\{rollNo\}/g, String(student?.rollNo || student?.rollNumberSnapshot || ''))
      .replace(/\{registrationNo\}/g, regNoValue || String(student?.permanentStudentId || ''))
      .replace(/\{studentId\}/g, String(student?.permanentStudentId || student?.studentId || ''))
      .replace(/\{academicYear\}/g, String(student?.academicYear || ''))
      .replace(/\{examType\}/g, String(student?.examType || ''))
      .replace(/\{totalMarks\}/g, `${evaluation.totalObtained}/${evaluation.totalFullMarks}`)
      .replace(/\{percentage\}/g, percentageDisplay)
      .replace(/\{gpa\}/g, evaluation.gpaDisplay)
      .replace(/\{grade\}/g, evaluation.overallGrade)
      .replace(/\{rank\}/g, evaluation.authorizedHistoricalRank ? `#${evaluation.authorizedHistoricalRank}` : '-')
      .replace(/\{schoolName\}/g, schoolName)
      .replace(/\{schoolAddress\}/g, schoolAddress)
      .replace(/\{automatedRemarks\}/g, evaluation.personalizedRemark || '');
  };

  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = 12;

  // Watermark Layer — rendered BEFORE foreground content with controlled GState opacity
  if (watermarkEnabled && watermarkLogoDataUrl) {
    try {
      const wmX = (pageWidth * watermarkPosX) / 100 - watermarkSizeMm / 2;
      const wmY = (pageHeight * watermarkPosY) / 100 - watermarkSizeMm / 2;
      const GStateCtor = (pdf as any).GState;
      pdf.saveGraphicsState();
      if (typeof GStateCtor === 'function') {
        pdf.setGState(new GStateCtor({ opacity: watermarkOpacity }));
      }
      pdf.addImage(
        watermarkLogoDataUrl,
        detectImageFormat(watermarkLogoDataUrl),
        wmX,
        wmY,
        watermarkSizeMm,
        watermarkSizeMm
      );
      pdf.restoreGraphicsState();
    } catch {
      try {
        pdf.restoreGraphicsState();
      } catch {
        // Ignore if graphics state wasn't pushed
      }
    }
  }

  // Outer & Inner Frame
  pdf.setDrawColor(...borderRgb);
  pdf.setLineWidth(0.9);
  pdf.rect(margin, margin, pageWidth - margin * 2, pageHeight - margin * 2);
  pdf.setLineWidth(0.3);
  pdf.rect(margin + 1.5, margin + 1.5, pageWidth - (margin + 1.5) * 2, pageHeight - (margin + 1.5) * 2);

  let y = margin + 11;
  const contentX = margin + 5;
  const contentW = pageWidth - (margin + 5) * 2;

  // School Header
  if (isSectionVisible('el-header')) {
    const headerStartY = y;
    let logoRenderedLeft = false;

    if (schoolLogoDataUrl) {
      try {
        const fmt = detectImageFormat(schoolLogoDataUrl);
        if (headerLogoAlign === 'center') {
          pdf.addImage(schoolLogoDataUrl, fmt, pageWidth / 2 - headerLogoMm / 2, y - 5, headerLogoMm, headerLogoMm);
          y += headerLogoMm + 1.5;
        } else {
          pdf.addImage(schoolLogoDataUrl, fmt, contentX, headerStartY - 4.5, headerLogoMm, headerLogoMm);
          logoRenderedLeft = true;
        }
      } catch {
        // Graceful fallback if logo payload cannot be decoded
      }
    }

    const textCenterX = logoRenderedLeft
      ? contentX + headerLogoMm + (contentW - headerLogoMm) / 2
      : pageWidth / 2;
    const maxTitleW = logoRenderedLeft ? contentW - headerLogoMm - 14 : contentW - 14;

    pdf.setTextColor(...primaryRgb);
    pdf.setFont(fontFamily, 'bold');
    let titleFontSize = 17.5;
    pdf.setFontSize(titleFontSize);
    while (titleFontSize > 9.5 && measureMixedTextWidth(pdf, schoolName, fontFamily, 'bold') > maxTitleW) {
      titleFontSize -= 0.75;
      pdf.setFontSize(titleFontSize);
    }
    const wrappedTitleLines: string[] =
      measureMixedTextWidth(pdf, schoolName, fontFamily, 'bold') > maxTitleW
        ? splitMixedTextToSize(pdf, schoolName, maxTitleW, fontFamily, 'bold')
        : [schoolName];
    wrappedTitleLines.forEach((line, idx) => {
      drawMixedText(pdf, line, textCenterX, y + idx * 4.6, fontFamily, 'bold', { align: 'center' });
    });
    y += wrappedTitleLines.length > 1 ? wrappedTitleLines.length * 4.6 + 1 : 5.5;

    if (schoolMotto) {
      pdf.setFont(fontFamily, 'italic');
      pdf.setFontSize(8.5);
      pdf.setTextColor(...primaryRgb);
      const mottoLines: string[] = splitMixedTextToSize(pdf, `"${schoolMotto}"`, maxTitleW, fontFamily, 'italic');
      mottoLines.forEach((line, idx) => {
        drawMixedText(pdf, line, textCenterX, y + idx * 3.8, fontFamily, 'italic', { align: 'center' });
      });
      y += mottoLines.length > 1 ? mottoLines.length * 3.8 + 1.2 : 4.5;
    }

    pdf.setFont(fontFamily, 'normal');
    pdf.setFontSize(9);
    pdf.setTextColor(75, 85, 99);
    drawMixedText(pdf, schoolAddress, textCenterX, y, fontFamily, 'normal', { align: 'center' });
    y += 5.5;

    // Title Badge
    pdf.setFillColor(...primaryRgb);
    pdf.roundedRect(textCenterX - 38, y - 4, 76, 7, 3, 3, 'F');
    pdf.setTextColor(255, 255, 255);
    pdf.setFont(fontFamily, 'bold');
    pdf.setFontSize(9);
    pdf.text('ACADEMIC PROGRESS REPORT', textCenterX, y + 0.8, { align: 'center' });
    y += 8;

    if (logoRenderedLeft) {
      const minAfterLogo = headerStartY - 4.5 + headerLogoMm + 3;
      if (y < minAfterLogo) {
        y = minAfterLogo;
      }
    }
  }

  // Exam Heading
  if (isSectionVisible('el-exam-heading')) {
    const examHeading = [student?.examType || 'Examination', student?.academicYear ? `(${student.academicYear})` : '']
      .filter(Boolean)
      .join(' ')
      .toUpperCase();
    pdf.setTextColor(...primaryRgb);
    let examFontSize = 11;
    pdf.setFont(fontFamily, 'bold');
    pdf.setFontSize(examFontSize);
    while (examFontSize > 8 && measureMixedTextWidth(pdf, examHeading, fontFamily, 'bold') > contentW - 8) {
      examFontSize -= 0.5;
      pdf.setFontSize(examFontSize);
    }
    drawMixedText(pdf, examHeading, pageWidth / 2, y, fontFamily, 'bold', { align: 'center' });
    y += 5.5;
  }

  // Student Identity Box
  if (isSectionVisible('el-student-info')) {
    const boxH = 17.5;
    pdf.setDrawColor(...borderRgb);
    pdf.setLineWidth(0.35);
    pdf.roundedRect(contentX, y, contentW, boxH, 1.5, 1.5);

    const leftValX = contentX + 30;
    const rightLabelX = contentX + contentW / 2 + 2;
    const rightValX = contentX + contentW / 2 + 32;
    const maxNameWidth = rightLabelX - leftValX - 3; // ~57mm strict gutter before Class / Section:
    const maxRightValWidth = contentX + contentW - rightValX - 2; // ~54mm inside right frame

    pdf.setFontSize(9.5);
    pdf.setFont(fontFamily, 'normal');
    pdf.setTextColor(71, 85, 105);
    pdf.text('Student Name:', contentX + 3, y + 5.8);

    const rawStudentName = String(student?.studentName || '-').trim() || '-';
    pdf.setTextColor(...primaryRgb);
    let nameFontSize = 9.5;
    pdf.setFont(fontFamily, 'bold');
    pdf.setFontSize(nameFontSize);
    while (nameFontSize > 8.0 && measureMixedTextWidth(pdf, rawStudentName, fontFamily, 'bold') > maxNameWidth) {
      nameFontSize -= 0.5;
      pdf.setFontSize(nameFontSize);
    }
    if (measureMixedTextWidth(pdf, rawStudentName, fontFamily, 'bold') <= maxNameWidth) {
      drawMixedText(pdf, rawStudentName, leftValX, y + 5.8, fontFamily, 'bold');
    } else {
      const wrappedFontSize = 7.6;
      pdf.setFontSize(wrappedFontSize);
      const nameLines = splitMixedTextToSize(pdf, rawStudentName, maxNameWidth, fontFamily, 'bold');
      const firstLine = nameLines[0] || rawStudentName;
      let secondLine = nameLines[1] || '';
      if (nameLines.length > 2) {
        const restJoined = nameLines.slice(1).join(' ');
        secondLine = truncateMixedText(pdf, restJoined, maxNameWidth, fontFamily, 'bold');
      }
      drawMixedText(pdf, firstLine, leftValX, y + 4.4, fontFamily, 'bold');
      if (secondLine) {
        drawMixedText(pdf, secondLine, leftValX, y + 8.0, fontFamily, 'bold');
      }
    }

    pdf.setFontSize(9.5);
    pdf.setFont(fontFamily, 'normal');
    pdf.setTextColor(71, 85, 105);
    pdf.text('Class / Section:', rightLabelX, y + 5.8);
    pdf.setFont(fontFamily, 'bold');
    pdf.setTextColor(...primaryRgb);
    const classSec = `${student?.class || '-'}${student?.section ? ` (${student.section})` : ''}`;
    let clsFontSize = 9.5;
    pdf.setFontSize(clsFontSize);
    while (clsFontSize > 7.5 && measureMixedTextWidth(pdf, classSec, fontFamily, 'bold') > maxRightValWidth) {
      clsFontSize -= 0.5;
      pdf.setFontSize(clsFontSize);
    }
    drawMixedText(
      pdf,
      truncateMixedText(pdf, classSec, maxRightValWidth, fontFamily, 'bold'),
      rightValX,
      y + 5.8,
      fontFamily,
      'bold'
    );

    pdf.setFontSize(9.5);
    pdf.setFont(fontFamily, 'normal');
    pdf.setTextColor(71, 85, 105);
    pdf.text('Student ID:', contentX + 3, y + 13);
    pdf.setFont(fontFamily, 'bold');
    pdf.setTextColor(...primaryRgb);
    const idVal = String(student?.permanentStudentId || student?.studentId || '-');
    drawMixedText(
      pdf,
      truncateMixedText(pdf, idVal, maxNameWidth, fontFamily, 'bold'),
      leftValX,
      y + 13,
      fontFamily,
      'bold'
    );

    pdf.setFont(fontFamily, 'normal');
    pdf.setTextColor(71, 85, 105);
    pdf.text('Roll No:', rightLabelX, y + 13);
    pdf.setFont(fontFamily, 'bold');
    pdf.setTextColor(...primaryRgb);
    const rollVal = String(student?.rollNo || student?.rollNumberSnapshot || '-');
    drawMixedText(
      pdf,
      truncateMixedText(pdf, rollVal, maxRightValWidth, fontFamily, 'bold'),
      rightValX,
      y + 13,
      fontFamily,
      'bold'
    );

    y += boxH + 4.5;
  }

  // Subject Table
  if (isSectionVisible('el-subject-table')) {
    const colWidths = [10, 48, 17, 26, 20, 20, 18, 17];
    const headers = ['S.N.', 'Subject', 'Full', 'Pass (35%)', 'Theory', 'Practical', 'Total', 'Grade'];
    const rowH = evaluation.subjects.length > 6 ? 6.2 : 6.8;

    pdf.setFillColor(...headerFillRgb);
    pdf.setDrawColor(...borderRgb);
    pdf.rect(contentX, y, contentW, rowH, 'FD');

    pdf.setFont(fontFamily, 'bold');
    pdf.setFontSize(8);
    pdf.setTextColor(...primaryRgb);
    let curX = contentX;
    headers.forEach((h, idx) => {
      const align = idx === 1 ? 'left' : 'center';
      const textX = align === 'left' ? curX + 2 : curX + colWidths[idx] / 2;
      pdf.text(h, textX, y + rowH * 0.68, { align });
      if (idx > 0) {
        pdf.line(curX, y, curX, y + rowH);
      }
      curX += colWidths[idx];
    });
    y += rowH;

    evaluation.subjects.forEach((sub, i) => {
      if (sub.isNg) {
        pdf.setFillColor(255, 241, 242);
        pdf.rect(contentX, y, contentW, rowH, 'F');
      }
      pdf.setDrawColor(...borderRgb);
      pdf.rect(contentX, y, contentW, rowH, 'S');

      const passText = sub.hasTh && sub.hasPr
        ? `${sub.thPassMarks}+${sub.prPassMarks}`
        : sub.hasTh
          ? `${sub.thPassMarks}`
          : `${sub.prPassMarks}`;
      const thText = !sub.hasTh ? 'N/A' : (sub.thMarks !== null && sub.thMarks !== undefined ? String(sub.thMarks) : '-');
      const prText = !sub.hasPr ? 'N/A' : (sub.prMarks !== null && sub.prMarks !== undefined ? String(sub.prMarks) : '-');

      const cells = [
        `${i + 1}.`,
        sub.subjectName,
        String(sub.totalFullMarks),
        passText,
        thText,
        prText,
        sub.displayObtained,
        sub.finalGrade,
      ];

      let cellX = contentX;
      cells.forEach((val, idx) => {
        const align = idx === 1 ? 'left' : 'center';
        const textX = align === 'left' ? cellX + 2 : cellX + colWidths[idx] / 2;
        const cellStyle = idx === 1 || idx === 7 ? 'bold' : 'normal';
        pdf.setFont(fontFamily, cellStyle);
        pdf.setFontSize(8.2);
        const displayVal =
          idx === 1 ? truncateMixedText(pdf, val, colWidths[1] - 4, fontFamily, cellStyle) : val;
        if (idx === 7 && sub.isNg) {
          pdf.setTextColor(190, 18, 60);
        } else {
          pdf.setTextColor(30, 41, 59);
        }
        drawMixedText(pdf, displayVal, textX, y + rowH * 0.68, fontFamily, cellStyle, { align });
        if (idx > 0) {
          pdf.line(cellX, y, cellX, y + rowH);
        }
        cellX += colWidths[idx];
      });
      y += rowH;
    });

    y += 5;
  }

  // Summary Metrics Strip
  if (isSectionVisible('el-summary-cards')) {
    const summaryItems: Array<{ label: string; value: string; isAlert?: boolean }> = [
      { label: 'TOTAL MARKS', value: `${evaluation.totalObtained}/${evaluation.totalFullMarks}` },
      { label: 'PERCENTAGE', value: percentageDisplay },
      { label: 'GPA (CDC)', value: evaluation.gpaDisplay, isAlert: evaluation.isNg },
      { label: 'FINAL GRADE', value: evaluation.overallGrade, isAlert: evaluation.isNg },
      { label: 'STATUS', value: evaluation.isNg ? 'NG / FAIL' : evaluation.isPassed ? 'PASSED' : 'INCOMPLETE', isAlert: evaluation.isNg },
    ];
    if (evaluation.authorizedHistoricalRank) {
      summaryItems.push({ label: 'HISTORICAL RANK', value: `#${evaluation.authorizedHistoricalRank}` });
    }

    const cardGap = 2.5;
    const cardW = (contentW - cardGap * (summaryItems.length - 1)) / summaryItems.length;
    summaryItems.forEach((item, idx) => {
      const cx = contentX + idx * (cardW + cardGap);
      pdf.setDrawColor(...borderRgb);
      pdf.roundedRect(cx, y, cardW, 13.5, 1.5, 1.5);
      pdf.setFont(fontFamily, 'bold');
      pdf.setFontSize(summaryItems.length >= 6 || item.label.length > 12 ? 5.8 : 6.8);
      pdf.setTextColor(100, 116, 139);
      pdf.text(item.label, cx + cardW / 2, y + 4.3, { align: 'center' });
      pdf.setFont(fontFamily, 'bold');
      pdf.setFontSize(10);
      if (item.isAlert) {
        pdf.setTextColor(190, 18, 60);
      } else {
        pdf.setTextColor(...primaryRgb);
      }
      pdf.text(item.value, cx + cardW / 2, y + 10.6, { align: 'center' });
    });
    y += 17.5;
  }

  // Failed Subjects Notice when NG
  if (evaluation.isNg && evaluation.failedSubjects.length > 0) {
    pdf.setFillColor(255, 241, 242);
    pdf.setDrawColor(225, 29, 72);
    const ngNoticeText = `NG (Non-Graded) - Failed Subjects: ${evaluation.failedSubjects.join(', ')}`;
    pdf.setFont(fontFamily, 'bold');
    pdf.setFontSize(8.2);
    const ngLines: string[] = splitMixedTextToSize(pdf, ngNoticeText, contentW - 6, fontFamily, 'bold');
    const ngBoxH = Math.max(8.5, ngLines.length * 4 + 4.5);
    pdf.roundedRect(contentX, y, contentW, ngBoxH, 1.5, 1.5, 'FD');
    pdf.setFont(fontFamily, 'bold');
    pdf.setFontSize(8.2);
    pdf.setTextColor(190, 18, 60);
    ngLines.forEach((line, idx) => {
      drawMixedText(pdf, line, contentX + 3, y + 5.6 + idx * 4, fontFamily, 'bold');
    });
    y += ngBoxH + 3.5;
  }

  const footerY = pageHeight - margin - 14;
  const maxContentBottomY = footerY - 11.5;

  // Lower Section: Left Assessment & Bold Personalized Remark + Right Nepal CDC Grading Scale Table
  if (isSectionVisible('el-lower-section')) {
    const colGap = 4;
    const rightColW = 90;
    const leftColW = contentW - rightColW - colGap;
    const rightX = contentX + leftColW + colGap;

    const cdcScaleRows: Array<[string, string, string, string]> = [
      ['90 - 100', 'A+', '4.0', 'Outstanding'],
      ['80 - 89', 'A', '3.6', 'Excellent'],
      ['70 - 79', 'B+', '3.2', 'Very Good'],
      ['60 - 69', 'B', '2.8', 'Good'],
      ['50 - 59', 'C+', '2.4', 'Satisfactory'],
      ['40 - 49', 'C', '2.0', 'Acceptable'],
      ['35 - 39', 'D', '1.6', 'Basic'],
      ['Below 35%', 'NG', '-', 'Not Graded'],
    ];
    const scaleRowH = Math.min(4.5, Math.max(3.6, (maxContentBottomY - y - 7) / (cdcScaleRows.length + 1)));
    const scaleTableH = scaleRowH * (cdcScaleRows.length + 1);

    const recordedTraits: Array<{ name: string; grade: string }> = Array.isArray(student?.traits)
      ? student.traits
          .filter((t: any) => t && t.name && t.grade && String(t.grade).trim() !== '-' && String(t.grade).trim() !== '')
          .slice(0, 4)
      : [];

    const remarkFontSize = (evaluation.personalizedRemark || '').length > 90 ? 8.2 : 8.8;
    pdf.setFont(fontFamily, 'bold');
    pdf.setFontSize(remarkFontSize);
    const wrappedRemark: string[] = evaluation.personalizedRemark
      ? splitMixedTextToSize(pdf, evaluation.personalizedRemark, leftColW - 10, fontFamily, 'bold')
      : [];

    const traitsHeight = recordedTraits.length > 0 ? 7 + recordedTraits.length * 4.2 : 9.5;
    const remarkHeight = 8 + Math.max(1, wrappedRemark.length) * 3.8 + 3;
    const leftNeededH = 6.5 + traitsHeight + remarkHeight;
    const lowerBoxH = Math.max(scaleTableH, leftNeededH);

    // Draw Left Box: Assessment & Remarks
    pdf.setDrawColor(...borderRgb);
    pdf.setLineWidth(0.35);
    pdf.roundedRect(contentX, y, leftColW, lowerBoxH, 1.5, 1.5);
    pdf.setFillColor(...primaryRgb);
    pdf.rect(contentX, y, leftColW, 6, 'F');
    pdf.setFont(fontFamily, 'bold');
    pdf.setFontSize(7.5);
    pdf.setTextColor(255, 255, 255);
    pdf.text('ASSESSMENT & REMARKS', contentX + 3, y + 4.1);

    let leftY = y + 10.5;
    pdf.setFont(fontFamily, 'bold');
    pdf.setFontSize(6.8);
    pdf.setTextColor(100, 116, 139);
    pdf.text('BEHAVIORAL TRAITS', contentX + 3, leftY);
    leftY += 4.2;

    if (recordedTraits.length > 0) {
      recordedTraits.forEach((tr) => {
        pdf.setFont(fontFamily, 'bold');
        pdf.setFontSize(7.5);
        pdf.setTextColor(...primaryRgb);
        drawMixedText(pdf, String(tr.name), contentX + 3, leftY, fontFamily, 'bold');
        drawMixedText(pdf, String(tr.grade), contentX + leftColW - 3, leftY, fontFamily, 'bold', { align: 'right' });
        leftY += 4.0;
      });
    } else {
      pdf.setFont(fontFamily, 'italic');
      pdf.setFontSize(7.2);
      pdf.setTextColor(100, 116, 139);
      pdf.text('Not recorded for this examination.', contentX + 3, leftY);
      leftY += 4.5;
    }

    leftY += 1.5;
    pdf.setDrawColor(226, 232, 240);
    pdf.line(contentX + 3, leftY, contentX + leftColW - 3, leftY);
    leftY += 4.5;

    pdf.setFont(fontFamily, 'bold');
    pdf.setFontSize(7);
    pdf.setTextColor(100, 116, 139);
    pdf.text('PERSONALIZED REMARK:', contentX + 3, leftY);
    leftY += 4.2;

    if (wrappedRemark.length > 0) {
      // Explicit bold font command for generated PDF requirement
      pdf.setFont(fontFamily, 'bold');
      pdf.setFontSize(remarkFontSize);
      pdf.setTextColor(...primaryRgb);
      wrappedRemark.forEach((line, idx) => {
        drawMixedText(pdf, line, contentX + 3, leftY + idx * 3.8, fontFamily, 'bold');
      });
    } else {
      pdf.setFont(fontFamily, 'italic');
      pdf.setFontSize(8.2);
      pdf.setTextColor(100, 116, 139);
      pdf.text('No remarks recorded.', contentX + 3, leftY);
    }

    // Draw Right Box: Nepal CDC / NEB Grading Scale Table
    const scaleCols = [22, 16, 15, 37];
    const scaleHeaders = ['Interval (%)', 'Grade', 'GPA', 'Description'];
    pdf.setDrawColor(...borderRgb);
    pdf.rect(rightX, y, rightColW, scaleTableH, 'S');
    pdf.setFillColor(...primaryRgb);
    pdf.rect(rightX, y, rightColW, scaleRowH, 'F');
    pdf.setFont(fontFamily, 'bold');
    pdf.setFontSize(6.8);
    pdf.setTextColor(255, 255, 255);
    let sx = rightX;
    scaleHeaders.forEach((hdr, idx) => {
      const align = idx === 1 || idx === 2 ? 'center' : 'left';
      const tx = align === 'center' ? sx + scaleCols[idx] / 2 : sx + 2;
      pdf.text(hdr, tx, y + scaleRowH * 0.68, { align });
      sx += scaleCols[idx];
    });

    cdcScaleRows.forEach((row, rIdx) => {
      const ry = y + scaleRowH * (rIdx + 1);
      if (row[1] === 'NG') {
        pdf.setFillColor(255, 241, 242);
        pdf.rect(rightX, ry, rightColW, scaleRowH, 'F');
      }
      pdf.setDrawColor(226, 232, 240);
      pdf.line(rightX, ry, rightX + rightColW, ry);

      let rx = rightX;
      row.forEach((val, cIdx) => {
        const align = cIdx === 1 || cIdx === 2 ? 'center' : 'left';
        const tx = align === 'center' ? rx + scaleCols[cIdx] / 2 : rx + 2;
        pdf.setFont(fontFamily, cIdx === 1 ? 'bold' : 'normal');
        pdf.setFontSize(6.8);
        if (row[1] === 'NG' && cIdx === 1) {
          pdf.setTextColor(190, 18, 60);
        } else if (cIdx === 3) {
          pdf.setTextColor(71, 85, 105);
        } else {
          pdf.setTextColor(...primaryRgb);
        }
        pdf.text(val, tx, ry + scaleRowH * 0.68, { align });
        rx += scaleCols[cIdx];
      });
    });

    y += lowerBoxH + 4;
  }

  // Flow Custom Designer Elements (Text / Field / Divider without explicit x/y)
  const footerBoundaryY = footerY - 10;
  for (const el of flowCustomElements) {
    if (y > footerBoundaryY) break;
    if (el.type === 'divider') {
      const divRgb = hexToRgb(el.color, borderRgb);
      pdf.setDrawColor(...divRgb);
      pdf.setLineWidth(0.3);
      pdf.line(contentX, y, contentX + contentW, y);
      y += 4;
    } else {
      const textVal = el.type === 'field'
        ? resolveDynamicToken(el.fieldToken || el.text || el.content)
        : String(el.content || el.text || el.label || '');
      if (!textVal.trim()) continue;
      const elRgb = hexToRgb(el.color, primaryRgb);
      const elStyle = el.fontWeight === 'bold' || el.fontWeight === 'black' ? 'bold' : 'normal';
      pdf.setTextColor(...elRgb);
      pdf.setFont(fontFamily, elStyle);
      pdf.setFontSize(Math.max(8, Math.min(18, Number(el.fontSize || 11) * 0.78)));
      const align = el.textAlign === 'center' ? 'center' : el.textAlign === 'right' ? 'right' : 'left';
      const tx = align === 'center' ? pageWidth / 2 : align === 'right' ? contentX + contentW : contentX;
      drawMixedText(pdf, textVal, tx, y + 3.5, fontFamily, elStyle, { align });
      y += 6;
    }
  }

  // Positioned Custom Designer Elements (explicit x / y in mm on A4 canvas)
  for (const el of positionedCustomElements) {
    const px = Math.max(margin + 4, Math.min(pageWidth - margin - 4, Number(el.x ?? contentX)));
    const py = Math.max(margin + 5, Math.min(pageHeight - margin - 4, Number(el.y ?? y)));
    if (el.type === 'divider') {
      const divRgb = hexToRgb(el.color, borderRgb);
      const lineLen = Math.max(10, Math.min(pageWidth - margin - 4 - px, Number(el.width || 60)));
      pdf.setDrawColor(...divRgb);
      pdf.setLineWidth(0.35);
      pdf.line(px, py, px + lineLen, py);
    } else {
      const textVal = el.type === 'field'
        ? resolveDynamicToken(el.fieldToken || el.text || el.content)
        : String(el.content || el.text || el.label || '');
      if (!textVal.trim()) continue;
      const elRgb = hexToRgb(el.color, primaryRgb);
      const elStyle = el.fontWeight === 'bold' || el.fontWeight === 'black' ? 'bold' : 'normal';
      pdf.setTextColor(...elRgb);
      pdf.setFont(fontFamily, elStyle);
      pdf.setFontSize(Math.max(8, Math.min(18, Number(el.fontSize || 11) * 0.78)));
      const align = el.textAlign === 'center' ? 'center' : el.textAlign === 'right' ? 'right' : 'left';
      drawMixedText(pdf, textVal, px, py, fontFamily, elStyle, { align });
    }
  }

  // Policy Footnote (wrapped cleanly with generous margin so it never overflows horizontal frame or collides with signatures)
  pdf.setFont(fontFamily, 'normal');
  pdf.setFontSize(6.9);
  pdf.setTextColor(100, 116, 139);
  const policyText =
    'Nepal CDC Letter Grading Policy: Independent 35% pass threshold required in each evaluated component. Any NG subject yields overall NG with GPA "-".';
  const wrappedPolicy: string[] = pdf.splitTextToSize(policyText, contentW - 18);
  const policyBlockH = wrappedPolicy.length * 3.3;
  const policyY = Math.min(Math.max(y + 1, footerY - policyBlockH - 5), footerY - policyBlockH - 3.5);
  wrappedPolicy.forEach((line, idx) => {
    pdf.text(line, pageWidth / 2, policyY + idx * 3.3, { align: 'center' });
  });

  // Signature Footer
  if (isSectionVisible('el-footer-signatures')) {
    pdf.setDrawColor(...borderRgb);
    pdf.setLineWidth(0.35);
    const sigW = 38;
    const sigPositions = [contentX + 8, pageWidth / 2 - sigW / 2, contentX + contentW - sigW - 8];
    const sigLabels = ['DATE OF ISSUE', 'CLASS TEACHER', 'PRINCIPAL'];
    sigPositions.forEach((sx, idx) => {
      pdf.line(sx, footerY, sx + sigW, footerY);
      pdf.setFont(fontFamily, 'bold');
      pdf.setFontSize(8);
      pdf.setTextColor(...primaryRgb);
      pdf.text(sigLabels[idx], sx + sigW / 2, footerY + 4.5, { align: 'center' });
    });
  }

  return pdf;
}

/**
 * Async wrapper around buildReportCardPdf that resolves and embeds the school logo
 * and watermark image assets (with safe null fallback when images are missing or unreachable).
 */
export async function buildReportCardPdfAsync(student: any, templateOverride?: any): Promise<jsPDF> {
  const tpl = student?.templateSnapshot || templateOverride || {};
  const layoutElements: any[] = Array.isArray(tpl?.layoutElements) ? tpl.layoutElements : [];
  const headerEl = layoutElements.find((item) => item?.id === 'el-header');
  const headerVisible = layoutElements.length === 0 || !headerEl || headerEl.visible !== false;

  const schoolLogoUrl = headerVisible ? (tpl?.schoolLogoUrl || '/logo.png') : null;
  const watermarkEnabled = tpl?.watermark?.enabled !== false;
  const watermarkLogoUrl = watermarkEnabled ? (tpl?.watermark?.logoUrl || tpl?.schoolLogoUrl || '/logo.png') : null;

  const [schoolLogoDataUrl, watermarkLogoDataUrl] = await Promise.all([
    schoolLogoUrl ? loadTemplateImageAsDataUrl(schoolLogoUrl) : Promise.resolve(null),
    watermarkLogoUrl
      ? watermarkLogoUrl === schoolLogoUrl
        ? loadTemplateImageAsDataUrl(schoolLogoUrl)
        : loadTemplateImageAsDataUrl(watermarkLogoUrl)
      : Promise.resolve(null),
  ]);

  return buildReportCardPdf(student, templateOverride, {
    schoolLogoDataUrl,
    watermarkLogoDataUrl,
  });
}
