import { z } from 'zod';

import { SHIPPING_SPEEDS } from '@/lib/constants';
import { priceCentsSchema, uploadedAssetSchema } from '@/lib/validations/product';

/**
 * Storefront and shipping-rate input contracts shared by the seller onboarding
 * and settings forms and the server actions that parse them, so the client and
 * the action agree on one shape (validation at the boundary, once).
 *
 * A pure leaf module: it reads no environment, performs no I/O and imports
 * nothing beyond zod, the shared constants and the two contracts it reuses from
 * the product module, so a `'use client'` form can import it without pulling
 * server code into the bundle. No money is computed here - the only conversion
 * is the decimal-price-to-cents boundary delegated to `priceCentsSchema`.
 *
 * Every object schema is strict: an unknown key is rejected with its name
 * reported rather than silently stripped, which also keeps card-shaped keys such
 * as `cardNumber` out of the shop boundary. No `shopId` field exists on either
 * shop schema, because ownership comes from the session and is never read from
 * the request.
 */

/**
 * Trims an optional text field and treats an empty string as absent, so the shop
 * service stores `null` instead of a blank optional value.
 */
const optionalTrimmedText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v === undefined || v === '' ? undefined : v));

/**
 * Storefront slug: lowercase letters, numbers and single hyphens, 3-60
 * characters. `.toLowerCase()` runs as a check ahead of the pattern, so
 * `'My-Shop'` canonicalises to `'my-shop'` instead of failing; a space or a
 * double hyphen still fails. Exported because the search filter reuses it for
 * the category slug.
 */
export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and single hyphens')
  .min(3)
  .max(60);

/**
 * Fields of a storefront, shared by the onboarding create and the settings
 * update forms: identity, about text, location and the two branding assets.
 */
const shopFields = {
  name: z.string().trim().min(2).max(80),
  slug: slugSchema,
  about: optionalTrimmedText(2000),
  locationCity: z.string().trim().min(1).max(100),
  locationRegion: z.string().trim().min(1).max(100),
  locationCountry: z.string().trim().min(1).max(56),
  banner: uploadedAssetSchema.optional(),
  logo: uploadedAssetSchema.optional(),
};

/**
 * Input contract for `createShopAction`: a new shop owned by the signed-in
 * caller. The owner is taken from the session by `createShop`, so a `shopId` or
 * any owner field is an unrecognized key and therefore a field error.
 */
export const createShopSchema = z.object(shopFields).strict();

/** Validated input of `createShopAction`. */
export type CreateShopInput = z.infer<typeof createShopSchema>;

/**
 * Input contract for `updateShopSettingsAction`: the same fields and bounds as
 * creation. `requireShopOwnership` resolves the shop from the session, so no
 * shop id, Stripe account id or capability flag is accepted from the client.
 */
export const updateShopSettingsSchema = z.object(shopFields).strict();

/** Validated input of `updateShopSettingsAction`. */
export type UpdateShopSettingsInput = z.infer<typeof updateShopSettingsSchema>;

/**
 * Input contract for `upsertShippingRateAction`; an `id` means update and its
 * absence means create. `priceCents` is the shared product price field, so a
 * rate is never below $1.00, and `minDays`/`maxDays` are coerced because the
 * form submits them as text. A window whose maximum precedes its minimum is
 * reported on `maxDays`, the field the seller corrects.
 */
export const shippingRateSchema = z
  .object({
    id: z.string().min(1).optional(),
    name: z.string().trim().min(2).max(60),
    speed: z.enum(SHIPPING_SPEEDS),
    priceCents: priceCentsSchema,
    minDays: z.coerce.number().int().min(0).max(365),
    maxDays: z.coerce.number().int().min(0).max(365),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.minDays > value.maxDays) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['maxDays'],
        message: 'Maximum days must be at least the minimum days',
      });
    }
  });

/** Validated input of `upsertShippingRateAction`. */
export type ShippingRateInput = z.infer<typeof shippingRateSchema>;

/** Input contract for `archiveShippingRateAction`: the id of the rate to retire. */
export const archiveShippingRateSchema = z
  .object({
    id: z.string().min(1),
  })
  .strict();

/** Validated input of `archiveShippingRateAction`. */
export type ArchiveShippingRateInput = z.infer<typeof archiveShippingRateSchema>;
