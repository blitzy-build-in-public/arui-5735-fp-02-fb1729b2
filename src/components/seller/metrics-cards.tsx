import type { ReactElement } from 'react';

import { Card } from '@/components/ui/card';
import { cn } from '@/lib/cn';
import { formatCents } from '@/lib/money';

export type MetricsCardsProps = {
  metrics: {
    revenueCents: number;
    unitsSold: number;
    openOrders: number;
    pendingTransferCents: number;
  };
  className?: string;
};

/**
 * Renders the seller dashboard's four metric tiles — revenue, units sold, open orders and pending
 * transfers — from the figures the dashboard reads through the analytics module, so every value
 * shown is a persisted amount rendered verbatim rather than arithmetic performed here.
 */
export function MetricsCards({ metrics, className }: MetricsCardsProps): ReactElement {
  const tiles: { label: string; value: string }[] = [
    { label: 'Revenue', value: formatCents(metrics.revenueCents) },
    { label: 'Units sold', value: String(metrics.unitsSold) },
    { label: 'Open orders', value: String(metrics.openOrders) },
    { label: 'Pending transfers', value: formatCents(metrics.pendingTransferCents) },
  ];

  // Each tile uses `Card` itself rather than `CardHeader` + `CardBody`: the label/value pairing is a
  // description list, whose only permitted shape for a grouped term and description is
  // `dl > div > dt + dd`. Card renders that single wrapper `div`, while CardHeader would inject a
  // heading, and a heading cannot sit inside a description list term.
  return (
    <dl className={cn('grid gap-4 sm:grid-cols-2 lg:grid-cols-4', className)}>
      {tiles.map((tile) => (
        <Card key={tile.label} className="p-4">
          <dt className="text-sm text-text-muted">{tile.label}</dt>
          <dd className="mt-1 text-2xl font-semibold text-text">{tile.value}</dd>
        </Card>
      ))}
    </dl>
  );
}
