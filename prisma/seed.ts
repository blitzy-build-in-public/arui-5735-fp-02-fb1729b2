// Idempotent demo dataset for the handmade-crafts marketplace.
//
// Run with `npm run prisma:seed` (that is `prisma db seed`, which loads `.env` into the child
// process) or `tsx prisma/seed.ts` with DATABASE_URL already exported.
//
// Every row is written with an `upsert` on its natural key and an empty `update`, so a second
// run neither duplicates a row nor overwrites one a user has since edited. Three models carry
// no natural unique key: a shop may reuse a shipping rate's name once the old rate is
// archived, and `OrderItem` and `ShopOrderEvent` are identified by nothing but their id — each
// therefore gets a deterministic explicit id and is upserted on it. Two writes are conditional
// rather than blind, and each compares the stored value before writing: a product's rating
// aggregate, and the administrator's password hash, which is replaced only when the supplied
// ADMIN_PASSWORD does not verify against the stored one. Every business timestamp —
// placedAt, shippedAt, deliveredAt, publishedAt, event and review times, and each row's
// createdAt — is derived from SEED_BASE rather than read from the clock, so two runs write the
// same dataset; Prisma still stamps `updatedAt` itself, and nothing here rewrites a row on a
// second run, so those columns do not move either.
//
// This script imports only pure leaves under `src/`: `src/lib/validations/auth.ts` for the
// email rule and `src/server/products/variants.ts` for the canonical option key. Neither reads
// `src/lib/env.ts`, which throws at import unless every Stripe, Cloudinary and next-auth
// variable is set. `tests/support/test-env.ts` — the placeholder environment the test suites
// load as a Vitest setup file — is sourced once `assertDatabaseUrl()` has passed, so a run
// still fails fast on a missing DATABASE_URL instead of having that module fill it in, while
// the remaining variables the application's modules expect are present for anything this
// script loads afterwards.

import type { Prisma, PrismaClient } from '@prisma/client';
import { compare, hash } from 'bcryptjs';

// File-relative rather than through the `@/` alias: this script is run by `tsx` outside the
// Next.js and Vitest module graphs, where the alias resolves only when the working directory
// happens to sit under the repository's tsconfig.
import { emailSchema } from '../src/lib/validations/auth';
import { canonicalOptionKey } from '../src/server/products/variants';

/** The fixed instant every seeded timestamp is derived from. */
const SEED_BASE = new Date('2026-11-01T12:00:00.000Z');

/** Shifts SEED_BASE by a whole number of days, negative for the past. */
const daysFromBase = (days: number): Date =>
  new Date(SEED_BASE.getTime() + days * 24 * 60 * 60 * 1000);

/** The commission the platform starts with: 15.00% expressed in basis points. */
const PLATFORM_FEE_BPS = 1500;

/** The password the three demo accounts share; hashed once for all three below. */
const DEMO_PASSWORD = 'Password123!';

type SeedRole = 'BUYER' | 'SELLER' | 'ADMIN';
type SeedShippingSpeed = 'STANDARD' | 'EXPRESS' | 'PRIORITY';
type SeedEventType = 'PLACED' | 'SHIPPED' | 'DELIVERED';

/** One option-name/value pair set: the keys are the product's declared option names. */
type VariantOptionValues = Record<string, string>;

interface CategorySeed {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
}

interface UserSeed {
  readonly email: string;
  readonly name: string;
  readonly role: SeedRole;
}

interface ShopSeed {
  readonly slug: string;
  readonly name: string;
  readonly ownerEmail: string;
  readonly about: string;
  readonly locationCity: string;
  readonly locationRegion: string;
  readonly locationCountry: string;
  readonly stripeAccountId: string;
  readonly bannerPublicId: string;
  readonly bannerUrl: string;
  readonly logoPublicId: string;
  readonly logoUrl: string;
}

interface ShippingRateSeed {
  readonly id: string;
  readonly shopSlug: string;
  readonly name: string;
  readonly speed: SeedShippingSpeed;
  readonly priceCents: number;
  readonly minDays: number;
  readonly maxDays: number;
}

interface VariantSeed {
  readonly options: VariantOptionValues;
  readonly priceCents: number;
  readonly stock: number;
}

interface ProductSeed {
  readonly shopSlug: string;
  readonly categorySlug: string;
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  readonly priceCents: number;
  readonly optionNames: readonly string[];
  readonly altText: string;
  /** Whether the product also offers its shop's Priority overnight rate. */
  readonly priorityShipping: boolean;
  readonly variants: readonly VariantSeed[];
}

const CATEGORIES: readonly CategorySeed[] = [
  { slug: 'pottery', name: 'Pottery', description: 'Hand-thrown and hand-built ceramics.' },
  { slug: 'textiles', name: 'Textiles', description: 'Woven, knitted and block-printed cloth.' },
  { slug: 'jewelry', name: 'Jewelry', description: 'Hand-forged metal and beaded pieces.' },
  {
    slug: 'woodworking',
    name: 'Woodworking',
    description: 'Turned and carved heirloom wood pieces.',
  },
  {
    slug: 'candles-and-soaps',
    name: 'Candles & Soaps',
    description: 'Small-batch home fragrance and cold-process soap.',
  },
  { slug: 'paper-goods', name: 'Paper Goods', description: 'Letterpress cards and stationery.' },
];

const DEMO_USERS: readonly UserSeed[] = [
  { email: 'seller1@example.com', name: 'Maya Alvarez', role: 'SELLER' },
  { email: 'seller2@example.com', name: 'Jonas Weber', role: 'SELLER' },
  { email: 'buyer@example.com', name: 'Priya Raman', role: 'BUYER' },
];

const SHOPS: readonly ShopSeed[] = [
  {
    slug: 'clay-and-kiln',
    name: 'Clay & Kiln Studio',
    ownerEmail: 'seller1@example.com',
    about:
      'Portland ceramics thrown by hand in small batches, from speckled stoneware mugs to glazed serving bowls.',
    locationCity: 'Portland',
    locationRegion: 'Oregon',
    locationCountry: 'United States',
    stripeAccountId: 'acct_seed_clay_and_kiln',
    bannerPublicId: 'seed/shop-banner-01',
    bannerUrl: '/seed/shop-banner-01.svg',
    logoPublicId: 'seed/shop-logo-01',
    logoUrl: '/seed/shop-logo-01.svg',
  },
  {
    slug: 'loom-and-thread',
    name: 'Loom & Thread',
    ownerEmail: 'seller2@example.com',
    about:
      'Austin cloth and woodwork finished by hand, from knitted throws and block-printed runners to oiled spoons.',
    locationCity: 'Austin',
    locationRegion: 'Texas',
    locationCountry: 'United States',
    stripeAccountId: 'acct_seed_loom_and_thread',
    bannerPublicId: 'seed/shop-banner-02',
    bannerUrl: '/seed/shop-banner-02.svg',
    logoPublicId: 'seed/shop-logo-02',
    logoUrl: '/seed/shop-logo-02.svg',
  },
];

