// Integration suite for the session and registration module (src/server/auth/session.ts):
// `getCurrentUser`, the display read the header and a seller layout call to learn who is
// signed in, and `registerAction`, the one server action a visitor with no account reaches.
//
// The session cookie is the single boundary stood in for: `getServerSession` is mocked on the
// module `session.ts` imports it from (`next-auth/next`), so each case states the claims a
// signed-in token would carry without needing a request. Everything else runs against the real
// PostgreSQL from TEST_DATABASE_URL, because the behaviour under test is the database's: the
// unique index on `User.email` is what refuses a second account for the same address when two
// submissions pass the pre-check together, the `select` lists decide which columns leave a row,
// a stored password exists only as a bcrypt digest that verifies by hashing, and the one
// failure the action must not report as a field error is a genuine storage error. Rows come
// from the factories in tests/support, and every registration carries a fresh randomUUID
// address so repeat runs stay idempotent on the unique index.

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Lifted above the imports because a `vi.mock` factory runs before this module's body: the
// module under test would otherwise reach next-auth's real cookie reader, which has no request
// to read in a node process and would answer "no session" for every case.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));

vi.mock('next-auth/next', () => ({ getServerSession }));

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

import { randomUUID } from 'node:crypto';

import bcrypt from 'bcryptjs';

import type { RegisterInput } from '@/lib/validations/auth';
import type { CurrentUser, RegisterActionResult } from '@/server/auth/session';
import { getCurrentUser, registerAction } from '@/server/auth/session';

import { testDb } from '../support/db';
import { createShop, createUser } from '../support/factories';

/**
 * The claims a signed-in cookie carries. `getCurrentUser` reads only `user.id`; the email, name
 * and role below are the token's own claims and deliberately disagree with every row a case
 * creates, so a case proves which of the two the display read believes.
 */
type SessionClaims = {
  user?: { id?: string; email?: string; name?: string; role?: string };
  expires: string;
};

const EXPIRES = '2099-01-01T00:00:00.000Z';

/** A session naming `userId`, carrying claims that no `User` row in these cases holds. */
function signedIn(userId: string): SessionClaims {
  return {
    user: { id: userId, email: 'stale-claim@example.com', name: 'Stale Claim', role: 'ADMIN' },
    expires: EXPIRES,
  };
}

/** A session object with no user on it: what an expired or malformed cookie resolves to. */
const SESSION_WITHOUT_USER: SessionClaims = { expires: EXPIRES };

const PASSWORD = 'Password123!';

/** A well-formed registration for a fresh randomUUID address, so repeat runs never collide. */
function submission(overrides: Partial<RegisterInput> = {}): RegisterInput {
  const token = randomUUID();
  return {
    email: `maker-${token}@example.com`,
    name: `Maker ${token.slice(0, 8)}`,
    password: PASSWORD,
    ...overrides,
  };
}

/**
 * Registration payloads arrive from a form as untyped data; the cast lets a case post a shape
 * the register schema has to reject, which a typed `RegisterInput` cannot express.
 */
function post(payload: unknown): Promise<RegisterActionResult> {
  return registerAction(payload as RegisterInput);
}

/** Whether any account row holds `email`, asked of the database rather than of a mock. */
async function accountExists(email: string): Promise<boolean> {
  const row = await testDb.user.findUnique({ where: { email }, select: { id: true } });
  return row !== null;
}

beforeEach(() => {
  // Every case starts signed out and states the session it wants, so a read that ran off the
  // previous case's session would fail rather than pass by accident.
  getServerSession.mockReset();
  getServerSession.mockResolvedValue(null);
});

afterAll(async () => {
  await testDb.$disconnect();
});

