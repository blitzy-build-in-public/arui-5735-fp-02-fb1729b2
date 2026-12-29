'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { FormEvent, ReactElement } from 'react';

import { Button } from '@/components/ui/button';
import { Card, CardBody } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { cn } from '@/lib/cn';
import { SHIPPING_SPEED_OPTIONS } from '@/lib/constants';
import type { SearchParams } from '@/lib/validations/search';

/** Props of {@link FilterPanel}: the categories to offer, the current search params and a class override. */
export type FilterPanelProps = {
  /** Categories offered in the Category select: the option value is the slug the search filter matches. */
  categories: { id: string; name: string; slug: string }[];
  /** Current search params supplied by the `/search` page; the page, not this form, owns their state. */
  params: SearchParams;
  /** Caller class list for the `Card` wrapper, appended last so it can override layout utilities. */
  className?: string;
};

/** Query keys the filter form submits, in the order the controls render. */
const FILTER_KEYS = ['category', 'minPrice', 'maxPrice', 'minRating', 'shippingSpeed', 'location'] as const;

/**
 * Options of the "Minimum rating" select: the whole 1–5 star scale the search params schema
 * accepts, so every rating a URL can carry has a matching option and the control shows it.
 */
const MIN_RATING_OPTIONS: readonly { value: string; label: string }[] = [1, 2, 3, 4, 5].map(
  (rating) => ({
    value: String(rating),
    label: rating === 1 ? '1 star' : `${rating} stars`,
  }),
);

/**
 * Search filter form for `/search`: a native GET form so the filters apply without JavaScript,
 * enhanced on the client with an App Router navigation that pushes the chosen filters.
 */
export function FilterPanel({ categories, params, className }: FilterPanelProps): ReactElement {
  const router = useRouter();

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const next = new URLSearchParams();
    for (const key of FILTER_KEYS) {
      const raw = data.get(key);
      const value = typeof raw === 'string' ? raw.trim() : '';
      if (value !== '') next.set(key, value);
    }
    if (params.q) next.set('q', params.q);
    next.set('sort', params.sort);
    const query = next.toString();
    router.push(query ? `/search?${query}` : '/search');
  }

  const resetQuery = new URLSearchParams();
  if (params.q) resetQuery.set('q', params.q);
  const resetSearch = resetQuery.toString();
  const resetHref = resetSearch ? `/search?${resetSearch}` : '/search';

  return (
    <Card className={cn(className)}>
      <CardBody>
        {/*
          Two columns only while the card is as wide as the page: from `lg` up the /search page
          puts this panel in one column of its four-column layout, ~190-222px inside the card's
          padding, where more than one track cuts every control and its text to a few characters.
        */}
        <form
          key={JSON.stringify(params)}
          action="/search"
          method="get"
          onSubmit={handleSubmit}
          aria-label="Filter search results"
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1"
        >
          {/*
            A native GET submit filters without JavaScript: the browser builds the /search query
            from the named controls below, and blank controls submit empty values the search-params
            schema reads as absent. The term and a non-default sort are not controls of this form,
            so they travel as hidden fields and keep the context the client path preserves; with
            JavaScript, `handleSubmit` replaces the native submit and reads the six filter controls
            only, so neither hidden field changes the URL it pushes.
          */}
          {params.q ? <input type="hidden" name="q" value={params.q} /> : null}
          {params.sort !== 'newest' ? (
            <input type="hidden" name="sort" value={params.sort} />
          ) : null}
          <Select
            id="filter-category"
            name="category"
            label="Category"
            defaultValue={params.category ?? ''}
          >
            <option value="">Any</option>
            {categories.map((category) => (
              <option key={category.id} value={category.slug}>
                {category.name}
              </option>
            ))}
          </Select>

          <Input
            id="filter-min-price"
            name="minPrice"
            type="number"
            inputMode="decimal"
            step="0.01"
            min={0}
            label="Minimum price"
            placeholder="0"
            defaultValue={
              params.minPriceCents !== undefined ? String(params.minPriceCents / 100) : ''
            }
          />

          <Input
            id="filter-max-price"
            name="maxPrice"
            type="number"
            inputMode="decimal"
            step="0.01"
            min={0}
            label="Maximum price"
            placeholder="250"
            defaultValue={
              params.maxPriceCents !== undefined ? String(params.maxPriceCents / 100) : ''
            }
          />

          <Select
            id="filter-min-rating"
            name="minRating"
            label="Minimum rating"
            defaultValue={params.minRating !== undefined ? String(params.minRating) : ''}
          >
            <option value="">Any</option>
            {MIN_RATING_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>

          <Select
            id="filter-shipping-speed"
            name="shippingSpeed"
            label="Shipping speed"
            defaultValue={params.shippingSpeed ?? ''}
          >
            <option value="">Any</option>
            {SHIPPING_SPEED_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>

          <Input
            id="filter-location"
            name="location"
            label="Location"
            placeholder="City, region, country"
            defaultValue={params.location ?? ''}
          />

          <div className="flex flex-wrap items-center gap-2 col-span-full">
            <Button variant="secondary" asChild className="whitespace-nowrap">
              <Link href={resetHref}>Reset</Link>
            </Button>
            <Button type="submit" className="whitespace-nowrap">
              Apply filters
            </Button>
          </div>
        </form>
      </CardBody>
    </Card>
  );
}