const SHIPPING_RATES: readonly ShippingRateSeed[] = [
  {
    id: 'seed-rate-clay-and-kiln-standard',
    shopSlug: 'clay-and-kiln',
    name: 'Standard shipping',
    speed: 'STANDARD',
    priceCents: 599,
    minDays: 3,
    maxDays: 5,
  },
  {
    id: 'seed-rate-clay-and-kiln-express',
    shopSlug: 'clay-and-kiln',
    name: 'Express shipping',
    speed: 'EXPRESS',
    priceCents: 1299,
    minDays: 1,
    maxDays: 2,
  },
  {
    id: 'seed-rate-clay-and-kiln-priority',
    shopSlug: 'clay-and-kiln',
    name: 'Priority overnight',
    speed: 'PRIORITY',
    priceCents: 2499,
    minDays: 1,
    maxDays: 1,
  },
  {
    id: 'seed-rate-loom-and-thread-standard',
    shopSlug: 'loom-and-thread',
    name: 'Standard shipping',
    speed: 'STANDARD',
    priceCents: 499,
    minDays: 3,
    maxDays: 5,
  },
  {
    id: 'seed-rate-loom-and-thread-express',
    shopSlug: 'loom-and-thread',
    name: 'Express shipping',
    speed: 'EXPRESS',
    priceCents: 1199,
    minDays: 1,
    maxDays: 2,
  },
  {
    id: 'seed-rate-loom-and-thread-priority',
    shopSlug: 'loom-and-thread',
    name: 'Priority overnight',
    speed: 'PRIORITY',
    priceCents: 2299,
    minDays: 1,
    maxDays: 1,
  },
];

/** The key a lookup map stores a shipping rate under: one rate per shop and speed. */
const rateKey = (shopSlug: string, speed: SeedShippingSpeed): string => `${shopSlug}|${speed}`;

/** The initial of each word in an option value, capped at three letters, for a stable SKU. */
const skuToken = (value: string): string =>
  value
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase())
    .filter((part) => part !== '')
    .join('-');

/**
 * Reads one option value by its declared name for the label and the SKU, failing loudly on a
 * blank or missing one rather than writing a row no other code could match.
 */
function readOptionValue(
  optionNames: readonly string[],
  options: VariantOptionValues,
  declaredName: string,
): string {
  if (!Object.hasOwn(options, declaredName)) {
    throw new Error(
      `Seed variant is missing the option "${declaredName}" (declared options: ${optionNames.join(', ')}).`,
    );
  }
  const value = options[declaredName];
  const trimmed = value === undefined ? '' : value.trim();
  if (trimmed === '') {
    throw new Error(
      `Seed variant has a blank value for the option "${declaredName}" (declared options: ${optionNames.join(', ')}).`,
    );
  }
  return trimmed;
}

/** The buyer-facing label of one combination: its values in declared order, joined by ' / '. */
function variantLabel(optionNames: readonly string[], options: VariantOptionValues): string {
  return optionNames.map((name) => readOptionValue(optionNames, options, name)).join(' / ');
}

/** A stable stock code for one variant, scoped by its shop and built from its option values. */
function variantSku(
  shopSlug: string,
  optionNames: readonly string[],
  options: VariantOptionValues,
): string {
  const prefix = shopSlug === 'clay-and-kiln' ? 'CK' : 'LT';
  const tokens = optionNames.map((name) => skuToken(readOptionValue(optionNames, options, name)));
  return [prefix, ...tokens].join('-');
}

/**
 * Reads a value a previous seed step wrote, failing with the missing key rather than letting
 * a later step write a row with an undefined parent id.
 */
function requireFound<T>(map: ReadonlyMap<string, T>, key: string, what: string): T {
  const value = map.get(key);
  if (value === undefined) {
    throw new Error(`Seed data is inconsistent: no ${what} was written for "${key}".`);
  }
  return value;
}

/**
 * The twelve published products, in the order that numbers their placeholder photos: entry
 * *n* is illustrated by `/seed/product-NN.svg`, and is published three days after entry
 * *n - 1*, so the home page's newest-first list has a deterministic order. Each asset is a
 * local SVG under `public/seed/` and its `publicId` deliberately sits outside any
 * `shops/<shopId>/` prefix, so the Cloudinary deletion path can never touch it.
 */
