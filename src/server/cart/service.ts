import { Prisma, ProductStatus } from '@prisma/client';

import { clearGuestCartId, getOrCreateGuestCartId, readGuestCartId } from '@/lib/cart-cookie';
import { MIN_CART_QUANTITY } from '@/lib/constants';
import { DomainError, StockConflictError } from '@/lib/errors';
import { prisma } from '@/lib/prisma';
import {
  EMPTY_CART,
  getCartByOwner,
  resolveViewer,
  type CartActor,
  type CartView,
} from '@/server/cart/queries';
import { listVariantsByIds, type VariantWithProduct } from '@/server/products/queries';

/**
 * The cart's write side: adding, changing and removing a line, and folding a guest cart into the
 * signed-in user's cart at sign-in.
 *
 * A cart row is owned by exactly one thing — a `userId` or a guest cookie's `sessionCartId` — and
 * that owner is the `where` filter of every read and write below, so a caller can never reach a
 * cart it does not hold. Nothing about a line's price or stock is stored: each mutation reads the
 * live variant through the products domain and refuses a line that is unavailable or exceeds the
 * stock the variant carries now.
 *
 * Stock is checked here to give the buyer an immediate message, and checkout re-checks it
 * conditionally inside the paying transaction, which is what makes a cart read-then-write window
 * acceptable: the worst case is a cart line that turns out unavailable when the order is created,
 * never an oversold order.
 *
 * This module is not a Server Action and renders nothing: `src/server/cart/actions.ts` parses the
 * input, calls in here and maps the domain errors back to field messages.
 */

/** The outcome of a cart mutation: the owner it applied to and the refreshed, live-priced view. */
export type CartMutationResult = {
  /** The resolved owner, or `null` when no cart existed for the caller and none was created. */
  actor: CartActor | null;
  cart: CartView;
};

/** The outcome of a guest-cart merge: the surviving cart row id and how many guest units it kept. */
export type MergeResult = {
  /** The user's cart row id, or `null` when there was no guest cart to merge. */
  cartId: string | null;
  /** Sum of the guest quantities that survived the live-stock cap. */
  mergedItemCount: number;
};

/** The sentence an unavailable product or variant raises; the action renders it verbatim. */
const UNAVAILABLE_MESSAGE = 'This item is no longer available.';

/** The sentence a mutation of a line the caller does not hold raises; the action renders it verbatim. */
const NOT_IN_CART_MESSAGE = 'This item is not in your cart.';

/**
 * The stock refusal for a requested quantity: names the available count when there is stock left,
 * and says the item is out of stock when there is none.
 */
function stockConflictError(stock: number): StockConflictError {
  return new StockConflictError(stock === 0 ? 'This item is out of stock' : `Only ${stock} available`);
}

/**
 * The unique `where` clause naming a cart by its owner. The owner is the filter itself — `userId`
 * and `sessionCartId` are both unique on `Cart` — so a foreign cart cannot resolve.
 */
function ownerWhere(actor: CartActor): Prisma.CartWhereUniqueInput {
  return actor.kind === 'user' ? { userId: actor.userId } : { sessionCartId: actor.guestCartId };
}

/**
 * Resolves the cart owner for a mutation.
 *
 * An explicit actor is used verbatim: it is the caller's own scope (a test, a background flow) and
 * touches neither the session nor the request cookie. With no actor the request's own viewer is
 * used — a signed-in user's cart, else the guest cookie — and only `addItem` mints a fresh guest
 * cookie when the request carries none, because only an add can be the first thing a visitor does.
 * `setQuantity` and `removeItem` with neither a user nor a cookie resolve to `null` instead.
 */
async function resolveMutationActor(
  actor: CartActor | undefined,
  mintGuestCookie: boolean,
): Promise<CartActor | null> {
  if (actor !== undefined) {
    return actor;
  }

  const viewer = await resolveViewer();
  if (viewer.userId !== null) {
    return { kind: 'user', userId: viewer.userId };
  }

  if (viewer.guestCartId !== null) {
    return { kind: 'guest', guestCartId: viewer.guestCartId };
  }

  return mintGuestCookie ? { kind: 'guest', guestCartId: getOrCreateGuestCartId() } : null;
}

/**
 * Reads one variant's live price, stock and product status through the products domain and
 * refuses a variant that no longer exists or whose product is not `ACTIVE`.
 */
async function readLiveVariant(variantId: string): Promise<VariantWithProduct> {
  const [live] = await listVariantsByIds([variantId]);
  if (live === undefined || live.productStatus !== ProductStatus.ACTIVE) {
    throw new DomainError('CART_ITEM_UNAVAILABLE', UNAVAILABLE_MESSAGE);
  }
  return live;
}

