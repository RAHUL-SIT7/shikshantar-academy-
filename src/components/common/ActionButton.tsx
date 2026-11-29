import React from 'react';
import { Loader2, CheckCircle2, RotateCcw } from 'lucide-react';

export type ActionButtonVariant =
  | 'primary'
  | 'secondary'
  | 'danger'
  | 'success'
  | 'ghost'
  | 'icon';

export type ActionButtonSize = 'xs' | 'sm' | 'md' | 'lg';
export type ActionButtonStatus = 'idle' | 'loading' | 'success' | 'error';

export interface ActionButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ActionButtonVariant;
  size?: ActionButtonSize;
  loading?: boolean;
  loadingText?: string;
  status?: ActionButtonStatus;
  successText?: string;
  errorText?: string;
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
}

const VARIANT_CLASSES: Record<ActionButtonVariant, string> = {
  primary: 'erp-btn-primary',
  secondary: 'erp-btn-secondary',
  danger: 'erp-btn-danger',
  success: 'erp-btn-success',
  ghost: 'erp-btn-ghost',
  icon: 'erp-btn-icon',
};

const SIZE_CLASSES: Record<ActionButtonSize, string> = {
  xs: 'px-2.5 py-1 text-xs rounded-lg gap-1.5',
  sm: 'px-3 py-1.5 text-xs rounded-lg gap-1.5',
  md: 'px-4 py-2 text-sm rounded-xl gap-2',
  lg: 'px-5 py-3 text-sm rounded-xl gap-2',
};

export const ActionButton = React.forwardRef<HTMLButtonElement, ActionButtonProps>(
  (
    {
      variant = 'primary',
      size = 'md',
      loading = false,
      loadingText,
      status = 'idle',
      successText,
      errorText,
      leftIcon,
      rightIcon,
      disabled,
      className = '',
      children,
      onClick,
      type = 'button',
      ...rest
    },
    ref
  ) => {
    const isLoading = loading || status === 'loading';
    const isDisabled = Boolean(disabled || isLoading);
    const effectiveState: ActionButtonStatus = isLoading ? 'loading' : status;

    const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
      if (isDisabled) {
        e.preventDefault();
        return;
      }
      onClick?.(e);
    };

    const sizeClass = variant === 'icon' ? 'p-2 rounded-xl' : SIZE_CLASSES[size];

    return (
      <button
        ref={ref}
        type={type}
        disabled={isDisabled}
        aria-busy={isLoading || undefined}
        data-btn-variant={variant}
        data-btn-state={effectiveState}
        onClick={handleClick}
        className={`erp-btn ${VARIANT_CLASSES[variant]} ${sizeClass} ${
          effectiveState === 'success' ? 'erp-btn-state-success' : ''
        } ${effectiveState === 'error' ? 'erp-btn-state-error' : ''} ${className}`.trim()}
        {...rest}
      >
        {isLoading ? (
          <>
            <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
            <span>{loadingText || children}</span>
          </>
        ) : effectiveState === 'success' && successText ? (
          <>
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{successText}</span>
          </>
        ) : effectiveState === 'error' && errorText ? (
          <>
            <RotateCcw className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{errorText}</span>
          </>
        ) : (
          <>
            {leftIcon}
            {children}
            {rightIcon}
          </>
        )}
      </button>
    );
  }
);

ActionButton.displayName = 'ActionButton';
export default ActionButton;
