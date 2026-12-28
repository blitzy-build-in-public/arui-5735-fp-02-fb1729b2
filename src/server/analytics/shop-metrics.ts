/**
 * Shop-scoped analytics for the seller dashboard: persisted revenue, unit and order totals plus
 * UTC day buckets, read for one shop id and recomputing no amount.
 *
 * The shop id and the time window always arrive from the caller (the dashboard page resolves
 * the shop from the session), so this module reads no request, cookie, header or session.
 * Every figure here is a persisted column — `ShopOrder.subtotalCents`, `ShopOrder.shippingCents`
 * and `SellerTransfer.amountCents` — because the pricing module owns every computed amount and
 * a commission change must never rewrite what an existing order earned.
 */

import { Prisma, ShopOrderStatus, TransferStatus } from '@prisma/client';

import { formatDayLabel } from '@/lib/format';
import { prisma } from '@/lib/prisma';

/** Half-open UTC window applied to the payment instant: `from` inclusive, `to` exclusive. */
export type ShopMetricsRange = { from: Date; to: Date };

/** Point-in-time-plus-window totals for one shop, in integer cents. */
export type ShopMetrics = {
  revenueCents: number;
  unitsSold: number;
  openOrders: number;
  pendingTransferCents: number;
};

/** One sparse UTC day bucket exactly as the aggregation query returned it. */
export type DailyRevenueRow = { day: string; revenueCents: number; orderCount: number };

/** One dense UTC day bucket ready for the client chart: day key plus display label. */
export type DailyRevenuePoint = {
  day: string;
  label: string;
  revenueCents: number;
  orderCount: number;
};

/**
 * Shop-order states that represent no money for the shop. A cancelled shop order was never
 * fulfilled and a refunded one was returned to the buyer, so neither contributes to revenue or
 * units sold. There are no partial refunds, so excluding the whole status is exact.
 */
const NON_REVENUE_SHOP_ORDER_STATUSES: ShopOrderStatus[] = [
  ShopOrderStatus.CANCELLED,
  ShopOrderStatus.REFUNDED,
];

/** Shop-order states that still owe the seller work: paid, not cancelled and not yet delivered. */
const OPEN_SHOP_ORDER_STATUSES: ShopOrderStatus[] = [
  ShopOrderStatus.PENDING,
  ShopOrderStatus.SHIPPED,
];

/** Length of one UTC day in milliseconds; a UTC day has no daylight-saving shift. */
const MS_PER_DAY = 86_400_000;

/** Days covered by the dashboard chart when the caller names no window. */
const DEFAULT_REVENUE_DAYS = 30;

/**
 * One row as PostgreSQL returns it: `SUM` and `COUNT` arrive as `bigint`, which a Server
 * Component cannot hand to a client component, so every field is narrowed before it leaves.
 */
type RawDailyRevenueRow = {
  day: string;
  revenue_cents: bigint | number;
  order_count: bigint | number;
};

/** Coerces a caller's bucket count to a whole number of days of at least one. */
function normaliseDays(days: number): number {
  if (!Number.isFinite(days)) {
    return 1;
  }
  return Math.max(1, Math.trunc(days));
}

/**
 * Reads one shop's totals from its own persisted rows: revenue and units sold inside the
 * window, plus the point-in-time counts of open orders and of pending transfers. The
 * open-orders figure covers paid shop orders only — an order whose payment instant is unset
 * was never paid and is not the seller's work.
 *
 * The payment instant lives on the parent order, so each filter reaches it through the
 * `ShopOrder -> Order` relation: `Order.placedAt` is null until payment succeeds, which makes
 * matching it the same thing as restricting the figures to paid orders and leaves an abandoned
 * checkout contributing nothing. Each shop order also carries its own copy of that instant,
 * written from the parent at payment time, and is read here when the parent's is absent.
 */
export async function getShopMetrics(
  shopId: string,
  range: ShopMetricsRange,
): Promise<ShopMetrics> {
  // Every predicate, including `shopId`, sits inside the query: a filter applied after the read
  // would leak another shop's rows into the totals before they were discarded.
  const paidInWindow: Prisma.ShopOrderWhereInput = {
    OR: [
      { placedAt: { gte: range.from, lt: range.to } },
      { placedAt: null, order: { placedAt: { gte: range.from, lt: range.to } } },
    ],
  };

  // The same paid predicate with no time window, because how many orders are open is a
  // point-in-time figure. The status alone is not enough: checkout writes the shop order
  // `PENDING` while its parent order still awaits payment, so an abandoned checkout would be
  // counted as work the seller owes forever.
  const everPaid: Prisma.ShopOrderWhereInput = {
    OR: [{ placedAt: { not: null } }, { placedAt: null, order: { placedAt: { not: null } } }],
  };

  // One batch, one round trip: the four reads answer one dashboard and need no shared snapshot.
  const [orderTotals, itemTotals, openOrders, pendingTransfers] = await prisma.$transaction([
    prisma.shopOrder.aggregate({
      _sum: { subtotalCents: true, shippingCents: true },
      where: {
        shopId,
        status: { notIn: NON_REVENUE_SHOP_ORDER_STATUSES },
        ...paidInWindow,
      },
    }),
    prisma.orderItem.aggregate({
      _sum: { quantity: true },
      where: {
        shopOrder: {
          shopId,
          status: { notIn: NON_REVENUE_SHOP_ORDER_STATUSES },
          ...paidInWindow,
        },
      },
    }),
    prisma.shopOrder.count({
      where: { shopId, status: { in: OPEN_SHOP_ORDER_STATUSES }, ...everPaid },
    }),
    prisma.sellerTransfer.aggregate({
      _sum: { amountCents: true },
      where: { shopId, status: TransferStatus.PENDING },
    }),
  ]);

  // Sums of stored integers only: no fee, transfer amount or percentage is derived here.
  return {
    revenueCents: (orderTotals._sum.subtotalCents ?? 0) + (orderTotals._sum.shippingCents ?? 0),
    unitsSold: itemTotals._sum.quantity ?? 0,
    openOrders,
    pendingTransferCents: pendingTransfers._sum.amountCents ?? 0,
  };
}

