import { Prisma, ProductStatus } from '@prisma/client';
import { getServerSession } from 'next-auth';

import { readGuestCartId } from '@/lib/cart-cookie';
import { prisma } from '@/lib/prisma';
import { authOptions } from '@/server/auth/auth-options';
import { listVariantsByIds, type VariantWithProduct } from '@/server/products/queries';

/**
 * The cart's read model: the only module that reads `Cart` and `CartItem`, and the shape every
 * cart surface renders.
 *
 * A cart row stores no price, no stock and no name — `CartItem` carries a variant id and a
 * quantity, nothing else. Every amount and availability flag in the view is therefore read live
 * from the catalogue through the products domain, so a price change, a stock drop or an archived
 * listing shows up on the very next render of every open cart. The totals returned here are for
 * display only: `src/server/orders/checkout.ts` fetches the same cart and recomputes the money
 * through `src/server/pricing/calculate.ts` before it creates a PaymentIntent.
 *
 * Nothing in this file writes. It never creates a cart, never sets a cookie, never clears a line
 * and never touches `PlatformSetting`; those belong to `src/server/cart/service.ts` and
 * `src/server/cart/actions.ts`.
 *
 * `@/server/auth/session` is deliberately not imported: that module may call
 * `mergeGuestCartIntoUser`, which depends on this one, so reading the session directly from
 * `authOptions` keeps the cart module acyclic. The cart needs no role or suspension check — a
 * guest may hold a cart, and authorization happens at checkout through `requireUser()`.
 */

// ---------------------------------------------------------------------------
// Select constants and row types
// ---------------------------------------------------------------------------

/**
 * The only columns a cart read needs: the row id and every line in insertion order. The cart's
 * owner columns are absent on purpose — the owner is the `where` filter and is never echoed back.
 */
const CART_ITEMS_SELECT = {
  id: true,
  items: {
    select: { variantId: true, quantity: true },
    orderBy: { createdAt: 'asc' },
  },
} satisfies Prisma.CartSelect;

/** One cart row as `CART_ITEMS_SELECT` returns it. */
type CartRow = Prisma.CartGetPayload<{ select: typeof CART_ITEMS_SELECT }>;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** Where a cart lives: one unique cart per signed-in user, one per guest cookie id. */
export type CartActor =
  | { kind: 'user'; userId: string }
  | { kind: 'guest'; guestCartId: string };

/** One cart line with LIVE price and stock. Totals are display-only and never used for charging. */
export type CartLine = {
  variantId: string;
  productId: string;
  productSlug: string;
  /** Live `Product.status`. A non-`ACTIVE` line is still returned, flagged unavailable. */
  productStatus: ProductStatus;
  /** Live `Product.title`. */
  title: string;
  /** Live `ProductVariant.label`. */
  variantLabel: string;
  /** The product's primary photo (lowest `position`), or `null` when it has none. */
  imageUrl: string | null;
  /** Live `ProductVariant.priceCents` — never a value the cart stored. */
  unitPriceCents: number;
  quantity: number;
  /** Live `ProductVariant.stock`. */
  stock: number;
  /** DISPLAY ONLY: `unitPriceCents * quantity`, an exact integer count of cents. */
  lineTotalCents: number;
  /** Whether the line can be bought as it stands: the product is `ACTIVE` and stock covers the quantity. */
  isAvailable: boolean;
};

/** One shop's lines of a cart, with the subtotal the cart page shows for that shop. */
export type CartShopGroup = {
  shopId: string;
  shopName: string;
  shopSlug: string;
  lines: CartLine[];
  /** DISPLAY ONLY: the sum of this group's `lineTotalCents`. Shipping is chosen at checkout. */
  subtotalCents: number;
};

/** A whole cart as rendered: every line grouped per shop, with display-only totals. */
export type CartView = {
  /** `null` when the caller has no cart row yet — an absent guest cart or a cleared cookie. */
  cartId: string | null;
  shops: CartShopGroup[];
  /** The sum of the quantities of the lines returned. */
  itemCount: number;
  /** DISPLAY ONLY: the sum of every `lineTotalCents`. Checkout recomputes the charge. */
  subtotalCents: number;
};

/**
 * The view for a caller with no `Cart` row to read: an unknown or expired guest cookie, a user
 * who has never added an item, or a visitor with neither a session nor a cookie. `cartId` is
 * `null` because there is no row. An existing row is never this value — a row with no lines, or
 * one whose every line has stopped resolving, comes back from `getCartByOwner` as a fresh view
 * carrying that row's own `cartId`. Shared, not rebuilt per call, so treat it as read-only.
 */
export const EMPTY_CART: CartView = {
  cartId: null,
  shops: [],
  itemCount: 0,
  subtotalCents: 0,
};

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

/**
 * Shapes a cart row and the live variant rows behind it into the view.
 *
 * Lines are grouped per shop through a `Map` keyed by `shopId` and keep the `CartItem.createdAt`
 * order the query returned, so the cart renders identically on every request. Groups are ordered
 * by shop name, with the shop id as a tie-break because two shops may share a name.
 *
 * A line whose variant no longer resolves is omitted from the view rather than reported: the
 * variant is gone, so there is nothing to show, nothing to charge and no error to raise — and
 * nothing is cleaned up here because this module never writes. `CartItem` cascades with its
 * variant, so the miss only arises in the narrow window where a variant is deleted between the
 * two reads.
 *
 * Out-of-stock and de-listed lines are NOT omitted: they come back with `isAvailable: false` so
 * the cart page can warn and checkout can refuse, which is the only place the buyer can act.
 */
