/**
 * The Stripe refund calls of the payments domain: the full refund of one shop
 * order when an administrator resolves a dispute, and the order-level refund
 * the oversell path issues when a variant sold out between checkout and payment.
 *
 * Both functions read the amount the buyer was charged from the persisted
 * `*Cents` columns, call `refunds.create` and return the Stripe refund id. They
 * write no row: each caller owns its transaction and calls into this module
 * first, so a refund Stripe refuses leaves the dispute open and writes nothing,
 * while an accepted one is recorded once the call has returned. No amount is
 * recomputed here — the pricing module is the only place money is computed, and
 * a refund settles a figure that was already persisted.
 *
 * Both functions also refuse a refund that has already been made before Stripe is
 * called: the status of the shop order and its parent order, and the `Refund` rows
 * already recorded for the order, are checked first. A second dispute id on an
 * already-refunded shop order therefore issues no `refunds.create` at all, instead
 * of leaving Stripe's `charge_already_refunded` error as the only backstop. The
 * idempotency keys stay the plan's own — `refund_<disputeId>` and
 * `refund_order_<orderId>` — so a retry of the same resolution still replays the
 * first refund. Authorization is not decided here: the administrator guard belongs
 * to the action that resolves the dispute.
 *
 * A refund Stripe refuses is a `PaymentError` carrying the provider's own failure as
 * its non-enumerable `cause`: the fields a caller acts on are the user-facing message
 * and the stable code, so a caller's `DomainError` handling renders the message and
 * the raw Stripe payload never reaches the route boundary.
 */

import type { OrderStatus, ShopOrderStatus } from '@prisma/client';

import { PaymentError } from '@/lib/errors';
import { prisma } from '@/lib/prisma';
import { stripe } from '@/lib/stripe';
import type { StripeClient } from '@/lib/stripe';

/** One refund request: the payment it is taken from, its amount and its idempotency key. */
interface RefundRequest {
  paymentIntentId: string;
  amountCents: number;
  idempotencyKey: string;
  /** Identifiers the failure log carries; never a payment payload, a secret or a card value. */
  logContext: { orderId: string; shopOrderId?: string };
}

/** The Stripe `type` and `code` a failed call carries, when the thrown value exposes them. */
function stripeErrorDetails(error: unknown): Record<string, string> {
  if (typeof error !== 'object' || error === null) return {};
  const candidate = error as { type?: unknown; code?: unknown };
  const details: Record<string, string> = {};
  if (typeof candidate.type === 'string') details.type = candidate.type;
  if (typeof candidate.code === 'string') details.code = candidate.code;
  return details;
}

/**
 * Issues one full refund against a PaymentIntent and returns the Stripe refund id.
 *
 * The request carries the payment reference and the amount alone: USD is the only
 * currency and the plan fixes the call shape, so no currency, reason or metadata is
 * sent. The idempotency key is what makes a double-fired resolution safe — Stripe
 * answers a repeated key with the first result, so a click and its retry produce one
 * refund. A failure is logged with identifiers, the amount and Stripe's own type and
 * code, then raised as a `PaymentError` — with the SDK failure as its non-enumerable
 * `cause` — so the caller's transaction never begins and the provider's request and
 * response never leave this module as the thrown value.
 */
async function requestRefund(stripeClient: StripeClient, request: RefundRequest): Promise<string> {
  try {
    const refund = await stripeClient.refunds.create(
      { payment_intent: request.paymentIntentId, amount: request.amountCents },
      { idempotencyKey: request.idempotencyKey },
    );
    return refund.id;
  } catch (error) {
    console.error('stripe refund failed', {
      operation: 'refunds.create',
      ...request.logContext,
      amountCents: request.amountCents,
      ...stripeErrorDetails(error),
    });
    throw new PaymentError('The refund could not be completed. Please try again.', { cause: error });
  }
}

/**
 * Why a shop order cannot be refunded, or `null` when it can: the plan's lifecycle
 * moves only `PENDING`, `SHIPPED` and `DELIVERED` to `REFUNDED`, so a shop order
 * already refunded or cancelled is refused before any money moves.
 */
function shopOrderRefundRefusal(shopOrder: { id: string; status: ShopOrderStatus }): string | null {
  switch (shopOrder.status) {
    case 'PENDING':
    case 'SHIPPED':
    case 'DELIVERED':
      return null;
    case 'REFUNDED':
      return `Shop order ${shopOrder.id} has already been refunded.`;
    case 'CANCELLED':
      return `Shop order ${shopOrder.id} was cancelled and cannot be refunded.`;
  }
}

