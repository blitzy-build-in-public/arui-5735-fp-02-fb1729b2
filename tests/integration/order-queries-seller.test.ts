// Integration suite for the seller-side and cross-domain order read module
// (src/server/orders/queries.ts): `listShopOrders`, `getShopOrder`,
// `getShopOrderForBuyer` and `getOrderItemForBuyer`.
//
// Every one of them is a PostgreSQL read — a shop- or buyer-scoped `where` carrying the
// ownership filter inside the query, skip/take pagination beside a matching count, nested
// ordering with an `id` tie-break, a `_count` aggregate over order items and a nullable
// one-to-one transfer — which is why the assertions run against the real database. Each
// test creates only its own rows with unique ids, addresses and tokens and scopes every
// assertion to them: nothing is truncated, because sibling suites share this database.

import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

import { randomUUID } from 'node:crypto';

import type { Prisma, Shop, ShopOrderStatus, User } from '@prisma/client';

import { OwnershipError } from '@/lib/errors';
import {
  ORDERS_PAGE_SIZE,
  getOrderItemForBuyer,
  getShopOrder,
  getShopOrderForBuyer,
  listShopOrders,
} from '@/server/orders/queries';

import { testDb } from '../support/db';
import {
  createOrder,
  createOrderItem,
  createProduct,
  createSellerTransfer,
  createShop,
  createShopOrder,
  createShopOrderEvent,
  createUser,
} from '../support/factories';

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

/** Creates a shop with an explicit name and slug, both unique to this call. */
async function newShop(name: string): Promise<Shop> {
  const token = randomUUID();
  return createShop({ name: `${name} ${token}`, slug: `shop-${token}` });
}

