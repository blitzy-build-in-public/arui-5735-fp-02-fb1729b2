'use client';

import type { ReactElement } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { EmptyState } from '@/components/ui/empty-state';
import { cn } from '@/lib/cn';
import { formatCents } from '@/lib/money';

/** One dense UTC day bucket of a shop's revenue series, as the dashboard page supplies it. */
export type RevenueChartBucket = {
  /** UTC calendar day key in `YYYY-MM-DD` form. */
  day: string;
  /** Human label for that day, rendered along the horizontal axis. */
  label: string;
  /** Persisted shop revenue for the day, in integer cents. */
  revenueCents: number;
  /** Paid shop orders placed on that day. */
  orderCount: number;
};

export type RevenueChartProps = {
  /** Dense, zero-filled daily buckets; an empty array renders the empty state. */
  data: RevenueChartBucket[];
  /** Length of the series in days, when the caller knows it independently of `data.length`. */
  days?: number;
  className?: string;
};

/** Renders an axis or tooltip value that Recharts passes as its `ValueType` union. */
function formatRevenueValue(value: unknown): string {
  return formatCents(Number(value));
}

/** Renders the tooltip's day label, which Recharts passes as the raw bucket label. */
function formatTooltipLabel(label: unknown): string {
  return String(label);
}

/**
 * Seller revenue over a run of days as a bar chart of persisted daily totals.
 *
 * A Client Component because Recharts measures and draws in the browser; the series itself is
 * computed on the server by `src/server/analytics/shop-metrics.ts` and passed in through props, so
 * this module fetches nothing and imports no server code.
 *
 * The figure carries the whole accessible representation: `role="img"` with the caption as its
 * accessible name plus the same text in a visually hidden `figcaption`, while the drawing is
 * `aria-hidden="true"` so assistive technology reads the summary once instead of stray SVG text.
 */
export function RevenueChart({ data, days, className }: RevenueChartProps): ReactElement {
  if (data.length === 0) {
    return (
      <EmptyState
        title="No sales yet"
        description="Revenue appears here after your first paid order."
        className={className}
      />
    );
  }

  const rangeDays = days ?? data.length;
  // Plain integer addition of already-persisted cent buckets, for the caption text only: it never
  // feeds the chart data or any computed amount, and the pricing module owns every money figure.
  const totalCents = data.reduce((sum, bucket) => sum + bucket.revenueCents, 0);
  // Keyed on the resolved range, not on the `days` prop: a caller that omits `days` for a
  // single-bucket series still describes a one-day range and needs the singular noun.
  const rangeNoun = rangeDays === 1 ? 'day' : 'days';
  const caption = `Daily revenue over the last ${rangeDays} ${rangeNoun}, total ${formatCents(totalCents)}`;
  // A month-long series shows roughly eight labels; a short one shows every day.
  const tickInterval = data.length > 12 ? Math.ceil(data.length / 8) - 1 : 0;

  return (
    <figure
      role="img"
      aria-label={caption}
      className={cn('rounded-lg border border-border bg-surface p-4 shadow-sm', className)}
    >
      {/*
        Token colour channel: `globals.css` holds each colour as space-separated RGB channels that
        `tailwind.config.ts` wraps in a colour function, so a bare custom property is not a valid
        SVG paint.
        The chart therefore inherits its colour from theme utilities and each series paints with
        `currentColor`: the container supplies the hairline border token for the grid, each axis
        carries the muted text token for its ticks and the bar carries the brand token.
        The hover cursor is a Recharts-painted SVG rectangle: `fill: 'currentColor'` replaces the
        library's own `#ccc` default, and its tint is named through a Tailwind token utility class
        on the cursor shape (`fill-border/10`) instead of a literal opacity value.
      */}
      <div className="h-64 w-full text-border" aria-hidden="true">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="currentColor" vertical={false} />
            <XAxis
              dataKey="label"
              interval={tickInterval}
              tick={{ fill: 'currentColor' }}
              axisLine={false}
              tickLine={false}
              className="text-text-muted"
            />
            <YAxis
              width={72}
              tickFormatter={formatRevenueValue}
              tick={{ fill: 'currentColor' }}
              axisLine={false}
              tickLine={false}
              className="text-text-muted"
            />
            <Tooltip
              formatter={formatRevenueValue}
              labelFormatter={formatTooltipLabel}
              cursor={{ fill: 'currentColor', className: 'fill-border/10', stroke: 'none' }}
              wrapperClassName="text-text"
            />
            <Bar
              dataKey="revenueCents"
              name="Revenue"
              fill="currentColor"
              radius={0}
              className="text-brand-600"
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <figcaption className="sr-only">{caption}</figcaption>
    </figure>
  );
}
