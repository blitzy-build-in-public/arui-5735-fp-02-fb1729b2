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

/**
 * Message text of the rejection `parsePriceToCents` raises for `input`, failing
 * with a thrown error when the input was accepted after all.
 */
function rejectionMessageFor(input: string): string {
  try {
    parsePriceToCents(input);
  } catch (error) {
    if (error instanceof Error) return error.message;
    throw error;
  }
  throw new Error(`parsePriceToCents accepted ${JSON.stringify(input)}`);
}

describe('parsePriceToCents', () => {
  // `19.99 * 100` is 1998.9999999999998, `0.29 * 100` is 28.999999999999996 and
  // `8.20 * 100` is 819.9999999999999 in IEEE-754, so a float product that was
  // truncated would lose a cent on each of them; the ceiling case below is where
  // even a rounding float product drifts.
  const documentedConversions: Array<[string, number]> = [
    ['12.50', 1250],
    ['0.01', 1],
    ['19.99', 1999],
    ['1234.56', 123456],
    ['100.00', 10000],
    ['12', 1200],
    ['12.5', 1250],
    ['5', 500],
    ['5.5', 550],
    ['0.29', 29],
    ['8.20', 820],
  ];

  it.each(documentedConversions)('converts %s to %d cents', (input, expected) => {
    expect(parsePriceToCents(input)).toBe(expected);
  });

  it('returns an integer cent count that is never negative zero', () => {
    // The ceiling amounts are included because they are the only accepted
    // inputs whose cent count approaches the safe-integer limit.
    const acceptedInputs = [
      ...documentedConversions.map(([input]) => input),
      '90071992547409.91',
      '90071992547409.00',
    ];
    for (const input of acceptedInputs) {
      const cents = parsePriceToCents(input);
      expect(Number.isInteger(cents)).toBe(true);
      expect(Number.isSafeInteger(cents)).toBe(true);
      expect(cents).toBeGreaterThanOrEqual(0);
      expect(Object.is(cents, -0)).toBe(false);
    }
  });

  it('rejects more than two decimal places rather than rounding to a cent', () => {
    // A float-multiplying, rounding parser would return a cent count for both
    // inputs: Math.round(Number('0.005') * 100) is 1, so refusing rather than
    // truncating a sub-cent input is what separates exact cent parsing from a
    // rounded float product. The system's only half-up rounding of a fractional
    // cent is the commission calculation over an already-integer subtotal.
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

  // Every shape the grammar excludes: blank, non-numeric, a second decimal
  // point, a decimal comma, a negative sign, a currency symbol, a thousands
  // separator, a trailing point and a leading point.
  const malformedInputs = [
    '',
    '   ',
    'abc',
    '12.34.56',
    '12,50',
    '-5.00',
    '$12.50',
    '1,000.00',
    '12.',
    '.50',
  ];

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
      expect(Number.isInteger(cents)).toBe(true);
      expect(cents).toBe(9007199254740991);
      expect(Number.isSafeInteger(cents)).toBe(true);
      expect(cents).toBe(Number.MAX_SAFE_INTEGER);
    });

    it('accepts the whole-dollar amount at the top of the range', () => {
      const cents = parsePriceToCents('90071992547409.00');
      expect(Number.isInteger(cents)).toBe(true);
      expect(cents).toBe(9007199254740900);
    });

    it('keeps the cents digit exact at a magnitude where float multiplication drifts', () => {
      // At this magnitude a double cannot represent the hundredths digit: the
      // text parses to a nearby multiple of 1/64, so multiplying by 100 and
      // rounding lands one cent high, while the exact value 9007199254740901
      // still fits in a safe integer.
      expect(Math.round(Number('90071992547409.01') * 100)).toBe(9007199254740902);
      const cents = parsePriceToCents('90071992547409.01');
      expect(Number.isInteger(cents)).toBe(true);
      expect(Number.isSafeInteger(cents)).toBe(true);
      expect(cents).toBe(9007199254740901);
    });
  });

  // A malformed price and an out-of-range price are indistinguishable to the
  // caller: one generic message covers both, and it never repeats the supplied
  // input because a rejection may reach a log.
  describe('rejection message', () => {
    const rejectedInputs = [
      '',
      '   ',
      'abc',
      '12.34.56',
      '$12.50',
      '0.005',
      '90071992547409.99',
      '90071992547409.92',
      '90071992547410',
    ];

    it('reports one generic message for every rejected input', () => {
      const messages = rejectedInputs.map(rejectionMessageFor);
      const generic = messages[0];
      expect(generic).toBeDefined();
      for (const message of messages.slice(1)) {
        expect(message).toBe(generic);
      }
    });

    it('never echoes the rejected input into the message', () => {
      // The blank inputs are dropped as probes: an empty substring sits inside
      // every message and so could never detect an echo.
      const probes = rejectedInputs
        .map((input) => input.trim())
        .filter((probe) => probe.length > 0);
      expect(probes.length).toBeGreaterThan(0);
      for (const probe of probes) {
        expect(rejectionMessageFor(probe)).not.toContain(probe);
      }
    });
  });
});

describe('formatCents', () => {
  // A negative cent amount is display only: Intl renders it with a leading
  // minus sign, and no computed amount is ever negative because the pricing
  // module refuses a negative transfer amount.
  const formattedAmounts: Array<[number, string]> = [
    [1250, '$12.50'],
    [0, '$0.00'],
    [5, '$0.05'],
    [1, '$0.01'],
    [-5, '-$0.05'],
    [100000, '$1,000.00'],
  ];

  it.each(formattedAmounts)('formats %d cents as %s', (cents, expected) => {
    expect(formatCents(cents)).toBe(expected);
  });

  it.each([-5, 0, 1, 5, 99, 100, 1250, 1999, 100000])(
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
      const parsed = parsePriceToCents(displayed.replace(/[$,]/g, ''));
      expect(Number.isInteger(parsed)).toBe(true);
      expect(parsed).toBe(cents);
    }
  });

  it('formats a parsed price as the Intl text of its cent value', () => {
    for (const price of ['0.01', '9.99', '12.50', '19.99', '1234.56']) {
      const cents = parsePriceToCents(price);
      expect(Number.isInteger(cents)).toBe(true);
      expect(formatCents(cents)).toBe(usdFormat.format(cents / 100));
    }
  });
});
