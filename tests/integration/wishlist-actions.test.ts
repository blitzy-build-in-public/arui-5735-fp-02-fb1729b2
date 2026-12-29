// Integration suite for the wishlist mutation module (src/server/wishlist/actions.ts): the plain
// `toggleWishlist` service and the `toggleWishlistAction` Server Action the product page hands to
// its wishlist control.
//
// The behaviours under test are the database's and the guard's: the `(userId, productId)` unique
// index is what keeps a repeated or double-fired toggle on one row, the delete-then-create order
// is what makes a second call unsave, the catalogue's own `ACTIVE` probe is what refuses a draft
// or archived listing before any row is written, and `requireUser()` is what sends an anonymous
// caller to `/login`. Rows are built per case through the factories in tests/support with unique
// tokens, so nothing is truncated and no case reads data a sibling suite created.
//
// The session cookie is the one boundary stood in for: `getServerSession` is mocked on the module
// `guards.ts` imports it from (`next-auth/next`). `redirect` stays Next.js's own implementation,
// so an anonymous call throws the real `NEXT_REDIRECT` error whose digest names the route.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Lifted above the imports because a `vi.mock` factory runs before this module's body.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));

vi.mock('next-auth/next', () => ({ getServerSession }));

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

import { randomUUID } from 'node:crypto';

import type { Prisma, Product } from '@prisma/client';

import { DomainError } from '@/lib/errors';
import { toggleWishlist, toggleWishlistAction } from '@/server/wishlist/actions';

import { testDb } from '../support/db';
import { createCategory, createProduct, createShop, createUser } from '../support/factories';

const EXPIRES = '2099-01-01T00:00:00.000Z';

/** A token unique to this process and call, usable inside any unique column. */
const uniqueToken = (prefix: string): string => `${prefix}-${randomUUID()}`;

/** A session naming `userId`: the user id is the only claim the guards read. */
function signedIn(userId: string): { user: { id: string }; expires: string } {
  return { user: { id: userId }, expires: EXPIRES };
}

/** Asserts that calling `call` throws Next.js's redirect error for `destination`. */
async function expectRedirectTo(destination: string, call: () => Promise<unknown>): Promise<void> {
  const thrown: unknown = await call().then(
    () => null,
    (reason: unknown) => reason,
  );
  if (thrown === null) {
    throw new Error(`expected a redirect to ${destination}, but the action resolved`);
  }

  const digest = (thrown as { digest?: unknown }).digest;
  const match =
    typeof digest === 'string' ? /^NEXT_REDIRECT;[^;]+;([^;]+);\d+;$/.exec(digest) : null;
  const redirectDestination = match?.[1];
  if (redirectDestination === undefined) {
    throw new Error(`expected a NEXT_REDIRECT digest, received ${String(digest)}`);
  }

  expect(redirectDestination).toBe(destination);
}

let shopId: string;
let categoryId: string;

beforeAll(async () => {
  const owner = await createUser({ role: 'SELLER' });
  const shop = await createShop({ ownerId: owner.id });
  shopId = shop.id;
  const category = await createCategory();
  categoryId = category.id;
});

beforeEach(() => {
  getServerSession.mockReset();
  getServerSession.mockResolvedValue(null);
});

afterAll(async () => {
  await testDb.$disconnect();
});

/** Creates a catalogue listing in this suite's shop, published unless overridden. */
async function createListing(
  overrides: Partial<Prisma.ProductUncheckedCreateInput> = {},
): Promise<Product> {
  return createProduct({ shopId, categoryId, slug: uniqueToken('listing'), ...overrides });
}

describe('toggleWishlist', () => {
  it('saves a published product on the first call and removes it on the second', async () => {
    const buyer = await createUser();
    const product = await createListing();

    await expect(toggleWishlist(buyer.id, product.id)).resolves.toEqual({ saved: true });
    expect(
      await testDb.wishlistItem.count({ where: { userId: buyer.id, productId: product.id } }),
    ).toBe(1);

    await expect(toggleWishlist(buyer.id, product.id)).resolves.toEqual({ saved: false });
    expect(
      await testDb.wishlistItem.count({ where: { userId: buyer.id, productId: product.id } }),
    ).toBe(0);
  });

  it('scopes the save to the given user and leaves another user’s row alone', async () => {
    const firstBuyer = await createUser();
    const secondBuyer = await createUser();
    const product = await createListing();
    await toggleWishlist(firstBuyer.id, product.id);

    const secondResult = await toggleWishlist(secondBuyer.id, product.id);

    expect(secondResult).toEqual({ saved: true });
    expect(await testDb.wishlistItem.count({ where: { productId: product.id } })).toBe(2);

    await expect(toggleWishlist(firstBuyer.id, product.id)).resolves.toEqual({ saved: false });
    expect(
      await testDb.wishlistItem.count({
        where: { userId: secondBuyer.id, productId: product.id },
      }),
    ).toBe(1);
  });

  it('refuses a draft, an archived and an unknown product without writing a row', async () => {
    const buyer = await createUser();
    const draft = await createListing({ status: 'DRAFT', publishedAt: null });
    const archived = await createListing({ status: 'ARCHIVED', publishedAt: null });

    for (const productId of [draft.id, archived.id, uniqueToken('missing-product')]) {
      const thrown: unknown = await toggleWishlist(buyer.id, productId).then(
        () => null,
        (reason: unknown) => reason,
      );
      expect(thrown).toBeInstanceOf(DomainError);
      expect((thrown as DomainError).code).toBe('PRODUCT_UNAVAILABLE');
      expect((thrown as DomainError).message).toBe('This product is no longer available.');
    }

    expect(await testDb.wishlistItem.count({ where: { userId: buyer.id } })).toBe(0);
  });
});

describe('toggleWishlistAction', () => {
  it('refuses a malformed payload before resolving the session', async () => {
    const state = await toggleWishlistAction({ productId: '' });

    expect(state.saved).toBeUndefined();
    expect(state.fieldErrors?.['productId']?.[0]).toBeDefined();
    expect(getServerSession).not.toHaveBeenCalled();
  });

  it('redirects an anonymous caller to /login and writes nothing', async () => {
    getServerSession.mockResolvedValue(null);
    const product = await createListing();

    await expectRedirectTo('/login', () => toggleWishlistAction({ productId: product.id }));

    expect(await testDb.wishlistItem.count({ where: { productId: product.id } })).toBe(0);
  });

  it('toggles the product for the signed-in buyer and reports the new state', async () => {
    const buyer = await createUser();
    getServerSession.mockResolvedValue(signedIn(buyer.id));
    const product = await createListing();

    const saved = await toggleWishlistAction({ productId: product.id });
    const removed = await toggleWishlistAction({ productId: product.id });

    expect(saved).toEqual({ saved: true });
    expect(removed).toEqual({ saved: false });
    expect(await testDb.wishlistItem.count({ where: { userId: buyer.id } })).toBe(0);
  });

  it('returns a field error for a signed-in buyer when the product is not published', async () => {
    const buyer = await createUser();
    getServerSession.mockResolvedValue(signedIn(buyer.id));
    const draft = await createListing({ status: 'DRAFT', publishedAt: null });

    const state = await toggleWishlistAction({ productId: draft.id });

    expect(state.saved).toBeUndefined();
    expect(state.fieldErrors?.['productId']?.[0]).toBe('This product is no longer available.');
    expect(await testDb.wishlistItem.count({ where: { userId: buyer.id } })).toBe(0);
  });
});
