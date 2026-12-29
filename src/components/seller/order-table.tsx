import type { ReactElement } from 'react';
import Link from 'next/link';

import { Badge, type BadgeTone } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Table, TBody, Td, Th, THead, Tr } from '@/components/ui/table';
import { formatDate } from '@/lib/format';
import { formatCents } from '@/lib/money';

/**
 * Props of {@link OrderTable}: the persisted shop-order fields the seller orders query returns,
 * plus a caller class merged onto the rendered element.
 *
 * Every field comes from the `ShopOrder` row that query returns — its own columns and its
 * `_count.items` total — never from the parent `Order`, so the placed instant is nullable and the
 * recipient is the shipping-snapshot `shipToName`. Money arrives as the persisted cents columns, so
 * nothing is recomputed here.
 */
export type OrderTableProps = {
  orders: {
    id: string;
    placedAt: string | Date | null;
    status: string;
    itemCount: number;
    subtotalCents: number;
    shippingCents: number;
    shipToName: string;
  }[];
  className?: string;
};

type OrderRow = OrderTableProps['orders'][number];

/**
 * Status tone per `ShopOrderStatus`. The tone only tints the badge; the label states the status,
 * so an order's state is never conveyed by colour alone.
 */
const ORDER_STATUS_TONE: Record<string, BadgeTone> = {
  PENDING: 'warning',
  SHIPPED: 'info',
  DELIVERED: 'success',
  CANCELLED: 'neutral',
  REFUNDED: 'danger',
};

/** Human status label per `ShopOrderStatus`, shown as the badge text. */
const ORDER_STATUS_LABEL: Record<string, string> = {
  PENDING: 'Pending',
  SHIPPED: 'Shipped',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
  REFUNDED: 'Refunded',
};

/** Rendered in place of an absent value, so a cell never shows "null" or "undefined". */
const EM_DASH = '\u2014';

const ORDER_LINK_CLASSES =
  'rounded text-brand-700 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:ring-offset-surface';

/** The order reference to show: the short shop-order id, which is all the row carries. */
function orderReference(order: OrderRow): string {
  return order.id.slice(0, 8);
}

/** The shipping-snapshot recipient name, or the em dash when the row carries none. */
function recipientLabel(order: OrderRow): string {
  const shipToName = order.shipToName.trim();
  return shipToName ? shipToName : EM_DASH;
}

/**
 * Renders the signed-in seller's shop orders as a table: each row links to that order's
 * fulfilment page and carries the placed date, the shipping recipient, item count, the persisted
 * subtotal and shipping figures and the status badge.
 *
 * Purely presentational and server-rendered: the caller's query already scopes rows to the
 * seller's own shop, and paging, sorting and filtering belong to the page's `Pagination`. Money is
 * formatted from the persisted cents columns and never computed here.
 */
export function OrderTable({ orders, className }: OrderTableProps): ReactElement {
  if (orders.length === 0) {
    return (
      <EmptyState
        title="No orders yet"
        description="Orders appear here once a buyer checks out your products."
        className={className}
      />
    );
  }

  return (
    <Table className={className} aria-label="Shop orders">
      <THead>
        <Tr>
          <Th scope="col">Order</Th>
          <Th scope="col">Placed</Th>
          <Th scope="col">Ship to</Th>
          <Th scope="col" className="text-right">
            Items
          </Th>
          <Th scope="col" className="text-right">
            Subtotal
          </Th>
          <Th scope="col" className="text-right">
            Shipping
          </Th>
          <Th scope="col">Status</Th>
        </Tr>
      </THead>
      <TBody>
        {orders.map((order) => {
          const tone = ORDER_STATUS_TONE[order.status] ?? 'neutral';
          const label = ORDER_STATUS_LABEL[order.status] ?? order.status;
          const placed = order.placedAt === null ? EM_DASH : formatDate(order.placedAt);

          return (
            <Tr key={order.id}>
              <Td>
                <Link href={`/seller/orders/${order.id}`} className={ORDER_LINK_CLASSES}>
                  {orderReference(order)}
                </Link>
              </Td>
              <Td className="whitespace-nowrap">{placed}</Td>
              <Td>{recipientLabel(order)}</Td>
              <Td className="text-right tabular-nums">{order.itemCount}</Td>
              <Td className="whitespace-nowrap text-right tabular-nums">
                {formatCents(order.subtotalCents)}
              </Td>
              <Td className="whitespace-nowrap text-right tabular-nums">
                {formatCents(order.shippingCents)}
              </Td>
              <Td>
                <Badge tone={tone}>{label}</Badge>
              </Td>
            </Tr>
          );
        })}
      </TBody>
    </Table>
  );
}
