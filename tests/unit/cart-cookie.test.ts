import { cookies } from 'next/headers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({ cookies: vi.fn() }));

import {
  clearGuestCartId,
  getOrCreateGuestCartId,
  readGuestCartId,
  writeGuestCartId,
} from '@/lib/cart-cookie';
import { CART_COOKIE_NAME } from '@/lib/constants';
import { env } from '@/lib/env';

/** One cookie write as the module handed it to `next/headers`. */
interface CookieWrite {
  name: string;
  value: string;
  options: Record<string, unknown> | undefined;
}

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const THIRTY_DAYS_SECONDS = 60 * 60 * 24 * 30;

let jar: Map<string, string>;
let writes: CookieWrite[];
let deletes: string[];

/** An in-memory stand-in for Next's request cookie store, so no request scope is needed. */
function inMemoryCookies(): ReturnType<typeof cookies> {
  return {
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) as string } : undefined),
    set: (name: string, value: string, options?: Record<string, unknown>) => {
      jar.set(name, value);
      writes.push({ name, value, options });
    },
    delete: (name: string) => {
      jar.delete(name);
      deletes.push(name);
    },
  } as unknown as ReturnType<typeof cookies>;
}

beforeEach(() => {
  jar = new Map();
  writes = [];
  deletes = [];
  vi.mocked(cookies).mockReturnValue(inMemoryCookies());
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('readGuestCartId', () => {
  it('returns null when the request carries no cart cookie', () => {
    expect(readGuestCartId()).toBeNull();
  });

  it('returns the stored identifier, trimmed', () => {
    jar.set(CART_COOKIE_NAME, '  cart-123  ');

    expect(readGuestCartId()).toBe('cart-123');
  });

  it('accepts a 36-character UUID and a 64-character value', () => {
    const uuid = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

    jar.set(CART_COOKIE_NAME, uuid);
    expect(readGuestCartId()).toBe(uuid);

    jar.set(CART_COOKIE_NAME, 'a'.repeat(64));
    expect(readGuestCartId()).toBe('a'.repeat(64));
  });

  it.each([
    ['an empty value', ''],
    ['a whitespace-only value', '   '],
    ['a 65-character value', 'a'.repeat(65)],
  ])('reads %s as no guest cart', (_label, value) => {
    jar.set(CART_COOKIE_NAME, value);

    expect(readGuestCartId()).toBeNull();
  });

  it('ignores cookies other than the guest cart cookie', () => {
    jar.set(`${CART_COOKIE_NAME}_other`, 'cart-123');

    expect(readGuestCartId()).toBeNull();
  });
});

describe('writeGuestCartId', () => {
  it('writes the identifier with the documented attributes', () => {
    writeGuestCartId('cart-123');

    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ name: CART_COOKIE_NAME, value: 'cart-123' });
    expect(writes[0]?.options).toEqual({
      httpOnly: true,
      sameSite: 'lax',
      secure: env.NODE_ENV === 'production',
      path: '/',
      maxAge: THIRTY_DAYS_SECONDS,
    });
    expect(jar.get(CART_COOKIE_NAME)).toBe('cart-123');
  });

  it.each(['', '   '])('refuses the blank identifier %j without writing', (blank) => {
    expect(() => writeGuestCartId(blank)).toThrow('Cart id must be a non-empty string');
    expect(writes).toHaveLength(0);
    expect(jar.has(CART_COOKIE_NAME)).toBe(false);
  });

  it('marks the cookie secure when the environment is production', async () => {
    vi.resetModules();
    vi.stubEnv('NODE_ENV', 'production');
    try {
      const production = await import('@/lib/cart-cookie');
      const productionHeaders = await import('next/headers');
      vi.mocked(productionHeaders.cookies).mockReturnValue(inMemoryCookies());

      production.writeGuestCartId('cart-prod');

      expect(writes).toHaveLength(1);
      expect(writes[0]?.options?.secure).toBe(true);
    } finally {
      vi.resetModules();
    }
  });
});

describe('clearGuestCartId', () => {
  it('deletes the guest cart cookie', () => {
    jar.set(CART_COOKIE_NAME, 'cart-123');

    clearGuestCartId();

    expect(jar.has(CART_COOKIE_NAME)).toBe(false);
    expect(deletes).toEqual([CART_COOKIE_NAME]);
  });

  it('deletes without throwing when the request carries no cookie', () => {
    expect(() => clearGuestCartId()).not.toThrow();
    expect(deletes).toEqual([CART_COOKIE_NAME]);
  });
});

describe('getOrCreateGuestCartId', () => {
  it('returns the existing identifier without writing a cookie', () => {
    jar.set(CART_COOKIE_NAME, '  cart-123  ');

    expect(getOrCreateGuestCartId()).toBe('cart-123');
    expect(writes).toHaveLength(0);
  });

  it('mints a UUID and writes it when the request carries no usable id', () => {
    const created = getOrCreateGuestCartId();

    expect(created).toMatch(UUID_V4);
    expect(jar.get(CART_COOKIE_NAME)).toBe(created);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ name: CART_COOKIE_NAME, value: created });
  });

  it.each([
    ['an empty cookie', ''],
    ['a blank cookie', '  '],
    ['an over-long cookie', 'a'.repeat(65)],
  ])('replaces %s with a freshly minted id', (_label, stale) => {
    jar.set(CART_COOKIE_NAME, stale);

    const created = getOrCreateGuestCartId();

    expect(created).toMatch(UUID_V4);
    expect(created).not.toBe(stale);
    expect(jar.get(CART_COOKIE_NAME)).toBe(created);
  });

  it('reuses the id it minted on the next call', () => {
    const first = getOrCreateGuestCartId();
    const second = getOrCreateGuestCartId();

    expect(second).toBe(first);
    expect(writes).toHaveLength(1);
  });

  it('mints a distinct id for a request that carries none', () => {
    const first = getOrCreateGuestCartId();
    jar.clear();
    const second = getOrCreateGuestCartId();

    expect(second).not.toBe(first);
  });
});