/** Creates a user whose rows no other test shares, because every query scopes by owner id. */
async function newUser(overrides: Partial<Prisma.UserUncheckedCreateInput> = {}): Promise<User> {
  return createUser(overrides);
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

afterAll(async () => {
  await testDb.$disconnect();
});

describe('listShopOrders', () => {
  it('returns only the calling shop’s orders, newest first, breaking a timestamp tie by id descending', async () => {
    const shop = await newShop('List Atelier');
    const otherShop = await newShop('Foreign Atelier');

    const oldest = await createShopOrder({
      shopId: shop.id,
      status: 'CANCELLED',
      createdAt: new Date('2024-03-01T10:00:00.000Z'),
    });
    const tie = orderedIds();
    const tiedEarlierId = await createShopOrder({
      shopId: shop.id,
      id: tie.first,
      createdAt: new Date('2024-03-02T10:00:00.000Z'),
    });
    const tiedLaterId = await createShopOrder({
      shopId: shop.id,
      id: tie.second,
      createdAt: new Date('2024-03-02T10:00:00.000Z'),
    });
    const foreign = await createShopOrder({
      shopId: otherShop.id,
      createdAt: new Date('2024-03-03T10:00:00.000Z'),
    });

    const page = await listShopOrders(shop.id);

    expect(page.page).toBe(1);
    expect(page.total).toBe(3);
    expect(page.pageCount).toBe(1);
    expect(page.items.map((shopOrder) => shopOrder.id)).toEqual([
      tiedLaterId.id,
      tiedEarlierId.id,
      oldest.id,
    ]);
    expect(page.items.map((shopOrder) => shopOrder.id)).not.toContain(foreign.id);
  });

  it('narrows the list to one ShopOrderStatus and returns every status when none is requested', async () => {
    const shop = await newShop('Status Atelier');
    const otherShop = await newShop('Status Foreign Atelier');
    const statuses: ShopOrderStatus[] = ['PENDING', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'REFUNDED'];

    const created: Array<{ status: ShopOrderStatus; id: string }> = [];
    for (const [index, status] of statuses.entries()) {
      const shopOrder = await createShopOrder({
        shopId: shop.id,
        status,
        createdAt: new Date(Date.UTC(2024, 5, 1, 0, index, 0)),
      });
      created.push({ status, id: shopOrder.id });
    }
    const foreignShipped = await createShopOrder({
      shopId: otherShop.id,
      status: 'SHIPPED',
      createdAt: new Date('2024-06-02T00:00:00.000Z'),
    });

    const all = await listShopOrders(shop.id);
    expect(all.total).toBe(5);
    expect(all.items).toHaveLength(5);
    expect(all.items.map((shopOrder) => shopOrder.status).sort()).toEqual([...statuses].sort());
    expect(all.items.map((shopOrder) => shopOrder.id)).not.toContain(foreignShipped.id);

    for (const { status, id } of created) {
      const filtered = await listShopOrders(shop.id, { status });
      expect(filtered.total).toBe(1);
      expect(filtered.pageCount).toBe(1);
      expect(filtered.items.map((shopOrder) => shopOrder.id)).toEqual([id]);
      expect(filtered.items[0]?.status).toBe(status);
    }
  });

  it('pages a shop’s orders by ORDERS_PAGE_SIZE, reporting the total and the page count', async () => {
    const shop = await newShop('Paginated Atelier');
    const oldest = await createShopOrder({
      shopId: shop.id,
      createdAt: new Date(Date.UTC(2024, 4, 1, 0, 0, 0)),
    });
    for (let index = 1; index <= 12; index += 1) {
      await createShopOrder({
        shopId: shop.id,
        createdAt: new Date(Date.UTC(2024, 4, 1, 0, index, 0)),
      });
    }

    expect(ORDERS_PAGE_SIZE).toBe(12);

    const firstPage = await listShopOrders(shop.id);
    expect(firstPage.page).toBe(1);
    expect(firstPage.total).toBe(13);
    expect(firstPage.pageCount).toBe(2);
    expect(firstPage.items).toHaveLength(12);
    // The 13th, oldest order is the one that spills onto page 2.
    expect(firstPage.items.map((shopOrder) => shopOrder.id)).not.toContain(oldest.id);

    const secondPage = await listShopOrders(shop.id, { page: 2 });
    expect(secondPage.page).toBe(2);
    expect(secondPage.total).toBe(13);
    expect(secondPage.pageCount).toBe(2);
    expect(secondPage.items.map((shopOrder) => shopOrder.id)).toEqual([oldest.id]);
  });

  it('reports a shop with no orders yet as page 1 of 1 with a zero total', async () => {
    const shop = await newShop('Empty Atelier');

    const page = await listShopOrders(shop.id);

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
    const shop = await newShop('Page Normalisation Atelier');
    const newer = await createShopOrder({
      shopId: shop.id,
      createdAt: new Date('2024-05-02T00:00:00.000Z'),
    });
    const older = await createShopOrder({
      shopId: shop.id,
      createdAt: new Date('2024-05-01T00:00:00.000Z'),
    });

    const page = await listShopOrders(shop.id, { page: requestedPage });

    expect(page.page).toBe(1);
    expect(page.total).toBe(2);
    expect(page.items.map((shopOrder) => shopOrder.id)).toEqual([newer.id, older.id]);
  });

  it('maps every summary field, the item count and the seller transfer of each shop order', async () => {
    const shop = await newShop('Summary Atelier');
    const placedAt = new Date('2024-06-01T11:00:30.000Z');
    const createdAt = new Date('2024-06-01T11:00:00.000Z');
    const shippedAt = new Date('2024-06-02T08:00:00.000Z');
    const deliveredAt = new Date('2024-06-05T15:30:00.000Z');

    const transferred = await createShopOrder({
      shopId: shop.id,
      status: 'DELIVERED',
      subtotalCents: 4200,
      shippingCents: 800,
      platformFeeBps: 1200,
      platformFeeCents: 504,
      transferAmountCents: 4496,
      placedAt,
      createdAt,
      shippedAt,
      deliveredAt,
      trackingCarrier: 'UPS',
      trackingNumber: '1Z999AA10123456784',
      shipToName: 'Ada Lovelace',
      shipToCity: 'Portland',
      shipToRegion: 'OR',
      shipToCountry: 'US',
    });
    await createOrderItem({
      shopOrderId: transferred.id,
      unitPriceCents: 1500,
      quantity: 2,
      lineTotalCents: 3000,
    });
    await createOrderItem({
      shopOrderId: transferred.id,
      unitPriceCents: 1200,
      quantity: 1,
      lineTotalCents: 1200,
    });
    await createSellerTransfer({
      shopOrderId: transferred.id,
      shopId: shop.id,
      amountCents: 4496,
      currency: 'USD',
      status: 'TRANSFERRED',
      transferGroup: uniqueToken('group'),
    });

    const untransferred = await createShopOrder({
      shopId: shop.id,
      status: 'PENDING',
      subtotalCents: 1500,
      shippingCents: 0,
      platformFeeBps: 1200,
      platformFeeCents: 180,
      transferAmountCents: 1320,
      placedAt: null,
      createdAt: new Date('2024-06-02T00:00:00.000Z'),
      shippedAt: null,
      deliveredAt: null,
      trackingCarrier: null,
      trackingNumber: null,
      shipToName: 'Grace Hopper',
      shipToCity: 'Arlington',
      shipToRegion: 'VA',
      shipToCountry: 'US',
    });

    const page = await listShopOrders(shop.id);

    expect(page.total).toBe(2);
    expect(page.items).toEqual([
      {
        id: untransferred.id,
        orderId: untransferred.orderId,
        status: 'PENDING',
        subtotalCents: 1500,
        shippingCents: 0,
        platformFeeBps: 1200,
        platformFeeCents: 180,
        transferAmountCents: 1320,
        placedAt: null,
        createdAt: new Date('2024-06-02T00:00:00.000Z'),
        shippedAt: null,
        deliveredAt: null,
        trackingCarrier: null,
        trackingNumber: null,
        shipToName: 'Grace Hopper',
        shipToCity: 'Arlington',
        shipToRegion: 'VA',
        shipToCountry: 'US',
        itemCount: 0,
        sellerTransfer: null,
      },
      {
        id: transferred.id,
        orderId: transferred.orderId,
        status: 'DELIVERED',
        subtotalCents: 4200,
        shippingCents: 800,
        platformFeeBps: 1200,
        platformFeeCents: 504,
        transferAmountCents: 4496,
        placedAt,
        createdAt,
        shippedAt,
        deliveredAt,
        trackingCarrier: 'UPS',
        trackingNumber: '1Z999AA10123456784',
        shipToName: 'Ada Lovelace',
        shipToCity: 'Portland',
        shipToRegion: 'OR',
        shipToCountry: 'US',
        itemCount: 2,
        sellerTransfer: { status: 'TRANSFERRED', amountCents: 4496 },
      },
    ]);
  });
});

describe('getShopOrder', () => {
  it('returns the owning shop’s full detail with ordered items, timeline events and the payout row', async () => {
    const shop = await newShop('Detail Atelier');
    const product = await createProduct({ shopId: shop.id });
    const placedAt = new Date('2024-07-01T09:00:30.000Z');
    const createdAt = new Date('2024-07-01T09:00:01.000Z');
    const shippedAt = new Date('2024-07-02T08:00:00.000Z');
    const deliveredAt = new Date('2024-07-05T15:30:00.000Z');
    const transferredAt = new Date('2024-07-02T08:05:00.000Z');
    const reversedAt = new Date('2024-07-06T12:00:00.000Z');
    const variantId = `variant-${randomUUID()}`;
    const imageUrl =
      'https://res.cloudinary.com/placeholder-cloud/image/upload/f_auto,q_auto,c_fill,w_800/woven-basket.jpg';
    const transferGroup = uniqueToken('group');
    const stripeTransferId = `tr_${randomUUID()}`;

    const order = await createOrder({
      orderNumber: uniqueToken('ORD'),
      status: 'REFUNDED',
      placedAt,
      createdAt: new Date('2024-07-01T09:00:00.000Z'),
    });
    const shopOrder = await createShopOrder({
      orderId: order.id,
      shopId: shop.id,
      status: 'REFUNDED',
      subtotalCents: 4900,
      shippingCents: 800,
      platformFeeBps: 1200,
      platformFeeCents: 588,
      transferAmountCents: 5112,
      shippingRateName: 'Express Courier',
      shippingSpeed: 'EXPRESS',
      shippingMinDays: 1,
      shippingMaxDays: 3,
      shipToName: 'Ada Lovelace',
      shipToLine1: '42 Analytical Engine Way',
      shipToLine2: 'Suite 7',
      shipToCity: 'Portland',
      shipToRegion: 'OR',
      shipToPostalCode: '97201',
      shipToCountry: 'US',
      shipToPhone: '+1-503-555-0100',
      trackingCarrier: 'UPS',
      trackingNumber: '1Z999AA10123456784',
      shippedAt,
      deliveredAt,
      cancelledReason: null,
      placedAt,
      createdAt,
    });

    const itemTie = orderedIds();
    const itemCreatedAt = new Date('2024-07-01T09:00:02.000Z');
    const laterItemCreatedAt = new Date('2024-07-01T09:00:03.000Z');
    const tiedEarlierItem = await createOrderItem({
      shopOrderId: shopOrder.id,
      id: itemTie.first,
      productId: product.id,
      variantId,
      titleSnapshot: 'Woven Basket',
      variantLabelSnapshot: 'Size: large, Color: natural',
      imageUrlSnapshot: imageUrl,
      unitPriceCents: 1500,
      quantity: 2,
      lineTotalCents: 3000,
      createdAt: itemCreatedAt,
    });
    const tiedLaterItem = await createOrderItem({
      shopOrderId: shopOrder.id,
      id: itemTie.second,
      productId: product.id,
      variantId,
      titleSnapshot: 'Ceramic Mug',
      variantLabelSnapshot: 'Size: m, Color: blue',
      imageUrlSnapshot: null,
      unitPriceCents: 1200,
      quantity: 1,
      lineTotalCents: 1200,
      createdAt: itemCreatedAt,
    });
    const laterItem = await createOrderItem({
      shopOrderId: shopOrder.id,
      productId: product.id,
      variantId,
      titleSnapshot: 'Linen Tea Towel',
      variantLabelSnapshot: 'Size: m, Color: sand',
      imageUrlSnapshot: imageUrl,
      unitPriceCents: 700,
      quantity: 1,
      lineTotalCents: 700,
      createdAt: laterItemCreatedAt,
    });

    const eventTie = orderedIds();
    const eventCreatedAt = new Date('2024-07-01T09:01:00.000Z');
    const laterEventCreatedAt = new Date('2024-07-05T15:31:00.000Z');
    const tiedEarlierEvent = await createShopOrderEvent({
      shopOrderId: shopOrder.id,
      id: eventTie.first,
      type: 'PLACED',
      message: null,
      createdAt: eventCreatedAt,
    });
    const tiedLaterEvent = await createShopOrderEvent({
      shopOrderId: shopOrder.id,
      id: eventTie.second,
      type: 'SHIPPED',
      message: 'Handed to the carrier.',
      createdAt: eventCreatedAt,
    });
    const laterEvent = await createShopOrderEvent({
      shopOrderId: shopOrder.id,
      type: 'DELIVERED',
      message: 'Delivered to the buyer.',
      createdAt: laterEventCreatedAt,
    });

    const transfer = await createSellerTransfer({
      shopOrderId: shopOrder.id,
      shopId: shop.id,
      amountCents: 5112,
      currency: 'USD',
      status: 'REVERSED',
      transferGroup,
      stripeTransferId,
      lastTransferError: 'First reversal attempt failed: insufficient available balance.',
      transferredAt,
      reversedAt,
    });

    const detail = await getShopOrder(shop.id, shopOrder.id);

    expect(detail).toEqual({
      id: shopOrder.id,
      orderId: order.id,
      shopId: shop.id,
      status: 'REFUNDED',
      subtotalCents: 4900,
      shippingCents: 800,
      platformFeeBps: 1200,
      platformFeeCents: 588,
      transferAmountCents: 5112,
      shippingRateName: 'Express Courier',
      shippingSpeed: 'EXPRESS',
      shippingMinDays: 1,
      shippingMaxDays: 3,
      shipToName: 'Ada Lovelace',
      shipToLine1: '42 Analytical Engine Way',
      shipToLine2: 'Suite 7',
      shipToCity: 'Portland',
      shipToRegion: 'OR',
      shipToPostalCode: '97201',
      shipToCountry: 'US',
      shipToPhone: '+1-503-555-0100',
      trackingCarrier: 'UPS',
      trackingNumber: '1Z999AA10123456784',
      shippedAt,
      deliveredAt,
      cancelledReason: null,
      placedAt,
      createdAt,
      items: [
        {
          id: tiedEarlierItem.id,
          productId: product.id,
          variantId,
          titleSnapshot: 'Woven Basket',
          variantLabelSnapshot: 'Size: large, Color: natural',
          imageUrlSnapshot: imageUrl,
          unitPriceCents: 1500,
          quantity: 2,
          lineTotalCents: 3000,
          createdAt: itemCreatedAt,
        },
        {
          id: tiedLaterItem.id,
          productId: product.id,
          variantId,
          titleSnapshot: 'Ceramic Mug',
          variantLabelSnapshot: 'Size: m, Color: blue',
          imageUrlSnapshot: null,
          unitPriceCents: 1200,
          quantity: 1,
          lineTotalCents: 1200,
          createdAt: itemCreatedAt,
        },
        {
          id: laterItem.id,
          productId: product.id,
          variantId,
          titleSnapshot: 'Linen Tea Towel',
          variantLabelSnapshot: 'Size: m, Color: sand',
          imageUrlSnapshot: imageUrl,
          unitPriceCents: 700,
          quantity: 1,
          lineTotalCents: 700,
          createdAt: laterItemCreatedAt,
        },
      ],
      events: [
        {
          id: tiedEarlierEvent.id,
          type: 'PLACED',
          message: null,
          createdAt: eventCreatedAt,
        },
        {
          id: tiedLaterEvent.id,
          type: 'SHIPPED',
          message: 'Handed to the carrier.',
          createdAt: eventCreatedAt,
        },
        {
          id: laterEvent.id,
          type: 'DELIVERED',
          message: 'Delivered to the buyer.',
          createdAt: laterEventCreatedAt,
        },
      ],
      sellerTransfer: {
        status: 'REVERSED',
        amountCents: 5112,
        currency: 'USD',
        transferGroup,
        stripeTransferId,
        lastTransferError: 'First reversal attempt failed: insufficient available balance.',
        transferredAt,
        reversedAt,
      },
    });
    expect(detail.sellerTransfer?.stripeTransferId).toBe(transfer.stripeTransferId);
  });

  it('maps absent optional values to null, an empty order to empty lists and a missing payout row to null', async () => {
    const shop = await newShop('Bare Detail Atelier');
    const placedAt = new Date('2024-08-01T00:00:00.000Z');
    const createdAt = new Date('2024-08-01T00:00:01.000Z');

    const cancelled = await createShopOrder({
      shopId: shop.id,
      status: 'CANCELLED',
      subtotalCents: 1500,
      shippingCents: 0,
      platformFeeBps: 1200,
      platformFeeCents: 180,
      transferAmountCents: 1320,
      shippingRateName: 'Standard Shipping',
      shippingSpeed: 'STANDARD',
      shippingMinDays: 3,
      shippingMaxDays: 7,
      shipToName: 'Grace Hopper',
      shipToLine1: '1 Compiler Court',
      shipToLine2: null,
      shipToCity: 'Arlington',
      shipToRegion: 'VA',
      shipToPostalCode: '22201',
      shipToCountry: 'US',
      shipToPhone: null,
      trackingCarrier: null,
      trackingNumber: null,
      shippedAt: null,
      deliveredAt: null,
      cancelledReason: 'Out of stock at fulfilment.',
      placedAt,
      createdAt,
    });

    const pendingTransferGroup = uniqueToken('group');
    const pendingTransferShopOrder = await createShopOrder({
      shopId: shop.id,
      status: 'PENDING',
      subtotalCents: 2500,
      shippingCents: 500,
      platformFeeBps: 1500,
      platformFeeCents: 375,
      transferAmountCents: 2625,
      shippingRateName: 'Standard Shipping',
      shippingSpeed: 'STANDARD',
      shippingMinDays: 3,
      shippingMaxDays: 7,
      shipToName: 'Grace Hopper',
      shipToLine1: '1 Compiler Court',
      shipToLine2: 'Unit 2',
      shipToCity: 'Arlington',
      shipToRegion: 'VA',
      shipToPostalCode: '22201',
      shipToCountry: 'US',
      shipToPhone: '+1-703-555-0100',
      trackingCarrier: null,
      trackingNumber: null,
      shippedAt: null,
      deliveredAt: null,
      cancelledReason: null,
      placedAt,
      createdAt: new Date('2024-08-02T00:00:01.000Z'),
    });
    await createSellerTransfer({
      shopOrderId: pendingTransferShopOrder.id,
      shopId: shop.id,
      amountCents: 2625,
      currency: 'USD',
      status: 'PENDING',
      transferGroup: pendingTransferGroup,
      stripeTransferId: null,
      lastTransferError: null,
      transferredAt: null,
      reversedAt: null,
    });

    const cancelledDetail = await getShopOrder(shop.id, cancelled.id);

    expect(cancelledDetail.shipToLine2).toBeNull();
    expect(cancelledDetail.shipToPhone).toBeNull();
    expect(cancelledDetail.trackingCarrier).toBeNull();
    expect(cancelledDetail.trackingNumber).toBeNull();
    expect(cancelledDetail.shippedAt).toBeNull();
    expect(cancelledDetail.deliveredAt).toBeNull();
    expect(cancelledDetail.cancelledReason).toBe('Out of stock at fulfilment.');
    expect(cancelledDetail.placedAt).toEqual(placedAt);
    expect(cancelledDetail.createdAt).toEqual(createdAt);
    expect(cancelledDetail.items).toEqual([]);
    expect(cancelledDetail.events).toEqual([]);
    expect(cancelledDetail.sellerTransfer).toBeNull();

    const pendingDetail = await getShopOrder(shop.id, pendingTransferShopOrder.id);

    expect(pendingDetail.shipToLine2).toBe('Unit 2');
    expect(pendingDetail.shipToPhone).toBe('+1-703-555-0100');
    expect(pendingDetail.cancelledReason).toBeNull();
    expect(pendingDetail.sellerTransfer).toEqual({
      status: 'PENDING',
      amountCents: 2625,
      currency: 'USD',
      transferGroup: pendingTransferGroup,
      stripeTransferId: null,
      lastTransferError: null,
      transferredAt: null,
      reversedAt: null,
    });
  });

  it('raises OwnershipError for another shop’s order and for an order id that does not exist', async () => {
    const ownerShop = await newShop('Owner Atelier');
    const otherShop = await newShop('Other Atelier');
    const shopOrder = await createShopOrder({ shopId: ownerShop.id });

    await expectOwnershipDenied(getShopOrder(otherShop.id, shopOrder.id));
    await expectOwnershipDenied(getShopOrder(ownerShop.id, `unknown-${randomUUID()}`));

    expect((await getShopOrder(ownerShop.id, shopOrder.id)).id).toBe(shopOrder.id);
  });
});

describe('getShopOrderForBuyer', () => {
  it('returns the buyer’s own shop order with ordered items, timeline events and parent order state', async () => {
    const buyer = await newUser();
    const shop = await newShop('Buyer Detail Atelier');
    const product = await createProduct({ shopId: shop.id });
    const placedAt = new Date('2024-09-01T10:00:30.000Z');
    const createdAt = new Date('2024-09-01T10:00:01.000Z');
    const shippedAt = new Date('2024-09-02T09:00:00.000Z');
    const deliveredAt = new Date('2024-09-04T14:00:00.000Z');
    const variantId = `variant-${randomUUID()}`;
    const imageUrl =
      'https://res.cloudinary.com/placeholder-cloud/image/upload/f_auto,q_auto,c_fill,w_800/ceramic-vase.jpg';

    const order = await createOrder({
      buyerId: buyer.id,
      orderNumber: uniqueToken('ORD'),
      status: 'PARTIALLY_REFUNDED',
      placedAt,
      createdAt: new Date('2024-09-01T10:00:00.000Z'),
    });
    const shopOrder = await createShopOrder({
      orderId: order.id,
      shopId: shop.id,
      status: 'DELIVERED',
      subtotalCents: 3600,
      shippingCents: 600,
      platformFeeBps: 1200,
      platformFeeCents: 432,
      transferAmountCents: 3768,
      shippingRateName: 'Priority Courier',
      shippingSpeed: 'PRIORITY',
      shippingMinDays: 1,
      shippingMaxDays: 2,
      shipToName: 'Ada Lovelace',
      shipToLine1: '42 Analytical Engine Way',
      shipToLine2: null,
      shipToCity: 'Portland',
      shipToRegion: 'OR',
      shipToPostalCode: '97201',
      shipToCountry: 'US',
      shipToPhone: null,
      trackingCarrier: 'FedEx',
      trackingNumber: '7749 1234 5678',
      shippedAt,
      deliveredAt,
      cancelledReason: null,
      placedAt,
      createdAt,
    });

    const itemTie = orderedIds();
    const itemCreatedAt = new Date('2024-09-01T10:00:02.000Z');
    const tiedEarlierItem = await createOrderItem({
      shopOrderId: shopOrder.id,
      id: itemTie.first,
      productId: product.id,
      variantId,
      titleSnapshot: 'Ceramic Vase',
      variantLabelSnapshot: 'Size: large, Color: cream',
      imageUrlSnapshot: imageUrl,
      unitPriceCents: 1800,
      quantity: 2,
      lineTotalCents: 3600,
      createdAt: itemCreatedAt,
    });
    const tiedLaterItem = await createOrderItem({
      shopOrderId: shopOrder.id,
      id: itemTie.second,
      productId: product.id,
      variantId,
      titleSnapshot: 'Ceramic Bowl',
      variantLabelSnapshot: 'Size: m, Color: cream',
      imageUrlSnapshot: null,
      unitPriceCents: 900,
      quantity: 1,
      lineTotalCents: 900,
      createdAt: itemCreatedAt,
    });

    const eventTie = orderedIds();
    const eventCreatedAt = new Date('2024-09-02T09:00:01.000Z');
    const laterEventCreatedAt = new Date('2024-09-04T14:00:01.000Z');
    const tiedEarlierEvent = await createShopOrderEvent({
      shopOrderId: shopOrder.id,
      id: eventTie.first,
      type: 'PLACED',
      message: 'Order placed.',
      createdAt: eventCreatedAt,
    });
    const tiedLaterEvent = await createShopOrderEvent({
      shopOrderId: shopOrder.id,
      id: eventTie.second,
      type: 'SHIPPED',
      message: 'Handed to the carrier.',
      createdAt: eventCreatedAt,
    });
    const laterEvent = await createShopOrderEvent({
      shopOrderId: shopOrder.id,
      type: 'DELIVERED',
      message: null,
      createdAt: laterEventCreatedAt,
    });

    const detail = await getShopOrderForBuyer(buyer.id, shopOrder.id);

    expect(detail).toEqual({
      id: shopOrder.id,
      orderId: order.id,
      shopId: shop.id,
      status: 'DELIVERED',
      subtotalCents: 3600,
      shippingCents: 600,
      shippingRateName: 'Priority Courier',
      shippingSpeed: 'PRIORITY',
      shippingMinDays: 1,
      shippingMaxDays: 2,
      trackingCarrier: 'FedEx',
      trackingNumber: '7749 1234 5678',
      shippedAt,
      deliveredAt,
      cancelledReason: null,
      placedAt,
      createdAt,
      items: [
        {
          id: tiedEarlierItem.id,
          productId: product.id,
          variantId,
          titleSnapshot: 'Ceramic Vase',
          variantLabelSnapshot: 'Size: large, Color: cream',
          imageUrlSnapshot: imageUrl,
          unitPriceCents: 1800,
          quantity: 2,
          lineTotalCents: 3600,
          createdAt: itemCreatedAt,
        },
        {
          id: tiedLaterItem.id,
          productId: product.id,
          variantId,
          titleSnapshot: 'Ceramic Bowl',
          variantLabelSnapshot: 'Size: m, Color: cream',
          imageUrlSnapshot: null,
          unitPriceCents: 900,
          quantity: 1,
          lineTotalCents: 900,
          createdAt: itemCreatedAt,
        },
      ],
      events: [
        {
          id: tiedEarlierEvent.id,
          type: 'PLACED',
          message: 'Order placed.',
          createdAt: eventCreatedAt,
        },
        {
          id: tiedLaterEvent.id,
          type: 'SHIPPED',
          message: 'Handed to the carrier.',
          createdAt: eventCreatedAt,
        },
        {
          id: laterEvent.id,
          type: 'DELIVERED',
          message: null,
          createdAt: laterEventCreatedAt,
        },
      ],
      order: { id: order.id, status: 'PARTIALLY_REFUNDED' },
    });
  });

  it('raises OwnershipError for another buyer’s shop order and for a shop order id that does not exist', async () => {
    const owner = await newUser();
    const stranger = await newUser();
    const shop = await newShop('Buyer Ownership Atelier');
    const order = await createOrder({ buyerId: owner.id, orderNumber: uniqueToken('ORD') });
    const shopOrder = await createShopOrder({ orderId: order.id, shopId: shop.id });

    await expectOwnershipDenied(getShopOrderForBuyer(stranger.id, shopOrder.id));
    await expectOwnershipDenied(getShopOrderForBuyer(owner.id, `unknown-${randomUUID()}`));

    expect((await getShopOrderForBuyer(owner.id, shopOrder.id)).id).toBe(shopOrder.id);
  });
});

describe('getOrderItemForBuyer', () => {
  it('returns the buyer’s own purchased line with its snapshots and owning shop order', async () => {
    const buyer = await newUser();
    const shop = await newShop('Purchased Item Atelier');
    const product = await createProduct({ shopId: shop.id });
    const variantId = `variant-${randomUUID()}`;
    const imageUrl =
      'https://res.cloudinary.com/placeholder-cloud/image/upload/f_auto,q_auto,c_fill,w_800/woven-bowl.jpg';
    const createdAt = new Date('2024-10-01T08:00:05.000Z');

    const order = await createOrder({
      buyerId: buyer.id,
      orderNumber: uniqueToken('ORD'),
      status: 'PAID',
      createdAt: new Date('2024-10-01T08:00:00.000Z'),
    });
    const shopOrder = await createShopOrder({
      orderId: order.id,
      shopId: shop.id,
      status: 'SHIPPED',
      subtotalCents: 4200,
      shippingCents: 800,
      platformFeeBps: 1200,
      platformFeeCents: 504,
      transferAmountCents: 4496,
      createdAt: new Date('2024-10-01T08:00:01.000Z'),
    });
    const item = await createOrderItem({
      shopOrderId: shopOrder.id,
      productId: product.id,
      variantId,
      titleSnapshot: 'Woven Bowl',
      variantLabelSnapshot: 'Size: m, Color: ochre',
      imageUrlSnapshot: imageUrl,
      unitPriceCents: 2100,
      quantity: 2,
      lineTotalCents: 4200,
      createdAt,
    });

    const detail = await getOrderItemForBuyer(buyer.id, item.id);

    expect(detail).toEqual({
      id: item.id,
      shopOrderId: shopOrder.id,
      productId: product.id,
      variantId,
      titleSnapshot: 'Woven Bowl',
      variantLabelSnapshot: 'Size: m, Color: ochre',
      imageUrlSnapshot: imageUrl,
      unitPriceCents: 2100,
      quantity: 2,
      lineTotalCents: 4200,
      createdAt,
      shopOrder: { id: shopOrder.id, shopId: shop.id, status: 'SHIPPED' },
    });
  });

  it('raises OwnershipError for an item on another buyer’s order and for an item id that does not exist', async () => {
    const owner = await newUser();
    const stranger = await newUser();
    const shop = await newShop('Item Ownership Atelier');
    const order = await createOrder({ buyerId: owner.id, orderNumber: uniqueToken('ORD') });
    const shopOrder = await createShopOrder({ orderId: order.id, shopId: shop.id });
    const item = await createOrderItem({
      shopOrderId: shopOrder.id,
      titleSnapshot: 'Reserved Yarn',
      variantLabelSnapshot: 'Size: 100g, Color: indigo',
      unitPriceCents: 1800,
      quantity: 1,
      lineTotalCents: 1800,
    });

    await expectOwnershipDenied(getOrderItemForBuyer(stranger.id, item.id));
    await expectOwnershipDenied(getOrderItemForBuyer(owner.id, `unknown-${randomUUID()}`));

    expect((await getOrderItemForBuyer(owner.id, item.id)).id).toBe(item.id);
  });
});
