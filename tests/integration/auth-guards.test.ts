// Integration suite for the authorization guard layer (src/server/auth/guards.ts): the five
// guards every protected page and every server action calls before it reads or writes anything.
//
// Each guard judges the caller on its persisted `User` row rather than on the claims frozen into
// its JWT, and each ownership decision lives inside the query — `Shop.findUnique({ ownerId })`
// for the seller, `id` plus `ownerId` or `buyerId` in one `findFirst` predicate for the ownership
// guards — so the assertions run against the real database: a deleted account, a suspended
// account, a role changed after sign-in, a shop owned by another seller and an order whose
// `ShopOrder` points at someone else's shop are row states a mock would only restate. Rows are
// built per case through the factories in tests/support, so nothing is truncated and no case
// reads data a sibling suite created.
//
// Two things the node environment cannot supply are the session cookie and the router. The
// session comes from a mocked `getServerSession`, which is the exact boundary a signed-in browser
// crosses: each case states the claims the token would carry. `redirect` is left as Next.js's own
// implementation, so a guard that refuses throws the real `NEXT_REDIRECT` error whose digest
// names the route the visitor would be sent to — read and asserted, never assumed.

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Lifted above the imports because a `vi.mock` factory runs before this module's body: the guard
// under test would otherwise reach next-auth's real cookie reader, which has no request to read
// in a node process and would answer "no session" for every case.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));

vi.mock('next-auth/next', () => ({ getServerSession }));

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

import { randomUUID } from 'node:crypto';

import { OwnershipError } from '@/lib/errors';
import {
  requireAdmin,
  requireOrderOwnership,
  requireSeller,
  requireShopOwnership,
  requireUser,
  type AuthUser,
  type OrderOwnership,
  type SellerSession,
} from '@/server/auth/guards';

import { testDb } from '../support/db';
import { createOrder, createShop, createShopOrder, createUser } from '../support/factories';

/**
 * The claims a signed-in cookie carries. The guards read only `user.id`; the email, name and
 * role below are the token's own stale claims, so a case can hand a guard a token that
 * disagrees with the row and prove which of the two it believes.
 */
type SessionClaims = {
  user?: { id?: string; email?: string; name?: string; role?: string };
  expires: string;
};

const EXPIRES = '2099-01-01T00:00:00.000Z';

/** A session naming `userId`, carrying whatever role the token was minted with. */
function signedIn(userId: string, roleClaim = 'BUYER'): SessionClaims {
  return {
    user: { id: userId, email: `token_${userId}@example.com`, name: 'Token Claim', role: roleClaim },
    expires: EXPIRES,
  };
}

/** A session object with no user on it: what an expired or malformed cookie resolves to. */
const SESSION_WITHOUT_USER: SessionClaims = { expires: EXPIRES };

/** The four `AuthUser` fields a `User` row carries, in the shape a guard must return them. */
function authUserOf(user: {
  id: string;
  email: string;
  name: string;
  role: AuthUser['role'];
}): AuthUser {
  return { id: user.id, email: user.email, name: user.name, role: user.role };
}

/**
 * Asserts that calling `guard` throws Next.js's redirect error for `destination`.
 *
 * The destination comes from the thrown error's digest, `NEXT_REDIRECT;<type>;<url>;<status>;`,
 * which is what proves the guard named '/login', '/' or '/seller/onboarding' to the router rather
 * than merely throwing something.
 */
