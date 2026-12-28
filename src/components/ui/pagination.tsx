import type { ReactElement } from 'react';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';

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
 * or less, because a single page needs no navigation. Both ends are `Button`s at variant
 * `secondary`, size `sm`: an end with a destination renders `Button` with `asChild` around the
 * `next/link` anchor, and an end with no destination renders a disabled `Button`, so the token set
 * and the hover, active, focus-visible and disabled states come from the primitive and an inert
 * end is never focusable and never points at page zero. The "Page N of M" readout states the
 * position as text. Because `buildHref` is a function prop, this component must only be rendered
 * from a Server Component — importing it into a client component would attempt to serialize the
 * callback across the request boundary.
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
        <Button asChild variant="secondary" size="sm">
          <Link href={buildHref(page - 1)} rel="prev" aria-label="Previous page">
            Previous
          </Link>
        </Button>
      ) : (
        <Button variant="secondary" size="sm" disabled>
          Previous
        </Button>
      )}
      <span className="text-sm text-text-muted">{`Page ${page} of ${pageCount}`}</span>
      {page < pageCount ? (
        <Button asChild variant="secondary" size="sm">
          <Link href={buildHref(page + 1)} rel="next" aria-label="Next page">
            Next
          </Link>
        </Button>
      ) : (
        <Button variant="secondary" size="sm" disabled>
          Next
        </Button>
      )}
    </nav>
  );
}
