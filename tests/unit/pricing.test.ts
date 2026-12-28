// Vitest's globals are enabled in `vitest.config.ts`, but tsconfig.json declares
// no `vitest/globals` types, so an unimported `describe` fails `tsc --noEmit`.
// The explicit import keeps the suite type-checked, as every suite here does.
import { describe, expect, it } from 'vitest';

import { computeOrderTotals, computeShopTotals } from '@/server/pricing/calculate';
import type {
  OrderShopTotals,
  OrderTotals,
  PriceableLine,
  PricedLine,
  ShopPricingParams,
  ShopTotals,
} from '@/server/pricing/calculate';

// The platform commission defaults to 15.00%, held in basis points.
const DEFAULT_PLATFORM_FEE_BPS = 1500;

/** Asserts a produced amount is a plain integer cent count, never a float and never negative zero. */
function expectIntegerCents(value: number): void {
  expect(typeof value).toBe('number');
  expect(Number.isInteger(value)).toBe(true);
  expect(Number.isSafeInteger(value)).toBe(true);
  expect(Number.isFinite(value)).toBe(true);
  expect(Object.is(value, -0)).toBe(false);
}

/** Asserts every cent amount a shop order's totals carry, including each priced line, is an integer. */
function expectExactCentAmounts(totals: ShopTotals): void {
  expectIntegerCents(totals.subtotalCents);
  expectIntegerCents(totals.shippingCents);
  expectIntegerCents(totals.platformFeeCents);
  expectIntegerCents(totals.transferAmountCents);
  for (const line of totals.lines) {
    expectIntegerCents(line.lineTotalCents);
  }
}

/** Asserts every cent amount an order's totals carry is an integer. */
function expectExactOrderAmounts(totals: OrderTotals): void {
  expectIntegerCents(totals.subtotalCents);
  expectIntegerCents(totals.shippingCents);
  expectIntegerCents(totals.totalCents);
}

/** Reads a priced line without an unchecked index access, failing loudly when the index is missing. */
function lineAt<T extends PriceableLine>(totals: ShopTotals<T>, index: number): PricedLine<T> {
  const line = totals.lines[index];
  if (line === undefined) {
    throw new Error(`expected the priced lines to contain index ${index}`);
  }
  return line;
}

/** Asserts a call is refused with a RangeError carrying the documented message. */
function expectRangeError(fn: () => unknown, message: string): void {
  expect(fn).toThrow(RangeError);
  expect(fn).toThrow(message);
}

/** Returns the message of the error `fn` throws, failing when it throws nothing. */
function errorMessageOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected the call to throw, but it returned normally');
}