async function expectRedirectTo(
  destination: string,
  guard: () => Promise<unknown>,
): Promise<void> {
  const thrown: unknown = await guard().then(
    () => null,
    (reason: unknown) => reason,
  );
  if (thrown === null) {
    throw new Error(`expected a redirect to ${destination}, but the guard resolved`);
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

/** Asserts `guard` rejects with an OwnershipError carrying the stable OWNERSHIP_DENIED code. */
async function expectOwnershipDenied(guard: () => Promise<unknown>): Promise<void> {
  const thrown: unknown = await guard().then(
    () => null,
    (reason: unknown) => reason,
  );

  expect(thrown).toBeInstanceOf(OwnershipError);
  expect((thrown as OwnershipError).code).toBe('OWNERSHIP_DENIED');
}

beforeEach(() => {
  // Every case starts signed out and states the session it wants, so a guard that ran off the
  // previous case's session would fail rather than pass by accident.
  getServerSession.mockReset();
  getServerSession.mockResolvedValue(null);
});

afterAll(async () => {
  await testDb.$disconnect();
});

describe('requireUser', () => {
  const withoutIdentity: ReadonlyArray<readonly [string, unknown]> = [
    ['no session at all', null],
    ['a session without a user', SESSION_WITHOUT_USER],
    ['a session whose user carries no id', { user: { email: 'nobody@example.com' }, expires: EXPIRES }],
  ];

  it.each(withoutIdentity)('redirects to /login for %s', async (_label, session) => {
    getServerSession.mockResolvedValue(session);

    await expectRedirectTo('/login', requireUser);
  });

  it('redirects to /login when the session names a row that no longer exists', async () => {
    getServerSession.mockResolvedValue(signedIn(randomUUID()));

    await expectRedirectTo('/login', requireUser);
  });

  it('redirects a suspended account to /login even though its token is still valid', async () => {
    const suspended = await createUser({ suspendedAt: new Date('2025-02-01T00:00:00.000Z') });
    getServerSession.mockResolvedValue(signedIn(suspended.id, 'SELLER'));

    await expectRedirectTo('/login', requireUser);
  });

  it('returns exactly the four AuthUser fields of the freshly read row', async () => {
    const member = await createUser({ name: 'Row Name', role: 'SELLER' });
    // The token claims an administrator while the row holds SELLER: the row decides.
    getServerSession.mockResolvedValue(signedIn(member.id, 'ADMIN'));

    const result: AuthUser = await requireUser();

    expect(result).toEqual({
      id: member.id,
      email: member.email,
      name: member.name,
      role: 'SELLER',
    });
    // Whole-object equality already proves the shape; the key list states outright that the
    // stored password digest and `suspendedAt` never reach a caller of the guard.
    expect(Object.keys(result).sort()).toEqual(['email', 'id', 'name', 'role']);
  });

  it('reports the role the row holds now, not the one frozen into the session at sign-in', async () => {
    const member = await createUser({ role: 'BUYER' });
    getServerSession.mockResolvedValue(signedIn(member.id, 'BUYER'));
    await testDb.user.update({ where: { id: member.id }, data: { role: 'ADMIN' } });

    const result = await requireUser();

    expect(result.role).toBe('ADMIN');
  });
});

describe('requireSeller', () => {
  it('returns the AuthUser fields with the id of the shop it owns', async () => {
    const seller = await createUser({ role: 'SELLER' });
    const shop = await createShop({ ownerId: seller.id });
    getServerSession.mockResolvedValue(signedIn(seller.id, 'SELLER'));

    const result: SellerSession = await requireSeller();

    expect(result).toEqual({
      id: seller.id,
      email: seller.email,
      name: seller.name,
      role: 'SELLER',
      shopId: shop.id,
    });
    expect(Object.keys(result).sort()).toEqual(['email', 'id', 'name', 'role', 'shopId']);
  });

  it('redirects a signed-in caller who owns no shop to /seller/onboarding', async () => {
    const buyer = await createUser({ role: 'BUYER' });
    // The token says SELLER, but no `Shop` row stands behind the claim, so the caller is sent to
    // the one seller-prefixed route open to it — the page that creates the shop.
    getServerSession.mockResolvedValue(signedIn(buyer.id, 'SELLER'));

    await expectRedirectTo('/seller/onboarding', requireSeller);
  });

  it('treats a caller whose row owns a shop as a seller whatever its role or token claims', async () => {
    const owner = await createUser({ role: 'BUYER' });
    const shop = await createShop({ ownerId: owner.id });
    getServerSession.mockResolvedValue(signedIn(owner.id, 'BUYER'));

    const result = await requireSeller();

    expect(result.shopId).toBe(shop.id);
  });

  it('redirects a suspended shop owner to /login rather than to onboarding', async () => {
    const suspended = await createUser({
      role: 'SELLER',
      suspendedAt: new Date('2025-02-01T00:00:00.000Z'),
    });
    await createShop({ ownerId: suspended.id });
    getServerSession.mockResolvedValue(signedIn(suspended.id, 'SELLER'));

    await expectRedirectTo('/login', requireSeller);
  });
});

describe('requireAdmin', () => {
  it('returns the administrator account the row holds', async () => {
    const admin = await createUser({ role: 'ADMIN' });
    // The token claims BUYER: a stale claim neither grants nor removes admin access, because the
    // freshly read `role` is what the guard compares.
    getServerSession.mockResolvedValue(signedIn(admin.id, 'BUYER'));

    const result: AuthUser = await requireAdmin();

    expect(result).toEqual(authUserOf(admin));
  });

  it.each(['BUYER', 'SELLER'] as const)(
    'redirects a signed-in %s to / rather than to /login',
    async (role) => {
      const member = await createUser({ role });
      // A token claiming ADMIN is ignored; the session itself is valid, so the caller is sent
      // home rather than told to sign in again.
      getServerSession.mockResolvedValue(signedIn(member.id, 'ADMIN'));

      await expectRedirectTo('/', requireAdmin);
    },
  );

  it('redirects a suspended administrator to /login', async () => {
    const admin = await createUser({
      role: 'ADMIN',
      suspendedAt: new Date('2025-02-01T00:00:00.000Z'),
    });
    getServerSession.mockResolvedValue(signedIn(admin.id, 'ADMIN'));

    await expectRedirectTo('/login', requireAdmin);
  });
});

describe('requireShopOwnership', () => {
  it('returns the seller session for the shop the caller owns', async () => {
    const seller = await createUser({ role: 'SELLER' });
    const shop = await createShop({ ownerId: seller.id });
    getServerSession.mockResolvedValue(signedIn(seller.id, 'SELLER'));

    const result: SellerSession = await requireShopOwnership(shop.id);

    expect(result).toEqual({ ...authUserOf(seller), shopId: shop.id });
  });

  it('throws OwnershipError for a shop id that names no row', async () => {
    const seller = await createUser({ role: 'SELLER' });
    await createShop({ ownerId: seller.id });
    getServerSession.mockResolvedValue(signedIn(seller.id, 'SELLER'));

    await expectOwnershipDenied(() => requireShopOwnership(randomUUID()));
  });

  it('throws OwnershipError for a shop owned by somebody else', async () => {
    const owner = await createUser({ role: 'SELLER' });
    const shop = await createShop({ ownerId: owner.id });
    const stranger = await createUser({ role: 'SELLER' });
    getServerSession.mockResolvedValue(signedIn(stranger.id, 'SELLER'));

    await expectOwnershipDenied(() => requireShopOwnership(shop.id));
  });

  it('throws OwnershipError when the caller owns a shop of its own but asks for another one', async () => {
    const owner = await createUser({ role: 'SELLER' });
    const shop = await createShop({ ownerId: owner.id });
    const rival = await createUser({ role: 'SELLER' });
    await createShop({ ownerId: rival.id });
    getServerSession.mockResolvedValue(signedIn(rival.id, 'SELLER'));

    // Owning some shop grants nothing over this one, and because the shop id was named
    // explicitly the refusal is an ownership failure rather than an onboarding redirect.
    await expectOwnershipDenied(() => requireShopOwnership(shop.id));
  });

  it('redirects to /login rather than throwing OwnershipError when there is no session', async () => {
    const shop = await createShop();

    await expectRedirectTo('/login', () => requireShopOwnership(shop.id));
  });
});

describe('requireOrderOwnership', () => {
  it('returns the buyer account with the id of the order it owns', async () => {
    const buyer = await createUser({ role: 'BUYER' });
    const order = await createOrder({ buyerId: buyer.id });
    getServerSession.mockResolvedValue(signedIn(buyer.id, 'BUYER'));

    const result: OrderOwnership = await requireOrderOwnership(order.id);

    expect(result).toEqual({ ...authUserOf(buyer), orderId: order.id });
    expect(Object.keys(result).sort()).toEqual(['email', 'id', 'name', 'orderId', 'role']);
  });

  it('throws OwnershipError for an order id that names no row', async () => {
    const buyer = await createUser({ role: 'BUYER' });
    getServerSession.mockResolvedValue(signedIn(buyer.id, 'BUYER'));

    await expectOwnershipDenied(() => requireOrderOwnership(randomUUID()));
  });

  it('throws OwnershipError for another buyer’s order', async () => {
    const buyer = await createUser({ role: 'BUYER' });
    const order = await createOrder({ buyerId: buyer.id });
    const stranger = await createUser({ role: 'BUYER' });
    getServerSession.mockResolvedValue(signedIn(stranger.id, 'BUYER'));

    await expectOwnershipDenied(() => requireOrderOwnership(order.id));
  });

  it('throws OwnershipError for a seller whose shop order sits inside the buyer’s order', async () => {
    const buyer = await createUser({ role: 'BUYER' });
    const order = await createOrder({ buyerId: buyer.id });
    const seller = await createUser({ role: 'SELLER' });
    const shop = await createShop({ ownerId: seller.id });
    await createShopOrder({ orderId: order.id, shopId: shop.id });
    getServerSession.mockResolvedValue(signedIn(seller.id, 'SELLER'));

    // A `ShopOrder` in the buyer's order does not make its seller a party to the parent `Order`:
    // sellers reach their own shop orders through `requireSeller`'s `shopId` and never here.
    await expectOwnershipDenied(() => requireOrderOwnership(order.id));
  });

  it('redirects to /login rather than throwing OwnershipError when there is no session', async () => {
    const order = await createOrder();

    await expectRedirectTo('/login', () => requireOrderOwnership(order.id));
  });
});
