import { describe, expect, it } from 'vitest';

import { formatBpsAsPercent, formatDate, formatDateTime, formatDayLabel } from '@/lib/format';

// The em dash the module renders in place of a value it cannot format. Written as
// an escape so the assertion does not depend on how this file is encoded.
const FALLBACK = '\u2014';

const UTC_DATE = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

const UTC_DAY_LABEL = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

describe('formatDate', () => {
  it.each([
    ['2026-03-05T23:30:00Z', 'Mar 5, 2026'],
    ['2026-01-01T00:00:00Z', 'Jan 1, 2026'],
    ['2026-12-31T12:00:00Z', 'Dec 31, 2026'],
    ['2026-03-05', 'Mar 5, 2026'],
    ['1969-12-31T23:59:59Z', 'Dec 31, 1969'],
  ])('formats %s as the UTC calendar date %s', (input, expected) => {
    expect(formatDate(input)).toBe(expected);
  });

  it('accepts a Date instance as well as a string', () => {
    expect(formatDate(new Date('2026-07-04T12:00:00Z'))).toBe('Jul 4, 2026');
  });

  it('pins the output to UTC across the day boundary', () => {
    expect(formatDate('2026-03-05T23:59:59Z')).toBe('Mar 5, 2026');
    expect(formatDate('2026-03-06T00:00:00Z')).toBe('Mar 6, 2026');
    // 23:30 at a -05:00 offset is already the next UTC day.
    expect(formatDate('2026-03-05T23:30:00-05:00')).toBe('Mar 6, 2026');
  });

  it('agrees with a UTC-pinned Intl formatter for instants through a leap day', () => {
    const instants = [
      '2024-02-29T00:00:00Z',
      '2025-06-15T12:00:00Z',
      '2026-03-05T23:59:59Z',
      '2030-11-01T06:45:00Z',
    ];

    for (const instant of instants) {
      expect(formatDate(instant)).toBe(UTC_DATE.format(new Date(instant)));
    }
  });

  it.each([
    ['an unparseable string', 'not a date'],
    ['an empty string', ''],
    ['an invalid Date instance', new Date(Number.NaN)],
  ])('renders the fallback for %s rather than throwing inside a page', (_label, input) => {
    expect(formatDate(input)).toBe(FALLBACK);
    expect(formatDateTime(input)).toBe(FALLBACK);
    expect(formatDayLabel(input)).toBe(FALLBACK);
  });
});

describe('formatDateTime', () => {
  it('renders the UTC date and clock time with plain spaces', () => {
    const formatted = formatDateTime('2026-03-05T14:30:00Z');

    expect(formatted).toBe('Mar 5, 2026, 2:30 PM');
    // ICU releases differ on the space before the day period; the module folds
    // non-breaking variants so server and browser render the same bytes.
    expect(formatted).not.toMatch(/[\u00a0\u202f]/);
  });

  it.each([
    ['2026-03-05T00:05:00Z', 'Mar 5, 2026, 12:05 AM'],
    ['2026-03-05T12:00:00Z', 'Mar 5, 2026, 12:00 PM'],
    ['2026-03-05T23:59:00Z', 'Mar 5, 2026, 11:59 PM'],
  ])('formats %s as %s', (instant, expected) => {
    expect(formatDateTime(instant)).toBe(expected);
  });

  it('accepts a Date instance', () => {
    expect(formatDateTime(new Date('2026-07-04T09:15:00Z'))).toBe('Jul 4, 2026, 9:15 AM');
  });
});

describe('formatDayLabel', () => {
  it.each([
    ['2026-03-05T14:30:00Z', 'Mar 5'],
    ['2026-12-31T23:59:00Z', 'Dec 31'],
    ['2026-01-01T00:00:00Z', 'Jan 1'],
  ])('formats %s as the short UTC day label %s', (instant, expected) => {
    expect(formatDayLabel(instant)).toBe(expected);
  });

  it('agrees with a UTC-pinned day-label formatter', () => {
    const instants = ['2024-02-29T23:00:00Z', '2026-03-05T00:30:00Z', '2026-12-31T12:00:00Z'];

    for (const instant of instants) {
      expect(formatDayLabel(instant)).toBe(UTC_DAY_LABEL.format(new Date(instant)));
    }
  });
});

describe('formatBpsAsPercent', () => {
  it.each([
    [1500, '15.00%'],
    [0, '0.00%'],
    [2000, '20.00%'],
    [250, '2.50%'],
    [1, '0.01%'],
    [5000, '50.00%'],
    [1999, '19.99%'],
    [12345, '123.45%'],
  ])('formats %d basis points as %s with two decimals', (bps, expected) => {
    expect(formatBpsAsPercent(bps)).toBe(expected);
  });

  it('always shows both fraction digits, even for a whole percentage', () => {
    const twoDecimals = new Intl.NumberFormat('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

    for (const bps of [0, 100, 1500, 2000, 5000]) {
      const formatted = formatBpsAsPercent(bps);
      expect(formatted).toBe(`${twoDecimals.format(bps / 100)}%`);
      expect(formatted).toMatch(/^\d+\.\d{2}%$/);
    }
  });

  it('renders a negative rate as supplied rather than clamping it', () => {
    expect(formatBpsAsPercent(-1500)).toBe('-15.00%');
  });

  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
  ])('renders the fallback for %s instead of a malformed percent sign', (_label, bps) => {
    expect(formatBpsAsPercent(bps)).toBe(FALLBACK);
  });

  it('prints the fallback as a single em dash with no percent sign', () => {
    expect(formatBpsAsPercent(Number.NaN)).toBe('\u2014');
    expect(formatBpsAsPercent(Number.POSITIVE_INFINITY)).not.toContain('%');
  });
});