/**
 * Why a parent order cannot carry a dispute refund of one of its shop orders, or `null`
 * when it can: a dispute is opened on a paid shop order and resolved against an order that
 * is `PAID` or already `PARTIALLY_REFUNDED` by an earlier shop-order refund.
 */
function disputeOrderRefundRefusal(
  order: { id: string; status: OrderStatus },
  shopOrderId: string,
): string | null {
  switch (order.status) {
    case 'PAID':
    case 'PARTIALLY_REFUNDED':
      return null;
    case 'AWAITING_PAYMENT':
      return `Shop order ${shopOrderId} cannot be refunded because order ${order.id} has not been paid.`;
    case 'CANCELLED':
      return `Shop order ${shopOrderId} cannot be refunded because order ${order.id} was cancelled.`;
    case 'REFUNDED':
      return `Shop order ${shopOrderId} cannot be refunded because order ${order.id} has already been refunded.`;
  }
}

/**
 * Why an order cannot take the stock-conflict refund, or `null` when it can. `markOrderPaid`
 * rolls its transaction back before calling the refund, so the order is still
 * `AWAITING_PAYMENT`; the single transaction that then applies `PAID` and `REFUNDED` reads a
 * `PAID` order. Those two statuses are the entry states, and every other one is refused.
 */
function stockConflictOrderRefundRefusal(order: { id: string; status: OrderStatus }): string | null {
  switch (order.status) {
    case 'AWAITING_PAYMENT':
    case 'PAID':
      return null;
    case 'CANCELLED':
      return `Order ${order.id} was cancelled and cannot be refunded.`;
    case 'REFUNDED':
      return `Order ${order.id} has already been refunded.`;
    case 'PARTIALLY_REFUNDED':
      return `Order ${order.id} has already been partially refunded and cannot be refunded in full.`;
  }
}

/**
 * The `Refund` rows already persisted for an order — what the buyer has been given back,
 * and so the record the over-refund guards compare the next refund against.
 */
async function findOrderRefunds(
  orderId: string,
): Promise<{ shopOrderId: string | null; amountCents: number }[]> {
  return prisma.refund.findMany({
    where: { orderId },
    select: { shopOrderId: true, amountCents: true },
  });
}

/**
 * Refunds one shop order in full against its order's payment — item subtotal plus
 * shipping — and returns the Stripe refund id.
 *
 * Dispute resolution calls this first and then writes the `Refund` row plus the
 * `Dispute` and `ShopOrder` transitions in its own transaction; this function writes
 * nothing, so a refused refund leaves the dispute open with no record of money that
 * never moved. Partial refunds are out of scope, so the full shop order is refunded
 * or nothing is.
 *
 * A refund that has already been made is refused here, before Stripe is called: the
 * shop order must still be `PENDING`, `SHIPPED` or `DELIVERED`, its order `PAID` or
 * `PARTIALLY_REFUNDED`, no `Refund` row may already name this shop order, and this
 * refund must not take the order's persisted refunds past `Order.totalCents` — the
 * whole order was charged on one PaymentIntent, so a second dispute id cannot refund
 * the same money again.
 *
 * @param shopOrderId the shop order to refund.
 * @param options.disputeId the dispute whose resolution owns the refund; the
 *   idempotency key is `refund_<disputeId>`, so a retry of that dispute replays the
 *   first Stripe refund.
 * @param options.stripeClient the Stripe port; production omits it to use the
 *   configured client and tests inject their double.
 * @throws {PaymentError} when the shop order does not exist, carries no payment
 *   reference to refund, is no longer refundable in its own or its order's status, has
 *   already been refunded by a recorded `Refund` row, or when Stripe refuses the
 *   refund — the refusal is the error's `cause`.
 */
