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
// The refundability guards are asserted against the same database: a shop order, parent order or
// order status that cannot take the refund, and a persisted `Refund` row that already covers the
// shop order or overshoots the order total, are each refused as a `PaymentError` before any
// `refunds.create` call, so an already-refunded shop order cannot be refunded again under a
// second dispute id. A `refunds.create` call Stripe refuses is a `PaymentError` as well — the
// provider's own failure is its non-enumerable `cause`, so the caller's `DomainError` handling
// catches it and the raw Stripe payload never becomes the thrown value or enters the log.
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

import { DomainError, PaymentError } from '@/lib/errors';
import { refundOrderForStockConflict, refundShopOrder } from '@/server/payments/refunds';

import { testDb } from '../support/db';
import { FakeStripeClient, FakeStripeError } from '../support/fake-stripe';
import {
  createDispute,
  createOrder,
  createRefund,
  createShopOrder,
} from '../support/factories';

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

  it('raises PaymentError for Stripe’s refusal, logs identifiers and code, and leaves the dispute open', async () => {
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

    // The caller's transaction must never begin on a refused refund, and the caller branches on
    // the domain-error contract: the refusal surfaces as a PaymentError a `DomainError` handler
    // catches, carrying Stripe's own failure as its non-enumerable cause.
    expect(thrown).toBeInstanceOf(PaymentError);
    expect(thrown).toBeInstanceOf(DomainError);
    const error = thrown as PaymentError;
    expect(error.code).toBe('PAYMENT_FAILED');
    expect(error.message).toBe('The refund could not be completed. Please try again.');
    expect(error.cause).toBe(failure);
    // The provider payload stays hidden: the cause is non-enumerable and the serialized error
    // carries the stable code and the user-facing message only.
    expect(Object.getOwnPropertyDescriptor(error, 'cause')?.enumerable).toBe(false);
    expect(Object.keys(error)).not.toContain('cause');
    expect(JSON.parse(JSON.stringify(error))).toEqual({
      code: 'PAYMENT_FAILED',
      message: 'The refund could not be completed. Please try again.',
    });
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

  // PENDING is the status the first case above already refunds; these are the other two the
  // plan's lifecycle lets transition to REFUNDED.
  it.each(['SHIPPED', 'DELIVERED'] as const)(
    'refunds a %s shop order',
    async (status) => {
      const client = new FakeStripeClient();
      const order = await createOrderWithIntent(client, 3000);
      const shopOrder = await createShopOrder({ orderId: order.id, status });

      const refundId = await refundShopOrder(shopOrder.id, {
        disputeId: uniqueToken('dispute'),
        stripeClient: client,
      });

      expect(client.last('refunds.create')?.args).toEqual([
        { payment_intent: order.stripePaymentIntentId, amount: 3000 },
      ]);
      expect(client.results<{ id: string }>('refunds.create')[0]?.id).toBe(refundId);
      expect(consoleError).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      status: 'REFUNDED' as const,
      refusal: (shopOrderId: string) => `Shop order ${shopOrderId} has already been refunded.`,
    },
    {
      status: 'CANCELLED' as const,
      refusal: (shopOrderId: string) =>
        `Shop order ${shopOrderId} was cancelled and cannot be refunded.`,
    },
  ])(
    'refuses a $status shop order without calling Stripe',
    async ({ status, refusal }) => {
      const client = new FakeStripeClient();
      const order = await createOrderWithIntent(client, 3000);
      const shopOrder = await createShopOrder({ orderId: order.id, status });

      await expectPaymentFailure(
        () =>
          refundShopOrder(shopOrder.id, { disputeId: uniqueToken('dispute'), stripeClient: client }),
        refusal(shopOrder.id),
      );

      expect(client.calls).toEqual([]);
      expect(consoleError).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      status: 'AWAITING_PAYMENT' as const,
      refusal: (orderId: string, shopOrderId: string) =>
        `Shop order ${shopOrderId} cannot be refunded because order ${orderId} has not been paid.`,
    },
    {
      status: 'CANCELLED' as const,
      refusal: (orderId: string, shopOrderId: string) =>
        `Shop order ${shopOrderId} cannot be refunded because order ${orderId} was cancelled.`,
    },
    {
      status: 'REFUNDED' as const,
      refusal: (orderId: string, shopOrderId: string) =>
        `Shop order ${shopOrderId} cannot be refunded because order ${orderId} has already been refunded.`,
    },
  ])(
    'refuses when the parent order is $status, without calling Stripe',
    async ({ status, refusal }) => {
      const client = new FakeStripeClient();
      const order = await createOrderWithIntent(client, 3000, { status });
      const shopOrder = await createShopOrder({ orderId: order.id });

      await expectPaymentFailure(
        () =>
          refundShopOrder(shopOrder.id, { disputeId: uniqueToken('dispute'), stripeClient: client }),
        refusal(order.id, shopOrder.id),
      );

      expect(client.calls).toEqual([]);
      expect(consoleError).not.toHaveBeenCalled();
    },
  );

  it('refuses a PENDING shop order that already has a recorded refund', async () => {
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
    // The Refund row alone stops the second refund while the shop order still reads PENDING:
    // 2800 + 2800 stays inside the 6900 order total, so only the shop-order guard can refuse.
    await createRefund({ orderId: order.id, shopOrderId: shopOrder.id, amountCents: 2800 });

    await expectPaymentFailure(
      () =>
        refundShopOrder(shopOrder.id, { disputeId: uniqueToken('dispute'), stripeClient: client }),
      `Shop order ${shopOrder.id} already has a recorded refund, so nothing is left to refund.`,
    );

    expect(client.calls).toEqual([]);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('refuses a refund that would take the order past the total charged', async () => {
    const client = new FakeStripeClient();
    const order = await createOrderWithIntent(client, 6900, {
      subtotalCents: 6000,
      shippingCents: 900,
      totalCents: 6900,
      status: 'PARTIALLY_REFUNDED',
    });
    const shopOrder = await createShopOrder({
      orderId: order.id,
      subtotalCents: 2400,
      shippingCents: 400,
      platformFeeCents: 360,
      transferAmountCents: 2440,
    });
    // An order-level refund of 5000 cents is already recorded, so this shop order's 2800 would
    // bring the order's refunds to 7800 against the 6900 it was charged for.
    await createRefund({ orderId: order.id, amountCents: 5000 });

    await expectPaymentFailure(
      () =>
        refundShopOrder(shopOrder.id, { disputeId: uniqueToken('dispute'), stripeClient: client }),
      `Shop order ${shopOrder.id} cannot be refunded because earlier refunds plus its own amount exceed the total charged for order ${order.id}.`,
    );

    expect(client.calls).toEqual([]);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('refunds the last shop order of a partly refunded order when its amount completes the total', async () => {
    const client = new FakeStripeClient();
    const order = await createOrderWithIntent(client, 6900, {
      subtotalCents: 6000,
      shippingCents: 900,
      totalCents: 6900,
      status: 'PARTIALLY_REFUNDED',
    });
    const shopOrder = await createShopOrder({
      orderId: order.id,
      subtotalCents: 2400,
      shippingCents: 400,
      platformFeeCents: 360,
      transferAmountCents: 2440,
    });
    // The order's other shop was refunded in full earlier: 6900 - 2800 = 4100.
    await createRefund({ orderId: order.id, amountCents: 4100 });

    await refundShopOrder(shopOrder.id, { disputeId: uniqueToken('dispute'), stripeClient: client });

    expect(client.last('refunds.create')?.args).toEqual([
      { payment_intent: order.stripePaymentIntentId, amount: 2800 },
    ]);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('refuses a second dispute id on an already-refunded shop order, issuing no second Stripe refund', async () => {
    const client = new FakeStripeClient();
    const order = await createOrderWithIntent(client, 3000);
    const shopOrder = await createShopOrder({ orderId: order.id });
    const firstDisputeId = uniqueToken('dispute');

    const firstRefundId = await refundShopOrder(shopOrder.id, {
      disputeId: firstDisputeId,
      stripeClient: client,
    });
    // The resolution transaction that follows the accepted Stripe call: the Refund row carries
    // the refund id returned above, and the shop order and its order are closed.
    await createRefund({
      orderId: order.id,
      shopOrderId: shopOrder.id,
      amountCents: 3000,
      stripeRefundId: firstRefundId,
    });
    await testDb.shopOrder.update({
      where: { id: shopOrder.id },
      data: { status: 'REFUNDED' },
    });
    await testDb.order.update({ where: { id: order.id }, data: { status: 'REFUNDED' } });

    await expectPaymentFailure(
      () =>
        refundShopOrder(shopOrder.id, {
          disputeId: uniqueToken('dispute'),
          stripeClient: client,
        }),
      `Shop order ${shopOrder.id} has already been refunded.`,
    );

    // One refunds.create for the whole run, under the first dispute's key: the second dispute
    // id never reached Stripe, so the first refund is still the only one the order holds.
    const calls = client.find('refunds.create');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.idempotencyKey).toBe(`refund_${firstDisputeId}`);
    const created = client.results<{ id: string }>('refunds.create');
    expect(created).toHaveLength(1);
    expect(created[0]?.id).toBe(firstRefundId);
    const recorded = await testDb.refund.findMany({ where: { orderId: order.id } });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.stripeRefundId).toBe(firstRefundId);
    expect(consoleError).not.toHaveBeenCalled();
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

  it('raises PaymentError for Stripe’s refusal and logs the order without a shop-order id', async () => {
    const client = new FakeStripeClient();
    const order = await createOrderWithIntent(client, 3000);
    const failure = new FakeStripeError('Stripe is unavailable.', { type: 'api_error' });
    client.failNext('refunds.create', failure);

    const thrown = await rejectionOf(refundOrderForStockConflict(order.id, client));

    expect(thrown).toBeInstanceOf(PaymentError);
    expect(thrown).toBeInstanceOf(DomainError);
    expect((thrown as PaymentError).code).toBe('PAYMENT_FAILED');
    expect((thrown as PaymentError).cause).toBe(failure);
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

    expect(thrown).toBeInstanceOf(PaymentError);
    expect((thrown as PaymentError).cause).toBe(rejection);
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(consoleError.mock.calls[0]).toEqual([
      'stripe refund failed',
      { operation: 'refunds.create', orderId: order.id, amountCents: 3000 },
    ]);
  });

  // The two entry states of the stock-conflict path: the order markOrderPaid rolled its
  // transaction back to, and the paid order the PAID → REFUNDED transaction reads.
  it.each(['AWAITING_PAYMENT', 'PAID'] as const)(
    'refunds an order whose status is %s',
    async (status) => {
      const client = new FakeStripeClient();
      const order = await createOrderWithIntent(client, 3000, { status });

      const refundId = await refundOrderForStockConflict(order.id, client);

      expect(client.last('refunds.create')?.args).toEqual([
        { payment_intent: order.stripePaymentIntentId, amount: 3000 },
      ]);
      expect(client.results<{ id: string }>('refunds.create')[0]?.id).toBe(refundId);
      expect(consoleError).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      status: 'REFUNDED' as const,
      refusal: (orderId: string) => `Order ${orderId} has already been refunded.`,
    },
    {
      status: 'CANCELLED' as const,
      refusal: (orderId: string) => `Order ${orderId} was cancelled and cannot be refunded.`,
    },
    {
      status: 'PARTIALLY_REFUNDED' as const,
      refusal: (orderId: string) =>
        `Order ${orderId} has already been partially refunded and cannot be refunded in full.`,
    },
  ])(
    'refuses an order whose status is $status without calling Stripe',
    async ({ status, refusal }) => {
      const client = new FakeStripeClient();
      const order = await createOrderWithIntent(client, 3000, { status });

      await expectPaymentFailure(
        () => refundOrderForStockConflict(order.id, client),
        refusal(order.id),
      );

      expect(client.calls).toEqual([]);
      expect(consoleError).not.toHaveBeenCalled();
    },
  );

  it('refuses an order that already has a recorded refund', async () => {
    const client = new FakeStripeClient();
    const order = await createOrderWithIntent(client, 3000);
    await createRefund({ orderId: order.id, amountCents: 3000 });

    await expectPaymentFailure(
      () => refundOrderForStockConflict(order.id, client),
      `Order ${order.id} already has a recorded refund, so nothing is left to refund.`,
    );

    expect(client.calls).toEqual([]);
    expect(consoleError).not.toHaveBeenCalled();
  });
});