describe('computeShopTotals line pricing', () => {
  it('prices each line as unitPriceCents × quantity and carries the caller fields onto the priced line', () => {
    const totals = computeShopTotals(
      [
        { variantId: 'v-1', unitPriceCents: 1999, quantity: 3 },
        { variantId: 'v-2', unitPriceCents: 250, quantity: 2 },
      ],
      { shippingCents: 599, platformFeeBps: DEFAULT_PLATFORM_FEE_BPS },
    );

    expect(totals.lines).toEqual([
      { variantId: 'v-1', unitPriceCents: 1999, quantity: 3, lineTotalCents: 5997 },
      { variantId: 'v-2', unitPriceCents: 250, quantity: 2, lineTotalCents: 500 },
    ]);
    expect(totals.subtotalCents).toBe(6497);
    expect(totals.shippingCents).toBe(599);
    expect(totals.platformFeeBps).toBe(1500);
    // 6497 × 1500 / 10000 = 974.55, rounded once to 975.
    expect(totals.platformFeeCents).toBe(975);
    expect(totals.transferAmountCents).toBe(6497 + 599 - 975);
    expect(totals.transferAmountCents).toBe(6121);
    expectExactCentAmounts(totals);
  });

  it('sums the exact integer line totals into the shop subtotal', () => {
    const totals = computeShopTotals(
      [
        { unitPriceCents: 1999, quantity: 3 },
        { unitPriceCents: 250, quantity: 4 },
        { unitPriceCents: 100, quantity: 1 },
      ],
      { shippingCents: 0, platformFeeBps: DEFAULT_PLATFORM_FEE_BPS },
    );

    expect(lineAt(totals, 0).lineTotalCents).toBe(5997);
    expect(lineAt(totals, 1).lineTotalCents).toBe(1000);
    expect(lineAt(totals, 2).lineTotalCents).toBe(100);
    for (const line of totals.lines) {
      expect(line.lineTotalCents).toBe(line.unitPriceCents * line.quantity);
    }
    expect(totals.subtotalCents).toBe(5997 + 1000 + 100);
    expect(totals.subtotalCents).toBe(7097);
    expect(totals.subtotalCents).toBe(
      totals.lines.reduce((sum, line) => sum + line.lineTotalCents, 0),
    );
    expectExactCentAmounts(totals);
  });

  it('charges the flat shipping price once per shop order, not once per line', () => {
    const totals = computeShopTotals(
      [
        { unitPriceCents: 1999, quantity: 3 },
        { unitPriceCents: 250, quantity: 4 },
        { unitPriceCents: 100, quantity: 1 },
      ],
      { shippingCents: 799, platformFeeBps: DEFAULT_PLATFORM_FEE_BPS },
    );

    expect(totals.shippingCents).toBe(799);
    expect(totals.shippingCents).not.toBe(799 * totals.lines.length);
    expectExactCentAmounts(totals);
  });

  it('returns priced copies and leaves the caller line untouched', () => {
    const line = { unitPriceCents: 500, quantity: 2 };
    const totals = computeShopTotals([line], {
      shippingCents: 0,
      platformFeeBps: DEFAULT_PLATFORM_FEE_BPS,
    });
    const [priced] = totals.lines;

    expect(line).toEqual({ unitPriceCents: 500, quantity: 2 });
    expect(Object.hasOwn(line, 'lineTotalCents')).toBe(false);
    expect(priced).toBeDefined();
    expect(priced).not.toBe(line);
    expect(priced).toEqual({ unitPriceCents: 500, quantity: 2, lineTotalCents: 1000 });
  });
});

