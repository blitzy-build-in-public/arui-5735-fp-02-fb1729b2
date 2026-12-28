import type {
  OrderStatus,
  Prisma,
  ShippingSpeed,
  ShopOrderEventType,
  ShopOrderStatus,
  TransferStatus,
} from '@prisma/client';

import { OwnershipError } from '@/lib/errors';
import { prisma } from '@/lib/prisma';

/**
 * Read side of the order domain: every buyer-facing and seller-facing order query.
 *
 * Nothing here writes, recomputes money or filters ownership after the fact. Each function
 * carries the caller's own id inside the Prisma `where`, so a row owned by somebody else and a
 * row that does not exist are the same outcome and both raise {@link OwnershipError}. Money is
 * returned exactly as persisted, in integer cents, so a page never recomputes a subtotal, a
 * commission or a total.
 */

/** Number of orders shown per page on the buyer's purchase history and the seller's order list. */
export const ORDERS_PAGE_SIZE = 12;

/** One page of a list query, in the shape `src/components/ui/pagination` consumes. */
export type PaginatedOrders<T> = {
  items: T[];
  total: number;
  page: number;
  pageCount: number;
};

/** Shop identity attached to an order row so a receipt or summary can link to its storefront. */
export type OrderShopRef = {
  id: string;
  name: string;
  slug: string;
};

/** One entry on a shop order's status timeline, in the order the events were recorded. */
export type ShopOrderEventEntry = {
  id: string;
  type: ShopOrderEventType;
  message: string | null;
  createdAt: Date;
};

/** One shop's share of a buyer's order as the purchase-history list shows it. */
export type BuyerOrderShop = {
  id: string;
  shopId: string;
  status: ShopOrderStatus;
  subtotalCents: number;
  shippingCents: number;
  itemCount: number;
  shop: OrderShopRef;
};

/** One row of a buyer's purchase history. */
export type BuyerOrderSummary = {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  currency: string;
  subtotalCents: number;
  shippingCents: number;
  totalCents: number;
  createdAt: Date;
  placedAt: Date | null;
  shopOrders: BuyerOrderShop[];
};

/** A purchased line as it was frozen at order creation. */
export type ShopOrderItem = {
  id: string;
  productId: string | null;
  variantId: string | null;
  titleSnapshot: string;
  variantLabelSnapshot: string;
  imageUrlSnapshot: string | null;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
  createdAt: Date;
};

/**
 * A purchased line on the buyer's order page, with its review eligibility derived.
 *
 * The unit of review is the `OrderItem`, not the unit of stock: a line of quantity three still
 * yields one review, which is what `Review.orderItemId` being unique enforces.
 */
export type BuyerOrderItem = ShopOrderItem & {
  reviewId: string | null;
  reviewable: boolean;
};

/** A Stripe refund recorded against the buyer's order, with the shop order it belongs to. */
export type BuyerOrderRefund = {
  id: string;
  shopOrderId: string | null;
  amountCents: number;
  reason: string;
  stripeRefundId: string;
  createdAt: Date;
};

/** One shop's share of the buyer's order: snapshots, items, timeline and review eligibility. */
export type BuyerOrderShopDetail = {
  id: string;
  shopId: string;
  status: ShopOrderStatus;
  subtotalCents: number;
  shippingCents: number;
  shippingRateName: string;
  shippingSpeed: ShippingSpeed;
  shippingMinDays: number;
  shippingMaxDays: number;
  trackingCarrier: string | null;
  trackingNumber: string | null;
  shippedAt: Date | null;
  deliveredAt: Date | null;
  cancelledReason: string | null;
  placedAt: Date | null;
  createdAt: Date;
  shop: OrderShopRef;
  items: BuyerOrderItem[];
  events: ShopOrderEventEntry[];
};

/**
 * The buyer's order as `/account/orders/[id]` renders it.
 *
 * `paymentBrand` and `paymentLast4` are the only card-derived values the schema holds, kept for
 * the receipt line; a card number never reaches this database, so none can be returned.
 */