/**
 * Fetches the cart row a mutation writes to, creating it for its owner if it does not exist yet.
 * Runs inside the caller's transaction, so the row it returns is the one the write lands on.
 */
async function findOrCreateCartId(tx: Prisma.TransactionClient, actor: CartActor): Promise<string> {
  const cart = await tx.cart.upsert({
    where: ownerWhere(actor),
    create: actor.kind === 'user' ? { userId: actor.userId } : { sessionCartId: actor.guestCartId },
    update: {},
    select: { id: true },
  });
  return cart.id;
}

/**
 * Adds `quantity` of a variant to the caller's cart, incrementing the line when it already exists
 * and refusing a total that exceeds the variant's live stock.
 *
 * The whole check-and-write runs inside one transaction: the live variant is read first, then the
 * cart row is created or fetched, the existing quantity is read, and the refused total throws so
 * the transaction rolls back — a concurrent add can only ever be another add from the same cart
 * owner, and the line is an upsert on the `(cartId, variantId)` compound key.
 */
export async function addItem(
  variantId: string,
  quantity: number,
  actor?: CartActor,
): Promise<CartMutationResult> {
  const resolved = await resolveMutationActor(actor, true);
  if (resolved === null) {
    // Unreachable while `addItem` mints a guest cookie, but it keeps the owner non-null below.
    return { actor: null, cart: EMPTY_CART };
  }

  const live = await readLiveVariant(variantId);

  await prisma.$transaction(async (tx): Promise<void> => {
    const cartId = await findOrCreateCartId(tx, resolved);
    const existing = await tx.cartItem.findUnique({
      where: { cartId_variantId: { cartId, variantId } },
      select: { quantity: true },
    });

    const nextQuantity = (existing?.quantity ?? 0) + quantity;
    if (nextQuantity > live.stock) {
      throw stockConflictError(live.stock);
    }

    await tx.cartItem.upsert({
      where: { cartId_variantId: { cartId, variantId } },
      create: { cartId, variantId, quantity: nextQuantity },
      update: { quantity: nextQuantity },
    });
  });

  return { actor: resolved, cart: await getCartByOwner(resolved) };
}

/**
 * Sets an existing cart line to exactly `quantity`, refusing a value above the variant's live
 * stock and a line the caller's cart does not hold.
 *
 * Membership is checked before the stock cap, so an id that was never in this cart is reported as
 * not in the cart rather than as a stock problem. With no cart at all for the caller, nothing is
 * created and the empty view comes back.
 */
export async function setQuantity(
  variantId: string,
  quantity: number,
  actor?: CartActor,
): Promise<CartMutationResult> {
  const resolved = await resolveMutationActor(actor, false);
  if (resolved === null) {
    return { actor: null, cart: EMPTY_CART };
  }

  const live = await readLiveVariant(variantId);

  await prisma.$transaction(async (tx): Promise<void> => {
    const cart = await tx.cart.findUnique({
      where: ownerWhere(resolved),
      select: { id: true },
    });
    if (cart === null) {
      throw new DomainError('CART_ITEM_NOT_FOUND', NOT_IN_CART_MESSAGE);
    }

    const existing = await tx.cartItem.findUnique({
      where: { cartId_variantId: { cartId: cart.id, variantId } },
      select: { id: true },
    });
    if (existing === null) {
      throw new DomainError('CART_ITEM_NOT_FOUND', NOT_IN_CART_MESSAGE);
    }

    if (quantity > live.stock) {
      throw stockConflictError(live.stock);
    }

    await tx.cartItem.update({
      where: { cartId_variantId: { cartId: cart.id, variantId } },
      data: { quantity },
    });
  });

  return { actor: resolved, cart: await getCartByOwner(resolved) };
}

/**
 * Removes a variant's line from the caller's cart. Idempotent: a line that is already gone, a cart
 * that does not exist and a caller with no cart at all all succeed without writing a row, because
 * the delete is a `deleteMany` and the cart is only ever addressed by its owner filter.
 *
 * A request-scoped guest whose cart is left with no lines has its guest-cart cookie cleared, which
 * is the second call site `clearGuestCartId` documents; an explicit actor never touches the cookie.
 */
export async function removeItem(
  variantId: string,
  actor?: CartActor,
): Promise<CartMutationResult> {
  const fromRequest = actor === undefined;
  const resolved = await resolveMutationActor(actor, false);
  if (resolved === null) {
    return { actor: null, cart: EMPTY_CART };
  }

  await prisma.cartItem.deleteMany({
    where: { variantId, cart: ownerWhere(resolved) },
  });

  if (fromRequest && resolved.kind === 'guest') {
    const remaining = await prisma.cartItem.count({ where: { cart: ownerWhere(resolved) } });
    if (remaining === 0) {
      clearGuestCartId();
    }
  }

  return { actor: resolved, cart: await getCartByOwner(resolved) };
}