describe('computeShopTotals commission', () => {
  it('charges commission on the item subtotal only, never on the shipping price', () => {
    const lines: PriceableLine[] = [
      { unitPriceCents: 1999, quantity: 2 },
      { unitPriceCents: 550, quantity: 1 },
    ];
    const freeShipping = computeShopTotals(lines, {
      shippingCents: 0,
      platformFeeBps: DEFAULT_PLATFORM_FEE_BPS,
    });
    const costlyShipping = computeShopTotals(lines, {
      shippingCents: 1250,
      platformFeeBps: DEFAULT_PLATFORM_FEE_BPS,
    });

    expect(freeShipping.subtotalCents).toBe(4548);
    expect(costlyShipping.subtotalCents).toBe(4548);
    // 4548 × 1500 / 10000 = 682.2, rounded to 682 for both shipping prices.
    expect(freeShipping.platformFeeCents).toBe(682);
    expect(costlyShipping.platformFeeCents).toBe(freeShipping.platformFeeCents);
    // The commission is identical at both shipping prices, so the seller's transfer
    // grows by exactly the extra shipping: no part of it is commissionable.
    expect(costlyShipping.transferAmountCents - freeShipping.transferAmountCents).toBe(1250);
    expectExactCentAmounts(costlyShipping);
  });

  // Each row is [unit price in cents, commission in basis points, the exact fee the
  // float product lands on, the integer the module must return]. Every raw fee sits
  // on an exact .5, which the half-up rule rounds up and truncation would round down.
  const halfCentCases: Array<[number, number, number, number]> = [
    [130, 1500, 19.5, 20],
    [390, 1500, 58.5, 59],
    [1005, 1000, 100.5, 101],
    [1030, 1500, 154.5, 155],
    [1050, 1500, 157.5, 158],
  ];

  it.each(halfCentCases)(
    'rounds the half-cent fee of a %d-cent subtotal at %d bps up from %s to %d',
    (unitPriceCents, platformFeeBps, rawFee, expectedFee) => {
      const totals = computeShopTotals([{ unitPriceCents, quantity: 1 }], {
        shippingCents: 0,
        platformFeeBps,
      });

      expect((unitPriceCents * platformFeeBps) / 10000).toBe(rawFee);
      expect(totals.platformFeeCents).toBe(expectedFee);
      expect(Math.trunc(rawFee)).toBe(expectedFee - 1);
      expect(totals.transferAmountCents).toBe(unitPriceCents - expectedFee);
      expectExactCentAmounts(totals);
    },
  );

  it('rounds a half cent half-up rather than to even', () => {
    // 70 × 1500 / 10000 = 10.5 exactly. Round-half-even would yield 10; half-up yields 11.
    const totals = computeShopTotals([{ unitPriceCents: 70, quantity: 1 }], {
      shippingCents: 0,
      platformFeeBps: DEFAULT_PLATFORM_FEE_BPS,
    });

    expect(totals.platformFeeCents).toBe(11);
    expect(totals.platformFeeCents).not.toBe(10);
    expect(totals.transferAmountCents).toBe(70 - 11);
  });

  // Each row is [unit price in cents, commission in basis points, the exact fee, the
  // integer the module must return]: no fee here sits on a half cent, so these rows
  // cover a fractional fee rounding down, an exact whole-cent fee, the 15% default on
  // a round subtotal, and the float drift a naive implementation would carry
  // (6497 × 1500 / 10000 is 974.55, never a cent count).
  const feeCases: Array<[number, number, number, number]> = [
    [1001, 1500, 150.15, 150],
    [1000, 1500, 150, 150],
    [20000, 1500, 3000, 3000],
    [5997, 1500, 899.55, 900],
    [6497, 1500, 974.55, 975],
  ];

  it.each(feeCases)(
    'rounds the fee of a %d-cent subtotal at %d bps from %s to %d',
    (unitPriceCents, platformFeeBps, rawFee, expectedFee) => {
      const totals = computeShopTotals([{ unitPriceCents, quantity: 1 }], {
        shippingCents: 0,
        platformFeeBps,
      });

      expect((unitPriceCents * platformFeeBps) / 10000).toBe(rawFee);
      expect(totals.platformFeeCents).toBe(expectedFee);
      expect(totals.transferAmountCents).toBe(unitPriceCents - expectedFee);
      expectExactCentAmounts(totals);
    },
  );

  // Each row is [unit price in cents, the fee on the shop subtotal, the fee rounding
  // each line on its own would produce]. The module must round once per shop order:
  // 130 + 130 gives 39 rather than 20 + 20 = 40, and 35 + 35 gives 11 rather than
  // 5 + 5 = 10.
  const perLineCases: Array<[number, number, number]> = [
    [130, 39, 40],
    [35, 11, 10],
  ];

  it.each(perLineCases)(
    'rounds once on the shop subtotal: two %d-cent lines pay %d cents of commission, not the %d cents per-line rounding would give',
    (unitPriceCents, expectedFee, perLineFee) => {
      const totals = computeShopTotals(
        [
          { unitPriceCents, quantity: 1 },
          { unitPriceCents, quantity: 1 },
        ],
        { shippingCents: 0, platformFeeBps: DEFAULT_PLATFORM_FEE_BPS },
      );

      expect(perLineFee).toBe(
        2 * Math.round((unitPriceCents * DEFAULT_PLATFORM_FEE_BPS) / 10000),
      );
      expect(totals.subtotalCents).toBe(unitPriceCents * 2);
      expect(totals.platformFeeCents).toBe(expectedFee);
      expect(totals.platformFeeCents).not.toBe(perLineFee);
      expectExactCentAmounts(totals);
    },
  );

  it('keeps a five-line order of ten-million-cent lines exact', () => {
    const lines: PriceableLine[] = Array.from({ length: 5 }, () => ({
      unitPriceCents: 1_000_000,
      quantity: 10,
    }));
    const totals = computeShopTotals(lines, {
      shippingCents: 0,
      platformFeeBps: DEFAULT_PLATFORM_FEE_BPS,
    });

    expect(totals.lines).toHaveLength(5);
    expect(totals.subtotalCents).toBe(50_000_000);
    expect(totals.platformFeeCents).toBe(
      Math.round((50_000_000 * DEFAULT_PLATFORM_FEE_BPS) / 10000),
    );
    expect(totals.platformFeeCents).toBe(7_500_000);
    expect(totals.transferAmountCents).toBe(42_500_000);
    expectExactCentAmounts(totals);
  });

  it('transfers the subtotal plus shipping minus the commission', () => {
    const totals = computeShopTotals(
      [
        { unitPriceCents: 130, quantity: 1 },
        { unitPriceCents: 130, quantity: 1 },
      ],
      { shippingCents: 799, platformFeeBps: DEFAULT_PLATFORM_FEE_BPS },
    );

    expect(totals.subtotalCents).toBe(260);
    expect(totals.shippingCents).toBe(799);
    expect(totals.platformFeeCents).toBe(39);
    expect(totals.transferAmountCents).toBe(260 + 799 - 39);
    expect(totals.transferAmountCents).toBe(1020);
    expectExactCentAmounts(totals);
  });

  it('holds the subtotal, fee, shipping and transfer identities across varied shop orders', () => {
    const cases: Array<{ lines: PriceableLine[]; params: ShopPricingParams }> = [
      {
        lines: [{ unitPriceCents: 1, quantity: 1 }],
        params: { shippingCents: 0, platformFeeBps: DEFAULT_PLATFORM_FEE_BPS },
      },
      {
        lines: [{ unitPriceCents: 999, quantity: 7 }],
        params: { shippingCents: 599, platformFeeBps: DEFAULT_PLATFORM_FEE_BPS },
      },
      {
        lines: [
          { unitPriceCents: 1999, quantity: 3 },
          { unitPriceCents: 29, quantity: 7 },
        ],
        params: { shippingCents: 599, platformFeeBps: DEFAULT_PLATFORM_FEE_BPS },
      },
      {
        lines: [
          { unitPriceCents: 12345, quantity: 3 },
          { unitPriceCents: 6789, quantity: 2 },
        ],
        params: { shippingCents: 1250, platformFeeBps: DEFAULT_PLATFORM_FEE_BPS },
      },
      {
        lines: [{ unitPriceCents: 50, quantity: 3 }],
        params: { shippingCents: 0, platformFeeBps: 2500 },
      },
    ];

    for (const { lines, params } of cases) {
      const totals = computeShopTotals(lines, params);

      expect(totals.subtotalCents).toBe(
        lines.reduce((sum, line) => sum + line.unitPriceCents * line.quantity, 0),
      );
      expect(totals.shippingCents).toBe(params.shippingCents);
      expect(totals.platformFeeBps).toBe(params.platformFeeBps);
      expect(totals.platformFeeCents).toBe(
        Math.round((totals.subtotalCents * params.platformFeeBps) / 10000),
      );
      expect(totals.transferAmountCents).toBe(
        totals.subtotalCents + totals.shippingCents - totals.platformFeeCents,
      );
      expectExactCentAmounts(totals);
    }
  });

  it('applies the default 15% commission to a 10000-cent line with no shipping', () => {
    const totals = computeShopTotals([{ unitPriceCents: 10000, quantity: 1 }], {
      shippingCents: 0,
      platformFeeBps: DEFAULT_PLATFORM_FEE_BPS,
    });

    expect(totals.subtotalCents).toBe(10000);
    expect(totals.platformFeeBps).toBe(1500);
    expect(totals.platformFeeCents).toBe(1500);
    expect(totals.transferAmountCents).toBe(8500);
    expectExactCentAmounts(totals);
  });

  it('keeps the 1500-cent commission when 799 cents of shipping is charged and transfers the shipping whole', () => {
    const totals = computeShopTotals([{ unitPriceCents: 10000, quantity: 1 }], {
      shippingCents: 799,
      platformFeeBps: DEFAULT_PLATFORM_FEE_BPS,
    });

    expect(totals.platformFeeCents).toBe(1500);
    expect(totals.transferAmountCents).toBe(9299);
    expectExactCentAmounts(totals);
  });

  // Each row is [subtotal in cents, shipping in cents, commission in basis points,
  // the fee it produces, the seller transfer it leaves]. The rate is read from the
  // parameters and echoed, never assumed to be the 15% default.
  const rateCases: Array<[number, number, number, number, number]> = [
    [3998, 499, 0, 0, 4497],
    [5000, 700, 0, 0, 5700],
    [1000, 0, 1200, 120, 880],
    [5000, 700, 5000, 2500, 3200],
  ];

  it.each(rateCases)(
    'prices a %d-cent subtotal with %d cents of shipping at %d bps as a %d-cent fee and a %d-cent transfer',
    (subtotalCents, shippingCents, platformFeeBps, expectedFee, expectedTransfer) => {
      const totals = computeShopTotals([{ unitPriceCents: subtotalCents, quantity: 1 }], {
        shippingCents,
        platformFeeBps,
      });

      expect(totals.subtotalCents).toBe(subtotalCents);
      expect(totals.shippingCents).toBe(shippingCents);
      expect(totals.platformFeeBps).toBe(platformFeeBps);
      expect(totals.platformFeeCents).toBe(expectedFee);
      expect(totals.transferAmountCents).toBe(expectedTransfer);
      expectExactCentAmounts(totals);
    },
  );

  it('charges no commission on a zero-priced line but still charges its shipping', () => {
    const free = computeShopTotals([{ unitPriceCents: 0, quantity: 4 }], {
      shippingCents: 995,
      platformFeeBps: DEFAULT_PLATFORM_FEE_BPS,
    });
    // Zero shipping, a zero rate, a zero unit price and a quantity of one are all valid.
    const allZero = computeShopTotals([{ unitPriceCents: 0, quantity: 1 }], {
      shippingCents: 0,
      platformFeeBps: 0,
    });

    expect(free.lines[0]?.lineTotalCents).toBe(0);
    expect(free.subtotalCents).toBe(0);
    expect(free.platformFeeCents).toBe(0);
    expect(free.transferAmountCents).toBe(995);
    expectExactCentAmounts(free);

    expect(allZero.subtotalCents).toBe(0);
    expect(allZero.platformFeeCents).toBe(0);
    expect(allZero.transferAmountCents).toBe(0);
    expectExactCentAmounts(allZero);
  });
});