function buildCartView(cart: CartRow, variants: readonly VariantWithProduct[]): CartView {
  const liveByVariantId = new Map(variants.map((variant) => [variant.variantId, variant]));
  const groupsByShopId = new Map<string, CartShopGroup>();

  let itemCount = 0;
  let subtotalCents = 0;

  for (const item of cart.items) {
    const live = liveByVariantId.get(item.variantId);
    if (live === undefined) {
      continue;
    }

    const lineTotalCents = live.priceCents * item.quantity;
    const line: CartLine = {
      variantId: live.variantId,
      productId: live.productId,
      productSlug: live.productSlug,
      productStatus: live.productStatus,
      title: live.productTitle,
      variantLabel: live.label,
      imageUrl: live.imageUrl,
      unitPriceCents: live.priceCents,
      quantity: item.quantity,
      stock: live.stock,
      lineTotalCents,
      isAvailable: live.productStatus === ProductStatus.ACTIVE && live.stock >= item.quantity,
    };

    const group = groupsByShopId.get(live.shopId);
    if (group === undefined) {
      groupsByShopId.set(live.shopId, {
        shopId: live.shopId,
        shopName: live.shopName,
        shopSlug: live.shopSlug,
        lines: [line],
        subtotalCents: lineTotalCents,
      });
    } else {
      group.lines.push(line);
      group.subtotalCents += lineTotalCents;
    }

    itemCount += item.quantity;
    subtotalCents += lineTotalCents;
  }

  const shops = [...groupsByShopId.values()].sort(
    (a, b) => a.shopName.localeCompare(b.shopName) || a.shopId.localeCompare(b.shopId),
  );

  return { cartId: cart.id, shops, itemCount, subtotalCents };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/**
 * Request-scope viewer: the signed-in user id and the guest cookie id, without writing anything.
 *
 * A signed-in caller's cart is keyed by their user id, so the guest cookie is not read for them —
 * whatever cookie a visitor carried before signing in belongs to the cart that
 * `mergeGuestCartIntoUser` has already folded into the user's cart.
 *
 * Reading the cookie needs a request scope: `readGuestCartId` reaches `cookies()` from
 * `next/headers`, which throws outside one. That is why tests and background work use
 * `getCart(userId)` or `getCartByOwner(actor)`, and why `getCart` documents the two explicit
 * owner cases. An absent cookie is an ordinary `null`, never an error.
 */
export async function resolveViewer(): Promise<{ userId: string | null; guestCartId: string | null }> {
  const session = await getServerSession(authOptions);
  const userId = session?.user?.id ?? null;
  const guestCartId = userId === null ? readGuestCartId() : null;

  return { userId, guestCartId };
}

/**
 * Cart for an already-resolved owner; touches no session and no cookie.
 *
 * The owner is the `where` filter itself — `userId` or `sessionCartId` is unique on `Cart` — so a
 * foreign cart cannot be reached and no row is ever fetched by id and filtered afterwards. An
 * owner with no cart row (an unknown or expired guest cookie, or a user who has never added an
 * item) resolves to {@link EMPTY_CART}: nothing is created and nothing throws.
 */
export async function getCartByOwner(actor: CartActor): Promise<CartView> {
  const cart = await prisma.cart.findUnique({
    where:
      actor.kind === 'user' ? { userId: actor.userId } : { sessionCartId: actor.guestCartId },
    select: CART_ITEMS_SELECT,
  });

  if (cart === null) {
    return EMPTY_CART;
  }

  if (cart.items.length === 0) {
    return { cartId: cart.id, shops: [], itemCount: 0, subtotalCents: 0 };
  }

  const liveVariants = await listVariantsByIds(cart.items.map((item) => item.variantId));
  return buildCartView(cart, liveVariants);
}

/**
 * Cart for the current caller — the read every cart surface uses.
 *
 * `userId` selects one of three behaviours, so a page, a checkout and a test each state their
 * scope explicitly:
 * - a string: that user's cart, reading neither the session nor the guest cookie;
 * - `null`: the guest cart named by the request cookie only, so a signed-in buyer's cart is never
 *   mixed in — `null` with no cookie resolves to {@link EMPTY_CART};
 * - `undefined`: the request's own viewer through {@link resolveViewer}, where the signed-in user
 *   wins over the guest cookie.
 */
export async function getCart(userId?: string | null): Promise<CartView> {
  if (typeof userId === 'string') {
    return getCartByOwner({ kind: 'user', userId });
  }

  if (userId === null) {
    const guestCartId = readGuestCartId();
    return guestCartId === null ? EMPTY_CART : getCartByOwner({ kind: 'guest', guestCartId });
  }

  const viewer = await resolveViewer();
  if (viewer.userId !== null) {
    return getCartByOwner({ kind: 'user', userId: viewer.userId });
  }

  if (viewer.guestCartId !== null) {
    return getCartByOwner({ kind: 'guest', guestCartId: viewer.guestCartId });
  }

  return EMPTY_CART;
}
