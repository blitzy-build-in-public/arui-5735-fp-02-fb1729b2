// Integration-test database harness. Every suite under tests/integration/** reaches
// PostgreSQL through this module rather than through `src/lib/prisma.ts`, so the
// assertions observe a real database: a conditional stock decrement under two
// overlapping transactions, unique-key dedupe, the CHECK constraints and
// `date_trunc('day', "placedAt")` grouping are behaviours a mock cannot exhibit.
//
// Prisma Migrate stays the only schema authority. This module never runs DDL, so the
// schema, its CHECK constraints and the pg_trgm indexes must already be applied to
// TEST_DATABASE_URL by `prisma migrate deploy` before a suite runs.

import { PrismaClient } from '@prisma/client';

/** Reads TEST_DATABASE_URL and validates it, never falling back to the application database. */
export function resolveTestDatabaseUrl(): string {
  const testUrl = process.env.TEST_DATABASE_URL?.trim();
  if (!testUrl) {
    throw new Error('TEST_DATABASE_URL is not set; integration tests never touch DATABASE_URL');
  }

  // A single URL serving both roles would make every integration truncation destroy the
  // application's data, so the two variables must name different databases. Neither value
  // is echoed: the message names the variables only.
  const applicationUrl = process.env.DATABASE_URL?.trim();
  if (applicationUrl && applicationUrl === testUrl) {
    throw new Error(
      'TEST_DATABASE_URL and DATABASE_URL must point at different databases; refusing to touch the application database',
    );
  }

  return testUrl;
}

// Pool sizing comes from the URL itself and deliberately carries no `connection_limit=1`:
// the stock-contention suite opens two overlapping transactions and a single connection
// would serialise them into one.
export const testDb: PrismaClient = new PrismaClient({
  datasourceUrl: resolveTestDatabaseUrl(),
});

// One statement for the whole set: CASCADE is PostgreSQL's own way to empty tables linked
// by foreign keys at once, where `SET session_replication_role = replica` would need
// superuser. `_prisma_migrations` is deliberately absent — the ledger is not test data,
// and emptying it would make the next `prisma migrate deploy` replay migrations against an
// already-built schema. RESTART IDENTITY is a no-op for cuid text ids and resets sequences.
const TRUNCATE_ALL_SQL =
  'TRUNCATE TABLE "User", "Shop", "Category", "Product", "ProductImage", "ProductVariant", ' +
  '"ShippingRate", "ProductShippingRate", "Cart", "CartItem", "WishlistItem", "Order", ' +
  '"ShopOrder", "OrderItem", "Review", "SellerTransfer", "Refund", "Dispute", ' +
  '"ShopOrderEvent", "PlatformSetting", "WebhookEvent" RESTART IDENTITY CASCADE;';

/** Empties every application table in one statement, leaving the schema and its constraints intact. */
export async function truncateAll(db: PrismaClient = testDb): Promise<void> {
  // Re-checked per call: the guard has to hold for the destructive statement even if the
  // variable was cleared or aliased to the application URL after this module loaded.
  resolveTestDatabaseUrl();
  await db.$executeRawUnsafe(TRUNCATE_ALL_SQL);
}

/** Releases the test client's pooled connections so a suite's teardown can end cleanly. */
export async function disconnectTestDb(): Promise<void> {
  await testDb.$disconnect();
}
