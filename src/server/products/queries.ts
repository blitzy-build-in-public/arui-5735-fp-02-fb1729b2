import { Prisma, ProductStatus } from '@prisma/client';

import { shippingSpeedRank } from '@/lib/constants';
import { prisma } from '@/lib/prisma';

/**
 * The catalogue's read side: the only module that selects from `Product`,
 * `ProductImage`, `ProductVariant` and `ProductShippingRate`, and the sanctioned
 * reader of `Category` for the home page. Every other domain that needs those
 * rows — cart, orders, wishlist — comes through the functions exported here.
 *
 * Two rules hold in every query below. A public read carries `status: ACTIVE`
 * inside its `where`, so a draft or an archived listing can never resolve for a
 * visitor; a seller's own read carries the caller's `shopId` inside its `where`,
 * so a cross-shop read is impossible. Ownership is a filter in SQL, never a
 * post-filter in JavaScript over rows already fetched.
 *
 * Reviews are deliberately absent: `averageRating` and `ratingCount` are the
 * denormalized columns on `Product` that this domain owns, while the review list
 * is `listProductReviews` in `src/server/reviews/queries.ts`, because the
 * `Review` table belongs to the reviews domain. `/products/[slug]` calls both,
 * passing this module's returned product id to the review read.
 */

/** Page size of the seller's product list; matches `SEARCH_PAGE_SIZE`, which names only the search page. */
export const SHOP_PRODUCTS_PAGE_SIZE = 24;

/** How many of the most recently published listings the home page shows; there is no featured flag. */
const RECENT_PRODUCTS_LIMIT = 12;

/** One page of results together with the figures a `Pagination` component renders. */
export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageCount: number;
}

// ---------------------------------------------------------------------------
// Select constants
//
// Every query selects explicit columns: a bare `include` would expose a column
// added later without anyone deciding to. `satisfies` checks each constant
// against the generated select type while keeping every `true` a literal, which
// is what lets `Prisma.*GetPayload` derive the row type below.
// ---------------------------------------------------------------------------

/** Every column of one product photo. */
const PRODUCT_IMAGE_SELECT = {
  id: true,
  publicId: true,
  url: true,
  width: true,
  height: true,
  position: true,
  altText: true,
} satisfies Prisma.ProductImageSelect;

/** A product's whole photo set in gallery order: `position`, then `id` as the tie-breaker. */
const PRODUCT_IMAGE_ARGS = {
  select: PRODUCT_IMAGE_SELECT,
  orderBy: [{ position: 'asc' }, { id: 'asc' }],
} satisfies Prisma.Product$imagesArgs;

/**
 * Just the leading photo's URL, for the reads that render a thumbnail and need no description:
 * the seller's product list rows and the cart and checkout variant context.
 */
const PRIMARY_IMAGE_ARGS = {
  select: { url: true },
  orderBy: [{ position: 'asc' }, { id: 'asc' }],
  take: 1,
} satisfies Prisma.Product$imagesArgs;

/**
 * The leading photo's URL and its seller-authored alt text, for the home page's product cards:
 * the card renders the photo and falls back to the product title only when the seller wrote no
 * alt text. Kept apart from `PRIMARY_IMAGE_ARGS` so the seller rows and the cart variant context
 * keep selecting the single column they use.
 */
const RECENT_PRODUCT_IMAGE_ARGS = {
  select: { url: true, altText: true },
  orderBy: [{ position: 'asc' }, { id: 'asc' }],
  take: 1,
} satisfies Prisma.Product$imagesArgs;

/** Every column of one variant; out-of-stock variants are kept so the UI can render them sold out. */
const VARIANT_SELECT = {
  id: true,
  optionKey: true,
  label: true,
  options: true,
  priceCents: true,
  stock: true,
  sku: true,
} satisfies Prisma.ProductVariantSelect;

/** A product's variants ordered by their canonical option key, which is unique per product. */
const VARIANT_ARGS = {
  select: VARIANT_SELECT,
  orderBy: { optionKey: 'asc' },
} satisfies Prisma.Product$variantsArgs;

