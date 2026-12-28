import { describe, expect, it } from 'vitest';

import { computeOrderTotals, computeShopTotals } from '@/server/pricing/calculate';

// Every computed cent value the pricing module returns must be an exact integer:
// the module admits integer inputs only and must never let a floating-point
// result through as a cent amount.
const centFields = (totals: {
  subtotalCents: number;
  shippingCents: number;
  platformFeeCents: number;
  transferAmountCents: number;
  lines: { lineTotalCents: number }[];
}): number[] => [
  totals.subtotalCents,
  totals.shippingCents,
  totals.platformFeeCents,
  totals.transferAmountCents,
  ...totals.lines.map((line) => line.lineTotalCents),
];

/** Returns the message of the error `fn` throws, failing when it throws nothing. */
function errorMessageOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected the call to throw, but it returned normally');
}

describe('computeShopTotals', () => {
  it('prices each line as unitPriceCents × quantity and sums them into the subtotal', () => {
    const totals = computeShopTotals(
      [
        { variantId: 'v-1', unitPriceCents: 1999, quantity: 3 },
        { variantId: 'v-2', unitPriceCents: 250, quantity: 2 },
      ],
      { shippingCents: 599, platformFeeBps: 1500 },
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
  });

  it('charges commission on the item subtotal only, never on the shipping price', () => {
    const lines = [{ unitPriceCents: 1050, quantity: 1 }];
    const freeShipping = computeShopTotals(lines, { shippingCents: 0, platformFeeBps: 1500 });
    const expensiveShipping = computeShopTotals(lines, { shippingCents: 25000, platformFeeBps: 1500 });

    // 1050 × 1500 / 10000 = 157.5, rounded half-up to 158.
    expect(freeShipping.platformFeeCents).toBe(158);
    expect(expensiveShipping.platformFeeCents).toBe(158);
    // The commission is identical at both shipping prices, so the seller's transfer
    // grows by exactly the extra shipping: no part of it is commissionable.
    expect(expensiveShipping.transferAmountCents - freeShipping.transferAmountCents).toBe(25000);
  });

  it('rounds a half cent half-up rather than to even', () => {
    // 70 × 1500 / 10000 = 10.5 exactly. Half-up yields 11; round-half-even would yield 10.
    const totals = computeShopTotals([{ unitPriceCents: 70, quantity: 1 }], {
      shippingCents: 0,
      platformFeeBps: 1500,
    });

    expect(totals.platformFeeCents).toBe(11);
    expect(totals.transferAmountCents).toBe(70 - 11);
  });

  it('rounds the commission once on the shop subtotal rather than on each line', () => {
    // Two lines of 35 cents: rounding each line first would give
    // round(5.25) + round(5.25) = 5 + 5 = 10, while the shop subtotal of 70
    // yields round(10.5) = 11. The module must produce the latter.
    const perLineRounding = Math.round((35 * 1500) / 10000) + Math.round((35 * 1500) / 10000);
    expect(perLineRounding).toBe(10);

    const totals = computeShopTotals(
      [
        { unitPriceCents: 35, quantity: 1 },
        { unitPriceCents: 35, quantity: 1 },
      ],
      { shippingCents: 0, platformFeeBps: 1500 },
    );

    expect(totals.subtotalCents).toBe(70);
    expect(totals.platformFeeCents).toBe(11);
    expect(totals.platformFeeCents).not.toBe(perLineRounding);
  });

  const feeCases: Array<[string, number, number, number]> = [
    ['rounds a fraction below the half cent down', 1001, 1500, 150],
    ['rounds an exact half cent up', 1030, 1500, 155],
    ['rounds another half cent up', 1050, 1500, 158],
    ['leaves an exact whole cent unchanged', 1000, 1500, 150],
    ['computes the 15% default on a round subtotal', 20000, 1500, 3000],
  ];

  it.each(feeCases)('%s', (_label, subtotalCents, platformFeeBps, expectedFeeCents) => {
    const totals = computeShopTotals([{ unitPriceCents: subtotalCents, quantity: 1 }], {
      shippingCents: 0,
      platformFeeBps,
    });

    expect(totals.platformFeeCents).toBe(expectedFeeCents);
    expect(totals.transferAmountCents).toBe(subtotalCents - expectedFeeCents);
  });

  it('applies a zero rate and the administrative maximum without clamping either way', () => {
    const lines = [{ unitPriceCents: 5000, quantity: 1 }];

    const zero = computeShopTotals(lines, { shippingCents: 700, platformFeeBps: 0 });
    expect(zero.platformFeeCents).toBe(0);
    expect(zero.platformFeeBps).toBe(0);
    expect(zero.transferAmountCents).toBe(5700);

    const top = computeShopTotals(lines, { shippingCents: 700, platformFeeBps: 5000 });
    expect(top.platformFeeCents).toBe(2500);
    expect(top.platformFeeBps).toBe(5000);
    expect(top.transferAmountCents).toBe(3200);
  });

  it('charges no commission on a zero-priced line but still charges its shipping', () => {
    const totals = computeShopTotals([{ unitPriceCents: 0, quantity: 4 }], {
      shippingCents: 995,
      platformFeeBps: 1500,
    });

    expect(totals.lines[0]?.lineTotalCents).toBe(0);
    expect(totals.subtotalCents).toBe(0);
    expect(totals.platformFeeCents).toBe(0);
    expect(totals.transferAmountCents).toBe(995);
  });

  it('returns integer cent values for every computed amount, with no float residue', () => {
    const totals = computeShopTotals(
      [
        { unitPriceCents: 1999, quantity: 3 },
        { unitPriceCents: 29, quantity: 7 },
      ],
      { shippingCents: 599, platformFeeBps: 1500 },
    );

    for (const cents of centFields(totals)) {
      expect(Number.isInteger(cents)).toBe(true);
      expect(Number.isSafeInteger(cents)).toBe(true);
    }
    expect(totals.subtotalCents).toBe(1999 * 3 + 29 * 7);
  });

  it('returns priced copies and leaves the caller lines untouched', () => {
    const line = { unitPriceCents: 500, quantity: 2 };
    const totals = computeShopTotals([line], { shippingCents: 0, platformFeeBps: 1500 });
    const [priced] = totals.lines;

    expect(line).toEqual({ unitPriceCents: 500, quantity: 2 });
    expect(Object.hasOwn(line, 'lineTotalCents')).toBe(false);
    expect(priced).toBeDefined();
    expect(priced).not.toBe(line);
    expect(priced).toEqual({ unitPriceCents: 500, quantity: 2, lineTotalCents: 1000 });
  });

  it('rejects an empty line list rather than pricing a zero-value shop order', () => {
    const params = { shippingCents: 500, platformFeeBps: 1500 };

    expect(() => computeShopTotals([], params)).toThrow(RangeError);
    expect(() => computeShopTotals([], params)).toThrow(
      'lines must contain at least one line to price a shop order; received an empty array',
    );
  });

  const invalidAmounts: Array<[string, number, string]> = [
    ['NaN', Number.NaN, 'NaN'],
    ['Infinity', Number.POSITIVE_INFINITY, 'Infinity'],
    ['-Infinity', Number.NEGATIVE_INFINITY, '-Infinity'],
    ['a fractional number', 12.5, 'a fractional number'],
    ['a negative number', -1, 'an integer outside the safe range'],
    ['a number above the safe-integer range', Number.MAX_SAFE_INTEGER + 1, 'an integer outside the safe range'],
  ];

  it.each(invalidAmounts)('rejects %s as shippingCents', (_label, shippingCents, described) => {
    expect(() =>
      computeShopTotals([{ unitPriceCents: 100, quantity: 1 }], { shippingCents, platformFeeBps: 1500 }),
    ).toThrow(
      `shippingCents must be a safe integer greater than or equal to 0; received ${described}`,
    );
  });

  it.each(invalidAmounts)('rejects %s as platformFeeBps', (_label, platformFeeBps, described) => {
    expect(() =>
      computeShopTotals([{ unitPriceCents: 100, quantity: 1 }], { shippingCents: 0, platformFeeBps }),
    ).toThrow(
      `platformFeeBps must be a safe integer greater than or equal to 0; received ${described}`,
    );
  });

  it.each(invalidAmounts)('rejects %s as unitPriceCents', (_label, unitPriceCents, described) => {
    expect(() =>
      computeShopTotals([{ unitPriceCents, quantity: 1 }], { shippingCents: 0, platformFeeBps: 1500 }),
    ).toThrow(
      `unitPriceCents must be a safe integer greater than or equal to 0; received ${described}`,
    );
  });

  const invalidQuantities: Array<[string, number, string]> = [
    ['NaN', Number.NaN, 'NaN'],
    ['Infinity', Number.POSITIVE_INFINITY, 'Infinity'],
    ['a fractional number', 1.5, 'a fractional number'],
    ['zero', 0, 'an integer outside the safe range'],
    ['a negative number', -2, 'an integer outside the safe range'],
    ['a number above the safe-integer range', Number.MAX_SAFE_INTEGER + 1, 'an integer outside the safe range'],
  ];

  it.each(invalidQuantities)('rejects %s as quantity', (_label, quantity, described) => {
    expect(() =>
      computeShopTotals([{ unitPriceCents: 100, quantity }], { shippingCents: 0, platformFeeBps: 1500 }),
    ).toThrow(`quantity must be a safe integer greater than or equal to 1; received ${described}`);
  });

  it('rejects a subtotal whose commission product leaves the safe-integer range', () => {
    // The subtotal itself is a safe integer, but subtotal × bps is not, so the
    // fee cannot be computed without losing cent precision.
    const subtotalCents = Number.MAX_SAFE_INTEGER;
    expect(Number.isSafeInteger(subtotalCents)).toBe(true);
    expect(Number.isSafeInteger(subtotalCents * 1500)).toBe(false);

    expect(() =>
      computeShopTotals([{ unitPriceCents: subtotalCents, quantity: 1 }], {
        shippingCents: 0,
        platformFeeBps: 1500,
      }),
    ).toThrow('subtotalCents * platformFeeBps must be a safe integer; received an integer outside the safe range');
  });

  it('names the class of an invalid value instead of echoing the caller payload', () => {
    const message = errorMessageOf(() =>
      computeShopTotals([{ unitPriceCents: 100, quantity: 1 }], {
        shippingCents: 12.5,
        platformFeeBps: 1500,
      }),
    );

    expect(message).toContain('shippingCents');
    expect(message).toContain('a fractional number');
    expect(message).not.toContain('12.5');
  });
});

describe('computeOrderTotals', () => {
  it('charges each shop subtotal plus its shipping once per shop order', () => {
    const totals = computeOrderTotals([
      { subtotalCents: 6497, shippingCents: 599 },
      { subtotalCents: 2500, shippingCents: 1200 },
    ]);

    expect(totals).toEqual({ subtotalCents: 8997, shippingCents: 1799, totalCents: 10796 });
  });

  it('prices a single-shop order at that shop subtotal plus its shipping', () => {
    expect(computeOrderTotals([{ subtotalCents: 2000, shippingCents: 599 }])).toEqual({
      subtotalCents: 2000,
      shippingCents: 599,
      totalCents: 2599,
    });
  });

  it('charges the shipping of every shop order rather than collapsing it', () => {
    const totals = computeOrderTotals([
      { subtotalCents: 100, shippingCents: 500 },
      { subtotalCents: 100, shippingCents: 500 },
      { subtotalCents: 100, shippingCents: 500 },
    ]);

    expect(totals.subtotalCents).toBe(300);
    expect(totals.shippingCents).toBe(1500);
    expect(totals.totalCents).toBe(1800);
  });

  it('leaves the commission on the platform instead of summing seller transfers into the total', () => {
    const platformFeeBps = 1500;
    const shopA = computeShopTotals([{ unitPriceCents: 10000, quantity: 1 }], {
      shippingCents: 800,
      platformFeeBps,
    });
    const shopB = computeShopTotals([{ unitPriceCents: 4000, quantity: 2 }], {
      shippingCents: 500,
      platformFeeBps,
    });
    const order = computeOrderTotals([shopA, shopB]);

    const commissions = shopA.platformFeeCents + shopB.platformFeeCents;
    const transfers = shopA.transferAmountCents + shopB.transferAmountCents;

    expect(commissions).toBe(1500 + 1200);
    expect(transfers).toBe(16600);
    expect(order).toEqual({ subtotalCents: 18000, shippingCents: 1300, totalCents: 19300 });
    // What the buyer is charged is exactly every shop's subtotal plus its
    // shipping: the commission is part of that total, not an addition to it.
    expect(order.totalCents).toBe(order.subtotalCents + order.shippingCents);
    expect(order.totalCents).toBe(transfers + commissions);
  });

  it('never adds a tax or fee term to the buyer total', () => {
    const shops = [
      { subtotalCents: 1234, shippingCents: 999 },
      { subtotalCents: 4321, shippingCents: 0 },
    ];
    const totals = computeOrderTotals(shops);

    const expectedSubtotal = shops.reduce((sum, shop) => sum + shop.subtotalCents, 0);
    const expectedShipping = shops.reduce((sum, shop) => sum + shop.shippingCents, 0);
    expect(totals.subtotalCents).toBe(expectedSubtotal);
    expect(totals.shippingCents).toBe(expectedShipping);
    expect(totals.totalCents).toBe(expectedSubtotal + expectedShipping);
    expect(Number.isInteger(totals.totalCents)).toBe(true);
  });

  it('rejects an empty shop list rather than pricing a zero-value order', () => {
    expect(() => computeOrderTotals([])).toThrow(RangeError);
    expect(() => computeOrderTotals([])).toThrow(
      'shops must contain at least one shop order to price an order; received an empty array',
    );
  });
});
