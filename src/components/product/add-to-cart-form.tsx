'use client';

// The add-to-cart form — the buy panel's client leaf on `/products/[slug]`. It owns the variant
// selection, the quantity field, the submit handler that checks both against `addToCartSchema`
// before the action is called, and the result it renders: a refusal beside the quantity input, a
// sentence for the whole form, or the confirmation that the line was added.
//
// `addToCartAction` arrives as a prop rather than an import: it is declared with an inline
// `'use server'` directive in `src/server/cart/actions.ts`, and Next.js refuses to compile an
// inline Server Action into a Client Component's module graph. The `/products/[slug]` Server
// Component imports the action and passes it down. Card data has no place here: payment details
// exist only in the Stripe Payment Element on `/checkout`.

import { useState, useTransition } from 'react';
import type { FormEvent, ReactElement } from 'react';
import { useRouter } from 'next/navigation';

import { VariantSelector } from '@/components/product/variant-selector';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { MIN_CART_QUANTITY } from '@/lib/constants';
import { addToCartSchema } from '@/lib/validations/cart';
import type { AddToCartInput } from '@/lib/validations/cart';
import type { CartActionState } from '@/server/cart/actions';

/**
 * An add-to-cart action: the validated input in, the updated cart or a field refusal out.
 * `addToCartAction` in `@/server/cart/actions` satisfies it.
 */
export type AddToCartAction = (input: AddToCartInput) => Promise<CartActionState>;

/** One variant as the form renders it: its identity, its label, its live price and its live stock. */
export type AddToCartVariant = {
  id: string;
  label: string;
  priceCents: number;
  stock: number;
};

/**
 * Props of {@link AddToCartForm}: the product's variants, the variant to start on and the cart
 * Server Action, handed down by the `/products/[slug]` Server Component because Next.js will not
 * compile an inline `'use server'` action into a Client Component's module graph.
 */
export type AddToCartFormProps = {
  variants: AddToCartVariant[];
  /** The variant the form starts on — the page's first in-stock variant when there is one. */
  defaultVariantId?: string;
  addToCartAction: AddToCartAction;
  className?: string;
};

/**
 * Copy for a failure the form can attribute to neither a field nor a message from the action — a
 * rejected request, a connection drop, a refusal with nothing to say. Never a stack trace and
 * never the server's internal error text.
 */
const FORM_ERROR_MESSAGE = 'Something went wrong. Please try again.';

/** Confirmation shown once the action reports the line was added. */
const ADDED_MESSAGE = 'Added to cart.';

/**
 * Add-to-cart form: choose a variant, choose a quantity and add the line to the cart through the
 * `addToCartAction` it is given.
 *
 * The quantity is uncontrolled, so a refusal re-renders the message without clearing what the
 * buyer typed. `isSubmitting` carries the button's busy state across the awaited action because
 * React 18's `isPending` only covers the synchronous part of a transition; `isPending` still
 * covers the transition itself.
 *
 * The selection is read back through the `variants` prop on every render, so a client-side move to
 * another product — which keeps this component mounted under the same route segment — falls back
 * to that product's default variant instead of submitting a stale id.
 */
export function AddToCartForm({
  variants,
  defaultVariantId,
  addToCartAction,
  className,
}: AddToCartFormProps): ReactElement {
  const router = useRouter();
  const [selectedVariantId, setSelectedVariantId] = useState<string>(
    defaultVariantId ?? variants[0]?.id ?? '',
  );
  const [quantityError, setQuantityError] = useState<string | undefined>(undefined);
  const [formError, setFormError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isPending, startTransition] = useTransition();

  const selectedVariant =
    variants.find((variant) => variant.id === selectedVariantId) ??
    variants.find((variant) => variant.id === defaultVariantId) ??
    variants[0];
  const activeVariantId = selectedVariant?.id ?? '';
  const isSoldOut = selectedVariant === undefined || selectedVariant.stock === 0;

  function handleVariantChange(variantId: string): void {
    setSelectedVariantId(variantId);
    // A refusal belonged to the previous selection, so it is cleared when the selection changes.
    setQuantityError(undefined);
    setFormError(null);
    setSuccessMessage(null);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    // The Button is disabled while loading, but Enter can still post the form a second time.
    if (isSubmitting) {
      return;
    }
    setFormError(null);
    setSuccessMessage(null);

    const data = new FormData(event.currentTarget);
    const rawQuantity = data.get('quantity');

    const parsed = addToCartSchema.safeParse({
      variantId: activeVariantId,
      quantity: typeof rawQuantity === 'string' ? rawQuantity : '',
    });

    if (!parsed.success) {
      // A shape failure is answered in the browser: the action is never called on a payload it
      // would only reject again.
      const { fieldErrors } = parsed.error.flatten();
      setQuantityError(fieldErrors.quantity?.[0]);
      setFormError(fieldErrors.variantId?.[0] ?? null);
      return;
    }

    setQuantityError(undefined);
    setIsSubmitting(true);

    // React 18 types the callback as returning nothing, so the request runs inside a synchronous
    // callback rather than as the callback itself.
    startTransition(() => {
      void (async () => {
        try {
          // Exactly the two keys the strict schema consumes: an extra key — a price, a card
          // detail — is a schema error, not a silently dropped field.
          const result = await addToCartAction({
            variantId: parsed.data.variantId,
            quantity: parsed.data.quantity,
          });

          if (!result.ok) {
            const quantityMessage = result.fieldErrors?.quantity?.[0];
            const formMessage = result.fieldErrors?.variantId?.[0];
            setQuantityError(quantityMessage);
            // The action's own sentence wins; otherwise a refusal with no field to sit beside
            // falls back to generic copy rather than showing nothing.
            setFormError(
              result.message ??
                formMessage ??
                (quantityMessage === undefined ? FORM_ERROR_MESSAGE : null),
            );
            return;
          }

          setSuccessMessage(ADDED_MESSAGE);
          // The header's cart count is server-rendered by the root layout, so the current route
          // is re-rendered to pick up the cart the action just changed.
          router.refresh();
        } catch {
          // Anything the action throws arrives here; the buyer gets generic copy rather than a
          // cause only the server can know.
          setQuantityError(undefined);
          setFormError(FORM_ERROR_MESSAGE);
        } finally {
          setIsSubmitting(false);
        }
      })();
    });
  }

  return (
    <form onSubmit={handleSubmit} noValidate className={cn('flex flex-col gap-4', className)}>
      {formError ? (
        <Alert tone="danger" title="Could not add to cart">
          {formError}
        </Alert>
      ) : null}
      {successMessage ? <Alert tone="success">{successMessage}</Alert> : null}
      <VariantSelector
        variants={variants}
        value={activeVariantId}
        onChange={handleVariantChange}
        name="variantId"
        label="Variant"
      />
      <Input
        id="add-to-cart-quantity"
        name="quantity"
        type="number"
        inputMode="numeric"
        min={MIN_CART_QUANTITY}
        max={selectedVariant?.stock}
        step={1}
        defaultValue={MIN_CART_QUANTITY}
        label="Quantity"
        error={quantityError}
        className="w-24"
      />
      <Button type="submit" isLoading={isPending || isSubmitting} disabled={isSoldOut}>
        {isSoldOut ? 'Sold out' : 'Add to cart'}
      </Button>
    </form>
  );
}
