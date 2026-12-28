/**
 * Intl-based display helpers for timestamps and commission rates.
 *
 * This is a leaf module: it imports nothing so that both Server Components and
 * Client Components (the seller revenue chart) can call it. It performs no
 * money arithmetic; the only arithmetic is the display-only basis-point
 * division in `formatBpsAsPercent`. Cent amounts are formatted by
 * `src/lib/money.ts` and every fee calculation belongs to `src/server/pricing`.
 */

/**
 * The single locale these helpers format for. Localisation is out of scope, so
 * a later locale change is an edit to this constant and nowhere else.
 */
const DISPLAY_LOCALE = 'en-US';

/**
 * Rendered in place of anything that is not a usable value, so one malformed
 * row cannot throw inside a server-rendered page.
 */
const FALLBACK = '\u2014';

/**
 * Every date formatter pins UTC: timestamps are stored in UTC and the revenue
 * series is bucketed by UTC day, so a rendered string must never depend on the
 * time zone of the machine that renders it.
 */
const DATE_FORMATTER = new Intl.DateTimeFormat(DISPLAY_LOCALE, {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat(DISPLAY_LOCALE, {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'UTC',
});

const DAY_LABEL_FORMATTER = new Intl.DateTimeFormat(DISPLAY_LOCALE, {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

/**
 * Formats the numeric part of a basis-point rate with a fixed two decimals;
 * the percent sign is appended by `formatBpsAsPercent`.
 */
const PERCENT_FORMATTER = new Intl.NumberFormat(DISPLAY_LOCALE, {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * Folds the non-breaking spaces some ICU releases emit in a day-period
 * separator to a plain space, so server and browser render the same bytes.
 */
function normalizeSpaces(formatted: string): string {
  return formatted.replace(/[\u00a0\u202f]/g, ' ');
}

/**
 * Coerces a `Date` or a string the `Date` constructor parses into a valid
 * `Date`, returning `null` when the value cannot be parsed.
 */
function toValidDate(value: Date | string): Date | null {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Formats a value with `formatter`, or returns the em dash for an unusable date. */
function formatWith(formatter: Intl.DateTimeFormat, value: Date | string): string {
  const date = toValidDate(value);
  return date === null ? FALLBACK : normalizeSpaces(formatter.format(date));
}

/**
 * Formats an order, shipment, delivery or review timestamp as a UTC calendar
 * date, e.g. `Mar 5, 2026`.
 */
export function formatDate(value: Date | string): string {
  return formatWith(DATE_FORMATTER, value);
}

/**
 * Formats a timestamp as a UTC calendar date and clock time, e.g.
 * `Mar 5, 2026, 2:30 PM`.
 */
export function formatDateTime(value: Date | string): string {
  return formatWith(DATE_TIME_FORMATTER, value);
}

/**
 * Formats a timestamp as a short UTC day label for a chart axis, e.g. `Mar 5`.
 */
export function formatDayLabel(value: Date | string): string {
  return formatWith(DAY_LABEL_FORMATTER, value);
}

/**
 * Formats a commission rate held in basis points as a percentage label, e.g.
 * `1500` becomes `15.00%`. This is a display label, never a fee input.
 */
export function formatBpsAsPercent(bps: number): string {
  if (!Number.isFinite(bps)) {
    return FALLBACK;
  }
  return `${PERCENT_FORMATTER.format(bps / 100)}%`;
}