export type BuyerOrderDetail = {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  currency: string;
  subtotalCents: number;
  shippingCents: number;
  totalCents: number;
  receiptEmail: string;
  paymentBrand: string | null;
  paymentLast4: string | null;
  shipToName: string;
  shipToLine1: string;
  shipToLine2: string | null;
  shipToCity: string;
  shipToRegion: string;
  shipToPostalCode: string;
  shipToCountry: string;
  shipToPhone: string | null;
  placedAt: Date | null;
  createdAt: Date;
  shopOrders: BuyerOrderShopDetail[];
  refunds: BuyerOrderRefund[];
};

/** The seller's payout state for one shop order, as the order list shows it. */
export type ShopOrderTransferSummary = {
  status: TransferStatus;
  amountCents: number;
};

/** The seller's full payout row for one shop order, including the retry detail. */
export type ShopOrderTransfer = ShopOrderTransferSummary & {
  currency: string;
  transferGroup: string;
  stripeTransferId: string | null;
  lastTransferError: string | null;
  transferredAt: Date | null;
  reversedAt: Date | null;
};

/**
 * One row of a seller's order list.
 *
 * Only `ShopOrder` columns appear here — the delivery and shipping snapshots exist on this row
 * precisely so a seller never reads the parent `Order` and cannot see what else the buyer bought.
 */
export type ShopOrderSummary = {
  id: string;
  orderId: string;
  status: ShopOrderStatus;
  subtotalCents: number;
  shippingCents: number;
  platformFeeBps: number;
  platformFeeCents: number;
  transferAmountCents: number;
  placedAt: Date | null;
  createdAt: Date;
  shippedAt: Date | null;
  deliveredAt: Date | null;
  trackingCarrier: string | null;
  trackingNumber: string | null;
  shipToName: string;
  shipToCity: string;
  shipToRegion: string;
  shipToCountry: string;
  itemCount: number;
  sellerTransfer: ShopOrderTransferSummary | null;
};

/** One shop order as `/seller/orders/[id]` renders it: snapshots, items, timeline and payout. */
export type ShopOrderDetail = {
  id: string;
  orderId: string;
  shopId: string;
  status: ShopOrderStatus;
  subtotalCents: number;
  shippingCents: number;
  platformFeeBps: number;
  platformFeeCents: number;
  transferAmountCents: number;
  shippingRateName: string;
  shippingSpeed: ShippingSpeed;
  shippingMinDays: number;
  shippingMaxDays: number;
  shipToName: string;
  shipToLine1: string;
  shipToLine2: string | null;
  shipToCity: string;
  shipToRegion: string;
  shipToPostalCode: string;
  shipToCountry: string;
  shipToPhone: string | null;
  trackingCarrier: string | null;
  trackingNumber: string | null;
  shippedAt: Date | null;
  deliveredAt: Date | null;
  cancelledReason: string | null;
  placedAt: Date | null;
  createdAt: Date;
  items: ShopOrderItem[];
  events: ShopOrderEventEntry[];
  sellerTransfer: ShopOrderTransfer | null;
};

/**
 * A buyer's own shop order, read by the disputes domain.
 *
 * The parent order contributes its id and status only — enough to accept a dispute on a paid
 * shop order — and no commerce figures the buyer is not party to: the commission and the
 * seller's transfer belong to the platform and that seller.
 */
export type BuyerShopOrderDetail = {
  id: string;
  orderId: string;
  shopId: string;
  status: ShopOrderStatus;
  subtotalCents: number;
  shippingCents: number;
  shippingRateName: string;
  shippingSpeed: ShippingSpeed;
  shippingMinDays: number;
  shippingMaxDays: number;
  trackingCarrier: string | null;
  trackingNumber: string | null;
  shippedAt: Date | null;
  deliveredAt: Date | null;
  cancelledReason: string | null;
  placedAt: Date | null;
  createdAt: Date;
  items: ShopOrderItem[];
  events: ShopOrderEventEntry[];
  order: { id: string; status: OrderStatus };
};

/** A buyer's own purchased line, read by the reviews domain to check delivery and provenance. */
export type BuyerOrderItemDetail = {
  id: string;
  shopOrderId: string;
  productId: string | null;
  variantId: string | null;
  titleSnapshot: string;
  variantLabelSnapshot: string;
  imageUrlSnapshot: string | null;
  unitPriceCents: number;
  quantity: number;
  lineTotalCents: number;
  createdAt: Date;
  shopOrder: { id: string; shopId: string; status: ShopOrderStatus };
};

