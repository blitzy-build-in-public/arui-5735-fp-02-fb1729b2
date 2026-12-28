// Integration suite for the buyer-side order read module (src/server/orders/queries.ts):
// `listBuyerOrders`, `getBuyerOrder` and the page helpers they reach.
//
// Both queries are PostgreSQL reads — skip/take pagination beside a matching count, nested
// ordering with an `id` tie-break, a `_count` aggregate over order items, and an ownership
// filter inside the `where` so a foreign order and a missing one are the same outcome — which
// is why the assertions run against the real database. Every row this suite writes belongs to
// a buyer it created for that test, so the assertions are scoped to this suite's own data
// while sibling suites share the database: nothing is truncated and every explicit id, order
// number, slug and refund reference carries a per-call random token.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

import { randomUUID } from 'node:crypto';

import type { Category, Prisma, Shop, User } from '@prisma/client';

import { OwnershipError } from '@/lib/errors';
import { ORDERS_PAGE_SIZE, getBuyerOrder, listBuyerOrders } from '@/server/orders/queries';

import { testDb } from '../support/db';
import {
  createCategory,
  createOrder,
  createOrderItem,
  createProduct,
  createRefund,
  createShop,
  createShopOrder,
  createShopOrderEvent,
  createUser,
} from '../support/factories';

let category: Category;

/** A token unique to this process and call, usable inside any unique column. */
const uniqueToken = (prefix: string): string => `${prefix}-${randomUUID()}`;

/**
 * Two ids sharing one random prefix, so `first` sorts before `second` lexically whatever the
 * prefix is. That is what makes an `id` tie-break assertion independent of the random part.
 */
function orderedIds(): { first: string; second: string } {
  const prefix = randomUUID();
  return { first: `${prefix}-a`, second: `${prefix}-b` };
}

/** Creates a buyer whose rows no other test can see, because both queries scope by buyer id. */
async function newBuyer(overrides: Partial<Prisma.UserUncheckedCreateInput> = {}): Promise<User> {
  return createUser(overrides);
}

/** Creates a shop with an explicit name and slug, both unique to this call. */
async function newShop(name: string): Promise<Shop> {
  const token = randomUUID();
  return createShop({ name: `${name} ${token}`, slug: `shop-${token}` });
}

/** Asserts `promise` rejects with an OwnershipError carrying the stable OWNERSHIP_DENIED code. */
async function expectOwnershipDenied(promise: Promise<unknown>): Promise<void> {
  const error: unknown = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(OwnershipError);
  expect((error as OwnershipError).code).toBe('OWNERSHIP_DENIED');
}

beforeAll(async () => {
  category = await createCategory();
});

afterAll(async () => {
  await testDb.$disconnect();
});

