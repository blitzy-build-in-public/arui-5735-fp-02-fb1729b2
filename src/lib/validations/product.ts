import { z } from 'zod';

import { MAX_PRODUCT_IMAGES } from '@/lib/constants';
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
 * such as `"12.50"` and resolves to an integer of at least 100 cents.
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
  .pipe(z.number().int().min(100, 'Price must be at least $1.00'));

/** Accepted form/action input for a price: a decimal dollar string or integer cents. */
export type PriceCentsInput = z.input<typeof priceCentsSchema>;

/**
 * The Cloudinary identifiers the signed upload hands back; reused by the shop
 * branding schema for its banner and logo assets.
 */
export const uploadedAssetSchema = z
  .object({
    publicId: z.string().min(1).max(255),
    url: z.string().min(1).max(2048),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
  })
  .strict();

/**
 * One stored product photo: an uploaded asset plus its ordering and alt text.
 * `saveProduct` writes `position` from the array index when a caller omits it,
 * and alt text that arrives blank is treated as absent.
 */
export const productImageSchema = uploadedAssetSchema.extend({
  position: z.number().int().min(0).optional(),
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
    // Form data submits the stock as text, so the numeric string is coerced before the bounds apply.
    stock: z.coerce.number().int().min(0),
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
      .refine((names) => new Set(names).size === names.length, 'Option names must be unique'),
    variants: z.array(productVariantSchema).min(1),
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