/** Clamps a caller-supplied page number to a whole number of at least 1; absent means page 1. */
function normalisePage(page: number | undefined): number {
  if (page === undefined || !Number.isFinite(page)) {
    return 1;
  }
  return Math.max(1, Math.trunc(page));
}

/** Wraps one page of rows and the total row count into the paginated envelope callers consume. */
function paginate<T>(items: T[], total: number, page: number): PaginatedOrders<T> {
  return {
    items,
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / ORDERS_PAGE_SIZE)),
  };
}

/**
 * Lists one buyer's orders newest first, one page at a time.
 *
 * Ordered by `createdAt` rather than `placedAt`: an order awaiting payment has no `placedAt`, so
 * `createdAt` is the one column that gives a stable total order across every status.
 */
export async function listBuyerOrders(
  buyerId: string,
  options?: { page?: number },
): Promise<PaginatedOrders<BuyerOrderSummary>> {
  const page = normalisePage(options?.page);
  const where: Prisma.OrderWhereInput = { buyerId };

  const [orders, total] = await prisma.$transaction([
    prisma.order.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * ORDERS_PAGE_SIZE,
      take: ORDERS_PAGE_SIZE,
      select: {
        id: true,
        orderNumber: true,
        status: true,
        currency: true,
        subtotalCents: true,
        shippingCents: true,
        totalCents: true,
        createdAt: true,
        placedAt: true,
        shopOrders: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            shopId: true,
            status: true,
            subtotalCents: true,
            shippingCents: true,
            _count: { select: { items: true } },
            shop: { select: { id: true, name: true, slug: true } },
          },
        },
      },
    }),
    prisma.order.count({ where }),
  ]);

  const items = orders.map<BuyerOrderSummary>((order) => ({
    id: order.id,
    orderNumber: order.orderNumber,
    status: order.status,
    currency: order.currency,
    subtotalCents: order.subtotalCents,
    shippingCents: order.shippingCents,
    totalCents: order.totalCents,
    createdAt: order.createdAt,
    placedAt: order.placedAt,
    shopOrders: order.shopOrders.map<BuyerOrderShop>((shopOrder) => ({
      id: shopOrder.id,
      shopId: shopOrder.shopId,
      status: shopOrder.status,
      subtotalCents: shopOrder.subtotalCents,
      shippingCents: shopOrder.shippingCents,
      itemCount: shopOrder._count.items,
      shop: { id: shopOrder.shop.id, name: shopOrder.shop.name, slug: shopOrder.shop.slug },
    })),
  }));

  return paginate(items, total, page);
}

/**
 * Reads one of the buyer's own orders as `/account/orders/[id]` renders it, or raises
 * {@link OwnershipError} when the order does not exist or belongs to somebody else.
 *
 * Each shop order carries its items, its timeline and the refund rows recorded against the
 * parent order. Seller payout rows are deliberately absent, and so are the commission figures:
 * what the platform kept and what it transferred to a seller are not the buyer's commerce.
 */