const PRODUCTS: readonly ProductSeed[] = [
  {
    shopSlug: 'clay-and-kiln',
    categorySlug: 'pottery',
    slug: 'terracotta-planter',
    title: 'Terracotta Planter',
    description:
      'Thrown from iron-rich terracotta and left unglazed so roots can breathe. Each planter keeps its throwing rings and has a drainage hole in the base.',
    priceCents: 3400,
    optionNames: ['Size'],
    altText: 'A hand-thrown terracotta planter on a pale lavender backdrop',
    priorityShipping: false,
    variants: [
      { options: { Size: 'Small' }, priceCents: 3400, stock: 20 },
      { options: { Size: 'Large' }, priceCents: 5200, stock: 12 },
    ],
  },
  {
    shopSlug: 'clay-and-kiln',
    categorySlug: 'pottery',
    slug: 'hand-thrown-serving-bowl',
    title: 'Hand-Thrown Serving Bowl',
    description:
      'A wide serving bowl thrown in speckled stoneware with a satin glaze inside and out. Generous enough for a shared salad, sturdy enough for weeknight pasta.',
    priceCents: 6400,
    optionNames: ['Size'],
    altText: 'Stacked handmade bowls on a pale lavender backdrop',
    priorityShipping: false,
    variants: [
      { options: { Size: 'Small' }, priceCents: 6400, stock: 14 },
      { options: { Size: 'Medium' }, priceCents: 7800, stock: 10 },
      { options: { Size: 'Large' }, priceCents: 9200, stock: 6 },
    ],
  },
  {
    shopSlug: 'loom-and-thread',
    categorySlug: 'textiles',
    slug: 'block-printed-table-runner',
    title: 'Block-Printed Table Runner',
    description:
      'Hand-carved blocks print a repeating loom pattern onto washed cotton. A sewn hem keeps it hanging square and draping flat across the table.',
    priceCents: 5800,
    optionNames: ['Size'],
    altText: 'A woven block-printed patch inside a sewn hem, on a neutral cloth tile',
    priorityShipping: false,
    variants: [
      { options: { Size: 'Six-seat' }, priceCents: 5800, stock: 11 },
      { options: { Size: 'Eight-seat' }, priceCents: 7200, stock: 6 },
    ],
  },
  {
    shopSlug: 'loom-and-thread',
    categorySlug: 'textiles',
    slug: 'linen-kitchen-towel',
    title: 'Linen Kitchen Towel',
    description:
      'Woven from European flax and pre-washed for a soft, absorbent hand. The set folds into three bands that hang neatly from the oven rail.',
    priceCents: 2400,
    optionNames: ['Color'],
    altText: 'Three stacked folded fabric bands in graduating shades of violet',
    priorityShipping: false,
    variants: [
      { options: { Color: 'Natural' }, priceCents: 2400, stock: 32 },
      { options: { Color: 'Indigo' }, priceCents: 2400, stock: 26 },
      { options: { Color: 'Terracotta' }, priceCents: 2400, stock: 18 },
    ],
  },
  {
    shopSlug: 'clay-and-kiln',
    categorySlug: 'jewelry',
    slug: 'hammered-brass-earrings',
    title: 'Hammered Brass Earrings',
    description:
      'A faceted teardrop struck from solid brass with a hammered face. Light enough for all-day wear, with a warm patina that deepens as it ages.',
    priceCents: 5400,
    optionNames: ['Color'],
    altText: 'A faceted teardrop pendant on a warm blush backdrop',
    priorityShipping: false,
    variants: [
      { options: { Color: 'Brass' }, priceCents: 5400, stock: 9 },
      { options: { Color: 'Oxidized Silver' }, priceCents: 5400, stock: 7 },
    ],
  },
  {
    shopSlug: 'clay-and-kiln',
    categorySlug: 'pottery',
    slug: 'speckled-stoneware-mug',
    title: 'Speckled Stoneware Mug',
    description:
      'Thrown in speckled stoneware with a comfortable pulled handle and a glazed lip. Each mug keeps the potter\u2019s throwing rings on its brushed surface.',
    priceCents: 3800,
    optionNames: ['Size', 'Color'],
    altText: 'Three overlapping stoneware rings on a muted panel',
    priorityShipping: true,
    variants: [
      { options: { Size: 'Small', Color: 'Oatmeal' }, priceCents: 3800, stock: 22 },
      { options: { Size: 'Small', Color: 'Cobalt' }, priceCents: 3800, stock: 16 },
      { options: { Size: 'Large', Color: 'Oatmeal' }, priceCents: 4600, stock: 12 },
      { options: { Size: 'Large', Color: 'Cobalt' }, priceCents: 4600, stock: 9 },
    ],
  },
  {
    shopSlug: 'loom-and-thread',
    categorySlug: 'woodworking',
    slug: 'ambrosia-maple-cutting-board',
    title: 'Ambrosia Maple Cutting Board',
    description:
      'Cut from a single ambrosia maple plank so no two boards share the same grain. Sealed with food-safe oil and finished with a hand-shaped finger hold.',
    priceCents: 8900,
    optionNames: ['Size'],
    altText: 'A wooden plank with wood-grain rings on a pale blue backdrop',
    priorityShipping: false,
    variants: [
      { options: { Size: 'Small' }, priceCents: 8900, stock: 7 },
      { options: { Size: 'Medium' }, priceCents: 11400, stock: 4 },
      { options: { Size: 'Large' }, priceCents: 14900, stock: 2 },
    ],
  },
  {
    shopSlug: 'loom-and-thread',
    categorySlug: 'woodworking',
    slug: 'walnut-serving-spoon',
    title: 'Walnut Serving Spoon',
    description:
      'Carved from black walnut with a deep oval bowl for dressing a salad. Finished with beeswax so it sits easily in the hand and never scratches a bowl.',
    priceCents: 3400,
    optionNames: ['Finish'],
    altText: 'Two crossed wooden spoons on a round disc',
    priorityShipping: false,
    variants: [
      { options: { Finish: 'Natural Walnut' }, priceCents: 3400, stock: 15 },
      { options: { Finish: 'Beeswax Oiled' }, priceCents: 3600, stock: 13 },
    ],
  },
  {
    shopSlug: 'clay-and-kiln',
    categorySlug: 'candles-and-soaps',
    slug: 'soy-wax-market-candle',
    title: 'Soy Wax Market Candle',
    description:
      'Poured in small batches with soy wax and a cotton wick for a clean, even burn. Each market glass holds roughly forty hours of gentle fragrance.',
    priceCents: 2600,
    optionNames: ['Scent'],
    altText: 'A pillar candle on a soft violet backdrop',
    priorityShipping: false,
    variants: [
      { options: { Scent: 'Cedar Smoke' }, priceCents: 2600, stock: 30 },
      { options: { Scent: 'Fig Honey' }, priceCents: 2600, stock: 25 },
      // Sold out on purpose: the product page's stock badge and the cart's live quantity cap
      // need a variant that is genuinely at zero to show against.
      { options: { Scent: 'Lavender' }, priceCents: 2600, stock: 0 },
    ],
  },
  {
    shopSlug: 'clay-and-kiln',
    categorySlug: 'candles-and-soaps',
    slug: 'oatmeal-honey-soap-bar',
    title: 'Oatmeal & Honey Soap Bar',
    description:
      'Cold-processed with colloidal oatmeal and honey, so it lathers softly and leaves no squeak. Cured for six weeks on the rack before it is wrapped.',
    priceCents: 900,
    optionNames: ['Size'],
    altText: 'An oatmeal and honey soap bar with soap bubbles rising above it',
    priorityShipping: false,
    variants: [
      { options: { Size: 'Single bar' }, priceCents: 900, stock: 40 },
      { options: { Size: 'Three-pack' }, priceCents: 2400, stock: 22 },
    ],
  },
  {
    shopSlug: 'loom-and-thread',
    categorySlug: 'textiles',
    slug: 'chunky-knit-throw-blanket',
    title: 'Chunky Knit Throw Blanket',
    description:
      'Hand-knitted from a chunky merino roving in a rib that traps the warmth. Large enough to cover a sofa back, soft enough to live on the arm of a chair.',
    priceCents: 12800,
    optionNames: ['Size'],
    altText: 'A sealed envelope on a pale lavender backdrop',
    priorityShipping: true,
    variants: [
      { options: { Size: 'Throw' }, priceCents: 12800, stock: 8 },
      { options: { Size: 'Oversized' }, priceCents: 15600, stock: 5 },
    ],
  },
  {
    shopSlug: 'loom-and-thread',
    categorySlug: 'paper-goods',
    slug: 'letterpress-greeting-card-set',
    title: 'Letterpress Greeting Card Set',
    description:
      'Letterpress printed on cotton rag paper with a soft deckled edge. Each set carries three blank cards and three envelopes, banded with a paper sleeve.',
    priceCents: 1600,
    optionNames: ['Color'],
    altText: 'A stitched notebook with three offset white sheets on a lavender background',
    priorityShipping: false,
    variants: [
      { options: { Color: 'Ecru' }, priceCents: 1600, stock: 45 },
      { options: { Color: 'Slate' }, priceCents: 1600, stock: 38 },
    ],
  },
];

