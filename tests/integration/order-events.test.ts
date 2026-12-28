// Integration suite for the order timeline writer (src/server/orders/events.ts): `appendEvent`.
//
// The behaviour worth proving is transactional: the helper takes the caller's interactive
// transaction client, so an event commits with the state change it records and disappears when
// that transaction rolls back. Only a real database can demonstrate the rollback. Every test
// builds its own shop order chain, so the assertions are scoped to this suite's rows while
// sibling suites share the database: nothing is truncated and unique columns carry per-call
// random tokens.

import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

import { randomUUID } from 'node:crypto';

import type { ShopOrder, ShopOrderEventType } from '@prisma/client';

import { appendEvent } from '@/server/orders/events';

import { testDb } from '../support/db';
import { createOrder, createShop, createShopOrder, createUser } from '../support/factories';

afterAll(async () => {
  await testDb.$disconnect();
});

/** Creates a shop order chain of its own, so every event assertion is scoped to this call. */
async function newShopOrder(): Promise<ShopOrder> {
  const buyer = await createUser();
  const shop = await createShop();
  const order = await createOrder({
    buyerId: buyer.id,
    orderNumber: `ORD-${randomUUID()}`,
  });
  return createShopOrder({ orderId: order.id, shopId: shop.id });
}

const EVENT_TYPES: ShopOrderEventType[] = [
  'PLACED',
  'SHIPPED',
  'DELIVERED',
  'CANCELLED',
  'REFUNDED',
  'DISPUTE_OPENED',
  'DISPUTE_RESOLVED',
];

describe('appendEvent', () => {
  it('inserts one event inside the caller’s transaction and commits it with the transaction', async () => {
    const shopOrder = await newShopOrder();
    const actor = await createUser({ role: 'SELLER' });

    const created = await testDb.$transaction(async (tx) =>
      appendEvent(tx, shopOrder.id, 'PLACED', 'Order placed.', actor.id),
    );

    expect(created.id).not.toBe('');
    expect(created.shopOrderId).toBe(shopOrder.id);
    expect(created.type).toBe('PLACED');
    expect(created.message).toBe('Order placed.');
    expect(created.createdById).toBe(actor.id);
    expect(created.createdAt).toBeInstanceOf(Date);

    const persisted = await testDb.shopOrderEvent.findUnique({ where: { id: created.id } });
    expect(persisted).toEqual(created);
  });

  it('writes a null message and createdById when both are omitted and links the row to its shop order', async () => {
    const shopOrder = await newShopOrder();

    const created = await testDb.$transaction(async (tx) =>
      appendEvent(tx, shopOrder.id, 'SHIPPED'),
    );

    expect(created.type).toBe('SHIPPED');
    expect(created.message).toBeNull();
    expect(created.createdById).toBeNull();

    const eventsForShopOrder = await testDb.shopOrderEvent.findMany({
      where: { shopOrderId: shopOrder.id },
    });
    expect(eventsForShopOrder.map((event) => event.id)).toEqual([created.id]);
    expect(eventsForShopOrder[0]).toEqual(created);
  });

  it('rolls the event back with the caller’s transaction when the callback throws', async () => {
    const shopOrder = await newShopOrder();
    let appendedId = '';
    const failure = new Error('simulated failure after appending the event');

    await expect(
      testDb.$transaction(async (tx) => {
        const created = await appendEvent(tx, shopOrder.id, 'DELIVERED', 'Delivered to the buyer.');
        appendedId = created.id;
        throw failure;
      }),
    ).rejects.toThrow('simulated failure after appending the event');

    // The insert ran — it produced a row id — and the rollback took the row with it.
    expect(appendedId).not.toBe('');
    const surviving = await testDb.shopOrderEvent.findUnique({ where: { id: appendedId } });
    expect(surviving).toBeNull();
    const eventsForShopOrder = await testDb.shopOrderEvent.findMany({
      where: { shopOrderId: shopOrder.id },
    });
    expect(eventsForShopOrder).toEqual([]);
  });

  it.each(EVENT_TYPES)('persists the %s event type', async (type) => {
    const shopOrder = await newShopOrder();

    const created = await testDb.$transaction(async (tx) => appendEvent(tx, shopOrder.id, type));

    expect(created.type).toBe(type);
    const persisted = await testDb.shopOrderEvent.findUnique({ where: { id: created.id } });
    expect(persisted?.type).toBe(type);
  });
});