/** The variant stock columns a product card or list row sums into its inventory totals. */
const VARIANT_STOCK_ARGS = {
  select: { stock: true },
} satisfies Prisma.Product$variantsArgs;

/** The columns a rate carries wherever it is offered to a buyer. */
const SHIPPING_RATE_SELECT = {
  id: true,
  name: true,
  speed: true,
  priceCents: true,
  minDays: true,
  maxDays: true,
} satisfies Prisma.ShippingRateSelect;

/** The buyer-facing columns plus `isActive`, which only the seller's own edit form needs. */
const SHOP_SHIPPING_RATE_SELECT = {
  ...SHIPPING_RATE_SELECT,
  isActive: true,
} satisfies Prisma.ShippingRateSelect;

/** The rates a product offers publicly: a rate the shop archived is excluded in SQL. */
const ACTIVE_SHIPPING_RATE_ARGS = {
  where: { shippingRate: { isActive: true } },
  select: { shippingRate: { select: SHIPPING_RATE_SELECT } },
} satisfies Prisma.Product$shippingRatesArgs;

/**
 * The rates a product is assigned to for the seller's edit form, archived ones included, so the
 * form can flag a selection that would disappear from the storefront instead of dropping it.
 */
const ASSIGNED_SHIPPING_RATE_ARGS = {
  select: { shippingRate: { select: SHOP_SHIPPING_RATE_SELECT } },
} satisfies Prisma.Product$shippingRatesArgs;

/** Category columns shared by the product detail and the seller's edit form. */
const CATEGORY_BADGE_SELECT = {
  id: true,
  name: true,
  slug: true,
} satisfies Prisma.CategorySelect;

/** The shop identity a product page links to. */
const SHOP_STOREFRONT_SELECT = {
  id: true,
  name: true,
  slug: true,
  locationCity: true,
  locationRegion: true,
  locationCountry: true,
} satisfies Prisma.ShopSelect;

/** The shop identity a product card renders; the location stays off the card. */
const SHOP_BADGE_SELECT = {
  id: true,
  name: true,
  slug: true,
} satisfies Prisma.ShopSelect;

/** The public product detail: everything `/products/[slug]` renders, with active rates only. */
const PRODUCT_DETAIL_SELECT = {
  id: true,
  slug: true,
  title: true,
  description: true,
  priceCents: true,
  currency: true,
  status: true,
  optionNames: true,
  averageRating: true,
  ratingCount: true,
  publishedAt: true,
  createdAt: true,
  updatedAt: true,
  category: { select: CATEGORY_BADGE_SELECT },
  shop: { select: SHOP_STOREFRONT_SELECT },
  images: PRODUCT_IMAGE_ARGS,
  variants: VARIANT_ARGS,
  shippingRates: ACTIVE_SHIPPING_RATE_ARGS,
} satisfies Prisma.ProductSelect;

/** The seller's own product for the edit form: any status, and every assigned rate. */
const SHOP_PRODUCT_DETAIL_SELECT = {
  id: true,
  slug: true,
  title: true,
  description: true,
  priceCents: true,
  currency: true,
  status: true,
  optionNames: true,
  averageRating: true,
  ratingCount: true,
  publishedAt: true,
  updatedAt: true,
  categoryId: true,
  category: { select: CATEGORY_BADGE_SELECT },
  images: PRODUCT_IMAGE_ARGS,
  variants: VARIANT_ARGS,
  shippingRates: ASSIGNED_SHIPPING_RATE_ARGS,
} satisfies Prisma.ProductSelect;

/** One row of the seller's product list, with the stock columns its totals are summed from. */
const SHOP_PRODUCT_SUMMARY_SELECT = {
  id: true,
  slug: true,
  title: true,
  status: true,
  priceCents: true,
  currency: true,
  publishedAt: true,
  updatedAt: true,
  category: { select: { id: true, name: true } },
  images: PRIMARY_IMAGE_ARGS,
  variants: VARIANT_STOCK_ARGS,
} satisfies Prisma.ProductSelect;

