/**
 * Decimal-price boundary: the one module that turns a typed dollar amount into
 * an integer cent count and a cent count back into display text. It has no
 * imports so both server modules and client components can depend on it without
 * pulling in runtime configuration.
 */

const DECIMAL_DOLLAR_PATTERN = /^\d+(\.\d{1,2})?$/;

/** Largest whole-dollar part whose cent value still fits in a safe integer. */
const MAX_WHOLE_DOLLARS = Math.floor(Number.MAX_SAFE_INTEGER / 100);

const INVALID_PRICE_MESSAGE =
  'Invalid price: expected a dollar amount with at most two decimal places';

const INVALID_CENTS_MESSAGE = 'Invalid cents amount';

// Locale and currency are fixed because the marketplace trades in USD only;
// routing display through Intl keeps a later locale a change to this constant.
const USD_FORMATTER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * Parses a plain decimal dollar amount into an exact integer cent count using
 * string and integer arithmetic only, so no binary floating-point error can
 * reach the value.
 *
 * Accepts digits with an optional one- or two-digit fraction ("12", "12.5",
 * "12.50") after trimming surrounding whitespace; every other shape is
 * rejected. The 100-cent minimum product price is a catalogue rule enforced by
 * the validation schema, not a parsing rule, so "0" and "0.50" parse here.
 *
 * @throws {Error} when the input is not a plain dollar amount with at most two
 * decimal places, or its cent value would exceed the safe integer range.
 */
export function parsePriceToCents(input: string): number {
  const value = input.trim();
  if (!DECIMAL_DOLLAR_PATTERN.test(value)) {
    // The received value is never echoed into the message: a rejection may be
    // logged, and logs must not carry user input.
    throw new Error(INVALID_PRICE_MESSAGE);
  }

  const decimalPointIndex = value.indexOf('.');
  const wholePart = decimalPointIndex === -1 ? value : value.slice(0, decimalPointIndex);
  const fractionPart = decimalPointIndex === -1 ? '' : value.slice(decimalPointIndex + 1);

  const wholeDollars = Number(wholePart);
  if (wholeDollars > MAX_WHOLE_DOLLARS) {
    throw new Error(INVALID_PRICE_MESSAGE);
  }

  const paddedFraction = (fractionPart + '00').slice(0, 2);
  const cents = wholeDollars * 100 + Number(paddedFraction);
  // The whole-dollar guard admits the top dollar value, whose cents past .91
  // would exceed Number.MAX_SAFE_INTEGER and round to an inexact count.
  if (!Number.isSafeInteger(cents)) {
    throw new Error(INVALID_PRICE_MESSAGE);
  }
  return cents;
}

/**
 * Renders an integer cent amount as a USD currency string.
 *
 * Display only: computed amounts are rounded in the pricing module, never here,
 * so a non-integer or non-finite value is rejected rather than silently
 * adjusted.
 *
 * @throws {Error} when the amount is not a finite integer cent count.
 */
export function formatCents(cents: number): string {
  if (!Number.isInteger(cents) || !Number.isFinite(cents)) {
    throw new Error(INVALID_CENTS_MESSAGE);
  }
  return USD_FORMATTER.format(cents / 100);
}
