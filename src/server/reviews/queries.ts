import { prisma } from '@/lib/prisma';

/**
 * Reviews shown per page of the public product review list. `@/lib/constants`
 * carries the search page size but no constant for this list, so the value lives
 * with the query that applies it.
 */
export const REVIEWS_PAGE_SIZE = 10;

/** One public review of a product, in the shape the product page renders. */
export type ProductReview = {
  id: string;
  rating: number;
  title: string | null;
  body: string;
  authorName: string;
  createdAt: Date;
};

/** One page of a product's public reviews, plus the totals the pagination control needs. */
export type ProductReviewPage = {
  items: ProductReview[];
  total: number;
  page: number;
  pageCount: number;
};

/** Shown in place of a name that cannot be read, so one malformed row cannot break the list. */
const ANONYMOUS_AUTHOR = 'Anonymous';

/**
 * One selected review row, declared so the mapper stays correct whether or not
 * the author relation resolved: `author` is required in the schema, but a public
 * list must still render if a row arrives without it.
 */
type ReviewRow = {
  id: string;
  rating: number;
  title: string | null;
  body: string;
  createdAt: Date;
  author: { name: string } | null;
};

/**
 * Resolves the requested page to a usable one. An omitted, non-finite, fractional
 * or below-one value must never reach `skip`, where it would produce a negative
 * offset and make PostgreSQL reject the query.
 */
function normalizePage(requested: number | undefined): number {
  if (typeof requested !== 'number' || !Number.isFinite(requested)) {
    return 1;
  }
  return Math.max(1, Math.trunc(requested));
}

/** Maps one selected review to its public shape and resolves the author's display name. */
function toProductReview(row: ReviewRow): ProductReview {
  const trimmedName = row.author?.name.trim();
  return {
    id: row.id,
    rating: row.rating,
    title: row.title,
    body: row.body,
    authorName: trimmedName === undefined || trimmedName === '' ? ANONYMOUS_AUTHOR : trimmedName,
    createdAt: row.createdAt,
  };
}

/**
 * Lists one page of a product's public reviews, newest first.
 *
 * No eligibility or visibility filter applies: only a verified buyer can create a
 * review (`createReview` requires the buyer of a delivered shop order) and there is
 * no moderation workflow, so every `Review` row for the product is public.
 */
export async function listProductReviews(
  productId: string,
  options: { page?: number } = {},
): Promise<ProductReviewPage> {
  const page = normalizePage(options.page);
  // One `where` shared by the page query and its count, so the total always
  // describes exactly the rows that were paged.
  const where = { productId };

  const [rows, total] = await prisma.$transaction([
    prisma.review.findMany({
      where,
      // Newest first; `id` breaks a same-millisecond tie so two reviews created
      // together cannot swap places between pages and be shown twice or skipped.
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * REVIEWS_PAGE_SIZE,
      take: REVIEWS_PAGE_SIZE,
      select: {
        id: true,
        rating: true,
        title: true,
        body: true,
        createdAt: true,
        // The author's display name only: this list is public, so the author's
        // email and password hash must never leave the database on this path.
        author: { select: { name: true } },
      },
    }),
    prisma.review.count({ where }),
  ]);

  return {
    items: rows.map(toProductReview),
    total,
    page,
    // Floored at one page so a product with no reviews still gives the `Pagination`
    // primitive a valid `pageCount`.
    pageCount: Math.max(1, Math.ceil(total / REVIEWS_PAGE_SIZE)),
  };
}

/**
 * Returns which of the given order items already carry a review.
 *
 * The orders domain derives its per-item `reviewable` flag from a delivered shop
 * order plus the absence of a `Review`, and only this domain touches the `Review`
 * table, so the buyer-scoped item ids are asked about here rather than queried
 * against Prisma's Review model from the orders module.
 */
export async function getReviewedOrderItemIds(
  orderItemIds: readonly string[],
): Promise<Set<string>> {
  if (orderItemIds.length === 0) {
    return new Set<string>();
  }

  // No ordering and no pagination: this answers only whether a review row exists
  // for each already-scoped order item, and the caller supplied the scoping.
  const rows = await prisma.review.findMany({
    where: { orderItemId: { in: [...orderItemIds] } },
    select: { orderItemId: true },
  });

  return new Set(rows.map((row) => row.orderItemId));
}
