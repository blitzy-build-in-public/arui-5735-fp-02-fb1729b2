'use client';

// The wishlist control — the product detail page's client leaf for the viewer's own saved state.
// It renders a toggle button labelled by whether the product is saved and calls the wishlist
// action it is given, rendering the action's refusal when the product is no longer available.
//
// `toggleWishlistAction` arrives as a prop rather than an import: it is declared with an inline
// `'use server'` directive beside the plain `toggleWishlist` service in
// `src/server/wishlist/actions.ts`, and Next.js refuses to compile an inline Server Action into a
// Client Component's module graph. The `/products/[slug]` Server Component imports the action and
// passes it down.

import { useState, useTransition } from 'react';
import type { MouseEvent, ReactElement } from 'react';
import { Heart } from 'lucide-react';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import type { ProductIdInput } from '@/lib/validations/product';
import type { ToggleWishlistState } from '@/server/wishlist/actions';

/**
 * A wishlist toggle action: the validated product id in, the new saved state or a field refusal
 * out. `toggleWishlistAction` in `@/server/wishlist/actions` satisfies it.
 */
export type ToggleWishlistAction = (input: ProductIdInput) => Promise<ToggleWishlistState>;

/**
 * Props of {@link WishlistToggle}: which product to toggle, the viewer's saved state as the page
 * read it, whether the viewer is signed in and the wishlist Server Action, handed down by the
 * `/products/[slug]` Server Component because Next.js will not compile an inline `'use server'`
 * action into a Client Component's module graph.
 */
export type WishlistToggleProps = {
  productId: string;
  /** Whether the signed-in viewer has already saved this product; `false` for a guest. */
  initialSaved: boolean;
  /** Whether a signed-in viewer is rendering the page; a guest's click is redirected to sign in. */
  isAuthenticated: boolean;
  toggleWishlistAction: ToggleWishlistAction;
  className?: string;
};

/**
 * Copy for a failure the control can attribute to neither the action's own sentence nor a field
 * message — a rejected request, a connection drop. Never a stack trace and never server internals.
 */
const TOGGLE_ERROR_MESSAGE = 'Something went wrong. Please try again.';

/**
 * Renders the save/unsave toggle for one product.
 *
 * The button is a toggle in the accessibility tree (`aria-pressed`) only for a signed-in viewer,
 * because a guest has no saved state to press; its label still says `Sign in to save`, and the
 * action's own `requireUser()` guard performs the redirect to `/login` when it is clicked. A
 * refusal the action returns — a product that is no longer available — renders inline through the
 * shared `Alert`, the only feedback surface this application has.
 */
export function WishlistToggle({
  productId,
  initialSaved,
  isAuthenticated,
  toggleWishlistAction,
  className,
}: WishlistToggleProps): ReactElement {
  const [saved, setSaved] = useState(initialSaved);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isPending, startTransition] = useTransition();

  const label = !isAuthenticated ? 'Sign in to save' : saved ? 'Saved' : 'Save to wishlist';

  function handleClick(event: MouseEvent<HTMLButtonElement>): void {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }
    setErrorMessage(null);
    setIsSubmitting(true);

    // React 18 types the callback as returning nothing, so the request runs inside a synchronous
    // callback rather than as the callback itself.
    startTransition(() => {
      void (async () => {
        try {
          // Exactly the one key the strict schema consumes.
          const result = await toggleWishlistAction({ productId });

          if (result.saved !== undefined) {
            setSaved(result.saved);
            return;
          }

          setErrorMessage(result.fieldErrors?.productId?.[0] ?? TOGGLE_ERROR_MESSAGE);
        } catch {
          // An unauthenticated click never reaches here: the action redirects to `/login` by
          // throwing, which Next.js turns into navigation. Anything else is reported generically.
          setErrorMessage(TOGGLE_ERROR_MESSAGE);
        } finally {
          setIsSubmitting(false);
        }
      })();
    });
  }

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <Button
        type="button"
        variant="secondary"
        onClick={handleClick}
        isLoading={isPending || isSubmitting}
        aria-pressed={isAuthenticated ? saved : undefined}
        className="self-start"
      >
        <Heart
          className="h-4 w-4"
          aria-hidden="true"
          fill={saved ? 'currentColor' : 'none'}
        />
        {label}
      </Button>
      {errorMessage ? <Alert tone="danger">{errorMessage}</Alert> : null}
    </div>
  );
}
