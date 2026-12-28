import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { cn } from '@/lib/cn';
import { formatCents } from '@/lib/money';

export type OrderSummaryProps = {
  lines?: { label: string; amountCents: number }[];
  subtotalCents: number;
  shippingCents: number;
  totalCents: number;
  title?: string;
  className?: string;
};

/** Renders the server-priced order summary (optional per-shop lines, subtotal, shipping, total) as a definition list. */
export function OrderSummary({
  lines,
  subtotalCents,
  shippingCents,
  totalCents,
  title,
  className,
}: OrderSummaryProps): JSX.Element {
  // A blank title would leave the card without a heading, so the default stands in for it.
  const heading = title?.trim() ? title : 'Order summary';

  return (
    <Card className={className}>
      <CardHeader title={heading} />
      <CardBody>
        <dl className="space-y-1 text-sm">
          {/*
            Per-shop figures arrive already derived by the caller and are rendered as display
            rows only: money is computed in the pricing module, never here, so neither the lines
            nor the subtotal are summed and the total is printed exactly as given.
          */}
          {lines?.map((line, index) => (
            <div
              key={`${line.label}-${index}`}
              className="flex items-center justify-between gap-4 py-1"
            >
              <dt className="text-text-muted">{line.label}</dt>
              <dd className="text-text">{formatCents(line.amountCents)}</dd>
            </div>
          ))}
          <div className="flex items-center justify-between gap-4 py-1">
            <dt className="text-text-muted">Subtotal</dt>
            <dd className="text-text">{formatCents(subtotalCents)}</dd>
          </div>
          <div className="flex items-center justify-between gap-4 py-1">
            <dt className="text-text-muted">Shipping</dt>
            <dd className="text-text">{formatCents(shippingCents)}</dd>
          </div>
          <div
            className={cn(
              'flex items-center justify-between gap-4 border-t border-border-strong pt-2 font-medium',
            )}
          >
            <dt className="text-text">Total</dt>
            <dd className="text-text">{formatCents(totalCents)}</dd>
          </div>
        </dl>
      </CardBody>
    </Card>
  );
}
