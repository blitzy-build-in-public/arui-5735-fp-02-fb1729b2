import { forwardRef } from 'react';
import type { ReactElement, ReactNode, SelectHTMLAttributes } from 'react';
import { ChevronDown } from 'lucide-react';

import { cn } from '@/lib/cn';
import { Label } from '@/components/ui/label';

export type SelectProps = {
  id: string;
  label: string;
  error?: string;
  hint?: string;
  labelHidden?: boolean;
  children?: ReactNode;
  className?: string;
} & Omit<SelectHTMLAttributes<HTMLSelectElement>, 'id'>;

/**
 * Renders the shared select field primitive around a native `<select>`: the browser supplies
 * keyboard and mobile behaviour, so no custom listbox exists here.
 *
 * - `id` is required and caller-supplied, because the component renders from Server Components
 *   and stays hook-free; it names the control the `Label` points at and prefixes the hint and
 *   error ids. `label` is that label's text, and `labelHidden` adds `sr-only` so the control is
 *   still named for assistive technology while visually unlabelled.
 * - `children` are the `<option>` elements of the native select.
 * - `hint` and `error` render below the control and are wired through `aria-describedby`; `error`
 *   also sets `aria-invalid` and swaps the border to `border-danger-600`.
 * - `required` is forwarded to both the `Label` and the `<select>`, so the requirement is announced
 *   once by the control; the remaining native props (`name`, `value`, `defaultValue`, `disabled`,
 *   `onChange`, `data-*`) pass through unchanged.
 * - `className` styles the wrapper element, which is the outermost node.
 */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { id, label, error, hint, labelHidden = false, children, className, required, ...rest },
  ref,
): ReactElement {
  const describedBy =
    [hint ? `${id}-hint` : null, error ? `${id}-error` : null]
      .filter((v): v is string => v !== null)
      .join(' ') || undefined;

  const controlClasses = cn(
    'block w-full rounded-lg border bg-surface px-3 py-2 text-text placeholder:text-text-muted appearance-none pr-10',
    error ? 'border-danger-600' : 'border-border-strong enabled:hover:border-text-muted',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:bg-surface-muted disabled:opacity-60',
  );

  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <Label htmlFor={id} required={required} className={labelHidden ? 'sr-only' : undefined}>
        {label}
      </Label>
      <div className="relative">
        <select
          ref={ref}
          id={id}
          required={required}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={controlClasses}
          {...rest}
        >
          {children}
        </select>
        <ChevronDown
          aria-hidden="true"
          className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted"
        />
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

Select.displayName = 'Select';