describe('getCurrentUser', () => {
  const withoutIdentity: ReadonlyArray<readonly [string, unknown]> = [
    ['no session at all', null],
    ['a session with no user on it', SESSION_WITHOUT_USER],
    ['a session whose user carries no id', { user: { email: 'nobody@example.com' }, expires: EXPIRES }],
  ];

  it.each(withoutIdentity)('returns null for %s', async (_label, session) => {
    getServerSession.mockResolvedValue(session);

    await expect(getCurrentUser()).resolves.toBeNull();
  });

  it('returns null when the session names an account that no longer exists', async () => {
    const deleted = await createUser();
    await testDb.user.delete({ where: { id: deleted.id } });
    getServerSession.mockResolvedValue(signedIn(deleted.id));

    await expect(getCurrentUser()).resolves.toBeNull();
  });

  it('returns the signed-in buyer with the row’s own fields and a null shop', async () => {
    const buyer = await createUser({ name: 'Row Name', role: 'BUYER' });
    // The token claims an administrator with a different address and name: the row decides.
    getServerSession.mockResolvedValue(signedIn(buyer.id));

    const result = await getCurrentUser();

    expect(result).toEqual({
      id: buyer.id,
      email: buyer.email,
      name: 'Row Name',
      role: 'BUYER',
      suspendedAt: null,
      shop: null,
    });
    // Whole-object equality already proves the shape; the key list states outright that the
    // stored digest never reaches a caller of the display read.
    expect(Object.keys(result ?? {}).sort()).toEqual([
      'email',
      'id',
      'name',
      'role',
      'shop',
      'suspendedAt',
    ]);
  });

  it('returns the shop of a signed-in seller with both capability flags as the row holds them', async () => {
    const seller = await createUser({ role: 'SELLER' });
    const shop = await createShop({
      ownerId: seller.id,
      stripeChargesEnabled: false,
      stripePayoutsEnabled: true,
    });
    getServerSession.mockResolvedValue(signedIn(seller.id));

    const result: CurrentUser | null = await getCurrentUser();

    expect(result?.shop).toEqual({
      id: shop.id,
      slug: shop.slug,
      name: shop.name,
      stripeChargesEnabled: false,
      stripePayoutsEnabled: true,
    });
    expect(Object.keys(result?.shop ?? {}).sort()).toEqual([
      'id',
      'name',
      'slug',
      'stripeChargesEnabled',
      'stripePayoutsEnabled',
    ]);
  });

  it('returns a suspended account with suspendedAt populated rather than refusing it', async () => {
    const suspendedAt = new Date('2025-02-01T00:00:00.000Z');
    const suspended = await createUser({ suspendedAt, role: 'SELLER' });
    getServerSession.mockResolvedValue(signedIn(suspended.id));

    // This read is not an authorization check: the header still shows who is signed in, and
    // `requireUser` in guards.ts is what refuses the suspended account's next action.
    const result = await getCurrentUser();

    expect(result?.suspendedAt).toEqual(suspendedAt);
    expect(result?.id).toBe(suspended.id);
  });
});

