import React, { useState, useEffect } from 'react';

export interface NumericInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'> {
  value: string | number;
  onChange?: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onValueChange?: (numericValue: number, stringValue: string) => void;
  allowDecimals?: boolean;
  maxAmount?: number;
  minAmount?: number;
}

/**
 * Strict Numeric / Currency Input Component for Shikshantar ERP.
 * - Rejects any keystrokes that are not digits 0-9 (or decimal point when allowDecimals=true).
 * - Sanitizes pasted text strictly to digits-only.
 * - Prevents unwanted leading zeros beyond single '0' (e.g. '04000' -> '4000').
 * - Allows natural Backspace/Delete clearing of '0' without snapping back to '0' while typing.
 */
export const NumericInput = React.forwardRef<HTMLInputElement, NumericInputProps>(({
  value,
  onChange,
  onValueChange,
  allowDecimals = false,
  maxAmount,
  minAmount = 0,
  className = '',
  onKeyDown,
  onPaste,
  onFocus,
  onBlur,
  ...restProps
}, ref) => {
  const [isFocused, setIsFocused] = useState(false);
  const [localDraft, setLocalDraft] = useState<string>(() =>
    value === undefined || value === null ? '' : String(value)
  );

  const sanitize = (raw: string | number | undefined | null): string => {
    if (raw === undefined || raw === null) return '';
    let str = String(raw);
    if (allowDecimals) {
      str = str.replace(/[^0-9.]/g, '');
      const parts = str.split('.');
      if (parts.length > 2) {
        str = parts[0] + '.' + parts.slice(1).join('');
      }
      // Strip leading zero before another digit (e.g., "05" -> "5"), preserving "0."
      str = str.replace(/^0+(?=\d)/, '');
    } else {
      str = str.replace(/[^0-9]/g, '');
      if (str.length > 1 && str.startsWith('0')) {
        str = str.replace(/^0+/, '');
        if (str === '') str = '0';
      }
    }
    return str;
  };

  useEffect(() => {
    const incomingStr = value === undefined || value === null ? '' : String(value);
    if (!isFocused) {
      setLocalDraft(incomingStr);
    } else {
      // While focused, if user cleared the field to '', keep '' even if parent coerced 0
      if (localDraft === '' && (value === 0 || value === '0')) {
        return;
      }
      if (incomingStr !== localDraft) {
        setLocalDraft(incomingStr);
      }
    }
  }, [value, isFocused]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (
      ['Backspace', 'Tab', 'Enter', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Escape'].includes(e.key) ||
      (e.ctrlKey || e.metaKey)
    ) {
      if (onKeyDown) onKeyDown(e);
      return;
    }

    if (allowDecimals && e.key === '.') {
      const currentVal = String(localDraft || '');
      if (currentVal.includes('.')) {
        e.preventDefault();
        return;
      }
      if (onKeyDown) onKeyDown(e);
      return;
    }

    if (!/^[0-9]$/.test(e.key)) {
      e.preventDefault();
      return;
    }

    if (onKeyDown) {
      onKeyDown(e);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const pastedText = e.clipboardData.getData('text/plain');
    const sanitized = sanitize(pastedText);

    const target = e.currentTarget;
    const start = target.selectionStart || 0;
    const end = target.selectionEnd || 0;
    const currentValue = String(localDraft || '');
    let nextValue = sanitize(currentValue.slice(0, start) + sanitized + currentValue.slice(end));

    if (maxAmount !== undefined && nextValue !== '') {
      const candidateNum = allowDecimals ? parseFloat(nextValue) : parseInt(nextValue, 10);
      if (!isNaN(candidateNum) && candidateNum > maxAmount) {
        return;
      }
    }

    setLocalDraft(nextValue);

    const num = nextValue === '' ? 0 : (allowDecimals ? parseFloat(nextValue) : parseInt(nextValue, 10));
    if (onValueChange) {
      onValueChange(isNaN(num) ? 0 : num, nextValue);
    }

    if (onChange) {
      const syntheticEvent = {
        ...e,
        target: { ...target, value: nextValue },
        currentTarget: { ...target, value: nextValue }
      } as unknown as React.ChangeEvent<HTMLInputElement>;
      onChange(syntheticEvent);
    }

    if (onPaste) {
      onPaste(e);
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    const sanitized = sanitize(raw);

    if (maxAmount !== undefined && sanitized !== '') {
      const candidateNum = allowDecimals ? parseFloat(sanitized) : parseInt(sanitized, 10);
      if (!isNaN(candidateNum) && candidateNum > maxAmount) {
        return;
      }
    }

    setLocalDraft(sanitized);
    const num = sanitized === '' ? 0 : (allowDecimals ? parseFloat(sanitized) : parseInt(sanitized, 10));

    if (onValueChange) {
      onValueChange(isNaN(num) ? 0 : num, sanitized);
    }

    if (onChange) {
      e.target.value = sanitized;
      onChange(e);
    }
  };

  const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    setIsFocused(true);
    if (onFocus) onFocus(e);
  };

  const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    setIsFocused(false);
    const incomingStr = value === undefined || value === null ? '' : String(value);
    if (localDraft === '' && incomingStr !== '') {
      setLocalDraft(incomingStr);
    }
    if (onBlur) onBlur(e);
  };

  const displayValue = isFocused
    ? localDraft
    : (value === undefined || value === null ? '' : String(value));

  return (
    <input
      ref={ref}
      type="text"
      inputMode={allowDecimals ? 'decimal' : 'numeric'}
      pattern={allowDecimals ? '[0-9.]*' : '[0-9]*'}
      value={displayValue}
      onKeyDown={handleKeyDown}
      onPaste={handlePaste}
      onChange={handleChange}
      onFocus={handleFocus}
      onBlur={handleBlur}
      className={`tabular-nums ${className}`}
      {...restProps}
    />
  );
});

NumericInput.displayName = 'NumericInput';

export default NumericInput;