/** One product card on the home page: its leading photo with the alt text that describes it. */
const RECENT_PRODUCT_SELECT = {
  id: true,
  slug: true,
  title: true,
  priceCents: true,
  currency: true,
  averageRating: true,
  ratingCount: true,
  publishedAt: true,
  shop: { select: SHOP_BADGE_SELECT },
  images: RECENT_PRODUCT_IMAGE_ARGS,
  variants: VARIANT_STOCK_ARGS,
} satisfies Prisma.ProductSelect;

/** One category tile on the home page. */
const HOME_CATEGORY_SELECT = {
  id: true,
  name: true,
  slug: true,
  description: true,
} satisfies Prisma.CategorySelect;

/** One cart or checkout line's live catalogue context: the variant, its product and its shop. */
const VARIANT_WITH_PRODUCT_SELECT = {
  ...VARIANT_SELECT,
  product: {
    select: {
      id: true,
      title: true,
      slug: true,
      status: true,
      priceCents: true,
      shop: { select: SHOP_BADGE_SELECT },
      images: PRIMARY_IMAGE_ARGS,
    },
  },
} satisfies Prisma.ProductVariantSelect;

// ---------------------------------------------------------------------------
// Row and payload types
//
// A query that maps onto its rows one-to-one exports a payload type derived from
// its select; a shape composed in JavaScript exports a hand-written interface.
// Both are nameable by `src/app/**`, `src/server/cart/*` and
// `src/server/orders/*`.
// ---------------------------------------------------------------------------

type ProductDetailRow = Prisma.ProductGetPayload<{ select: typeof PRODUCT_DETAIL_SELECT }>;
type ShopProductDetailRow = Prisma.ProductGetPayload<{ select: typeof SHOP_PRODUCT_DETAIL_SELECT }>;
type ShopProductSummaryRow = Prisma.ProductGetPayload<{ select: typeof SHOP_PRODUCT_SUMMARY_SELECT }>;
type RecentProductRow = Prisma.ProductGetPayload<{ select: typeof RECENT_PRODUCT_SELECT }>;
type VariantWithProductRow = Prisma.ProductVariantGetPayload<{
  select: typeof VARIANT_WITH_PRODUCT_SELECT;
}>;

/**
 * The shipping-speed enum as the generated client types it, read from a payload rather than
 * imported so this module's imports stay the three the catalogue read needs.
 */
type ShippingSpeedName = Prisma.ShippingRateGetPayload<{ select: { speed: true } }>['speed'];

/** One active shipping rate a product offers, flattened from its `ProductShippingRate` join row. */
export interface ShippingRateSummary {
  id: string;
  name: string;
  speed: ShippingSpeedName;
  priceCents: number;
  minDays: number;
  maxDays: number;
}

/**
 * The public product detail. Every property is the row's own except `shippingRates`, which is
 * flattened from the join rows, filtered to active rates and sorted by speed then price.
 */
export interface ProductDetail extends Omit<ProductDetailRow, 'shippingRates'> {
  shippingRates: ShippingRateSummary[];
}

/**
 * The seller's own product: any status, plus the ids of every rate it is assigned to and those
 * rates carrying `isActive` so the edit form can flag an archived one.
 */
export interface ShopProductDetail extends Omit<ShopProductDetailRow, 'shippingRates'> {
  shippingRateIds: string[];
  shippingRates: (ShippingRateSummary & { isActive: boolean })[];
}

/** One row of the seller's product list, with its inventory folded into totals. */
export interface ShopProductSummary {
  id: string;
  slug: string;
  title: string;
  status: ProductStatus;
  priceCents: number;
  currency: string;
  publishedAt: Date | null;
  updatedAt: Date;
  category: { id: string; name: string };
  primaryImageUrl: string | null;
  variantCount: number;
  totalStock: number;
  inStock: boolean;
}

/** One seeded category as the home page lists it; the taxonomy has no mutation surface. */
export type HomeCategory = Prisma.CategoryGetPayload<{ select: typeof HOME_CATEGORY_SELECT }>;

/** One product card on the home page: photo, title, price, rating and a stock signal. */
export interface RecentProduct {
  id: string;
  slug: string;
  title: string;
  priceCents: number;
  currency: string;
  averageRating: number | null;
  ratingCount: number;
  publishedAt: Date | null;
  shop: { id: string; name: string; slug: string };
  primaryImageUrl: string | null;
  primaryImageAlt: string | null;
  totalStock: number;
  inStock: boolean;
}

