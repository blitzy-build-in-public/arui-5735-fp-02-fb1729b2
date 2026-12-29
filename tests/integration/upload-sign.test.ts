// Integration suite for src/server/uploads/sign.ts: the upload-signing entry point the
// `/api/uploads/sign` route handler calls, and the tenant boundary that stands between a
// browser uploader and a Cloudinary signature for a shop's folder.
//
// The module decides two things a mock would only restate: whether the account behind the
// session cookie still exists, is active and owns the named shop — the ownership predicate runs
// inside one `Shop.findFirst` query against the real `Shop.ownerId` column — and that a refusal
// throws rather than redirects, because a Route Handler answers a caller with a status code
// (401 with no active session, 403 for another owner's shop) where `redirect()` would answer
// with a 307 to `/login`. Rows are built per case through the factories in tests/support, so
// nothing is truncated and no case reads data a sibling suite created.
//
// Two things the node environment cannot supply are the session cookie and the router. The
// session comes from a mocked `getServerSession`, which is the exact boundary a signed-in browser
// crosses: each case states the claims the token would carry. `redirect` is left as Next.js's own
// implementation, so a guard that still redirected would throw the real `NEXT_REDIRECT` error and
// the assertion on a missing `digest` would catch it. Cloudinary signing is a pure local function
// over the placeholder environment, so no case reaches the network or touches an asset.

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Lifted above the imports because a `vi.mock` factory runs before this module's body: the guard
// under test would otherwise reach next-auth's real cookie reader, which has no request to read
// in a node process and would answer "no session" for every case.
const { getServerSession } = vi.hoisted(() => ({ getServerSession: vi.fn() }));

vi.mock('next-auth/next', () => ({ getServerSession }));

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

import { randomUUID } from 'node:crypto';

import { ALLOWED_IMAGE_FORMATS } from '@/lib/constants';
import { env } from '@/lib/env';
import { AuthenticationError, OwnershipError } from '@/lib/errors';
import { createUploadSignature } from '@/server/uploads/sign';

import { disconnectTestDb } from '../support/db';
import { createShop, createUser } from '../support/factories';

/**
 * The claims a signed-in cookie carries. The guards read only `user.id`; the email, name and
 * role below are the token's own stale claims, so a case can hand the token a role that
 * disagrees with the row and prove which of the two it believes.
 */
type SessionClaims = {
  user?: { id?: string; email?: string; name?: string; role?: string };
  expires: string;
};

const EXPIRES = '2099-01-01T00:00:00.000Z';

/** A session naming `userId`, carrying whatever role the token was minted with. */
function signedIn(userId: string, roleClaim = 'BUYER'): SessionClaims {
  return {
    user: { id: userId, email: `token_${userId}@example.com`, name: 'Token Claim', role: roleClaim },
    expires: EXPIRES,
  };
}

/** A session object with no user on it: what an expired or malformed cookie resolves to. */
const SESSION_WITHOUT_USER: SessionClaims = { expires: EXPIRES };

/** Calls `createUploadSignature` and returns whatever it threw, or `null` when it resolved. */
async function refusalOf(shopId: string): Promise<unknown> {
  return createUploadSignature(shopId).then(
    () => null,
    (reason: unknown) => reason,
  );
}

/** Asserts `shopId` is refused with an OwnershipError carrying the stable OWNERSHIP_DENIED code. */
async function expectOwnershipDenied(shopId: string): Promise<void> {
  const thrown = await refusalOf(shopId);

  expect(thrown).toBeInstanceOf(OwnershipError);
  expect((thrown as OwnershipError).code).toBe('OWNERSHIP_DENIED');
  expect((thrown as OwnershipError).message).toBe('You do not have access to this shop.');
}

/**
 * Asserts the refusal is an AuthenticationError and not a redirect: a Route Handler turns this
 * throw into a 401, whereas a `NEXT_REDIRECT` error would become a 307 to `/login`.
 */
function expectAuthenticationRequired(thrown: unknown): void {
  expect(thrown).toBeInstanceOf(AuthenticationError);
  expect((thrown as AuthenticationError).code).toBe('AUTHENTICATION_REQUIRED');
  expect((thrown as AuthenticationError).message).toBe('Sign in to continue.');
  expect((thrown as { digest?: unknown }).digest).toBeUndefined();
}

beforeEach(() => {
  // Every case starts signed out and states the session it wants, so a case that ran off the
  // previous case's session would fail rather than pass by accident.
  getServerSession.mockReset();
  getServerSession.mockResolvedValue(null);
});

