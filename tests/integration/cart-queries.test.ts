// Integration suite for the cart read model (src/server/cart/queries.ts).
//
// A cart row stores no price, stock or name — one variant id and a quantity per line — so every
// amount, availability flag and total in the view is read live from the catalogue. The assertions
// therefore run against PostgreSQL: the owner-scoped `where` (`userId` or `sessionCartId`) that
// resolves a buyer's persisted cart, a guest's cookie-keyed cart or no cart at all, the join to
// `ProductVariant`/`Product` through `listVariantsByIds`, the per-shop grouping in its name/id
// order and the display-only totals are behaviours of the queries themselves.
//
// Three request-scope dependencies cannot exist in a node process. The session comes from a
// mocked `getServerSession`, the boundary a signed-in browser crosses, with each case stating the
// claims the cookie would carry; `cookies()` is an in-memory store so a case can prove which flows
// read the guest cookie and that none writes one. The third is the race `buildCartView` handles:
// `CartItem` cascades with its variant, so the database can never hold a line whose variant is
// gone. Filtering one id out of the catalogue module's answer reproduces exactly the state that
// race leaves behind, while the catalogue read itself still runs against the real table.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Lifted above the imports because every `vi.mock` factory runs before this module's body.
const { getServerSession, hiddenVariantIds, cookieJar } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  // Variant ids the catalogue wrapper hides from its answer; only the missing-variant case uses it.
  hiddenVariantIds: new Set<string>(),
  cookieJar: { value: null as string | null, reads: [] as string[], writes: [] as string[] },
}));

vi.mock('next-auth', () => ({ getServerSession }));

vi.mock('next/headers', () => ({
  cookies: () => ({
    get: (name: string) => {
      cookieJar.reads.push(name);
      return cookieJar.value === null ? undefined : { name, value: cookieJar.value };
    },
    set: (name: string) => {
      cookieJar.writes.push(name);
    },
    delete: (name: string) => {
      cookieJar.writes.push(name);
    },
  }),
}));

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

vi.mock('@/server/products/queries', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/products/queries')>();
  return {
    ...actual,
    listVariantsByIds: async (variantIds: readonly string[]) => {
      const variants = await actual.listVariantsByIds(variantIds);
      return variants.filter((variant) => !hiddenVariantIds.has(variant.variantId));
    },
  };
});

import { randomUUID } from 'node:crypto';

import type { Category, Prisma, Product, ProductVariant } from '@prisma/client';

import { CART_COOKIE_NAME } from '@/lib/constants';
import { authOptions } from '@/server/auth/auth-options';
import {
  EMPTY_CART,
  getCart,
  getCartByOwner,
  resolveViewer,
  type CartActor,
  type CartLine,
  type CartShopGroup,
  type CartView,
} from '@/server/cart/queries';

import { testDb } from '../support/db';
import {
  createCart,
  createCartItem,
  createCategory,
  createProduct,
  createProductImage,
  createProductVariant,
  createShop,
  createUser,
} from '../support/factories';

const EXPIRES = '2099-01-01T00:00:00.000Z';

/** A token unique to this process and call, usable inside any unique column. */
const uniqueToken = (prefix: string): string => `${prefix}-${randomUUID()}`;

/** A session cookie naming `userId`: the user id is the only claim this module reads. */
function signedIn(userId: string): { user: { id: string }; expires: string } {
  return { user: { id: userId }, expires: EXPIRES };
}

let category: Category;

beforeAll(async () => {
  category = await createCategory();
});

beforeEach(() => {
  getServerSession.mockReset();
  getServerSession.mockResolvedValue(null);
  cookieJar.value = null;
  cookieJar.reads.length = 0;
  cookieJar.writes.length = 0;
  hiddenVariantIds.clear();
});

afterEach(() => {
  // Every case asserts through the module itself: the read model never sets or clears the cookie.
  expect(cookieJar.writes).toEqual([]);
});

afterAll(async () => {
  await testDb.$disconnect();
});