export async function getBuyerOrder(buyerId: string, orderId: string): Promise<BuyerOrderDetail> {
  const order = await prisma.order.findFirst({
    where: { id: orderId, buyerId },
    select: {
      id: true,
      orderNumber: true,
      status: true,
      currency: true,
      subtotalCents: true,
      shippingCents: true,
      totalCents: true,
      receiptEmail: true,
      paymentBrand: true,
      paymentLast4: true,
      shipToName: true,
      shipToLine1: true,
      shipToLine2: true,
      shipToCity: true,
      shipToRegion: true,
      shipToPostalCode: true,
      shipToCountry: true,
      shipToPhone: true,
      placedAt: true,
      createdAt: true,
      shopOrders: {
        // Oldest first is the order the timeline was written in, and the order it renders in.
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          shopId: true,
          status: true,
          subtotalCents: true,
          shippingCents: true,
          shippingRateName: true,
          shippingSpeed: true,
          shippingMinDays: true,
          shippingMaxDays: true,
          trackingCarrier: true,
          trackingNumber: true,
          shippedAt: true,
          deliveredAt: true,
          cancelledReason: true,
          placedAt: true,
          createdAt: true,
          shop: { select: { id: true, name: true, slug: true } },
          items: {
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: {
              id: true,
              productId: true,
              variantId: true,
              titleSnapshot: true,
              variantLabelSnapshot: true,
              imageUrlSnapshot: true,
              unitPriceCents: true,
              quantity: true,
              lineTotalCents: true,
              createdAt: true,
              // Review.orderItemId is unique, so the back-relation answers "already reviewed"
              // without this module reading the reviews domain's table.
              review: { select: { id: true } },
            },
          },
          events: {
            // A transaction stamps every row it writes with the same now(), so events appended
            // together share createdAt; id breaks that tie the same way on every read.
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: { id: true, type: true, message: true, createdAt: true },
          },
        },
      },
      refunds: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          shopOrderId: true,
          amountCents: true,
          reason: true,
          stripeRefundId: true,
          createdAt: true,
        },
      },
    },
  });

  if (order === null) {
    throw new OwnershipError('This order could not be found in your account.');
  }

  return {
    id: order.id,
    orderNumber: order.orderNumber,
    status: order.status,
    currency: order.currency,
    subtotalCents: order.subtotalCents,
    shippingCents: order.shippingCents,
    totalCents: order.totalCents,
    receiptEmail: order.receiptEmail,
    paymentBrand: order.paymentBrand,
    paymentLast4: order.paymentLast4,
    shipToName: order.shipToName,
    shipToLine1: order.shipToLine1,
    shipToLine2: order.shipToLine2,
    shipToCity: order.shipToCity,
    shipToRegion: order.shipToRegion,
    shipToPostalCode: order.shipToPostalCode,
    shipToCountry: order.shipToCountry,
    shipToPhone: order.shipToPhone,
    placedAt: order.placedAt,
    createdAt: order.createdAt,
    shopOrders: order.shopOrders.map<BuyerOrderShopDetail>((shopOrder) => ({
      id: shopOrder.id,
      shopId: shopOrder.shopId,
      status: shopOrder.status,
      subtotalCents: shopOrder.subtotalCents,
      shippingCents: shopOrder.shippingCents,
      shippingRateName: shopOrder.shippingRateName,
      shippingSpeed: shopOrder.shippingSpeed,
      shippingMinDays: shopOrder.shippingMinDays,
      shippingMaxDays: shopOrder.shippingMaxDays,
      trackingCarrier: shopOrder.trackingCarrier,
      trackingNumber: shopOrder.trackingNumber,
      shippedAt: shopOrder.shippedAt,
      deliveredAt: shopOrder.deliveredAt,
      cancelledReason: shopOrder.cancelledReason,
      placedAt: shopOrder.placedAt,
      createdAt: shopOrder.createdAt,
      shop: { id: shopOrder.shop.id, name: shopOrder.shop.name, slug: shopOrder.shop.slug },
      items: shopOrder.items.map<BuyerOrderItem>((item) => ({
        id: item.id,
        productId: item.productId,
        variantId: item.variantId,
        titleSnapshot: item.titleSnapshot,
        variantLabelSnapshot: item.variantLabelSnapshot,
        imageUrlSnapshot: item.imageUrlSnapshot,
        unitPriceCents: item.unitPriceCents,
        quantity: item.quantity,
        lineTotalCents: item.lineTotalCents,
        createdAt: item.createdAt,
        reviewId: item.review === null ? null : item.review.id,
        // Review provenance: only a delivered order item is reviewable, and once only.
        reviewable: shopOrder.status === 'DELIVERED' && item.review === null,
      })),
      events: shopOrder.events.map<ShopOrderEventEntry>((event) => ({
        id: event.id,
        type: event.type,
        message: event.message,
        createdAt: event.createdAt,
      })),
    })),
    refunds: order.refunds.map<BuyerOrderRefund>((refund) => ({
      id: refund.id,
      shopOrderId: refund.shopOrderId,
      amountCents: refund.amountCents,
      reason: refund.reason,
      stripeRefundId: refund.stripeRefundId,
      createdAt: refund.createdAt,
    })),
  };
}

