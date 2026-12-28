import { describe, expect, it } from 'vitest';

import { formatCents, parsePriceToCents } from '@/lib/money';

// The module's display contract is `en-US` USD with exactly two fraction
// digits, so the suite builds its own oracle from `Intl` instead of asserting
// hand-written strings alone.
const usdFormat = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

describe('parsePriceToCents', () => {
  // `19.99 * 100` is 1998.9999999999998 and `0.29 * 100` is 28.999999999999996 in
  // IEEE-754, so these cases prove the conversion works on the string digits and
  // integer cents rather than on a floating-point product.
  const documentedConversions: Array<[string, number]> = [
    ['12.50', 1250],
    ['0.01', 1],
    ['19.99', 1999],
    ['1234.56', 123456],
    ['100.00', 10000],
    ['12', 1200],
    ['12.5', 1250],
    ['0.29', 29],
    ['8.20', 820],
  ];

  it.each(documentedConversions)('converts %s to %d cents', (input, expected) => {
    expect(parsePriceToCents(input)).toBe(expected);
  });

  it('returns an integer cent count that is never negative zero', () => {
    for (const [input] of documentedConversions) {
      const cents = parsePriceToCents(input);
      expect(Number.isInteger(cents)).toBe(true);
      expect(cents).toBeGreaterThanOrEqual(0);
      expect(Object.is(cents, -0)).toBe(false);
    }
  });

  it('rejects more than two decimal places rather than rounding to a cent', () => {
    // A float-multiplying, rounding parser would return a cent count for both
    // inputs: Math.round(Number('0.005') * 100) is 1, so refusing them is what
    // separates exact cent parsing from a rounded float product.
    expect(Math.round(Number('0.005') * 100)).toBe(1);
    expect(() => parsePriceToCents('0.005')).toThrow();
    expect(() => parsePriceToCents('1.005')).toThrow();
  });

  it('resolves the half-dollar boundary strings exactly at whole cents', () => {
    // One decimal digit is the boundary of the accepted grammar: it names an
    // exact half-dollar amount (12.5 is 12 dollars and 50 cents), so the padded
    // fraction is the cent count itself. 2.05 * 100 is 204.99999999999997, which
    // a truncating float implementation would turn into 204.
    expect(Math.trunc(2.05 * 100)).toBe(204);
    expect(parsePriceToCents('12.5')).toBe(1250);
    expect(parsePriceToCents('0.15')).toBe(15);
    expect(parsePriceToCents('2.05')).toBe(205);
  });

  const malformedInputs = ['', 'abc', '12.34.56', '12,50', '-5.00', '   '];

  it.each(malformedInputs)('rejects the malformed input %j', (input) => {
    expect(() => parsePriceToCents(input)).toThrow();
  });

  describe('safe-integer ceiling', () => {
    it('rejects the top dollar value whose cents exceed Number.MAX_SAFE_INTEGER', () => {
      // A whole-dollar guard alone admits this input: 90071992547409 * 100 + 99
      // evaluates to 9007199254741000, which is neither the exact cent count nor
      // a safe integer.
      const naive = Number('90071992547409') * 100 + 99;
      expect(naive).toBe(9007199254741000);
      expect(Number.isSafeInteger(naive)).toBe(false);
      expect(() => parsePriceToCents('90071992547409.99')).toThrow();
    });

    it('rejects the first cent above Number.MAX_SAFE_INTEGER', () => {
      expect(() => parsePriceToCents('90071992547409.92')).toThrow();
    });

    it('rejects a whole-dollar amount above the whole-dollar ceiling', () => {
      expect(() => parsePriceToCents('90071992547410')).toThrow();
    });

    it('accepts the largest exact cent value at the ceiling', () => {
      const cents = parsePriceToCents('90071992547409.91');
      expect(cents).toBe(9007199254740991);
      expect(Number.isSafeInteger(cents)).toBe(true);
      expect(cents).toBe(Number.MAX_SAFE_INTEGER);
    });

    it('accepts the whole-dollar amount at the top of the range', () => {
      expect(parsePriceToCents('90071992547409.00')).toBe(9007199254740900);
    });
  });
});

describe('formatCents', () => {
  const formattedAmounts: Array<[number, string]> = [
    [1250, '$12.50'],
    [0, '$0.00'],
    [5, '$0.05'],
    [1, '$0.01'],
    [100000, '$1,000.00'],
  ];

  it.each(formattedAmounts)('formats %d cents as %s', (cents, expected) => {
    expect(formatCents(cents)).toBe(expected);
  });

  it.each([0, 1, 5, 99, 100, 1250, 1999, 100000])(
    'agrees with an Intl USD formatter for %d cents',
    (cents) => {
      expect(formatCents(cents)).toBe(usdFormat.format(cents / 100));
    },
  );

  it('rejects a non-integer cent amount instead of rounding it', () => {
    expect(() => formatCents(12.5)).toThrow();
    expect(() => formatCents(Number.NaN)).toThrow();
  });
});

describe('money round trip', () => {
  it('parses a formatted cent amount back to the same cent count', () => {
    for (const cents of [0, 1, 5, 99, 100, 1250, 1999, 100000]) {
      const displayed = formatCents(cents);
      expect(parsePriceToCents(displayed.replace(/[$,]/g, ''))).toBe(cents);
    }
  });

  it('formats a parsed price as the Intl text of its cent value', () => {
    for (const price of ['0.01', '9.99', '12.50', '19.99', '1234.56']) {
      const cents = parsePriceToCents(price);
      expect(formatCents(cents)).toBe(usdFormat.format(cents / 100));
    }
  });
});
