import { z } from 'zod';

/**
 * Accepts a PostgreSQL connection URL: a parseable URL whose protocol is
 * `postgres:` or `postgresql:` and whose pathname names a database. The failure
 * message states the expected shape without echoing the value, so a connection
 * string can never reach a log line.
 */
const postgresUrlSchema = z
  .string()
  .min(1, 'must not be empty')
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        return (
          (url.protocol === 'postgres:' || url.protocol === 'postgresql:') &&
          url.pathname.replace(/^\/+/, '').length > 0
        );
      } catch {
        return false;
      }
    },
    { message: 'must be a postgres:// or postgresql:// URL naming a database' },
  );

/**
 * Accepts the base URL next-auth builds its sign-in and sign-out callback URLs
 * from: a parseable `http:` or `https:` URL with a host. A scheme-less value
 * such as `localhost:3000` parses with `localhost:` as its protocol, so the
 * protocol check rejects it. The failure message states the expected shape
 * without echoing the value.
 */
const nextAuthUrlSchema = z.string().refine(
  (value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === 'http:' || url.protocol === 'https:') &&
        url.hostname.length > 0
      );
    } catch {
      return false;
    }
  },
  { message: 'must be an http:// or https:// URL with a host' },
);

/**
 * A required value: any string containing at least one non-whitespace
 * character, kept verbatim because a real credential may contain spaces. The
 * failure message never echoes the value.
 */
const requiredValueSchema = z
  .string()
  .refine((value) => value.trim().length > 0, 'must not be empty');

/**
 * Maps a blank string to `undefined` so a `.env` line such as `ADMIN_EMAIL=`
 * reads as "unset" rather than as an invalid value.
 */
const blankToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const optionalAdminEmailSchema = z.preprocess(
  blankToUndefined,
  z.string().trim().email().optional(),
);

const optionalAdminPasswordSchema = z.preprocess(
  blankToUndefined,
  z.string().min(1).optional(),
);

/**
 * Every variable the application reads. `NODE_ENV` is derived from the runtime
 * rather than documented in `.env.example`, and is exposed here because this
 * module is the single reader of `process.env`: the Prisma client cache and the
 * guest-cart cookie both take their environment from it.
 */
const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'], {
      errorMap: () => ({ message: 'must be one of development, test, production' }),
    })
    .default('development'),
  DATABASE_URL: postgresUrlSchema,
  // Integration-test database only: application code never reads it, and
  // tests/support/test-env.ts supplies it when the test suites run.
  TEST_DATABASE_URL: z.preprocess(blankToUndefined, postgresUrlSchema.optional()),
  NEXTAUTH_SECRET: requiredValueSchema,
  NEXTAUTH_URL: nextAuthUrlSchema,
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: requiredValueSchema,
  STRIPE_SECRET_KEY: requiredValueSchema,
  STRIPE_WEBHOOK_SECRET: requiredValueSchema,
  CLOUDINARY_CLOUD_NAME: requiredValueSchema,
  CLOUDINARY_API_KEY: requiredValueSchema,
  CLOUDINARY_API_SECRET: requiredValueSchema,
  ADMIN_EMAIL: optionalAdminEmailSchema,
  ADMIN_PASSWORD: optionalAdminPasswordSchema,
});

/** The validated environment: every variable the application is configured with. */
export type Env = z.infer<typeof envSchema>;

// Parsed at import so a missing or malformed variable fails at startup rather
// than at the first payment. The message names the offending variables and never
// their values, because this string reaches logs.
const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  // Every issue this schema can raise belongs to a field, so `issue.path` always
  // names the offending variable.
  const details = parsed.error.issues
    .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    .join('; ');
  throw new Error(`Invalid environment configuration — ${details}`);
}

/** Validated environment variables; the only reader of `process.env`. */
export const env: Env = parsed.data;