/**
 * Lists one shop's orders newest first, one page at a time, optionally narrowed to one status.
 *
 * The parent `Order` is never joined: every column a seller is allowed to see — the delivery
 * address snapshot, the shipping snapshot and this shop's own figures — lives on `ShopOrder`.
 */
export async function listShopOrders(
  shopId: string,
  options?: { status?: ShopOrderStatus; page?: number },
): Promise<PaginatedOrders<ShopOrderSummary>> {
  const page = normalisePage(options?.page);
  const status = options?.status;
  const where: Prisma.ShopOrderWhereInput = status === undefined ? { shopId } : { shopId, status };

  const [shopOrders, total] = await prisma.$transaction([
    prisma.shopOrder.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * ORDERS_PAGE_SIZE,
      take: ORDERS_PAGE_SIZE,
      select: {
        id: true,
        orderId: true,
        status: true,
        subtotalCents: true,
        shippingCents: true,
        platformFeeBps: true,
        platformFeeCents: true,
        transferAmountCents: true,
        placedAt: true,
        createdAt: true,
        shippedAt: true,
        deliveredAt: true,
        trackingCarrier: true,
        trackingNumber: true,
        shipToName: true,
        shipToCity: true,
        shipToRegion: true,
        shipToCountry: true,
        _count: { select: { items: true } },
        transfer: { select: { status: true, amountCents: true } },
      },
    }),
    prisma.shopOrder.count({ where }),
  ]);

  const items = shopOrders.map<ShopOrderSummary>((shopOrder) => ({
    id: shopOrder.id,
    orderId: shopOrder.orderId,
    status: shopOrder.status,
    subtotalCents: shopOrder.subtotalCents,
    shippingCents: shopOrder.shippingCents,
    platformFeeBps: shopOrder.platformFeeBps,
    platformFeeCents: shopOrder.platformFeeCents,
    transferAmountCents: shopOrder.transferAmountCents,
    placedAt: shopOrder.placedAt,
    createdAt: shopOrder.createdAt,
    shippedAt: shopOrder.shippedAt,
    deliveredAt: shopOrder.deliveredAt,
    trackingCarrier: shopOrder.trackingCarrier,
    trackingNumber: shopOrder.trackingNumber,
    shipToName: shopOrder.shipToName,
    shipToCity: shopOrder.shipToCity,
    shipToRegion: shopOrder.shipToRegion,
    shipToCountry: shopOrder.shipToCountry,
    itemCount: shopOrder._count.items,
    // The relation is `transfer` in the schema; the summary keeps the property name the orders
    // contract names it by, so a seller page reads `sellerTransfer` from either shape.
    sellerTransfer:
      shopOrder.transfer === null
        ? null
        : { status: shopOrder.transfer.status, amountCents: shopOrder.transfer.amountCents },
  }));

  return paginate(items, total, page);
}

/**
 * Reads one shop order as `/seller/orders/[id]` renders it, or raises {@link OwnershipError}
 * when the shop order does not exist or belongs to another shop.
 *
 * The full delivery and shipping snapshot, the items, the timeline and the payout row
 * (including `lastTransferError`, which the page shows beside its retry affordance) come back
 * here. The parent `Order` is not read at all: a seller must not see what else the buyer bought.
 */
