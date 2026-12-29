// Integration suite for the admin user-management module (src/server/admin/users.ts):
// listUsers, setUserSuspended, setUserRole and the two server actions that expose the
// mutations — setUserSuspendedAction and setUserRoleAction.
//
// The list's ordering, its case-insensitive search, its total and its page window are all
// decided by PostgreSQL, so every assertion runs against the real database: the newest-first
// order with its descending-id tiebreak, a search narrowed to rows this suite created under a
// unique token, the 20-row page window and the count read in the same batch transaction. Each
// case builds its own rows through the factories in tests/support, so nothing is truncated and
// no case reads data a sibling suite created.
//
// Two boundaries the node environment cannot supply are handled explicitly: `getServerSession`
// is a mock so each case states the claims a cookie would carry, and `redirect` stays Next.js's
// own implementation so a guard refusal throws the real `NEXT_REDIRECT` error whose digest
// names the route the visitor would be sent to. `console.info` and `console.error` are spied
// on, because the log lines this module writes must carry identifiers, codes and the flag
// only — never an account's address or stored password digest.

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Lifted above the imports because a `vi.mock` factory runs before this module's body: the
// guard behind the two actions would otherwise reach next-auth's real cookie reader, which has
// no request to read in a node process and would answer "no session" for every case.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));

vi.mock('next-auth/next', () => ({ getServerSession }));

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

import { randomUUID } from 'node:crypto';

import type { User } from '@prisma/client';

import { DomainError } from '@/lib/errors';
import {
  listUsers,
  setUserRole,
  setUserRoleAction,
  setUserSuspended,
  setUserSuspendedAction,
} from '@/server/admin/users';

import { testDb } from '../support/db';
import { createUser } from '../support/factories';

const EXPIRES = '2099-01-01T00:00:00.000Z';

/** The six allowlisted columns an admin user row carries; the password digest is not one. */
const ADMIN_USER_KEYS = ['createdAt', 'email', 'id', 'name', 'role', 'suspendedAt'];

/**
 * The claims a signed-in cookie carries. The guards read only `user.id`; the role claim below
 * is the token's own stale claim, so a case can hand the guard a token that disagrees with the
 * row and prove which of the two it believes.
 */
type SessionClaims = {
  user?: { id?: string; email?: string; name?: string; role?: string };
  expires: string;
};

/** A session naming `userId`, carrying whatever role the token was minted with. */
function signedIn(userId: string, roleClaim = 'BUYER'): SessionClaims {
  return {
    user: { id: userId, email: `token_${userId}@example.com`, name: 'Token Claim', role: roleClaim },
    expires: EXPIRES,
  };
}

/** A session object with no user on it: what an expired or malformed cookie resolves to. */
const SESSION_WITHOUT_USER: SessionClaims = { expires: EXPIRES };

/** Makes `user` the signed-in caller with `roleClaim` frozen into its token. */
function signedInAs(user: User, roleClaim = 'BUYER'): User {
  getServerSession.mockResolvedValue(signedIn(user.id, roleClaim));
  return user;
}

/** Creates an administrator and makes it the signed-in caller. */
async function signedInAdmin(): Promise<User> {
  const admin = await createUser({ role: 'ADMIN' });
  return signedInAs(admin, 'ADMIN');
}

/**
 * Asserts that calling `run` throws Next.js's redirect error for `destination`, read from the
 * digest `NEXT_REDIRECT;<type>;<url>;<status>;`.
 */
async function expectRedirectTo(destination: string, run: () => Promise<unknown>): Promise<void> {
  const thrown: unknown = await run().then(
    () => null,
    (reason: unknown) => reason,
  );
  if (thrown === null) {
    throw new Error(`expected a redirect to ${destination}, but the call resolved`);
  }

  const digest = (thrown as { digest?: unknown }).digest;
  const match = typeof digest === 'string' ? /^NEXT_REDIRECT;[^;]+;([^;]+);\d+;$/.exec(digest) : null;
  const redirectDestination = match?.[1];
  if (redirectDestination === undefined) {
    throw new Error(`expected a NEXT_REDIRECT digest, received ${String(digest)}`);
  }

  expect(redirectDestination).toBe(destination);
}

/**
 * Replaces one method of the test client's Prisma objects with a one-shot rejection and returns
 * the restore hook. The client's properties are computed own functions whose descriptors carry
 * no value, so a descriptor-based spy restore would leave `undefined` behind; assigning the
 * captured function back is what keeps the client usable for later cases.
 */
