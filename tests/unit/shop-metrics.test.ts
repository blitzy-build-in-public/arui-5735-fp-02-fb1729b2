// Vitest's globals are enabled in `vitest.config.ts`, but tsconfig.json declares
// no `vitest/globals` types, so an unimported `describe` fails `tsc --noEmit`.
// The explicit import keeps the suite type-checked, as every suite here does.
import { afterAll, describe, expect, it, vi } from 'vitest';

// The query-driven half of the module reads PostgreSQL, so its Prisma client is
// pointed at the test client exactly as the integration suites do.
vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

import type { ShopOrder, ShopOrderStatus, TransferStatus } from '@prisma/client';

import { formatDayLabel } from '@/lib/format';
import {
  getDailyRevenue,
  getShopMetrics,
  toDailyRevenueSeries,
  type DailyRevenuePoint,
  type DailyRevenueRow,
  type ShopMetricsRange,
} from '@/server/analytics/shop-metrics';

import { testDb } from '../support/db';
import {
  createOrder,
  createOrderItem,
  createSellerTransfer,
  createShop,
  createShopOrder,
} from '../support/factories';

// Both halves of the seller analytics module are covered here. The gap filler is
// pure and deterministic, so it needs no database. The SQL bucketing by
// `date_trunc('day', "placedAt")`, its UTC midnight boundary, the bigint-to-number
// narrowing and the shop scoping are database behaviours, so `getDailyRevenue`
// and `getShopMetrics` run against the real PostgreSQL through the test client:
// a mocked Prisma client would only assert the arguments the module passed.

/** One UTC day in milliseconds, used to step a day key forward by calendar arithmetic. */
const MS_PER_DAY = 86_400_000;

/** The shape every bucket must carry, asserted in sorted order. */
const BUCKET_KEYS = ['day', 'label', 'orderCount', 'revenueCents'];

/** A mid-day UTC instant whose day window is fixed for every deterministic case. */
const WINDOW_NOW = new Date('2025-03-15T12:00:00Z');

/** The UTC day key (`YYYY-MM-DD`) of an instant, independent of the runner's time zone. */
function utcDayKey(instant: Date): string {
  return instant.toISOString().slice(0, 10);
}

/**
 * Builds the UTC-midnight instant for a day key — the instant the helper hands to
 * `formatDayLabel` when labelling that bucket.
 */
function utcMidnightOf(dayKey: string): Date {
  const [year, month, day] = dayKey.split('-').map(Number);
  if (year === undefined || month === undefined || day === undefined) {
    throw new Error(`expected a YYYY-MM-DD day key but received "${dayKey}"`);
  }
  return new Date(Date.UTC(year, month - 1, day));
}

/** Reads a bucket by position without an unchecked index access, failing loudly when it is absent. */
function bucketAt(series: readonly DailyRevenuePoint[], index: number): DailyRevenuePoint {
  const bucket = series[index];
  if (bucket === undefined) {
    throw new Error(`expected the revenue series to contain index ${index}`);
  }
  return bucket;
}

/** Reads the bucket for one UTC day key, failing loudly when the series does not cover that day. */
function bucketForDay(series: readonly DailyRevenuePoint[], dayKey: string): DailyRevenuePoint {
  const bucket = series.find((candidate) => candidate.day === dayKey);
  if (bucket === undefined) {
    throw new Error(`expected the revenue series to contain the day ${dayKey}`);
  }
  return bucket;
}

/** Asserts a bucket carries plain integer counts: never a bigint, never a numeric string. */
function expectPlainCounts(bucket: DailyRevenuePoint): void {
  for (const value of [bucket.revenueCents, bucket.orderCount]) {
    expect(typeof value).toBe('number');
    expect(Number.isSafeInteger(value)).toBe(true);
    expect(value).toBeGreaterThanOrEqual(0);
  }
}

