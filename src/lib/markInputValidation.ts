/**
 * Authoritative Marks Input Editing & Validation Helper
 * Shared by Standalone (ManualEntryTab) and Connected (ResultPreparationTab) mark entry grids.
 *
 * Guarantees:
 * - Numeric zero ('0') is a valid mark and never gets stuck on Backspace/Delete.
 * - Temporary empty editing state ('') is preserved as MISSING and never coerced to '0'.
 * - Decimals (e.g. 26.25, 0.5) are supported naturally during typing ('26.' -> '26.25').
 * - Negative numbers, values > maxMarks, and malformed strings are rejected cleanly.
 * - 'AB' (Absent) can be entered or cleared via keyboard or checkbox without fighting the user.
 */

export interface MarkCellEditResult {
  accept: boolean;
  displayValue: string;
  isAbsent: boolean;
  error: string | null;
}

export function parseMarkCellInput(
  rawVal: string,
  maxMarks: number,
  wasAbsent: boolean = false
): MarkCellEditResult {
  const safeMax = Number.isFinite(maxMarks) && maxMarks > 0 ? maxMarks : 100;

  // 1. Empty string is ALWAYS allowed (preserves temporary empty editing state & MISSING distinct from 0)
  if (rawVal === '') {
    return { accept: true, displayValue: '', isAbsent: false, error: null };
  }

  // 2. If cell was previously 'AB' and user edited it (Backspace/Delete/typing over it)
  if (wasAbsent) {
    const trimmed = rawVal.trim().toUpperCase();
    if (trimmed === '' || trimmed === 'A' || trimmed === 'B') {
      // Backspace or Delete on 'AB' clears Absent cleanly back to empty
      return { accept: true, displayValue: '', isAbsent: false, error: null };
    }
    if (trimmed === 'AB') {
      return { accept: true, displayValue: '', isAbsent: true, error: null };
    }
    // If user typed digits over 'AB', strip 'AB' prefix/suffix if present and validate numeric entry
    const strippedAb = rawVal.replace(/AB/gi, '').trim();
    if (strippedAb !== rawVal) {
      return parseMarkCellInput(strippedAb, safeMax, false);
    }
  }

  const trimmed = rawVal.trim();

  // 3. Explicit Absent entry ('AB' / 'ab') or transient first letter ('A' / 'a') while typing 'AB'
  if (/^ab$/i.test(trimmed)) {
    return { accept: true, displayValue: '', isAbsent: true, error: null };
  }
  if (/^a$/i.test(trimmed)) {
    return { accept: true, displayValue: 'A', isAbsent: false, error: null };
  }

  // 4. Reject negative signs immediately
  if (rawVal.includes('-')) {
    return {
      accept: false,
      displayValue: rawVal,
      isAbsent: false,
      error: 'Marks cannot be negative.'
    };
  }

  // 5. Reject any non-numeric characters (letters other than AB workflow, symbols, spaces)
  if (/[^0-9.]/.test(trimmed)) {
    return {
      accept: false,
      displayValue: rawVal,
      isAbsent: false,
      error: 'Enter a valid numeric mark or AB.'
    };
  }

  // 6. Reject multiple decimal points (e.g. "12.3.4" or "..")
  const dotCount = (trimmed.match(/\./g) || []).length;
  if (dotCount > 1) {
    return {
      accept: false,
      displayValue: rawVal,
      isAbsent: false,
      error: 'Enter a valid decimal number.'
    };
  }

  // 7. Allow transient "." while typing ".5" -> normalize gently on blur
  if (trimmed === '.') {
    return { accept: true, displayValue: '0.', isAbsent: false, error: null };
  }

  // 8. Normalize multi-leading zeros like "025" -> "25", while preserving "0" and "0." and "0.5"
  let normalized = trimmed.replace(/^0+(?=\d)/, '');
  if (normalized === '') normalized = '0';

  // 9. Numeric range validation (0 <= num <= maxMarks)
  const numericVal = Number(normalized);
  if (!Number.isFinite(numericVal) || Number.isNaN(numericVal)) {
    return {
      accept: false,
      displayValue: rawVal,
      isAbsent: false,
      error: 'Invalid numeric mark.'
    };
  }
  if (numericVal < 0) {
    return {
      accept: false,
      displayValue: rawVal,
      isAbsent: false,
      error: 'Marks cannot be negative.'
    };
  }
  if (numericVal > safeMax) {
    return {
      accept: false,
      displayValue: rawVal,
      isAbsent: false,
      error: `Mark cannot exceed full marks (${safeMax}).`
    };
  }

  return {
    accept: true,
    displayValue: normalized,
    isAbsent: false,
    error: null
  };
}

/**
 * Normalizes a cell string on blur/commit without ever converting empty '' into '0'.
 */
export function finalizeMarkCellValue(rawVal: string, maxMarks: number): string {
  const trimmed = String(rawVal ?? '').trim();
  if (trimmed === '' || /^a$/i.test(trimmed)) {
    return '';
  }
  // Remove dangling trailing decimal point (e.g. "26." -> "26", "0." -> "0")
  let cleaned = trimmed.endsWith('.') ? trimmed.slice(0, -1) : trimmed;
  if (cleaned === '') return '';
  cleaned = cleaned.replace(/^0+(?=\d)/, '');
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 0 || num > maxMarks) {
    return '';
  }
  return cleaned;
}

/**
 * Determines whether ArrowLeft / ArrowRight should jump to an adjacent spreadsheet cell
 * instead of moving the text cursor inside the current input.
 */
export function shouldAllowArrowCellJump(
  key: string,
  selectionStart: number | null,
  selectionEnd: number | null,
  valueLength: number
): boolean {
  if (selectionStart === null || selectionEnd === null) return true;
  if (selectionStart !== selectionEnd) return false;
  if (key === 'ArrowLeft') return selectionStart === 0;
  if (key === 'ArrowRight') return selectionEnd === valueLength;
  return false;
}
