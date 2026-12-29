import type { ReactElement, ReactNode } from 'react';

import { cn } from '@/lib/cn';

/** Heading level an empty state's title renders at, independent of the title's text size. */
export type EmptyStateHeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

/** Props of `EmptyState`: the message pair plus an optional caller-supplied action node. */
export type EmptyStateProps = {
  title: string;
  description?: string;
  action?: ReactNode;
  headingLevel?: EmptyStateHeadingLevel;
  className?: string;
};

/** Static tag map: a lookup keeps the rendered tag a known element type under strict indexing. */
const headingTags: Record<EmptyStateHeadingLevel, 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'> = {
  1: 'h1',
  2: 'h2',
  3: 'h3',
  4: 'h4',
  5: 'h5',
  6: 'h6',
};

/** Title typography shared by the paragraph and heading renderings, so the level never sizes it. */
const TITLE_CLASSES = 'text-lg font-medium text-text';

/**
 * Shared empty-state block for the empty cart, no orders, no search results and no disputes.
 *
 * `title` renders as a paragraph by default rather than a heading, because an empty state usually
 * sits inside a section that already carries one and must not disturb the heading outline. A caller
 * that renders the empty state as its whole page supplies `headingLevel`, and the title renders as
 * that heading element with the same class string, its level independent of its text size.
 * `description` renders only when supplied, in the muted token colour. `action` is caller-supplied
 * (typically a `Button` wrapping a `Link`), centred beneath the message and rendered only when
 * supplied.
 */
export function EmptyState({
  title,
  description,
  action,
  headingLevel,
  className,
}: EmptyStateProps): ReactElement {
  const TitleHeading = headingLevel === undefined ? null : headingTags[headingLevel];

  return (
    <div
      className={cn(
        'rounded-lg border border-border bg-surface-muted px-6 py-10 text-center',
        className,
      )}
    >
      {TitleHeading ? (
        <TitleHeading className={TITLE_CLASSES}>{title}</TitleHeading>
      ) : (
        <p className={TITLE_CLASSES}>{title}</p>
      )}
      {description ? <p className="mt-1 text-sm text-text-muted">{description}</p> : null}
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}