export async function getShopOrder(shopId: string, shopOrderId: string): Promise<ShopOrderDetail> {
  const shopOrder = await prisma.shopOrder.findFirst({
    where: { id: shopOrderId, shopId },
    select: {
      id: true,
      orderId: true,
      shopId: true,
      status: true,
      subtotalCents: true,
      shippingCents: true,
      platformFeeBps: true,
      platformFeeCents: true,
      transferAmountCents: true,
      shippingRateName: true,
      shippingSpeed: true,
      shippingMinDays: true,
      shippingMaxDays: true,
      shipToName: true,
      shipToLine1: true,
      shipToLine2: true,
      shipToCity: true,
      shipToRegion: true,
      shipToPostalCode: true,
      shipToCountry: true,
      shipToPhone: true,
      trackingCarrier: true,
      trackingNumber: true,
      shippedAt: true,
      deliveredAt: true,
      cancelledReason: true,
      placedAt: true,
      createdAt: true,
      items: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          productId: true,
          variantId: true,
          titleSnapshot: true,
          variantLabelSnapshot: true,
          imageUrlSnapshot: true,
          unitPriceCents: true,
          quantity: true,
          lineTotalCents: true,
          createdAt: true,
        },
      },
      events: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, type: true, message: true, createdAt: true },
      },
      transfer: {
        select: {
          status: true,
          amountCents: true,
          currency: true,
          transferGroup: true,
          stripeTransferId: true,
          lastTransferError: true,
          transferredAt: true,
          reversedAt: true,
        },
      },
    },
  });

  if (shopOrder === null) {
    throw new OwnershipError('This order could not be found for your shop.');
  }

  return {
    id: shopOrder.id,
    orderId: shopOrder.orderId,
    shopId: shopOrder.shopId,
    status: shopOrder.status,
    subtotalCents: shopOrder.subtotalCents,
    shippingCents: shopOrder.shippingCents,
    platformFeeBps: shopOrder.platformFeeBps,
    platformFeeCents: shopOrder.platformFeeCents,
    transferAmountCents: shopOrder.transferAmountCents,
    shippingRateName: shopOrder.shippingRateName,
    shippingSpeed: shopOrder.shippingSpeed,
    shippingMinDays: shopOrder.shippingMinDays,
    shippingMaxDays: shopOrder.shippingMaxDays,
    shipToName: shopOrder.shipToName,
    shipToLine1: shopOrder.shipToLine1,
    shipToLine2: shopOrder.shipToLine2,
    shipToCity: shopOrder.shipToCity,
    shipToRegion: shopOrder.shipToRegion,
    shipToPostalCode: shopOrder.shipToPostalCode,
    shipToCountry: shopOrder.shipToCountry,
    shipToPhone: shopOrder.shipToPhone,
    trackingCarrier: shopOrder.trackingCarrier,
    trackingNumber: shopOrder.trackingNumber,
    shippedAt: shopOrder.shippedAt,
    deliveredAt: shopOrder.deliveredAt,
    cancelledReason: shopOrder.cancelledReason,
    placedAt: shopOrder.placedAt,
    createdAt: shopOrder.createdAt,
    items: shopOrder.items.map<ShopOrderItem>((item) => ({
      id: item.id,
      productId: item.productId,
      variantId: item.variantId,
      titleSnapshot: item.titleSnapshot,
      variantLabelSnapshot: item.variantLabelSnapshot,
      imageUrlSnapshot: item.imageUrlSnapshot,
      unitPriceCents: item.unitPriceCents,
      quantity: item.quantity,
      lineTotalCents: item.lineTotalCents,
      createdAt: item.createdAt,
    })),
    events: shopOrder.events.map<ShopOrderEventEntry>((event) => ({
      id: event.id,
      type: event.type,
      message: event.message,
      createdAt: event.createdAt,
    })),
    sellerTransfer:
      shopOrder.transfer === null
        ? null
        : {
            status: shopOrder.transfer.status,
            amountCents: shopOrder.transfer.amountCents,
            currency: shopOrder.transfer.currency,
            transferGroup: shopOrder.transfer.transferGroup,
            stripeTransferId: shopOrder.transfer.stripeTransferId,
            lastTransferError: shopOrder.transfer.lastTransferError,
            transferredAt: shopOrder.transfer.transferredAt,
            reversedAt: shopOrder.transfer.reversedAt,
          },
  };
}

/**
 * Reads one of the buyer's own shop orders for the disputes domain, or raises
 * {@link OwnershipError} when it is not that buyer's.
 *
 * Ownership comes from the parent order through a relation filter inside the query, so a
 * foreign shop order is never fetched. The order contributes its id and status — enough to
 * accept a dispute only on a paid shop order — and no commerce figures beyond what the buyer
 * was charged for this shop's items and shipping.
 */
