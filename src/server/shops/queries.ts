import type { Prisma, ShippingSpeed } from '@prisma/client';

import { MAX_SHIPPING_RATES_PER_SHOP, shippingSpeedRank } from '@/lib/constants';
import { prisma } from '@/lib/prisma';

/**
 * The shop domain's read side: the public storefront, the seller's own shop, and the shipping
 * rates a shop offers.
 *
 * Every query scopes in its `where` clause — `slug` for the storefront, `ownerId` for the owner's
 * shop, `shopId` for a rate — and returns an explicit `select`, so ownership is decided by the
 * database and no caller can widen a read after it returns. The module is read-only: it creates
 * nothing, opens no transaction, and reports a missing row as `null` instead of an error.
 */

/**
 * Number of active products the storefront shows. `/shops/[slug]` has no pagination, and
 * `SEARCH_PAGE_SIZE` is the search results page's own page size, so the storefront's cap is
 * defined here.
 */
const SHOP_PRODUCTS_LIMIT = 24;

/**
 * One active product as the public storefront lists it: its price, rating, primary photo and
 * whether any variant still holds stock, which is the card's in-stock badge.
 */
export type PublicShopProduct = {
  id: string;
  slug: string;
  title: string;
  priceCents: number;
  currency: string;
  averageRating: number | null;
  ratingCount: number;
  publishedAt: Date | null;
  imageUrl: string | null;
  imageAlt: string | null;
  inStock: boolean;
};

/**
 * The public storefront read model: the shop's branding, location, the count-weighted rating of
 * its active products and up to {@link SHOP_PRODUCTS_LIMIT} of those products.
 *
 * It carries no `stripeAccountId` and no capability flags — the storefront is public and the
 * seller's Connect identifiers are not the public's business.
 */
export type PublicShop = {
  id: string;
  name: string;
  slug: string;
  about: string | null;
  bannerUrl: string | null;
  logoUrl: string | null;
  locationCity: string;
  locationRegion: string;
  locationCountry: string;
  createdAt: Date;
  averageRating: number | null;
  ratingCount: number;
  products: PublicShopProduct[];
};

/**
 * The seller's own shop record: the storefront fields plus the asset identifiers the settings form
 * carries back as hidden fields and the Connect state the onboarding checklist renders.
 */
