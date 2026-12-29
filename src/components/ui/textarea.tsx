/**
 * Textarea — the shared multi-line text field primitive: a labelled native `<textarea>` with an
 * optional hint and error line wired to it through `aria-describedby`.
 */
import { forwardRef } from 'react';
import type { ReactElement, TextareaHTMLAttributes } from 'react';

import { Label } from '@/components/ui/label';
import { cn } from '@/lib/cn';

/** Props of `Textarea`: the shared field contract plus the native textarea attributes. */
export type TextareaProps = {
  id: string;
  label: string;
  error?: string;
  hint?: string;
  labelHidden?: boolean;
  className?: string;
} & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'id'>;

/**
 * Renders a labelled native `<textarea>` with an optional hint and error line.
 *
 * - `id` is required and caller-supplied: the primitive renders from Server Components and uses
 *   no hooks, so it cannot mint an id itself. The label (`htmlFor`), the hint paragraph
 *   (`${id}-hint`), the error paragraph (`${id}-error`) and the control's `aria-invalid` /
 *   `aria-describedby` all derive from it.
 * - `label` names the control; `labelHidden` moves it to `sr-only` where visible copy already
 *   names the field. `required` comes from the native props and is both forwarded to the control
 *   and passed to `Label` for its decorative asterisk.
 * - `hint` renders a muted paragraph and joins `aria-describedby`; `error` renders a `role="alert"`
 *   paragraph, joins `aria-describedby`, sets `aria-invalid="true"` and switches the border to the
 *   danger shade.
 * - `rows` defaults to 4, with a `min-h-24` floor so a small row count or a manual resize cannot
 *   collapse the field.
 * - `className` styles the wrapper element (the outermost node) so callers set width, flex or
 *   margin there; every other native prop (`name`, `value`, `defaultValue`, `placeholder`,
 *   `maxLength`, `onChange`, `data-*`) passes through to the `<textarea>` unchanged.
 * - The value is plain text: there is no rich-text editor and no HTML rendering of the content
 *   (AAP 0.5.4), which keeps product descriptions, shop about text and review bodies free of an
 *   injection surface.
 */
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { id, label, error, hint, labelHidden = false, className, rows, required, ...rest },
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
      <textarea
        ref={ref}
        id={id}
        rows={rows ?? 4}
        required={required}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={cn(
          'block w-full min-h-24 rounded-lg border bg-surface px-3 py-2 text-text placeholder:text-text-muted',
          error ? 'border-danger-600' : 'border-border-strong enabled:hover:border-text-muted',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:bg-surface-muted disabled:opacity-60',
        )}
        {...rest}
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

Textarea.displayName = 'Textarea';