/** Creates a product in `shopId` with one variant, returning both rows. */
async function createListing(
  shopId: string,
  productOverrides: Partial<Prisma.ProductUncheckedCreateInput> = {},
  variantOverrides: Partial<Prisma.ProductVariantUncheckedCreateInput> = {},
): Promise<{ product: Product; variant: ProductVariant }> {
  const product = await createProduct({
    shopId,
    categoryId: category.id,
    slug: uniqueToken('listing'),
    ...productOverrides,
  });
  const variant = await createProductVariant({ productId: product.id, ...variantOverrides });
  return { product, variant };
}

/** Returns the shop group for `shopId`, failing with a clear message when it was not listed. */
function groupFor(view: CartView, shopId: string): CartShopGroup {
  const group = view.shops.find((candidate) => candidate.shopId === shopId);
  if (group === undefined) {
    throw new Error(`expected the cart to contain shop ${shopId}`);
  }
  return group;
}

/** Returns the cart line for `variantId`, failing with a clear message when it was not listed. */
function lineFor(view: CartView, variantId: string): CartLine {
  for (const group of view.shops) {
    const line = group.lines.find((candidate) => candidate.variantId === variantId);
    if (line !== undefined) {
      return line;
    }
  }
  throw new Error(`expected the cart to contain a line for variant ${variantId}`);
}