/** One purchased line of the delivered demo order, identified by the variant it bought. */
interface OrderItemSeed {
  readonly id: string;
  readonly productSlug: string;
  readonly options: VariantOptionValues;
  readonly quantity: number;
}

/** One seller's share of the delivered demo order. */
interface ShopOrderSeed {
  readonly shopSlug: string;
  /** The speed of the shipping rate the buyer chose for this shop. */
  readonly shippingSpeed: SeedShippingSpeed;
  readonly trackingCarrier: string;
  readonly trackingNumber: string;
  readonly stripeTransferId: string;
  /** Deterministic id prefix of this shop order's timeline events. */
  readonly eventIdPrefix: string;
}

interface ReviewSeed {
  readonly orderItemId: string;
  readonly rating: number;
  readonly title: string;
  readonly body: string;
  readonly createdAt: Date;
}

/** A shipping rate as it was persisted, so an order snapshot quotes the row that exists. */
interface SeededRate {
  readonly id: string;
  readonly name: string;
  readonly speed: SeedShippingSpeed;
  readonly priceCents: number;
  readonly minDays: number;
  readonly maxDays: number;
}

/** A variant as it was persisted, carrying what an order line snapshots from it. */
interface SeededVariant {
  readonly id: string;
  readonly productId: string;
  readonly shopId: string;
  readonly productTitle: string;
  readonly imageUrl: string;
  readonly label: string;
  readonly priceCents: number;
}

/** The identifiers a later seed step resolves its parents from. */
interface SeededIds {
  readonly userIds: ReadonlyMap<string, string>;
  readonly shopIds: ReadonlyMap<string, string>;
  readonly rates: ReadonlyMap<string, SeededRate>;
  readonly variants: ReadonlyMap<string, SeededVariant>;
}

/** The row counts the closing summary reports, read back from the database. */
interface SeedSummary {
  readonly categories: number;
  readonly users: number;
  readonly admins: number;
  readonly shops: number;
  readonly shippingRates: number;
  readonly products: number;
  readonly productImages: number;
  readonly productVariants: number;
  readonly productShippingRates: number;
  readonly platformSettings: number;
  readonly orders: number;
  readonly shopOrders: number;
  readonly orderItems: number;
  readonly shopOrderEvents: number;
  readonly sellerTransfers: number;
  readonly reviews: number;
}

const BUYER_EMAIL = 'buyer@example.com';
const PLATFORM_FEE_KEY = 'platform_fee_bps';
const ORDER_NUMBER = 'SEED-ORD-0001';

/** Days after SEED_BASE at which the delivered order was shipped and delivered. */
const SHIPPED_OFFSET_DAYS = 1;
const DELIVERED_OFFSET_DAYS = 4;

/** The delivery address snapshot: copied onto the order and onto every shop order in it. */
const SHIP_TO = {
  shipToName: 'Priya Raman',
  shipToLine1: '1420 SE Alder Street',
  shipToLine2: 'Apt 3',
  shipToCity: 'Portland',
  shipToRegion: 'Oregon',
  shipToPostalCode: '97214',
  shipToCountry: 'United States',
  shipToPhone: '+1-503-555-0142',
} as const;

/**
 * The three lines of the delivered order. Prices, titles and labels are taken from the
 * catalogue rows these reference rather than repeated here, so a snapshot can never disagree
 * with the product it came from.
 */
const ORDER_ITEM_SEEDS: readonly OrderItemSeed[] = [
  {
    id: 'seed-order-item-1',
    productSlug: 'speckled-stoneware-mug',
    options: { Size: 'Small', Color: 'Cobalt' },
    quantity: 2,
  },
  {
    id: 'seed-order-item-2',
    productSlug: 'soy-wax-market-candle',
    options: { Scent: 'Cedar Smoke' },
    quantity: 1,
  },
  {
    id: 'seed-order-item-3',
    productSlug: 'linen-kitchen-towel',
    options: { Color: 'Natural' },
    quantity: 2,
  },
];

const SHOP_ORDER_SEEDS: readonly ShopOrderSeed[] = [
  {
    shopSlug: 'clay-and-kiln',
    shippingSpeed: 'STANDARD',
    trackingCarrier: 'UPS',
    trackingNumber: '1Z999AA10123456784',
    stripeTransferId: 'tr_seed_0001',
    eventIdPrefix: 'seed-event-clay-and-kiln',
  },
  {
    shopSlug: 'loom-and-thread',
    shippingSpeed: 'STANDARD',
    trackingCarrier: 'USPS',
    trackingNumber: '9400111899223197428490',
    stripeTransferId: 'tr_seed_0002',
    eventIdPrefix: 'seed-event-loom-and-thread',
  },
];

/**
 * Two verified reviews, one on the first line of each shop order, so the rating filter and the
 * products' denormalized ratings have live data to work with.
 */
const REVIEW_SEEDS: readonly ReviewSeed[] = [
  {
    orderItemId: 'seed-order-item-1',
    rating: 5,
    title: 'Beautiful glaze, arrived perfectly packed',
    body: 'The cobalt glaze is even richer in person, and the mug holds heat through a slow morning.',
    createdAt: daysFromBase(5),
  },
  {
    orderItemId: 'seed-order-item-3',
    rating: 4,
    title: 'Softens after the first wash',
    body: 'Generous size and a lovely natural tone; the weave was a little stiff until its first wash.',
    createdAt: daysFromBase(6),
  },
];

/** Looks up a product declaration, failing with the slug rather than seeding a partial line. */
function requireProductSeed(slug: string): ProductSeed {
  const product = PRODUCTS.find((entry) => entry.slug === slug);
  if (product === undefined) {
    throw new Error(`Seed data is inconsistent: no product is declared with the slug "${slug}".`);
  }
  return product;
}

/** Looks up a shop declaration, which is where a shop order's seller is recorded. */
function requireShopSeed(slug: string): ShopSeed {
  const shop = SHOPS.find((entry) => entry.slug === slug);
  if (shop === undefined) {
    throw new Error(`Seed data is inconsistent: no shop is declared with the slug "${slug}".`);
  }
  return shop;
}

/**
 * Fails fast with one line naming the variable: `prisma db seed` loads `.env` into this
 * process, while a bare `tsx prisma/seed.ts` does not, and Prisma's own failure would name
 * neither the missing variable nor how to supply it.
 *
 * It has to check before the Prisma client is loaded, because loading `@prisma/client` is
 * what pulls the nearest `.env` into `process.env`; check any later and it reads a
 * DATABASE_URL this run was never given and passes on a missing connection string.
 */
