// Typed entity builders for the persisted rows the integration suites assert on. Each
// builder applies defaults, lets the caller override any column of
// `Prisma.<Model>UncheckedCreateInput` — which is what accepts a scalar foreign key such as
// `shopId` or `productId` instead of a nested relation — writes through the test client from
// `./db` rather than `src/lib/prisma.ts`, and returns the persisted row.
//
// Parents are created on demand, so `createProduct()` yields a product with a shop, a seller
// owner and a category. The defaults are fixtures and not domain logic: prices are integer
// cents, and every fee or transfer figure below is the literal result of the pricing
// module's formula, which stays the only place those amounts are computed.
//
// The counter is never reset. `truncateAll()` empties the tables between tests, so a default
// that had to be unique only within one test would still collide with a row a previous test
// in the same run left behind.

import type {
  Cart,
  CartItem,
  Category,
  Dispute,
  Order,
  OrderItem,
  PlatformSetting,
  Prisma,
  PrismaClient,
  Product,
  ProductImage,
  ProductShippingRate,
  ProductVariant,
  Refund,
  Review,
  SellerTransfer,
  ShippingRate,
  Shop,
  ShopOrder,
  ShopOrderEvent,
  User,
  WebhookEvent,
  WishlistItem,
} from '@prisma/client';
import { hashSync } from 'bcryptjs';

import {
  buildVariants,
  type BuiltVariant,
  type VariantOptionValues,
} from '@/server/products/variants';

import { testDb } from './db';

/** The plaintext password every factory-built user carries; the cached hash below matches it. */
export const DEFAULT_TEST_PASSWORD = 'Password123!';

// Hashed once at module load rather than per user: bcrypt at cost 10 costs roughly 100 ms,
// and a suite creating a few dozen users would spend most of its run hashing. The value is a
// real bcrypt hash that the credentials provider's comparison accepts.
const DEFAULT_PASSWORD_HASH = hashSync(DEFAULT_TEST_PASSWORD, 10);

// Monotonic and never reset: a default that has to satisfy a unique index collides with a
// row another test left behind just as surely as with one this test created. The counter
// carries a per-process start token too, because a database that keeps a row between runs —
// no truncation between suites, or two suites running side by side — would otherwise replay
// the same defaults and fail on the unique index.
let seq = 0;
const runToken = `${Date.now().toString(36)}${process.pid.toString(36)}`;

/** The next value of the counter that feeds every unique default this module generates. */
const nextSeq = (): string => {
  seq += 1;
  return `${runToken}-${seq}`;
};

/** A Prisma client or an interactive-transaction client, so a builder can join a transaction. */
export type FactoryDb = PrismaClient | Prisma.TransactionClient;

/**
 * Creates a `User` with a unique email, the `DEFAULT_TEST_PASSWORD` hash, the `BUYER` role and
 * no suspension. Auto-creates nothing.
 */
