// Integration suite for the cart write path (src/server/cart/service.ts and the three cart
// Server Actions in src/server/cart/actions.ts).
//
// A cart stores no price and no stock, so every refusal this module raises is decided against the
// live catalogue row: the over-stock message naming the available count, the unavailable-variant
// refusal, the summed-then-capped guest merge and the owner-scoped delete are behaviours of the
// persistence layer and are asserted against the real PostgreSQL from TEST_DATABASE_URL. Rows are
// built per case through the factories in tests/support with unique tokens, so nothing is
// truncated and no case reads data a sibling suite created.
//
// Two request-scope dependencies cannot exist in a node process. The session comes from a mocked
// `getServerSession` — the boundary a signed-in browser crosses — and `cookies()` is an in-memory
// store, so a case can prove which flows mint the guest cart cookie, which clear it and which
// never touch it. Every other module is the real one.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Lifted above the imports because every `vi.mock` factory runs before this module's body.
const { getServerSession, cookieState } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  cookieState: {
    value: null as string | null,
    sets: [] as { name: string; value: string }[],
    deletes: [] as string[],
  },
}));

vi.mock('next-auth', () => ({ getServerSession }));
vi.mock('next-auth/next', () => ({ getServerSession }));

vi.mock('next/headers', () => ({
  cookies: () => ({
    get: (name: string) =>
      cookieState.value === null ? undefined : { name, value: cookieState.value },
    set: (name: string, value: string) => {
      cookieState.sets.push({ name, value });
      cookieState.value = value;
    },
    delete: (name: string) => {
      cookieState.deletes.push(name);
      cookieState.value = null;
    },
  }),
}));

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

import { randomUUID } from 'node:crypto';

import type { Category, Prisma, Product, ProductVariant } from '@prisma/client';

import { CART_COOKIE_NAME } from '@/lib/constants';
import { DomainError, StockConflictError } from '@/lib/errors';
import {
  addToCartAction,
  removeCartItemAction,
  setCartItemQuantityAction,
  type CartActionState,
} from '@/server/cart/actions';
import { EMPTY_CART, type CartLine, type CartView } from '@/server/cart/queries';
import {
  addItem,
  mergeGuestCartIntoUser,
  removeItem,
  setQuantity,
} from '@/server/cart/service';

import { testDb } from '../support/db';
import {
  createCart,
  createCartItem,
  createCategory,
  createProduct,
  createProductVariant,
  createShop,
  createUser,
} from '../support/factories';

const EXPIRES = '2099-01-01T00:00:00.000Z';

/** A token unique to this process and call, usable inside any unique column. */
const uniqueToken = (prefix: string): string => `${prefix}-${randomUUID()}`;

/** A guest cart owner keyed by an id no other case uses; assignable to the `CartActor` union. */
const guestActor = (): { kind: 'guest'; guestCartId: string } => ({
  kind: 'guest',
  guestCartId: uniqueToken('guest-cart'),
});

/** A session naming `userId`: the user id is the only claim these modules read. */
function signedIn(userId: string): { user: { id: string }; expires: string } {
  return { user: { id: userId }, expires: EXPIRES };
}

