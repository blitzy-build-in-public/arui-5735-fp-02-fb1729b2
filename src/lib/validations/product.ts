import { z } from 'zod';

import {
  ALLOWED_IMAGE_FORMATS,
  MAX_PRODUCT_IMAGES,
  MAX_PRODUCT_OPTION_NAMES,
  MAX_PRODUCT_VARIANTS,
  MAX_UPLOAD_BYTES,
} from '@/lib/constants';
import { parsePriceToCents } from '@/lib/money';

/**
 * Product input contracts shared by the seller product form and the server
 * actions that parse them, so the client and the action agree on one shape
 * (validation at the boundary, once).
 *
 * A pure leaf module: it reads no environment, performs no I/O and imports
 * nothing beyond zod and the two leaf helpers it delegates to, so a
 * `'use client'` form can import it without pulling server code into the
 * bundle. Money is never computed here - the only conversion is the
 * decimal-price-to-cents boundary delegated to `parsePriceToCents`.
 *
 * Every object schema is strict: an unknown key is rejected with its name
 * reported rather than silently stripped, which also keeps card-shaped keys
 * such as `cardNumber` out of the product boundary.
 */

/**
 * Ceiling of a PostgreSQL `int4` column, the type every Prisma `Int` field is.
 * `Number.isInteger(1e20)` is true, so a numeric bound that stops at a floor
 * admits a value the database refuses, turning a field error into a Prisma
 * out-of-range failure.
 */
const INT4_MAX = 2147483647;

/**
 * Trims an optional text field and treats an empty string as absent, so the
 * product service stores `null` instead of a blank optional value.
 */
const optionalTrimmedText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v === undefined || v === '' ? undefined : v));

/**
 * Price field shared by the product price, the variant price and the shipping
 * rate price: accepts an already-integer cent count or a decimal dollar string
 * such as `"12.50"` and resolves to an integer of at least 100 cents and at
 * most the `int4` ceiling a `priceCents` column can hold.
 */
export const priceCentsSchema = z
  .union([z.number().int(), z.string().trim().min(1)])
  .transform((value, ctx) => {
    if (typeof value === 'number') return value;
    try {
      return parsePriceToCents(value);
    } catch {
      // The received value is never echoed into the message: a rejection may be
      // surfaced to the form, and the echoed input could be anything.
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter a price such as 12.50' });
      return z.NEVER;
    }
  })
  .pipe(
    z.number().int().min(100, 'Price must be at least $1.00').max(INT4_MAX, 'Price is too large'),
  );

/** Accepted form/action input for a price: a decimal dollar string or integer cents. */
export type PriceCentsInput = z.input<typeof priceCentsSchema>;

// The two URL shapes the platform itself produces for a stored asset: a
// Cloudinary delivery URL under `res.cloudinary.com` (what `buildImageUrl`
// returns, with or without a transformation segment) and a seeded local SVG
// placeholder. Both patterns are anchored, so a look-alike host such as
// `res.cloudinary.com.evil.example` or any other origin is refused before the
// URL can be persisted and fetched by every buyer's browser. The account
// segment is shape-checked rather than compared to `CLOUDINARY_CLOUD_NAME`:
// this module is a leaf a `'use client'` form imports and reads no environment.
const CLOUDINARY_DELIVERY_URL_PATTERN =
  /^https:\/\/res\.cloudinary\.com\/[A-Za-z0-9_-]+\/image\/upload\/\S+$/;
const SEEDED_ASSET_URL_PATTERN = /^\/seed\/[a-z0-9-]+\.svg$/;

const ASSET_URL_MESSAGE = 'Enter an uploaded image or a seeded placeholder image';

/**
 * One uploaded asset: the Cloudinary identifiers the signed upload hands back,
 * with `url` limited to a Cloudinary delivery URL or a seeded
 * `/seed/<name>.svg` placeholder. `bytes` and `format` are optional metadata
 * carried for the server-side re-validation the upload cap and format allowlist
 * require; neither is persisted. Reused by the shop branding schema for its
 * banner and logo assets.
 */
export const uploadedAssetSchema = z
  .object({
    publicId: z.string().min(1).max(255),
    url: z
      .string()
      .min(1)
      .max(2048)
      .refine(
        (url) => CLOUDINARY_DELIVERY_URL_PATTERN.test(url) || SEEDED_ASSET_URL_PATTERN.test(url),
        ASSET_URL_MESSAGE,
      ),
    width: z.number().int().positive().max(INT4_MAX).optional(),
    height: z.number().int().positive().max(INT4_MAX).optional(),
    // Cloudinary enforces no per-preset byte cap, so the application's 8 MB
    // ceiling is only enforceable when the reported size arrives bounded here.
    bytes: z.number().int().positive().max(MAX_UPLOAD_BYTES).optional(),
    format: z.enum(ALLOWED_IMAGE_FORMATS).optional(),
  })
  .strict();