export async function refundShopOrder(
  shopOrderId: string,
  options: { disputeId: string; stripeClient?: StripeClient },
): Promise<string> {
  const shopOrder = await prisma.shopOrder.findUnique({
    where: { id: shopOrderId },
    select: {
      id: true,
      orderId: true,
      status: true,
      subtotalCents: true,
      shippingCents: true,
      order: {
        select: { id: true, status: true, totalCents: true, stripePaymentIntentId: true },
      },
    },
  });

  const paymentIntentId = shopOrder?.order.stripePaymentIntentId ?? null;
  if (shopOrder === null || paymentIntentId === null) {
    throw new PaymentError(
      `Shop order ${shopOrderId} cannot be refunded because it has no recorded payment.`,
    );
  }

  const shopOrderRefusal = shopOrderRefundRefusal(shopOrder);
  if (shopOrderRefusal !== null) {
    throw new PaymentError(shopOrderRefusal);
  }
  const orderRefusal = disputeOrderRefundRefusal(shopOrder.order, shopOrder.id);
  if (orderRefusal !== null) {
    throw new PaymentError(orderRefusal);
  }

  const amountCents = shopOrder.subtotalCents + shopOrder.shippingCents;
  const refunds = await findOrderRefunds(shopOrder.orderId);
  let shopOrderRefundedCents = 0;
  let orderRefundedCents = 0;
  for (const refund of refunds) {
    orderRefundedCents += refund.amountCents;
    if (refund.shopOrderId === shopOrder.id) {
      shopOrderRefundedCents += refund.amountCents;
    }
  }
  // A full refund of the shop order leaves nothing of it to refund, whatever the status
  // reads: the `Refund` row is written by the transaction that also closes the shop order.
  if (shopOrderRefundedCents > 0) {
    throw new PaymentError(
      `Shop order ${shopOrder.id} already has a recorded refund, so nothing is left to refund.`,
    );
  }
  if (orderRefundedCents + amountCents > shopOrder.order.totalCents) {
    throw new PaymentError(
      `Shop order ${shopOrder.id} cannot be refunded because earlier refunds plus its own amount exceed the total charged for order ${shopOrder.orderId}.`,
    );
  }

  return requestRefund(options.stripeClient ?? stripe, {
    paymentIntentId,
    amountCents,
    idempotencyKey: `refund_${options.disputeId}`,
    logContext: { orderId: shopOrder.orderId, shopOrderId: shopOrder.id },
  });
}

/**
 * Refunds an entire order for the oversell path and returns the Stripe refund id.
 *
 * Payment succeeded but a variant's stock could not cover it, so the buyer is made
 * whole for the whole order. The stock-conflict transaction that follows writes the
 * single order-level `Refund` row (no shop order, no acting user) and the
 * `PAID → REFUNDED` transitions itself; this function writes nothing.
 *
 * `markOrderPaid` rolls its transaction back before this is called, so the order is
 * still `AWAITING_PAYMENT`, and the transaction that applies `PAID` then `REFUNDED`
 * reads a `PAID` order; those two statuses are accepted. A cancelled, refunded or
 * partly refunded order, and any order that already carries a `Refund` row, is refused
 * before Stripe is called, so the buyer is never refunded twice.
 *
 * @param orderId the order to refund.
 * @param stripeClient the Stripe port; production uses the configured client and
 *   tests inject their double.
 * @throws {PaymentError} when the order does not exist, carries no payment reference
 *   to refund, is in a status the stock-conflict path cannot refund, already has a
 *   recorded refund, or Stripe refuses the refund — the refusal is the error's `cause`.
 */
export async function refundOrderForStockConflict(
  orderId: string,
  stripeClient: StripeClient = stripe,
): Promise<string> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { id: true, status: true, totalCents: true, stripePaymentIntentId: true },
  });

  const paymentIntentId = order?.stripePaymentIntentId ?? null;
  if (order === null || paymentIntentId === null) {
    throw new PaymentError(
      `Order ${orderId} cannot be refunded because it has no recorded payment.`,
    );
  }

  const statusRefusal = stockConflictOrderRefundRefusal(order);
  if (statusRefusal !== null) {
    throw new PaymentError(statusRefusal);
  }

  // The path refunds the order total in one go, so any persisted `Refund` row means the
  // buyer has already been made whole and a second full refund would exceed the charge.
  const refunds = await findOrderRefunds(order.id);
  if (refunds.length > 0) {
    throw new PaymentError(
      `Order ${order.id} already has a recorded refund, so nothing is left to refund.`,
    );
  }

  return requestRefund(stripeClient, {
    paymentIntentId,
    amountCents: order.totalCents,
    idempotencyKey: `refund_order_${orderId}`,
    logContext: { orderId: order.id },
  });
}
