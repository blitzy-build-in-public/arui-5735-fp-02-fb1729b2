import { cookies } from 'next/headers';

import { CART_COOKIE_NAME } from '@/lib/constants';
import { env } from '@/lib/env';

/**
 * Guest-cart cookie: the only module that reads, writes and clears the opaque
 * identifier a signed-out visitor's cart is keyed by (`Cart.sessionCartId`).
 *
 * `cookies()` from `next/headers` is synchronous in Next.js 14 and needs a
 * request scope. Setting and deleting a cookie are further restricted to a
 * Server Action or a Route Handler, so `writeGuestCartId` and
 * `clearGuestCartId` belong to `src/server/cart/**`; `readGuestCartId` is also
 * safe from a Server Component that renders the cart.
 *
 * The cookie carries a bare identifier and nothing else: no session token, user
 * id, email or price ever goes into it, because prices live in the catalogue
 * and are read live.
 */

/** Lifetime of a guest cart: 30 days, long enough to span a shopping pause. */
const CART_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

/**
 * Attributes shared by every write of the guest-cart cookie. `httpOnly` keeps
 * the id away from scripts; `sameSite: 'lax'` lets a top-level navigation back
 * into the site keep the cart while blocking the cross-site form post that
 * would otherwise mint one; `path: '/'` covers the catalogue, the cart, the
 * checkout page and the Server Actions posting from them; `secure` is on in
 * production only, so local HTTP development still works. `as const` keeps
 * `sameSite` at its literal type, which is what Next's cookie options accept.
 */
const COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: 'lax',
  secure: env.NODE_ENV === 'production',
  path: '/',
  maxAge: CART_COOKIE_MAX_AGE_SECONDS,
} as const;

/**
 * Reads the guest cart id from the request cookie.
 *
 * Returns `null` for an absent, blank or over-long value, so a truncated or
 * tampered cookie reads as "no guest cart" instead of failing a page render.
 * Never throws on the value it reads.
 */
export function readGuestCartId(): string | null {
  const rawValue = cookies().get(CART_COOKIE_NAME)?.value;
  if (rawValue === undefined) return null;

  const cartId = rawValue.trim();
  // A generated id is a 36-character UUID, so anything past 64 characters is a
  // tampered value that no cart row could match.
  if (cartId.length === 0 || cartId.length > 64) return null;
  return cartId;
}

/**
 * Writes the guest cart id onto the response cookie. Server Actions and Route
 * Handlers only: Next.js throws when a Server Component sets a cookie.
 *
 * @throws {Error} when `cartId` is blank, because an empty cookie would key a
 * cart row that no request could ever match.
 */
export function writeGuestCartId(cartId: string): void {
  if (cartId.trim().length === 0) {
    throw new Error('Cart id must be a non-empty string');
  }
  cookies().set(CART_COOKIE_NAME, cartId, COOKIE_OPTIONS);
}

/**
 * Clears the guest cart cookie. Server Actions and Route Handlers only. Called
 * after a guest cart has been merged into the signed-in user's cart, and when
 * the last cart line is removed.
 */
export function clearGuestCartId(): void {
  cookies().delete(CART_COOKIE_NAME);
}

/**
 * Returns the guest cart id, minting and writing a fresh one when the request
 * carries none. Server Actions and Route Handlers only, since a missing id is
 * written: this is the one call `addToCartAction` makes for an anonymous
 * visitor.
 */
export function getOrCreateGuestCartId(): string {
  const existing = readGuestCartId();
  if (existing !== null) return existing;

  const created = crypto.randomUUID();
  writeGuestCartId(created);
  return created;
}
