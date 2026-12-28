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
 */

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
 * code, then rethrown unchanged so the caller's transaction never begins.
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
    throw error;
  }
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
 * @param shopOrderId the shop order to refund.
 * @param options.disputeId the dispute whose resolution owns the refund; the
 *   idempotency key is `refund_<disputeId>`.
 * @param options.stripeClient the Stripe port; production omits it to use the
 *   configured client and tests inject their double.
 * @throws {PaymentError} when the shop order does not exist or carries no payment
 *   reference to refund.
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
      subtotalCents: true,
      shippingCents: true,
      order: { select: { stripePaymentIntentId: true } },
    },
  });

  const paymentIntentId = shopOrder?.order.stripePaymentIntentId ?? null;
  if (shopOrder === null || paymentIntentId === null) {
    throw new PaymentError(
      `Shop order ${shopOrderId} cannot be refunded because it has no recorded payment.`,
    );
  }

  return requestRefund(options.stripeClient ?? stripe, {
    paymentIntentId,
    amountCents: shopOrder.subtotalCents + shopOrder.shippingCents,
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
 * @param orderId the order to refund.
 * @param stripeClient the Stripe port; production uses the configured client and
 *   tests inject their double.
 * @throws {PaymentError} when the order does not exist or carries no payment
 *   reference to refund.
 */
export async function refundOrderForStockConflict(
  orderId: string,
  stripeClient: StripeClient = stripe,
): Promise<string> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { id: true, totalCents: true, stripePaymentIntentId: true },
  });

  const paymentIntentId = order?.stripePaymentIntentId ?? null;
  if (order === null || paymentIntentId === null) {
    throw new PaymentError(
      `Order ${orderId} cannot be refunded because it has no recorded payment.`,
    );
  }

  return requestRefund(stripeClient, {
    paymentIntentId,
    amountCents: order.totalCents,
    idempotencyKey: `refund_order_${orderId}`,
    logContext: { orderId: order.id },
  });
}