afterAll(async () => {
  await disconnectTestDb();
});

describe('createUploadSignature', () => {
  it('returns the seven-key signature for the shop the caller owns', async () => {
    const seller = await createUser({ role: 'SELLER' });
    const shop = await createShop({ ownerId: seller.id });
    getServerSession.mockResolvedValue(signedIn(seller.id, 'SELLER'));

    const result = await createUploadSignature(shop.id);

    // Exactly the seven fields the upload form posts and nothing else: an eighth field would be
    // a credential handed to the browser or a parameter the caller could try to send unsigned.
    expect(Object.keys(result).sort()).toEqual([
      'allowedFormats',
      'apiKey',
      'cloudName',
      'folder',
      'publicId',
      'signature',
      'timestamp',
    ]);
    expect(result.folder).toBe(`shops/${shop.id}`);
    // Cloudinary stores the asset at `<folder>/<public_id>`, so the two signed fields compose
    // `shops/<shopId>/<one segment>` — the prefix `destroyShopImage` later requires.
    expect(result.publicId).not.toContain('/');
    expect(`${result.folder}/${result.publicId}`.startsWith(`shops/${shop.id}/`)).toBe(true);
    expect(result.allowedFormats).toBe(ALLOWED_IMAGE_FORMATS.join(','));
    expect(result.signature).not.toBe('');
    expect(Number.isInteger(result.timestamp)).toBe(true);
    expect(result.cloudName).not.toBe('');
    expect(result.apiKey).not.toBe('');
    // The API secret signs the handshake and never leaves the server with it.
    expect(JSON.stringify(result)).not.toContain(env.CLOUDINARY_API_SECRET);
  });

  it('throws OwnershipError when the shop belongs to another seller', async () => {
    const owner = await createUser({ role: 'SELLER' });
    const shop = await createShop({ ownerId: owner.id });
    const stranger = await createUser({ role: 'SELLER' });
    await createShop({ ownerId: stranger.id });
    getServerSession.mockResolvedValue(signedIn(stranger.id, 'SELLER'));

    // Owning a shop of its own grants nothing over this one.
    await expectOwnershipDenied(shop.id);
  });

  it('throws OwnershipError for a signed-in buyer who owns no shop', async () => {
    const owner = await createUser({ role: 'SELLER' });
    const shop = await createShop({ ownerId: owner.id });
    const buyer = await createUser({ role: 'BUYER' });
    // The token claims SELLER while the row is a shopless BUYER: the row and its missing shop
    // decide, so the caller is refused rather than sent to onboarding.
    getServerSession.mockResolvedValue(signedIn(buyer.id, 'SELLER'));

    await expectOwnershipDenied(shop.id);
  });

  it('throws OwnershipError for a shop id that names no row', async () => {
    const seller = await createUser({ role: 'SELLER' });
    await createShop({ ownerId: seller.id });
    getServerSession.mockResolvedValue(signedIn(seller.id, 'SELLER'));

    await expectOwnershipDenied(randomUUID());
  });

  const withoutIdentity: ReadonlyArray<readonly [string, unknown]> = [
    ['no session at all', null],
    ['a session without a user', SESSION_WITHOUT_USER],
  ];

  it.each(withoutIdentity)(
    'throws AuthenticationError for %s rather than redirecting to /login',
    async (_label, session) => {
      const seller = await createUser({ role: 'SELLER' });
      const shop = await createShop({ ownerId: seller.id });
      getServerSession.mockResolvedValue(session);

      expectAuthenticationRequired(await refusalOf(shop.id));
    },
  );

  it('throws AuthenticationError for a suspended shop owner', async () => {
    const suspended = await createUser({
      role: 'SELLER',
      suspendedAt: new Date('2025-02-01T00:00:00.000Z'),
    });
    const shop = await createShop({ ownerId: suspended.id });
    // A still-valid token is not enough: the suspended row is refused before ownership is read.
    getServerSession.mockResolvedValue(signedIn(suspended.id, 'SELLER'));

    expectAuthenticationRequired(await refusalOf(shop.id));
  });

  it('throws AuthenticationError when the session names a user that no longer exists', async () => {
    const shop = await createShop();
    getServerSession.mockResolvedValue(signedIn(randomUUID(), 'SELLER'));

    expectAuthenticationRequired(await refusalOf(shop.id));
  });
});
