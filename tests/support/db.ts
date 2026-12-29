// Integration-test database harness. Every suite under tests/integration/** reaches
// PostgreSQL through this module rather than through `src/lib/prisma.ts`, so the
// assertions observe a real database: a conditional stock decrement under two
// overlapping transactions, unique-key dedupe, the CHECK constraints and
// `date_trunc('day', "placedAt")` grouping are behaviours a mock cannot exhibit.
//
// Prisma Migrate stays the only schema authority. This module never runs DDL, so the
// schema, its CHECK constraints and the pg_trgm indexes must already be applied to
// TEST_DATABASE_URL by `prisma migrate deploy` before a suite runs. `assertRequiredConstraints()`
// proves the two CHECK constraints from the constraints migration are present, so a
// half-migrated database fails here with the command that fixes it rather than letting a
// suite pass without the database backstop it believes it is testing.

import { PrismaClient } from '@prisma/client';

// The shape rule `src/lib/env.ts` applies to a PostgreSQL connection variable. This module
// re-checks the live `process.env` on every call rather than reading the imported `env`
// object, which was parsed once at import: a suite or a shell can change the variables
// after that, and the destructive statement has to judge the value it is about to use.
const POSTGRES_URL_SHAPE_MESSAGE = 'must be a postgres:// or postgresql:// URL naming a database';

/** The database schema a PostgreSQL connection URL names, as compared for identity. */
interface PostgresTarget {
  hostname: string;
  port: string;
  database: string;
  schema: string;
}

/**
 * Parses one PostgreSQL connection variable into the target it names, throwing the
 * `src/lib/env.ts` shape message for that variable when it is not a usable URL. The message
 * names the variable only: a connection string carries a password.
 */
function parsePostgresTarget(variable: string, value: string): PostgresTarget {
  const reject = (): never => {
    throw new Error(`${variable} ${POSTGRES_URL_SHAPE_MESSAGE}`);
  };

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return reject();
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    return reject();
  }
  const encodedDatabase = url.pathname.replace(/^\/+/, '');
  if (encodedDatabase.length === 0) {
    return reject();
  }

  let database: string;
  try {
    database = decodeURIComponent(encodedDatabase);
  } catch {
    return reject();
  }

  return {
    // `URL` keeps the case of a non-special scheme's host verbatim, and DNS names are
    // case-insensitive, so the two spellings name the same server.
    hostname: url.hostname.toLowerCase(),
    // An omitted port means 5432: `postgresql://h/db` and `postgresql://h:5432/db` reach
    // the same server.
    port: url.port === '' ? '5432' : url.port,
    database,
    // Prisma resolves an absent `schema` parameter to `public` and passes anything else
    // through verbatim, so an empty value or a differently cased name is its own target.
    // A repeated `schema` parameter resolves to its last occurrence, so `getAll(...).at(-1)`
    // reads the target Prisma connects to where `get` would return the first one.
    schema: url.searchParams.getAll('schema').at(-1) ?? 'public',
  };
}

/** Whether two parsed connection URLs name the same schema of the same database. */
function isSameTarget(left: PostgresTarget, right: PostgresTarget): boolean {
  return (
    left.hostname === right.hostname &&
    left.port === right.port &&
    left.database === right.database &&
    left.schema === right.schema
  );
}

/** Reads TEST_DATABASE_URL and validates it, never falling back to the application database. */
export function resolveTestDatabaseUrl(): string {
  const testUrl = process.env.TEST_DATABASE_URL?.trim();
  if (!testUrl) {
    throw new Error('TEST_DATABASE_URL is not set; integration tests never touch DATABASE_URL');
  }
  const testTarget = parsePostgresTarget('TEST_DATABASE_URL', testUrl);

  // A single URL serving both roles would make every integration truncation destroy the
  // application's data, so the two variables must name different databases. Identity is
  // compared over the parsed host, port, database and schema rather than the raw strings:
  // the shipped samples already differ only by DATABASE_URL's extra `connection_limit`
  // parameter, so a string comparison would let an operator point both at one database and
  // still pass. Neither value is echoed: the message names the variables only.
  const applicationUrl = process.env.DATABASE_URL?.trim();
  if (applicationUrl) {
    const applicationTarget = parsePostgresTarget('DATABASE_URL', applicationUrl);
    if (isSameTarget(testTarget, applicationTarget)) {
      throw new Error(
        'TEST_DATABASE_URL and DATABASE_URL must point at different databases; refusing to touch the application database',
      );
    }
  }

  return testUrl;
}