function failNextCall<T extends object, K extends keyof T>(
  target: T,
  key: K,
  failure: Error,
): { stub: ReturnType<typeof vi.fn>; restore: () => void } {
  const original = target[key];
  const stub = vi.fn().mockRejectedValueOnce(failure);
  target[key] = stub as unknown as T[K];
  return {
    stub,
    restore: () => {
      target[key] = original;
    },
  };
}

beforeEach(() => {
  // Every case starts signed out and states the session it wants, so a guard that ran off the
  // previous case's session would fail rather than pass by accident.
  getServerSession.mockReset();
  getServerSession.mockResolvedValue(null);
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await testDb.$disconnect();
});

describe('listUsers', () => {
  it('lists a search’s matches newest first, breaks a shared creation instant by descending id, and omits the digest', async () => {
    const token = `listing-${randomUUID()}`;
    const sharedInstant = new Date('2024-03-01T12:00:00.000Z');
    const oldest = await createUser({
      name: `Maker ${token} oldest`,
      createdAt: new Date('2024-02-01T00:00:00.000Z'),
    });
    const tied = await Promise.all([
      createUser({ name: `Maker ${token} tied`, createdAt: sharedInstant }),
      createUser({ name: `Maker ${token} tied`, createdAt: sharedInstant }),
    ]);
    const newest = await createUser({
      name: `Maker ${token} newest`,
      createdAt: new Date('2024-04-01T00:00:00.000Z'),
    });

    const result = await listUsers({ search: token });

    expect(result.total).toBe(4);
    expect(result.page).toBe(1);
    expect(result.pageCount).toBe(1);
    const tiedIdsNewestFirst = tied.map((user) => user.id).sort().reverse();
    expect(result.items.map((item) => item.id)).toEqual([
      newest.id,
      ...tiedIdsNewestFirst,
      oldest.id,
    ]);
    for (const item of result.items) {
      expect(Object.keys(item).sort()).toEqual(ADMIN_USER_KEYS);
    }
    expect(JSON.stringify(result)).not.toContain(oldest.passwordHash);
  });

  it('matches the term case-insensitively against the email and against the name', async () => {
    const emailToken = `EmailCase${randomUUID().replace(/-/g, '')}`;
    const nameToken = `namecase${randomUUID().replace(/-/g, '')}`;
    const emailMatch = await createUser({ email: `${emailToken}@example.com` });
    const nameMatch = await createUser({ name: `Maker ${nameToken}` });

    const byEmail = await listUsers({ search: emailToken.toLowerCase() });
    expect(byEmail.total).toBe(1);
    expect(byEmail.items.map((item) => item.id)).toEqual([emailMatch.id]);

    const byName = await listUsers({ search: nameToken.toUpperCase() });
    expect(byName.total).toBe(1);
    expect(byName.items.map((item) => item.id)).toEqual([nameMatch.id]);
  });

  it('is backed by the pg_trgm GIN indexes on User.email and User.name', async () => {
    const indexes = await testDb.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef
      FROM pg_indexes
      WHERE schemaname = current_schema() AND tablename = 'User'
    `;
    const definitions = Object.fromEntries(
      indexes.map((index) => [index.indexname, index.indexdef]),
    );

    // The search above compiles to an ILIKE with a leading wildcard, which no btree can serve;
    // without these two indexes every search and its count scans the whole table. The
    // definitions are pinned rather than merely counted, so a btree on the same column fails.
    expect(definitions).toMatchObject({
      User_email_idx: expect.stringMatching(/USING gin \(email gin_trgm_ops\)/i),
      User_name_idx: expect.stringMatching(/USING gin \(name gin_trgm_ops\)/i),
    });
  });

  it('narrows nothing when the search is absent or blank', async () => {
    const before = await testDb.user.count();
    const added = await createUser();

    const absent = await listUsers({});
    expect(absent.total).toBe(before + 1);
    expect(absent.page).toBe(1);
    expect(absent.pageCount).toBe(Math.ceil((before + 1) / 20));
    expect(absent.items).toHaveLength(Math.min(20, before + 1));
    // The account just created is the newest row, so the unfiltered first page leads with it.
    expect(absent.items.map((item) => item.id)[0]).toBe(added.id);

    const blank = await listUsers({ search: '   ' });
    expect(blank).toEqual(absent);
  });

  it('pages 20 rows at a time with no row repeated or skipped across the pages', async () => {
    const token = `paged-${randomUUID()}`;
    const base = new Date('2024-05-01T00:00:00.000Z').getTime();
    const created: User[] = [];
    for (let index = 0; index < 25; index += 1) {
      created.push(
        await createUser({
          name: `Maker ${token} ${index}`,
          createdAt: new Date(base + index * 1000),
        }),
      );
    }

    const first = await listUsers({ search: token, page: 1 });
    const second = await listUsers({ search: token, page: 2 });

    expect(first.total).toBe(25);
    expect(first.pageCount).toBe(2);
    expect(first.items).toHaveLength(20);
    expect(second.items).toHaveLength(5);
    const newestFirst = created.map((user) => user.id).reverse();
    expect(first.items.map((item) => item.id)).toEqual(newestFirst.slice(0, 20));
    expect(second.items.map((item) => item.id)).toEqual(newestFirst.slice(20));
  });

  const unusablePages: ReadonlyArray<readonly [string, number | undefined]> = [
    ['zero', 0],
    ['negative', -3],
    ['a fraction below one', 0.5],
    ['a fraction that truncates to one', 1.9],
    ['NaN', Number.NaN],
    ['undefined', undefined],
  ];

  it.each(unusablePages)('normalises a %s page to the first page', async (_label, page) => {
    const token = `normalise-${randomUUID()}`;
    const older = await createUser({
      name: `Maker ${token} older`,
      createdAt: new Date('2024-06-01T00:00:00.000Z'),
    });
    const newer = await createUser({
      name: `Maker ${token} newer`,
      createdAt: new Date('2024-06-02T00:00:00.000Z'),
    });

    const result = await listUsers({ search: token, page });

    expect(result.page).toBe(1);
    expect(result.total).toBe(2);
    expect(result.items.map((item) => item.id)).toEqual([newer.id, older.id]);
  });

  it('reports one page and no items for a search that matches nothing', async () => {
    const result = await listUsers({ search: `nobody-${randomUUID()}` });

    expect(result).toEqual({ items: [], total: 0, page: 1, pageCount: 1 });
  });

  it('returns no items for a page past the last while still describing the whole match', async () => {
    const token = `past-end-${randomUUID()}`;
    for (let index = 0; index < 3; index += 1) {
      await createUser({ name: `Maker ${token} ${index}` });
    }

    const result = await listUsers({ search: token, page: 4 });

    expect(result).toEqual({ items: [], total: 3, page: 4, pageCount: 1 });
  });
});

describe('setUserSuspended', () => {
  it('stamps suspendedAt, returns the allowlisted row and logs identifiers only', async () => {
    const admin = await createUser({ role: 'ADMIN' });
    const target = await createUser({ role: 'SELLER' });
    const before = Date.now();

    const updated = await setUserSuspended(target.id, true, admin.id);

    expect(updated.id).toBe(target.id);
    expect(updated.email).toBe(target.email);
    expect(updated.name).toBe(target.name);
    expect(updated.role).toBe('SELLER');
    expect(updated.suspendedAt).toBeInstanceOf(Date);
    expect(updated.suspendedAt?.getTime()).toBeGreaterThanOrEqual(before);
    expect(Object.keys(updated).sort()).toEqual(ADMIN_USER_KEYS);

    const persisted = await testDb.user.findUniqueOrThrow({ where: { id: target.id } });
    expect(persisted.suspendedAt?.getTime()).toBe(updated.suspendedAt?.getTime());

    expect(console.info).toHaveBeenCalledWith('admin user suspension updated', {
      operation: 'setUserSuspended',
      adminId: admin.id,
      userId: target.id,
      suspended: true,
    });
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain(target.email);
  });

  it('clears suspendedAt to null when the account is reactivated', async () => {
    const admin = await createUser({ role: 'ADMIN' });
    const target = await createUser({
      role: 'BUYER',
      suspendedAt: new Date('2025-01-01T00:00:00.000Z'),
    });

    const updated = await setUserSuspended(target.id, false, admin.id);

    expect(updated.suspendedAt).toBeNull();
    expect(Object.keys(updated).sort()).toEqual(ADMIN_USER_KEYS);
    const persisted = await testDb.user.findUniqueOrThrow({ where: { id: target.id } });
    expect(persisted.suspendedAt).toBeNull();
  });

  it('throws a USER_NOT_FOUND DomainError for an id that names no account', async () => {
    const admin = await createUser({ role: 'ADMIN' });
    const missingId = randomUUID();

    const thrown: unknown = await setUserSuspended(missingId, true, admin.id).then(
      () => null,
      (reason: unknown) => reason,
    );

    expect(thrown).toBeInstanceOf(DomainError);
    expect((thrown as DomainError).code).toBe('USER_NOT_FOUND');
    expect((thrown as DomainError).message).toBe('That account no longer exists.');
    expect(JSON.parse(JSON.stringify(thrown))).toEqual({
      code: 'USER_NOT_FOUND',
      message: 'That account no longer exists.',
    });
    expect(console.info).not.toHaveBeenCalled();
  });
});

describe('setUserRole', () => {
  it.each(['BUYER', 'SELLER', 'ADMIN'] as const)(
    'assigns the %s role to an account holding another one and logs identifiers only',
    async (role) => {
      const admin = await createUser({ role: 'ADMIN' });
      const target = await createUser({ role: role === 'BUYER' ? 'SELLER' : 'BUYER' });

      const updated = await setUserRole(target.id, role, admin.id);

      expect(updated.id).toBe(target.id);
      expect(updated.role).toBe(role);
      expect(Object.keys(updated).sort()).toEqual(ADMIN_USER_KEYS);
      const persisted = await testDb.user.findUniqueOrThrow({ where: { id: target.id } });
      expect(persisted.role).toBe(role);
      expect(console.info).toHaveBeenCalledWith('admin user role updated', {
        operation: 'setUserRole',
        adminId: admin.id,
        userId: target.id,
        role,
      });
      expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain(target.email);
    },
  );

  it('throws a USER_NOT_FOUND DomainError for an id that names no account', async () => {
    const admin = await createUser({ role: 'ADMIN' });
    const missingId = randomUUID();

    const thrown: unknown = await setUserRole(missingId, 'SELLER', admin.id).then(
      () => null,
      (reason: unknown) => reason,
    );

    expect(thrown).toBeInstanceOf(DomainError);
    expect((thrown as DomainError).code).toBe('USER_NOT_FOUND');
    expect((thrown as DomainError).message).toBe('That account no longer exists.');
    expect(console.info).not.toHaveBeenCalled();
  });
});

describe('setUserSuspendedAction', () => {
  // The fourth element is the form-level sentence a refusal must carry: zod reports an unconsumed
  // posted key and a non-object payload at the schema root rather than against a field, so the
  // field map is empty and `message` is the only thing a dialog could render for the refusal.
  const invalidPayloads: ReadonlyArray<
    readonly [string, (userId: string) => unknown, readonly string[], string | undefined]
  > = [
    [
      'a stringified boolean',
      (userId) => ({ userId, suspended: 'false' }),
      ['suspended'],
      undefined,
    ],
    [
      'an unknown posted key',
      (userId) => ({ userId, suspended: true, reason: 'spam' }),
      [],
      'This change was refused because it contained a field that user management does not accept. No change was made.',
    ],
    ['a missing account id', () => ({ suspended: true }), ['userId'], undefined],
    [
      'a non-object payload',
      () => null,
      [],
      'This change was refused because its submission could not be read. No change was made.',
    ],
  ];

  it.each(invalidPayloads)(
    'refuses %s before the guard or any write',
    async (_label, buildInput, expectedFieldKeys, expectedMessage) => {
      const target = await createUser({ role: 'SELLER' });
      await signedInAdmin();

      const result = await setUserSuspendedAction(buildInput(target.id));

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error('expected a field-error refusal');
      }
      expect(Object.keys(result.fieldErrors).sort()).toEqual([...expectedFieldKeys].sort());
      expect(result.message).toBe(expectedMessage);
      // A field-level refusal carries no form-level sentence, so the key is absent entirely.
      expect(Object.keys(result).sort()).toEqual(
        expectedMessage === undefined ? ['fieldErrors', 'ok'] : ['fieldErrors', 'message', 'ok'],
      );
      // Validation precedes the guard, so the session is never consulted and nothing is written.
      expect(getServerSession).not.toHaveBeenCalled();
      const persisted = await testDb.user.findUniqueOrThrow({ where: { id: target.id } });
      expect(persisted.suspendedAt).toBeNull();
      expect(console.info).not.toHaveBeenCalled();
    },
  );

  it('reports a form-level sentence for an unconsumed key without echoing the key or the posted value', async () => {
    const target = await createUser({ role: 'SELLER' });
    await signedInAdmin();

    const result = await setUserSuspendedAction({
      userId: target.id,
      suspended: true,
      reason: 'posted-marker-value',
    });

    if (result.ok || result.message === undefined) {
      throw new Error('expected the strict schema to report a form-level message for the unconsumed key');
    }
    // The wording is spelled out so any drift fails here, and it names neither the key nor the value.
    expect(result).toEqual({
      ok: false,
      fieldErrors: {},
      message:
        'This change was refused because it contained a field that user management does not accept. No change was made.',
    });
    expect(result.message).not.toContain('reason');
    expect(result.message).not.toContain('posted-marker-value');
    expect(getServerSession).not.toHaveBeenCalled();
  });

  it('reports the field error and the form-level sentence when an unconsumed key coincides with an invalid field', async () => {
    await signedInAdmin();

    // The account id is missing and the payload carries a key the schema does not consume: the
    // field map keeps the error the administrator can fix, and the sentence still reports the
    // strict refusal that has no field of its own.
    const result = await setUserSuspendedAction({ suspended: true, reason: 'spam' });

    if (result.ok || result.message === undefined) {
      throw new Error('expected a field error and a form-level message for the strict refusal');
    }
    expect(Object.keys(result.fieldErrors)).toEqual(['userId']);
    expect(result.message).toBe(
      'This change was refused because it contained a field that user management does not accept. No change was made.',
    );
    expect(getServerSession).not.toHaveBeenCalled();
  });

  const anonymousSessions: ReadonlyArray<readonly [string, unknown]> = [
    ['an absent session', null],
    ['a session without a user', SESSION_WITHOUT_USER],
  ];

  it.each(anonymousSessions)(
    'redirects %s to /login without writing',
    async (_label, session) => {
      const target = await createUser({ role: 'SELLER' });
      getServerSession.mockResolvedValue(session);

      await expectRedirectTo('/login', () =>
        setUserSuspendedAction({ userId: target.id, suspended: true }),
      );

      const persisted = await testDb.user.findUniqueOrThrow({ where: { id: target.id } });
      expect(persisted.suspendedAt).toBeNull();
      expect(console.info).not.toHaveBeenCalled();
    },
  );

  it('redirects a signed-in non-administrator to / without writing', async () => {
    const buyer = await createUser({ role: 'BUYER' });
    const target = await createUser({ role: 'SELLER' });
    // The token claims ADMIN while the freshly read row is BUYER: the row decides.
    signedInAs(buyer, 'ADMIN');

    await expectRedirectTo('/', () =>
      setUserSuspendedAction({ userId: target.id, suspended: true }),
    );

    const persisted = await testDb.user.findUniqueOrThrow({ where: { id: target.id } });
    expect(persisted.suspendedAt).toBeNull();
    expect(console.info).not.toHaveBeenCalled();
  });

  it('suspends the named account under an administrator session and returns the updated row', async () => {
    const admin = await signedInAdmin();
    const target = await createUser({ role: 'SELLER' });

    const result = await setUserSuspendedAction({ userId: target.id, suspended: true });

    if (!result.ok) {
      throw new Error(`expected a successful suspension, received ${JSON.stringify(result)}`);
    }
    expect(result.data.id).toBe(target.id);
    expect(result.data.email).toBe(target.email);
    expect(result.data.role).toBe('SELLER');
    expect(result.data.suspendedAt).toBeInstanceOf(Date);
    expect(Object.keys(result.data).sort()).toEqual(ADMIN_USER_KEYS);
    const persisted = await testDb.user.findUniqueOrThrow({ where: { id: target.id } });
    expect(persisted.suspendedAt).not.toBeNull();
    expect(console.info).toHaveBeenCalledWith('admin user suspension updated', {
      operation: 'setUserSuspended',
      adminId: admin.id,
      userId: target.id,
      suspended: true,
    });
  });

  it('returns the domain message when the account no longer exists', async () => {
    await signedInAdmin();

    const result = await setUserSuspendedAction({ userId: randomUUID(), suspended: true });

    expect(result).toEqual({
      ok: false,
      fieldErrors: {},
      message: 'That account no longer exists.',
    });
    expect(console.error).not.toHaveBeenCalled();
  });

  const unexpectedFailures: ReadonlyArray<readonly [string, Error, string | undefined]> = [
    [
      'a coded failure',
      Object.assign(new Error('connection terminated unexpectedly'), { code: 'ECONNRESET' }),
      'ECONNRESET',
    ],
    ['an uncoded failure', new Error('socket closed'), undefined],
    [
      'a failure whose code is not a string',
      Object.assign(new Error('rate limited'), { code: 429 }),
      undefined,
    ],
  ];

  it.each(unexpectedFailures)(
    'rethrows %s after logging identifiers and the code only',
    async (_label, failure, expectedCode) => {
      const admin = await signedInAdmin();
      const target = await createUser({ role: 'SELLER' });
      const { stub, restore } = failNextCall(testDb.user, 'update', failure);
      let thrown: unknown;
      try {
        thrown = await setUserSuspendedAction({
          userId: target.id,
          suspended: true,
        }).then(
          () => null,
          (reason: unknown) => reason,
        );
      } finally {
        restore();
      }

      expect(stub).toHaveBeenCalledTimes(1);
      expect(thrown).toBe(failure);
      expect(console.error).toHaveBeenCalledWith('setUserSuspendedAction failed', {
        operation: 'setUserSuspended',
        adminId: admin.id,
        userId: target.id,
        code: expectedCode,
      });
      const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
      expect(logged).not.toContain(target.email);
      expect(logged).not.toContain(target.passwordHash);
    },
  );
});

describe('setUserRoleAction', () => {
  // As for the suspension action, the fourth element is the form-level sentence a root-level
  // schema refusal must carry beside its empty field map.
  const invalidPayloads: ReadonlyArray<
    readonly [string, (userId: string) => unknown, readonly string[], string | undefined]
  > = [
    ['an unknown role', (userId) => ({ userId, role: 'SUPERUSER' }), ['role'], undefined],
    ['a lower-case role', (userId) => ({ userId, role: 'admin' }), ['role'], undefined],
    [
      'an unknown posted key',
      (userId) => ({ userId, role: 'ADMIN', suspended: true }),
      [],
      'This change was refused because it contained a field that user management does not accept. No change was made.',
    ],
    ['a missing account id', () => ({ role: 'SELLER' }), ['userId'], undefined],
    [
      'a non-object payload',
      () => 'ADMIN',
      [],
      'This change was refused because its submission could not be read. No change was made.',
    ],
  ];

  it.each(invalidPayloads)(
    'refuses %s before the guard or any write',
    async (_label, buildInput, expectedFieldKeys, expectedMessage) => {
      const target = await createUser({ role: 'BUYER' });
      await signedInAdmin();

      const result = await setUserRoleAction(buildInput(target.id));

      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error('expected a field-error refusal');
      }
      expect(Object.keys(result.fieldErrors).sort()).toEqual([...expectedFieldKeys].sort());
      expect(result.message).toBe(expectedMessage);
      expect(Object.keys(result).sort()).toEqual(
        expectedMessage === undefined ? ['fieldErrors', 'ok'] : ['fieldErrors', 'message', 'ok'],
      );
      expect(getServerSession).not.toHaveBeenCalled();
      const persisted = await testDb.user.findUniqueOrThrow({ where: { id: target.id } });
      expect(persisted.role).toBe('BUYER');
      expect(console.info).not.toHaveBeenCalled();
    },
  );

  it('reports a form-level sentence for an unconsumed key without echoing the key or the posted value', async () => {
    const target = await createUser({ role: 'BUYER' });
    await signedInAdmin();

    const result = await setUserRoleAction({
      userId: target.id,
      role: 'ADMIN',
      suspended: 'posted-marker-value',
    });

    if (result.ok || result.message === undefined) {
      throw new Error('expected the strict schema to report a form-level message for the unconsumed key');
    }
    expect(result).toEqual({
      ok: false,
      fieldErrors: {},
      message:
        'This change was refused because it contained a field that user management does not accept. No change was made.',
    });
    expect(result.message).not.toContain('suspended');
    expect(result.message).not.toContain('posted-marker-value');
    expect(getServerSession).not.toHaveBeenCalled();
  });

  it('reports the field error and the form-level sentence when an unconsumed key coincides with an invalid field', async () => {
    await signedInAdmin();

    // No account id, and the payload carries a suspension flag the role schema does not consume.
    const result = await setUserRoleAction({ role: 'ADMIN', suspended: true });

    if (result.ok || result.message === undefined) {
      throw new Error('expected a field error and a form-level message for the strict refusal');
    }
    expect(Object.keys(result.fieldErrors)).toEqual(['userId']);
    expect(result.message).toBe(
      'This change was refused because it contained a field that user management does not accept. No change was made.',
    );
    expect(getServerSession).not.toHaveBeenCalled();
  });

  const anonymousSessions: ReadonlyArray<readonly [string, unknown]> = [
    ['an absent session', null],
    ['a session without a user', SESSION_WITHOUT_USER],
  ];

  it.each(anonymousSessions)(
    'redirects %s to /login without writing',
    async (_label, session) => {
      const target = await createUser({ role: 'BUYER' });
      getServerSession.mockResolvedValue(session);

      await expectRedirectTo('/login', () =>
        setUserRoleAction({ userId: target.id, role: 'ADMIN' }),
      );

      const persisted = await testDb.user.findUniqueOrThrow({ where: { id: target.id } });
      expect(persisted.role).toBe('BUYER');
      expect(console.info).not.toHaveBeenCalled();
    },
  );

  it('redirects a signed-in non-administrator to / without writing', async () => {
    const seller = await createUser({ role: 'SELLER' });
    const target = await createUser({ role: 'BUYER' });
    // The token claims ADMIN while the freshly read row is SELLER: the row decides.
    signedInAs(seller, 'ADMIN');

    await expectRedirectTo('/', () => setUserRoleAction({ userId: target.id, role: 'ADMIN' }));

    const persisted = await testDb.user.findUniqueOrThrow({ where: { id: target.id } });
    expect(persisted.role).toBe('BUYER');
    expect(console.info).not.toHaveBeenCalled();
  });

  it.each(['BUYER', 'SELLER', 'ADMIN'] as const)(
    'assigns the %s role under an administrator session and returns the updated row',
    async (role) => {
      const admin = await signedInAdmin();
      const target = await createUser({ role: role === 'BUYER' ? 'SELLER' : 'BUYER' });

      const result = await setUserRoleAction({ userId: target.id, role });

      if (!result.ok) {
        throw new Error(`expected a successful role change, received ${JSON.stringify(result)}`);
      }
      expect(result.data.id).toBe(target.id);
      expect(result.data.role).toBe(role);
      expect(Object.keys(result.data).sort()).toEqual(ADMIN_USER_KEYS);
      const persisted = await testDb.user.findUniqueOrThrow({ where: { id: target.id } });
      expect(persisted.role).toBe(role);
      expect(console.info).toHaveBeenCalledWith('admin user role updated', {
        operation: 'setUserRole',
        adminId: admin.id,
        userId: target.id,
        role,
      });
    },
  );

  it('returns the domain message when the account no longer exists', async () => {
    await signedInAdmin();

    const result = await setUserRoleAction({ userId: randomUUID(), role: 'SELLER' });

    expect(result).toEqual({
      ok: false,
      fieldErrors: {},
      message: 'That account no longer exists.',
    });
    expect(console.error).not.toHaveBeenCalled();
  });

  const unexpectedFailures: ReadonlyArray<readonly [string, Error, string | undefined]> = [
    [
      'a coded failure',
      Object.assign(new Error('connection terminated unexpectedly'), { code: 'ECONNRESET' }),
      'ECONNRESET',
    ],
    ['an uncoded failure', new Error('socket closed'), undefined],
    [
      'a failure whose code is not a string',
      Object.assign(new Error('rate limited'), { code: 429 }),
      undefined,
    ],
  ];

  it.each(unexpectedFailures)(
    'rethrows %s after logging identifiers and the code only',
    async (_label, failure, expectedCode) => {
      const admin = await signedInAdmin();
      const target = await createUser({ role: 'BUYER' });
      const { stub, restore } = failNextCall(testDb.user, 'update', failure);
      let thrown: unknown;
      try {
        thrown = await setUserRoleAction({
          userId: target.id,
          role: 'ADMIN',
        }).then(
          () => null,
          (reason: unknown) => reason,
        );
      } finally {
        restore();
      }

      expect(stub).toHaveBeenCalledTimes(1);
      expect(thrown).toBe(failure);
      expect(console.error).toHaveBeenCalledWith('setUserRoleAction failed', {
        operation: 'setUserRole',
        adminId: admin.id,
        userId: target.id,
        role: 'ADMIN',
        code: expectedCode,
      });
      const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
      expect(logged).not.toContain(target.email);
      expect(logged).not.toContain(target.passwordHash);
    },
  );
});
