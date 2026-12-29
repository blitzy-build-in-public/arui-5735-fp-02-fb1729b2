/**
 * The authorization guard layer: every protected page and every server action calls a guard
 * before it reads or writes anything, so the caller's identity, role, suspension state and
 * resource ownership are decided in one module instead of being re-checked per surface.
 */

import type { Role } from '@prisma/client';
import { getServerSession } from 'next-auth/next';
import { redirect } from 'next/navigation';

import { AuthenticationError, OwnershipError } from '@/lib/errors';
import { prisma } from '@/lib/prisma';
import { authOptions } from '@/server/auth/auth-options';

/** The authenticated, active account a guard authorizes. */
export type AuthUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
};

/** An authorized seller, carrying the id of the shop it owns. */
export type SellerSession = AuthUser & { shopId: string };

/** An authorized buyer, carrying the id of the order it owns. */
export type OrderOwnership = AuthUser & { orderId: string };

/**
 * Resolves the signed-in account from the session cookie and re-reads its row on every call,
 * so a deleted or suspended account — or one whose role has changed — is judged on its current
 * state rather than on the claims frozen into its still-valid JWT.
 *
 * Returns `null` when there is no session, the account no longer exists, or the account is
 * suspended, so each guard decides what that absence means for its own surface: a page or action
 * redirects to `/login`, a Route Handler throws. Private to this module.
 */
async function findActiveUser(): Promise<AuthUser | null> {
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id;
  if (!userId) return null;

  // An explicit `select` rather than a whole-row read: the stored password digest never
  // enters the authorization path, and `suspendedAt` is what the next check needs.
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, name: true, role: true, suspendedAt: true },
  });

  if (!user || user.suspendedAt !== null) return null;

  return { id: user.id, email: user.email, name: user.name, role: user.role };
}

/**
 * Resolves the signed-in account from the session cookie and re-reads its row on every call,
 * so a deleted or suspended account — or one whose role has changed — is judged on its current
 * state rather than on the claims frozen into its still-valid JWT.
 *
 * Redirects to `/login` when there is no session, the account no longer exists, or the account
 * is suspended. Private to this module: callers go through one of the guards below.
 */
async function resolveActiveUser(): Promise<AuthUser> {
  const user = await findActiveUser();
  if (!user) redirect('/login');

  return user;
}

/**
 * Returns the signed-in active account; redirects to `/login` when there is no valid, active
 * session. Used by every authenticated surface that is neither seller- nor admin-scoped.
 */
export async function requireUser(): Promise<AuthUser> {
  return resolveActiveUser();
}

/**
 * Returns the signed-in active account with the id of the shop it owns; redirects to
 * `/seller/onboarding` when the caller owns no shop. That page is where a signed-in buyer
 * creates its shop, so it is the only seller-prefixed route open to a shopless caller.
 */
export async function requireSeller(): Promise<SellerSession> {
  const user = await resolveActiveUser();

  // Shop ownership, not the role claim in the token, is what makes a caller a seller: the
  // claim is frozen at sign-in while `Shop.ownerId` is the record `createShop` writes.
  const shop = await prisma.shop.findUnique({
    where: { ownerId: user.id },
    select: { id: true },
  });
  if (!shop) redirect('/seller/onboarding');

  return { ...user, shopId: shop.id };
}

/**
 * Returns the signed-in active administrator; redirects a signed-in non-admin to `/` rather
 * than `/login`, which would suggest the session itself was broken.
 */
export async function requireAdmin(): Promise<AuthUser> {
  const user = await resolveActiveUser();

  // Decided on the freshly read `role`, so a demoted administrator loses access at once.
  if (user.role !== 'ADMIN') redirect('/');

  return user;
}

/**
 * Returns the signed-in active account with the shop it owns; throws `OwnershipError` when the
 * shop does not exist or belongs to someone else. No redirect: the shop id was named
 * explicitly, so its absence is an ownership failure rather than an onboarding case.
 */
export async function requireShopOwnership(shopId: string): Promise<SellerSession> {
  const user = await resolveActiveUser();

  // The ownership predicate stays inside the query: a row fetched by id alone and compared
  // afterwards has already read another owner's shop from the database.
  const shop = await prisma.shop.findFirst({
    where: { id: shopId, ownerId: user.id },
    select: { id: true },
  });
  if (!shop) throw new OwnershipError('You do not have access to this shop.');

  return { ...user, shopId: shop.id };
}

/**
 * Route-Handler counterpart of {@link requireShopOwnership}: returns the seller session for the
 * shop the caller owns, and throws instead of redirecting. A Route Handler answers its caller with
 * an HTTP status — 401 for a request carrying no active session, 403 for a caller that is not that
 * shop's owner — where `redirect()` would answer with a 307 to `/login`.
 *
 * @throws {AuthenticationError} when there is no session, or the account is gone or suspended.
 * @throws {OwnershipError} when the shop does not exist or belongs to someone else.
 */
export async function requireShopOwnershipForRoute(shopId: string): Promise<SellerSession> {
  const user = await findActiveUser();
  if (!user) throw new AuthenticationError();

  // The ownership predicate stays inside the query: a row fetched by id alone and compared
  // afterwards has already read another owner's shop from the database.
  const shop = await prisma.shop.findFirst({
    where: { id: shopId, ownerId: user.id },
    select: { id: true },
  });
  if (!shop) throw new OwnershipError('You do not have access to this shop.');

  return { ...user, shopId: shop.id };
}

/**
 * Returns the signed-in active buyer with the order it owns; throws `OwnershipError` when the
 * order does not exist or belongs to another buyer. Sellers never call this: they reach their
 * own `ShopOrder` rows through `requireSeller`'s `shopId` scoping and never read a buyer's
 * parent `Order`.
 */
export async function requireOrderOwnership(orderId: string): Promise<OrderOwnership> {
  const user = await resolveActiveUser();

  // `Order.buyerId` is not unique, so the buyer filter is a `findFirst` predicate rather than
  // a unique-key lookup, keeping another buyer's order invisible in the same query.
  const order = await prisma.order.findFirst({
    where: { id: orderId, buyerId: user.id },
    select: { id: true },
  });
  if (!order) throw new OwnershipError('You do not have access to this order.');

  return { ...user, orderId: order.id };
}
