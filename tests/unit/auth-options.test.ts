import bcrypt from 'bcryptjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '@/lib/env';

// The credentials provider reaches the `User` table through `@/lib/prisma`. A mocked module
// rather than a database keeps this a unit test of the sign-in logic — the database behaviour
// that matters for accounts (uniqueness, suspension) is proven against PostgreSQL elsewhere —
// and lets each case dictate exactly what the lookup returns.
const { findUnique } = vi.hoisted(() => ({ findUnique: vi.fn() }));

vi.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique } } }));

import { authOptions } from '@/server/auth/auth-options';

/** The stored columns `authorize` selects, before a case overrides any of them. */
type SelectedUser = {
  id: string;
  email: string;
  name: string;
  role: 'BUYER' | 'SELLER' | 'ADMIN';
  passwordHash: string;
  suspendedAt: Date | null;
};

type CredentialsConfigShape = {
  options?: {
    credentials?: Record<string, { type?: string }>;
    authorize?: (
      credentials: Record<string, string> | undefined,
      req: { body: Record<string, unknown>; query: Record<string, unknown>; headers: Record<string, string | undefined>; method: string },
    ) => Promise<unknown>;
  };
};

const provider = authOptions.providers[0] as unknown as CredentialsConfigShape;
const providerOptions = provider.options ?? {};
const request = { body: {}, query: {}, headers: {}, method: 'POST' };

const PASSWORD = 'Password123!';
// Cost 4: enough to exercise a real bcrypt comparison without slowing the suite.
const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);

const ACTIVE_USER: SelectedUser = {
  id: 'user_1',
  email: 'maker@example.com',
  name: 'Maker One',
  role: 'SELLER',
  passwordHash: PASSWORD_HASH,
  suspendedAt: null,
};

// The user object `authorize` returns for ACTIVE_USER, before any suspension.
const ACTIVE_USER_RESPONSE = {
  id: 'user_1',
  email: 'maker@example.com',
  name: 'Maker One',
  role: 'SELLER',
};

// next-auth's callback route hands `authorize` the entire credentials POST body, and the browser
// fills it with the form's email and password plus next-auth's own transport fields
// (`node_modules/next-auth/core/routes/callback.js`: `const credentials = body;`). `signIn` posts
// a URLSearchParams body, so every value arrives as a string, and these four keys are the whole
// envelope a real sign-in carries beside the credentials.
const NEXT_AUTH_BROWSER_ENVELOPE: Record<string, string> = {
  csrfToken: 'csrf-token-value',
  callbackUrl: 'http://localhost:3000/',
  redirect: 'false',
  json: 'true',
};

// Bodies next-auth's envelope can produce with no usable credential inside it.
const ENVELOPE_ONLY_BODIES: Array<[string, Record<string, string>]> = [
  ['the transport fields alone', { ...NEXT_AUTH_BROWSER_ENVELOPE }],
  [
    'the transport fields with an email but no password',
    { ...NEXT_AUTH_BROWSER_ENVELOPE, email: 'maker@example.com' },
  ],
];

async function authorize(credentials: Record<string, string> | undefined): Promise<unknown> {
  const call = providerOptions.authorize;
  if (!call) throw new Error('the credentials provider exposes no authorize callback');
  return call(credentials, request);
}

describe('authOptions', () => {
  it('configures jwt sessions, the /login page, the validated secret and one credentials provider', () => {
    expect(authOptions.session?.strategy).toBe('jwt');
    expect(authOptions.pages?.signIn).toBe('/login');
    expect(authOptions.secret).toBe(env.NEXTAUTH_SECRET);
    expect(authOptions.providers).toHaveLength(1);
    expect('adapter' in authOptions).toBe(false);
    expect(Object.keys(authOptions).sort()).toEqual([
      'callbacks',
      'pages',
      'providers',
      'secret',
      'session',
    ]);
  });

  it('declares only the email and password credential fields', () => {
    expect(Object.keys(providerOptions.credentials ?? {}).sort()).toEqual(['email', 'password']);
    expect(providerOptions.credentials?.email?.type).toBe('email');
    expect(providerOptions.credentials?.password?.type).toBe('password');
    expect(providerOptions.authorize).toBeTypeOf('function');
  });
});