function assertDatabaseUrl(): void {
  const value = process.env.DATABASE_URL;
  if (value === undefined || value.trim() === '') {
    console.error(
      'prisma/seed.ts: DATABASE_URL is not set — run `npm run prisma:seed` (which loads .env) or export DATABASE_URL first.',
    );
    process.exit(1);
  }
}

/**
 * Reads the administrator credentials from the environment. The administrator is seeded only
 * when both are present, because a default administrator password shipped in the repository
 * would be a published credential; the password is kept verbatim, since a real one may
 * contain spaces.
 *
 * The address is checked with `emailSchema`, the rule the sign-in form parses with, and the
 * value that rule returns is the one stored — trimmed and lowercased — so a seeded
 * administrator is always an account whose credentials sign-in can find. A value that rule
 * refuses fails the run here rather than writing an administrator nobody can sign in as; the
 * message names the variable and never echoes its value.
 *
 * Both variables are read straight from `process.env` rather than through `src/lib/env.ts`,
 * which throws at import unless every Stripe, Cloudinary and next-auth variable is set: this
 * script has to run with `DATABASE_URL` alone.
 */
function readAdminCredentials(): { email: string; password: string } | null {
  const email = (process.env.ADMIN_EMAIL ?? '').trim();
  const password = process.env.ADMIN_PASSWORD ?? '';
  if (email === '' || password.trim() === '') {
    return null;
  }
  const parsed = emailSchema.safeParse(email);
  if (!parsed.success) {
    throw new Error(
      'prisma/seed.ts: ADMIN_EMAIL must be a valid email address — supply a valid address, or unset ADMIN_EMAIL and ADMIN_PASSWORD to skip the administrator.',
    );
  }
  return { email: parsed.data, password };
}

/** Writes the commission setting every checkout reads; without it no order can be priced. */
async function seedPlatformSetting(tx: Prisma.TransactionClient): Promise<void> {
  await tx.platformSetting.upsert({
    where: { key: PLATFORM_FEE_KEY },
    create: { key: PLATFORM_FEE_KEY, value: String(PLATFORM_FEE_BPS), updatedById: null },
    update: {},
  });
}

/** Writes the six categories and returns their ids by slug. */
async function seedCategories(tx: Prisma.TransactionClient): Promise<Map<string, string>> {
  const ids = new Map<string, string>();

  for (const category of CATEGORIES) {
    const row = await tx.category.upsert({
      where: { slug: category.slug },
      create: {
        slug: category.slug,
        name: category.name,
        description: category.description,
        createdAt: SEED_BASE,
      },
      update: {},
      select: { id: true },
    });
    ids.set(category.slug, row.id);
  }

  return ids;
}

/**
 * Writes the three demo accounts and, when the environment supplies both variables, the
 * administrator. Returns the ids by email.
 *
 * The administrator's row must end up an `ADMIN` whose stored hash verifies against the
 * supplied password, which is what `printSummary` reports; an address already held by another
 * role is refused rather than promoted, and an `ADMIN` row is rewired to the supplied password
 * when the stored hash no longer matches it.
 */
async function seedUsers(
  tx: Prisma.TransactionClient,
  demoPasswordHash: string,
  admin: { email: string; password: string } | null,
  adminPasswordHash: string | null,
): Promise<Map<string, string>> {
  const ids = new Map<string, string>();

  for (const user of DEMO_USERS) {
    const row = await tx.user.upsert({
      where: { email: user.email },
      create: {
        email: user.email,
        name: user.name,
        role: user.role,
        passwordHash: demoPasswordHash,
        createdAt: SEED_BASE,
      },
      update: {},
      select: { id: true },
    });
    ids.set(user.email, row.id);
  }

  if (admin !== null && adminPasswordHash !== null) {
    // The upsert keeps an existing row as it stands and reads back the two values that decide
    // whether that row can be the administrator this run reports: the role and the stored hash.
    const row = await tx.user.upsert({
      where: { email: admin.email },
      create: {
        email: admin.email,
        name: 'Marketplace Admin',
        role: 'ADMIN',
        passwordHash: adminPasswordHash,
        createdAt: SEED_BASE,
      },
      update: {},
      select: { id: true, role: true, passwordHash: true },
    });

    // Taking over an account that belongs to a buyer or a seller would hand the environment's
    // holder that person's orders, shop and reviews, so the run stops instead: failing here
    // rolls the whole transaction back rather than leaving a summary that calls it the
    // administrator while the row is not one.
    if (row.role !== 'ADMIN') {
      throw new Error(
        `prisma/seed.ts: ADMIN_EMAIL ${admin.email} already belongs to a ${row.role} account — supply an ADMIN_EMAIL that is not in use, or change the role of that account first.`,
      );
    }

    // An existing administrator's stored hash is replaced only when it does not verify against
    // the password the environment supplies, so a rotated ADMIN_PASSWORD still signs in while a
    // second run with the same one rewrites nothing.
    if (!(await compare(admin.password, row.passwordHash))) {
      await tx.user.update({
        where: { id: row.id },
        data: { passwordHash: adminPasswordHash },
      });
    }

    ids.set(admin.email, row.id);
  }

  return ids;
}

/**
 * Writes the two storefronts. Both connected accounts report their capabilities as enabled,
 * because publishing a product requires `stripeChargesEnabled`.
 */
async function seedShops(
  tx: Prisma.TransactionClient,
  userIds: ReadonlyMap<string, string>,
): Promise<Map<string, string>> {
  const ids = new Map<string, string>();

  for (const shop of SHOPS) {
    const ownerId = requireFound(userIds, shop.ownerEmail, 'user');
    const row = await tx.shop.upsert({
      where: { slug: shop.slug },
      create: {
        ownerId,
        name: shop.name,
        slug: shop.slug,
        about: shop.about,
        locationCity: shop.locationCity,
        locationRegion: shop.locationRegion,
        locationCountry: shop.locationCountry,
        stripeAccountId: shop.stripeAccountId,
        stripeChargesEnabled: true,
        stripePayoutsEnabled: true,
        bannerPublicId: shop.bannerPublicId,
        bannerUrl: shop.bannerUrl,
        logoPublicId: shop.logoPublicId,
        logoUrl: shop.logoUrl,
        createdAt: SEED_BASE,
      },
      update: {},
      select: { id: true },
    });
    ids.set(shop.slug, row.id);
  }

  return ids;
}

/**
 * Writes each shop's three shipping rates. A rate has no natural unique key — an archived
 * rate's name may be reused — so each carries a deterministic id and is upserted on it, which
 * keeps a second run a no-op.
 */
