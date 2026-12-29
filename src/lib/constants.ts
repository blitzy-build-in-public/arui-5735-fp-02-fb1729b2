/**
 * Shared marketplace constants: shipping speeds, page sizes, upload limits, carriers and the
 * guest-cart cookie name.
 *
 * Client components import this module, so it stays a leaf and imports nothing at all. The
 * string-literal unions below mirror the values of the Prisma enums exactly, without importing
 * `@prisma/client`, whose runtime must never enter a client bundle.
 */

/**
 * Shipping speeds in rank order: STANDARD, then EXPRESS, then PRIORITY. The array index is the
 * speed rank, which is what the "at or faster than the requested speed" search filter compares.
 */
export const SHIPPING_SPEEDS = ['STANDARD', 'EXPRESS', 'PRIORITY'] as const;

/** One of the shipping speeds a shop may attach to a shipping rate. */
export type ShippingSpeedValue = (typeof SHIPPING_SPEEDS)[number];

/** Display label for each shipping speed. */
export const SHIPPING_SPEED_LABELS: Record<ShippingSpeedValue, string> = {
  STANDARD: 'Standard',
  EXPRESS: 'Express',
  PRIORITY: 'Priority',
};

/** Shipping speeds as select options, in rank order, for a native `<select>`. */
export const SHIPPING_SPEED_OPTIONS: readonly { value: ShippingSpeedValue; label: string }[] =
  SHIPPING_SPEEDS.map((value) => ({ value, label: SHIPPING_SPEED_LABELS[value] }));

/** Rank of a shipping speed: 0 for STANDARD, 1 for EXPRESS, 2 for PRIORITY. */
export function shippingSpeedRank(speed: ShippingSpeedValue): number {
  return SHIPPING_SPEEDS.indexOf(speed);
}

/** Number of products shown per page on the search results page. */
export const SEARCH_PAGE_SIZE = 24;

/** Maximum number of photos a single product may carry. */
export const MAX_PRODUCT_IMAGES = 8;

/** Maximum number of variants a single product may carry. */
export const MAX_PRODUCT_VARIANTS = 100;

/**
 * Maximum number of option names a single product may declare (for example size, colour and
 * finish). Every declared name multiplies the variant matrix, so this and
 * `MAX_PRODUCT_VARIANTS` keep the matrix, and the transaction that writes it, bounded.
 */
export const MAX_PRODUCT_OPTION_NAMES = 3;

/** Maximum number of shipping options one shop may hold, archived options included. */
export const MAX_SHIPPING_RATES_PER_SHOP = 20;

/**
 * Application cap on one uploaded image, in bytes (8 MB). Cloudinary enforces no per-preset byte
 * cap, so the uploader and the product save action enforce this limit themselves.
 */
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

/** Image formats the signed upload allowlist accepts. */
export const ALLOWED_IMAGE_FORMATS = ['jpg', 'jpeg', 'png', 'webp'] as const;

/**
 * The only floor for a cart line. A cart quantity is capped solely by the variant's live stock;
 * there is deliberately no independent per-line ceiling.
 */
export const MIN_CART_QUANTITY = 1;

/** Carriers a seller may name when marking a shop order shipped. */
export const CARRIERS = ['USPS', 'UPS', 'FedEx', 'DHL'] as const;

/** One of the carriers a shop order's tracking number may be shipped with. */
export type CarrierValue = (typeof CARRIERS)[number];

/** Name of the cookie holding a guest cart's session id; the single source for this string. */
export const CART_COOKIE_NAME = 'hm_cart';
