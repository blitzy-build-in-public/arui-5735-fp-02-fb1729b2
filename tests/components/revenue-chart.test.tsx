import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { RevenueChart, type RevenueChartProps } from '@/components/seller/revenue-chart';
import { formatCents } from '@/lib/money';

// jsdom ships no layout engine and no ResizeObserver, while Recharts' ResponsiveContainer
// constructs an observer on mount and draws the series only once it has been measured. Providing
// the missing browser API with a concrete content rect lets the chart render without fabricating
// props on the component or suppressing any console output.
const MEASURED_SIZE = { width: 640, height: 256 };

function measuredEntry(target: Element): ResizeObserverEntry {
  const { width, height } = MEASURED_SIZE;
  return {
    target,
    contentRect: {
      x: 0,
      y: 0,
      width,
      height,
      top: 0,
      right: width,
      bottom: height,
      left: 0,
      toJSON: () => ({ x: 0, y: 0, width, height, top: 0, right: width, bottom: height, left: 0 }),
    },
    borderBoxSize: [],
    contentBoxSize: [],
    devicePixelContentBoxSize: [],
  };
}

class MeasuringResizeObserver implements ResizeObserver {
  private readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }

  observe(target: Element): void {
    this.callback([measuredEntry(target)], this);
  }

  unobserve(): void {}

  disconnect(): void {}
}

globalThis.ResizeObserver = MeasuringResizeObserver;

/** The one-bucket series the three-bucket fixture starts from. */
const SINGLE_DAY_SERIES: RevenueChartProps['data'] = [
  { day: '2025-03-01', label: 'Mar 1', revenueCents: 12345, orderCount: 3 },
];

const SERIES: RevenueChartProps['data'] = [
  ...SINGLE_DAY_SERIES,
  { day: '2025-03-02', label: 'Mar 2', revenueCents: 0, orderCount: 0 },
  { day: '2025-03-03', label: 'Mar 3', revenueCents: 500, orderCount: 1 },
];

/** 12345 + 0 + 500, the total the caption must report for `SERIES`. */
const SERIES_TOTAL_CENTS = 12845;
const SINGLE_DAY_TOTAL_CENTS = 12345;

/** Labels that cannot be mistaken for a date the chart might have derived itself. */
const LABELLED_BUCKETS: RevenueChartProps['data'] = [
  { day: '2025-04-01', label: 'Bucket A', revenueCents: 100, orderCount: 1 },
  { day: '2025-04-02', label: 'Bucket B', revenueCents: 200, orderCount: 2 },
];

const LABELLED_TOTAL_CENTS = 300;

function getChartFigure(): HTMLElement {
  return screen.getByRole('img');
}

/** The figure's accessible name and rendered text joined, so a formatted amount needs no RegExp. */
function figureTextAlternative(figure: HTMLElement): string {
  return `${figure.getAttribute('aria-label') ?? ''}\n${figure.textContent ?? ''}`;
}

function figureCaptionText(figure: HTMLElement): string {
  return figure.querySelector('figcaption')?.textContent ?? '';
}

describe('RevenueChart', () => {
  it('renders one figure carrying the image role, named by its caption', () => {
    render(<RevenueChart data={SERIES} days={SERIES.length} />);

    const figure = getChartFigure();
    const captionText = figureCaptionText(figure);

    expect(figure.tagName).toBe('FIGURE');
    expect(figure.querySelector('figcaption')).not.toBeNull();
    expect(captionText).not.toBe('');
    expect(figure).toHaveAccessibleName(captionText.trim());
    expect(screen.getAllByRole('img')).toHaveLength(1);
  });

  it('reports the series total as a formatted currency amount, never as raw cents', () => {
    render(<RevenueChart data={SERIES} days={SERIES.length} />);

    const textAlternative = figureTextAlternative(getChartFigure());

    expect(textAlternative).toContain(formatCents(SERIES_TOTAL_CENTS));
    expect(textAlternative).not.toContain(String(SERIES_TOTAL_CENTS));
  });

  it.each([
    { suppliedDays: 7, rangeDays: 7 },
    { suppliedDays: undefined, rangeDays: SERIES.length },
  ])(
    'states the range as the last $rangeDays days when the days prop is $suppliedDays',
    ({ suppliedDays, rangeDays }) => {
      render(<RevenueChart data={SERIES} days={suppliedDays} />);

      const textAlternative = figureTextAlternative(getChartFigure());

      expect(textAlternative).toContain(`last ${rangeDays} days`);
      expect(textAlternative).toContain(formatCents(SERIES_TOTAL_CENTS));
    },
  );

  it.each([{ suppliedDays: 1 }, { suppliedDays: undefined }])(
    'still names a figure rendered from a single bucket when the days prop is $suppliedDays',
    ({ suppliedDays }) => {
      render(<RevenueChart data={SINGLE_DAY_SERIES} days={suppliedDays} />);

      const figure = getChartFigure();
      const captionText = figureCaptionText(figure);

      expect(figure).toHaveAccessibleName(/\S/);
      expect(captionText).toContain(formatCents(SINGLE_DAY_TOTAL_CENTS));
      // A one-day range takes the singular noun in the caption and in the accessible name alike,
      // whether the range came from the prop or from the single bucket's own length.
      expect(captionText).toContain('last 1 day,');
      expect(captionText).not.toContain('last 1 days');
      expect(figure).toHaveAccessibleName(/last 1 day,/);
      expect(figure).not.toHaveAccessibleName(/last 1 days/);
    },
  );

  it('shows the empty state instead of a chart when the series holds no buckets', () => {
    render(<RevenueChart data={[]} days={30} />);

    expect(screen.getByText('No sales yet')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('draws the axis labels and the total from the buckets it is handed', () => {
    render(<RevenueChart data={LABELLED_BUCKETS} days={LABELLED_BUCKETS.length} />);

    const textAlternative = figureTextAlternative(getChartFigure());

    expect(textAlternative).toContain('Bucket A');
    expect(textAlternative).toContain('Bucket B');
    expect(textAlternative).toContain(formatCents(LABELLED_TOTAL_CENTS));
    expect(textAlternative).not.toContain('2025-04');
  });
});