/**
 * One variant's live price and stock with the product and shop it belongs to. `productStatus` is
 * returned unfiltered so the caller can decide what an archived product means for a cart line or
 * a checkout.
 */
export interface VariantWithProduct {
  variantId: string;
  optionKey: string;
  label: string;
  options: Prisma.JsonValue;
  priceCents: number;
  stock: number;
  sku: string | null;
  productId: string;
  productTitle: string;
  productSlug: string;
  productStatus: ProductStatus;
  productPriceCents: number;
  shopId: string;
  shopName: string;
  shopSlug: string;
  imageUrl: string | null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Coerces a caller-supplied page number to a positive integer, so `undefined`, `NaN`, `Infinity`,
 * zero and a negative value all mean page 1 rather than an unbounded or negative skip.
 */
function normalizePage(page: number | undefined): number {
  if (page === undefined || !Number.isFinite(page)) {
    return 1;
  }
  const wholePage = Math.trunc(page);
  return wholePage >= 1 ? wholePage : 1;
}

/**
 * Orders shipping rates fastest speed first (STANDARD, then EXPRESS, then PRIORITY), then by
 * price ascending — the order both the product page and the seller's rate list show.
 */
function compareShippingRates(a: ShippingRateSummary, b: ShippingRateSummary): number {
  const bySpeed = shippingSpeedRank(a.speed) - shippingSpeedRank(b.speed);
  return bySpeed !== 0 ? bySpeed : a.priceCents - b.priceCents;
}

/** Total units on hand across a product's variants; a variant matrix is small by construction. */
function sumStock(variants: readonly { stock: number }[]): number {
  return variants.reduce((total, variant) => total + variant.stock, 0);
}

/** Shapes one row of the seller's product list, folding the variant stocks into inventory totals. */
function toShopProductSummary(row: ShopProductSummaryRow): ShopProductSummary {
  const totalStock = sumStock(row.variants);
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    status: row.status,
    priceCents: row.priceCents,
    currency: row.currency,
    publishedAt: row.publishedAt,
    updatedAt: row.updatedAt,
    category: row.category,
    primaryImageUrl: row.images[0]?.url ?? null,
    variantCount: row.variants.length,
    totalStock,
    inStock: totalStock > 0,
  };
}

/** Shapes one home-page product card from its row. */
function toRecentProduct(row: RecentProductRow): RecentProduct {
  const totalStock = sumStock(row.variants);
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    priceCents: row.priceCents,
    currency: row.currency,
    averageRating: row.averageRating,
    ratingCount: row.ratingCount,
    publishedAt: row.publishedAt,
    shop: row.shop,
    primaryImageUrl: row.images[0]?.url ?? null,
    primaryImageAlt: row.images[0]?.altText ?? null,
    totalStock,
    inStock: totalStock > 0,
  };
}

