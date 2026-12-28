/**
 * Cloudinary boundary: mints the signed upload handshake for a shop's own
 * folder, deletes only assets that live under that folder, and builds delivery
 * URLs.
 *
 * Server-only. The API secret is read from `env` here and handed straight to
 * the SDK's signing helper, so it never reaches a return value, a log line or a
 * client bundle.
 */

import { v2 as cloudinary } from 'cloudinary';

import { ALLOWED_IMAGE_FORMATS } from '@/lib/constants';
import { env } from '@/lib/env';
import { UploadValidationError } from '@/lib/errors';

// Configured once at module scope so `uploader.destroy` below carries the
// account credentials it needs; every other call this module makes is local.
cloudinary.config({
  cloud_name: env.CLOUDINARY_CLOUD_NAME,
  api_key: env.CLOUDINARY_API_KEY,
  api_secret: env.CLOUDINARY_API_SECRET,
  secure: true,
});

/**
 * The signed upload handshake the browser needs to post one image directly to
 * Cloudinary. `allowedFormats` is the comma-separated value of the Cloudinary
 * form field `allowed_formats`.
 */
export interface UploadSignature {
  cloudName: string;
  apiKey: string;
  timestamp: number;
  signature: string;
  folder: string;
  publicId: string;
  allowedFormats: string;
}

/** Delivery width alone, or width and height, requested from {@link buildImageUrl}. */
export type ImageSize = number | { width: number; height?: number };

/**
 * A shop id is used verbatim as a folder segment, so it is restricted to the
 * characters a generated id can hold: anything carrying `/`, `.` or whitespace
 * could address another tenant's folder.
 */
const SHOP_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** The formats a signed upload accepts, in the form Cloudinary expects. */
const ALLOWED_FORMATS = ALLOWED_IMAGE_FORMATS.join(',');

const INVALID_SHOP_MESSAGE = 'Invalid shop for image upload';
const FOREIGN_IMAGE_MESSAGE = 'Image does not belong to this shop';
const INVALID_IMAGE_ID_MESSAGE = 'Invalid image identifier';
const INVALID_IMAGE_SIZE_MESSAGE = 'Invalid image size';

/** True when `value` is a usable shop id segment. */
function isValidShopId(value: unknown): value is string {
  return typeof value === 'string' && SHOP_ID_PATTERN.test(value);
}

/** True when `value` is a whole number of pixels greater than zero. */
function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/**
 * Mints the upload signature for the calling shop's own folder.
 *
 * Signs an allowlist of four fields only — `timestamp`, `folder`, `public_id`
 * and `allowed_formats` — because `api_sign_request` signs every key it is
 * given: a client-supplied field merged in here would ride a valid signature.
 * The folder and the public id are chosen by the server for the same reason,
 * so a signature cannot be re-targeted at another tenant's assets.
 *
 * Synchronous and free of logging, so a caller can assert its fields directly.
 *
 * @throws {UploadValidationError} when `shopId` is not a plain folder segment.
 */
export function signImageUpload(shopId: string): UploadSignature {
  if (!isValidShopId(shopId)) {
    throw new UploadValidationError(INVALID_SHOP_MESSAGE);
  }

  const folder = `shops/${shopId}`;
  const publicId = `${Date.now()}-${crypto.randomUUID()}`;
  const timestamp = Math.floor(Date.now() / 1000);

  const paramsToSign = {
    timestamp,
    folder,
    public_id: publicId,
    allowed_formats: ALLOWED_FORMATS,
  };

  const signature = cloudinary.utils.api_sign_request(
    paramsToSign,
    env.CLOUDINARY_API_SECRET,
  );

  return {
    cloudName: env.CLOUDINARY_CLOUD_NAME,
    apiKey: env.CLOUDINARY_API_KEY,
    timestamp,
    signature,
    folder,
    publicId,
    allowedFormats: ALLOWED_FORMATS,
  };
}