/**
 * One stored product photo: an uploaded asset plus its ordering and alt text.
 * `saveProduct` writes `position` from the array index when a caller omits it,
 * and alt text that arrives blank is treated as absent.
 */
export const productImageSchema = uploadedAssetSchema.extend({
  position: z.number().int().min(0).max(INT4_MAX).optional(),
  altText: optionalTrimmedText(200),
});

/** Validated input of one product image. */
export type ProductImageInput = z.infer<typeof productImageSchema>;

/**
 * One purchasable variant: the seller-defined option values, its own price and
 * its own stock. `optionKey` and `label` are derived by `buildVariants` in the
 * product domain and are never submitted by the form.
 */
export const productVariantSchema = z
  .object({
    options: z.record(z.string().trim().min(1).max(40), z.string().trim().min(1).max(60)),
    priceCents: priceCentsSchema,
    // Form data submits the stock as text, so a digit string is accepted beside an
    // integer, but blank, whitespace and null are rejected before any conversion:
    // `z.coerce.number()` reads '' and null as 0 (`Number('') === 0`), which would
    // persist a sold-out variant from a cleared control instead of a field error.
    stock: z
      .union([z.number().int(), z.string().trim().regex(/^\d+$/)])
      .transform((value) => (typeof value === 'string' ? Number(value) : value))
      .pipe(z.number().int().min(0).max(INT4_MAX)),
    sku: optionalTrimmedText(64),
  })
  .strict();

/** Validated input of one product variant. */
export type ProductVariantInput = z.infer<typeof productVariantSchema>;

/**
 * Input contract for `saveProductAction`. Draft-incomplete values are allowed
 * here: an unpublished product needs no image or shipping rate, so only the
 * publish prerequisites (image, variant, active rate, charges-enabled shop) are
 * enforced by the product service at publish time.
 */
export const productFormSchema = z
  .object({
    title: z.string().trim().min(3).max(120),
    description: z.string().trim().min(20).max(5000),
    categoryId: z.string().min(1),
    priceCents: priceCentsSchema,
    optionNames: z
      .array(z.string().trim().min(1).max(40))
      .max(
        MAX_PRODUCT_OPTION_NAMES,
        `A product can declare at most ${MAX_PRODUCT_OPTION_NAMES} options.`,
      )
      .refine((names) => new Set(names).size === names.length, 'Option names must be unique'),
    variants: z
      .array(productVariantSchema)
      .min(1)
      .max(MAX_PRODUCT_VARIANTS, `A product can have at most ${MAX_PRODUCT_VARIANTS} variants.`),
    images: z.array(productImageSchema).max(MAX_PRODUCT_IMAGES),
    shippingRateIds: z.array(z.string().min(1)),
  })
  .strict()
  .superRefine((value, ctx) => {
    const declared = new Set(value.optionNames);
    for (const variant of value.variants) {
      const supplied = Object.keys(variant.options);
      const sameSet =
        supplied.length === declared.size && supplied.every((name) => declared.has(name));
      if (!sameSet) {
        // One issue is enough: a second mismatched variant would repeat the same message.
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['variants'],
          message: 'Each variant must supply exactly the option names the product declares',
        });
        return;
      }
    }
  });

/** Validated input of `saveProductAction`. */
export type ProductFormInput = z.infer<typeof productFormSchema>;

/**
 * Input contract for `setProductStatusAction`; the literals mirror the Prisma
 * `ProductStatus` enum without importing it into a client bundle.
 */
export const productStatusSchema = z
  .object({
    productId: z.string().min(1),
    status: z.enum(['DRAFT', 'ACTIVE', 'ARCHIVED']),
  })
  .strict();

/** Validated input of `setProductStatusAction`. */
export type ProductStatusInput = z.infer<typeof productStatusSchema>;

/** Input contract for `toggleWishlistAction`: the id of the product to save or unsave. */
export const productIdSchema = z
  .object({
    productId: z.string().min(1),
  })
  .strict();

/** Validated input of `toggleWishlistAction`. */
export type ProductIdInput = z.infer<typeof productIdSchema>;
