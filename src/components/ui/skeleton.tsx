import type { ReactElement } from 'react';

import { cn } from '@/lib/cn';

export type SkeletonProps = {
  className?: string;
};

// Decorative loading placeholder whose size and shape come from the caller's `className`.
/**
 * Renders an `aria-hidden` pulse block as a loading placeholder. It is purely decorative and
 * carries no text or status role, so assistive technology ignores it; a caller that shows a
 * skeleton alongside real content keeps that content accessible. Callers size and shape the
 * block through `className` (for example `h-4 w-full` or `h-16 w-16 rounded-full`), which merges
 * last so it overrides the default radius and spacing utilities.
 */
export function Skeleton({ className }: SkeletonProps): ReactElement {
  return (
    <div aria-hidden="true" className={cn('animate-pulse rounded bg-surface-muted', className)} />
  );
}
