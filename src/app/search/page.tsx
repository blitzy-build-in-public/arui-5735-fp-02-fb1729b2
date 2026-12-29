/**
 * Search results page: `/search` renders one parsed query string as a dynamic Server Component,
 * composing the search read with the filter, sort and pagination primitives.
 */
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactElement } from 'react';

import { ProductCard } from '@/components/product/product-card';
import { FilterPanel } from '@/components/search/filter-panel';
import { SearchBar } from '@/components/search/search-bar';
import { SortSelect } from '@/components/search/sort-select';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Pagination } from '@/components/ui/pagination';
import { SHIPPING_SPEED_LABELS } from '@/lib/constants';
import { formatCents } from '@/lib/money';
import { parseSearchParams, type SearchParams } from '@/lib/validations/search';
import { listHomeCategories } from '@/server/products/queries';
import { searchProducts } from '@/server/search/search-products';

// The result set is per-request query state: the filters and the rows behind them change with
// every visit, so the page renders fresh on each request and is never cached.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Search' };

/** Props of the search route: Next.js 14 hands the query string over as a plain, synchronous object. */
export type SearchPageProps = {
  searchParams: Record<string, string | string[] | undefined>;
};

/**
 * Returns the first non-empty value of a raw query parameter, taking the leading entry when a key
 * was repeated in the URL. An absent or blank value yields `undefined` so no empty key is emitted.
 */
function firstQueryValue(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value.at(0) : value;
  return raw !== undefined && raw.trim() !== '' ? raw : undefined;
}

/**
 * Names the filters the parse actually kept, for the empty state. Only parsed values appear, so a
 * filter that was dropped (an out-of-range rating, an unparseable price) is never claimed as
 * applied, and every price bound is rendered through `formatCents`, the single cents formatter.
 */
function describeAppliedFilters(params: SearchParams): string {
  const clauses: string[] = [];

  if (params.q) {
    clauses.push(`“${params.q}”`);
  }
  if (params.category) {
    clauses.push(`category ${params.category}`);
  }
  if (params.minRating !== undefined) {
    clauses.push(`rated ${params.minRating} ${params.minRating === 1 ? 'star' : 'stars'} or more`);
  }
  if (params.shippingSpeed) {
    clauses.push(`${SHIPPING_SPEED_LABELS[params.shippingSpeed]} shipping or faster`);
  }
  if (params.location) {
    clauses.push(`sellers in ${params.location}`);
  }

  const minPriceCents = params.minPriceCents;
  const maxPriceCents = params.maxPriceCents;
  if (minPriceCents !== undefined && maxPriceCents !== undefined) {
    clauses.push(`priced ${formatCents(minPriceCents)} to ${formatCents(maxPriceCents)}`);
  } else if (minPriceCents !== undefined) {
    clauses.push(`priced ${formatCents(minPriceCents)} or more`);
  } else if (maxPriceCents !== undefined) {
    clauses.push(`priced up to ${formatCents(maxPriceCents)}`);
  }

  if (clauses.length === 0) {
    return 'Try a different search term or clear the filters.';
  }
  return `No products matched: ${clauses.join(', ')}.`;
}

/**
 * Describes a requested page that sits past the last page of a non-empty result set. The search
 * matched something, so the figures say how much and the sentence says why the page is empty.
 */
function describePagePastTheEnd(total: number, pageCount: number, page: number): string {
  const results = total === 1 ? '1 result' : `${total} results`;
  const pages = pageCount === 1 ? '1 page' : `${pageCount} pages`;
  return `The search matched ${results} across ${pages}, so there is nothing to show on page ${page}.`;
}

/**
 * Builds the `/search` href for another page, carrying the active filters in the URL form the
 * visitor used: price bounds keep their decimal-dollar text, an unknown key never survives, and
 * the default sort and the first page are left out.
 */
