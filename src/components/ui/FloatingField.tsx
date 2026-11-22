'use client';

import React, { forwardRef, useId, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';

/** Reusable 4-edge clockwise animated outline overlay for focused fields */
export function BorderTrace() {
  return (
    <span className="floating-border-trace" aria-hidden="true">
      <span className="fbt-top" />
      <span className="fbt-right" />
      <span className="fbt-bottom" />
      <span className="fbt-left" />
    </span>
  );
}

export interface FloatingInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'placeholder'> {
  label: string;
  error?: string;
  hint?: string;
  /** Parent background behind the top notch: 'surface' (cards/modals) or 'paper' */
  surface?: 'surface' | 'paper';
  /** Right-aligned counter or badge shown above/inside */
  trailing?: React.ReactNode;
  /** Show eye toggle when type="password" (defaults to true) */
  passwordToggle?: boolean;
}

/**
 * Animated border-notched floating-label input with clockwise perimeter outline-fill animation
 * on focus, autofill support, and built-in password visibility toggle.
 */
export const FloatingInput = forwardRef<HTMLInputElement, FloatingInputProps>(
  function FloatingInput(
    {
      label,
      error,
      hint,
      surface = 'surface',
      trailing,
      passwordToggle = true,
      type = 'text',
      id: providedId,
      className = '',
      disabled,
      readOnly,
      ...rest
    },
    ref
  ) {
    const autoId = useId();
    const id = providedId || autoId;
    const [showPassword, setShowPassword] = useState(false);

    const isPassword = type === 'password';
    const effectiveType = isPassword && showPassword ? 'text' : type;
    const hasEyeToggle = isPassword && passwordToggle;

    return (
      <div className="w-full">
        <div
          className="floating-field"
          data-surface={surface}
          data-floated={readOnly ? 'true' : undefined}
          data-error={error ? 'true' : undefined}
        >
          <input
            ref={ref}
            id={id}
            type={effectiveType}
            placeholder=" "
            disabled={disabled}
            readOnly={readOnly}
            aria-invalid={error ? true : undefined}
            className={`floating-input ${hasEyeToggle ? '!pr-11' : ''} ${
              trailing && !hasEyeToggle ? '!pr-16' : ''
            } ${
              error ? '!border-status-danger/60' : ''
            } ${
              disabled || readOnly ? 'opacity-70 cursor-not-allowed' : ''
            } ${className}`}
            {...rest}
          />
          <BorderTrace />
          <label htmlFor={id} className="floating-label">
            {label}
          </label>

          {hasEyeToggle && (
            <button
              type="button"
              onClick={() => setShowPassword((s) => !s)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
              tabIndex={-1}
              className="absolute right-2 top-1/2 -translate-y-1/2 z-[2] h-8 w-8 inline-flex items-center justify-center rounded-[2px] text-slate hover:text-signal hover:bg-signal-dim/60 transition-colors cursor-pointer"
            >
              {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          )}

          {trailing && !hasEyeToggle && (
            <div className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 z-[2]">
              {trailing}
            </div>
          )}
        </div>

        {error && (
          <p className="mt-1.5 font-display text-xs text-status-danger">{error}</p>
        )}
        {!error && hint && (
          <p className="mt-1.5 font-serif text-xs text-slate">{hint}</p>
        )}
      </div>
    );
  }
);

export interface FloatingSelectProps
  extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label: string;
  error?: string;
  surface?: 'surface' | 'paper';
}

/** Animated border-notched floating-label select with clockwise perimeter outline-fill on focus. */
export const FloatingSelect = forwardRef<HTMLSelectElement, FloatingSelectProps>(
  function FloatingSelect(
    { label, error, surface = 'surface', id: providedId, className = '', children, ...rest },
    ref
  ) {
    const autoId = useId();
    const id = providedId || autoId;

    return (
      <div className="w-full">
        <div
          className="floating-field"
          data-surface={surface}
          data-floated="true"
          data-error={error ? 'true' : undefined}
        >
          <select
            ref={ref}
            id={id}
            aria-invalid={error ? true : undefined}
            className={`floating-input cursor-pointer ${
              error ? '!border-status-danger/60' : ''
            } ${className}`}
            {...rest}
          >
            {children}
          </select>
          <BorderTrace />
          <label htmlFor={id} className="floating-label">
            {label}
          </label>
        </div>
        {error && (
          <p className="mt-1.5 font-display text-xs text-status-danger">{error}</p>
        )}
      </div>
    );
  }
);
