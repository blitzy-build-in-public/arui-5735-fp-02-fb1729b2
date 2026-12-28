'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { ChangeEvent, ReactElement } from 'react';

import { Select } from '@/components/ui/select';
import { cn } from '@/lib/cn';
import { SEARCH_SORTS, type SearchSort } from '@/lib/validations/search';

/** Props of {@link SortSelect}: the active sort order and a class override merged last. */
export type SortSelectProps = {
  /** Current sort order, seeded from the search page's parsed query so the control agrees with the URL on first render. */
  value: SearchSort;
  /** Caller class list for the select wrapper, appended last so it can override layout utilities. */
  className?: string;
};

/** Label shown for each sort order, keyed by the value the search contract accepts. */
const SORT_LABELS: Record<SearchSort, string> = {
  newest: 'Newest',
  price_asc: 'Price: low to high',
  price_desc: 'Price: high to low',
  rating_desc: 'Rating: highest',
};

/** Sort control for search results that rewrites the URL query on change. */
export function SortSelect({ value, className }: SortSelectProps): ReactElement {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  function handleChange(event: ChangeEvent<HTMLSelectElement>): void {
    const next = new URLSearchParams(searchParams.toString());
    const selected = event.target.value;
    if (selected) next.set('sort', selected);
    else next.delete('sort');
    // A new ordering invalidates the current offset, so the page parameter is dropped.
    next.delete('page');
    const query = next.toString();
    // `replace` keeps sort changes out of the history stack; an empty query yields the bare path.
    router.replace(query ? `${pathname}?${query}` : pathname);
  }

  return (
    <Select
      id="search-sort"
      name="sort"
      label="Sort by"
      labelHidden
      value={value}
      onChange={handleChange}
      className={cn(className)}
    >
      {SEARCH_SORTS.map((sort) => (
        <option key={sort} value={sort}>
          {SORT_LABELS[sort]}
        </option>
      ))}
    </Select>
  );
}
