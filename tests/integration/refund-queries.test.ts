// Integration suite for the Stripe refund calls of the payments domain
// (src/server/payments/refunds.ts): the full refund of one shop order that dispute resolution
// issues, and the order-level refund the oversell path issues.
//
// The module reads the persisted `*Cents` columns and the `stripePaymentIntentId` from
// PostgreSQL, so the assertions run against the real database: the amount sent to Stripe is the
// shop order's own subtotal plus shipping rather than the order total or a figure recomputed
// here, an order with no recorded payment is refused before any Stripe call, and the rows the
// caller's transaction owns are untouched on both the accepted and the refused path.
//
// Stripe itself is never reached: each case injects the hand-written `FakeStripeClient` as the
// `StripeClient` port these functions accept, so the exact request, its idempotency key, the
// replayed answer for a repeated dispute and an armed refusal are all observable with no
// network call and no module mocking.

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

import { randomUUID } from 'node:crypto';

import type { Order, Prisma } from '@prisma/client';

import { PaymentError } from '@/lib/errors';
import { refundOrderForStockConflict, refundShopOrder } from '@/server/payments/refunds';

import { testDb } from '../support/db';
import { FakeStripeClient, FakeStripeError } from '../support/fake-stripe';
import { createDispute, createOrder, createShopOrder } from '../support/factories';

/** A token unique to this process and call, usable inside any unique column. */
const uniqueToken = (prefix: string): string => `${prefix}-${randomUUID()}`;

/** Silences `console.error` and records its calls for the case asserting a refusal's log line. */
function captureConsoleError() {
  return vi.spyOn(console, 'error').mockImplementation(() => {});
}

let consoleError: ReturnType<typeof captureConsoleError>;

/**
 * Orders this suite created. Every fresh `FakeStripeClient` numbers its payment intents from
 * `pi_1` and `Order.stripePaymentIntentId` is unique, so a case releases the ids it took when it
 * ends: deleting the order cascades to its shop orders, disputes and refunds, which lets a
 * repeat run start with no `pi_1` row left behind. No row another suite created is touched.
 */
const createdOrderIds: string[] = [];

beforeEach(() => {
  consoleError = captureConsoleError();
});

afterEach(async () => {
  consoleError.mockRestore();
  const ids = createdOrderIds.splice(0);
  if (ids.length > 0) {
    await testDb.order.deleteMany({ where: { id: { in: ids } } });
  }
});

afterAll(async () => {
  await testDb.$disconnect();
});

/**
 * Creates a PaymentIntent in the fake client and an Order carrying its id, then clears the call
 * log so only the calls under test are recorded.
 */
async function createOrderWithIntent(
  client: FakeStripeClient,
  intentAmountCents: number,
  overrides: Partial<Prisma.OrderUncheckedCreateInput> = {},
): Promise<Order> {
  const intent = await client.paymentIntents.create({
    amount: intentAmountCents,
    currency: 'usd',
  });
  const order = await createOrder({ ...overrides, stripePaymentIntentId: intent.id });
  createdOrderIds.push(order.id);
  client.clearCalls();
  return order;
}

/** Creates an Order this suite owns, so the unique payment-intent id it holds is released. */
async function createTrackedOrder(
  overrides: Partial<Prisma.OrderUncheckedCreateInput> = {},
): Promise<Order> {
  const order = await createOrder(overrides);
  createdOrderIds.push(order.id);
  return order;
}

/** Asserts `call` fails with a PaymentError carrying `expectedMessage` and the stable code. */
async function expectPaymentFailure(
  call: () => Promise<unknown>,
  expectedMessage: string,
): Promise<PaymentError> {
  const thrown: unknown = await call().then(
    () => null,
    (reason: unknown) => reason,
  );
  if (thrown === null) {
    throw new Error(`expected a PaymentError saying "${expectedMessage}", but the call resolved`);
  }

  expect(thrown).toBeInstanceOf(PaymentError);
  const error = thrown as PaymentError;
  expect(error.message).toBe(expectedMessage);
  expect(error.code).toBe('PAYMENT_FAILED');
  return error;
}

/** The error a promise rejected with, or `null` when it resolved. */
async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (reason: unknown) => reason,
  );
}