async function seedShippingRates(
  tx: Prisma.TransactionClient,
  shopIds: ReadonlyMap<string, string>,
): Promise<Map<string, SeededRate>> {
  const rates = new Map<string, SeededRate>();

  for (const rate of SHIPPING_RATES) {
    const shopId = requireFound(shopIds, rate.shopSlug, 'shop');
    const row = await tx.shippingRate.upsert({
      where: { id: rate.id },
      create: {
        id: rate.id,
        shopId,
        name: rate.name,
        speed: rate.speed,
        priceCents: rate.priceCents,
        minDays: rate.minDays,
        maxDays: rate.maxDays,
        isActive: true,
        createdAt: SEED_BASE,
      },
      update: {},
      select: {
        id: true,
        name: true,
        speed: true,
        priceCents: true,
        minDays: true,
        maxDays: true,
      },
    });
    rates.set(rateKey(rate.shopSlug, rate.speed), {
      id: row.id,
      name: row.name,
      speed: row.speed,
      priceCents: row.priceCents,
      minDays: row.minDays,
      maxDays: row.maxDays,
    });
  }

  return rates;
}

/**
 * Writes the twelve published products with their placeholder photo, variants and shipping
 * rates, returning the persisted variants keyed by `slug|optionKey` so the demo order can
 * reference them without a second lookup.
 */
async function seedCatalogue(
  tx: Prisma.TransactionClient,
  shopIds: ReadonlyMap<string, string>,
  categoryIds: ReadonlyMap<string, string>,
  rates: ReadonlyMap<string, SeededRate>,
): Promise<Map<string, SeededVariant>> {
  const variants = new Map<string, SeededVariant>();

  for (const [index, product] of PRODUCTS.entries()) {
    const position = index + 1;
    const asset = String(position).padStart(2, '0');
    const imageUrl = `/seed/product-${asset}.svg`;
    const publicId = `seed/product-${asset}`;
    // Each entry is published three days after the one before it, so the home page's
    // newest-first list is a stable order rather than one that depends on insertion time.
    const publishedAt = daysFromBase(-3 * position);
    const shopId = requireFound(shopIds, product.shopSlug, 'shop');
    const categoryId = requireFound(categoryIds, product.categorySlug, 'category');

    const saved = await tx.product.upsert({
      where: { slug: product.slug },
      create: {
        shopId,
        categoryId,
        slug: product.slug,
        title: product.title,
        description: product.description,
        priceCents: product.priceCents,
        currency: 'USD',
        status: 'ACTIVE',
        optionNames: [...product.optionNames],
        publishedAt,
        createdAt: publishedAt,
      },
      update: {},
      select: { id: true },
    });

    await tx.productImage.upsert({
      where: { publicId },
      create: {
        productId: saved.id,
        publicId,
        url: imageUrl,
        width: 1000,
        height: 1000,
        position: 0,
        altText: product.altText,
        createdAt: publishedAt,
      },
      update: {},
    });

    // Publishing requires at least one active rate, so every product offers its shop's
    // Standard and Express rates, and the two showcase products add Priority overnight.
    const rateIds = [
      requireFound(rates, rateKey(product.shopSlug, 'STANDARD'), 'shipping rate').id,
      requireFound(rates, rateKey(product.shopSlug, 'EXPRESS'), 'shipping rate').id,
    ];
    if (product.priorityShipping) {
      rateIds.push(requireFound(rates, rateKey(product.shopSlug, 'PRIORITY'), 'shipping rate').id);
    }
    for (const shippingRateId of rateIds) {
      await tx.productShippingRate.upsert({
        where: { productId_shippingRateId: { productId: saved.id, shippingRateId } },
        create: { productId: saved.id, shippingRateId, shopId, createdAt: publishedAt },
        update: {},
      });
    }

    for (const variant of product.variants) {
      const optionKey = canonicalOptionKey(product.optionNames, variant.options);
      const label = variantLabel(product.optionNames, variant.options);
      const row = await tx.productVariant.upsert({
        where: { productId_optionKey: { productId: saved.id, optionKey } },
        create: {
          productId: saved.id,
          optionKey,
          label,
          options: { ...variant.options },
          priceCents: variant.priceCents,
          stock: variant.stock,
          sku: variantSku(product.shopSlug, product.optionNames, variant.options),
          createdAt: publishedAt,
        },
        update: {},
        select: { id: true },
      });
      variants.set(`${product.slug}|${optionKey}`, {
        id: row.id,
        productId: saved.id,
        shopId,
        productTitle: product.title,
        imageUrl,
        label,
        priceCents: variant.priceCents,
      });
    }
  }

  return variants;
}

/** One purchased line with the catalogue rows and the figures it carries into the order. */
interface OrderLine {
  readonly seed: OrderItemSeed;
  readonly variant: SeededVariant;
  readonly lineTotalCents: number;
}

/** One shop order and every figure the pricing rules derive for it. */
interface ShopOrderPlan {
  readonly seed: ShopOrderSeed;
  readonly shopId: string;
  readonly sellerId: string;
  readonly rate: SeededRate;
  readonly lines: readonly OrderLine[];
  readonly subtotalCents: number;
  readonly shippingCents: number;
  readonly platformFeeCents: number;
  readonly transferAmountCents: number;
}

/**
 * Writes the delivered two-shop order that the seller dashboard, the payout history, the order
 * timeline and the review eligibility path all demonstrate against.
 *
 * The money is derived here from the same rules the pricing module owns — the variant's own
 * price times the quantity, the chosen rate's flat shipping price once per shop order,
 * `Math.round(subtotal * bps / 10000)` half-up on the item subtotal only, what remains of
 * subtotal plus shipping after the commission, and an order total that is the sum of its shop
 * orders — so the seeded history reconciles by construction rather than by matching literals.
 */