describe('computeShopTotals input validation', () => {
  const validLine: PriceableLine = { unitPriceCents: 100, quantity: 1 };
  const validParams: ShopPricingParams = {
    shippingCents: 500,
    platformFeeBps: DEFAULT_PLATFORM_FEE_BPS,
  };

  // Each row is [the refused value, how the error describes its class]. The message
  // names the field and the class, never the value itself.
  const invalidAmounts: Array<[number, string]> = [
    [Number.NaN, 'NaN'],
    [Number.POSITIVE_INFINITY, 'Infinity'],
    [Number.NEGATIVE_INFINITY, '-Infinity'],
    [12.5, 'a fractional number'],
    [-1, 'an integer outside the safe range'],
    [Number.MAX_SAFE_INTEGER + 1, 'an integer outside the safe range'],
  ];

  it('refuses an empty line array rather than pricing a zero-value shop order', () => {
    expectRangeError(
      () => computeShopTotals([], validParams),
      'lines must contain at least one line to price a shop order; received an empty array',
    );
  });

  it.each(invalidAmounts)('rejects %s as shippingCents', (shippingCents, described) => {
    expectRangeError(
      () =>
        computeShopTotals([validLine], {
          shippingCents,
          platformFeeBps: DEFAULT_PLATFORM_FEE_BPS,
        }),
      `shippingCents must be a safe integer greater than or equal to 0; received ${described}`,
    );
  });

  it.each(invalidAmounts)('rejects %s as platformFeeBps', (platformFeeBps, described) => {
    expectRangeError(
      () => computeShopTotals([validLine], { shippingCents: 0, platformFeeBps }),
      `platformFeeBps must be a safe integer greater than or equal to 0; received ${described}`,
    );
  });

  it.each(invalidAmounts)('rejects %s as unitPriceCents', (unitPriceCents, described) => {
    expectRangeError(
      () => computeShopTotals([{ unitPriceCents, quantity: 1 }], validParams),
      `unitPriceCents must be a safe integer greater than or equal to 0; received ${described}`,
    );
  });

  const invalidQuantities: Array<[number, string]> = [
    [Number.NaN, 'NaN'],
    [Number.POSITIVE_INFINITY, 'Infinity'],
    [Number.NEGATIVE_INFINITY, '-Infinity'],
    [1.5, 'a fractional number'],
    [0, 'an integer outside the safe range'],
    [-2, 'an integer outside the safe range'],
    [Number.MAX_SAFE_INTEGER + 1, 'an integer outside the safe range'],
  ];

  it.each(invalidQuantities)('rejects %s as quantity', (quantity, described) => {
    expectRangeError(
      () => computeShopTotals([{ unitPriceCents: 100, quantity }], validParams),
      `quantity must be a safe integer greater than or equal to 1; received ${described}`,
    );
  });

  it('rejects a subtotal whose commission product leaves the safe-integer range', () => {
    // The subtotal itself is a safe integer, but subtotal × bps is not, so the fee
    // cannot be computed without losing cent precision.
    const subtotalCents = Number.MAX_SAFE_INTEGER;
    expect(Number.isSafeInteger(subtotalCents)).toBe(true);
    expect(Number.isSafeInteger(subtotalCents * DEFAULT_PLATFORM_FEE_BPS)).toBe(false);

    expectRangeError(
      () =>
        computeShopTotals([{ unitPriceCents: subtotalCents, quantity: 1 }], {
          shippingCents: 0,
          platformFeeBps: DEFAULT_PLATFORM_FEE_BPS,
        }),
      'subtotalCents * platformFeeBps must be a safe integer; received an integer outside the safe range',
    );
  });

  // At a zero commission rate the fee product is 0 and passes the fee guard, so the
  // line product and every amount derived from it carry their own safe-integer check.
  it('rejects a line whose unit price times quantity leaves the safe-integer range at a zero commission rate', () => {
    const unitPriceCents = 2_100_000_001;
    const quantity = 9_999_999;
    expect(Number.isSafeInteger(unitPriceCents)).toBe(true);
    expect(Number.isSafeInteger(quantity)).toBe(true);
    expect(Number.isSafeInteger(unitPriceCents * quantity)).toBe(false);
    expect(BigInt(unitPriceCents) * BigInt(quantity)).not.toBe(BigInt(unitPriceCents * quantity));

    expectRangeError(
      () =>
        computeShopTotals([{ unitPriceCents, quantity }], {
          shippingCents: 0,
          platformFeeBps: 0,
        }),
      'lineTotalCents must be a safe integer greater than or equal to 0; received an integer outside the safe range',
    );
  });

  it('rejects a subtotal whose accumulated line totals leave the safe-integer range', () => {
    const lineTotalCents = 6_000_000_000_000_000;
    expect(Number.isSafeInteger(lineTotalCents)).toBe(true);
    expect(Number.isSafeInteger(lineTotalCents + lineTotalCents)).toBe(false);

    expectRangeError(
      () =>
        computeShopTotals(
          [
            { unitPriceCents: lineTotalCents, quantity: 1 },
            { unitPriceCents: lineTotalCents, quantity: 1 },
          ],
          { shippingCents: 0, platformFeeBps: 0 },
        ),
      'subtotalCents must be a safe integer greater than or equal to 0; received an integer outside the safe range',
    );
  });

  it('rejects a subtotal plus shipping that leaves the safe-integer range before the commission is deducted', () => {
    const subtotalCents = Number.MAX_SAFE_INTEGER;
    expect(Number.isSafeInteger(subtotalCents)).toBe(true);
    expect(Number.isSafeInteger(subtotalCents + 1)).toBe(false);

    expectRangeError(
      () =>
        computeShopTotals([{ unitPriceCents: subtotalCents, quantity: 1 }], {
          shippingCents: 1,
          platformFeeBps: 0,
        }),
      'subtotalCents + shippingCents must be a safe integer greater than or equal to 0; received an integer outside the safe range',
    );
  });

  it('rejects a commission rate above 10000 bps that would drive the seller transfer negative', () => {
    expectRangeError(
      () =>
        computeShopTotals([{ unitPriceCents: 1000, quantity: 1 }], {
          shippingCents: 0,
          platformFeeBps: 20_000,
        }),
      'transferAmountCents must be a safe integer greater than or equal to 0; received an integer outside the safe range',
    );
  });

  it('accepts the 10000-bps boundary and transfers exactly the shipping', () => {
    const totals = computeShopTotals([{ unitPriceCents: 1000, quantity: 1 }], {
      shippingCents: 250,
      platformFeeBps: 10_000,
    });

    expect(totals.platformFeeCents).toBe(1000);
    expect(totals.transferAmountCents).toBe(totals.shippingCents);
    expectExactCentAmounts(totals);
  });

  it('names the class of an invalid value instead of echoing the caller payload', () => {
    const message = errorMessageOf(() =>
      computeShopTotals([{ unitPriceCents: 100, quantity: 1 }], {
        shippingCents: 12.5,
        platformFeeBps: DEFAULT_PLATFORM_FEE_BPS,
      }),
    );

    expect(message).toContain('shippingCents');
    expect(message).toContain('a fractional number');
    expect(message).not.toContain('12.5');
  });
});

