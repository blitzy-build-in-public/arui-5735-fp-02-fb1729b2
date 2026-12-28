import { z } from 'zod';

import { CARRIERS } from '@/lib/constants';

/**
 * Checkout, fulfilment and dispute input contracts shared by the client forms and the server
 * actions that parse them, so the form and the action agree on one shape (validation at the
 * boundary, once). Client-safe: pure schema declarations with no I/O and no server import.
 *
 * Every object schema is strict: an unknown key is a field error rather than a silently stripped
 * one, which keeps card-shaped keys (`cardNumber`, `cvc`, `expMonth`, …) and `stripe*` /
 * `paymentMethod*` keys out of every boundary in this module. Card details are collected by the
 * Stripe Payment Element inside Stripe's own iframe and never reach this application, so no field
 * here carries payment data and the amounts are read server-side from the cart and priced by
 * `src/server/pricing`.
 */

/**
 * Trims an optional text field and resolves an empty string to absent, so the checkout service
 * writes `null` for `shipToLine2` instead of a blank line in the address snapshot.
 */
const optionalTrimmedText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => (value === undefined || value === '' ? undefined : value));

/**
 * Optional contact phone. The empty-string transform runs before the regex pipe, so a blank
 * field resolves to absent instead of failing the phone pattern.
 */
const shipToPhoneSchema = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value === undefined || value === '' ? undefined : value))
  .pipe(z.string().regex(/^[+0-9()\-.\s]{7,20}$/, 'Enter a valid phone number').optional());

/**
 * Client-generated idempotency key of one checkout submit attempt. `Order.checkoutKey` is unique
 * and the PaymentIntent idempotency key is `checkout_<checkoutKey>`, so a double-fired submit
 * inside one attempt replays the same order and the same intent rather than charging twice.
 */
export const checkoutKeySchema = z.string().uuid();

/**
 * One chosen shipping rate per shop in the cart: key = shop id, value = the single shipping rate
 * id that shop's items ship with. The refine carries no explicit path, because as a field of
 * `checkoutSchema` the field key already supplies `['shippingRateByShop']`.
 */
export const shippingRateByShop = z
  .record(z.string().min(1), z.string().min(1))
  .refine((record) => Object.keys(record).length > 0, 'Choose a shipping rate for at least one shop');

/**
 * Input contract for `createCheckoutAction`. The address field names mirror the `ShopOrder`
 * snapshot columns so the checkout service copies them 1:1, and there is deliberately no cart
 * line, price, currency or payment field: lines and amounts are read server-side.
 */
export const checkoutSchema = z
  .object({
    checkoutKey: checkoutKeySchema,
    shipToName: z.string().trim().min(2, 'Enter the recipient name').max(120),
    shipToLine1: z.string().trim().min(3, 'Enter the street address').max(200),
    shipToLine2: optionalTrimmedText(200),
    shipToCity: z.string().trim().min(2, 'Enter the city').max(100),
    shipToRegion: z.string().trim().min(2, 'Enter the state or region').max(100),
    shipToPostalCode: z.string().trim().min(2, 'Enter the postal code').max(20),
    shipToCountry: z.string().trim().min(2, 'Enter the country').max(56),
    shipToPhone: shipToPhoneSchema,
    shippingRateByShop,
  })
  .strict();

/** Validated input of `createCheckoutAction`. */
export type CheckoutInput = z.infer<typeof checkoutSchema>;

/**
 * Input contract for `confirmPaymentResultAction`: the success page's server-side PaymentIntent
 * verification, which re-reads the intent from Stripe and derives the outcome from its status.
 */
export const confirmPaymentSchema = z
  .object({
    orderId: z.string().min(1),
  })
  .strict();

/** Validated input of `confirmPaymentResultAction`. */
export type ConfirmPaymentInput = z.infer<typeof confirmPaymentSchema>;

/** Input contract for `retryTransferAction`, the retry of a seller transfer that Stripe refused. */
export const shopOrderIdSchema = z
  .object({
    shopOrderId: z.string().min(1),
  })
  .strict();

/** Validated input of `retryTransferAction`. */
export type ShopOrderIdInput = z.infer<typeof shopOrderIdSchema>;

/**
 * Input contract for `shipShopOrderAction`. The shipment itself is recorded even when the seller
 * transfer call fails, so the carrier and tracking number are the only fields the action needs.
 */
export const shipShopOrderSchema = z
  .object({
    shopOrderId: z.string().min(1),
    carrier: z.enum(CARRIERS),
    trackingNumber: z.string().trim().min(4, 'Enter the tracking number').max(64),
  })
  .strict();

/** Validated input of `shipShopOrderAction`. */
export type ShipShopOrderInput = z.infer<typeof shipShopOrderSchema>;

/**
 * Input contract for `deliverShopOrderAction`. A distinct export from `shopOrderIdSchema` so the
 * delivery action's contract can diverge without touching the transfer retry's.
 */
export const deliverShopOrderSchema = z
  .object({
    shopOrderId: z.string().min(1),
  })
  .strict();

/** Validated input of `deliverShopOrderAction`. */
export type DeliverShopOrderInput = z.infer<typeof deliverShopOrderSchema>;

/**
 * Input contract for `openDisputeAction`. Buyer eligibility — the buyer of a paid shop order, with
 * no other open dispute on it — is the dispute service's rule, not a property of this shape.
 */
export const openDisputeSchema = z
  .object({
    shopOrderId: z.string().min(1),
    reason: z.string().trim().min(10, 'Describe the problem in at least 10 characters').max(1000),
  })
  .strict();

/** Validated input of `openDisputeAction`. */
export type OpenDisputeInput = z.infer<typeof openDisputeSchema>;