export async function getShopOrderForBuyer(
  buyerId: string,
  shopOrderId: string,
): Promise<BuyerShopOrderDetail> {
  const shopOrder = await prisma.shopOrder.findFirst({
    where: { id: shopOrderId, order: { buyerId } },
    select: {
      id: true,
      orderId: true,
      shopId: true,
      status: true,
      subtotalCents: true,
      shippingCents: true,
      shippingRateName: true,
      shippingSpeed: true,
      shippingMinDays: true,
      shippingMaxDays: true,
      trackingCarrier: true,
      trackingNumber: true,
      shippedAt: true,
      deliveredAt: true,
      cancelledReason: true,
      placedAt: true,
      createdAt: true,
      items: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          productId: true,
          variantId: true,
          titleSnapshot: true,
          variantLabelSnapshot: true,
          imageUrlSnapshot: true,
          unitPriceCents: true,
          quantity: true,
          lineTotalCents: true,
          createdAt: true,
        },
      },
      events: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, type: true, message: true, createdAt: true },
      },
      order: { select: { id: true, status: true } },
    },
  });

  if (shopOrder === null) {
    throw new OwnershipError('This shop order could not be found in your account.');
  }

  return {
    id: shopOrder.id,
    orderId: shopOrder.orderId,
    shopId: shopOrder.shopId,
    status: shopOrder.status,
    subtotalCents: shopOrder.subtotalCents,
    shippingCents: shopOrder.shippingCents,
    shippingRateName: shopOrder.shippingRateName,
    shippingSpeed: shopOrder.shippingSpeed,
    shippingMinDays: shopOrder.shippingMinDays,
    shippingMaxDays: shopOrder.shippingMaxDays,
    trackingCarrier: shopOrder.trackingCarrier,
    trackingNumber: shopOrder.trackingNumber,
    shippedAt: shopOrder.shippedAt,
    deliveredAt: shopOrder.deliveredAt,
    cancelledReason: shopOrder.cancelledReason,
    placedAt: shopOrder.placedAt,
    createdAt: shopOrder.createdAt,
    items: shopOrder.items.map<ShopOrderItem>((item) => ({
      id: item.id,
      productId: item.productId,
      variantId: item.variantId,
      titleSnapshot: item.titleSnapshot,
      variantLabelSnapshot: item.variantLabelSnapshot,
      imageUrlSnapshot: item.imageUrlSnapshot,
      unitPriceCents: item.unitPriceCents,
      quantity: item.quantity,
      lineTotalCents: item.lineTotalCents,
      createdAt: item.createdAt,
    })),
    events: shopOrder.events.map<ShopOrderEventEntry>((event) => ({
      id: event.id,
      type: event.type,
      message: event.message,
      createdAt: event.createdAt,
    })),
    order: { id: shopOrder.order.id, status: shopOrder.order.status },
  };
}

/**
 * Reads one of the buyer's own purchased lines for the reviews domain, or raises
 * {@link OwnershipError} when the order item belongs to somebody else's order.
 *
 * The owning shop order contributes its id, its shop and its status, which is what the reviews
 * domain checks for delivery before accepting a review; whether a review already exists is that
 * domain's decision, taken against its own table.
 */
export async function getOrderItemForBuyer(
  buyerId: string,
  orderItemId: string,
): Promise<BuyerOrderItemDetail> {
  const orderItem = await prisma.orderItem.findFirst({
    where: { id: orderItemId, shopOrder: { order: { buyerId } } },
    select: {
      id: true,
      shopOrderId: true,
      productId: true,
      variantId: true,
      titleSnapshot: true,
      variantLabelSnapshot: true,
      imageUrlSnapshot: true,
      unitPriceCents: true,
      quantity: true,
      lineTotalCents: true,
      createdAt: true,
      shopOrder: { select: { id: true, shopId: true, status: true } },
    },
  });

  if (orderItem === null) {
    throw new OwnershipError('This purchased item could not be found in your account.');
  }

  return {
    id: orderItem.id,
    shopOrderId: orderItem.shopOrderId,
    productId: orderItem.productId,
    variantId: orderItem.variantId,
    titleSnapshot: orderItem.titleSnapshot,
    variantLabelSnapshot: orderItem.variantLabelSnapshot,
    imageUrlSnapshot: orderItem.imageUrlSnapshot,
    unitPriceCents: orderItem.unitPriceCents,
    quantity: orderItem.quantity,
    lineTotalCents: orderItem.lineTotalCents,
    createdAt: orderItem.createdAt,
    shopOrder: {
      id: orderItem.shopOrder.id,
      shopId: orderItem.shopOrder.shopId,
      status: orderItem.shopOrder.status,
    },
  };
}