describe('computeOrderTotals', () => {
  const shopA = computeShopTotals(
    [
      { unitPriceCents: 1999, quantity: 2 },
      { unitPriceCents: 250, quantity: 1 },
    ],
    { shippingCents: 0, platformFeeBps: DEFAULT_PLATFORM_FEE_BPS },
  );
  const shopB = computeShopTotals([{ unitPriceCents: 4000, quantity: 1 }], {
    shippingCents: 599,
    platformFeeBps: DEFAULT_PLATFORM_FEE_BPS,
  });

  // Each row is [expected subtotal, expected shipping, expected total, the shop
  // orders summed]: every shop's shipping is charged, and no tax or fee term is
  // added to the buyer's total.
  const sumCases: Array<[number, number, number, OrderShopTotals[]]> = [
    [
      8997,
      1799,
      10796,
      [
        { subtotalCents: 6497, shippingCents: 599 },
        { subtotalCents: 2500, shippingCents: 1200 },
      ],
    ],
    [
      3500,
      450,
      3950,
      [
        { subtotalCents: 1000, shippingCents: 0 },
        { subtotalCents: 2500, shippingCents: 450 },
      ],
    ],
    [
      300,
      1500,
      1800,
      [
        { subtotalCents: 100, shippingCents: 500 },
        { subtotalCents: 100, shippingCents: 500 },
        { subtotalCents: 100, shippingCents: 500 },
      ],
    ],
    [
      5555,
      999,
      6554,
      [
        { subtotalCents: 1234, shippingCents: 999 },
        { subtotalCents: 4321, shippingCents: 0 },
      ],
    ],
  ];

  it.each(sumCases)(
    'sums the shop subtotals into %d cents and the shipping into %d cents for a %d-cent order total',
    (subtotalCents, shippingCents, totalCents, shops) => {
      const totals = computeOrderTotals(shops);

      expect(totals.subtotalCents).toBe(subtotalCents);
      expect(totals.shippingCents).toBe(shippingCents);
      expect(totals.totalCents).toBe(totalCents);
      expect(totals.totalCents).toBe(totals.subtotalCents + totals.shippingCents);
      expectExactOrderAmounts(totals);
    },
  );

  it('charges the buyer the full subtotal plus shipping and never deducts the commission', () => {
    const secondShop = computeShopTotals([{ unitPriceCents: 4000, quantity: 2 }], {
      shippingCents: 500,
      platformFeeBps: DEFAULT_PLATFORM_FEE_BPS,
    });
    const bigShop = computeShopTotals([{ unitPriceCents: 10000, quantity: 1 }], {
      shippingCents: 800,
      platformFeeBps: DEFAULT_PLATFORM_FEE_BPS,
    });

    const scenarios: Array<{
      shops: [ShopTotals, ShopTotals];
      subtotalCents: number;
      shippingCents: number;
      totalCents: number;
      commissionsCents: number;
      transfersCents: number;
    }> = [
      {
        shops: [shopA, shopB],
        subtotalCents: 8248,
        shippingCents: 599,
        totalCents: 8847,
        commissionsCents: 637 + 600,
        transfersCents: 3611 + 3999,
      },
      {
        shops: [bigShop, secondShop],
        subtotalCents: 18000,
        shippingCents: 1300,
        totalCents: 19300,
        commissionsCents: 1500 + 1200,
        transfersCents: 9300 + 7300,
      },
    ];

    for (const scenario of scenarios) {
      const [first, second] = scenario.shops;
      const totals = computeOrderTotals(scenario.shops);
      const commissions = first.platformFeeCents + second.platformFeeCents;
      const transfers = first.transferAmountCents + second.transferAmountCents;

      expect(commissions).toBe(scenario.commissionsCents);
      expect(transfers).toBe(scenario.transfersCents);
      expect(totals.subtotalCents).toBe(scenario.subtotalCents);
      expect(totals.shippingCents).toBe(scenario.shippingCents);
      expect(totals.totalCents).toBe(scenario.totalCents);
      // What the buyer is charged is exactly every shop's subtotal plus its
      // shipping: the commission is part of that total, not an addition to it.
      expect(totals.totalCents).toBe(totals.subtotalCents + totals.shippingCents);
      expect(totals.totalCents).toBe(transfers + commissions);
      expect(totals.totalCents).toBeGreaterThan(transfers);
      expectExactOrderAmounts(totals);
    }
  });

  it.each([
    [2000, 599, 2599],
    [4248, 0, 4248],
  ])(
    'prices a single-shop order of %d cents with %d cents of shipping at a %d-cent total',
    (subtotalCents, shippingCents, totalCents) => {
      const totals = computeOrderTotals([{ subtotalCents, shippingCents }]);

      expect(totals.subtotalCents).toBe(subtotalCents);
      expect(totals.shippingCents).toBe(shippingCents);
      expect(totals.totalCents).toBe(totalCents);
      expectExactOrderAmounts(totals);
    },
  );

  it('refuses to price an order with no shop orders', () => {
    const shops: OrderShopTotals[] = [];

    expectRangeError(
      () => computeOrderTotals(shops),
      'shops must contain at least one shop order to price an order; received an empty array',
    );
  });

  // Each row is [the refused value, the shop-order field it is passed as, how the error
  // describes its class]: both operands of a shop order are validated before either is
  // summed, because totalCents is the amount the buyer is charged.
  const invalidShopAmounts: Array<[number, keyof OrderShopTotals, string]> = [
    [Number.NaN, 'subtotalCents', 'NaN'],
    [Number.NaN, 'shippingCents', 'NaN'],
    [Number.POSITIVE_INFINITY, 'subtotalCents', 'Infinity'],
    [Number.POSITIVE_INFINITY, 'shippingCents', 'Infinity'],
    [Number.NEGATIVE_INFINITY, 'subtotalCents', '-Infinity'],
    [Number.NEGATIVE_INFINITY, 'shippingCents', '-Infinity'],
    [10.5, 'subtotalCents', 'a fractional number'],
    [10.5, 'shippingCents', 'a fractional number'],
    [-1, 'subtotalCents', 'an integer outside the safe range'],
    [-1, 'shippingCents', 'an integer outside the safe range'],
    [Number.MAX_SAFE_INTEGER + 1, 'subtotalCents', 'an integer outside the safe range'],
    [Number.MAX_SAFE_INTEGER + 1, 'shippingCents', 'an integer outside the safe range'],
  ];

  it.each(invalidShopAmounts)('rejects %s as a shop order %s', (value, field, described) => {
    expectRangeError(
      () => computeOrderTotals([{ subtotalCents: 1000, shippingCents: 500, [field]: value }]),
      `${field} must be a safe integer greater than or equal to 0; received ${described}`,
    );
  });

  // Each row is [the derived order field that leaves the safe range, the shop orders
  // summed, how the error describes its class]: every shop amount is a safe integer on
  // its own, so only the accumulation can put the derived value out of range.
  const sumOverflowCases: Array<[keyof OrderTotals, OrderShopTotals[], string]> = [
    [
      'subtotalCents',
      [
        { subtotalCents: 6_300_000_000_000_000, shippingCents: 0 },
        { subtotalCents: 6_300_000_000_000_000, shippingCents: 0 },
      ],
      'an integer outside the safe range',
    ],
    [
      'shippingCents',
      [
        { subtotalCents: 0, shippingCents: 6_300_000_000_000_000 },
        { subtotalCents: 0, shippingCents: 6_300_000_000_000_000 },
      ],
      'an integer outside the safe range',
    ],
    [
      'totalCents',
      [
        { subtotalCents: 6_300_000_000_000_000, shippingCents: 0 },
        { subtotalCents: 0, shippingCents: 6_300_000_000_000_000 },
      ],
      'an integer outside the safe range',
    ],
  ];

  it.each(sumOverflowCases)(
    'rejects a %s sum that leaves the safe-integer range although every shop amount is safe',
    (field, shops, described) => {
      const subtotalCents = shops.reduce((sum, shop) => sum + shop.subtotalCents, 0);
      const shippingCents = shops.reduce((sum, shop) => sum + shop.shippingCents, 0);
      const derived: OrderTotals = {
        subtotalCents,
        shippingCents,
        totalCents: subtotalCents + shippingCents,
      };

      for (const shop of shops) {
        expect(Number.isSafeInteger(shop.subtotalCents)).toBe(true);
        expect(Number.isSafeInteger(shop.shippingCents)).toBe(true);
      }
      expect(Number.isSafeInteger(derived[field])).toBe(false);

      expectRangeError(
        () => computeOrderTotals(shops),
        `${field} must be a safe integer greater than or equal to 0; received ${described}`,
      );
    },
  );
});