describe('refundShopOrder', () => {
  it('refunds the shop order’s persisted subtotal plus shipping with the dispute idempotency key', async () => {
    const client = new FakeStripeClient();
    // A two-shop order: the shop order under test is 2400 + 400 = 2800 while the order total is
    // 6900, so the request proves the module sums the shop order's own persisted columns.
    const order = await createOrderWithIntent(client, 6900, {
      subtotalCents: 6000,
      shippingCents: 900,
      totalCents: 6900,
    });
    const shopOrder = await createShopOrder({
      orderId: order.id,
      subtotalCents: 2400,
      shippingCents: 400,
      platformFeeCents: 360,
      transferAmountCents: 2440,
    });
    const disputeId = uniqueToken('dispute');

    const refundId = await refundShopOrder(shopOrder.id, { disputeId, stripeClient: client });

    // Whole-object equality proves the call carries the payment reference and amount alone: no
    // currency, reason or metadata is sent.
    const recorded = client.last('refunds.create');
    expect(recorded?.args).toEqual([
      { payment_intent: order.stripePaymentIntentId, amount: 2800 },
    ]);
    expect(recorded?.idempotencyKey).toBe(`refund_${disputeId}`);
    expect(client.operations()).toEqual(['refunds.create']);
    const created = client.results<{ id: string; amount: number; payment_intent: string | null }>(
      'refunds.create',
    );
    expect(created).toHaveLength(1);
    expect(refundId).toBe(created[0]?.id);
    expect(created[0]?.amount).toBe(2800);
    expect(created[0]?.payment_intent).toBe(order.stripePaymentIntentId);
    // The module writes nothing: the caller's own transaction records the Refund row.
    await expect(testDb.refund.count({ where: { orderId: order.id } })).resolves.toBe(0);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('replays the first refund for a repeated dispute, sending the same idempotency key', async () => {
    const client = new FakeStripeClient();
    const order = await createOrderWithIntent(client, 3000);
    const shopOrder = await createShopOrder({ orderId: order.id });
    const disputeId = uniqueToken('dispute');

    const first = await refundShopOrder(shopOrder.id, { disputeId, stripeClient: client });
    const second = await refundShopOrder(shopOrder.id, { disputeId, stripeClient: client });

    expect(second).toBe(first);
    const calls = client.find('refunds.create');
    expect(calls).toHaveLength(2);
    expect(calls.map((call) => call.idempotencyKey)).toEqual([
      `refund_${disputeId}`,
      `refund_${disputeId}`,
    ]);
    expect(calls[0]?.replayed).toBeUndefined();
    expect(calls[1]?.replayed).toBe(true);
    // One refund exists at Stripe: the second attempt was answered from the first result.
    expect(client.results('refunds.create')).toHaveLength(1);
  });

  it('throws PaymentError for an unknown shop order without calling Stripe', async () => {
    const client = new FakeStripeClient();
    const shopOrderId = randomUUID();

    await expectPaymentFailure(
      () => refundShopOrder(shopOrderId, { disputeId: uniqueToken('dispute'), stripeClient: client }),
      `Shop order ${shopOrderId} cannot be refunded because it has no recorded payment.`,
    );

    expect(client.calls).toEqual([]);
  });

  it('throws PaymentError for a shop order whose order carries no payment reference', async () => {
    const client = new FakeStripeClient();
    const order = await createTrackedOrder({ stripePaymentIntentId: null });
    const shopOrder = await createShopOrder({ orderId: order.id });

    await expectPaymentFailure(
      () =>
        refundShopOrder(shopOrder.id, { disputeId: uniqueToken('dispute'), stripeClient: client }),
      `Shop order ${shopOrder.id} cannot be refunded because it has no recorded payment.`,
    );

    expect(client.calls).toEqual([]);
  });

  it('rethrows Stripe’s refusal unchanged, logs identifiers and code, and leaves the dispute open', async () => {
    const client = new FakeStripeClient();
    const order = await createOrderWithIntent(client, 6900, {
      subtotalCents: 6000,
      shippingCents: 900,
      totalCents: 6900,
    });
    const shopOrder = await createShopOrder({
      orderId: order.id,
      subtotalCents: 2400,
      shippingCents: 400,
      platformFeeCents: 360,
      transferAmountCents: 2440,
    });
    const dispute = await createDispute({ shopOrderId: shopOrder.id, orderId: order.id });
    const failure = new FakeStripeError('The charge has already been refunded.', {
      type: 'invalid_request_error',
      code: 'charge_already_refunded',
    });
    client.failNext('refunds.create', failure);

    const thrown = await rejectionOf(
      refundShopOrder(shopOrder.id, { disputeId: dispute.id, stripeClient: client }),
    );

    // The caller's transaction must never begin on a refused refund, so the error surfaces as
    // the very value Stripe's call threw.
    expect(thrown).toBe(failure);
    expect(consoleError).toHaveBeenCalledTimes(1);
    // Whole-object equality proves the log carries the identifiers, the amount and Stripe's own
    // type and code, and nothing else: no payment payload and no card-shaped value.
    expect(consoleError.mock.calls[0]).toEqual([
      'stripe refund failed',
      {
        operation: 'refunds.create',
        orderId: order.id,
        shopOrderId: shopOrder.id,
        amountCents: 2800,
        type: 'invalid_request_error',
        code: 'charge_already_refunded',
      },
    ]);
    // Nothing was recorded and nothing transitioned: the dispute is still open.
    await expect(testDb.refund.count({ where: { orderId: order.id } })).resolves.toBe(0);
    const untouchedDispute = await testDb.dispute.findUniqueOrThrow({ where: { id: dispute.id } });
    expect(untouchedDispute.status).toBe('OPEN');
    expect(untouchedDispute.resolvedAt).toBeNull();
    const untouchedShopOrder = await testDb.shopOrder.findUniqueOrThrow({
      where: { id: shopOrder.id },
    });
    expect(untouchedShopOrder.status).toBe('PENDING');
  });
});

describe('refundOrderForStockConflict', () => {
  it('refunds the order total with the order-scoped idempotency key', async () => {
    const client = new FakeStripeClient();
    const order = await createOrderWithIntent(client, 5250, {
      subtotalCents: 4800,
      shippingCents: 450,
      totalCents: 5250,
    });

    const refundId = await refundOrderForStockConflict(order.id, client);

    const recorded = client.last('refunds.create');
    expect(recorded?.args).toEqual([{ payment_intent: order.stripePaymentIntentId, amount: 5250 }]);
    expect(recorded?.idempotencyKey).toBe(`refund_order_${order.id}`);
    expect(client.operations()).toEqual(['refunds.create']);
    const created = client.results<{ id: string; amount: number }>('refunds.create');
    expect(created).toHaveLength(1);
    expect(refundId).toBe(created[0]?.id);
    expect(created[0]?.amount).toBe(5250);
    await expect(testDb.refund.count({ where: { orderId: order.id } })).resolves.toBe(0);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('throws PaymentError for an unknown order without calling Stripe', async () => {
    const client = new FakeStripeClient();
    const orderId = randomUUID();

    await expectPaymentFailure(
      () => refundOrderForStockConflict(orderId, client),
      `Order ${orderId} cannot be refunded because it has no recorded payment.`,
    );

    expect(client.calls).toEqual([]);
  });

  it('throws PaymentError for an order with no payment reference', async () => {
    const client = new FakeStripeClient();
    const order = await createTrackedOrder({ stripePaymentIntentId: null });

    await expectPaymentFailure(
      () => refundOrderForStockConflict(order.id, client),
      `Order ${order.id} cannot be refunded because it has no recorded payment.`,
    );

    expect(client.calls).toEqual([]);
  });

  it('rethrows Stripe’s refusal unchanged and logs the order without a shop-order id', async () => {
    const client = new FakeStripeClient();
    const order = await createOrderWithIntent(client, 3000);
    const failure = new FakeStripeError('Stripe is unavailable.', { type: 'api_error' });
    client.failNext('refunds.create', failure);

    const thrown = await rejectionOf(refundOrderForStockConflict(order.id, client));

    expect(thrown).toBe(failure);
    expect(consoleError).toHaveBeenCalledTimes(1);
    // An order-level refund names no shop order, and a Stripe error without a code adds none.
    expect(consoleError.mock.calls[0]).toEqual([
      'stripe refund failed',
      { operation: 'refunds.create', orderId: order.id, amountCents: 3000, type: 'api_error' },
    ]);
    await expect(testDb.refund.count({ where: { orderId: order.id } })).resolves.toBe(0);
  });

  it('logs identifiers and the amount alone when the rejection is not an error object', async () => {
    const client = new FakeStripeClient();
    const order = await createOrderWithIntent(client, 3000);
    const rejection = 'socket connection closed';
    vi.spyOn(client.refunds, 'create').mockRejectedValue(rejection);

    const thrown = await rejectionOf(refundOrderForStockConflict(order.id, client));

    expect(thrown).toBe(rejection);
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(consoleError.mock.calls[0]).toEqual([
      'stripe refund failed',
      { operation: 'refunds.create', orderId: order.id, amountCents: 3000 },
    ]);
  });
});