export async function createUser(
  overrides: Partial<Prisma.UserUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<User> {
  const n = nextSeq();
  return db.user.create({
    data: {
      email: `user-${n}@example.com`,
      name: `Test User ${n}`,
      role: 'BUYER',
      passwordHash: DEFAULT_PASSWORD_HASH,
      suspendedAt: null,
      ...overrides,
    },
  });
}

/**
 * Creates a `Shop` in Portland, OR with both Stripe capability flags on and unique slug and
 * connected-account id. Auto-creates its `SELLER` owner unless `ownerId` is supplied.
 */
export async function createShop(
  overrides: Partial<Prisma.ShopUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<Shop> {
  const n = nextSeq();
  const ownerId = overrides.ownerId ?? (await createUser({ role: 'SELLER' }, db)).id;
  return db.shop.create({
    data: {
      ownerId,
      name: `Test Shop ${n}`,
      slug: `shop-${n}`,
      about: 'A test shop selling handmade crafts.',
      locationCity: 'Portland',
      locationRegion: 'OR',
      locationCountry: 'US',
      stripeAccountId: `acct_factory_${n}`,
      // Both flags default on because a product may publish only while the shop's connected
      // account reports charges_enabled: a test asserting a successful publish needs no extra
      // setup, and a test asserting the refusal passes stripeChargesEnabled: false.
      stripeChargesEnabled: true,
      stripePayoutsEnabled: true,
      bannerPublicId: null,
      bannerUrl: null,
      logoPublicId: null,
      logoUrl: null,
      ...overrides,
    },
  });
}

/**
 * Creates a `Category` with a unique name and slug, matching a taxonomy that has no mutation
 * surface of its own. Auto-creates nothing.
 */
export async function createCategory(
  overrides: Partial<Prisma.CategoryUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<Category> {
  const n = nextSeq();
  return db.category.create({
    data: {
      name: `Category ${n}`,
      slug: `category-${n}`,
      description: 'A category of handmade crafts.',
      ...overrides,
    },
  });
}

/**
 * Creates an `ACTIVE`, published `Product` priced at 2500 cents with the `size` and `color`
 * options. Auto-creates its `Shop` and `Category` unless `shopId`/`categoryId` are supplied.
 */
export async function createProduct(
  overrides: Partial<Prisma.ProductUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<Product> {
  const n = nextSeq();
  const shopId = overrides.shopId ?? (await createShop({}, db)).id;
  const categoryId = overrides.categoryId ?? (await createCategory({}, db)).id;
  return db.product.create({
    data: {
      shopId,
      categoryId,
      title: `Handmade Item ${n}`,
      slug: `product-${n}`,
      description: 'A handmade craft made to order by a test seller.',
      priceCents: 2500,
      currency: 'USD',
      // Published by default so the home, search and storefront queries pick the row up; a
      // test of the draft or archived state passes status and publishedAt explicitly.
      status: 'ACTIVE',
      publishedAt: new Date(),
      optionNames: ['size', 'color'],
      averageRating: null,
      ratingCount: 0,
      ...overrides,
    },
  });
}

/**
 * Creates a `ProductImage` whose `publicId` sits under the owning shop's `shops/<shopId>/`
 * prefix. Auto-creates its `Product` (and so its `Shop`) unless `productId` is supplied.
 */
export async function createProductImage(
  overrides: Partial<Prisma.ProductImageUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<ProductImage> {
  const n = nextSeq();
  const product = overrides.productId
    ? await db.product.findUniqueOrThrow({ where: { id: overrides.productId } })
    : await createProduct({}, db);
  // The tenant prefix is what the deletion path checks before touching Cloudinary, so a
  // factory-built image is one the application's own code is allowed to destroy.
  const publicId = overrides.publicId ?? `shops/${product.shopId}/factory-${n}`;
  return db.productImage.create({
    data: {
      productId: product.id,
      publicId,
      url: `https://res.cloudinary.com/placeholder-cloud/image/upload/f_auto,q_auto,c_fill,w_800/${publicId}.jpg`,
      width: 1200,
      height: 1200,
      position: 0,
      altText: null,
      ...overrides,
    },
  });
}

// The option values a default variant carries for the option names the seed uses. Any other
// declared name falls back to `default` so a combination is always complete: a blank value
// would fail the canonical key, which is the right failure for a seller's submission and the
// wrong one for a fixture.
const DEFAULT_OPTION_VALUES: Readonly<Record<string, string>> = { size: 'm', color: 'blue' };
const FALLBACK_OPTION_VALUE = 'default';

/** The option combination a default variant carries for a product's declared option names. */
function defaultOptionValues(optionNames: readonly string[]): VariantOptionValues {
  const values: VariantOptionValues = {};
  for (const name of optionNames) {
    values[name] = DEFAULT_OPTION_VALUES[name.trim().toLowerCase()] ?? FALLBACK_OPTION_VALUE;
  }
  return values;
}

/**
 * Reads the option values a caller passed for a variant, or null when it passed none. Values
 * must be strings: anything else would give the canonical key a combination the row does not
 * actually hold.
 */
function readOptionValues(
  value: Prisma.ProductVariantUncheckedCreateInput['options'] | undefined,
): VariantOptionValues | null {
  if (value === undefined) {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('ProductVariant options must be an object of string values');
  }
  const values: VariantOptionValues = {};
  for (const [name, raw] of Object.entries(value)) {
    if (typeof raw !== 'string') {
      throw new Error(`ProductVariant option "${name}" must be a string value`);
    }
    values[name] = raw;
  }
  return Object.keys(values).length > 0 ? values : null;
}

/**
 * The single variant `buildVariants` derives for one option combination. The matrix generator
 * rejects an empty input list, so a one-element input always yields one variant; the check
 * names that invariant instead of asserting the element exists.
 */
function buildSingleVariant(
  optionNames: readonly string[],
  options: VariantOptionValues,
): BuiltVariant {
  const [built] = buildVariants(optionNames, [{ options, priceCents: 2500, stock: 10 }]);
  if (built === undefined) {
    throw new Error(
      'buildVariants yielded no variant for a one-element input, but it rejects an empty matrix so a single input always produces one',
    );
  }
  return built;
}

/**
 * Creates a `ProductVariant` whose `label` and `optionKey` are the ones `buildVariants` derives
 * for its options and its product's declared option names, so the row carries exactly what
 * `saveProduct` stores. Auto-creates its `Product` (and so its `Shop`) unless `productId` is
 * supplied.
 */
export async function createProductVariant(
  overrides: Partial<Prisma.ProductVariantUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<ProductVariant> {
  const product = overrides.productId
    ? await db.product.findUniqueOrThrow({ where: { id: overrides.productId } })
    : await createProduct({}, db);
  const options = readOptionValues(overrides.options) ?? defaultOptionValues(product.optionNames);
  // A caller pinning both fields is taken at its word: it may be describing a combination the
  // matrix generator refuses on purpose, such as an option set that does not match the
  // declared names, and deriving there would throw instead of persisting the shape it asked for.
  const derived =
    overrides.label !== undefined && overrides.optionKey !== undefined
      ? { label: overrides.label, optionKey: overrides.optionKey }
      : buildSingleVariant(product.optionNames, options);
  return db.productVariant.create({
    data: {
      productId: product.id,
      label: derived.label,
      priceCents: 2500,
      stock: 10,
      sku: null,
      ...overrides,
      // Written after the override spread: the stored option combination and the canonical key
      // derived from it must never disagree, and `(productId, optionKey)` is unique.
      options,
      optionKey: overrides.optionKey ?? derived.optionKey,
    },
  });
}

/**
 * Creates an active `STANDARD` `ShippingRate` priced at 500 cents with a 3-7 day delivery
 * window. Auto-creates its `Shop` unless `shopId` is supplied.
 */
export async function createShippingRate(
  overrides: Partial<Prisma.ShippingRateUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<ShippingRate> {
  const n = nextSeq();
  const shopId = overrides.shopId ?? (await createShop({}, db)).id;
  return db.shippingRate.create({
    data: {
      shopId,
      name: `Standard Shipping ${n}`,
      speed: 'STANDARD',
      priceCents: 500,
      minDays: 3,
      maxDays: 7,
      isActive: true,
      ...overrides,
    },
  });
}

/**
 * Opts a `Product` into one of its shop's `ShippingRate` rows. Auto-creates the product and a
 * rate belonging to that product's own shop unless `productId`/`shippingRateId` are supplied.
 * The link carries the product's own `shopId`, so a caller that attaches another shop's rate is
 * refused by the composite foreign keys on `ProductShippingRate`.
 */
export async function createProductShippingRate(
  overrides: Partial<Prisma.ProductShippingRateUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<ProductShippingRate> {
  const product = overrides.productId
    ? await db.product.findUniqueOrThrow({ where: { id: overrides.productId } })
    : await createProduct({}, db);
  const shippingRateId =
    overrides.shippingRateId ?? (await createShippingRate({ shopId: product.shopId }, db)).id;
  return db.productShippingRate.create({
    data: {
      productId: product.id,
      shippingRateId,
      shopId: product.shopId,
      ...overrides,
    },
  });
}

/**
 * Creates a `Cart`: a guest cart keyed by a fresh `sessionCartId`, or the signed-in user's
 * cart when `userId` is supplied. Auto-creates nothing.
 */
export async function createCart(
  overrides: Partial<Prisma.CartUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<Cart> {
  const userId = overrides.userId ?? null;
  // One cart serves one owner: a signed-in cart carries no session id, and a guest cart no user.
  const sessionCartId = overrides.sessionCartId ?? (userId === null ? crypto.randomUUID() : null);
  return db.cart.create({
    data: {
      userId,
      sessionCartId,
      ...overrides,
    },
  });
}

/**
 * Creates a `CartItem` holding one unit. Auto-creates its guest `Cart` and its `ProductVariant`
 * (and so the product, shop, owner and category behind it).
 */
export async function createCartItem(
  overrides: Partial<Prisma.CartItemUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<CartItem> {
  const cartId = overrides.cartId ?? (await createCart({}, db)).id;
  const variantId = overrides.variantId ?? (await createProductVariant({}, db)).id;
  return db.cartItem.create({
    data: {
      cartId,
      variantId,
      quantity: 1,
      ...overrides,
    },
  });
}

/**
 * Creates a `WishlistItem` saving one product for one user. Auto-creates both the `User` and
 * the `Product` (with its shop and category) unless they are supplied.
 */
export async function createWishlistItem(
  overrides: Partial<Prisma.WishlistItemUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<WishlistItem> {
  const userId = overrides.userId ?? (await createUser({}, db)).id;
  const productId = overrides.productId ?? (await createProduct({}, db)).id;
  return db.wishlistItem.create({
    data: {
      userId,
      productId,
      ...overrides,
    },
  });
}

/**
 * Creates a paid `Order` whose three cent totals agree (2500 + 500 = 3000), with a unique
 * number, checkout key and PaymentIntent id. Auto-creates its `BUYER` unless `buyerId` is
 * supplied.
 */
export async function createOrder(
  overrides: Partial<Prisma.OrderUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<Order> {
  const n = nextSeq();
  const buyer = overrides.buyerId
    ? await db.user.findUniqueOrThrow({ where: { id: overrides.buyerId } })
    : await createUser({ role: 'BUYER' }, db);
  return db.order.create({
    data: {
      buyerId: buyer.id,
      orderNumber: `ORD-${n}`,
      status: 'PAID',
      currency: 'USD',
      // Self-consistent fixtures rather than computed amounts: the pricing module is the only
      // place an order amount is derived, and a test asserting pricing passes its own figures.
      subtotalCents: 2500,
      shippingCents: 500,
      totalCents: 3000,
      checkoutKey: crypto.randomUUID(),
      stripePaymentIntentId: `pi_factory_${n}`,
      // Display-only card summary, and empty until a payment supplies it: no card-shaped value
      // reaches this database.
      paymentBrand: null,
      paymentLast4: null,
      receiptEmail: buyer.email,
      placedAt: new Date(),
      shipToName: buyer.name,
      shipToLine1: '123 Test Street',
      shipToLine2: null,
      shipToCity: 'Portland',
      shipToRegion: 'OR',
      shipToPostalCode: '97201',
      shipToCountry: 'US',
      shipToPhone: null,
      ...overrides,
    },
  });
}


/**
 * Creates a `PENDING` `ShopOrder` priced at the 1500 basis-point commission on its 2500 cent
 * item subtotal (375 cents, transfer 2625) and carrying the delivery-address snapshot of its
 * order. Auto-creates the `Order` and the `Shop` unless `orderId`/`shopId` are supplied.
 */
export async function createShopOrder(
  overrides: Partial<Prisma.ShopOrderUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<ShopOrder> {
  const order = overrides.orderId
    ? await db.order.findUniqueOrThrow({ where: { id: overrides.orderId } })
    : await createOrder({}, db);
  const shopId = overrides.shopId ?? (await createShop({}, db)).id;
  return db.shopOrder.create({
    data: {
      orderId: order.id,
      shopId,
      status: 'PENDING',
      // The 1500 bps formula applied to the item subtotal only, written as a literal: these
      // are fixtures, not a second implementation of the pricing module.
      // platformFeeCents = Math.round(2500 * 1500 / 10000), transfer = 2500 + 500 - 375.
      subtotalCents: 2500,
      shippingCents: 500,
      platformFeeBps: 1500,
      platformFeeCents: 375,
      transferAmountCents: 2625,
      shippingRateName: 'Standard Shipping',
      shippingSpeed: 'STANDARD',
      shippingMinDays: 3,
      shippingMaxDays: 7,
      placedAt: order.placedAt ?? new Date(),
      trackingCarrier: null,
      trackingNumber: null,
      shippedAt: null,
      deliveredAt: null,
      cancelledReason: null,
      // Copied from the order so the seller-facing row carries the address without the seller
      // ever reading the parent order, which also holds what else the buyer bought.
      shipToName: order.shipToName,
      shipToLine1: order.shipToLine1,
      shipToLine2: order.shipToLine2,
      shipToCity: order.shipToCity,
      shipToRegion: order.shipToRegion,
      shipToPostalCode: order.shipToPostalCode,
      shipToCountry: order.shipToCountry,
      shipToPhone: order.shipToPhone,
      ...overrides,
    },
  });
}

/**
 * Creates an `OrderItem` whose line total is `unitPriceCents × quantity`. Auto-creates its
 * `ShopOrder` (and so the order and shop behind it) unless `shopOrderId` is supplied.
 */
export async function createOrderItem(
  overrides: Partial<Prisma.OrderItemUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<OrderItem> {
  const shopOrderId = overrides.shopOrderId ?? (await createShopOrder({}, db)).id;
  const unitPriceCents = overrides.unitPriceCents ?? 2500;
  const quantity = overrides.quantity ?? 1;
  return db.orderItem.create({
    data: {
      shopOrderId,
      // Loose references with no foreign key, so purchase history survives a catalogue change;
      // a test that needs the review path passes the real productId and variantId.
      productId: null,
      variantId: null,
      titleSnapshot: 'Handmade Item',
      // The label `buildVariants` derives for the factory's default `{ size: 'm', color: 'blue' }`
      // variant, so a snapshot taken from a factory purchase matches what checkout stores.
      variantLabelSnapshot: 'm / blue',
      imageUrlSnapshot: null,
      unitPriceCents,
      quantity,
      lineTotalCents: unitPriceCents * quantity,
      ...overrides,
    },
  });
}

/**
 * Creates a `PENDING` `SellerTransfer` for a shop order's own shop and transfer amount.
 * Auto-creates its `ShopOrder` (and so the order and shop behind it) unless `shopOrderId` is
 * supplied.
 */
export async function createSellerTransfer(
  overrides: Partial<Prisma.SellerTransferUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<SellerTransfer> {
  const n = nextSeq();
  const shopOrder = overrides.shopOrderId
    ? await db.shopOrder.findUniqueOrThrow({ where: { id: overrides.shopOrderId } })
    : await createShopOrder({}, db);
  return db.sellerTransfer.create({
    data: {
      shopOrderId: shopOrder.id,
      shopId: shopOrder.shopId,
      amountCents: shopOrder.transferAmountCents,
      currency: 'USD',
      status: 'PENDING',
      transferGroup: `group_${n}`,
      stripeTransferId: null,
      lastTransferError: null,
      transferredAt: null,
      reversedAt: null,
      ...overrides,
    },
  });
}

/**
 * Creates an order-level `Refund` with no shop order and no acting user by default, the shape
 * the stock-conflict path writes. Auto-creates its `Order` unless `orderId` is supplied.
 */
export async function createRefund(
  overrides: Partial<Prisma.RefundUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<Refund> {
  const n = nextSeq();
  const orderId = overrides.orderId ?? (await createOrder({}, db)).id;
  return db.refund.create({
    data: {
      orderId,
      shopOrderId: null,
      amountCents: 3000,
      reason: 'Dispute resolved',
      stripeRefundId: `re_factory_${n}`,
      createdById: null,
      ...overrides,
    },
  });
}

/**
 * Creates an open buyer `Dispute` on a shop order, opened by that order's buyer and linked to
 * its order. Auto-creates the `ShopOrder` (and so the order and shop) unless `shopOrderId` is
 * supplied.
 */
export async function createDispute(
  overrides: Partial<Prisma.DisputeUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<Dispute> {
  const shopOrder = overrides.shopOrderId
    ? await db.shopOrder.findUniqueOrThrow({ where: { id: overrides.shopOrderId } })
    : await createShopOrder(overrides.orderId ? { orderId: overrides.orderId } : {}, db);
  const orderId = overrides.orderId ?? shopOrder.orderId;
  const order = await db.order.findUniqueOrThrow({ where: { id: orderId } });
  return db.dispute.create({
    data: {
      shopOrderId: shopOrder.id,
      orderId,
      openedById: order.buyerId,
      source: 'BUYER',
      reason: 'Item never arrived',
      status: 'OPEN',
      resolutionNote: null,
      resolvedById: null,
      resolvedAt: null,
      ...overrides,
    },
  });
}

/**
 * Creates a `PLACED` `ShopOrderEvent` on the shop order's tracking timeline. Auto-creates its
 * `ShopOrder` (and so the order and shop behind it) unless `shopOrderId` is supplied.
 */
export async function createShopOrderEvent(
  overrides: Partial<Prisma.ShopOrderEventUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<ShopOrderEvent> {
  const shopOrderId = overrides.shopOrderId ?? (await createShopOrder({}, db)).id;
  return db.shopOrderEvent.create({
    data: {
      shopOrderId,
      type: 'PLACED',
      message: null,
      createdById: null,
      ...overrides,
    },
  });
}

/**
 * Creates a `WebhookEvent` ledger row carrying a unique Stripe event id for the event type the
 * checkout path handles, leaving `processedAt` to its schema default. Auto-creates nothing.
 */
export async function createWebhookEvent(
  overrides: Partial<Prisma.WebhookEventUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<WebhookEvent> {
  const n = nextSeq();
  return db.webhookEvent.create({
    data: {
      stripeEventId: `evt_factory_${n}`,
      type: 'payment_intent.succeeded',
      // `processedAt` is omitted rather than set: the dedupe row is inserted before the side
      // effect it guards, so its own insert instant is the processing instant.
      ...overrides,
    },
  });
}

/** The purchase a review hangs off: the order item reviewed, its product, its shop and buyer. */
interface ReviewPurchase {
  orderItemId: string;
  productId: string;
  shopId: string;
  authorId: string;
}

/**
 * Resolves the purchase a factory-built review hangs off. The domain accepts a review only
 * from the buyer of a delivered order item, so an auto-created order chain ends in a
 * `DELIVERED` shop order whose buyer is the review's author.
 */
async function resolveReviewPurchase(
  overrides: Partial<Prisma.ReviewUncheckedCreateInput>,
  db: FactoryDb,
): Promise<ReviewPurchase> {
  if (overrides.orderItemId !== undefined) {
    const orderItem = await db.orderItem.findUniqueOrThrow({
      where: { id: overrides.orderItemId },
      include: { shopOrder: { include: { order: true } } },
    });
    const shopId = orderItem.shopOrder.shopId;
    // `OrderItem.productId` is a loose reference with no foreign key, so an item can name no
    // product at all; the review still needs one, and a fresh product in the item's own shop
    // keeps the three foreign keys inside one seller's catalogue.
    const productId =
      overrides.productId ?? orderItem.productId ?? (await createProduct({ shopId }, db)).id;
    return {
      orderItemId: orderItem.id,
      productId,
      shopId,
      authorId: orderItem.shopOrder.order.buyerId,
    };
  }

  const product = overrides.productId
    ? await db.product.findUniqueOrThrow({ where: { id: overrides.productId } })
    : await createProduct({}, db);
  const order = await createOrder({}, db);
  // Delivered rather than merely shipped: the domain refuses a review on anything else, and
  // the order item below hangs off this shop order, so the purchase is reviewable as built.
  const shopOrder = await createShopOrder(
    { orderId: order.id, shopId: product.shopId, status: 'DELIVERED', deliveredAt: new Date() },
    db,
  );
  const orderItem = await createOrderItem(
    { shopOrderId: shopOrder.id, productId: product.id, titleSnapshot: product.title },
    db,
  );
  return {
    orderItemId: orderItem.id,
    productId: product.id,
    shopId: product.shopId,
    authorId: order.buyerId,
  };
}

/**
 * Creates a verified `Review` for a delivered purchase: rating 5, a title and a body that
 * clears the review schema's ten-character minimum, with the shop and the author taken from
 * that purchase. Auto-creates the delivered `ShopOrder`, its `Order` and an `OrderItem` on it
 * unless `orderItemId` is supplied, in which case the shop and the author come from that
 * item's own shop order and order.
 */
export async function createReview(
  overrides: Partial<Prisma.ReviewUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<Review> {
  const purchase = await resolveReviewPurchase(overrides, db);
  return db.review.create({
    data: {
      productId: purchase.productId,
      shopId: purchase.shopId,
      orderItemId: purchase.orderItemId,
      authorId: purchase.authorId,
      // The rating the review schema accepts and the database CHECK repeats (1-5); a test of
      // the range guard overrides it.
      rating: 5,
      title: 'Handmade with care',
      body: 'Well made and arrived quickly, exactly as described.',
      ...overrides,
    },
  });
}

/**
 * Upserts the platform commission setting (1500 basis points, i.e. 15.00%) on its `key`
 * primary key, so a seed row already holding `platform_fee_bps` is updated in place rather
 * than colliding. Auto-creates nothing.
 */
export async function createPlatformSetting(
  overrides: Partial<Prisma.PlatformSettingUncheckedCreateInput> = {},
  db: FactoryDb = testDb,
): Promise<PlatformSetting> {
  const key = overrides.key ?? 'platform_fee_bps';
  const value = overrides.value ?? '1500';
  const updatedById = overrides.updatedById ?? null;
  return db.platformSetting.upsert({
    where: { key },
    create: { key, value, updatedById },
    update: { value, updatedById },
  });
}