export type OwnerShop = {
  id: string;
  name: string;
  slug: string;
  about: string | null;
  bannerPublicId: string | null;
  bannerUrl: string | null;
  logoPublicId: string | null;
  logoUrl: string | null;
  locationCity: string;
  locationRegion: string;
  locationCountry: string;
  stripeAccountId: string | null;
  stripeChargesEnabled: boolean;
  stripePayoutsEnabled: boolean;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * One shop shipping rate, in the shape the seller's forms render and the order shipping snapshot
 * copies from. `speed` stays the Prisma `ShippingSpeed` value so neither caller converts it.
 */
export type ShopShippingRate = {
  id: string;
  shopId: string;
  name: string;
  speed: ShippingSpeed;
  priceCents: number;
  minDays: number;
  maxDays: number;
  isActive: boolean;
};

/** A shop's Stripe Connect capability flags, which gate publishing and payouts. */
export type ShopCapabilities = {
  id: string;
  stripeAccountId: string | null;
  stripeChargesEnabled: boolean;
  stripePayoutsEnabled: boolean;
};

/**
 * The storefront's shop fields, listed apart from `OWNER_SHOP_SELECT` on purpose: the public read
 * must never carry the seller's Connect identifiers or capability flags, and two independent field
 * lists keep that boundary visible where it is decided rather than in a shared base.
 */
const PUBLIC_SHOP_SELECT = {
  id: true,
  name: true,
  slug: true,
  about: true,
  bannerUrl: true,
  logoUrl: true,
  locationCity: true,
  locationRegion: true,
  locationCountry: true,
  createdAt: true,
} as const satisfies Prisma.ShopSelect;

/** Everything the seller's settings form reads back, including the Cloudinary ids it re-posts. */
const OWNER_SHOP_SELECT = {
  id: true,
  name: true,
  slug: true,
  about: true,
  bannerPublicId: true,
  bannerUrl: true,
  logoPublicId: true,
  logoUrl: true,
  locationCity: true,
  locationRegion: true,
  locationCountry: true,
  stripeAccountId: true,
  stripeChargesEnabled: true,
  stripePayoutsEnabled: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.ShopSelect;

/** One storefront product, its photos ordered so the first row is the card's primary image. */
const SHOP_PRODUCT_SELECT = {
  id: true,
  slug: true,
  title: true,
  priceCents: true,
  currency: true,
  averageRating: true,
  ratingCount: true,
  publishedAt: true,
  images: {
    orderBy: { position: 'asc' },
    take: 1,
    select: { url: true, altText: true },
  },
  // Inventory is tracked per variant, so the card's stock badge needs the variant stocks; the
  // home, search and wishlist card reads fold the same rows the same way.
  variants: {
    select: { stock: true },
  },
} as const satisfies Prisma.ProductSelect;

/** One shipping rate row: exactly the fields `ShopShippingRate` exposes. */
const SHIPPING_RATE_SELECT = {
  id: true,
  shopId: true,
  name: true,
  speed: true,
  priceCents: true,
  minDays: true,
  maxDays: true,
  isActive: true,
} as const satisfies Prisma.ShippingRateSelect;

/**
 * One row as the rating aggregate returns it: the count-weighted sum is cast to `double precision`
 * so PostgreSQL hands it back as a number, while the summed integer `ratingCount` arrives as
 * `bigint` and is narrowed before it can leave this module.
 */
type RatingSummaryRow = {
  weighted_total: number;
  rating_count: bigint;
};

/**
 * Reads one shop as the public storefront renders it: its branding and location, the rating
 * summary of its active products and its newest active products up to {@link SHOP_PRODUCTS_LIMIT}.
 *
 * Returns `null` when no shop has that slug, which is the signal for the storefront page to call
 * `notFound()`.
 */
export async function getShopBySlug(slug: string): Promise<PublicShop | null> {
  const shop = await prisma.shop.findUnique({
    where: { slug },
    select: PUBLIC_SHOP_SELECT,
  });

  if (shop === null) {
    return null;
  }

  // The product reads are scoped by the shop id this lookup resolves, so they follow it; a slug
  // that matches no shop then costs one query rather than three. Once the id is known, the product
  // list and the rating aggregate issue together in one round trip.
  const [productRows, ratingSummaryRows] = await Promise.all([
    prisma.product.findMany({
      // `status: 'ACTIVE'` is a predicate in the query: a draft or archived listing is never
      // fetched and filtered out afterwards.
      where: { shopId: shop.id, status: 'ACTIVE' },
      orderBy: { publishedAt: 'desc' },
      take: SHOP_PRODUCTS_LIMIT,
      select: SHOP_PRODUCT_SELECT,
    }),
    // The rating summary covers every active product, not just the ones this page lists, so the
    // database aggregates the same filter instead of the page summing the rows it fetched. The
    // count-weighted sum has no Prisma aggregate expression, so it is raw SQL: the tagged template
    // binds `shopId` as a parameter and the only literal is the status. Casting `averageRating` to
    // `numeric` makes the accumulation exact, `SUM` skips a product whose rating is still null
    // while `SUM("ratingCount")` still counts it, and no product row leaves PostgreSQL.
    prisma.$queryRaw<RatingSummaryRow[]>`
      SELECT CAST(COALESCE(SUM(CAST("averageRating" AS numeric) * "ratingCount"), 0) AS double precision)
               AS weighted_total,
             CAST(COALESCE(SUM("ratingCount"), 0) AS bigint) AS rating_count
      FROM "Product"
      WHERE "shopId" = ${shop.id} AND "status" = 'ACTIVE'
    `,
  ]);

  // An aggregate with no `GROUP BY` always returns one row; the fallback keeps the row access
  // narrowed under `noUncheckedIndexedAccess`. Both sums are narrowed to numbers here, because a
  // `bigint` cannot cross the Server Component -> Client Component boundary.
  const ratingSummary = ratingSummaryRows[0] ?? { weighted_total: 0, rating_count: BigInt(0) };
  const ratingCount = Number(ratingSummary.rating_count);
  const weightedRatingTotal = Number(ratingSummary.weighted_total);

  // The schema has no shop-level rating column: the storefront's summary is the count-weighted
  // mean of its products' ratings, rounded to two decimals, and `null` while nothing is reviewed.
  const averageRating =
    ratingCount === 0 ? null : Math.round((weightedRatingTotal / ratingCount) * 100) / 100;

  const products: PublicShopProduct[] = productRows.map((row) => {
    // `images` is limited to one row, so the first entry is absent for a product with no photo.
    const primaryImage = row.images[0] ?? null;

    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      priceCents: row.priceCents,
      currency: row.currency,
      averageRating: row.averageRating,
      ratingCount: row.ratingCount,
      publishedAt: row.publishedAt,
      imageUrl: primaryImage?.url ?? null,
      imageAlt: primaryImage?.altText ?? null,
      inStock: row.variants.some((variant) => variant.stock > 0),
    };
  });

  return {
    id: shop.id,
    name: shop.name,
    slug: shop.slug,
    about: shop.about,
    bannerUrl: shop.bannerUrl,
    logoUrl: shop.logoUrl,
    locationCity: shop.locationCity,
    locationRegion: shop.locationRegion,
    locationCountry: shop.locationCountry,
    createdAt: shop.createdAt,
    averageRating,
    ratingCount,
    products,
  };
}

/**
 * Reads the signed-in user's own shop for `/seller/settings` and `/seller/onboarding`.
 *
 * `Shop.ownerId` is unique, so the ownership filter is the `where` clause itself — the shop is
 * never looked up by id and compared in JavaScript. Returns `null` for a user with no shop, which
 * is the state the onboarding page renders the shop-creation form for.
 */
export async function getShopForOwner(userId: string): Promise<OwnerShop | null> {
  return prisma.shop.findUnique({
    where: { ownerId: userId },
    select: OWNER_SHOP_SELECT,
  });
}

/**
 * Lists one shop's shipping rates, fastest speed first: ordered by speed rank
 * (STANDARD → EXPRESS → PRIORITY), then price, then name.
 *
 * Archived rates are included unless `options.activeOnly` is true. The settings page's rate editor
 * shows an archived rate so the seller can see it is gone, while the product form and the product
 * publish rule may offer only rates a buyer can still choose.
 *
 * The read takes at most {@link MAX_SHIPPING_RATES_PER_SHOP} rows — the same ceiling
 * `upsertShippingRate` enforces on the write side, so a shop's list is bounded at both ends and
 * the rate editor, the product form and the publish rule all render a bounded list. The `orderBy`
 * is price then name only, because the SQL enum order of `speed` is not the speed rank the sort
 * after the read applies.
 */
export async function listShippingRates(
  shopId: string,
  options?: { activeOnly?: boolean },
): Promise<ShopShippingRate[]> {
  const rows = await prisma.shippingRate.findMany({
    // `shopId` is always a predicate — a rate is never read outside the shop that owns it.
    where: {
      shopId,
      ...(options?.activeOnly === true ? { isActive: true } : {}),
    },
    // A deterministic order makes the capped read stable: the write-side ceiling keeps a shop at or
    // below `take`, so this only decides which rows a shop already past it would return.
    orderBy: [{ priceCents: 'asc' }, { name: 'asc' }],
    take: MAX_SHIPPING_RATES_PER_SHOP,
    select: SHIPPING_RATE_SELECT,
  });

  // Sorted through the shared speed rank rather than relying on the enum's declaration order, so
  // this listing matches the ordering the search speed filter compares speeds in.
  return [...rows].sort(
    (a, b) =>
      shippingSpeedRank(a.speed) - shippingSpeedRank(b.speed) ||
      a.priceCents - b.priceCents ||
      a.name.localeCompare(b.name),
  );
}

/**
 * Reads one shipping rate by id, scoped to the shop that owns it.
 *
 * `shopId` in the `where` is the ownership check: a rate belonging to another shop reads back as
 * `null`, so a caller snapshotting a rate onto a shop order can never take another seller's name,
 * speed, delivery window or price.
 */
export async function getShippingRate(
  shopId: string,
  rateId: string,
): Promise<ShopShippingRate | null> {
  return prisma.shippingRate.findFirst({
    where: { id: rateId, shopId },
    select: SHIPPING_RATE_SELECT,
  });
}

/**
 * Reads a shop's Stripe Connect capability flags by shop id, which the product publish rule and
 * the onboarding checklist gate on.
 *
 * The flags are written by `src/server/connect/onboarding.ts` and the `account.updated` webhook and
 * never here; this read exists so those two flags are read inside the shop domain like every other
 * shop field.
 */
export async function getShopCapabilities(shopId: string): Promise<ShopCapabilities | null> {
  return prisma.shop.findUnique({
    where: { id: shopId },
    select: {
      id: true,
      stripeAccountId: true,
      stripeChargesEnabled: true,
      stripePayoutsEnabled: true,
    },
  });
}
