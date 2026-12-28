/** A cart line as pricing needs it: an integer unit price in cents and a positive quantity. */
export type PriceableLine = {
  unitPriceCents: number;
  quantity: number;
};

/** A priced line: the caller's own line object with its computed line total attached. */
export type PricedLine<T extends PriceableLine = PriceableLine> = T & {
  lineTotalCents: number;
};

/** The per-shop-order inputs money is computed from: the chosen shipping price and the commission. */
export type ShopPricingParams = {
  shippingCents: number;
  platformFeeBps: number;
};

/** The computed amounts of one shop order, plus its lines carrying their line totals. */
export type ShopTotals<T extends PriceableLine = PriceableLine> = {
  lines: PricedLine<T>[];
  subtotalCents: number;
  shippingCents: number;
  platformFeeCents: number;
  platformFeeBps: number;
  transferAmountCents: number;
};

/** The subset of one shop order's totals the order level sums. */
export type OrderShopTotals = {
  subtotalCents: number;
  shippingCents: number;
};

/** The computed amounts charged for a whole order. */
export type OrderTotals = {
  subtotalCents: number;
  shippingCents: number;
  totalCents: number;
};

const BPS_DENOMINATOR = 10000;

/** Names the class of an invalid numeric value without echoing a caller payload into the error message. */
function classifyInvalidInteger(value: number): string {
  if (Number.isNaN(value)) {
    return 'NaN';
  }
  if (!Number.isFinite(value)) {
    return value > 0 ? 'Infinity' : '-Infinity';
  }
  if (!Number.isInteger(value)) {
    return 'a fractional number';
  }
  return 'an integer outside the safe range';
}

/** Single implementation of the integer invariant every monetary parameter of this module shares. */
function assertSafeIntegerAtLeast(value: number, minimum: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new RangeError(
      `${name} must be a safe integer greater than or equal to ${minimum}; received ${classifyInvalidInteger(value)}`,
    );
  }
}

/** Rejects a monetary amount or rate that is not a non-negative safe integer. */
function assertNonNegativeSafeInteger(value: number, name: string): void {
  assertSafeIntegerAtLeast(value, 0, name);
}

/** Rejects a quantity that is not a positive safe integer. */
function assertPositiveSafeInteger(value: number, name: string): void {
  assertSafeIntegerAtLeast(value, 1, name);
}

/** Rounds the commission once on a shop order's item subtotal; shipping is never commissionable. */
function computePlatformFeeCents(subtotalCents: number, platformFeeBps: number): number {
  const scaled = subtotalCents * platformFeeBps;
  // The commission product can leave the safe-integer range even when both operands are safe, and a float here would silently corrupt a cent value.
  if (!Number.isSafeInteger(scaled)) {
    throw new RangeError(
      `subtotalCents * platformFeeBps must be a safe integer; received ${classifyInvalidInteger(scaled)}`,
    );
  }
  // Math.round is half-up for the non-negative operands this module admits, so 1050 at 1500 bps yields 158.
  return Math.round(scaled / BPS_DENOMINATOR);
}

/** Computes one shop order's line totals, subtotal, commission and seller transfer amount, rounding the commission once. */
export function computeShopTotals<T extends PriceableLine>(
  lines: readonly T[],
  params: ShopPricingParams,
): ShopTotals<T> {
  if (lines.length === 0) {
    throw new RangeError(
      'lines must contain at least one line to price a shop order; received an empty array',
    );
  }

  assertNonNegativeSafeInteger(params.shippingCents, 'shippingCents');
  assertNonNegativeSafeInteger(params.platformFeeBps, 'platformFeeBps');

  const pricedLines: PricedLine<T>[] = [];
  let subtotalCents = 0;

  for (const line of lines) {
    assertNonNegativeSafeInteger(line.unitPriceCents, 'unitPriceCents');
    assertPositiveSafeInteger(line.quantity, 'quantity');

    const lineTotalCents = line.unitPriceCents * line.quantity;
    // Two safe integers can still multiply past the safe range, and a rounded product would carry into every amount derived from it.
    assertNonNegativeSafeInteger(lineTotalCents, 'lineTotalCents');
    subtotalCents += lineTotalCents;
    assertNonNegativeSafeInteger(subtotalCents, 'subtotalCents');
    pricedLines.push({ ...line, lineTotalCents });
  }

  const platformFeeCents = computePlatformFeeCents(subtotalCents, params.platformFeeBps);
  const grossCents = subtotalCents + params.shippingCents;
  // The commission comes off this exact sum, so it is checked before the fee is subtracted from it.
  assertNonNegativeSafeInteger(grossCents, 'subtotalCents + shippingCents');
  const transferAmountCents = grossCents - platformFeeCents;
  // A rate above 10000 bps charges more commission than the item subtotal, so the fee can exceed everything charged and drive the seller transfer below zero; the non-negative bound refuses that.
  assertNonNegativeSafeInteger(transferAmountCents, 'transferAmountCents');

  return {
    lines: pricedLines,
    subtotalCents,
    shippingCents: params.shippingCents,
    platformFeeCents,
    platformFeeBps: params.platformFeeBps,
    transferAmountCents,
  };
}

/** Sums the shop orders' subtotals and shipping into the order totals the buyer is charged. */
export function computeOrderTotals(shops: readonly OrderShopTotals[]): OrderTotals {
  if (shops.length === 0) {
    throw new RangeError(
      'shops must contain at least one shop order to price an order; received an empty array',
    );
  }

  let subtotalCents = 0;
  let shippingCents = 0;

  for (const shop of shops) {
    assertNonNegativeSafeInteger(shop.subtotalCents, 'subtotalCents');
    assertNonNegativeSafeInteger(shop.shippingCents, 'shippingCents');
    subtotalCents += shop.subtotalCents;
    assertNonNegativeSafeInteger(subtotalCents, 'subtotalCents');
    shippingCents += shop.shippingCents;
    assertNonNegativeSafeInteger(shippingCents, 'shippingCents');
  }

  const totalCents = subtotalCents + shippingCents;
  // totalCents is the PaymentIntent amount, so the sum of the two safe running totals is checked on its own rather than trusted to stay in range.
  assertNonNegativeSafeInteger(totalCents, 'totalCents');

  // The buyer is charged every shop's subtotal plus its shipping; the commission stays on the platform until each seller is transferred separately, so transfers are never summed into what is charged.
  return {
    subtotalCents,
    shippingCents,
    totalCents,
  };
}