/**
 * Buckets the shop's persisted revenue and paid shop-order count by UTC day for the last `days`
 * days, ending with today's UTC day.
 *
 * Returns the sparse rows the database produced — days without a paid order are absent — and
 * `toDailyRevenueSeries` turns them into the dense series the chart draws.
 */
export async function getDailyRevenue(
  shopId: string,
  days: number = DEFAULT_REVENUE_DAYS,
): Promise<DailyRevenueRow[]> {
  const normalisedDays = normaliseDays(days);
  const now = new Date();
  const startOfTodayUtc = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const since = new Date(startOfTodayUtc.getTime() - (normalisedDays - 1) * MS_PER_DAY);

  // A tagged template makes `shopId` and `since` bind parameters, so the only literals in the
  // text are the two excluded statuses and the column identifiers — none of them caller input.
  // `to_char` yields the UTC day key straight from the stored timestamp, whose column is
  // `timestamp without time zone` holding UTC, so no timestamp is ever marshalled into a JS
  // `Date` and no session timezone can shift a bucket.
  const rows = await prisma.$queryRaw<RawDailyRevenueRow[]>`
    SELECT to_char(date_trunc('day', COALESCE(o."placedAt", so."placedAt")), 'YYYY-MM-DD') AS day,
           COALESCE(SUM(so."subtotalCents" + so."shippingCents"), 0) AS revenue_cents,
           COUNT(*) AS order_count
    FROM "ShopOrder" so
    JOIN "Order" o ON o."id" = so."orderId"
    WHERE so."shopId" = ${shopId}
      AND so."status" NOT IN ('CANCELLED', 'REFUNDED')
      AND COALESCE(o."placedAt", so."placedAt") IS NOT NULL
      AND COALESCE(o."placedAt", so."placedAt") >= ${since}
    GROUP BY date_trunc('day', COALESCE(o."placedAt", so."placedAt"))
    ORDER BY day ASC
  `;

  // A `bigint` cannot cross the Server Component -> Client Component boundary, so both counts
  // are narrowed to plain numbers here and the day stays the text key the query produced.
  return rows.map((row) => ({
    day: row.day,
    revenueCents: Number(row.revenue_cents),
    orderCount: Number(row.order_count),
  }));
}

/**
 * Turns the sparse rows the aggregation returned into exactly `days` dense UTC buckets, oldest
 * first and ending with `now`'s UTC day, so the chart draws a continuous axis.
 *
 * Pure and deterministic: the clock arrives through `now`, nothing is read or written, and the
 * input array and its rows are left untouched.
 */
export function toDailyRevenueSeries(
  rows: DailyRevenueRow[],
  days: number,
  now: Date = new Date(),
): DailyRevenuePoint[] {
  const normalisedDays = normaliseDays(days);
  const startOfTodayUtc = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const windowStartMs = startOfTodayUtc.getTime() - (normalisedDays - 1) * MS_PER_DAY;

  // The query groups by day so a duplicate key cannot come from it; a hand-built input that
  // repeats one keeps the first row rather than counting the day twice, and a row outside the
  // window is simply never looked up.
  const byDay = new Map<string, DailyRevenueRow>();
  for (const row of rows) {
    if (!byDay.has(row.day)) {
      byDay.set(row.day, row);
    }
  }

  const series: DailyRevenuePoint[] = [];
  for (let offset = 0; offset < normalisedDays; offset += 1) {
    // UTC-midnight arithmetic: adding whole days to a UTC instant never lands mid-day, so each
    // bucket's ISO date is exactly its day key and its label formats the same instant.
    const dayDate = new Date(windowStartMs + offset * MS_PER_DAY);
    const day = dayDate.toISOString().slice(0, 10);
    const row = byDay.get(day);
    series.push({
      day,
      label: formatDayLabel(dayDate),
      revenueCents: row?.revenueCents ?? 0,
      orderCount: row?.orderCount ?? 0,
    });
  }

  return series;
}
