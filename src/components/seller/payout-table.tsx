import type { ReactElement } from 'react';

import { Badge } from '@/components/ui/badge';
import type { BadgeTone } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, TBody, Td, Th, THead, Tr } from '@/components/ui/table';
import { formatDate } from '@/lib/format';
import { formatCents } from '@/lib/money';

/**
 * Props of {@link PayoutTable}: one entry per `SellerTransfer` row and a class override.
 *
 * The row shape is structural on purpose — the component renders from props alone and never
 * touches Prisma or a payment module. `currency` is carried because callers project a transfer
 * record verbatim, while every amount still renders through `formatCents`, since the marketplace
 * trades in USD only.
 */
export type PayoutTableProps = {
  payouts: {
    id: string;
    amountCents: number;
    currency: string;
    status: string;
    stripeTransferId?: string | null;
    lastTransferError?: string | null;
    transferredAt?: string | Date | null;
    orderNumber?: string | null;
  }[];
  className?: string;
};

/** Tone per `TransferStatus` value; an unrecognised status falls back to `neutral`. */
const TRANSFER_STATUS_TONE: Record<string, BadgeTone> = {
  PENDING: 'warning',
  TRANSFERRED: 'success',
  REVERSED: 'neutral',
  REVERSAL_FAILED: 'danger',
  CANCELLED: 'neutral',
};

/**
 * Human label per `TransferStatus` value. The badge text carries the status, so a transfer state
 * is never conveyed by colour alone.
 */
const TRANSFER_STATUS_LABEL: Record<string, string> = {
  PENDING: 'Pending',
  TRANSFERRED: 'Transferred',
  REVERSED: 'Reversed',
  REVERSAL_FAILED: 'Reversal failed',
  CANCELLED: 'Cancelled',
};

/** Column headings in render order; each header cell names its column. */
const COLUMN_LABELS = ['Order', 'Date', 'Amount', 'Status', 'Reference'] as const;

/** Stands in for a value a transfer row does not carry, matching the date helper's fallback. */
const PLACEHOLDER = '\u2014';

/**
 * Lists a shop's `SellerTransfer` rows — order, date, amount, status, Stripe reference and any
 * recorded transfer or reversal error — as a Server Component that renders from props alone.
 *
 * A `lastTransferError` renders directly under the status badge so a transfer that could not be
 * created, or a reversal that was refused, is visible on the row that failed. Paging, sorting and
 * actions belong to the page around this table, not here.
 */
export function PayoutTable({ payouts, className }: PayoutTableProps): ReactElement {
  if (payouts.length === 0) {
    return (
      <EmptyState
        title="No payouts yet"
        description="Transfers appear here as soon as an order ships."
        className={className}
      />
    );
  }

  return (
    <Table className={className} aria-label="Payout history">
      <THead>
        <Tr>
          {COLUMN_LABELS.map((label) => (
            <Th key={label} scope="col">
              {label}
            </Th>
          ))}
        </Tr>
      </THead>
      <TBody>
        {payouts.map((payout) => {
          const tone = TRANSFER_STATUS_TONE[payout.status] ?? 'neutral';
          const label = TRANSFER_STATUS_LABEL[payout.status] ?? payout.status;

          return (
            <Tr key={payout.id}>
              <Td>{payout.orderNumber ?? PLACEHOLDER}</Td>
              <Td>{payout.transferredAt ? formatDate(payout.transferredAt) : PLACEHOLDER}</Td>
              <Td>{formatCents(payout.amountCents)}</Td>
              <Td>
                <Badge tone={tone}>{label}</Badge>
                {payout.lastTransferError ? (
                  <p className="mt-1 text-sm text-danger-700">{payout.lastTransferError}</p>
                ) : null}
              </Td>
              <Td>
                {payout.stripeTransferId ? (
                  <span className="font-mono text-sm">{payout.stripeTransferId}</span>
                ) : (
                  PLACEHOLDER
                )}
              </Td>
            </Tr>
          );
        })}
      </TBody>
    </Table>
  );
}
