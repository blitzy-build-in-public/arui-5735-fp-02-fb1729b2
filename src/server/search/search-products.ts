import type { Prisma } from '@prisma/client';

import {
  SEARCH_PAGE_SIZE,
  SHIPPING_SPEEDS,
  shippingSpeedRank,
  type ShippingSpeedValue,
} from '@/lib/constants';
import { prisma } from '@/lib/prisma';
import type { SearchParams, SearchSort } from '@/lib/validations/search';

/**
 * The search domain: the only place in the repository where product search predicates are
 * defined. The `/search` page parses the URL with `parseSearchParams` and hands the resulting
 * `SearchParams` here, so the query composition, the sort orders and the pagination live in one
 * place rather than being spread across the page and its filter components.
 *
 * This module is a plain server read, not a Server Action: it mutates nothing, renders nothing
 * and authorizes nothing. Its only access rule is the unconditional `status: 'ACTIVE'` filter,
 * so a draft or an archived listing can never surface in a result, whatever filters are passed.
 *
 * Everything is one typed Prisma query — no raw SQL and no post-filtering in JavaScript — which
 * is what lets the `pg_trgm` GIN indexes on `Product.title`, `Product.description` and the shop
 * location columns accelerate the `contains` predicates PostgreSQL compiles them into.
 */

// ---------------------------------------------------------------------------
// Select and row types
// ---------------------------------------------------------------------------

/**
 * The columns a search result renders: enough for a product card, and nothing more. `description`
 * is searched but not projected; no sensitive column exists on these models at all.
 */
const SEARCH_PRODUCT_SELECT = {
  id: true,
  slug: true,
  title: true,
  priceCents: true,
  currency: true,
  averageRating: true,
  ratingCount: true,
  shop: { select: { name: true, slug: true } },
  // Only the leading photo: the card shows one thumbnail and the gallery lives on the product page.
  images: { select: { url: true, altText: true }, orderBy: { position: 'asc' }, take: 1 },
  // Inventory lives on the variants (R2), so the card's stock badge reads the persisted counts
  // instead of assuming availability: a product whose every variant sits at zero is sold out.
  variants: { select: { stock: true } },
} satisfies Prisma.ProductSelect;

/** One row as Prisma returns it under {@link SEARCH_PRODUCT_SELECT}. */
type SearchProductRow = Prisma.ProductGetPayload<{ select: typeof SEARCH_PRODUCT_SELECT }>;

/**
 * One search result: the product card's fields with the leading image flattened onto the row, the
 * shop reduced to the two columns a card links with, and inventory folded into one boolean.
 */
export type SearchProductItem = {
  id: string;
  slug: string;
  title: string;
  priceCents: number;
  currency: string;
  averageRating: number | null;
  ratingCount: number;
  imageUrl: string | null;
  imageAlt: string | null;
  inStock: boolean;
  shop: { name: string; slug: string };
};

/**
 * One page of search results together with the figures a `Pagination` component renders.
 * `pageCount` is `0` when nothing matched, and `items` is empty for a page past the end while
 * `total` and `pageCount` still describe the whole match.
 */
export type SearchProductsResult = {
  items: SearchProductItem[];
  total: number;
  page: number;
  pageCount: number;
};

// ---------------------------------------------------------------------------
// Query composition
// ---------------------------------------------------------------------------

/** Rank of a shipping speed, read from the single ordering `SHIPPING_SPEEDS` declares. */
function speedRank(speed: ShippingSpeedValue): number {
  return shippingSpeedRank(speed);
}

/**
 * Composes the one `Product` predicate a search runs, from the filters the visitor supplied.
 *
 * A filter contributes a condition only when it is present and non-empty, so an absent key
 * narrows nothing. `status: 'ACTIVE'` is applied unconditionally and is not overridable by any
 * parameter: a visitor must never reach a draft or an archived listing.
 */
