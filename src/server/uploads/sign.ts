/**
 * Upload signing for the shop a seller owns: the single entry point the
 * `/api/uploads/sign` route handler calls, and the only place a Cloudinary
 * upload signature is minted for a storefront's images.
 */

import type { UploadSignature } from '@/lib/cloudinary';
import { signImageUpload } from '@/lib/cloudinary';
import { UploadValidationError } from '@/lib/errors';
import { requireShopOwnershipForRoute } from '@/server/auth/guards';

/**
 * A generated `Shop.id` is interpolated into the Cloudinary folder
 * `shops/<shopId>`, so only a single path segment of id characters is admitted:
 * a separator, a dot or whitespace would let a signature address another
 * tenant's folder.
 */
const SHOP_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const INVALID_SHOP_ID_MESSAGE = 'Invalid shop for image upload';

/**
 * Mints the Cloudinary upload signature for the shop the caller owns.
 *
 * The returned handshake is the object `signImageUpload` produced, with the API
 * secret never part of it; it is minted per call and never cached, because a
 * signature is short-lived and covers one upload.
 *
 * @throws {UploadValidationError} when `shopId` is not a plain folder segment.
 * @throws {AuthenticationError} when there is no active session for the caller.
 * @throws {OwnershipError} when the shop does not exist or belongs to someone else.
 */
export async function createUploadSignature(
  shopId: string,
): Promise<UploadSignature> {
  if (typeof shopId !== 'string' || !SHOP_ID_PATTERN.test(shopId)) {
    throw new UploadValidationError(INVALID_SHOP_ID_MESSAGE);
  }

  // Ownership is re-asserted here, not only in the route handler: a direct call
  // to this module bypasses `requireSeller`, and must still fail closed. The
  // guard resolves the session and re-reads the `User` row, so a suspended
  // account is refused even with a still-valid JWT. It throws rather than
  // redirects: a Route Handler's refusal is an HTTP status — 401 with no active
  // session, 403 for another owner's shop — where a redirect would answer 307 to
  // `/login` instead.
  await requireShopOwnershipForRoute(shopId);

  return signImageUpload(shopId);
}
