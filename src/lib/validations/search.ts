import { z } from 'zod';

import { SHIPPING_SPEEDS, type ShippingSpeedValue } from '@/lib/constants';
import { parsePriceToCents } from '@/lib/money';
import { slugSchema } from '@/lib/validations/shop';

/**
 * Search query contract: the free-text term, the five filters of the search page, the sort order
 * and the page number, shared by the `/search` page and its filter and sort client components so
 * the URL, the form controls and `searchProducts` agree on one shape.
 *
 * A pure, client-safe module: it reads no environment, performs no I/O and imports nothing beyond
 * zod, the shared constants, the money boundary and the category slug rule, so a `'use client'`
 * filter panel can import it without pulling server code into the bundle. No money is computed
 * here - the only conversion is the decimal-dollar-to-cents boundary delegated to
 * `parsePriceToCents`.
 *
 * Two rules shape the schema. Every filter field degrades to absent rather than raising: a
 * visitor's typo in the address bar must narrow nothing, never error the page. The object itself
 * is strict, so a direct parse carrying an unknown key such as `cardNumber` fails and reports that
 * key, which keeps card-shaped input out of the search boundary; no field here is card-shaped.
 * `parseSearchParams` selects only the known query keys first, so the `utm_*` parameters of a
 * marketing link are dropped rather than treated as a strict-object violation.
 */

/** The four sort orders a search may request, in the order the sort select presents them. */
export const SEARCH_SORTS = ['newest', 'price_asc', 'price_desc', 'rating_desc'] as const;

/** One of the four sort orders: newest, price ascending, price descending or rating descending. */
export type SearchSort = (typeof SEARCH_SORTS)[number];

/**
 * The parsed search query consumed by `searchProducts`. Every filter key is optional and absent
 * rather than present-with-`undefined` when the visitor did not supply it, while `sort` and
 * `page` are always resolved to the defaults (`'newest'` and `1`).
 */
export type SearchParams = {
  q?: string;
  category?: string;
  minPriceCents?: number;
  maxPriceCents?: number;
  minRating?: number;
  shippingSpeed?: ShippingSpeedValue;
  location?: string;
  sort: SearchSort;
  page: number;
};

/**
 * Decimal-dollar price filter: a trimmed non-empty query string of at most 20 characters
 * converted once at the boundary by `parsePriceToCents`. The conversion fails closed through
 * `.catch(undefined)` together with the trailing optional, so an unparseable or negative amount
 * leaves the bound unset instead of rejecting the request.
 */
const decimalPriceQueryField = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .transform((value, ctx) => {
    try {
      return parsePriceToCents(value);
    } catch {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Enter a price such as 12.50',
      });
      return z.NEVER;
    }
  })
  .pipe(z.number().int().min(0))
  .optional()
  .catch(undefined);

/**
 * Highest page number `/search` accepts: bounds the value so the row offset `searchProducts`
 * computes from it stays well inside PostgreSQL's `OFFSET` range. A page beyond this - however
 * large the query string claims - degrades to page 1 like any other invalid page, instead of
 * producing an offset the database rejects.
 */
export const MAX_SEARCH_PAGE = 100_000;

/**
 * Query contract for `/search`: the nine query keys of the search page, strict so an unknown key
 * is an error rather than silently stripped, transformed into `SearchParams`. Each filter field
 * carries `.catch(undefined)` and `sort`/`page` carry `.default(...)` inside `.catch(...)`, so an
 * omitted or unparseable value yields the default rather than a failure. `page` is additionally
 * capped at {@link MAX_SEARCH_PAGE}, so an out-of-range page number degrades to page 1 while
 * every page inside the bound is kept, however far past the catalogue's last page it sits. An
 * inverted price range is deliberately not rejected: both bounds pass through and the query
 * matches nothing.
 */
export const searchParamsSchema = z
  .object({
    q: z.string().trim().min(1).max(200).optional().catch(undefined),
    category: slugSchema.optional().catch(undefined),
    minPrice: decimalPriceQueryField,
    maxPrice: decimalPriceQueryField,
    minRating: z.coerce.number().int().min(1).max(5).optional().catch(undefined),
    shippingSpeed: z.enum(SHIPPING_SPEEDS).optional().catch(undefined),
    location: z.string().trim().min(1).max(120).optional().catch(undefined),
    sort: z.enum(SEARCH_SORTS).default('newest').catch('newest'),
    page: z.coerce.number().int().min(1).max(MAX_SEARCH_PAGE).default(1).catch(1),
  })
  .strict()
  .transform((value): SearchParams => {
    const params: SearchParams = { sort: value.sort, page: value.page };
    if (value.q !== undefined) params.q = value.q;
    if (value.category !== undefined) params.category = value.category;
    if (value.minPrice !== undefined) params.minPriceCents = value.minPrice;
    if (value.maxPrice !== undefined) params.maxPriceCents = value.maxPrice;
    if (value.minRating !== undefined) params.minRating = value.minRating;
    if (value.shippingSpeed !== undefined) params.shippingSpeed = value.shippingSpeed;
    if (value.location !== undefined) params.location = value.location;
    return params;
  });

/** The nine query keys `parseSearchParams` reads from a search page's `searchParams` object. */
const SEARCH_QUERY_KEYS = [
  'q',
  'category',
  'minPrice',
  'maxPrice',
  'minRating',
  'shippingSpeed',
  'location',
  'sort',
  'page',
] as const;

/**
 * Parses a Next.js `searchParams` object into `SearchParams`.
 *
 * Only the nine known query keys are picked, taking the first entry when a key was repeated in
 * the URL and skipping a key that is absent or empty, so a repeated parameter, an unrelated
 * `utm_*` parameter or a blank value narrows nothing. Because the picked object holds known keys
 * only and every field catches, this call does not throw.
 */
export function parseSearchParams(
  raw: Record<string, string | string[] | undefined>,
): SearchParams {
  const picked: Record<string, string | undefined> = {};
  for (const key of SEARCH_QUERY_KEYS) {
    const entry = raw[key];
    const value = Array.isArray(entry) ? entry[0] : entry;
    if (value === undefined || value === '') continue;
    picked[key] = value;
  }
  return searchParamsSchema.parse(picked);
}
