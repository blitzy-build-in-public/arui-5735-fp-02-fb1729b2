import type { ReactElement } from 'react';
import Link from 'next/link';

import { cn } from '@/lib/cn';

/**
 * Classes of an end control that has a destination: the token set of `Button`'s `secondary`
 * variant at size `sm`, so page navigation matches every other secondary action in the product.
 */
const linkClasses =
  'inline-flex items-center justify-center gap-2 rounded-lg border border-border-strong bg-surface px-3 py-1.5 text-sm font-medium text-text transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface';

/** Classes of an end control with nowhere to go: muted, no hover state and not focusable. */
const disabledClasses =
  'inline-flex items-center justify-center rounded-lg border border-border bg-surface px-3 py-1.5 text-sm font-medium text-text-muted';

/** Props of {@link Pagination}: the current page, the page count and the href builder. */
export type PaginationProps = {
  page: number;
  pageCount: number;
  buildHref: (page: number) => string;
  className?: string;
};

/**
 * Renders previous/next page navigation as real anchors, so paged lists stay server-rendered and
 * every page has a shareable URL.
 *
 * `buildHref(page)` builds every href, which keeps the URL scheme — filter and sort state included
 * — in the page that owns it rather than in this primitive. Nothing renders when `pageCount` is 1
 * or less, because a single page needs no navigation. An end control with no destination renders
 * an inert `<span aria-disabled="true">` rather than a link, so it is never focusable and never
 * points at page zero; the "Page N of M" readout states the position as text. Because `buildHref`
 * is a function prop, this component must only be rendered from a Server Component — importing it
 * into a client component would attempt to serialize the callback across the request boundary.
 */
export function Pagination({
  page,
  pageCount,
  buildHref,
  className,
}: PaginationProps): ReactElement | null {
  if (pageCount <= 1) {
    return null;
  }

  return (
    <nav aria-label="Pagination" className={cn('flex items-center justify-between gap-2', className)}>
      {page > 1 ? (
        <Link
          href={buildHref(page - 1)}
          rel="prev"
          aria-label="Previous page"
          className={linkClasses}
        >
          Previous
        </Link>
      ) : (
        <span aria-disabled="true" className={disabledClasses}>
          Previous
        </span>
      )}
      <span className="text-sm text-text-muted">{`Page ${page} of ${pageCount}`}</span>
      {page < pageCount ? (
        <Link href={buildHref(page + 1)} rel="next" aria-label="Next page" className={linkClasses}>
          Next
        </Link>
      ) : (
        <span aria-disabled="true" className={disabledClasses}>
          Next
        </span>
      )}
    </nav>
  );
}
