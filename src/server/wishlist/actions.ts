import { Prisma, ProductStatus } from '@prisma/client';

import { DomainError } from '@/lib/errors';
import { prisma } from '@/lib/prisma';
import { productIdSchema, type ProductIdInput } from '@/lib/validations/product';
import { requireUser } from '@/server/auth/guards';
import { getProductStatus } from '@/server/products/queries';

/**
 * The wishlist's mutation surface: the per-user saved list, toggled one product at a time.
 *
 * `toggleWishlist` is the domain service and `toggleWishlistAction` the Server Action the product
 * page hands to its wishlist control. The directive sits inline on the action function rather than
 * at the top of the file, because a file-level `'use server'` directive would publish every export
 * — `toggleWishlist` included, which takes a caller-supplied `userId` — as a public POST endpoint.
 * Next.js refuses to compile an inline action into a Client Component's module graph, so the
 * action arrives at the client control as a prop.
 */

/** The sentence raised for a product that does not exist or is not published; rendered verbatim. */
const PRODUCT_UNAVAILABLE_MESSAGE = 'This product is no longer available.';

/** The outcome of `toggleWishlist`: whether the product is saved after the toggle. */
export type WishlistToggleResult = {
  /** `true` when the toggle saved the product, `false` when it removed the save. */
  saved: boolean;
};

/**
 * What `toggleWishlistAction` returns: the new saved state, or a field-keyed refusal the calling
 * control renders. Plain JSON-serialisable data, so it crosses the Server Action boundary.
 */
export type ToggleWishlistState = {
  saved?: boolean;
  fieldErrors?: Record<string, string[]>;
};

/**
 * Toggles one product on a user's wishlist and reports the new state.
 *
 * The product is checked through the catalogue's own read, so a missing or non-`ACTIVE` listing is
 * refused rather than saved: a draft or archived product has no public page to link back to. The
 * toggle deletes first and creates only when nothing was deleted, so a repeated or double-fired
 * call converges on one row: the unique `(userId, productId)` index turns a concurrent create into
 * a `P2002` duplicate, which is reported as saved rather than surfaced as a failure. No interactive
 * transaction is opened — each statement is a single-row operation on the instance's one pooled
 * connection.
 */
export async function toggleWishlist(
  userId: string,
  productId: string,
): Promise<WishlistToggleResult> {
  const status = await getProductStatus(productId);
  if (status !== ProductStatus.ACTIVE) {
    throw new DomainError('PRODUCT_UNAVAILABLE', PRODUCT_UNAVAILABLE_MESSAGE);
  }

  // The owner is a `where` filter, so no caller can reach another user's save.
  const { count } = await prisma.wishlistItem.deleteMany({ where: { userId, productId } });
  if (count > 0) {
    return { saved: false };
  }

  try {
    await prisma.wishlistItem.create({
      data: { userId, productId },
      select: { id: true },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      // A concurrent toggle created the same save first: the product is saved either way.
      return { saved: true };
    }
    throw error;
  }

  return { saved: true };
}

/**
 * Toggles the submitted product on the signed-in caller's wishlist and returns the new saved state.
 *
 * The input is parsed before the session is resolved, so a malformed payload never costs a session
 * read. `requireUser()` sits outside the `try`: it redirects an unauthenticated caller to `/login`
 * by throwing, and that redirect must reach Next.js rather than be reported as a field error.
 * Only a domain refusal — a product that is no longer available — comes back as a `productId`
 * field error; anything else propagates to the route error boundary.
 */
export async function toggleWishlistAction(input: ProductIdInput): Promise<ToggleWishlistState> {
  'use server';

  const parsed = productIdSchema.safeParse(input);
  if (!parsed.success) {
    return { fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]> };
  }

  const user = await requireUser();

  try {
    const { saved } = await toggleWishlist(user.id, parsed.data.productId);
    return { saved };
  } catch (error) {
    if (error instanceof DomainError) {
      return { fieldErrors: { productId: [error.message] } };
    }
    throw error;
  }
}
