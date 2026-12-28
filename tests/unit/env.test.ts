import { describe, expect, it, vi } from 'vitest';

/**
 * Imports `@/lib/env` with `overrides` applied to `process.env`, then restores
 * the environment exactly as it was. The module parses the environment at import
 * time, so every case needs a fresh module instance: `vi.resetModules()` clears
 * the registry and the dynamic import re-executes the parse.
 */
async function importEnv(
  overrides: Record<string, string | undefined> = {},
): Promise<typeof import('@/lib/env')> {
  const saved = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(overrides)) {
    saved.set(name, process.env[name]);
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }

  vi.resetModules();
  try {
    return await import('@/lib/env');
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
    vi.resetModules();
  }
}

/** Awaits `promise` and returns the error it rejects with, or undefined when it resolved. */
async function errorFrom(promise: Promise<unknown>): Promise<Error | undefined> {
  try {
    await promise;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
  return undefined;
}

const REQUIRED_VARIABLES = [
  'DATABASE_URL',
  'NEXTAUTH_SECRET',
  'NEXTAUTH_URL',
  'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'CLOUDINARY_CLOUD_NAME',
  'CLOUDINARY_API_KEY',
  'CLOUDINARY_API_SECRET',
];

const SECRET_VARIABLES = [
  'NEXTAUTH_SECRET',
  'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'CLOUDINARY_CLOUD_NAME',
  'CLOUDINARY_API_KEY',
  'CLOUDINARY_API_SECRET',
];

describe('env parsing', () => {
  it('exposes every documented variable and nothing else from process.env', async () => {
    const { env } = await importEnv();

    expect(Object.keys(env).sort()).toEqual(
      [
        'NODE_ENV',
        'DATABASE_URL',
        'TEST_DATABASE_URL',
        'NEXTAUTH_SECRET',
        'NEXTAUTH_URL',
        'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY',
        'STRIPE_SECRET_KEY',
        'STRIPE_WEBHOOK_SECRET',
        'CLOUDINARY_CLOUD_NAME',
        'CLOUDINARY_API_KEY',
        'CLOUDINARY_API_SECRET',
        'ADMIN_EMAIL',
        'ADMIN_PASSWORD',
      ].sort(),
    );
  });

  it('returns a parsed snapshot rather than the live process environment', async () => {
    const { env } = await importEnv();

    expect(env).not.toBe(process.env);
    expect(env).not.toHaveProperty('PATH');
    expect(env.DATABASE_URL).toBe(process.env.DATABASE_URL);
    expect(env.STRIPE_WEBHOOK_SECRET).toBe(process.env.STRIPE_WEBHOOK_SECRET);
  });

  it.each(['development', 'test', 'production'])('accepts NODE_ENV=%s', async (nodeEnv) => {
    const { env } = await importEnv({ NODE_ENV: nodeEnv });

    expect(env.NODE_ENV).toBe(nodeEnv);
  });

  it('defaults NODE_ENV to development when the variable is absent', async () => {
    const { env } = await importEnv({ NODE_ENV: undefined });

    expect(env.NODE_ENV).toBe('development');
  });

  it('keeps a supplied ADMIN_EMAIL trimmed and an ADMIN_PASSWORD verbatim', async () => {
    const { env } = await importEnv({
      ADMIN_EMAIL: '  owner@example.com  ',
      ADMIN_PASSWORD: 'placeholder-admin-passphrase',
    });

    expect(env.ADMIN_EMAIL).toBe('owner@example.com');
    expect(env.ADMIN_PASSWORD).toBe('placeholder-admin-passphrase');
  });

  it('reads an absent ADMIN_EMAIL and ADMIN_PASSWORD as unset', async () => {
    const { env } = await importEnv({ ADMIN_EMAIL: undefined, ADMIN_PASSWORD: undefined });

    expect(env.ADMIN_EMAIL).toBeUndefined();
    expect(env.ADMIN_PASSWORD).toBeUndefined();
  });

  it('reads a blank or whitespace-only ADMIN_EMAIL and ADMIN_PASSWORD as unset', async () => {
    const { env } = await importEnv({ ADMIN_EMAIL: '', ADMIN_PASSWORD: '   ' });

    expect(env.ADMIN_EMAIL).toBeUndefined();
    expect(env.ADMIN_PASSWORD).toBeUndefined();
  });

  it('reads an absent TEST_DATABASE_URL as unset', async () => {
    const { env } = await importEnv({ TEST_DATABASE_URL: undefined });

    expect(env.TEST_DATABASE_URL).toBeUndefined();
  });

  it.each(['', '   '])('reads a blank TEST_DATABASE_URL (%j) as unset', async (value) => {
    const { env } = await importEnv({ TEST_DATABASE_URL: value });

    expect(env.TEST_DATABASE_URL).toBeUndefined();
  });
});

describe('DATABASE_URL validation', () => {
  it.each([
    ['postgres://', 'postgres://local:placeholder@localhost:5432/shop'],
    ['postgresql://', 'postgresql://local:placeholder@localhost:5432/shop?schema=public&connection_limit=1'],
  ])('accepts a %s URL naming a database', async (_scheme, url) => {
    const { env } = await importEnv({ DATABASE_URL: url });

    expect(env.DATABASE_URL).toBe(url);
  });

  it('rejects an empty DATABASE_URL as empty', async () => {
    const error = await errorFrom(importEnv({ DATABASE_URL: '' }));

    expect(error?.message).toContain('DATABASE_URL: must not be empty');
  });

  it.each([
    ['not a URL at all', 'this-is-not-a-url'],
    ['another database protocol', 'mysql://localhost/shop'],
    ['a postgres URL with no database in the path', 'postgresql://localhost:5432'],
    ['a postgres URL whose path is only a slash', 'postgresql://user:pw@localhost:5433/'],
    ['an http URL', 'https://localhost:5432/shop'],
  ])('rejects DATABASE_URL when it is %s', async (_label, url) => {
    const error = await errorFrom(importEnv({ DATABASE_URL: url }));

    expect(error?.message).toContain('Invalid environment configuration');
    expect(error?.message).toContain(
      'DATABASE_URL: must be a postgres:// or postgresql:// URL naming a database',
    );
  });

  it('validates TEST_DATABASE_URL with the same rule', async () => {
    const error = await errorFrom(importEnv({ TEST_DATABASE_URL: 'sqlite://localhost/shop' }));

    expect(error?.message).toContain(
      'TEST_DATABASE_URL: must be a postgres:// or postgresql:// URL naming a database',
    );
  });

  it('rejects a TEST_DATABASE_URL whose path is only a slash', async () => {
    const error = await errorFrom(
      importEnv({ TEST_DATABASE_URL: 'postgresql://user:pw@localhost:5433/' }),
    );

    expect(error?.message).toContain(
      'TEST_DATABASE_URL: must be a postgres:// or postgresql:// URL naming a database',
    );
  });
});

describe('invalid environment configuration', () => {
  it.each(REQUIRED_VARIABLES)('rejects a missing %s and names the variable', async (name) => {
    const error = await errorFrom(importEnv({ [name]: undefined }));

    expect(error).toBeInstanceOf(Error);
    expect(error?.message).toContain('Invalid environment configuration');
    expect(error?.message).toContain(`${name}:`);
  });

  it.each(SECRET_VARIABLES)('rejects an empty %s', async (name) => {
    const error = await errorFrom(importEnv({ [name]: '' }));

    expect(error?.message).toContain(`${name}: must not be empty`);
  });

  it.each(SECRET_VARIABLES)('rejects a whitespace-only %s', async (name) => {
    const error = await errorFrom(importEnv({ [name]: '   ' }));

    expect(error?.message).toContain(`${name}: must not be empty`);
  });

  it('rejects a NEXTAUTH_URL that is not a URL', async () => {
    const error = await errorFrom(importEnv({ NEXTAUTH_URL: 'not-a-url' }));

    expect(error?.message).toContain('NEXTAUTH_URL:');
  });

  it.each([
    ['a scheme-less host and port', 'localhost:3000'],
    ['a non-http scheme', 'ftp://example.com'],
    ['a javascript: URL', 'javascript:alert(1)'],
  ])('rejects NEXTAUTH_URL when it is %s', async (_label, url) => {
    const error = await errorFrom(importEnv({ NEXTAUTH_URL: url }));

    expect(error?.message).toContain('NEXTAUTH_URL:');
    expect(error?.message).toContain('must be an http:// or https:// URL with a host');
    // The failing value is never echoed into the message, which reaches logs.
    expect(error?.message).not.toContain(url);
  });

  it.each([
    ['a local http URL', 'http://localhost:3000'],
    ['a production https URL', 'https://marketplace.example.com'],
  ])('accepts %s as NEXTAUTH_URL', async (_label, url) => {
    const { env } = await importEnv({ NEXTAUTH_URL: url });

    expect(env.NEXTAUTH_URL).toBe(url);
  });

  it('rejects a malformed ADMIN_EMAIL', async () => {
    const error = await errorFrom(importEnv({ ADMIN_EMAIL: 'not-an-email' }));

    expect(error?.message).toContain('ADMIN_EMAIL:');
  });

  it('rejects an unknown NODE_ENV and states the accepted values', async () => {
    const error = await errorFrom(importEnv({ NODE_ENV: 'staging' }));

    expect(error?.message).toContain('NODE_ENV: must be one of development, test, production');
    // The failing value is never echoed into the message, which reaches logs.
    expect(error?.message).not.toContain('staging');
  });

  it('reports every invalid variable in one message', async () => {
    const error = await errorFrom(
      importEnv({ NEXTAUTH_URL: 'not-a-url', STRIPE_SECRET_KEY: '', CLOUDINARY_API_KEY: '' }),
    );

    expect(error?.message).toContain('NEXTAUTH_URL:');
    expect(error?.message).toContain('STRIPE_SECRET_KEY: must not be empty');
    expect(error?.message).toContain('CLOUDINARY_API_KEY: must not be empty');
    // Issues are joined with a separator so each variable can be read on its own.
    expect(error?.message).toContain('; ');
  });

  it('names the offending variable without echoing the connection string that failed', async () => {
    const secret = 'value-never-to-be-logged';
    const error = await errorFrom(importEnv({ DATABASE_URL: `mysql://localhost/${secret}` }));

    expect(error?.message).toContain('DATABASE_URL');
    expect(error?.message).not.toContain(secret);
    expect(error?.message).not.toContain('mysql');
  });
});
