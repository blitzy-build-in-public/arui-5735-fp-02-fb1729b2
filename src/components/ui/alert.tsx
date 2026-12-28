/**
 * Alert — the product's only inline feedback surface: a tone-tinted message box (there is no toast
 * system, so every form result and warning renders through this component).
 */
import type { ReactElement, ReactNode } from 'react';

import { cn } from '@/lib/cn';

/** The four semantic tones an `Alert` can carry. */
export type AlertTone = 'info' | 'success' | 'warning' | 'danger';

/** Props of `Alert`: the message tone, an optional title, the body and a container class override. */
export type AlertProps = {
  tone?: AlertTone;
  title?: string;
  children?: ReactNode;
  className?: string;
};

/** Surface and text colours per tone: the tone's 50 background with its 700 text. */
const toneSurface: Record<AlertTone, string> = {
  info: 'bg-info-50 text-info-700',
  success: 'bg-success-50 text-success-700',
  warning: 'bg-warning-50 text-warning-700',
  danger: 'bg-danger-50 text-danger-700',
};

/** Accent bar colour per tone, drawn on the inner wrapper so the outer hairline border survives. */
const toneAccent: Record<AlertTone, string> = {
  info: 'border-l-info-700',
  success: 'border-l-success-700',
  warning: 'border-l-warning-700',
  danger: 'border-l-danger-700',
};

/**
 * Renders a tone-tinted inline message box — the product's only feedback surface.
 *
 * Tones: `info` (default), `success`, `warning` and `danger`. The `danger` tone carries
 * `role="alert"` so assistive technology interrupts and announces it immediately; the other three
 * carry `role="status"` for a polite announcement. `title`, when given, renders in a `<p>` above the
 * children rather than in a heading element, so an alert inside a form cannot disturb the page's
 * heading outline. Because this component is the only feedback surface — there is no toast system
 * — callers must render form results, publish-prerequisite lists, stock refusals and transfer
 * warnings through it inline in the page or form.
 *
 * The tone accent bar lives on an inner wrapper rather than on the outer container: `border-border`
 * and a side colour such as `border-l-info-700` resolve against the same border-colour group in
 * tailwind-merge, which would silently drop the container's hairline border.
 */
export function Alert({ tone = 'info', title, children, className }: AlertProps): ReactElement {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn(
        'rounded-lg border border-border px-4 py-3 text-sm',
        toneSurface[tone],
        className,
      )}
    >
      <div className={cn('border-l-4 pl-3', toneAccent[tone])}>
        {title ? <p className="font-medium">{title}</p> : null}
        {children}
      </div>
    </div>
  );
}