// Pool sizing comes from the URL itself and deliberately carries no `connection_limit=1`:
// the stock-contention suite opens two overlapping transactions and a single connection
// would serialise them into one.
export const testDb: PrismaClient = new PrismaClient({
  datasourceUrl: resolveTestDatabaseUrl(),
});

// The migration that creates the two CHECK constraints, named in the failure message so the
// operator knows which migration to apply.
const CONSTRAINTS_MIGRATION = '20261228000100_constraints';

interface CheckConstraintRow {
  conname: string;
  definition: string;
}

interface RequiredCheckConstraint {
  name: string;
  /** Each bound the definition must contain, matched separately and whitespace-tolerantly. */
  bounds: readonly RegExp[];
  /** The rule in words, for the failure message. */
  enforces: string;
}

// PostgreSQL renders a constraint definition with its own parentheses and spacing — this
// server prints `CHECK ((stock >= 0))` and `CHECK (((rating >= 1) AND (rating <= 5)))` — so
// each bound is matched on its own anchored column name rather than on one exact string.
const REQUIRED_CHECK_CONSTRAINTS: readonly RequiredCheckConstraint[] = [
  {
    name: 'ProductVariant_stock_check',
    bounds: [/(?<![\w"])"?stock"?\s*>=\s*0(?![\d.])/i],
    enforces: 'stock >= 0',
  },
  {
    name: 'Review_rating_check',
    bounds: [/(?<![\w"])"?rating"?\s*>=\s*1(?![\d.])/i, /(?<![\w"])"?rating"?\s*<=\s*5(?![\d.])/i],
    enforces: 'rating >= 1 and rating <= 5',
  },
];

/** Asserts the two CHECK constraints from the constraints migration are present in the schema. */
export async function assertRequiredConstraints(db: PrismaClient = testDb): Promise<void> {
  // Filtered to the connection's own `current_schema()`: a client whose `?schema=` points at
  // an unmigrated schema sees no constraints and fails here instead of passing on another
  // schema's backstop.
  const rows = await db.$queryRaw<CheckConstraintRow[]>`
    SELECT conname, pg_get_constraintdef(oid) AS definition
    FROM pg_constraint
    WHERE contype = 'c' AND connamespace = current_schema()::regnamespace
  `;
  const definitions = new Map(rows.map((row) => [row.conname, row.definition]));

  const problems: string[] = [];
  for (const constraint of REQUIRED_CHECK_CONSTRAINTS) {
    const definition = definitions.get(constraint.name);
    if (definition === undefined) {
      problems.push(`${constraint.name} is missing (must enforce ${constraint.enforces})`);
      continue;
    }
    if (!constraint.bounds.every((bound) => bound.test(definition))) {
      problems.push(
        `${constraint.name} does not enforce ${constraint.enforces} (found ${definition})`,
      );
    }
  }

  if (problems.length > 0) {
    // The message names the variable, the migration and the command, never the connection
    // string it came from: a URL carries a password.
    throw new Error(
      `TEST_DATABASE_URL cannot show the required CHECK constraints: ${problems.join('; ')}. ` +
        `Apply migration ${CONSTRAINTS_MIGRATION} to TEST_DATABASE_URL with npx prisma migrate deploy.`,
    );
  }
}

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

// The schema does not change mid-run, so the precondition is queried once per client
// instance. The key is the client itself, so a second client re-checks, and a rejected check
// evicts its entry to keep one transient connection error from poisoning the client.
const verifiedConstraints = new WeakMap<PrismaClient, Promise<void>>();

/** Empties every application table in one statement, leaving the schema and its constraints intact. */
export async function truncateAll(db: PrismaClient = testDb): Promise<void> {
  // Re-checked per call: the guard has to hold for the destructive statement even if the
  // variable was cleared or aliased to the application URL after this module loaded.
  resolveTestDatabaseUrl();

  let verified = verifiedConstraints.get(db);
  if (verified === undefined) {
    const check = assertRequiredConstraints(db);
    verified = check;
    verifiedConstraints.set(db, check);
    check.catch(() => {
      if (verifiedConstraints.get(db) === check) {
        verifiedConstraints.delete(db);
      }
    });
  }
  await verified;

  await db.$executeRawUnsafe(TRUNCATE_ALL_SQL);
}

/** Releases the test client's pooled connections so a suite's teardown can end cleanly. */
export async function disconnectTestDb(): Promise<void> {
  await testDb.$disconnect();
}
