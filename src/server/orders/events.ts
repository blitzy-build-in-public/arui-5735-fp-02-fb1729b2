import type { Prisma, ShopOrderEvent, ShopOrderEventType } from '@prisma/client';

/**
 * Appends one timeline event for a shop order inside the caller's transaction.
 *
 * The interactive-transaction client is a parameter rather than imported state so the event
 * commits or rolls back with the state change it records: an event that survived a rolled-back
 * transition would show the buyer a step that never happened.
 */
export async function appendEvent(
  tx: Prisma.TransactionClient,
  shopOrderId: string,
  type: ShopOrderEventType,
  message?: string,
  createdById?: string | null,
): Promise<ShopOrderEvent> {
  return tx.shopOrderEvent.create({
    data: {
      shopOrderId,
      type,
      message: message ?? null,
      createdById: createdById ?? null,
    },
  });
}
