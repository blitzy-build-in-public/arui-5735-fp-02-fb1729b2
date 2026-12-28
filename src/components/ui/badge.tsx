import type { ReactElement, ReactNode } from 'react';

import { cn } from '@/lib/cn';

/** The five semantic tones a status chip can take. */
export type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info';

/** Props of {@link Badge}: a tone, an optional decorative icon, the status label and a class override. */
export type BadgeProps = {
  /** Semantic tone; defaults to `neutral`. */
  tone?: BadgeTone;
  /** Decorative icon rendered before the label inside an `aria-hidden` wrapper. */
  icon?: ReactNode;
  /** Status label text — the badge's meaning; never leave a badge colour-only. */
  children: ReactNode;
  /** Caller class list, appended last so it can override the tone's utilities. */
  className?: string;
};

const BASE_CLASSES = 'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-sm font-medium';

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: 'bg-surface-muted text-text-muted',
  success: 'bg-success-50 text-success-700',
  warning: 'bg-warning-50 text-warning-700',
  danger: 'bg-danger-50 text-danger-700',
  info: 'bg-info-50 text-info-700',
};

/**
 * Small status chip for order state, product status and transfer status.
 *
 * Supports five tones — `neutral`, `success`, `warning`, `danger` and `info` — each pairing a 50
 * shade background with the 700 shade text of the same tone. The `children` are the status label
 * and carry the meaning: callers pass text such as `PENDING`, `SHIPPED`, `DELIVERED`, `REFUNDED`,
 * `TRANSFERRED`, `REVERSAL_FAILED`, `Out of stock`, `Draft` or `Active`, so status is never
 * conveyed by colour alone. The optional `icon` renders before that label inside an
 * `aria-hidden="true"` wrapper, which marks it decorative — a glyph on its own never states the
 * status.
 */
export function Badge({ tone = 'neutral', icon, children, className }: BadgeProps): ReactElement {
  return (
    <span className={cn(BASE_CLASSES, TONE_CLASSES[tone], className)}>
      {icon ? (
        <span
          aria-hidden="true"
          className="inline-flex h-3.5 w-3.5 items-center justify-center"
        >
          {icon}
        </span>
      ) : null}
      {children}
    </span>
  );
}