describe('credentials authorize', () => {
  beforeEach(() => {
    findUnique.mockReset();
    findUnique.mockResolvedValue(null);
  });

  it('returns exactly id, email, name and role for a valid active account', async () => {
    findUnique.mockResolvedValue(ACTIVE_USER);

    const result = await authorize({ email: 'maker@example.com', password: PASSWORD });

    expect(result).toEqual({
      id: 'user_1',
      email: 'maker@example.com',
      name: 'Maker One',
      role: 'SELLER',
    });
    expect(Object.keys(result as object).sort()).toEqual(['email', 'id', 'name', 'role']);
  });

  it('reads the account by the lowercased, trimmed email and selects the six columns it needs', async () => {
    findUnique.mockResolvedValue(ACTIVE_USER);

    await authorize({ email: '  Maker@Example.COM  ', password: PASSWORD });

    expect(findUnique).toHaveBeenCalledWith({
      where: { email: 'maker@example.com' },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        passwordHash: true,
        suspendedAt: true,
      },
    });
  });

  // The payload next-auth's route handler actually delivers: the form's email and password beside
  // all four transport fields. Without this the suite proves only that bare credentials work, and
  // the envelope every real sign-in carries would go unchecked.
  it('accepts the full next-auth request envelope beside valid credentials', async () => {
    findUnique.mockResolvedValue(ACTIVE_USER);

    const result = await authorize({
      email: '  Maker@Example.COM  ',
      password: PASSWORD,
      ...NEXT_AUTH_BROWSER_ENVELOPE,
    });

    expect(result).toEqual(ACTIVE_USER_RESPONSE);
    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(findUnique).toHaveBeenCalledWith({
      where: { email: 'maker@example.com' },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        passwordHash: true,
        suspendedAt: true,
      },
    });
  });

  // Each transport field is stripped on its own as well as together: a single one reaching the
  // strict schema is enough to turn a valid sign-in into a rejection.
  it.each(Object.entries(NEXT_AUTH_BROWSER_ENVELOPE))(
    'accepts the %s transport field beside valid credentials',
    async (field, value) => {
      findUnique.mockResolvedValue(ACTIVE_USER);

      const result = await authorize({ email: 'maker@example.com', password: PASSWORD, [field]: value });

      expect(result).toEqual(ACTIVE_USER_RESPONSE);
      expect(findUnique).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['a wrong password', { email: 'maker@example.com', password: 'WrongPassword1!' }, ACTIVE_USER],
    ['a suspended account', { email: 'maker@example.com', password: PASSWORD }, { ...ACTIVE_USER, suspendedAt: new Date('2026-01-01T00:00:00.000Z') }],
    ['an unknown email', { email: 'nobody@example.com', password: PASSWORD }, null],
  ])('returns null for %s', async (_label, credentials, stored) => {
    findUnique.mockResolvedValue(stored);

    expect(await authorize(credentials as Record<string, string>)).toBeNull();
  });

  it.each([
    ['undefined credentials', undefined],
    ['no password', { email: 'maker@example.com' }],
    ['no email', { password: PASSWORD }],
    ['a malformed email', { email: 'not-an-email', password: PASSWORD }],
    ['an empty object', {}],
    ['an extra unknown key', { email: 'maker@example.com', password: PASSWORD, extra: 'value' }],
    ['a card-shaped key', { email: 'maker@example.com', password: PASSWORD, cardNumber: 'placeholder' }],
  ])('rejects %s without touching the database', async (_label, credentials) => {
    expect(await authorize(credentials as Record<string, string> | undefined)).toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('rejects a non-string password without touching the database', async () => {
    const credentials = { email: 'maker@example.com', password: 12345 } as unknown as Record<string, string>;

    expect(await authorize(credentials)).toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });

  // Envelope with no usable credential: stripping the transport fields leaves a body the strict
  // schema refuses, so no account is ever looked up.
  it.each(ENVELOPE_ONLY_BODIES)('rejects %s without touching the database', async (_label, credentials) => {
    expect(await authorize(credentials)).toBeNull();
    expect(findUnique).not.toHaveBeenCalled();
  });

  // Only next-auth's own transport keys are stripped: any other posted key, card-shaped or not, is
  // still an unconsumed field the strict schema refuses beside the envelope.
  it.each(['extra', 'cardNumber'])(
    'rejects an unconsumed %s key posted beside the transport fields without touching the database',
    async (key) => {
      const credentials = {
        email: 'maker@example.com',
        password: PASSWORD,
        ...NEXT_AUTH_BROWSER_ENVELOPE,
        [key]: 'placeholder',
      };

      expect(await authorize(credentials)).toBeNull();
      expect(findUnique).not.toHaveBeenCalled();
    },
  );
});

describe('auth callbacks', () => {
  const { jwt, session } = authOptions.callbacks ?? {};

  it('lifts id and role onto the token on sign-in and keeps them on later decodes', async () => {
    expect(jwt).toBeTypeOf('function');
    findUnique.mockReset();

    const signedIn = await jwt?.({
      token: { sub: 'user_1', email: 'maker@example.com', name: 'Maker One' },
      user: { id: 'user_1', email: 'maker@example.com', name: 'Maker One', role: 'SELLER' },
      account: null,
    } as never);
    expect(signedIn).toMatchObject({ id: 'user_1', role: 'SELLER', sub: 'user_1' });

    const decoded = await jwt?.({
      token: { id: 'user_1', role: 'SELLER', sub: 'user_1' },
      user: undefined,
      account: null,
    } as never);
    expect(decoded).toMatchObject({ id: 'user_1', role: 'SELLER' });
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('copies id and role onto the session user', async () => {
    expect(session).toBeTypeOf('function');

    const result = await session?.({
      session: { user: { name: 'Maker One', email: 'maker@example.com' }, expires: '2099-01-01T00:00:00.000Z' },
      token: { id: 'user_1', role: 'ADMIN', sub: 'user_1' },
      user: undefined,
      newSession: undefined,
      trigger: 'update',
    } as never);

    expect(result).toMatchObject({
      user: { id: 'user_1', role: 'ADMIN', name: 'Maker One', email: 'maker@example.com' },
      expires: '2099-01-01T00:00:00.000Z',
    });
  });

  it('leaves a session that carries no user object untouched', async () => {
    const result = await session?.({
      session: { expires: '2099-01-01T00:00:00.000Z' },
      token: { id: 'user_1', role: 'ADMIN', sub: 'user_1' },
      user: undefined,
      newSession: undefined,
      trigger: 'update',
    } as never);

    expect(result).toEqual({ expires: '2099-01-01T00:00:00.000Z' });
  });
});