describe('listBuyerOrders', () => {
  it('returns only the calling buyer’s orders, newest first, breaking a timestamp tie by id descending', async () => {
    const buyer = await newBuyer();
    const stranger = await newBuyer();

    const oldest = await createOrder({
      buyerId: buyer.id,
      orderNumber: uniqueToken('ORD'),
      status: 'CANCELLED',
      createdAt: new Date('2024-03-01T10:00:00.000Z'),
    });
    const tie = orderedIds();
    const tiedEarlierId = await createOrder({
      buyerId: buyer.id,
      id: tie.first,
      orderNumber: uniqueToken('ORD'),
      createdAt: new Date('2024-03-02T10:00:00.000Z'),
    });
    const tiedLaterId = await createOrder({
      buyerId: buyer.id,
      id: tie.second,
      orderNumber: uniqueToken('ORD'),
      createdAt: new Date('2024-03-02T10:00:00.000Z'),
    });
    const foreign = await createOrder({
      buyerId: stranger.id,
      orderNumber: uniqueToken('ORD'),
      createdAt: new Date('2024-03-03T10:00:00.000Z'),
    });

    const page = await listBuyerOrders(buyer.id);

    expect(page.page).toBe(1);
    expect(page.total).toBe(3);
    expect(page.pageCount).toBe(1);
    expect(page.items.map((order) => order.id)).toEqual([
      tiedLaterId.id,
      tiedEarlierId.id,
      oldest.id,
    ]);
    expect(page.items.map((order) => order.id)).not.toContain(foreign.id);
  });

  it('pages a buyer’s orders by ORDERS_PAGE_SIZE, reporting the total and the page count', async () => {
    const buyer = await newBuyer();
    const oldest = await createOrder({
      buyerId: buyer.id,
      orderNumber: uniqueToken('ORD'),
      createdAt: new Date(Date.UTC(2024, 4, 1, 0, 0, 0)),
    });
    for (let index = 1; index <= 12; index += 1) {
      await createOrder({
        buyerId: buyer.id,
        orderNumber: uniqueToken('ORD'),
        createdAt: new Date(Date.UTC(2024, 4, 1, 0, index, 0)),
      });
    }

    expect(ORDERS_PAGE_SIZE).toBe(12);

    const firstPage = await listBuyerOrders(buyer.id);
    expect(firstPage.page).toBe(1);
    expect(firstPage.total).toBe(13);
    expect(firstPage.pageCount).toBe(2);
    expect(firstPage.items).toHaveLength(12);
    // The 13th, oldest order is the one that spills onto page 2.
    expect(firstPage.items.map((order) => order.id)).not.toContain(oldest.id);

    const secondPage = await listBuyerOrders(buyer.id, { page: 2 });
    expect(secondPage.page).toBe(2);
    expect(secondPage.total).toBe(13);
    expect(secondPage.pageCount).toBe(2);
    expect(secondPage.items.map((order) => order.id)).toEqual([oldest.id]);
  });

  it('reports an empty purchase history as page 1 of 1 with a zero total', async () => {
    const buyer = await newBuyer();

    const page = await listBuyerOrders(buyer.id);

    expect(page).toEqual({ items: [], total: 0, page: 1, pageCount: 1 });
  });

  const pageCases: Array<[string, number | undefined]> = [
    ['absent', undefined],
    ['zero', 0],
    ['negative', -1],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['fractional', 1.9],
  ];

  it.each(pageCases)('resolves a %s page to page 1', async (_label, requestedPage) => {
    const buyer = await newBuyer();
    const newer = await createOrder({
      buyerId: buyer.id,
      orderNumber: uniqueToken('ORD'),
      createdAt: new Date('2024-05-02T00:00:00.000Z'),
    });
    const older = await createOrder({
      buyerId: buyer.id,
      orderNumber: uniqueToken('ORD'),
      createdAt: new Date('2024-05-01T00:00:00.000Z'),
    });

    const page = await listBuyerOrders(buyer.id, { page: requestedPage });

    expect(page.page).toBe(1);
    expect(page.total).toBe(2);
    expect(page.items.map((order) => order.id)).toEqual([newer.id, older.id]);
  });

  it('maps every order field and its shop orders in createdAt-ascending, id-ascending order', async () => {
    const buyer = await newBuyer();
    const firstShop = await newShop('First Atelier');
    const secondShop = await newShop('Second Atelier');
    const thirdShop = await newShop('Third Atelier');
    const placedAt = new Date('2024-06-01T11:00:30.000Z');
    const createdAt = new Date('2024-06-01T11:00:00.000Z');

    const order = await createOrder({
      buyerId: buyer.id,
      orderNumber: uniqueToken('ORD'),
      status: 'PARTIALLY_REFUNDED',
      currency: 'USD',
      subtotalCents: 7300,
      shippingCents: 1100,
      totalCents: 8400,
      placedAt,
      createdAt,
    });

    const tie = orderedIds();
    const tiedEarlier = await createShopOrder({
      orderId: order.id,
      shopId: firstShop.id,
      id: tie.first,
      status: 'PENDING',
      subtotalCents: 2000,
      shippingCents: 200,
      createdAt: new Date('2024-06-01T11:00:01.000Z'),
    });
    const tiedLater = await createShopOrder({
      orderId: order.id,
      shopId: secondShop.id,
      id: tie.second,
      status: 'SHIPPED',
      subtotalCents: 3200,
      shippingCents: 300,
      createdAt: new Date('2024-06-01T11:00:01.000Z'),
    });
    const newest = await createShopOrder({
      orderId: order.id,
      shopId: thirdShop.id,
      status: 'DELIVERED',
      subtotalCents: 2100,
      shippingCents: 600,
      createdAt: new Date('2024-06-01T11:00:05.000Z'),
    });

    await createOrderItem({ shopOrderId: tiedEarlier.id, unitPriceCents: 2000, quantity: 1 });
    await createOrderItem({ shopOrderId: tiedLater.id, unitPriceCents: 800, quantity: 4 });
    await createOrderItem({ shopOrderId: newest.id, unitPriceCents: 700, quantity: 3 });
    await createOrderItem({ shopOrderId: newest.id, unitPriceCents: 1000, quantity: 1 });
    await createOrderItem({ shopOrderId: newest.id, unitPriceCents: 100, quantity: 1 });

    const bare = await createOrder({
      buyerId: buyer.id,
      orderNumber: uniqueToken('ORD'),
      status: 'AWAITING_PAYMENT',
      currency: 'USD',
      subtotalCents: 0,
      shippingCents: 0,
      totalCents: 0,
      placedAt: null,
      createdAt: new Date('2024-06-02T09:00:00.000Z'),
    });

    const page = await listBuyerOrders(buyer.id);

    expect(page.total).toBe(2);
    expect(page.items.map((item) => item.id)).toEqual([bare.id, order.id]);
    expect(page.items[1]).toEqual({
      id: order.id,
      orderNumber: order.orderNumber,
      status: 'PARTIALLY_REFUNDED',
      currency: 'USD',
      subtotalCents: 7300,
      shippingCents: 1100,
      totalCents: 8400,
      createdAt,
      placedAt,
      shopOrders: [
        {
          id: tiedEarlier.id,
          shopId: firstShop.id,
          status: 'PENDING',
          subtotalCents: 2000,
          shippingCents: 200,
          itemCount: 1,
          shop: { id: firstShop.id, name: firstShop.name, slug: firstShop.slug },
        },
        {
          id: tiedLater.id,
          shopId: secondShop.id,
          status: 'SHIPPED',
          subtotalCents: 3200,
          shippingCents: 300,
          itemCount: 1,
          shop: { id: secondShop.id, name: secondShop.name, slug: secondShop.slug },
        },
        {
          id: newest.id,
          shopId: thirdShop.id,
          status: 'DELIVERED',
          subtotalCents: 2100,
          shippingCents: 600,
          itemCount: 3,
          shop: { id: thirdShop.id, name: thirdShop.name, slug: thirdShop.slug },
        },
      ],
    });

    const bareSummary = page.items[0];
    expect(bareSummary?.placedAt).toBeNull();
    expect(bareSummary?.shopOrders).toEqual([]);
  });
});