/** Flattens one variant row with its product and shop into the shape cart and checkout lines read. */
function toVariantWithProduct(row: VariantWithProductRow): VariantWithProduct {
  return {
    variantId: row.id,
    optionKey: row.optionKey,
    label: row.label,
    options: row.options,
    priceCents: row.priceCents,
    stock: row.stock,
    sku: row.sku,
    productId: row.product.id,
    productTitle: row.product.title,
    productSlug: row.product.slug,
    productStatus: row.product.status,
    productPriceCents: row.product.priceCents,
    shopId: row.product.shop.id,
    shopName: row.product.shop.name,
    shopSlug: row.product.shop.slug,
    imageUrl: row.product.images[0]?.url ?? null,
  };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/**
 * Reads one published product for its storefront page. `status: ACTIVE` sits in the `where`, so
 * a draft or archived listing resolves to `null` here; a seller's own view of it is
 * `getShopProduct`. Shipping rates are flattened from the join rows and sorted in memory.
 */
export async function getProductBySlug(slug: string): Promise<ProductDetail | null> {
  const product = await prisma.product.findUnique({
    where: { slug, status: ProductStatus.ACTIVE },
    select: PRODUCT_DETAIL_SELECT,
  });
  if (product === null) {
    return null;
  }

  return {
    ...product,
    shippingRates: product.shippingRates
      .map((assignment) => assignment.shippingRate)
      .sort(compareShippingRates),
  };
}

/**
 * Lists one shop's products for its own seller dashboard, in every status, newest activity first.
 * The `shopId` is the one the caller resolved from the session and it is a `where` filter, so
 * another shop's rows cannot appear here.
 */
export async function listShopProducts(
  shopId: string,
  options?: { page?: number },
): Promise<Paginated<ShopProductSummary>> {
  const page = normalizePage(options?.page);
  const where: Prisma.ProductWhereInput = { shopId };

  // One round trip for the page and the count, read in one snapshot so the paging figures
  // always describe the rows the caller receives.
  const [rows, total] = await prisma.$transaction([
    prisma.product.findMany({
      where,
      select: SHOP_PRODUCT_SUMMARY_SELECT,
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * SHOP_PRODUCTS_PAGE_SIZE,
      take: SHOP_PRODUCTS_PAGE_SIZE,
    }),
    prisma.product.count({ where }),
  ]);

  return {
    items: rows.map(toShopProductSummary),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / SHOP_PRODUCTS_PAGE_SIZE)),
  };
}

/**
 * Reads one product for its own seller's edit form: any status, every image and variant, and the
 * rates it is assigned to. Ownership is a `where` filter, so a foreign or absent product id
 * resolves to `null` and the page maps that to `notFound()`.
 */
export async function getShopProduct(
  productId: string,
  shopId: string,
): Promise<ShopProductDetail | null> {
  const product = await prisma.product.findUnique({
    where: { id: productId, shopId },
    select: SHOP_PRODUCT_DETAIL_SELECT,
  });
  if (product === null) {
    return null;
  }

  const shippingRates = product.shippingRates
    .map((assignment) => assignment.shippingRate)
    .sort(compareShippingRates);

  return {
    ...product,
    shippingRateIds: shippingRates.map((rate) => rate.id),
    shippingRates,
  };
}

/** Lists the seeded categories for the home page; the taxonomy is seed-only and has no write path. */
export async function listHomeCategories(): Promise<HomeCategory[]> {
  return prisma.category.findMany({
    select: HOME_CATEGORY_SELECT,
    orderBy: { name: 'asc' },
  });
}

/**
 * Lists the home page's product cards: the most recently published `ACTIVE` listings, newest
 * `publishedAt` first, capped at twelve. There is no featured flag, so recency is the rule.
 */
export async function listRecentProducts(): Promise<RecentProduct[]> {
  const rows = await prisma.product.findMany({
    where: { status: ProductStatus.ACTIVE },
    select: RECENT_PRODUCT_SELECT,
    orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
    take: RECENT_PRODUCTS_LIMIT,
  });

  return rows.map(toRecentProduct);
}

/**
 * Reads the live price, stock and product context of the variants a cart or a checkout names —
 * the only way another domain may reach `ProductVariant`. No status filter applies here: the
 * caller decides what an archived product means, which is why `productStatus` comes back with
 * each row. An id that no longer exists is simply absent from the result.
 */
export async function listVariantsByIds(
  variantIds: readonly string[],
): Promise<VariantWithProduct[]> {
  // De-duplicated first: a cart can name the same variant twice and the answer is one row.
  const ids = [...new Set(variantIds)];
  if (ids.length === 0) {
    return [];
  }

  const rows = await prisma.productVariant.findMany({
    where: { id: { in: ids } },
    select: VARIANT_WITH_PRODUCT_SELECT,
    orderBy: { id: 'asc' },
  });

  return rows.map(toVariantWithProduct);
}

/**
 * Reads one product's status for callers that only need to know whether it exists and is live —
 * the wishlist toggle refuses a product that is absent or not `ACTIVE`. Returns `null` when no
 * such product exists.
 */
export async function getProductStatus(productId: string): Promise<ProductStatus | null> {
  const product = await prisma.product.findUnique({
    where: { id: productId },
    select: { status: true },
  });
  return product?.status ?? null;
}