describe('getCartByOwner', () => {
  it('resolves a signed-in buyer’s cart with the live price, stock and totals of each line', async () => {
    const buyer = await createUser();
    const shop = await createShop({
      name: 'Harbour Ceramics',
      slug: uniqueToken('harbour-ceramics'),
    });
    // The product's base price is 5000 cents while the variant is 5400: the line must show the
    // variant's live price, which is the amount a buyer would actually be charged.
    const pitcher = await createProduct({
      shopId: shop.id,
      categoryId: category.id,
      title: 'Glazed Stoneware Pitcher',
      slug: uniqueToken('pitcher'),
      priceCents: 5000,
      status: 'ACTIVE',
    });
    // The higher position is created first so the assertion proves the ordering by position
    // rather than by insertion order.
    await createProductImage({
      productId: pitcher.id,
      position: 2,
      altText: 'Back view',
      url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/pitcher-back.jpg',
    });
    const primaryUrl =
      'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/pitcher-front.jpg';
    await createProductImage({
      productId: pitcher.id,
      position: 0,
      altText: 'Front view',
      url: primaryUrl,
    });
    const variant = await createProductVariant({
      productId: pitcher.id,
      priceCents: 5400,
      stock: 5,
      options: { size: 'm', color: 'blue' },
    });

    const cart = await createCart({ userId: buyer.id });
    await createCartItem({ cartId: cart.id, variantId: variant.id, quantity: 2 });

    const view = await getCartByOwner({ kind: 'user', userId: buyer.id });

    // Whole-object equality proves the view carries exactly the live catalogue values and no
    // stored price, and that the totals are the line figures summed.
    expect(view).toEqual({
      cartId: cart.id,
      shops: [
        {
          shopId: shop.id,
          shopName: 'Harbour Ceramics',
          shopSlug: shop.slug,
          lines: [
            {
              variantId: variant.id,
              productId: pitcher.id,
              productSlug: pitcher.slug,
              productStatus: 'ACTIVE',
              title: 'Glazed Stoneware Pitcher',
              variantLabel: 'Size: m, Color: blue',
              imageUrl: primaryUrl,
              unitPriceCents: 5400,
              quantity: 2,
              stock: 5,
              lineTotalCents: 10800,
              isAvailable: true,
            },
          ],
          subtotalCents: 10800,
        },
      ],
      itemCount: 2,
      subtotalCents: 10800,
    });
    // An already-resolved owner touches neither the session nor the guest cookie.
    expect(getServerSession).not.toHaveBeenCalled();
    expect(cookieJar.reads).toEqual([]);
  });

  it('resolves a guest cart keyed by the cookie id and never another guest’s cart', async () => {
    const shop = await createShop();
    const wanted = await createListing(shop.id, { title: 'Woven Basket' }, { priceCents: 3200 });
    const other = await createListing(shop.id, { title: 'Other Basket' }, { priceCents: 990 });

    const guestCartId = uniqueToken('guest-cart');
    const guestCart = await createCart({ sessionCartId: guestCartId });
    await createCartItem({ cartId: guestCart.id, variantId: wanted.variant.id, quantity: 3 });

    const otherCart = await createCart({ sessionCartId: uniqueToken('other-guest-cart') });
    await createCartItem({ cartId: otherCart.id, variantId: other.variant.id, quantity: 1 });

    const view = await getCartByOwner({ kind: 'guest', guestCartId });

    expect(view.cartId).toBe(guestCart.id);
    expect(view.shops.map((group) => group.shopId)).toEqual([shop.id]);
    expect(view.shops.flatMap((group) => group.lines.map((line) => line.variantId))).toEqual([
      wanted.variant.id,
    ]);
    expect(view.itemCount).toBe(3);
    expect(view.subtotalCents).toBe(9600);
  });

  const missingOwnerCases: ReadonlyArray<{ label: string; kind: CartActor['kind'] }> = [
    { label: 'a user who has never held a cart', kind: 'user' },
    { label: 'a guest cookie id that names no cart', kind: 'guest' },
  ];

  it.each(missingOwnerCases)(
    'returns EMPTY_CART for $label, creating no cart row',
    async ({ kind }) => {
      let actor: CartActor;
      let ownership: Prisma.CartWhereInput;
      if (kind === 'user') {
        const user = await createUser();
        actor = { kind: 'user', userId: user.id };
        ownership = { userId: user.id };
      } else {
        const guestCartId = uniqueToken('unknown-cart');
        actor = { kind: 'guest', guestCartId };
        ownership = { sessionCartId: guestCartId };
      }

      await expect(getCartByOwner(actor)).resolves.toBe(EMPTY_CART);
      await expect(testDb.cart.count({ where: ownership })).resolves.toBe(0);
    },
  );

  it('returns the empty view for a cart row with no lines, keeping its id', async () => {
    const buyer = await createUser();
    const cart = await createCart({ userId: buyer.id });

    const view = await getCartByOwner({ kind: 'user', userId: buyer.id });

    expect(view).toEqual({ cartId: cart.id, shops: [], itemCount: 0, subtotalCents: 0 });
    expect(view).not.toBe(EMPTY_CART);
  });

  it('groups lines per shop, ordered by shop name then shop id, keeping line creation order', async () => {
    const buyer = await createUser();
    const token = uniqueToken('grouping');
    // Created out of the order they must be listed in: the two shops sharing a name are created
    // in reverse id order, so neither name nor creation order alone produces the answer.
    const zephyr = await createShop({ name: 'Zephyr Woodworks', slug: uniqueToken('zephyr') });
    const tiedSecond = await createShop({
      id: `${token}-b`,
      name: 'Amber Glassworks',
      slug: uniqueToken('amber-b'),
    });
    const tiedFirst = await createShop({
      id: `${token}-a`,
      name: 'Amber Glassworks',
      slug: uniqueToken('amber-a'),
    });

    const zephyrVariant = (await createListing(zephyr.id, {}, { priceCents: 2500 })).variant;
    const firstVariantA = (await createListing(tiedFirst.id, {}, { priceCents: 1000 })).variant;
    const firstVariantB = (await createListing(tiedFirst.id, {}, { priceCents: 1500 })).variant;
    const secondVariant = (await createListing(tiedSecond.id, {}, { priceCents: 700 })).variant;

    const cart = await createCart({ userId: buyer.id });
    const base = new Date('2024-07-01T00:00:00.000Z').getTime();
    const minute = 60_000;
    // The Zephyr line is inserted between the two lines of the first Amber shop, so a group's
    // lines follow their own creation order rather than the order the groups are listed in.
    await createCartItem({
      cartId: cart.id,
      variantId: zephyrVariant.id,
      quantity: 1,
      createdAt: new Date(base),
    });
    await createCartItem({
      cartId: cart.id,
      variantId: firstVariantA.id,
      quantity: 2,
      createdAt: new Date(base + minute),
    });
    await createCartItem({
      cartId: cart.id,
      variantId: secondVariant.id,
      quantity: 3,
      createdAt: new Date(base + 2 * minute),
    });
    await createCartItem({
      cartId: cart.id,
      variantId: firstVariantB.id,
      quantity: 1,
      createdAt: new Date(base + 3 * minute),
    });

    const view = await getCartByOwner({ kind: 'user', userId: buyer.id });

    expect(view.shops.map((group) => group.shopId)).toEqual([
      tiedFirst.id,
      tiedSecond.id,
      zephyr.id,
    ]);
    expect(groupFor(view, tiedFirst.id).lines.map((line) => line.variantId)).toEqual([
      firstVariantA.id,
      firstVariantB.id,
    ]);
    expect(groupFor(view, tiedFirst.id).subtotalCents).toBe(1000 * 2 + 1500);
    expect(groupFor(view, tiedSecond.id).subtotalCents).toBe(700 * 3);
    expect(groupFor(view, zephyr.id).subtotalCents).toBe(2500);
    expect(view.itemCount).toBe(2 + 1 + 3 + 1);
    expect(view.subtotalCents).toBe(1000 * 2 + 1500 + 700 * 3 + 2500);
  });

  it.each(['DRAFT', 'ARCHIVED'] as const)(
    'keeps a line whose product is %s in the view, flagged unavailable',
    async (status) => {
      const buyer = await createUser();
      const shop = await createShop();
      // Plenty of stock: the status alone makes the line unbuyable.
      const { variant } = await createListing(
        shop.id,
        { title: 'Withdrawn Listing', status },
        { stock: 10 },
      );
      const cart = await createCart({ userId: buyer.id });
      await createCartItem({ cartId: cart.id, variantId: variant.id, quantity: 1 });

      const view = await getCartByOwner({ kind: 'user', userId: buyer.id });

      // A de-listed line stays visible so the cart page can warn and checkout can refuse it.
      const line = lineFor(view, variant.id);
      expect(line.productStatus).toBe(status);
      expect(line.stock).toBe(10);
      expect(line.isAvailable).toBe(false);
      // A listing with no photo carries a null image rather than failing the whole view.
      expect(line.imageUrl).toBeNull();
      expect(view.itemCount).toBe(1);
      expect(view.subtotalCents).toBe(2500);
    },
  );

  const stockCases: ReadonlyArray<{
    label: string;
    stock: number;
    quantity: number;
    isAvailable: boolean;
  }> = [
    { label: 'with zero stock left', stock: 0, quantity: 1, isAvailable: false },
    { label: 'with the quantity above the stock on hand', stock: 3, quantity: 5, isAvailable: false },
    { label: 'with the quantity equal to the stock on hand', stock: 5, quantity: 5, isAvailable: true },
    { label: 'with the quantity below the stock on hand', stock: 9, quantity: 4, isAvailable: true },
  ];

  it.each(stockCases)('flags a line $label: available is $isAvailable', async (stockCase) => {
    const { stock, quantity, isAvailable } = stockCase;
    const buyer = await createUser();
    const shop = await createShop();
    // The cart row holds the requested quantity, not a capped one: the live stock is reported
    // beside it so the cart page can warn and checkout can refuse.
    const { variant } = await createListing(shop.id, {}, { stock, priceCents: 1234 });
    const cart = await createCart({ userId: buyer.id });
    await createCartItem({ cartId: cart.id, variantId: variant.id, quantity });

    const view = await getCartByOwner({ kind: 'user', userId: buyer.id });

    expect(lineFor(view, variant.id)).toMatchObject({
      quantity,
      stock,
      unitPriceCents: 1234,
      lineTotalCents: 1234 * quantity,
      isAvailable,
    });
  });

  it('omits a line whose variant no longer resolves and keeps the rest of the cart', async () => {
    const buyer = await createUser();
    const shop = await createShop();
    const kept = await createListing(shop.id, { title: 'Kept Listing' }, { priceCents: 900 });
    const vanished = await createListing(
      shop.id,
      { title: 'Vanished Listing' },
      { priceCents: 4000 },
    );
    const cart = await createCart({ userId: buyer.id });
    await createCartItem({ cartId: cart.id, variantId: kept.variant.id, quantity: 2 });
    await createCartItem({ cartId: cart.id, variantId: vanished.variant.id, quantity: 1 });

    // `CartItem` cascades with its variant, so the only way a cart names a variant the catalogue
    // read does not return is the race the module handles: the variant was deleted between the
    // two reads. Hiding the id from the catalogue answer reproduces exactly that state.
    hiddenVariantIds.add(vanished.variant.id);

    const view = await getCartByOwner({ kind: 'user', userId: buyer.id });

    expect(view.cartId).toBe(cart.id);
    expect(view.shops.map((group) => group.shopId)).toEqual([shop.id]);
    expect(groupFor(view, shop.id).lines.map((line) => line.variantId)).toEqual([kept.variant.id]);
    expect(groupFor(view, shop.id).subtotalCents).toBe(1800);
    expect(view.itemCount).toBe(2);
    expect(view.subtotalCents).toBe(1800);
    // Nothing is cleaned up here: the read model never writes, so the dangling line stays put.
    await expect(testDb.cartItem.count({ where: { cartId: cart.id } })).resolves.toBe(2);
  });

  it('returns a view with an empty shop list when every line has become unresolvable', async () => {
    const buyer = await createUser();
    const shop = await createShop();
    const gone = await createListing(shop.id, {}, { priceCents: 1800 });
    const cart = await createCart({ userId: buyer.id });
    await createCartItem({ cartId: cart.id, variantId: gone.variant.id, quantity: 4 });

    hiddenVariantIds.add(gone.variant.id);

    const view = await getCartByOwner({ kind: 'user', userId: buyer.id });

    // The cart row itself still exists, so the view keeps its id while every line drops out.
    expect(view).toEqual({ cartId: cart.id, shops: [], itemCount: 0, subtotalCents: 0 });
  });
});

