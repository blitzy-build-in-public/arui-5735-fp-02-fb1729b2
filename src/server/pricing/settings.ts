import { prisma } from '@/lib/prisma';

// The single owner of the platform commission: this module is the only code that reads or
// writes PlatformSetting. It performs no authorization of its own — the administrator check
// belongs to the server action that delegates here — and it keeps no cached rate, so a
// commission change prices the next checkout immediately. Callers read the rate once and
// snapshot it onto each shop order; stored amounts are never recomputed from this module.

/** The primary key of the single PlatformSetting row that holds the commission. */
export const PLATFORM_FEE_KEY = 'platform_fee_bps';

/** The commission applied when the setting row is absent: 1500 basis points, i.e. 15.00%. */
export const DEFAULT_PLATFORM_FEE_BPS = 1500;

/** The lowest accepted commission in basis points. */
export const MIN_PLATFORM_FEE_BPS = 0;

/** The highest accepted commission in basis points (50.00%), matching platformFeeSchema. */
export const MAX_PLATFORM_FEE_BPS = 5000;

/** Names the class of an unusable commission without echoing the caller's value into a message. */
function classifyInvalidBps(bps: number): string {
  if (Number.isNaN(bps)) {
    return 'NaN';
  }
  if (!Number.isFinite(bps)) {
    return bps > 0 ? 'Infinity' : '-Infinity';
  }
  if (!Number.isInteger(bps)) {
    return 'a fractional number';
  }
  return 'an integer outside the accepted range';
}

/** The single test for an acceptable commission: a whole number of basis points within the range. */
function isAcceptedBps(bps: number): boolean {
  return Number.isSafeInteger(bps) && bps >= MIN_PLATFORM_FEE_BPS && bps <= MAX_PLATFORM_FEE_BPS;
}

/** Rejects a commission that could not be stored, before the database is touched at all. */
function assertAcceptedBps(bps: number): void {
  if (!isAcceptedBps(bps)) {
    throw new RangeError(
      `bps must be a safe integer between ${MIN_PLATFORM_FEE_BPS} and ${MAX_PLATFORM_FEE_BPS} inclusive; received ${classifyInvalidBps(bps)}`,
    );
  }
}

/**
 * Parses the stored value, which is a string column. A present row holding anything other
 * than a whole number of basis points in range is a corrupt setting rather than a missing
 * one, so it throws instead of quietly falling back to the default rate: pricing an order
 * under a rate nobody chose would silently change what every seller is paid.
 */
function parseStoredFeeBps(storedValue: string): number {
  // Digits only: this rejects a sign, a decimal point, an exponent, padding and an empty
  // value in one check, so '15.5', '-100', 'abc', ' 1500' and '' are all refused.
  const bps = /^\d+$/.test(storedValue) ? Number.parseInt(storedValue, 10) : Number.NaN;
  if (!isAcceptedBps(bps)) {
    // The message names the key and the accepted shape but never the stored value, because
    // this text reaches logs. A plain Error is deliberate: an unreadable setting is a server
    // fault for the route error boundary, not a user-facing domain failure.
    throw new Error(
      `Platform setting ${PLATFORM_FEE_KEY} is unreadable: its value must be an integer between ${MIN_PLATFORM_FEE_BPS} and ${MAX_PLATFORM_FEE_BPS} inclusive`,
    );
  }
  return bps;
}

/** Reads the platform commission in basis points, falling back to 1500 only when the setting row is absent. */
export async function getPlatformFeeBps(): Promise<number> {
  const row = await prisma.platformSetting.findUnique({
    where: { key: PLATFORM_FEE_KEY },
    select: { value: true },
  });

  if (row === null) {
    return DEFAULT_PLATFORM_FEE_BPS;
  }

  return parseStoredFeeBps(row.value);
}

/** Writes the platform commission in basis points, recording who changed it and when, and returns the persisted value. */
export async function updatePlatformFeeBps(
  bps: number,
  updatedById: string | null = null,
): Promise<number> {
  // The administrator action already rejects an out-of-range rate at its zod boundary; this
  // guard is the service's own, so a direct call cannot store a commission no checkout could use.
  assertAcceptedBps(bps);

  // One upsert on the primary key: a read-then-write would race two administrators saving at
  // once, and the explicit timestamp keeps the recorded moment the one this call wrote.
  const updatedAt = new Date();
  await prisma.platformSetting.upsert({
    where: { key: PLATFORM_FEE_KEY },
    create: {
      key: PLATFORM_FEE_KEY,
      value: String(bps),
      updatedById,
      updatedAt,
    },
    update: {
      value: String(bps),
      updatedById,
      updatedAt,
    },
  });

  // The column stores a string; the caller gets back the integer it just persisted, so the
  // admin form can render the saved rate without a second read.
  return bps;
}
