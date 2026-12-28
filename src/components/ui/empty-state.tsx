import type { ReactElement, ReactNode } from 'react';

import { cn } from '@/lib/cn';

/** Props of `EmptyState`: the message pair plus an optional caller-supplied action node. */
export type EmptyStateProps = {
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
};

/**
 * Shared empty-state block for the empty cart, no orders, no search results and no disputes.
 *
 * `title` renders as a paragraph rather than a heading, because an empty state usually sits inside a
 * section that already carries one and must not disturb the heading outline. `description` renders
 * only when supplied, in the muted token colour. `action` is caller-supplied (typically a `Button`
 * wrapping a `Link`), centred beneath the message and rendered only when supplied.
 */
export function EmptyState({ title, description, action, className }: EmptyStateProps): ReactElement {
  return (
    <div
      className={cn(
        'rounded-lg border border-border bg-surface-muted px-6 py-10 text-center',
        className,
      )}
    >
      <p className="text-lg font-medium text-text">{title}</p>
      {description ? <p className="mt-1 text-sm text-text-muted">{description}</p> : null}
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}
