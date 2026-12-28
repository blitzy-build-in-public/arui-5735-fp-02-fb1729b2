import { z } from 'zod';

import { MIN_CART_QUANTITY } from '@/lib/constants';

/**
 * Quantity field shared by the cart mutations: form data delivers it as a string, so it is
 * coerced to a number before the integer and floor checks apply.
 *
 * There is deliberately no upper bound. A variant's live stock is the only cap on a cart line,
 * and the refusal naming the available count is raised by `src/server/cart/service.ts`, which
 * reads that stock in the same request. A ceiling here would reject a quantity that a
 * well-stocked variant can legitimately fulfil.
 */
const cartQuantityField = z.coerce
  .number()
  .int('Enter a whole number')
  .min(MIN_CART_QUANTITY, `Enter at least ${MIN_CART_QUANTITY}`);

/**
 * Input contract for `addToCartAction`. `.strict()` rejects unknown keys, so a card-shaped
 * field is an error rather than silently stripped; an omitted quantity defaults to one.
 */
export const addToCartSchema = z
  .object({
    variantId: z.string().min(1),
    quantity: cartQuantityField.default(1),
  })
  .strict();

/** Validated input of `addToCartAction`. */
export type AddToCartInput = z.infer<typeof addToCartSchema>;

/**
 * Input contract for `setCartItemQuantityAction`. The quantity control always sends a value,
 * so the field is required here rather than defaulted. `.strict()` rejects unknown keys.
 */
export const setCartItemQuantitySchema = z
  .object({
    variantId: z.string().min(1),
    quantity: cartQuantityField,
  })
  .strict();

/** Validated input of `setCartItemQuantityAction`. */
export type SetCartItemQuantityInput = z.infer<typeof setCartItemQuantitySchema>;

/**
 * Input contract for `removeCartItemAction`. `.strict()` rejects unknown keys.
 */
export const removeCartItemSchema = z
  .object({
    variantId: z.string().min(1),
  })
  .strict();

/** Validated input of `removeCartItemAction`. */
export type RemoveCartItemInput = z.infer<typeof removeCartItemSchema>;