/**
 * Folds a guest cart into the signed-in user's cart at sign-in: one transaction sums the two
 * carts' quantities per variant, caps each total at the variant's live stock, writes the merged
 * lines and removes the guest cart.
 *
 * A capped total below one unit — the variant is out of stock — has no representable line, so the
 * user's existing line for it is deleted instead of written; the guest quantity that did not
 * survive capping is left out of `mergedItemCount`, which counts only the guest units that
 * reached the merged cart.
 *
 * `guestCartId === undefined` means the request's own guest cookie: it is read here and cleared
 * only after the transaction has committed, so a failed merge leaves the guest cart reachable by
 * the cookie that names it. An explicit id (a string, or `null` for a known-absent guest cart) is
 * used as given and the request cookie is never read or cleared.
 */
export async function mergeGuestCartIntoUser(
  userId: string,
  guestCartId?: string | null,
): Promise<MergeResult> {
  const fromRequest = guestCartId === undefined;
  const guestId = fromRequest ? readGuestCartId() : guestCartId;
  if (guestId === null || guestId.length === 0) {
    return { cartId: null, mergedItemCount: 0 };
  }

  // The live rows come from the products domain, which cannot be called inside the interactive
  // transaction below: the instance pools a single connection, and a nested query on the global
  // client would wait for the one the transaction holds. The variant ids are therefore read first
  // and the transaction re-reads both carts under their owner filters before it writes, so the
  // quantities it sums are the ones the cart rows hold at write time. No guest line means there is
  // no stock to read, but the transaction still runs so an empty guest cart is retired with its
  // cookie.
  const guestLines = await prisma.cartItem.findMany({
    where: { cart: { sessionCartId: guestId } },
    select: { variantId: true },
  });

  let liveByVariantId = new Map<string, VariantWithProduct>();
  if (guestLines.length > 0) {
    const userLines = await prisma.cartItem.findMany({
      where: { cart: { userId } },
      select: { variantId: true },
    });
    const liveVariants = await listVariantsByIds([
      ...guestLines.map((line) => line.variantId),
      ...userLines.map((line) => line.variantId),
    ]);
    liveByVariantId = new Map(liveVariants.map((variant) => [variant.variantId, variant]));
  }

  const result = await prisma.$transaction(async (tx): Promise<MergeResult> => {
    const guestCart = await tx.cart.findUnique({
      where: { sessionCartId: guestId },
      select: {
        id: true,
        items: { select: { variantId: true, quantity: true } },
      },
    });
    if (guestCart === null) {
      return { cartId: null, mergedItemCount: 0 };
    }

    const userCart = await tx.cart.upsert({
      where: { userId },
      create: { userId },
      update: {},
      select: {
        id: true,
        items: { select: { variantId: true, quantity: true } },
      },
    });

    const userQuantityByVariant = new Map(
      userCart.items.map((item) => [item.variantId, item.quantity]),
    );
    let mergedItemCount = 0;

    for (const guestItem of guestCart.items) {
      const live = liveByVariantId.get(guestItem.variantId);
      const existingQuantity = userQuantityByVariant.get(guestItem.variantId) ?? 0;
      const capped =
        live === undefined || live.productStatus !== ProductStatus.ACTIVE
          ? 0
          : Math.min(existingQuantity + guestItem.quantity, live.stock);

      if (capped >= MIN_CART_QUANTITY) {
        await tx.cartItem.upsert({
          where: { cartId_variantId: { cartId: userCart.id, variantId: guestItem.variantId } },
          create: { cartId: userCart.id, variantId: guestItem.variantId, quantity: capped },
          update: { quantity: capped },
        });
        // Only the guest's share of the capped total survived: any part of the line the user
        // already held was theirs before the merge.
        mergedItemCount += Math.max(0, capped - existingQuantity);
      } else {
        await tx.cartItem.deleteMany({
          where: { cartId: userCart.id, variantId: guestItem.variantId },
        });
      }
    }

    // A cart row carries one owner, so the two rows are always distinct; the guard keeps the
    // delete from ever reaching the user's cart should a row ever hold both owner columns.
    if (guestCart.id !== userCart.id) {
      await tx.cartItem.deleteMany({ where: { cartId: guestCart.id } });
      await tx.cart.delete({ where: { id: guestCart.id } });
    }

    return { cartId: userCart.id, mergedItemCount };
  });

  if (fromRequest) {
    clearGuestCartId();
  }

  return result;
}