function buildPageHref(
  searchParams: Record<string, string | string[] | undefined>,
  params: SearchParams,
  targetPage: number,
): string {
  const query = new URLSearchParams();

  // Text and discrete filters: the parsed values, so anything the parse rejected is dropped.
  if (params.q) query.set('q', params.q);
  if (params.category) query.set('category', params.category);

  // Price bounds travel back as the visitor typed them, so no cents-to-dollar conversion happens.
  const minPrice = firstQueryValue(searchParams.minPrice);
  if (params.minPriceCents !== undefined && minPrice !== undefined) {
    query.set('minPrice', minPrice);
  }
  const maxPrice = firstQueryValue(searchParams.maxPrice);
  if (params.maxPriceCents !== undefined && maxPrice !== undefined) {
    query.set('maxPrice', maxPrice);
  }

  if (params.minRating !== undefined) query.set('minRating', String(params.minRating));
  if (params.shippingSpeed) query.set('shippingSpeed', params.shippingSpeed);
  if (params.location) query.set('location', params.location);
  if (params.sort !== 'newest') query.set('sort', params.sort);
  if (targetPage > 1) query.set('page', String(targetPage));

  const search = query.toString();
  return search ? `/search?${search}` : '/search';
}

/**
 * Renders the faceted search page: the query string is parsed once, the search read and the
 * category list are awaited in parallel, and the page composes the filter panel, sort control,
 * result grid and pagination. It adds no filter, sort or slice of its own — `searchProducts` owns
 * the predicate, the ordering and the 24-per-page window.
 *
 * A page number past the last page is its own state, never the no-results state: `searchProducts`
 * answers it with an empty row set beside the true `total` and `pageCount`, so the visitor is told
 * what the search did match and is sent to the last page that exists.
 */
export default async function SearchPage({ searchParams }: SearchPageProps): Promise<ReactElement> {
  const params = parseSearchParams(searchParams);
  const [results, categories] = await Promise.all([searchProducts(params), listHomeCategories()]);
  const { items, total, page, pageCount } = results;

  // Both empty outcomes arrive as zero rows, so the branch keys on the result rather than the row
  // count: only `total === 0` means nothing matched the filters, while zero rows with a non-zero
  // `total` means the requested page sits past the end of the result set.
  const emptyResultState =
    total === 0 ? (
      <EmptyState
        className="mt-4"
        title="No products matched"
        description={describeAppliedFilters(params)}
        action={
          <Button asChild>
            <Link href="/search">Clear filters</Link>
          </Button>
        }
      />
    ) : (
      <EmptyState
        className="mt-4"
        title="This page is past the end of the results"
        description={describePagePastTheEnd(total, pageCount, page)}
        action={
          <Button asChild>
            <Link href={buildPageHref(searchParams, params, pageCount)}>
              {`Go to page ${pageCount}`}
            </Link>
          </Button>
        }
      />
    );

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col px-4 py-6">
      <h1 className="text-2xl font-semibold text-text">Search</h1>
      <SearchBar
        id="page-search"
        ariaLabel="Search the catalogue"
        defaultValue={params.q}
        className="mt-4 max-w-2xl"
      />

      <div className="mt-6 lg:grid lg:grid-cols-4 lg:gap-8">
        <FilterPanel categories={categories} params={params} className="lg:col-span-1" />

        <div className="mt-6 lg:col-span-3 lg:mt-0">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <SortSelect value={params.sort} />
            <p className="text-sm text-text-muted">
              {total === 1 ? '1 result' : `${total} results`}
            </p>
          </div>

          {items.length === 0 ? (
            emptyResultState
          ) : (
            <>
              <section aria-labelledby="search-results-heading" className="mt-4">
                <h2 id="search-results-heading" className="sr-only">
                  Search results
                </h2>
                {/* `role="list"` restores the list semantics Tailwind's preflight strips from a `ul`. */}
                <ul role="list" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {items.map((item) => (
                    <li key={item.id}>
                      <ProductCard
                        product={{
                          id: item.id,
                          slug: item.slug,
                          title: item.title,
                          priceCents: item.priceCents,
                          averageRating: item.averageRating,
                          ratingCount: item.ratingCount,
                          imageUrl: item.imageUrl,
                          imageAlt: item.imageAlt,
                          inStock: item.inStock,
                          shopName: item.shop.name,
                        }}
                      />
                    </li>
                  ))}
                </ul>
              </section>
              <Pagination
                className="mt-6"
                page={page}
                pageCount={pageCount}
                buildHref={(targetPage: number): string =>
                  buildPageHref(searchParams, params, targetPage)
                }
              />
            </>
          )}
        </div>
      </div>
    </main>
  );
}
