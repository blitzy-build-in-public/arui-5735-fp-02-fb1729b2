import type { LabelHTMLAttributes, ReactElement } from 'react';

import { cn } from '@/lib/cn';

export type LabelProps = {
  htmlFor?: string;
  required?: boolean;
  className?: string;
} & LabelHTMLAttributes<HTMLLabelElement>;

/**
 * Field label primitive that names the control it is bound to through `htmlFor`.
 *
 * `required` draws the visual marker only: the asterisk is `aria-hidden` because the
 * labelled control carries its own `required` attribute, which is what assistive
 * technology reads, so the requirement is not announced twice.
 */
export function Label({
  htmlFor,
  required = false,
  children,
  className,
  ...rest
}: LabelProps): ReactElement {
  return (
    <label htmlFor={htmlFor} {...rest} className={cn('text-sm font-medium text-text', className)}>
      {children}
      {required ? <span aria-hidden="true" className="text-danger-700"> *</span> : null}
    </label>
  );
}
