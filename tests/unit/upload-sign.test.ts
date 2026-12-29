// Unit suite for src/server/uploads/sign.ts: the entry point the upload-signature route
// handler calls and the only place a storefront upload signature is minted.
//
// A shop id is interpolated into the signed folder `shops/<shopId>`, so the format gate is the
// first tenant boundary the module enforces and it must refuse before any session or database
// read. The session and the `User`/`Shop` rows are doubled here because this suite proves the
// order of the checks and the error each refusal raises; the integration suite proves the same
// ownership predicate against PostgreSQL. Nothing here reaches Cloudinary: signing is a pure
// local function and the spy below asserts it is never entered on a refusal.

import { v2 as cloudinary } from 'cloudinary';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';

// Lifted above the imports because a `vi.mock` factory runs before this module's body: the guard
// under test would otherwise reach next-auth's real cookie reader, which has no request to read in
// a node process, and the real Prisma client, which needs a database this suite does not use.
const { getServerSession, userFindUnique, shopFindFirst } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  userFindUnique: vi.fn(),
  shopFindFirst: vi.fn(),
}));

vi.mock('next-auth/next', () => ({ getServerSession }));

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: userFindUnique },
    shop: { findFirst: shopFindFirst },
  },
}));

import { ALLOWED_IMAGE_FORMATS } from '@/lib/constants';
import { AuthenticationError, OwnershipError, UploadValidationError } from '@/lib/errors';
import { createUploadSignature } from '@/server/uploads/sign';

/** The session expiry claim next-auth always carries; the guards read only `user.id`. */
const EXPIRES = '2099-01-01T00:00:00.000Z';

/** A session naming `userId`, the shape a signed-in cookie resolves to. */
function signedIn(userId: string): { user: { id: string }; expires: string } {
  return { user: { id: userId }, expires: EXPIRES };
}

/** Calls `createUploadSignature` and returns whatever it threw, or `null` when it resolved. */
async function refusalOf(shopId: string): Promise<unknown> {
  return createUploadSignature(shopId).then(
    () => null,
    (reason: unknown) => reason,
  );
}

let signSpy: MockInstance;

beforeEach(() => {
  getServerSession.mockReset();
  userFindUnique.mockReset();
  shopFindFirst.mockReset();
  // Wraps the SDK's own helper without replacing its behaviour: a refusal that reached signing
  // would still mint, and the assertion below observes that it was never called.
  signSpy = vi.spyOn(cloudinary.utils, 'api_sign_request');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createUploadSignature', () => {
  const invalidShopIds: ReadonlyArray<readonly [string, unknown]> = [
    ['an empty string', ''],
    ['a single space', ' '],
    ['whitespace inside the id', 'a b'],
    ['a nested path', 'shops/abc'],
    ['a parent-directory segment', '..'],
    ['a single dot', '.'],
    ['a 65-character id', 'a'.repeat(65)],
    ['a separator', '/'],
    ['a null id', null],
    ['an undefined id', undefined],
  ];

  it.each(invalidShopIds)(
    'refuses %s at the format gate before reading a session or the database',
    async (_label, shopId) => {
      const thrown = await refusalOf(shopId as string);

      expect(thrown).toBeInstanceOf(UploadValidationError);
      expect((thrown as UploadValidationError).code).toBe('UPLOAD_VALIDATION_FAILED');
      expect((thrown as UploadValidationError).message).toBe('Invalid shop for image upload');
      // The refusal precedes every read and the signature is never minted.
      expect(getServerSession).not.toHaveBeenCalled();
      expect(userFindUnique).not.toHaveBeenCalled();
      expect(shopFindFirst).not.toHaveBeenCalled();
      expect(signSpy).not.toHaveBeenCalled();
    },
  );

  it('raises AuthenticationError rather than redirecting when there is no session', async () => {
    getServerSession.mockResolvedValue(null);

    const thrown = await refusalOf('shop_abc-1');

    expect(thrown).toBeInstanceOf(AuthenticationError);
    expect((thrown as AuthenticationError).code).toBe('AUTHENTICATION_REQUIRED');
    expect((thrown as AuthenticationError).message).toBe('Sign in to continue.');
    // A Route Handler answers this throw with a 401; a redirect would carry a NEXT_REDIRECT digest.
    expect((thrown as { digest?: unknown }).digest).toBeUndefined();
    expect(userFindUnique).not.toHaveBeenCalled();
    expect(shopFindFirst).not.toHaveBeenCalled();
    expect(signSpy).not.toHaveBeenCalled();
  });

  it('raises OwnershipError when the caller owns no such shop', async () => {
    getServerSession.mockResolvedValue(signedIn('user-1'));
    userFindUnique.mockResolvedValue({
      id: 'user-1',
      email: 'owner@example.com',
      name: 'Shop Owner',
      role: 'SELLER',
      suspendedAt: null,
    });
    shopFindFirst.mockResolvedValue(null);

    const thrown = await refusalOf('shop_abc-1');

    expect(thrown).toBeInstanceOf(OwnershipError);
    expect((thrown as OwnershipError).code).toBe('OWNERSHIP_DENIED');
    expect((thrown as OwnershipError).message).toBe('You do not have access to this shop.');
    expect(signSpy).not.toHaveBeenCalled();
  });

  it('keeps the owner predicate in the shop query and signs the folder of the shop it matched', async () => {
    getServerSession.mockResolvedValue(signedIn('user-1'));
    userFindUnique.mockResolvedValue({
      id: 'user-1',
      email: 'owner@example.com',
      name: 'Shop Owner',
      role: 'SELLER',
      suspendedAt: null,
    });
    shopFindFirst.mockResolvedValue({ id: 'shop_abc-1' });

    const result = await createUploadSignature('shop_abc-1');

    expect(shopFindFirst).toHaveBeenCalledTimes(1);
    expect(shopFindFirst).toHaveBeenCalledWith({
      where: { id: 'shop_abc-1', ownerId: 'user-1' },
      select: { id: true },
    });
    expect(result.folder).toBe('shops/shop_abc-1');
    // Cloudinary stores the asset at `<folder>/<public_id>`, so `publicId` is one segment and
    // the composed asset path sits inside the matched shop's folder.
    expect(result.publicId).not.toContain('/');
    expect(`${result.folder}/${result.publicId}`.startsWith('shops/shop_abc-1/')).toBe(true);
    expect(result.allowedFormats).toBe(ALLOWED_IMAGE_FORMATS.join(','));
    expect(result.signature).not.toBe('');
    expect(Number.isInteger(result.timestamp)).toBe(true);
    expect(Object.keys(result).sort()).toEqual([
      'allowedFormats',
      'apiKey',
      'cloudName',
      'folder',
      'publicId',
      'signature',
      'timestamp',
    ]);
    expect(signSpy).toHaveBeenCalledTimes(1);
  });
});