/** Captures what a refusing call throws, so each field of the domain error can be asserted. */
async function thrownBy(call: Promise<unknown>): Promise<unknown> {
  return call.then(
    () => null,
    (reason: unknown) => reason,
  );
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

let shopId: string;
let categoryId: string;

beforeAll(async () => {
  const owner = await createUser({ role: 'SELLER' });
  const shop = await createShop({ ownerId: owner.id });
  shopId = shop.id;
  const category: Category = await createCategory();
  categoryId = category.id;
});

beforeEach(() => {
  getServerSession.mockReset();
  getServerSession.mockResolvedValue(null);
  cookieState.value = null;
  cookieState.sets.length = 0;
  cookieState.deletes.length = 0;
});

afterAll(async () => {
  await testDb.$disconnect();
});

/** Creates a listing in this suite's shop with one variant, returning both rows. */
async function createListing(
  productOverrides: Partial<Prisma.ProductUncheckedCreateInput> = {},
  variantOverrides: Partial<Prisma.ProductVariantUncheckedCreateInput> = {},
): Promise<{ product: Product; variant: ProductVariant }> {
  const product = await createProduct({
    shopId,
    categoryId,
    slug: uniqueToken('listing'),
    ...productOverrides,
  });
  const variant = await createProductVariant({ productId: product.id, ...variantOverrides });
  return { product, variant };
}

describe('addItem', () => {
  it('adds a line to an explicit guest cart and returns the refreshed live-priced view', async () => {
    const { variant } = await createListing({}, { priceCents: 700, stock: 10 });
    const actor = guestActor();

    const result = await addItem(variant.id, 2, actor);

    expect(result.actor).toEqual(actor);
    expect(result.cart.itemCount).toBe(2);
    const line = lineFor(result.cart, variant.id);
    expect(line.quantity).toBe(2);
    expect(line.unitPriceCents).toBe(700);
    expect(line.lineTotalCents).toBe(1400);
    expect(await testDb.cartItem.count({ where: { variantId: variant.id } })).toBe(1);
  });

  it('increments an existing line rather than adding a second row', async () => {
    const { variant } = await createListing({}, { stock: 10 });
    const actor = guestActor();

    await addItem(variant.id, 2, actor);
    const second = await addItem(variant.id, 3, actor);

    expect(lineFor(second.cart, variant.id).quantity).toBe(5);
    expect(await testDb.cartItem.count({ where: { variantId: variant.id } })).toBe(1);
  });

  it('refuses a quantity above the live stock, names the available count and writes nothing', async () => {
    const { variant } = await createListing({}, { stock: 5 });
    const actor = guestActor();

    const error = await thrownBy(addItem(variant.id, 6, actor));

    expect(error).toBeInstanceOf(StockConflictError);
    expect((error as StockConflictError).code).toBe('STOCK_CONFLICT');
    expect((error as StockConflictError).message).toBe('Only 5 available');
    expect(await testDb.cart.findUnique({ where: { sessionCartId: actor.guestCartId } })).toBeNull();
    expect(await testDb.cartItem.count({ where: { variantId: variant.id } })).toBe(0);
  });

  it('refuses the increment that would push an existing line past the live stock', async () => {
    const { variant } = await createListing({}, { stock: 5 });
    const actor = guestActor();

    await addItem(variant.id, 5, actor);
    const error = await thrownBy(addItem(variant.id, 1, actor));

    expect((error as StockConflictError).message).toBe('Only 5 available');
    const stored = await testDb.cartItem.findFirst({ where: { variantId: variant.id } });
    expect(stored?.quantity).toBe(5);
  });

  it('refuses a sold-out variant with an out-of-stock message', async () => {
    const { variant } = await createListing({}, { stock: 0 });

    const error = await thrownBy(addItem(variant.id, 1, guestActor()));

    expect((error as StockConflictError).message).toBe('This item is out of stock');
  });

  it('refuses a variant whose product is not published, and a variant that does not exist', async () => {
    const { variant } = await createListing({ status: 'DRAFT', publishedAt: null });

    const draftError = await thrownBy(addItem(variant.id, 1, guestActor()));
    expect(draftError).toBeInstanceOf(DomainError);
    expect((draftError as DomainError).code).toBe('CART_ITEM_UNAVAILABLE');
    expect((draftError as DomainError).message).toBe('This item is no longer available.');

    const missingError = await thrownBy(addItem('no-such-variant', 1, guestActor()));
    expect((missingError as DomainError).code).toBe('CART_ITEM_UNAVAILABLE');
  });

  it('mints the guest cart cookie for a signed-out visitor and keys the cart to it', async () => {
    getServerSession.mockResolvedValue(null);
    cookieState.value = null;
    const { variant } = await createListing({}, { stock: 3 });

    const result = await addItem(variant.id, 1);

    expect(result.actor?.kind).toBe('guest');
    const minted = cookieState.sets[0];
    expect(minted?.name).toBe(CART_COOKIE_NAME);
    expect(minted?.value).toHaveLength(36);
    const cart = await testDb.cart.findUnique({
      where: { sessionCartId: minted?.value ?? '' },
      select: { id: true },
    });
    expect(cart?.id).toBe(result.cart.cartId);
  });

  it('writes the signed-in buyer’s own cart and mints no guest cookie', async () => {
    const buyer = await createUser();
    getServerSession.mockResolvedValue(signedIn(buyer.id));
    const { variant } = await createListing({}, { stock: 3 });

    const result = await addItem(variant.id, 2);

    expect(result.actor).toEqual({ kind: 'user', userId: buyer.id });
    const cart = await testDb.cart.findUnique({
      where: { userId: buyer.id },
      select: { id: true },
    });
    expect(cart?.id).toBe(result.cart.cartId);
    expect(cookieState.sets).toEqual([]);
  });
});

describe('setQuantity', () => {
  it('sets an existing line to the submitted absolute quantity', async () => {
    const { variant } = await createListing({}, { stock: 10 });
    const actor = guestActor();
    await addItem(variant.id, 2, actor);

    const result = await setQuantity(variant.id, 4, actor);

    expect(lineFor(result.cart, variant.id).quantity).toBe(4);
  });

  it('refuses a quantity above the live stock and leaves the stored line untouched', async () => {
    const { variant } = await createListing({}, { stock: 3 });
    const actor = guestActor();
    await addItem(variant.id, 1, actor);

    const error = await thrownBy(setQuantity(variant.id, 4, actor));

    expect(error).toBeInstanceOf(StockConflictError);
    expect((error as StockConflictError).message).toBe('Only 3 available');
    const stored = await testDb.cartItem.findFirst({ where: { variantId: variant.id } });
    expect(stored?.quantity).toBe(1);
  });

  it('refuses a variant that is not in the caller’s cart', async () => {
    const { variant: held } = await createListing({}, { stock: 5 });
    const { variant: foreign } = await createListing({}, { stock: 5 });
    const actor = guestActor();
    await addItem(held.id, 1, actor);

    const error = await thrownBy(setQuantity(foreign.id, 1, actor));

    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe('CART_ITEM_NOT_FOUND');
    expect((error as DomainError).message).toBe('This item is not in your cart.');
  });

  it('refuses a caller who has no cart row at all, creating none', async () => {
    const { variant } = await createListing({}, { stock: 5 });
    const actor = guestActor();

    const error = await thrownBy(setQuantity(variant.id, 1, actor));

    expect((error as DomainError).code).toBe('CART_ITEM_NOT_FOUND');
    expect(await testDb.cart.findUnique({ where: { sessionCartId: actor.guestCartId } })).toBeNull();
  });

  it('returns the empty cart for a signed-out visitor with no cookie, minting none', async () => {
    getServerSession.mockResolvedValue(null);
    cookieState.value = null;
    const { variant } = await createListing({}, { stock: 5 });

    const result = await setQuantity(variant.id, 1);

    expect(result.actor).toBeNull();
    expect(result.cart).toBe(EMPTY_CART);
    expect(cookieState.sets).toEqual([]);
  });
});

describe('removeItem', () => {
  it('removes the line and succeeds on a second removal of the same line', async () => {
    const { variant } = await createListing({}, { stock: 5 });
    const actor = guestActor();
    await addItem(variant.id, 2, actor);

    const first = await removeItem(variant.id, actor);
    const second = await removeItem(variant.id, actor);

    expect(first.cart.itemCount).toBe(0);
    expect(second.cart.itemCount).toBe(0);
    expect(await testDb.cartItem.count({ where: { variantId: variant.id } })).toBe(0);
  });

  it('clears the guest cookie once the request’s own cart is empty and not while a line remains', async () => {
    getServerSession.mockResolvedValue(null);
    const guest = guestActor();
    cookieState.value = guest.guestCartId;
    const { variant: first } = await createListing({}, { stock: 5 });
    const { variant: second } = await createListing({}, { stock: 5 });
    await addItem(first.id, 1, guest);
    await addItem(second.id, 1, guest);

    await removeItem(first.id);
    expect(cookieState.deletes).toEqual([]);

    await removeItem(second.id);
    expect(cookieState.deletes).toEqual([CART_COOKIE_NAME]);
  });

  it('never touches the cookie when an explicit actor is given', async () => {
    const { variant } = await createListing({}, { stock: 5 });
    const actor = guestActor();
    await addItem(variant.id, 1, actor);

    await removeItem(variant.id, actor);

    expect(cookieState.sets).toEqual([]);
    expect(cookieState.deletes).toEqual([]);
  });
});

describe('mergeGuestCartIntoUser', () => {
  it('sums a guest line into the user’s line and caps the total at the live stock', async () => {
    const buyer = await createUser();
    const { variant } = await createListing({}, { stock: 5 });
    const userCart = await createCart({ userId: buyer.id });
    await createCartItem({ cartId: userCart.id, variantId: variant.id, quantity: 2 });
    const guestCartId = uniqueToken('guest-cart');
    const guestCart = await createCart({ sessionCartId: guestCartId });
    await createCartItem({ cartId: guestCart.id, variantId: variant.id, quantity: 4 });

    const result = await mergeGuestCartIntoUser(buyer.id, guestCartId);

    expect(result.cartId).toBe(userCart.id);
    expect(result.mergedItemCount).toBe(3);
    const merged = await testDb.cartItem.findUnique({
      where: { cartId_variantId: { cartId: userCart.id, variantId: variant.id } },
      select: { quantity: true },
    });
    expect(merged?.quantity).toBe(5);
    expect(await testDb.cart.findUnique({ where: { sessionCartId: guestCartId } })).toBeNull();
    expect(cookieState.deletes).toEqual([]);
  });

  it('keeps a guest-only line at the capped quantity', async () => {
    const buyer = await createUser();
    const { variant } = await createListing({}, { stock: 4 });
    const guestCartId = uniqueToken('guest-cart');
    const guestCart = await createCart({ sessionCartId: guestCartId });
    await createCartItem({ cartId: guestCart.id, variantId: variant.id, quantity: 6 });

    const result = await mergeGuestCartIntoUser(buyer.id, guestCartId);

    expect(result.mergedItemCount).toBe(4);
    const merged = await testDb.cartItem.findFirst({
      where: { variantId: variant.id, cart: { userId: buyer.id } },
      select: { quantity: true },
    });
    expect(merged?.quantity).toBe(4);
  });

  it('drops the user’s line when the variant is sold out', async () => {
    const buyer = await createUser();
    const { variant } = await createListing({}, { stock: 0 });
    const userCart = await createCart({ userId: buyer.id });
    await createCartItem({ cartId: userCart.id, variantId: variant.id, quantity: 1 });
    const guestCartId = uniqueToken('guest-cart');
    const guestCart = await createCart({ sessionCartId: guestCartId });
    await createCartItem({ cartId: guestCart.id, variantId: variant.id, quantity: 2 });

    const result = await mergeGuestCartIntoUser(buyer.id, guestCartId);

    expect(result.mergedItemCount).toBe(0);
    expect(await testDb.cartItem.count({ where: { variantId: variant.id } })).toBe(0);
    expect(await testDb.cart.findUnique({ where: { sessionCartId: guestCartId } })).toBeNull();
  });

  it('returns a null cart id when no guest cart is named', async () => {
    const buyer = await createUser();

    await expect(mergeGuestCartIntoUser(buyer.id, null)).resolves.toEqual({
      cartId: null,
      mergedItemCount: 0,
    });
    expect(cookieState.deletes).toEqual([]);
  });

  it('reads and clears the request’s own guest cookie only after the merge', async () => {
    const buyer = await createUser();
    const { variant } = await createListing({}, { stock: 3 });
    const guestCartId = uniqueToken('guest-cart');
    cookieState.value = guestCartId;
    const guestCart = await createCart({ sessionCartId: guestCartId });
    await createCartItem({ cartId: guestCart.id, variantId: variant.id, quantity: 2 });

    const result = await mergeGuestCartIntoUser(buyer.id);

    expect(result.mergedItemCount).toBe(2);
    expect(cookieState.deletes).toEqual([CART_COOKIE_NAME]);
  });
});

describe('cart actions', () => {
  it('refuses a payload the shared schema rejects without writing anything', async () => {
    getServerSession.mockResolvedValue(null);
    cookieState.value = null;

    const blankVariant: CartActionState = await addToCartAction({ variantId: '', quantity: 1 });
    const zeroQuantity: CartActionState = await addToCartAction({
      variantId: 'variant-1',
      quantity: 0,
    });

    expect(blankVariant.ok).toBe(false);
    expect(blankVariant.fieldErrors?.['variantId']?.[0]).toBeDefined();
    expect(zeroQuantity.ok).toBe(false);
    expect(zeroQuantity.fieldErrors?.['quantity']?.[0]).toBe('Enter at least 1');
    expect(cookieState.sets).toEqual([]);
  });

  it('adds the line to the request’s guest cart and returns the refreshed view', async () => {
    getServerSession.mockResolvedValue(null);
    cookieState.value = null;
    const { variant } = await createListing({}, { priceCents: 1200, stock: 4 });

    const state = await addToCartAction({ variantId: variant.id, quantity: 2 });

    expect(state.ok).toBe(true);
    expect(state.cart?.itemCount).toBe(2);
    expect(state.cart?.subtotalCents).toBe(2400);
  });

  it('reports an over-stock refusal on the quantity field', async () => {
    getServerSession.mockResolvedValue(null);
    cookieState.value = null;
    const { variant } = await createListing({}, { stock: 1 });

    const state = await addToCartAction({ variantId: variant.id, quantity: 2 });

    expect(state.ok).toBe(false);
    expect(state.fieldErrors?.['quantity']?.[0]).toBe('Only 1 available');
  });

  it('reports a sold-out variant on the quantity field', async () => {
    getServerSession.mockResolvedValue(null);
    cookieState.value = null;
    const { variant } = await createListing({}, { stock: 0 });

    const state = await addToCartAction({ variantId: variant.id, quantity: 1 });

    expect(state.ok).toBe(false);
    expect(state.fieldErrors?.['quantity']?.[0]).toBe('This item is out of stock');
  });

  it('reports an unpublished product on the variant field', async () => {
    getServerSession.mockResolvedValue(null);
    cookieState.value = null;
    const { variant } = await createListing({ status: 'ARCHIVED', publishedAt: null });

    const state = await addToCartAction({ variantId: variant.id, quantity: 1 });

    expect(state.ok).toBe(false);
    expect(state.fieldErrors?.['variantId']?.[0]).toBe('This item is no longer available.');
  });

  it('sets a line’s quantity and removes it again through the two cart actions', async () => {
    getServerSession.mockResolvedValue(null);
    cookieState.value = null;
    const { variant } = await createListing({}, { stock: 6 });

    await addToCartAction({ variantId: variant.id, quantity: 1 });
    const set = await setCartItemQuantityAction({ variantId: variant.id, quantity: 3 });
    const removed = await removeCartItemAction({ variantId: variant.id });

    expect(set.ok).toBe(true);
    expect(set.cart?.itemCount).toBe(3);
    expect(removed.ok).toBe(true);
    expect(removed.cart?.itemCount).toBe(0);
  });

  it('reports a line the request’s cart does not hold on the variant field', async () => {
    getServerSession.mockResolvedValue(null);
    const guestCartId = uniqueToken('guest-cart');
    cookieState.value = guestCartId;
    await createCart({ sessionCartId: guestCartId });
    const { variant } = await createListing({}, { stock: 4 });

    const state = await setCartItemQuantityAction({ variantId: variant.id, quantity: 2 });

    expect(state.ok).toBe(false);
    expect(state.fieldErrors?.['variantId']?.[0]).toBe('This item is not in your cart.');
  });
});