describe('registerAction', () => {
  type RegisterField = 'email' | 'name' | 'password';

  // Each case builds its payload from a well-formed submission so the payload's only defect is
  // the one its label names, and lists the fields zod must report it against.
  const malformed: ReadonlyArray<readonly [string, (valid: RegisterInput) => unknown, readonly RegisterField[]]> = [
    [
      'an email that is not an address',
      (valid) => ({ ...valid, email: 'not-an-address' }),
      ['email'],
    ],
    [
      'a password shorter than eight characters',
      (valid) => ({ ...valid, password: 'short' }),
      ['password'],
    ],
    ['a name that is only whitespace', (valid) => ({ ...valid, name: '   ' }), ['name']],
    [
      'an invalid email and a short password together',
      (valid) => ({ ...valid, email: 'nope', password: 'short' }),
      ['email', 'password'],
    ],
  ];

  it.each(malformed)('rejects %s with field errors and writes nothing', async (label, build, fields) => {
    const payload = build(submission()) as { email: string };

    const result = await post(payload);

    if (result.ok) {
      throw new Error(`expected the register schema to reject ${label}, but the action accepted it`);
    }
    // A form renders the field map and nothing else: the result carries no stack trace, no
    // thrown error and no other key a caller could mistake for success.
    expect(Object.keys(result).sort()).toEqual(['fieldErrors', 'ok']);
    expect(Object.keys(result.fieldErrors).sort()).toEqual([...fields].sort());
    for (const field of fields) {
      const messages: readonly string[] = result.fieldErrors[field] ?? [];
      expect(messages.length).toBeGreaterThan(0);
    }
    expect(await accountExists(payload.email)).toBe(false);
  });

  it('rejects a payload carrying a field the action does not consume instead of stripping it', async () => {
    const submitted = submission();
    const cardNumber = '4242424242424242';

    // The schema is strict, so a posted card detail — or a confirm-password control — is a
    // schema error rather than a silently dropped key: no card-shaped key is accepted at the
    // registration boundary, and no account is created.
    const result = await post({ ...submitted, cardNumber });

    if (result.ok || result.message === undefined) {
      throw new Error('expected the strict schema to report a form-level message for the unconsumed key');
    }
    // zod reports the unrecognized key at form level rather than against a field, so the field
    // map is empty and the action's own sentence is what a form renders for the refusal. The
    // wording is spelled out so any drift fails here, and it names neither the key nor the value.
    expect(result).toEqual({
      ok: false,
      fieldErrors: {},
      message:
        'This form was refused because it contained a field that registration does not accept. No account was created.',
    });
    expect(Object.keys(result).sort()).toEqual(['fieldErrors', 'message', 'ok']);
    expect(result.message).not.toContain('cardNumber');
    expect(result.message).not.toContain(cardNumber);
    expect(await accountExists(submitted.email)).toBe(false);
  });

  it('reports both the field error and the form-level message when an unconsumed key coincides with an invalid field', async () => {
    const submitted = submission({ email: 'not-an-address' });

    // The strict refusal and the invalid address are reported by zod in one parse: the field
    // map keeps the error for the input the visitor can fix, and the form-level sentence still
    // says the submission was refused for carrying a field registration does not accept.
    const result = await post({ ...submitted, cardNumber: '4242424242424242' });

    if (result.ok) {
      throw new Error('expected the strict schema to refuse an invalid email carrying an unconsumed key');
    }
    expect(Object.keys(result).sort()).toEqual(['fieldErrors', 'message', 'ok']);
    expect(Object.keys(result.fieldErrors)).toEqual(['email']);
    expect(result.fieldErrors.email?.length).toBeGreaterThan(0);
    expect(result.message).toBe(
      'This form was refused because it contained a field that registration does not accept. No account was created.',
    );
    expect(await accountExists(submitted.email)).toBe(false);
  });

  // A request body reaches the action as untyped data, so `null`, a string, an array or a number
  // is possible even though the registration form cannot produce one. zod reports such a payload
  // at the schema root (`invalid_type`, not `unrecognized_keys`), and no field was posted for the
  // sentence to name: the refusal keeps its form-level message, and that message is the one for a
  // submission that could not be read rather than the unconsumed-field one.
  const nonObjectPayloads: ReadonlyArray<readonly [string, unknown]> = [
    ['null', null],
    ['a string', 'posted-marker-value'],
    ['an array', ['posted-marker-value']],
    ['a number', 42],
  ];

  it.each(nonObjectPayloads)(
    'refuses a payload that is %s as an unreadable submission rather than an unconsumed field, echoing nothing',
    async (label, payload) => {
      const accountsBefore = await testDb.user.count();

      const result = await post(payload);

      if (result.ok || result.message === undefined) {
        throw new Error(`expected the schema to refuse a payload that is ${label} with a form-level message`);
      }
      expect(result).toEqual({
        ok: false,
        fieldErrors: {},
        message: 'This form was refused because its submission could not be read. No account was created.',
      });
      expect(Object.keys(result).sort()).toEqual(['fieldErrors', 'message', 'ok']);
      // The posted value is not repeated back, and the sentence does not claim a field was
      // submitted when the payload named no field at all.
      expect(result.message).not.toContain('posted-marker-value');
      expect(result.message).not.toContain('field that registration does not accept');
      expect(await testDb.user.count()).toBe(accountsBefore);
    },
  );

  it('refuses an email that is already registered and leaves the existing account untouched', async () => {
    const existing = await createUser({ name: 'Existing Account' });
    const select = { passwordHash: true, name: true, role: true } as const;
    const before = await testDb.user.findUniqueOrThrow({ where: { id: existing.id }, select });

    const result = await registerAction(submission({ email: existing.email }));

    expect(result).toEqual({
      ok: false,
      fieldErrors: { email: ['An account with this email already exists.'] },
    });
    expect(await testDb.user.findUniqueOrThrow({ where: { id: existing.id }, select })).toEqual(before);
    expect(await testDb.user.count({ where: { email: existing.email } })).toBe(1);
  });

  it('matches the duplicate on the canonical email the schema produces', async () => {
    const existing = await createUser();

    // Registration trims and lowercases the address before comparing, so a shouted copy with
    // padding around it names the same account rather than slipping past the pre-check.
    const result = await registerAction(submission({ email: `  ${existing.email.toUpperCase()}  ` }));

    expect(result).toEqual({
      ok: false,
      fieldErrors: { email: ['An account with this email already exists.'] },
    });
    expect(await testDb.user.count({ where: { email: existing.email } })).toBe(1);
  });

  it('maps a duplicate that lands after the pre-check to the same field error through the unique index', async () => {
    const existing = await createUser();

    // The pre-check is made to answer "not registered" once, so the action proceeds to hash and
    // insert while the row already exists: PostgreSQL's unique index on `User.email` is then the
    // only thing that can refuse it, and the action turns the P2002 it raises into the same
    // field error the pre-check returns.
    //
    // Prisma hands out its model delegate through a proxy that reports no value for the method,
    // so the spy is undone by putting the captured function back rather than by `mockRestore`,
    // which would leave the delegate's `findUnique` undefined for every later case.
    const delegate = testDb.user as unknown as { findUnique: typeof testDb.user.findUnique };
    const originalFindUnique = delegate.findUnique;
    vi.spyOn(delegate, 'findUnique').mockResolvedValueOnce(null);
    try {
      const result = await registerAction(submission({ email: existing.email }));

      expect(result).toEqual({
        ok: false,
        fieldErrors: { email: ['An account with this email already exists.'] },
      });
    } finally {
      delegate.findUnique = originalFindUnique;
    }
    expect(await testDb.user.count({ where: { email: existing.email } })).toBe(1);
  });

  it('creates a BUYER whose stored digest verifies against the submitted password and returns only the sign-in path', async () => {
    const token = randomUUID();
    const canonicalEmail = `maker-${token}@example.com`;
    const submitted = submission({
      email: `  Maker-${token}@Example.COM  `,
      name: '  Ada Maker  ',
      password: PASSWORD,
    });

    const result = await registerAction(submitted);

    // The success value is the literal sign-in path and nothing about the new account: no id,
    // no digest, no echo of the submitted credentials.
    expect(result).toEqual({ ok: true, redirectTo: '/login' });
    expect(Object.keys(result).sort()).toEqual(['ok', 'redirectTo']);
    expect(JSON.stringify(result)).not.toContain(PASSWORD);

    const created = await testDb.user.findUnique({
      where: { email: canonicalEmail },
      select: { email: true, name: true, role: true, suspendedAt: true, passwordHash: true },
    });
    if (created === null) {
      throw new Error('expected registration to create the account');
    }

    // The row holds the canonical form the schema produced, never the raw submitted strings.
    expect(created.email).toBe(canonicalEmail);
    expect(created.name).toBe('Ada Maker');
    expect(created.role).toBe('BUYER');
    expect(created.suspendedAt).toBeNull();
    // A cost-10 bcrypt digest of the submitted password: not the plaintext, and verified by
    // hashing the password again rather than by comparing strings.
    expect(created.passwordHash).not.toBe(PASSWORD);
    expect(created.passwordHash).toMatch(/^\$2[aby]\$10\$/);
    await expect(bcrypt.compare(PASSWORD, created.passwordHash)).resolves.toBe(true);
    await expect(bcrypt.compare(`${PASSWORD}x`, created.passwordHash)).resolves.toBe(false);
  });

  it('propagates a storage failure that is not a duplicate address rather than reporting one', async () => {
    // A NUL byte satisfies the zod length rules and PostgreSQL refuses it in a text column
    // (SQLSTATE 22021), giving the insert a failure that is not the duplicate-key P2002 the
    // action translates. Only a duplicate is a user-facing message; anything else must reach
    // the caller so the route error boundary logs it.
    const submitted = submission({ name: `Maker ${randomUUID()}\u0000` });

    const thrown: unknown = await registerAction(submitted).then(
      () => null,
      (reason: unknown) => reason,
    );

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as { code?: unknown }).code).not.toBe('P2002');
    expect(await accountExists(submitted.email)).toBe(false);
  });
});
