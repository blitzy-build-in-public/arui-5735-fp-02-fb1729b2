import { forwardRef } from 'react';
import type { InputHTMLAttributes, ReactElement } from 'react';

import { Label } from '@/components/ui/label';
import { cn } from '@/lib/cn';

export type CheckboxProps = {
  id: string;
  label: string;
  error?: string;
  hint?: string;
  labelHidden?: boolean;
  className?: string;
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'type'>;

/**
 * Checkbox — the checkbox field primitive: a native checkbox followed by its `Label`, with an
 * optional `hint` and `error` rendered beneath the row.
 *
 * - The input renders before its label inside a `flex items-start gap-2` row, so clicking the
 *   label text toggles the control.
 * - `id` is required and caller-supplied: this primitive is rendered from Server Components and
 *   uses no hooks, so the caller owns the id that binds the label, the hint and the error
 *   paragraph to the input.
 * - The browser paints the checked glyph itself, so `accent-brand-600` sets the `accent-color`
 *   that themes it, and `rounded-lg` is the control radius shared with `Button`, `Input`,
 *   `Textarea` and `Select`.
 * - `aria-invalid` follows `error`, and `aria-describedby` lists whichever of `${id}-hint` and
 *   `${id}-error` are rendered; the error paragraph carries `role="alert"`.
 * - `labelHidden` adds `sr-only` to the label for a control already named by surrounding content.
 * - `className` styles the wrapper element and is merged last, so a caller overrides any utility.
 * - Native props (`name`, `value`, `checked`, `defaultChecked`, `disabled`, `onChange`, `data-*`)
 *   pass through to the input unchanged; `required` reaches both the input and `Label`, which
 *   draws the visual marker only.
 */
export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(function Checkbox(
  { id, label, error, hint, labelHidden = false, className, required, ...rest },
  ref,
): ReactElement {
  const describedBy =
    [hint ? `${id}-hint` : null, error ? `${id}-error` : null]
      .filter((value): value is string => value !== null)
      .join(' ') || undefined;

  const inputClasses = cn(
    'h-4 w-4 shrink-0 rounded-lg border accent-brand-600',
    error ? 'border-danger-600' : 'border-border-strong enabled:hover:border-text-muted',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-60',
  );

  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <div className="flex items-start gap-2">
        <input
          ref={ref}
          id={id}
          type="checkbox"
          required={required}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={inputClasses}
          {...rest}
        />
        <Label htmlFor={id} required={required} className={labelHidden ? 'sr-only' : undefined}>
          {label}
        </Label>
      </div>
      {hint ? (
        <p id={`${id}-hint`} className="text-sm text-text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-sm text-danger-700">
          {error}
        </p>
      ) : null}
    </div>
  );
});

Checkbox.displayName = 'Checkbox';