/** Asserts every bucket is exactly one UTC calendar day after the one before it. */
function expectConsecutiveUtcDays(series: readonly DailyRevenuePoint[]): void {
  for (let index = 1; index < series.length; index += 1) {
    const previous = bucketAt(series, index - 1);
    const current = bucketAt(series, index);
    expect(previous.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(current.day).toBe(utcDayKey(new Date(utcMidnightOf(previous.day).getTime() + MS_PER_DAY)));
  }
}

describe('toDailyRevenueSeries dense window', () => {
  const rows: DailyRevenueRow[] = [
    { day: '2025-03-15', revenueCents: 1000, orderCount: 2 },
    { day: '2025-03-10', revenueCents: 500, orderCount: 1 },
  ];

  it('fills 30 buckets running from 29 days before now up to the UTC day of now', () => {
    const series = toDailyRevenueSeries(rows, 30, WINDOW_NOW);

    expect(series).toHaveLength(30);
    expect(bucketAt(series, 0).day).toBe('2025-02-14');
    expect(bucketAt(series, 29).day).toBe('2025-03-15');
    for (const bucket of series) {
      expect(bucket.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    expectConsecutiveUtcDays(series);
  });

  it('places each sparse row on its own day and zero-fills every other bucket', () => {
    const series = toDailyRevenueSeries(rows, 30, WINDOW_NOW);

    expect(series).toHaveLength(30);
    for (const bucket of series) {
      expectPlainCounts(bucket);
      if (bucket.day === '2025-03-15') {
        expect(bucket.revenueCents).toBe(1000);
        expect(bucket.orderCount).toBe(2);
      } else if (bucket.day === '2025-03-10') {
        expect(bucket.revenueCents).toBe(500);
        expect(bucket.orderCount).toBe(1);
      } else {
        expect(bucket.revenueCents).toBe(0);
        expect(bucket.orderCount).toBe(0);
      }
    }
  });

  it('zero-fills every bucket when the query returned no rows', () => {
    const series = toDailyRevenueSeries([], 30, WINDOW_NOW);

    expect(series).toHaveLength(30);
    expect(bucketAt(series, 0).day).toBe('2025-02-14');
    expect(bucketAt(series, 29).day).toBe('2025-03-15');
    expectConsecutiveUtcDays(series);
    for (const bucket of series) {
      expect(bucket.revenueCents).toBe(0);
      expect(bucket.orderCount).toBe(0);
      expectPlainCounts(bucket);
    }
  });

  it('returns buckets carrying exactly the day, label and both counts', () => {
    const series = toDailyRevenueSeries(rows, 30, WINDOW_NOW);

    for (const bucket of series) {
      expect(Object.keys(bucket).sort()).toEqual(BUCKET_KEYS);
    }
  });
});

describe('toDailyRevenueSeries labels', () => {
  it('labels each bucket with formatDayLabel of that bucket\'s UTC day', () => {
    const series = toDailyRevenueSeries(
      [{ day: '2025-03-15', revenueCents: 1000, orderCount: 2 }],
      30,
      WINDOW_NOW,
    );

    for (const bucket of series) {
      expect(bucket.label).toBe(formatDayLabel(utcMidnightOf(bucket.day)));
      expect(bucket.label.length).toBeGreaterThan(0);
      expect(bucket.label).not.toContain('Invalid');
    }
    expect(bucketForDay(series, '2025-03-15').label).toBe('Mar 15');
    expect(bucketForDay(series, '2025-02-14').label).toBe('Feb 14');
  });
});

describe('toDailyRevenueSeries numbers', () => {
  it('keeps large counts as plain numbers rather than bigints or strings', () => {
    const series = toDailyRevenueSeries(
      [{ day: '2025-03-15', revenueCents: 1_000_000_000, orderCount: 1_000_000 }],
      30,
      WINDOW_NOW,
    );
    const bucket = bucketForDay(series, '2025-03-15');

    expect(typeof bucket.revenueCents).not.toBe('bigint');
    expect(typeof bucket.revenueCents).not.toBe('string');
    expect(typeof bucket.orderCount).not.toBe('bigint');
    expect(typeof bucket.orderCount).not.toBe('string');
    expect(bucket.revenueCents).toBe(1_000_000_000);
    expect(bucket.orderCount).toBe(1_000_000);
    expectPlainCounts(bucket);
    for (const other of series) {
      expectPlainCounts(other);
    }
  });
});

describe('toDailyRevenueSeries purity', () => {
  it('leaves the input rows untouched and returns fresh bucket objects', () => {
    const input: DailyRevenueRow[] = [
      { day: '2025-03-15', revenueCents: 1000, orderCount: 2 },
      { day: '2025-03-10', revenueCents: 500, orderCount: 1 },
    ];
    const snapshot = structuredClone(input);

    const series = toDailyRevenueSeries(input, 30, WINDOW_NOW);

    expect(input).toEqual(snapshot);
    expect(input.map((row) => row.day)).toEqual(['2025-03-15', '2025-03-10']);
    expect(series).not.toBe(input);
    for (const bucket of series) {
      expect(bucket).not.toBe(input[0]);
      expect(bucket).not.toBe(input[1]);
    }
    expect(bucketForDay(series, '2025-03-15')).not.toBe(input[0]);
  });

  it('does not alias the row it read the counts from', () => {
    const row: DailyRevenueRow = { day: '2025-03-15', revenueCents: 1000, orderCount: 2 };

    const series = toDailyRevenueSeries([row], 30, WINDOW_NOW);
    const bucket = bucketForDay(series, '2025-03-15');

    expect(bucket).not.toBe(row);
    expect(Object.keys(bucket).sort()).toEqual(BUCKET_KEYS);
    expect(row).toEqual({ day: '2025-03-15', revenueCents: 1000, orderCount: 2 });
  });

  it('shares no bucket object between two calls with the same arguments', () => {
    const first = toDailyRevenueSeries([], 7, WINDOW_NOW);
    const second = toDailyRevenueSeries([], 7, WINDOW_NOW);

    expect(bucketAt(first, 0)).not.toBe(bucketAt(second, 0));
    expect(first).toEqual(second);
  });
});

describe('toDailyRevenueSeries UTC day derivation', () => {
  it.each([
    { instant: '2025-03-15T23:59:59Z', expectedLastDay: '2025-03-15' },
    { instant: '2025-03-16T00:00:01Z', expectedLastDay: '2025-03-16' },
    { instant: '2025-03-15T23:30:00-05:00', expectedLastDay: '2025-03-16' },
  ])(
    'ends the window on $expectedLastDay for the instant $instant',
    ({ instant, expectedLastDay }) => {
      const series = toDailyRevenueSeries([], 30, new Date(instant));

      expect(series).toHaveLength(30);
      expect(bucketAt(series, 29).day).toBe(expectedLastDay);
      expectConsecutiveUtcDays(series);
    },
  );

  it('derives the same window from one instant written in two different offsets', () => {
    const inUtc = toDailyRevenueSeries([], 30, new Date('2025-03-16T04:30:00Z'));
    const inOffset = toDailyRevenueSeries([], 30, new Date('2025-03-15T23:30:00-05:00'));

    expect(inOffset).toEqual(inUtc);
    expect(bucketAt(inOffset, 29).day).toBe('2025-03-16');
  });
});

describe('toDailyRevenueSeries day counts', () => {
  it('returns a single bucket for days = 1', () => {
    const series = toDailyRevenueSeries(
      [{ day: '2025-03-15', revenueCents: 2500, orderCount: 1 }],
      1,
      WINDOW_NOW,
    );

    expect(series).toHaveLength(1);
    expect(bucketAt(series, 0)).toEqual({
      day: '2025-03-15',
      label: formatDayLabel(utcMidnightOf('2025-03-15')),
      revenueCents: 2500,
      orderCount: 1,
    });
  });

  it('returns seven consecutive buckets for days = 7', () => {
    const series = toDailyRevenueSeries([], 7, WINDOW_NOW);

    expect(series).toHaveLength(7);
    expect(bucketAt(series, 0).day).toBe('2025-03-09');
    expect(bucketAt(series, 6).day).toBe('2025-03-15');
    expectConsecutiveUtcDays(series);
  });

  it('crosses a month and year boundary without skipping or repeating a day', () => {
    const series = toDailyRevenueSeries(
      [{ day: '2025-01-02', revenueCents: 4000, orderCount: 3 }],
      30,
      new Date('2025-01-02T10:00:00Z'),
    );

    expect(series).toHaveLength(30);
    expect(bucketAt(series, 0).day).toBe('2024-12-04');
    expect(bucketAt(series, 29).day).toBe('2025-01-02');
    expectConsecutiveUtcDays(series);
    expect(bucketForDay(series, '2025-01-02').revenueCents).toBe(4000);
    expect(bucketForDay(series, '2024-12-31').revenueCents).toBe(0);
  });

  it.each([
    { days: 0, expectedBuckets: 1, description: 'zero' },
    { days: -5, expectedBuckets: 1, description: 'negative' },
    { days: 2.9, expectedBuckets: 2, description: 'fractional' },
    { days: Number.NaN, expectedBuckets: 1, description: 'NaN' },
    { days: Number.POSITIVE_INFINITY, expectedBuckets: 1, description: 'infinite' },
  ])(
    'coerces a $description day count to $expectedBuckets bucket(s)',
    ({ days, expectedBuckets }) => {
      const series = toDailyRevenueSeries([], days, WINDOW_NOW);

      expect(series).toHaveLength(expectedBuckets);
      expect(bucketAt(series, expectedBuckets - 1).day).toBe('2025-03-15');
      expectConsecutiveUtcDays(series);
      for (const bucket of series) {
        expect(bucket.revenueCents).toBe(0);
        expect(bucket.orderCount).toBe(0);
      }
    },
  );
});

describe('toDailyRevenueSeries out-of-window rows', () => {
  it('ignores a row dated before the window and sums only the in-window amounts', () => {
    const rows: DailyRevenueRow[] = [
      { day: '2024-01-01', revenueCents: 9999, orderCount: 9 },
      { day: '2025-03-10', revenueCents: 500, orderCount: 1 },
      { day: '2025-03-15', revenueCents: 1000, orderCount: 2 },
    ];

    const series = toDailyRevenueSeries(rows, 30, WINDOW_NOW);

    expect(series).toHaveLength(30);
    expect(bucketAt(series, 29).day).toBe('2025-03-15');
    for (const bucket of series) {
      expect(bucket.day).not.toBe('2024-01-01');
      expect(bucket.revenueCents).not.toBe(9999);
      expect(bucket.orderCount).not.toBe(9);
    }
    const revenue = series.reduce((total, bucket) => total + bucket.revenueCents, 0);
    const orders = series.reduce((total, bucket) => total + bucket.orderCount, 0);
    expect(revenue).toBe(1500);
    expect(orders).toBe(3);
  });

  it('ignores a row dated after the window without moving the last bucket', () => {
    const series = toDailyRevenueSeries(
      [
        { day: '2025-03-16', revenueCents: 700, orderCount: 1 },
        { day: '2025-03-15', revenueCents: 300, orderCount: 1 },
      ],
      30,
      WINDOW_NOW,
    );

    expect(bucketAt(series, 29).day).toBe('2025-03-15');
    const revenue = series.reduce((total, bucket) => total + bucket.revenueCents, 0);
    expect(revenue).toBe(300);
  });
});

describe('toDailyRevenueSeries duplicate day rows', () => {
  it('keeps the first row for a repeated day rather than counting the day twice', () => {
    const series = toDailyRevenueSeries(
      [
        { day: '2025-03-12', revenueCents: 300, orderCount: 1 },
        { day: '2025-03-12', revenueCents: 200, orderCount: 2 },
      ],
      30,
      WINDOW_NOW,
    );

    const bucket = bucketForDay(series, '2025-03-13');
    expect(bucket.revenueCents).toBe(0);
    const repeated = bucketForDay(series, '2025-03-12');
    expect(repeated.revenueCents).toBe(300);
    expect(repeated.orderCount).toBe(1);
  });
});

describe('toDailyRevenueSeries default window', () => {
  it('ends on the current UTC day when no instant is supplied', () => {
    const days = 30;
    const before = new Date();
    const series = toDailyRevenueSeries([], days);
    const after = new Date();

    expect(series).toHaveLength(days);
    expect([utcDayKey(before), utcDayKey(after)]).toContain(bucketAt(series, days - 1).day);
    expectConsecutiveUtcDays(series);
    for (const bucket of series) {
      expectPlainCounts(bucket);
      expect(bucket.revenueCents).toBe(0);
      expect(bucket.orderCount).toBe(0);
    }
  });

  it('uses the supplied instant as the window end rather than the wall clock', () => {
    const series = toDailyRevenueSeries([], 30, new Date('2020-06-15T12:00:00Z'));

    expect(bucketAt(series, 0).day).toBe('2020-05-17');
    expect(bucketAt(series, 29).day).toBe('2020-06-15');
    expectConsecutiveUtcDays(series);
  });
});

// ---------------------------------------------------------------------------
// The query-driven half: getShopMetrics and getDailyRevenue
// ---------------------------------------------------------------------------
//
// Both read the shop's own persisted rows, and what they return is decided by the
// SQL: `date_trunc('day', "placedAt")` grouping and its UTC day boundary, the
// exclusion of cancelled and refunded shop orders, the COALESCE fallback to the
// shop order's own instant, the `shopId` scoping and the bigint narrowing. Every
// fixture is placed at an instant relative to the current UTC day, because
// `getDailyRevenue` derives its window from the wall clock, and every assertion
// stays inside a shop this suite created.

/** Orders and shops this suite created, deleted in teardown. */
const createdOrderIds: string[] = [];
const createdShopIds: string[] = [];

/** The UTC midnight that opens the day `instant` falls in. */
function utcDayStart(instant: Date): Date {
  return new Date(Date.UTC(instant.getUTCFullYear(), instant.getUTCMonth(), instant.getUTCDate()));
}

/** Shifts a UTC instant by whole days; a UTC day has no daylight-saving shift. */
function shiftDays(instant: Date, days: number): Date {
  return new Date(instant.getTime() + days * MS_PER_DAY);
}

/** Creates a shop registered for teardown. */
async function createReportedShop(): Promise<string> {
  const shop = await createShop();
  createdShopIds.push(shop.id);
  return shop.id;
}

/**
 * Creates one shop order for `shopId` at `placedAt`: the parent `Order` carries that
 * instant unless `orderPlacedAt` overrides it, the `ShopOrder` carries the given status
 * and amounts plus the same instant unless `shopOrderPlacedAt` overrides it, and one
 * `OrderItem` carries `quantity` units. An order whose parent has no payment instant is
 * written `AWAITING_PAYMENT`, the state an abandoned checkout leaves behind.
 */
async function createReportedShopOrder(options: {
  shopId: string;
  placedAt: Date | null;
  status?: ShopOrderStatus;
  subtotalCents?: number;
  shippingCents?: number;
  quantity?: number;
  orderPlacedAt?: Date | null;
  shopOrderPlacedAt?: Date | null;
}): Promise<ShopOrder> {
  const orderPlacedAt =
    options.orderPlacedAt === undefined ? options.placedAt : options.orderPlacedAt;
  const order = await createOrder({
    placedAt: orderPlacedAt,
    status: orderPlacedAt === null ? 'AWAITING_PAYMENT' : 'PAID',
  });
  createdOrderIds.push(order.id);
  const shopOrder = await createShopOrder({
    orderId: order.id,
    shopId: options.shopId,
    status: options.status ?? 'DELIVERED',
    subtotalCents: options.subtotalCents ?? 2500,
    shippingCents: options.shippingCents ?? 500,
    placedAt:
      options.shopOrderPlacedAt === undefined ? options.placedAt : options.shopOrderPlacedAt,
  });
  await createOrderItem({ shopOrderId: shopOrder.id, quantity: options.quantity ?? 1 });
  return shopOrder;
}

/** Creates a `SellerTransfer` in `status` for a shop order; it cascades with the order. */
async function createReportedTransfer(
  shopOrder: ShopOrder,
  amountCents: number,
  status: TransferStatus,
): Promise<void> {
  await createSellerTransfer({ shopOrderId: shopOrder.id, amountCents, status });
}

afterAll(async () => {
  // A shop order cascades from its order and a transfer from its shop order, while a shop
  // is RESTRICT-referenced by its shop orders: removing the orders empties the rest.
  await testDb.order.deleteMany({ where: { id: { in: createdOrderIds } } });
  await testDb.shop.deleteMany({ where: { id: { in: createdShopIds } } });
  await testDb.$disconnect();
});

describe('getShopMetrics against PostgreSQL', () => {
  it('sums the subtotal, shipping and item quantities of the window’s revenue-bearing orders', async () => {
    const shopId = await createReportedShop();
    const from = utcDayStart(new Date());
    const to = shiftDays(from, 3);
    const hoursInto = (hours: number): Date => new Date(from.getTime() + hours * 3_600_000);

    // Included: one order exactly at `from`, which the half-open window takes as inclusive,
    // and two inside it — one delivered and one still pending.
    await createReportedShopOrder({
      shopId,
      placedAt: from,
      subtotalCents: 100,
      shippingCents: 50,
      quantity: 1,
    });
    await createReportedShopOrder({
      shopId,
      placedAt: hoursInto(20),
      subtotalCents: 2500,
      shippingCents: 500,
      quantity: 3,
    });
    await createReportedShopOrder({
      shopId,
      placedAt: hoursInto(44),
      status: 'PENDING',
      subtotalCents: 4000,
      shippingCents: 700,
      quantity: 2,
    });
    // Excluded by status: a cancelled and a refunded shop order carry no money for the shop.
    await createReportedShopOrder({
      shopId,
      placedAt: hoursInto(10),
      status: 'CANCELLED',
      subtotalCents: 99_999,
      shippingCents: 9_999,
      quantity: 7,
    });
    await createReportedShopOrder({
      shopId,
      placedAt: hoursInto(12),
      status: 'REFUNDED',
      subtotalCents: 88_888,
      shippingCents: 8_888,
      quantity: 9,
    });
    // Excluded by the window: one millisecond before `from` and one exactly at `to`, which
    // the half-open window treats as exclusive.
    await createReportedShopOrder({
      shopId,
      placedAt: new Date(from.getTime() - 1),
      subtotalCents: 7777,
      shippingCents: 77,
      quantity: 4,
    });
    await createReportedShopOrder({
      shopId,
      placedAt: to,
      subtotalCents: 6666,
      shippingCents: 66,
      quantity: 5,
    });

    const metrics = await getShopMetrics(shopId, { from, to });

    expect(metrics).toEqual({
      revenueCents: 150 + 3000 + 4700,
      unitsSold: 6,
      // Only the PENDING shop order above still owes work: the count is point-in-time, so the
      // delivered orders outside the window are not open and the cancelled and refunded ones
      // never were.
      openOrders: 1,
      pendingTransferCents: 0,
    });
  });

  it('counts open shop orders and pending transfers as point-in-time figures outside the window', async () => {
    const shopId = await createReportedShop();
    // A window that ended years before any fixture: nothing falls inside it, so revenue and
    // units are zero while the two point-in-time figures still describe what is open now.
    const range: ShopMetricsRange = {
      from: new Date('2020-01-01T00:00:00.000Z'),
      to: new Date('2020-01-02T00:00:00.000Z'),
    };
    const placedAt = new Date('2020-06-01T10:00:00.000Z');

    const awaitingFulfilment = await createReportedShopOrder({
      shopId,
      placedAt,
      status: 'PENDING',
    });
    const inTransit = await createReportedShopOrder({ shopId, placedAt, status: 'SHIPPED' });
    const delivered = await createReportedShopOrder({ shopId, placedAt, status: 'DELIVERED' });
    const reversalFailed = await createReportedShopOrder({ shopId, placedAt, status: 'SHIPPED' });
    const cancelled = await createReportedShopOrder({ shopId, placedAt, status: 'CANCELLED' });
    const reversed = await createReportedShopOrder({ shopId, placedAt, status: 'DELIVERED' });
    // One transfer per shop order: only the two PENDING amounts are still owed to the shop, so
    // the transferred, reversed, reversal-failed and cancelled ones are all left out.
    await createReportedTransfer(awaitingFulfilment, 1200, 'PENDING');
    await createReportedTransfer(inTransit, 800, 'PENDING');
    await createReportedTransfer(delivered, 3000, 'TRANSFERRED');
    await createReportedTransfer(reversalFailed, 700, 'REVERSAL_FAILED');
    await createReportedTransfer(cancelled, 200, 'CANCELLED');
    await createReportedTransfer(reversed, 100, 'REVERSED');

    await expect(getShopMetrics(shopId, range)).resolves.toEqual({
      revenueCents: 0,
      unitsSold: 0,
      openOrders: 3,
      pendingTransferCents: 2000,
    });
  });

  it('counts only paid shop orders as open orders', async () => {
    const shopId = await createReportedShop();
    // A window that ended years before the fixtures: `openOrders` is point-in-time, so each
    // row below is counted or left out on its payment state alone.
    const range: ShopMetricsRange = {
      from: new Date('2020-01-01T00:00:00.000Z'),
      to: new Date('2020-01-02T00:00:00.000Z'),
    };
    const placedAt = new Date('2020-06-01T10:00:00.000Z');

    // Paid and awaiting fulfilment: the parent order and the shop order both carry the
    // payment instant.
    await createReportedShopOrder({ shopId, placedAt, status: 'PENDING' });
    // Paid and in transit with no copy of the instant on the shop order itself: the parent
    // order's `placedAt` still marks it paid.
    await createReportedShopOrder({
      shopId,
      placedAt,
      shopOrderPlacedAt: null,
      status: 'SHIPPED',
    });
    // An abandoned checkout: the parent order was never paid and the shop order carries no
    // instant either, so its `PENDING` status is not enough to make it an open order.
    await createReportedShopOrder({
      shopId,
      placedAt: null,
      orderPlacedAt: null,
      shopOrderPlacedAt: null,
      status: 'PENDING',
    });

    await expect(getShopMetrics(shopId, range)).resolves.toEqual({
      revenueCents: 0,
      unitsSold: 0,
      openOrders: 2,
      pendingTransferCents: 0,
    });
  });

  it('returns zeroed totals for a shop with no orders and no transfers', async () => {
    const shopId = await createReportedShop();
    const from = utcDayStart(new Date());

    await expect(getShopMetrics(shopId, { from, to: shiftDays(from, 1) })).resolves.toEqual({
      revenueCents: 0,
      unitsSold: 0,
      openOrders: 0,
      pendingTransferCents: 0,
    });
  });

  it('keeps another shop’s orders, items and transfers out of the totals', async () => {
    const shopId = await createReportedShop();
    const otherShopId = await createReportedShop();
    const from = utcDayStart(new Date());
    const to = shiftDays(from, 1);
    const placedAt = new Date(from.getTime() + 3_600_000);

    const mine = await createReportedShopOrder({
      shopId,
      placedAt,
      status: 'PENDING',
      subtotalCents: 1000,
      shippingCents: 100,
      quantity: 2,
    });
    await createReportedTransfer(mine, 900, 'PENDING');
    // The other shop's row is larger in every field, so a leak between the two shops would
    // show up in each of the four figures.
    const theirs = await createReportedShopOrder({
      shopId: otherShopId,
      placedAt,
      status: 'PENDING',
      subtotalCents: 50_000,
      shippingCents: 5000,
      quantity: 40,
    });
    await createReportedTransfer(theirs, 45_000, 'PENDING');

    await expect(getShopMetrics(shopId, { from, to })).resolves.toEqual({
      revenueCents: 1100,
      unitsSold: 2,
      openOrders: 1,
      pendingTransferCents: 900,
    });
    await expect(getShopMetrics(otherShopId, { from, to })).resolves.toEqual({
      revenueCents: 55_000,
      unitsSold: 40,
      openOrders: 1,
      pendingTransferCents: 45_000,
    });
  });

  it('falls back to the parent order’s placedAt when the shop order carries none', async () => {
    const shopId = await createReportedShop();
    const from = utcDayStart(new Date());
    const to = shiftDays(from, 1);

    // The shop order has no copy of the payment instant, so only the parent order places it
    // inside the window.
    await createReportedShopOrder({
      shopId,
      placedAt: new Date(from.getTime() + 3_600_000),
      shopOrderPlacedAt: null,
      subtotalCents: 1000,
      shippingCents: 100,
      quantity: 2,
    });
    // An abandoned checkout: the parent order was never paid and the shop order carries no
    // instant either, so it contributes nothing to revenue or units.
    await createReportedShopOrder({
      shopId,
      placedAt: null,
      orderPlacedAt: null,
      shopOrderPlacedAt: null,
      status: 'PENDING',
      subtotalCents: 50_000,
      shippingCents: 5000,
      quantity: 40,
    });

    const metrics = await getShopMetrics(shopId, { from, to });

    // Only the window's figures are asserted here; the point-in-time counts are covered above.
    expect(metrics.revenueCents).toBe(1100);
    expect(metrics.unitsSold).toBe(2);
  });
});

describe('getDailyRevenue against PostgreSQL', () => {
  it('buckets a shop’s orders by UTC day and feeds the dense series', async () => {
    const shopId = await createReportedShop();
    const todayStart = utcDayStart(new Date());
    const yesterdayStart = shiftDays(todayStart, -1);
    const twoDaysAgoStart = shiftDays(todayStart, -2);

    await createReportedShopOrder({
      shopId,
      placedAt: new Date(todayStart.getTime() + 3_600_000),
      subtotalCents: 1000,
      shippingCents: 100,
    });
    await createReportedShopOrder({
      shopId,
      placedAt: new Date(todayStart.getTime() + 5 * 3_600_000),
      subtotalCents: 2000,
      shippingCents: 200,
    });
    await createReportedShopOrder({
      shopId,
      placedAt: new Date(yesterdayStart.getTime() + 12 * 3_600_000),
      subtotalCents: 4000,
      shippingCents: 0,
    });
    await createReportedShopOrder({
      shopId,
      placedAt: new Date(twoDaysAgoStart.getTime() + 3_600_000),
      subtotalCents: 8000,
      shippingCents: 500,
    });

    const rows = await getDailyRevenue(shopId, 7);

    // Sparse rows, oldest first: a UTC day with no revenue-bearing order is absent, and two
    // orders on one day are one bucket whose revenue and order count are summed.
    expect(rows).toEqual([
      { day: utcDayKey(twoDaysAgoStart), revenueCents: 8500, orderCount: 1 },
      { day: utcDayKey(yesterdayStart), revenueCents: 4000, orderCount: 1 },
      { day: utcDayKey(todayStart), revenueCents: 3300, orderCount: 2 },
    ]);
    for (const row of rows) {
      // `SUM` and `COUNT` arrive from PostgreSQL as bigint, so the narrowing is asserted: a
      // bigint could not cross the Server Component boundary to the chart.
      expect(Object.keys(row).sort()).toEqual(['day', 'orderCount', 'revenueCents']);
      expect(typeof row.revenueCents).toBe('number');
      expect(typeof row.orderCount).toBe('number');
      expect(Number.isSafeInteger(row.revenueCents)).toBe(true);
      expect(Number.isSafeInteger(row.orderCount)).toBe(true);
    }

    // The row's day key is the key `toDailyRevenueSeries` looks up, so what the database
    // produced fills the dense chart series with its revenue and its formatted label.
    const series = toDailyRevenueSeries(
      rows,
      7,
      new Date(todayStart.getTime() + MS_PER_DAY - 1000),
    );
    expect(series).toHaveLength(7);
    expect(bucketForDay(series, utcDayKey(todayStart))).toEqual({
      day: utcDayKey(todayStart),
      label: formatDayLabel(todayStart),
      revenueCents: 3300,
      orderCount: 2,
    });
    expect(bucketForDay(series, utcDayKey(yesterdayStart)).revenueCents).toBe(4000);
    expect(bucketForDay(series, utcDayKey(twoDaysAgoStart)).revenueCents).toBe(8500);
    expect(bucketAt(series, 0).revenueCents).toBe(0);
  });

  it('splits two orders placed either side of UTC midnight into two buckets', async () => {
    const shopId = await createReportedShop();
    const todayStart = utcDayStart(new Date());

    // A minute before and a minute after the UTC midnight that opens today: the grouping is
    // `date_trunc('day', ...)` over the stored UTC instant, so the two never share a bucket
    // however close together the payments were.
    await createReportedShopOrder({
      shopId,
      placedAt: new Date(todayStart.getTime() - 60_000),
      subtotalCents: 5000,
      shippingCents: 0,
    });
    await createReportedShopOrder({
      shopId,
      placedAt: new Date(todayStart.getTime() + 60_000),
      subtotalCents: 7000,
      shippingCents: 0,
    });

    await expect(getDailyRevenue(shopId, 7)).resolves.toEqual([
      { day: utcDayKey(shiftDays(todayStart, -1)), revenueCents: 5000, orderCount: 1 },
      { day: utcDayKey(todayStart), revenueCents: 7000, orderCount: 1 },
    ]);
  });

  it('returns no rows for a shop with no orders', async () => {
    const shopId = await createReportedShop();

    await expect(getDailyRevenue(shopId, 30)).resolves.toEqual([]);
  });

  it('excludes cancelled and refunded shop orders and another shop’s orders', async () => {
    const shopId = await createReportedShop();
    const otherShopId = await createReportedShop();
    const todayStart = utcDayStart(new Date());
    const placedAt = new Date(todayStart.getTime() + 3_600_000);

    await createReportedShopOrder({
      shopId,
      placedAt,
      status: 'DELIVERED',
      subtotalCents: 1000,
      shippingCents: 100,
    });
    await createReportedShopOrder({
      shopId,
      placedAt,
      status: 'SHIPPED',
      subtotalCents: 2000,
      shippingCents: 200,
    });
    await createReportedShopOrder({
      shopId,
      placedAt,
      status: 'CANCELLED',
      subtotalCents: 40_000,
      shippingCents: 0,
    });
    await createReportedShopOrder({
      shopId,
      placedAt,
      status: 'REFUNDED',
      subtotalCents: 50_000,
      shippingCents: 0,
    });
    await createReportedShopOrder({
      shopId: otherShopId,
      placedAt,
      status: 'DELIVERED',
      subtotalCents: 60_000,
      shippingCents: 0,
    });

    await expect(getDailyRevenue(shopId, 7)).resolves.toEqual([
      { day: utcDayKey(todayStart), revenueCents: 3300, orderCount: 2 },
    ]);
    await expect(getDailyRevenue(otherShopId, 7)).resolves.toEqual([
      { day: utcDayKey(todayStart), revenueCents: 60_000, orderCount: 1 },
    ]);
  });

  it('drops a day older than the window and keeps the one exactly at its edge', async () => {
    const shopId = await createReportedShop();
    const todayStart = utcDayStart(new Date());
    // Seven days covers today and the six days before it, so the oldest day in the window
    // opens at this midnight.
    const windowEdge = shiftDays(todayStart, -6);

    await createReportedShopOrder({
      shopId,
      placedAt: windowEdge,
      subtotalCents: 1500,
      shippingCents: 0,
    });
    await createReportedShopOrder({
      shopId,
      placedAt: new Date(windowEdge.getTime() - 1),
      subtotalCents: 99_000,
      shippingCents: 0,
    });

    await expect(getDailyRevenue(shopId, 7)).resolves.toEqual([
      { day: utcDayKey(windowEdge), revenueCents: 1500, orderCount: 1 },
    ]);
  });

  it('defaults to the last 30 UTC days and floors a day count below one to a single day', async () => {
    const shopId = await createReportedShop();
    const todayStart = utcDayStart(new Date());

    // Ten days back sits outside a one-day window and inside the default thirty-day one.
    await createReportedShopOrder({
      shopId,
      placedAt: shiftDays(todayStart, -10),
      subtotalCents: 4000,
      shippingCents: 0,
    });
    await createReportedShopOrder({
      shopId,
      placedAt: new Date(todayStart.getTime() + 3_600_000),
      subtotalCents: 1000,
      shippingCents: 0,
    });

    const defaulted = await getDailyRevenue(shopId);
    expect(defaulted).toEqual([
      { day: utcDayKey(shiftDays(todayStart, -10)), revenueCents: 4000, orderCount: 1 },
      { day: utcDayKey(todayStart), revenueCents: 1000, orderCount: 1 },
    ]);

    // A day count below one is floored to today alone, so the ten-day-old order drops out.
    await expect(getDailyRevenue(shopId, 0)).resolves.toEqual([
      { day: utcDayKey(todayStart), revenueCents: 1000, orderCount: 1 },
    ]);
  });

  it('falls back to the shop order’s own placedAt when the parent order carries none', async () => {
    const shopId = await createReportedShop();
    const todayStart = utcDayStart(new Date());

    // The parent order has no payment instant, so the day comes from the shop order's copy.
    await createReportedShopOrder({
      shopId,
      placedAt: new Date(todayStart.getTime() + 3_600_000),
      orderPlacedAt: null,
      subtotalCents: 3000,
      shippingCents: 100,
    });
    // Neither instant exists, so this shop order is left out of the series entirely.
    await createReportedShopOrder({
      shopId,
      placedAt: null,
      orderPlacedAt: null,
      shopOrderPlacedAt: null,
      status: 'PENDING',
      subtotalCents: 50_000,
      shippingCents: 0,
    });

    await expect(getDailyRevenue(shopId, 7)).resolves.toEqual([
      { day: utcDayKey(todayStart), revenueCents: 3100, orderCount: 1 },
    ]);
  });
});
