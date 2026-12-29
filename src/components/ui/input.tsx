import { forwardRef } from 'react';
import type { InputHTMLAttributes, ReactElement } from 'react';

import { Label } from '@/components/ui/label';
import { cn } from '@/lib/cn';

/** Props of {@link Input}: the field identity, its label, its messages and the native input attributes. */
export type InputProps = {
  /** Field id, supplied by the caller; the hint and error ids are derived from it. */
  id: string;
  /** Visible label text, or assistive-technology-only text when `labelHidden` is set. */
  label: string;
  /** Validation message; renders the alert paragraph and switches the border to the danger tone. */
  error?: string;
  /** Helper text rendered between the control and the error message. */
  hint?: string;
  /** Keeps the label for assistive technology but hides it visually with `sr-only`. */
  labelHidden?: boolean;
  /** Caller class list for the wrapper element, appended last so it can override layout utilities. */
  className?: string;
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'id'>;

/**
 * Control utilities: full-width block layout on the surface token, the shared `rounded-lg` radius
 * that `Button` also uses, the focus-visible ring every interactive primitive in this folder
 * carries verbatim, and the disabled treatment that stops an uneditable field from looking
 * editable: the same `disabled:opacity-60` step `Button` uses, with the muted surface and a
 * not-allowed cursor in place of its `pointer-events-none`.
 */
const CONTROL_CLASSES =
  'block w-full rounded-lg border bg-surface px-3 py-2 text-text placeholder:text-text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:bg-surface-muted disabled:opacity-60';

// Text field primitive: label, control, hint and error rendered as one unit.
/**
 * Renders a labelled single-line text input with its hint and validation error.
 *
 * - `id` is required and caller-supplied: the primitive calls no hook and generates no id of its
 *   own, so it renders unchanged from a Server Component, and the caller owns the id that
 *   `<label htmlFor>` targets.
 * - The primitive renders its own `Label`, `hint` and `error` and derives the aria wiring from
 *   `id`: `error` sets `aria-invalid="true"`, and `aria-describedby` lists `${id}-hint` then
 *   `${id}-error` for whichever of the two is present, so assistive technology reads the messages
 *   in the order they appear. The error paragraph carries `role="alert"` so a validation message
 *   arriving after submit is announced.
 * - `required` is forwarded to both `Label` (for its decorative marker) and the control, which is
 *   what assistive technology reads.
 * - `labelHidden` adds `sr-only` to the `Label`, keeping the control named for assistive
 *   technology while hiding the text — used where a search or sort control sits beside a visible
 *   affordance.
 * - `className` styles the wrapper element, not the control: the wrapper is a flex column holding
 *   the label, the input and the messages with the `gap-1` rhythm, so a caller sets width or
 *   margins on it while the control keeps its own full-width token classes.
 * - Every remaining native input attribute (`name`, `type`, `value`, `defaultValue`,
 *   `placeholder`, `min`, `max`, `step`, `inputMode`, `autoComplete`, `onChange`, `data-*`) passes
 *   through to the `<input>` unchanged, and a `ref` resolves to that element.
 */
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { id, label, error, hint, labelHidden = false, className, required, ...rest },
  ref,
): ReactElement {
  const describedBy =
    [hint ? `${id}-hint` : null, error ? `${id}-error` : null]
      .filter((value): value is string => value !== null)
      .join(' ') || undefined;

  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <Label htmlFor={id} required={required} className={labelHidden ? 'sr-only' : undefined}>
        {label}
      </Label>
      <input
        {...rest}
        ref={ref}
        id={id}
        required={required}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={cn(
          CONTROL_CLASSES,
          error ? 'border-danger-600' : 'border-border-strong enabled:hover:border-text-muted',
        )}
      />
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

Input.displayName = 'Input';