describe('resolveViewer', () => {
  it('reads the signed-in user from the session and never the guest cookie', async () => {
    const buyer = await createUser();
    cookieJar.value = uniqueToken('stale-guest-cookie');
    getServerSession.mockResolvedValue(signedIn(buyer.id));

    await expect(resolveViewer()).resolves.toEqual({ userId: buyer.id, guestCartId: null });

    expect(getServerSession).toHaveBeenCalledTimes(1);
    expect(getServerSession).toHaveBeenCalledWith(authOptions);
    expect(cookieJar.reads).toEqual([]);
  });

  it('reads and trims the guest cookie id for a visitor with no session', async () => {
    const guestCartId = uniqueToken('guest-cookie');
    cookieJar.value = `  ${guestCartId}  `;
    getServerSession.mockResolvedValue(null);

    await expect(resolveViewer()).resolves.toEqual({ userId: null, guestCartId });

    expect(cookieJar.reads).toEqual([CART_COOKIE_NAME]);
  });

  const unusableCookieCases: ReadonlyArray<{ label: string; value: string | null }> = [
    { label: 'an absent guest cookie', value: null },
    { label: 'a blank guest cookie', value: '   ' },
    { label: 'an over-long guest cookie', value: 'x'.repeat(65) },
  ];

  it.each(unusableCookieCases)('reads $label as no guest cart', async ({ value }) => {
    cookieJar.value = value;
    getServerSession.mockResolvedValue(null);

    await expect(resolveViewer()).resolves.toEqual({ userId: null, guestCartId: null });
  });

  it('treats a session with no user as signed out and reads the guest cookie', async () => {
    const guestCartId = uniqueToken('guest-cookie');
    cookieJar.value = guestCartId;
    getServerSession.mockResolvedValue({ expires: EXPIRES });

    await expect(resolveViewer()).resolves.toEqual({ userId: null, guestCartId });
  });
});

