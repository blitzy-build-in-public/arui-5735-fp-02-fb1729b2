// Unit suite for the pure half of the seller analytics module
// (src/server/analytics/shop-metrics.ts): `toDailyRevenueSeries`, which fills the gaps in a
// sparse day bucket list, derives each bucket's UTC day and formats its label. Nothing here
// touches a database or a Prisma client and no test double stands in for either, so the suite
// runs with no PostgreSQL at all.
//
// The SQL half of the module is proven where a real database decides the answer:
// tests/integration/shop-metrics.test.ts runs `getShopMetrics` and `getDailyRevenue` against
// PostgreSQL, because the `date_trunc('day', "placedAt")` bucketing, its UTC midnight boundary,
// the bigint-to-number narrowing and the shop scoping are behaviours a mock cannot exhibit.

// Vitest's globals are enabled in `vitest.config.ts`, but tsconfig.json declares
// no `vitest/globals` types, so an unimported `describe` fails `tsc --noEmit`.
// The explicit import keeps the suite type-checked, as every suite here does.
import { describe, expect, it } from 'vitest';

import { formatDayLabel } from '@/lib/format';
import {
  toDailyRevenueSeries,
  type DailyRevenuePoint,
  type DailyRevenueRow,
} from '@/server/analytics/shop-metrics';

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