/**
 * Destroys one image asset belonging to `shopId`, invalidating its CDN copies.
 *
 * The tenant check runs before any SDK call: an asset outside the shop's own
 * `shops/<shopId>/` folder is refused locally, so a refused deletion performs
 * no network I/O and cannot be used to reach another tenant's assets. There is
 * deliberately no prefix-based bulk delete.
 *
 * @throws {UploadValidationError} when the asset is not the shop's own.
 * @throws {Error} the SDK's own failure when Cloudinary rejects or cannot be
 * reached; the original error is rethrown after logging identifiers only.
 */
export async function destroyShopImage(
  shopId: string,
  publicId: string,
): Promise<{ result: string }> {
  const prefix = `shops/${shopId}/`;
  if (
    !isValidShopId(shopId) ||
    typeof publicId !== 'string' ||
    publicId.length <= prefix.length ||
    !publicId.startsWith(prefix) ||
    publicId.includes('..')
  ) {
    throw new UploadValidationError(FOREIGN_IMAGE_MESSAGE);
  }

  try {
    const response: unknown = await cloudinary.uploader.destroy(publicId, {
      invalidate: true,
    });
    const result =
      typeof response === 'object' && response !== null && 'result' in response
        ? (response as { result?: unknown }).result
        : undefined;
    return { result: typeof result === 'string' ? result : 'unknown' };
  } catch (error) {
    // A credential or network failure is not an upload-validation failure, so
    // the original error propagates; no secret, payload or request body is
    // logged, only the identifiers of the asset that failed.
    console.error('cloudinary destroy failed', {
      shopId,
      publicId,
      code: (error as { code?: string }).code,
    });
    throw error;
  }
}

/**
 * Builds the delivery URL for an image asset at a requested size.
 *
 * The transformation order is fixed at `f_auto,q_auto,c_fill,w_<width>[,h_<height>]`
 * so Cloudinary negotiates format and quality itself; callers pass the result
 * to `next/image` with `unoptimized`, so no image passes through the
 * application server. The URL is built by hand rather than through
 * `cloudinary.url()` to keep this helper a pure function of its arguments: it
 * carries no secret, no signature and no API key.
 *
 * @throws {UploadValidationError} when `publicId` is not a plain asset path or
 * `size` is not a positive integer dimension.
 */
export function buildImageUrl(publicId: string, size: ImageSize): string {
  if (
    typeof publicId !== 'string' ||
    publicId.length === 0 ||
    publicId.startsWith('/') ||
    publicId.includes('..') ||
    /\s/.test(publicId)
  ) {
    throw new UploadValidationError(INVALID_IMAGE_ID_MESSAGE);
  }

  const transformation = buildTransformation(size);
  return `https://res.cloudinary.com/${env.CLOUDINARY_CLOUD_NAME}/image/upload/${transformation}/${publicId}`;
}

/**
 * Builds the transformation segment of a delivery URL, rejecting every size
 * that would produce a malformed or unbounded transformation.
 *
 * @throws {UploadValidationError} when the size is not a positive integer, or
 * an object whose `width` is one and whose optional `height` is one.
 */
function buildTransformation(size: ImageSize): string {
  if (typeof size === 'number') {
    if (!isPositiveInteger(size)) {
      throw new UploadValidationError(INVALID_IMAGE_SIZE_MESSAGE);
    }
    return `f_auto,q_auto,c_fill,w_${size}`;
  }

  if (typeof size !== 'object' || size === null) {
    throw new UploadValidationError(INVALID_IMAGE_SIZE_MESSAGE);
  }

  const { width, height } = size;
  if (!isPositiveInteger(width)) {
    throw new UploadValidationError(INVALID_IMAGE_SIZE_MESSAGE);
  }
  if (height !== undefined && !isPositiveInteger(height)) {
    throw new UploadValidationError(INVALID_IMAGE_SIZE_MESSAGE);
  }

  return height === undefined
    ? `f_auto,q_auto,c_fill,w_${width}`
    : `f_auto,q_auto,c_fill,w_${width},h_${height}`;
}