describe('getCart', () => {
  it('reads the named user’s cart without touching the session or the guest cookie', async () => {
    const buyer = await createUser();
    const other = await createUser();
    const shop = await createShop();
    const { variant } = await createListing(shop.id, {}, { priceCents: 2100 });
    const cart = await createCart({ userId: buyer.id });
    await createCartItem({ cartId: cart.id, variantId: variant.id, quantity: 1 });
    // A session naming someone else and a guest cookie are both present and must be ignored.
    getServerSession.mockResolvedValue(signedIn(other.id));
    cookieJar.value = uniqueToken('guest-cookie');

    const view = await getCart(buyer.id);

    expect(view.cartId).toBe(cart.id);
    expect(view.subtotalCents).toBe(2100);
    expect(getServerSession).not.toHaveBeenCalled();
    expect(cookieJar.reads).toEqual([]);
  });

  it('reads the guest cart named by the cookie for a signed-in caller passing null', async () => {
    const buyer = await createUser();
    const shop = await createShop();
    const { variant } = await createListing(shop.id, {}, { priceCents: 1500 });
    const guestCartId = uniqueToken('guest-cart');
    cookieJar.value = guestCartId;
    const guestCart = await createCart({ sessionCartId: guestCartId });
    await createCartItem({ cartId: guestCart.id, variantId: variant.id, quantity: 2 });
    // Signed in, but the caller asked for the guest view: the session is not consulted at all.
    getServerSession.mockResolvedValue(signedIn(buyer.id));

    const view = await getCart(null);

    expect(view.cartId).toBe(guestCart.id);
    expect(view.subtotalCents).toBe(3000);
    expect(getServerSession).not.toHaveBeenCalled();
  });

  const emptyGuestCases: ReadonlyArray<{ label: string; withCookie: boolean }> = [
    { label: 'no guest cookie', withCookie: false },
    { label: 'a guest cookie naming no cart', withCookie: true },
  ];

  it.each(emptyGuestCases)('returns EMPTY_CART for null with $label', async ({ withCookie }) => {
    cookieJar.value = withCookie ? uniqueToken('unknown-cart') : null;

    await expect(getCart(null)).resolves.toBe(EMPTY_CART);
  });

  it('prefers the signed-in user’s cart over a guest cookie when the viewer is not stated', async () => {
    const buyer = await createUser();
    const shop = await createShop();
    const userVariant = (await createListing(shop.id, {}, { priceCents: 4000 })).variant;
    const guestVariant = (await createListing(shop.id, {}, { priceCents: 100 })).variant;

    const userCart = await createCart({ userId: buyer.id });
    await createCartItem({ cartId: userCart.id, variantId: userVariant.id, quantity: 1 });

    const guestCartId = uniqueToken('guest-cart');
    cookieJar.value = guestCartId;
    const guestCart = await createCart({ sessionCartId: guestCartId });
    await createCartItem({ cartId: guestCart.id, variantId: guestVariant.id, quantity: 1 });

    getServerSession.mockResolvedValue(signedIn(buyer.id));

    const view = await getCart();

    expect(view.cartId).toBe(userCart.id);
    expect(view.subtotalCents).toBe(4000);
    // The guest cookie is not read at all for a signed-in viewer: its cart is merged at sign-in.
    expect(cookieJar.reads).toEqual([]);
  });

  it('reads the guest cart from the cookie for a signed-out visitor when the viewer is not stated', async () => {
    const shop = await createShop();
    const { variant } = await createListing(shop.id, {}, { priceCents: 700 });
    const guestCartId = uniqueToken('guest-cart');
    cookieJar.value = guestCartId;
    const guestCart = await createCart({ sessionCartId: guestCartId });
    await createCartItem({ cartId: guestCart.id, variantId: variant.id, quantity: 5 });
    getServerSession.mockResolvedValue(null);

    const view = await getCart();

    expect(view.cartId).toBe(guestCart.id);
    expect(view.itemCount).toBe(5);
    expect(view.subtotalCents).toBe(3500);
  });

  it('returns EMPTY_CART for a signed-out visitor carrying no cookie', async () => {
    getServerSession.mockResolvedValue(null);
    cookieJar.value = null;

    await expect(getCart()).resolves.toBe(EMPTY_CART);
    expect(getServerSession).toHaveBeenCalledTimes(1);
  });
});