function buildSearchWhere(params: SearchParams): Prisma.ProductWhereInput {
  const conditions: Prisma.ProductWhereInput[] = [];

  // Free text matches the product's own title and description only. The shop is reachable from
  // its storefront and the category is a discrete filter, so neither is searched; the term is
  // passed through untouched as a bound parameter, never escaped or concatenated.
  const q = params.q?.trim();
  if (q) {
    conditions.push({
      OR: [
        { title: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
      ],
    });
  }

  // The category is matched by its slug through the relation.
  const category = params.category?.trim();
  if (category) {
    conditions.push({ category: { slug: category } });
  }

  // Both bounds are passed through as stored integer cents. An inverted range is not rejected
  // here: it simply matches nothing.
  const price: Prisma.IntFilter = {};
  if (params.minPriceCents !== undefined) {
    price.gte = params.minPriceCents;
  }
  if (params.maxPriceCents !== undefined) {
    price.lte = params.maxPriceCents;
  }
  if (price.gte !== undefined || price.lte !== undefined) {
    conditions.push({ priceCents: price });
  }

  // SQL comparison with NULL is not true, so this excludes a never-reviewed product
  // (`averageRating: null`) rather than treating it as clearing the threshold. That exclusion is
  // the specified behaviour: an unfiltered by-rating search cannot be answered by a rating that
  // does not exist.
  if (params.minRating !== undefined) {
    conditions.push({ averageRating: { gte: params.minRating } });
  }

  // "At or faster than the requested speed": STANDARD matches every speed, EXPRESS matches
  // EXPRESS and PRIORITY, PRIORITY matches PRIORITY only. An archived rate satisfies nothing.
  // No shop scope is needed on the rate: `ProductShippingRate`'s composite foreign keys to
  // `Product(id, shopId)` and `ShippingRate(id, shopId)` make a linked rate necessarily one of
  // the product's own shop's, so `isActive` and `speed` describe what that shop offers.
  const requestedSpeed = params.shippingSpeed;
  if (requestedSpeed !== undefined) {
    const allowedSpeeds = SHIPPING_SPEEDS.filter(
      (speed) => speedRank(speed) >= speedRank(requestedSpeed),
    );
    conditions.push({
      shippingRates: {
        some: { shippingRate: { isActive: true, speed: { in: allowedSpeeds } } },
      },
    });
  }

  // Location matches any of the shop's three address columns, case-insensitively.
  const location = params.location?.trim();
  if (location) {
    conditions.push({
      shop: {
        OR: [
          { locationCity: { contains: location, mode: 'insensitive' } },
          { locationRegion: { contains: location, mode: 'insensitive' } },
          { locationCountry: { contains: location, mode: 'insensitive' } },
        ],
      },
    });
  }

  return conditions.length > 0 ? { status: 'ACTIVE', AND: conditions } : { status: 'ACTIVE' };
}

/**
 * Maps one sort key onto its Prisma ordering. The `switch` is exhaustive over the four sorts and
 * falls back to `newest` for a value the type does not admit.
 *
 * Two rules hold for every order. `nulls: 'last'` on the optional `publishedAt` and
 * `averageRating` overrides PostgreSQL's default of NULLS FIRST for a `DESC` sort, which would
 * otherwise float never-reviewed products to the top of a rating sort and unstamped products to
 * the top of a newest-first page. Every ordering ends with the unique `id` as a tie-breaker:
 * offset pagination over a non-unique sort key can duplicate or skip rows between pages when
 * values tie, and a unique final key makes every page boundary deterministic.
 */
function buildSearchOrderBy(sort: SearchSort): Prisma.ProductOrderByWithRelationInput[] {
  switch (sort) {
    case 'price_asc':
      return [{ priceCents: 'asc' }, { id: 'asc' }];
    case 'price_desc':
      return [{ priceCents: 'desc' }, { id: 'desc' }];
    case 'rating_desc':
      return [
        { averageRating: { sort: 'desc', nulls: 'last' } },
        { ratingCount: 'desc' },
        { id: 'desc' },
      ];
    case 'newest':
    default:
      return [{ publishedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }];
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Coerces a caller-supplied page number to a positive integer. `parseSearchParams` already
 * resolves the page to `>= 1`; this guard keeps a direct caller from producing a negative skip.
 */
function normalizePage(page: number): number {
  if (!Number.isFinite(page)) {
    return 1;
  }
  const wholePage = Math.trunc(page);
  return wholePage >= 1 ? wholePage : 1;
}

/**
 * Flattens one selected row into the card-shaped result, taking the leading image's fields and
 * reading availability from the variant stocks: any unit on hand makes the card in stock.
 */
function toSearchProductItem(row: SearchProductRow): SearchProductItem {
  const primaryImage = row.images[0];
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    priceCents: row.priceCents,
    currency: row.currency,
    averageRating: row.averageRating,
    ratingCount: row.ratingCount,
    imageUrl: primaryImage?.url ?? null,
    imageAlt: primaryImage?.altText ?? null,
    inStock: row.variants.some((variant) => variant.stock > 0),
    shop: { name: row.shop.name, slug: row.shop.slug },
  };
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/**
 * Runs one composed search over `ACTIVE` products: the visitor's text term and five filters,
 * the chosen sort and one page of {@link SEARCH_PAGE_SIZE} results. A page past the end returns
 * an empty `items` array with the true `total` and `pageCount`. A database failure propagates to
 * the route error boundary, so nothing is caught here.
 */
export async function searchProducts(params: SearchParams): Promise<SearchProductsResult> {
  const page = normalizePage(params.page);
  const where = buildSearchWhere(params);
  const orderBy = buildSearchOrderBy(params.sort);

  // One batch, so the page and the count are read in the same snapshot and the paging figures
  // always describe the rows the caller receives. The array form runs on one connection, which
  // is what `connection_limit=1` in `DATABASE_URL` expects.
  const [rows, total] = await prisma.$transaction([
    prisma.product.findMany({
      where,
      orderBy,
      select: SEARCH_PRODUCT_SELECT,
      skip: (page - 1) * SEARCH_PAGE_SIZE,
      take: SEARCH_PAGE_SIZE,
    }),
    prisma.product.count({ where }),
  ]);

  return {
    items: rows.map(toSearchProductItem),
    total,
    page,
    pageCount: total === 0 ? 0 : Math.ceil(total / SEARCH_PAGE_SIZE),
  };
}