async function seedDeliveredOrder(
  tx: Prisma.TransactionClient,
  ids: SeededIds,
): Promise<void> {
  const buyerId = requireFound(ids.userIds, BUYER_EMAIL, 'user');

  const lines: readonly OrderLine[] = ORDER_ITEM_SEEDS.map((seed) => {
    const product = requireProductSeed(seed.productSlug);
    const optionKey = canonicalOptionKey(product.optionNames, seed.options);
    const variant = requireFound(ids.variants, `${product.slug}|${optionKey}`, 'variant');
    return { seed, variant, lineTotalCents: variant.priceCents * seed.quantity };
  });

  const plans: readonly ShopOrderPlan[] = SHOP_ORDER_SEEDS.map((seed) => {
    const shopId = requireFound(ids.shopIds, seed.shopSlug, 'shop');
    const sellerId = requireFound(
      ids.userIds,
      requireShopSeed(seed.shopSlug).ownerEmail,
      'user',
    );
    const rate = requireFound(
      ids.rates,
      rateKey(seed.shopSlug, seed.shippingSpeed),
      'shipping rate',
    );
    const shopLines = lines.filter((line) => line.variant.shopId === shopId);
    if (shopLines.length === 0) {
      throw new Error(
        `Seed data is inconsistent: the demo order has no line for the shop "${seed.shopSlug}".`,
      );
    }
    const subtotalCents = shopLines.reduce((total, line) => total + line.lineTotalCents, 0);
    const shippingCents = rate.priceCents;
    const platformFeeCents = Math.round((subtotalCents * PLATFORM_FEE_BPS) / 10000);
    return {
      seed,
      shopId,
      sellerId,
      rate,
      lines: shopLines,
      subtotalCents,
      shippingCents,
      platformFeeCents,
      transferAmountCents: subtotalCents + shippingCents - platformFeeCents,
    };
  });

  const plannedLineCount = plans.reduce((total, plan) => total + plan.lines.length, 0);
  if (plannedLineCount !== lines.length) {
    throw new Error(
      'Seed data is inconsistent: ' +
        `${lines.length - plannedLineCount} of the demo order's lines belong to no seeded shop ` +
        'order.',
    );
  }

  const subtotalCents = plans.reduce((total, plan) => total + plan.subtotalCents, 0);
  const shippingCents = plans.reduce((total, plan) => total + plan.shippingCents, 0);

  const order = await tx.order.upsert({
    where: { orderNumber: ORDER_NUMBER },
    create: {
      orderNumber: ORDER_NUMBER,
      buyerId,
      status: 'PAID',
      currency: 'USD',
      subtotalCents,
      shippingCents,
      totalCents: subtotalCents + shippingCents,
      checkoutKey: 'seed-checkout-key-0001',
      stripePaymentIntentId: 'pi_seed_0001',
      paymentBrand: 'visa',
      paymentLast4: '4242',
      receiptEmail: BUYER_EMAIL,
      ...SHIP_TO,
      placedAt: SEED_BASE,
      createdAt: SEED_BASE,
    },
    update: {},
    select: { id: true },
  });

  const shippedAt = daysFromBase(SHIPPED_OFFSET_DAYS);
  const deliveredAt = daysFromBase(DELIVERED_OFFSET_DAYS);

  for (const plan of plans) {
    const shopOrder = await tx.shopOrder.upsert({
      where: { orderId_shopId: { orderId: order.id, shopId: plan.shopId } },
      create: {
        orderId: order.id,
        shopId: plan.shopId,
        status: 'DELIVERED',
        subtotalCents: plan.subtotalCents,
        shippingCents: plan.shippingCents,
        platformFeeBps: PLATFORM_FEE_BPS,
        platformFeeCents: plan.platformFeeCents,
        transferAmountCents: plan.transferAmountCents,
        shippingRateName: plan.rate.name,
        shippingSpeed: plan.rate.speed,
        shippingMinDays: plan.rate.minDays,
        shippingMaxDays: plan.rate.maxDays,
        ...SHIP_TO,
        trackingCarrier: plan.seed.trackingCarrier,
        trackingNumber: plan.seed.trackingNumber,
        shippedAt,
        deliveredAt,
        placedAt: SEED_BASE,
        createdAt: SEED_BASE,
      },
      update: {},
      select: { id: true },
    });

    for (const line of plan.lines) {
      await tx.orderItem.upsert({
        where: { id: line.seed.id },
        create: {
          id: line.seed.id,
          shopOrderId: shopOrder.id,
          productId: line.variant.productId,
          variantId: line.variant.id,
          titleSnapshot: line.variant.productTitle,
          variantLabelSnapshot: line.variant.label,
          imageUrlSnapshot: line.variant.imageUrl,
          unitPriceCents: line.variant.priceCents,
          quantity: line.seed.quantity,
          lineTotalCents: line.lineTotalCents,
          createdAt: SEED_BASE,
        },
        update: {},
      });
    }

    const events: ReadonlyArray<{
      readonly id: string;
      readonly type: SeedEventType;
      readonly createdAt: Date;
      readonly message: string;
      readonly createdById: string | null;
    }> = [
      {
        id: `${plan.seed.eventIdPrefix}-placed`,
        type: 'PLACED',
        createdAt: SEED_BASE,
        message: 'Payment received and the order recorded.',
        createdById: null,
      },
      {
        id: `${plan.seed.eventIdPrefix}-shipped`,
        type: 'SHIPPED',
        createdAt: shippedAt,
        message: `Shipped with ${plan.seed.trackingCarrier} — tracking ${plan.seed.trackingNumber}.`,
        createdById: plan.sellerId,
      },
      {
        id: `${plan.seed.eventIdPrefix}-delivered`,
        type: 'DELIVERED',
        createdAt: deliveredAt,
        message: `Delivered to ${SHIP_TO.shipToName}.`,
        createdById: plan.sellerId,
      },
    ];
    for (const event of events) {
      await tx.shopOrderEvent.upsert({
        where: { id: event.id },
        create: {
          id: event.id,
          shopOrderId: shopOrder.id,
          type: event.type,
          message: event.message,
          createdById: event.createdById,
          createdAt: event.createdAt,
        },
        update: {},
      });
    }

    await tx.sellerTransfer.upsert({
      where: { shopOrderId: shopOrder.id },
      create: {
        shopOrderId: shopOrder.id,
        shopId: plan.shopId,
        amountCents: plan.transferAmountCents,
        currency: 'USD',
        status: 'TRANSFERRED',
        transferGroup: `order_${ORDER_NUMBER.toLowerCase()}`,
        stripeTransferId: plan.seed.stripeTransferId,
        transferredAt: shippedAt,
        createdAt: SEED_BASE,
      },
      update: {},
    });
  }

  const linesById = new Map(lines.map((line) => [line.seed.id, line]));

  for (const review of REVIEW_SEEDS) {
    const line = requireFound(linesById, review.orderItemId, 'order item');
    await tx.review.upsert({
      where: { orderItemId: review.orderItemId },
      create: {
        productId: line.variant.productId,
        shopId: line.variant.shopId,
        orderItemId: review.orderItemId,
        authorId: buyerId,
        rating: review.rating,
        title: review.title,
        body: review.body,
        createdAt: review.createdAt,
      },
      update: {},
    });
  }

  // The denormalized rating is what the rating filter and the product card read, so it is
  // recomputed here from the reviews this run left in place, as the review service does after
  // a review is written. A product with no review keeps its initial null rating and zero count.
  const reviewedProductIds = [
    ...new Set(
      REVIEW_SEEDS.map(
        (review) => requireFound(linesById, review.orderItemId, 'order item').variant.productId,
      ),
    ),
  ];
  const ratings = await tx.review.findMany({
    where: { productId: { in: reviewedProductIds } },
    select: { productId: true, rating: true },
  });
  const tallies = new Map<string, { total: number; count: number }>();
  for (const row of ratings) {
    const tally = tallies.get(row.productId) ?? { total: 0, count: 0 };
    tally.total += row.rating;
    tally.count += 1;
    tallies.set(row.productId, tally);
  }

  // Only a product whose stored rating actually differs is written: an unconditional update
  // would bump `updatedAt` on every run and make a re-seed look like a change.
  const stored = await tx.product.findMany({
    where: { id: { in: reviewedProductIds } },
    select: { id: true, averageRating: true, ratingCount: true },
  });
  const storedRatings = new Map(stored.map((row) => [row.id, row]));
  for (const [productId, tally] of tallies) {
    const averageRating = tally.total / tally.count;
    const current = storedRatings.get(productId);
    if (
      current !== undefined &&
      current.averageRating === averageRating &&
      current.ratingCount === tally.count
    ) {
      continue;
    }
    await tx.product.update({
      where: { id: productId },
      data: { averageRating, ratingCount: tally.count },
    });
  }
}

