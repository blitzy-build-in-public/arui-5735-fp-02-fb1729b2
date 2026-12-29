import { DomainError, StockConflictError } from '@/lib/errors';
import {
  addToCartSchema,
  removeCartItemSchema,
  setCartItemQuantitySchema,
  type AddToCartInput,
  type RemoveCartItemInput,
  type SetCartItemQuantityInput,
} from '@/lib/validations/cart';
import type { CartView } from '@/server/cart/queries';
import { addItem, removeItem, setQuantity } from '@/server/cart/service';

/**
 * The cart's mutation surface: the three Server Actions the cart controls call.
 *
 * Each action parses its input with the schema the form shares, resolves the caller through the
 * cart service — a signed-in buyer's cart or a guest cookie's cart, never a role or suspension
 * check, because a guest may hold a cart — and returns the refreshed view. Quantities are capped
 * by the variant's live stock inside the service, which refuses an over-stock line with a message
 * naming the available count; that message comes back as the `quantity` field error.
 *
 * Every directive is inline on the function body rather than at the top of the file: the module
 * also declares the `CartActionState` type, and a file-level `'use server'` directive would publish
 * every export as a POST endpoint. Next.js refuses to compile an inline action into a Client
 * Component's module graph, so `AddToCartForm` receives each action as a prop from the Server
 * Component that renders it.
 *
 * No card-shaped field is accepted or returned: the strict schemas reject an unknown key such as a
 * card number rather than stripping it, and payment details live only in the Stripe Payment
 * Element on `/checkout`.
 */

/**
 * What every cart action returns: either the refreshed cart, or a field-keyed refusal map the
 * calling form renders beside the control that produced it. Plain JSON-serialisable data, so it
 * crosses the Server Action boundary unchanged.
 */
export type CartActionState = {
  ok: boolean;
  fieldErrors?: Record<string, string[]>;
  message?: string;
  cart?: CartView;
};

/**
 * Adds a variant to the request's cart — the signed-in buyer's, else the guest cart, minting the
 * guest cookie on the first add — and returns the refreshed cart.
 */
export async function addToCartAction(input: AddToCartInput): Promise<CartActionState> {
  'use server';

  const parsed = addToCartSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]> };
  }

  try {
    const result = await addItem(parsed.data.variantId, parsed.data.quantity);
    return { ok: true, cart: result.cart };
  } catch (error) {
    if (error instanceof StockConflictError) {
      return { ok: false, fieldErrors: { quantity: [error.message] } };
    }
    if (error instanceof DomainError) {
      return { ok: false, fieldErrors: { variantId: [error.message] } };
    }
    throw error;
  }
}

/**
 * Sets one of the request's cart lines to exactly the submitted quantity and returns the
 * refreshed cart; a quantity above the variant's live stock is refused as a `quantity` field error.
 */
export async function setCartItemQuantityAction(
  input: SetCartItemQuantityInput,
): Promise<CartActionState> {
  'use server';

  const parsed = setCartItemQuantitySchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]> };
  }

  try {
    const result = await setQuantity(parsed.data.variantId, parsed.data.quantity);
    return { ok: true, cart: result.cart };
  } catch (error) {
    if (error instanceof StockConflictError) {
      return { ok: false, fieldErrors: { quantity: [error.message] } };
    }
    if (error instanceof DomainError) {
      return { ok: false, fieldErrors: { variantId: [error.message] } };
    }
    throw error;
  }
}

/**
 * Removes one line from the request's cart and returns the refreshed cart. Idempotent: a line that
 * is already gone is not an error, so a double-clicked removal still succeeds.
 */
export async function removeCartItemAction(input: RemoveCartItemInput): Promise<CartActionState> {
  'use server';

  const parsed = removeCartItemSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]> };
  }

  try {
    const result = await removeItem(parsed.data.variantId);
    return { ok: true, cart: result.cart };
  } catch (error) {
    if (error instanceof StockConflictError) {
      return { ok: false, fieldErrors: { quantity: [error.message] } };
    }
    if (error instanceof DomainError) {
      return { ok: false, fieldErrors: { variantId: [error.message] } };
    }
    throw error;
  }
}
