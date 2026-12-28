import type { ProductStatus } from '@prisma/client';
import { prisma } from '@/lib/prisma';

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

/**
 * Lists the caller's saved products with live price, stock summary, primary image and status.
 *
 * `userId` is a typed parameter because the domain layer never reads cookies or headers; the
 * ownership filter `where: { userId }` therefore lives inside the query itself, where no caller
 * can widen or bypass it. One query with nested selects carries every field the list needs, so
 * the read costs one round trip rather than one per saved product.
 */
export async function listWishlist(userId: string): Promise<WishlistProduct[]> {
  const rows = await prisma.wishlistItem.findMany({
    where: { userId },
    // `id` breaks a `createdAt` tie so two saves inside the same instant keep a stable order.
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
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
  });

  // A fresh object per row: the return type never exposes a Prisma result, and the saved
  // product is reported with the catalogue's current values rather than anything the wishlist
  // row itself carries (it stores no price, status or stock).
  return rows.map((row) => {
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