/** Reads the row counts back from the database, so the summary reports what is really there. */
async function collectSummary(tx: Prisma.TransactionClient): Promise<SeedSummary> {
  const [
    categories,
    users,
    admins,
    shops,
    shippingRates,
    products,
    productImages,
    productVariants,
    productShippingRates,
    platformSettings,
    orders,
    shopOrders,
    orderItems,
    shopOrderEvents,
    sellerTransfers,
    reviews,
  ] = await Promise.all([
    tx.category.count(),
    tx.user.count(),
    tx.user.count({ where: { role: 'ADMIN' } }),
    tx.shop.count(),
    tx.shippingRate.count(),
    tx.product.count(),
    tx.productImage.count(),
    tx.productVariant.count(),
    tx.productShippingRate.count(),
    tx.platformSetting.count(),
    tx.order.count(),
    tx.shopOrder.count(),
    tx.orderItem.count(),
    tx.shopOrderEvent.count(),
    tx.sellerTransfer.count(),
    tx.review.count(),
  ]);

  return {
    categories,
    users,
    admins,
    shops,
    shippingRates,
    products,
    productImages,
    productVariants,
    productShippingRates,
    platformSettings,
    orders,
    shopOrders,
    orderItems,
    shopOrderEvents,
    sellerTransfers,
    reviews,
  };
}

/**
 * Prints what the run left in the database plus the demo sign-in addresses. Neither the demo
 * password nor the administrator's password appears in the log — a log line carries identifiers,
 * codes and amounts, never a credential — so the shared demo password is left to README.md's
 * seeded-accounts section and the administrator's to the environment that supplied it.
 */
function printSummary(summary: SeedSummary, adminEmail: string | null): void {
  const administrator =
    adminEmail === null
      ? 'not seeded by this run — set ADMIN_EMAIL and ADMIN_PASSWORD to seed one'
      : `${adminEmail} — password read from ADMIN_PASSWORD`;
  console.log(
    [
      'Seed complete:',
      `  categories: ${summary.categories}`,
      `  users: ${summary.users} (${summary.admins} administrator${summary.admins === 1 ? '' : 's'})`,
      `  shops: ${summary.shops}`,
      `  shipping rates: ${summary.shippingRates}`,
      `  products: ${summary.products} — images ${summary.productImages}, variants ${summary.productVariants}, shipping-rate links ${summary.productShippingRates}`,
      `  platform settings: ${summary.platformSettings} (${PLATFORM_FEE_KEY} = ${PLATFORM_FEE_BPS})`,
      `  orders: ${summary.orders} — shop orders ${summary.shopOrders}, items ${summary.orderItems}, events ${summary.shopOrderEvents}, transfers ${summary.sellerTransfers}`,
      `  reviews: ${summary.reviews}`,
      `  demo sign-in: seller1@example.com, seller2@example.com, buyer@example.com`,
      `  demo password: see README.md's seeded-accounts section`,
      `  administrator: ${administrator}`,
    ].join('\n'),
  );
}

/**
 * The single client this script uses, built inside `main()` once `assertDatabaseUrl()` has
 * passed; it connects on the first query inside the transaction. It stays null until then
 * because loading `@prisma/client` is what loads `.env` into `process.env`.
 */
let prisma: PrismaClient | null = null;

/** Closes the pool, reporting a failure rather than leaving an unhandled rejection behind. */
async function disconnect(): Promise<void> {
  const client = prisma;
  if (client === null) {
    return;
  }
  try {
    await client.$disconnect();
  } catch (error: unknown) {
    console.error(`Seed disconnect failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function main(): Promise<void> {
  assertDatabaseUrl();

  // Sourced here rather than imported at the top, so the guard above still sees a missing
  // DATABASE_URL: this module fills it with a local placeholder when it is unset. Every other
  // variable is filled the same way — only where nothing supplied it — so a real `.env` passes
  // through untouched, and the administrator stays gated because this module leaves
  // ADMIN_EMAIL and ADMIN_PASSWORD alone.
  await import('../tests/support/test-env');

  // Loaded only now: evaluating `@prisma/client` loads the nearest `.env` into `process.env`,
  // so a top-level import would have supplied DATABASE_URL before the guard could see it was
  // missing.
  const { PrismaClient } = await import('@prisma/client');
  const client = new PrismaClient();
  prisma = client;

  // One hash for the three demo accounts, which share a password: bcrypt at cost 10 costs
  // roughly 100 ms per call. The administrator's environment-supplied password is hashed
  // separately, so a published demo hash is never reused for an administrator account.
  const demoPasswordHash = await hash(DEMO_PASSWORD, 10);
  const admin = readAdminCredentials();
  const adminPasswordHash = admin === null ? null : await hash(admin.password, 10);

  const summary = await client.$transaction(
    async (tx) => {
      await seedPlatformSetting(tx);
      const categoryIds = await seedCategories(tx);
      const userIds = await seedUsers(tx, demoPasswordHash, admin, adminPasswordHash);
      const shopIds = await seedShops(tx, userIds);
      const rates = await seedShippingRates(tx, shopIds);
      const variants = await seedCatalogue(tx, shopIds, categoryIds, rates);
      await seedDeliveredOrder(tx, { userIds, shopIds, rates, variants });
      return collectSummary(tx);
    },
    // One interactive transaction keeps the dataset all-or-nothing. The budget is generous
    // because the whole set is written inside it, and a shared database can be slow to answer.
    { maxWait: 30_000, timeout: 60_000 },
  );

  printSummary(summary, admin === null ? null : admin.email);
}

void main()
  .catch((error: unknown) => {
    console.error(`Seed failed: ${error instanceof Error ? error.message : String(error)}`);
    // Setting `exitCode` rather than calling `exit()` lets the finally block close the pool,
    // so a failure does not leave a connection open on a shared database.
    process.exitCode = 1;
  })
  .finally(() => disconnect());

