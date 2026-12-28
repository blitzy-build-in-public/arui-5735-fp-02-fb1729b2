import type { ProductStatus } from '@prisma/client';
import { prisma } from '@/lib/prisma';

/**
 * Saved products shown per page of the wishlist. `@/lib/constants` carries the search page size
 * but no constant for this list, so the value lives with the query that applies it.
 */
export const WISHLIST_PAGE_SIZE = 24;

/** One saved product, read live from the catalogue at call time. */
export interface WishlistProduct {
  /** When the buyer saved it; the list is newest first. */
  savedAt: Date;
  productId: string;
  slug: string;
  title: string;
  /** Live Product.status. Non-ACTIVE rows are still returned so the page can mark them unavailable. */
  status: ProductStatus;
  /** Live Product.priceCents — never a value the wishlist stored (WishlistItem stores no price). */
  priceCents: number;
  currency: string;
  averageRating: number | null;
  ratingCount: number;
  /** Lowest-`position` image of the product, or null when it has none. */
  primaryImage: { url: string; altText: string | null } | null;
  /** Live stock summary across every variant of the product. */
  stock: { total: number; inStock: boolean };
  shop: { id: string; name: string; slug: string };
}

/** One page of the caller's saved products, plus the totals the pagination control needs. */
export interface WishlistPage {
  items: WishlistProduct[];
  total: number;
  page: number;
  pageCount: number;
}

/**
 * Clamps a caller-supplied page number to a whole number of at least 1; absent means page 1.
 * An omitted, non-finite, fractional or below-one value must never reach `skip`, where it
 * would produce a negative offset and make PostgreSQL reject the query.
 */
function normalisePage(page: number | undefined): number {
  if (page === undefined || !Number.isFinite(page)) {
    return 1;
  }
  return Math.max(1, Math.trunc(page));
}

/**
 * Lists one page of the caller's saved products with live price, stock summary, primary image
 * and status, newest first.
 *
 * `userId` is a typed parameter because the domain layer never reads cookies or headers; the
 * ownership filter `where: { userId }` therefore lives inside the query itself, where no caller
 * can widen or bypass it. The page and its count are batched into one `prisma.$transaction` over
 * that same `where`, so the total describes exactly the saves that were paged, and the read is
 * bounded at `WISHLIST_PAGE_SIZE` rows however many products the buyer saves. Each row's nested
 * select carries every field the list needs, so the page costs one round trip rather than one
 * per saved product.
 *
 * The result is one page, not the whole wishlist: a caller renders `pageCount > 1` by passing the
 * requested page in and rendering the `Pagination` primitive from `page` and `pageCount`, because
 * saves past the first page are reachable only through those fields.
 */
export async function listWishlist(
  userId: string,
  options: { page?: number } = {},
): Promise<WishlistPage> {
  const page = normalisePage(options.page);
  const where = { userId };

  const [rows, total] = await prisma.$transaction([
    prisma.wishlistItem.findMany({
      where,
      // `id` breaks a `createdAt` tie so two saves inside the same instant keep a stable order
      // and cannot swap places between pages and be shown twice or skipped.
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * WISHLIST_PAGE_SIZE,
      take: WISHLIST_PAGE_SIZE,
      select: {
        createdAt: true,
        product: {
          select: {
            id: true,
            slug: true,
            title: true,
            status: true,
            priceCents: true,
            currency: true,
            averageRating: true,
            ratingCount: true,
            images: {
              orderBy: { position: 'asc' },
              take: 1,
              select: { url: true, altText: true },
            },
            variants: { select: { stock: true } },
            shop: { select: { id: true, name: true, slug: true } },
          },
        },
      },
    }),
    prisma.wishlistItem.count({ where }),
  ]);

  // A fresh object per row: the return type never exposes a Prisma result, and the saved
  // product is reported with the catalogue's current values rather than anything the wishlist
  // row itself carries (it stores no price, status or stock).
  const items = rows.map((row): WishlistProduct => {
    const { product } = row;
    const primaryImage = product.images[0];
    const stockTotal = product.variants.reduce((total, variant) => total + variant.stock, 0);

    return {
      savedAt: row.createdAt,
      productId: product.id,
      slug: product.slug,
      title: product.title,
      status: product.status,
      priceCents: product.priceCents,
      currency: product.currency,
      averageRating: product.averageRating,
      ratingCount: product.ratingCount,
      primaryImage: primaryImage
        ? { url: primaryImage.url, altText: primaryImage.altText ?? null }
        : null,
      stock: { total: stockTotal, inStock: stockTotal > 0 },
      shop: { id: product.shop.id, name: product.shop.name, slug: product.shop.slug },
    };
  });

  return {
    items,
    total,
    page,
    // Floored at one page so an empty wishlist still gives the `Pagination` primitive a valid
    // `pageCount`.
    pageCount: Math.max(1, Math.ceil(total / WISHLIST_PAGE_SIZE)),
  };
}

/**
 * Tells whether the caller has saved one product (the product detail page's viewer state).
 *
 * The lookup uses the `(userId, productId)` unique key so the page pays one indexed read instead
 * of loading the whole wishlist, and it is scoped to `userId` for the same reason as
 * `listWishlist`. An unknown product is simply not saved, so this answers `false` rather than
 * throwing.
 */
export async function isProductSaved(userId: string, productId: string): Promise<boolean> {
  const saved = await prisma.wishlistItem.findUnique({
    where: { userId_productId: { userId, productId } },
    select: { userId: true },
  });

  return saved !== null;
}