describe('getBuyerOrder', () => {
  it('returns the owning buyer’s order with its address snapshot, card summary, shop order, item and event', async () => {
    const buyer = await newBuyer();
    const shop = await newShop('Detail Atelier');
    const product = await createProduct({ shopId: shop.id, categoryId: category.id });
    const receiptEmail = `receipt-${randomUUID()}@example.com`;
    const variantId = `variant-${randomUUID()}`;
    const imageUrl = 'https://res.cloudinary.com/placeholder-cloud/image/upload/f_auto,w_800/woven-basket.jpg';
    const createdAt = new Date('2024-07-01T09:00:00.000Z');
    const placedAt = new Date('2024-07-01T09:00:30.000Z');
    const shopOrderCreatedAt = new Date('2024-07-01T09:00:01.000Z');
    const itemCreatedAt = new Date('2024-07-01T09:00:02.000Z');
    const shippedAt = new Date('2024-07-02T08:00:00.000Z');
    const deliveredAt = new Date('2024-07-05T15:30:00.000Z');
    const eventCreatedAt = new Date('2024-07-05T15:30:01.000Z');

    const order = await createOrder({
      buyerId: buyer.id,
      orderNumber: uniqueToken('ORD'),
      status: 'PAID',
      currency: 'USD',
      subtotalCents: 4200,
      shippingCents: 800,
      totalCents: 5000,
      receiptEmail,
      paymentBrand: 'visa',
      paymentLast4: '4242',
      shipToName: 'Ada Lovelace',
      shipToLine1: '42 Analytical Engine Way',
      shipToLine2: 'Suite 7',
      shipToCity: 'Portland',
      shipToRegion: 'OR',
      shipToPostalCode: '97201',
      shipToCountry: 'US',
      shipToPhone: '+1-503-555-0100',
      placedAt,
      createdAt,
    });
    const shopOrder = await createShopOrder({
      orderId: order.id,
      shopId: shop.id,
      status: 'DELIVERED',
      subtotalCents: 4200,
      shippingCents: 800,
      platformFeeBps: 1500,
      platformFeeCents: 630,
      transferAmountCents: 4370,
      shippingRateName: 'Express Courier',
      shippingSpeed: 'EXPRESS',
      shippingMinDays: 1,
      shippingMaxDays: 3,
      trackingCarrier: 'UPS',
      trackingNumber: '1Z999AA10123456784',
      shippedAt,
      deliveredAt,
      cancelledReason: null,
      placedAt,
      createdAt: shopOrderCreatedAt,
    });
    const item = await createOrderItem({
      shopOrderId: shopOrder.id,
      productId: product.id,
      variantId,
      titleSnapshot: 'Woven Basket',
      variantLabelSnapshot: 'Size: large, Color: natural',
      imageUrlSnapshot: imageUrl,
      unitPriceCents: 2100,
      quantity: 2,
      createdAt: itemCreatedAt,
    });
    const event = await createShopOrderEvent({
      shopOrderId: shopOrder.id,
      type: 'DELIVERED',
      message: 'Delivered to the buyer.',
      createdAt: eventCreatedAt,
    });

    const detail = await getBuyerOrder(buyer.id, order.id);

    expect(detail).toEqual({
      id: order.id,
      orderNumber: order.orderNumber,
      status: 'PAID',
      currency: 'USD',
      subtotalCents: 4200,
      shippingCents: 800,
      totalCents: 5000,
      receiptEmail,
      paymentBrand: 'visa',
      paymentLast4: '4242',
      shipToName: 'Ada Lovelace',
      shipToLine1: '42 Analytical Engine Way',
      shipToLine2: 'Suite 7',
      shipToCity: 'Portland',
      shipToRegion: 'OR',
      shipToPostalCode: '97201',
      shipToCountry: 'US',
      shipToPhone: '+1-503-555-0100',
      placedAt,
      createdAt,
      shopOrders: [
        {
          id: shopOrder.id,
          shopId: shop.id,
          status: 'DELIVERED',
          subtotalCents: 4200,
          shippingCents: 800,
          shippingRateName: 'Express Courier',
          shippingSpeed: 'EXPRESS',
          shippingMinDays: 1,
          shippingMaxDays: 3,
          trackingCarrier: 'UPS',
          trackingNumber: '1Z999AA10123456784',
          shippedAt,
          deliveredAt,
          cancelledReason: null,
          placedAt,
          createdAt: shopOrderCreatedAt,
          shop: { id: shop.id, name: shop.name, slug: shop.slug },
          items: [
            {
              id: item.id,
              productId: product.id,
              variantId,
              titleSnapshot: 'Woven Basket',
              variantLabelSnapshot: 'Size: large, Color: natural',
              imageUrlSnapshot: imageUrl,
              unitPriceCents: 2100,
              quantity: 2,
              lineTotalCents: 4200,
              createdAt: itemCreatedAt,
              reviewId: null,
              reviewable: true,
            },
          ],
          events: [
            {
              id: event.id,
              type: 'DELIVERED',
              message: 'Delivered to the buyer.',
              createdAt: eventCreatedAt,
            },
          ],
        },
      ],
      refunds: [],
    });
  });

  it('maps an unplaced order’s absent values to null and its missing shop orders and refunds to empty lists', async () => {
    const buyer = await newBuyer();
    const receiptEmail = `unplaced-${randomUUID()}@example.com`;
    const createdAt = new Date('2024-08-01T00:00:00.000Z');

    const order = await createOrder({
      buyerId: buyer.id,
      orderNumber: uniqueToken('ORD'),
      status: 'AWAITING_PAYMENT',
      currency: 'USD',
      subtotalCents: 1500,
      shippingCents: 0,
      totalCents: 1500,
      receiptEmail,
      paymentBrand: null,
      paymentLast4: null,
      shipToLine2: null,
      shipToPhone: null,
      placedAt: null,
      createdAt,
    });

    const detail = await getBuyerOrder(buyer.id, order.id);

    expect(detail.status).toBe('AWAITING_PAYMENT');
    expect(detail.receiptEmail).toBe(receiptEmail);
    expect(detail.placedAt).toBeNull();
    expect(detail.paymentBrand).toBeNull();
    expect(detail.paymentLast4).toBeNull();
    expect(detail.shipToLine2).toBeNull();
    expect(detail.shipToPhone).toBeNull();
    expect(detail.shopOrders).toEqual([]);
    expect(detail.refunds).toEqual([]);
  });

  it('orders shop orders, items and timeline events oldest first, breaking timestamp ties by id', async () => {
    const buyer = await newBuyer();
    const shopA = await newShop('Tie A');
    const shopB = await newShop('Tie B');
    const shopC = await newShop('Later C');
    const order = await createOrder({
      buyerId: buyer.id,
      orderNumber: uniqueToken('ORD'),
      createdAt: new Date('2024-09-01T00:00:00.000Z'),
    });

    const shopOrderTie = orderedIds();
    const tiedEarlierShopOrder = await createShopOrder({
      orderId: order.id,
      shopId: shopA.id,
      id: shopOrderTie.first,
      createdAt: new Date('2024-09-01T00:00:01.000Z'),
    });
    const tiedLaterShopOrder = await createShopOrder({
      orderId: order.id,
      shopId: shopB.id,
      id: shopOrderTie.second,
      createdAt: new Date('2024-09-01T00:00:01.000Z'),
    });
    const laterShopOrder = await createShopOrder({
      orderId: order.id,
      shopId: shopC.id,
      createdAt: new Date('2024-09-01T00:00:02.000Z'),
    });

    const eventTie = orderedIds();
    const tiedEarlierEvent = await createShopOrderEvent({
      shopOrderId: tiedEarlierShopOrder.id,
      id: eventTie.first,
      type: 'PLACED',
      createdAt: new Date('2024-09-01T00:01:00.000Z'),
    });
    const tiedLaterEvent = await createShopOrderEvent({
      shopOrderId: tiedEarlierShopOrder.id,
      id: eventTie.second,
      type: 'SHIPPED',
      message: 'Handed to the carrier.',
      createdAt: new Date('2024-09-01T00:01:00.000Z'),
    });
    const laterEvent = await createShopOrderEvent({
      shopOrderId: tiedEarlierShopOrder.id,
      type: 'DELIVERED',
      createdAt: new Date('2024-09-01T00:02:00.000Z'),
    });

    const itemTie = orderedIds();
    const tiedEarlierItem = await createOrderItem({
      shopOrderId: tiedLaterShopOrder.id,
      id: itemTie.first,
      titleSnapshot: 'First tied item',
      createdAt: new Date('2024-09-01T00:00:10.000Z'),
    });
    const tiedLaterItem = await createOrderItem({
      shopOrderId: tiedLaterShopOrder.id,
      id: itemTie.second,
      titleSnapshot: 'Second tied item',
      createdAt: new Date('2024-09-01T00:00:10.000Z'),
    });
    const laterItem = await createOrderItem({
      shopOrderId: tiedLaterShopOrder.id,
      titleSnapshot: 'Later item',
      createdAt: new Date('2024-09-01T00:00:20.000Z'),
    });

    const detail = await getBuyerOrder(buyer.id, order.id);

    expect(detail.shopOrders.map((shopOrder) => shopOrder.id)).toEqual([
      tiedEarlierShopOrder.id,
      tiedLaterShopOrder.id,
      laterShopOrder.id,
    ]);
    expect(detail.shopOrders[0]?.events.map((event) => event.id)).toEqual([
      tiedEarlierEvent.id,
      tiedLaterEvent.id,
      laterEvent.id,
    ]);
    expect(detail.shopOrders[0]?.events[0]).toEqual({
      id: tiedEarlierEvent.id,
      type: 'PLACED',
      message: null,
      createdAt: new Date('2024-09-01T00:01:00.000Z'),
    });
    expect(detail.shopOrders[1]?.items.map((item) => item.id)).toEqual([
      tiedEarlierItem.id,
      tiedLaterItem.id,
      laterItem.id,
    ]);
  });

  it('marks an item reviewable only when its shop order is delivered and no review exists for it', async () => {
    const buyer = await newBuyer();
    const deliveredShop = await newShop('Delivered');
    const shippedShop = await newShop('Shipped');
    const product = await createProduct({ shopId: deliveredShop.id, categoryId: category.id });
    const order = await createOrder({
      buyerId: buyer.id,
      orderNumber: uniqueToken('ORD'),
      createdAt: new Date('2024-10-01T00:00:00.000Z'),
    });
    const deliveredShopOrder = await createShopOrder({
      orderId: order.id,
      shopId: deliveredShop.id,
      status: 'DELIVERED',
      createdAt: new Date('2024-10-01T00:00:01.000Z'),
    });
    const shippedShopOrder = await createShopOrder({
      orderId: order.id,
      shopId: shippedShop.id,
      status: 'SHIPPED',
      createdAt: new Date('2024-10-01T00:00:02.000Z'),
    });

    const unreviewed = await createOrderItem({
      shopOrderId: deliveredShopOrder.id,
      productId: product.id,
      titleSnapshot: 'Unreviewed delivered item',
      createdAt: new Date('2024-10-01T00:00:03.000Z'),
    });
    const reviewed = await createOrderItem({
      shopOrderId: deliveredShopOrder.id,
      productId: product.id,
      titleSnapshot: 'Reviewed delivered item',
      createdAt: new Date('2024-10-01T00:00:04.000Z'),
    });
    const undelivered = await createOrderItem({
      shopOrderId: shippedShopOrder.id,
      productId: product.id,
      titleSnapshot: 'Undelivered item',
      createdAt: new Date('2024-10-01T00:00:05.000Z'),
    });

    const review = await testDb.review.create({
      data: {
        productId: product.id,
        shopId: deliveredShop.id,
        orderItemId: reviewed.id,
        authorId: buyer.id,
        rating: 5,
        body: 'Beautifully made and arrived carefully packed.',
      },
    });

    const detail = await getBuyerOrder(buyer.id, order.id);

    const deliveredItems = detail.shopOrders[0]?.items ?? [];
    expect(deliveredItems.map((item) => item.id)).toEqual([unreviewed.id, reviewed.id]);
    expect(deliveredItems[0]).toMatchObject({
      id: unreviewed.id,
      reviewId: null,
      reviewable: true,
    });
    expect(deliveredItems[1]).toMatchObject({
      id: reviewed.id,
      reviewId: review.id,
      reviewable: false,
    });
    expect(detail.shopOrders[1]?.items[0]).toMatchObject({
      id: undelivered.id,
      reviewId: null,
      reviewable: false,
    });
  });

  it('returns refunds oldest first, distinguishing an order-level refund from a shop-order refund', async () => {
    const buyer = await newBuyer();
    const shop = await newShop('Refund Atelier');
    const order = await createOrder({
      buyerId: buyer.id,
      orderNumber: uniqueToken('ORD'),
      status: 'REFUNDED',
      subtotalCents: 3000,
      shippingCents: 500,
      totalCents: 3500,
      createdAt: new Date('2024-11-01T00:00:00.000Z'),
    });
    const shopOrder = await createShopOrder({
      orderId: order.id,
      shopId: shop.id,
      status: 'REFUNDED',
      createdAt: new Date('2024-11-01T00:00:01.000Z'),
    });

    const tie = orderedIds();
    const stockConflictRefundId = `re_stock_${randomUUID()}`;
    const disputeRefundId = `re_dispute_${randomUUID()}`;
    const goodwillRefundId = `re_goodwill_${randomUUID()}`;
    const tiedCreatedAt = new Date('2024-11-01T00:00:02.000Z');

    const stockConflict = await createRefund({
      orderId: order.id,
      shopOrderId: null,
      id: tie.first,
      amountCents: 3500,
      reason: 'STOCK_CONFLICT',
      stripeRefundId: stockConflictRefundId,
      createdById: null,
      createdAt: tiedCreatedAt,
    });
    const dispute = await createRefund({
      orderId: order.id,
      shopOrderId: shopOrder.id,
      id: tie.second,
      amountCents: 2000,
      reason: 'Dispute resolved',
      stripeRefundId: disputeRefundId,
      createdById: null,
      createdAt: tiedCreatedAt,
    });
    const goodwill = await createRefund({
      orderId: order.id,
      shopOrderId: shopOrder.id,
      amountCents: 1500,
      reason: 'Goodwill',
      stripeRefundId: goodwillRefundId,
      createdAt: new Date('2024-11-01T00:00:03.000Z'),
    });

    const detail = await getBuyerOrder(buyer.id, order.id);

    expect(detail.refunds).toEqual([
      {
        id: stockConflict.id,
        shopOrderId: null,
        amountCents: 3500,
        reason: 'STOCK_CONFLICT',
        stripeRefundId: stockConflictRefundId,
        createdAt: tiedCreatedAt,
      },
      {
        id: dispute.id,
        shopOrderId: shopOrder.id,
        amountCents: 2000,
        reason: 'Dispute resolved',
        stripeRefundId: disputeRefundId,
        createdAt: tiedCreatedAt,
      },
      {
        id: goodwill.id,
        shopOrderId: shopOrder.id,
        amountCents: 1500,
        reason: 'Goodwill',
        stripeRefundId: goodwillRefundId,
        createdAt: new Date('2024-11-01T00:00:03.000Z'),
      },
    ]);
  });

  it('raises OwnershipError for another buyer’s order and for an order id that does not exist', async () => {
    const owner = await newBuyer();
    const stranger = await newBuyer();
    const order = await createOrder({
      buyerId: owner.id,
      orderNumber: uniqueToken('ORD'),
      createdAt: new Date('2024-12-01T00:00:00.000Z'),
    });

    await expectOwnershipDenied(getBuyerOrder(stranger.id, order.id));
    await expectOwnershipDenied(getBuyerOrder(owner.id, randomUUID()));
  });
});
