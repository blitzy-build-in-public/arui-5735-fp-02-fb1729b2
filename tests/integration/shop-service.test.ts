// Integration suite for the shop domain write side (src/server/shops/service.ts): createShop,
// updateShopSettings, upsertShippingRate and archiveShippingRate.
//
// Every refusal and every accepted write here is decided by a predicate inside a Prisma
// statement — `ownerId` in the settings update's `where`, `id` beside `shopId` on a rate, the
// `ACTIVE` status of a product linked to a rate — so the assertions run against the real
// PostgreSQL: a foreign rate id and an unknown one match no row, the unique indexes on
// `Shop.slug` and `Shop.ownerId` are the backstop whose losing side a concurrent submission
// maps to the same refusal, and an archive clears `isActive` without deleting the row. Each
// case builds its own rows through the factories in tests/support, so nothing is truncated and
// no case reads data a sibling suite created.

import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

import { randomUUID } from 'node:crypto';

import type { User } from '@prisma/client';

import { MAX_SHIPPING_RATES_PER_SHOP } from '@/lib/constants';
import type {
  CreateShopInput,
  ShippingRateInput,
  UpdateShopSettingsInput,
} from '@/lib/validations/shop';
import type { AuthUser } from '@/server/auth/guards';
import {
  archiveShippingRate,
  createShop,
  updateShopSettings,
  upsertShippingRate,
} from '@/server/shops/service';

import { testDb } from '../support/db';
import {
  createProduct,
  createProductShippingRate,
  createShippingRate,
  createShop as createShopRow,
  createUser,
} from '../support/factories';

// The sentences the module renders verbatim in a form field error or an Alert.
const ALREADY_HAS_SHOP_MESSAGE = 'You already have a shop.';
const SLUG_TAKEN_MESSAGE = 'That shop address is already taken.';
const SHOP_NOT_FOUND_MESSAGE = 'Shop not found.';
const SHIPPING_RATE_NOT_FOUND_MESSAGE = 'Shipping option not found.';
const SHIPPING_RATE_IN_USE_MESSAGE =
  'This shipping option is still offered by a published product. Remove it from that product or archive the product first.';
// Composed from the ceiling constant, as the module's own sentence is.
const SHIPPING_RATE_LIMIT_MESSAGE = `A shop can list at most ${MAX_SHIPPING_RATES_PER_SHOP} shipping options.`;

/** A token unique to this process and call, usable inside any unique column. */
const uniqueToken = (prefix: string): string => `${prefix}-${randomUUID()}`;

/** The four `AuthUser` fields a guard hands the service; the row behind them is the caller. */
function authUserOf(user: User): AuthUser {
  return { id: user.id, email: user.email, name: user.name, role: user.role };
}

/**
 * A Cloudinary asset in the shape `uploadedAssetSchema` produces. `width`, `height`, `bytes`
 * and `format` ride along as the upload cap metadata does in production and have no column on
 * `Shop`, so a persisted identifier proves the service wrote the allowlist rather than the
 * whole object.
 */
function uploadedAsset(publicId: string): NonNullable<CreateShopInput['banner']> {
  return {
    publicId,
    url: `https://res.cloudinary.com/placeholder-cloud/image/upload/v1/${publicId}.jpg`,
    width: 1200,
    height: 800,
    bytes: 245_000,
    format: 'jpg',
  };
}

/** Validated onboarding input, with a fresh slug so no case collides with a sibling's row. */
function newShopInput(overrides: Partial<CreateShopInput> = {}): CreateShopInput {
  const token = randomUUID();
  return {
    name: `Handmade Atelier ${token.slice(0, 8)}`,
    slug: `atelier-${token}`,
    locationCity: 'Asheville',
    locationRegion: 'NC',
    locationCountry: 'US',
    ...overrides,
  };
}

/** Validated settings input; the service rewrites every field it carries. */
function settingsInput(overrides: Partial<UpdateShopSettingsInput> = {}): UpdateShopSettingsInput {
  const token = randomUUID();
  return {
    name: `Settings Atelier ${token.slice(0, 8)}`,
    slug: `settings-${token}`,
    locationCity: 'Bend',
    locationRegion: 'OR',
    locationCountry: 'US',
    ...overrides,
  };
}

/** Validated shipping-rate input; without an `id` the service creates, with one it updates. */
function rateInput(overrides: Partial<ShippingRateInput> = {}): ShippingRateInput {
  return {
    name: 'Express Courier',
    speed: 'EXPRESS',
    priceCents: 1250,
    minDays: 2,
    maxDays: 4,
    ...overrides,
  };
}

/** Returns the array entry at `index`, failing with a clear message when it is missing. */
function itemAt<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`expected an entry at index ${index} of ${items.length}`);
  }
  return item;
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

afterAll(async () => {
  await testDb.$disconnect();
});

describe('createShop', () => {
  it('writes the shop with its branding identifiers and promotes a buyer to seller', async () => {
    const owner = await createUser({ role: 'BUYER' });
    const input = newShopInput({
      name: 'Asheville Stoneware',
      about: 'Wood-fired ceramics made in small batches.',
      banner: uploadedAsset(uniqueToken('shops/banner')),
      logo: uploadedAsset(uniqueToken('shops/logo')),
    });

    const result = await createShop(input, authUserOf(owner));

    expect(result).toEqual({ ok: true });
    const shop = await testDb.shop.findUniqueOrThrow({ where: { ownerId: owner.id } });
    expect(shop).toMatchObject({
      ownerId: owner.id,
      name: 'Asheville Stoneware',
      slug: input.slug,
      about: 'Wood-fired ceramics made in small batches.',
      locationCity: 'Asheville',
      locationRegion: 'NC',
      locationCountry: 'US',
      bannerPublicId: input.banner?.publicId,
      bannerUrl: input.banner?.url,
      logoPublicId: input.logo?.publicId,
      logoUrl: input.logo?.url,
    });
    // The Connect columns stay at their schema defaults: a new shop cannot take payment until
    // Stripe onboarding writes them.
    expect(shop.stripeAccountId).toBeNull();
    expect(shop.stripeChargesEnabled).toBe(false);
    expect(shop.stripePayoutsEnabled).toBe(false);

    const promoted = await testDb.user.findUniqueOrThrow({ where: { id: owner.id } });
    expect(promoted.role).toBe('SELLER');
  });

  it('leaves an administrator an administrator and stores absent about and branding as null', async () => {
    const owner = await createUser({ role: 'ADMIN' });
    const input = newShopInput();

    const result = await createShop(input, authUserOf(owner));

    expect(result).toEqual({ ok: true });
    const shop = await testDb.shop.findUniqueOrThrow({ where: { ownerId: owner.id } });
    expect(shop).toMatchObject({
      name: input.name,
      slug: input.slug,
      about: null,
      bannerPublicId: null,
      bannerUrl: null,
      logoPublicId: null,
      logoUrl: null,
    });
    const persisted = await testDb.user.findUniqueOrThrow({ where: { id: owner.id } });
    expect(persisted.role).toBe('ADMIN');
  });

  it('refuses a second shop for the same owner and writes nothing', async () => {
    const owner = await createUser({ role: 'SELLER' });
    const existing = await createShopRow({ ownerId: owner.id });
    const input = newShopInput();

    const result = await createShop(input, authUserOf(owner));

    expect(result).toEqual({ ok: false, message: ALREADY_HAS_SHOP_MESSAGE });
    expect(await testDb.shop.count({ where: { ownerId: owner.id } })).toBe(1);
    expect(await testDb.shop.findUnique({ where: { slug: input.slug } })).toBeNull();
    const unchanged = await testDb.shop.findUniqueOrThrow({ where: { id: existing.id } });
    expect(unchanged).toEqual(existing);
  });

  it('refuses a taken slug as a field error and leaves the caller a buyer', async () => {
    const holder = await createShopRow();
    const caller = await createUser({ role: 'BUYER' });

    const result = await createShop(newShopInput({ slug: holder.slug }), authUserOf(caller));

    expect(result).toEqual({ ok: false, fieldErrors: { slug: [SLUG_TAKEN_MESSAGE] } });
    expect(await testDb.shop.findUnique({ where: { ownerId: caller.id } })).toBeNull();
    const persisted = await testDb.user.findUniqueOrThrow({ where: { id: caller.id } });
    expect(persisted.role).toBe('BUYER');
  });

  it('maps the losing side of a concurrent slug race to the slug field error and keeps its buyer a buyer', async () => {
    const first = await createUser({ role: 'BUYER' });
    const second = await createUser({ role: 'BUYER' });
    const input = newShopInput();

    const results = await Promise.all([
      createShop(input, authUserOf(first)),
      createShop(input, authUserOf(second)),
    ]);

    expect(results.filter((result) => result.ok)).toEqual([{ ok: true }]);
    expect(results.filter((result) => !result.ok)).toEqual([
      { ok: false, fieldErrors: { slug: [SLUG_TAKEN_MESSAGE] } },
    ]);
    expect(await testDb.shop.count({ where: { slug: input.slug } })).toBe(1);
    // The losing submission's transaction rolled the role promotion back with the insert.
    const roles = await testDb.user.findMany({
      where: { id: { in: [first.id, second.id] } },
      select: { role: true },
    });
    expect(roles.map((row) => row.role).sort()).toEqual(['BUYER', 'SELLER']);
  });

  it('maps the losing side of a concurrent submission by one owner to the already-has-a-shop refusal', async () => {
    const owner = await createUser({ role: 'BUYER' });

    const results = await Promise.all([
      createShop(newShopInput(), authUserOf(owner)),
      createShop(newShopInput(), authUserOf(owner)),
    ]);

    expect(results.filter((result) => result.ok)).toEqual([{ ok: true }]);
    expect(results.filter((result) => !result.ok)).toEqual([
      { ok: false, message: ALREADY_HAS_SHOP_MESSAGE },
    ]);
    expect(await testDb.shop.count({ where: { ownerId: owner.id } })).toBe(1);
    const persisted = await testDb.user.findUniqueOrThrow({ where: { id: owner.id } });
    expect(persisted.role).toBe('SELLER');
  });

  it('propagates an unexpected transaction failure instead of reporting a shop refusal', async () => {
    const owner = await createUser({ role: 'BUYER' });
    const failure = new Error('deadlock detected');
    const { stub, restore } = failNextCall(testDb, '$transaction', failure);
    let thrown: unknown;
    try {
      thrown = await createShop(newShopInput(), authUserOf(owner)).then(
        () => null,
        (reason: unknown) => reason,
      );
    } finally {
      restore();
    }

    expect(stub).toHaveBeenCalledTimes(1);
    expect(thrown).toBe(failure);
    expect(await testDb.shop.count({ where: { ownerId: owner.id } })).toBe(0);
    const persisted = await testDb.user.findUniqueOrThrow({ where: { id: owner.id } });
    expect(persisted.role).toBe('BUYER');
  });
});

describe('updateShopSettings', () => {
  it('saves identity, location and branding of the caller’s shop', async () => {
    const owner = await createUser({ role: 'SELLER' });
    const shop = await createShopRow({ ownerId: owner.id });
    const banner = uploadedAsset(uniqueToken('shops/banner'));
    const logo = uploadedAsset(uniqueToken('shops/logo'));
    const input = settingsInput({ about: 'Stoneware, porcelain and glaze tests.', banner, logo });

    const result = await updateShopSettings(input, authUserOf(owner));

    expect(result).toEqual({ ok: true });
    const saved = await testDb.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(saved).toMatchObject({
      name: input.name,
      slug: input.slug,
      about: 'Stoneware, porcelain and glaze tests.',
      locationCity: 'Bend',
      locationRegion: 'OR',
      locationCountry: 'US',
      bannerPublicId: banner.publicId,
      bannerUrl: banner.url,
      logoPublicId: logo.publicId,
      logoUrl: logo.url,
    });
  });

  it('clears about, banner and logo to null when the input omits them', async () => {
    const owner = await createUser({ role: 'SELLER' });
    const shop = await createShopRow({
      ownerId: owner.id,
      about: 'An about section the seller is removing.',
      bannerPublicId: uniqueToken('shops/old-banner'),
      bannerUrl: 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/old-banner.jpg',
      logoPublicId: uniqueToken('shops/old-logo'),
      logoUrl: 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/old-logo.jpg',
    });
    const input = settingsInput();

    const result = await updateShopSettings(input, authUserOf(owner));

    expect(result).toEqual({ ok: true });
    const saved = await testDb.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(saved).toMatchObject({
      name: input.name,
      slug: input.slug,
      about: null,
      bannerPublicId: null,
      bannerUrl: null,
      logoPublicId: null,
      logoUrl: null,
    });
  });

  it('refuses a slug another owner holds as a field error and leaves the shop untouched', async () => {
    const holder = await createShopRow();
    const owner = await createUser({ role: 'SELLER' });
    const shop = await createShopRow({ ownerId: owner.id });

    const result = await updateShopSettings(
      settingsInput({ slug: holder.slug }),
      authUserOf(owner),
    );

    expect(result).toEqual({ ok: false, fieldErrors: { slug: [SLUG_TAKEN_MESSAGE] } });
    const unchanged = await testDb.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(unchanged).toEqual(shop);
  });

  it('allows the shop to save its own unchanged slug', async () => {
    const owner = await createUser({ role: 'SELLER' });
    const shop = await createShopRow({ ownerId: owner.id });

    const result = await updateShopSettings(
      settingsInput({ slug: shop.slug, name: 'Renamed Atelier' }),
      authUserOf(owner),
    );

    expect(result).toEqual({ ok: true });
    const saved = await testDb.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(saved.slug).toBe(shop.slug);
    expect(saved.name).toBe('Renamed Atelier');
  });

  it('refuses with the shop-not-found sentence when the caller owns no shop', async () => {
    const shopless = await createUser({ role: 'BUYER' });
    const input = settingsInput();

    const result = await updateShopSettings(input, authUserOf(shopless));

    expect(result).toEqual({ ok: false, message: SHOP_NOT_FOUND_MESSAGE });
    expect(await testDb.shop.count({ where: { ownerId: shopless.id } })).toBe(0);
    expect(await testDb.shop.findUnique({ where: { slug: input.slug } })).toBeNull();
  });

  it('maps the losing side of a concurrent slug collision to the slug field error', async () => {
    const ownerA = await createUser({ role: 'SELLER' });
    const ownerB = await createUser({ role: 'SELLER' });
    await createShopRow({ ownerId: ownerA.id });
    await createShopRow({ ownerId: ownerB.id });
    const contested = `contested-${randomUUID()}`;

    const results = await Promise.all([
      updateShopSettings(settingsInput({ slug: contested }), authUserOf(ownerA)),
      updateShopSettings(settingsInput({ slug: contested }), authUserOf(ownerB)),
    ]);

    expect(results.filter((result) => result.ok)).toEqual([{ ok: true }]);
    expect(results.filter((result) => !result.ok)).toEqual([
      { ok: false, fieldErrors: { slug: [SLUG_TAKEN_MESSAGE] } },
    ]);
    expect(await testDb.shop.count({ where: { slug: contested } })).toBe(1);
    // The shop that lost the race still carries its own slug.
    const owned = await testDb.shop.findMany({
      where: { ownerId: { in: [ownerA.id, ownerB.id] } },
      select: { slug: true },
    });
    expect(owned.map((row) => row.slug).filter((slug) => slug !== contested)).toHaveLength(1);
  });

  it('propagates an unexpected update failure instead of reporting a slug collision', async () => {
    const owner = await createUser({ role: 'SELLER' });
    const shop = await createShopRow({ ownerId: owner.id });
    const failure = new Error('deadlock detected');
    const { stub, restore } = failNextCall(testDb.shop, 'updateMany', failure);
    let thrown: unknown;
    try {
      thrown = await updateShopSettings(settingsInput(), authUserOf(owner)).then(
        () => null,
        (reason: unknown) => reason,
      );
    } finally {
      restore();
    }

    expect(stub).toHaveBeenCalledTimes(1);
    expect(thrown).toBe(failure);
    const unchanged = await testDb.shop.findUniqueOrThrow({ where: { id: shop.id } });
    expect(unchanged).toEqual(shop);
  });
});

describe('upsertShippingRate', () => {
  it('creates an active rate owned by the shop when the input carries no id', async () => {
    const shop = await createShopRow();
    const input = rateInput();

    const result = await upsertShippingRate(input, shop.id);

    expect(result).toEqual({ ok: true });
    const rates = await testDb.shippingRate.findMany({ where: { shopId: shop.id } });
    expect(rates).toHaveLength(1);
    expect(itemAt(rates, 0)).toMatchObject({
      shopId: shop.id,
      name: 'Express Courier',
      speed: 'EXPRESS',
      priceCents: 1250,
      minDays: 2,
      maxDays: 4,
      isActive: true,
    });
  });

  it('updates the shop’s own rate in place, leaving its shop and active state alone', async () => {
    const shop = await createShopRow();
    const rate = await createShippingRate({ shopId: shop.id, isActive: true });
    const input = rateInput({
      id: rate.id,
      name: 'Priority Overnight',
      speed: 'PRIORITY',
      priceCents: 3200,
      minDays: 1,
      maxDays: 2,
    });

    const result = await upsertShippingRate(input, shop.id);

    expect(result).toEqual({ ok: true });
    const updated = await testDb.shippingRate.findUniqueOrThrow({ where: { id: rate.id } });
    expect(updated).toMatchObject({
      id: rate.id,
      shopId: shop.id,
      name: 'Priority Overnight',
      speed: 'PRIORITY',
      priceCents: 3200,
      minDays: 1,
      maxDays: 2,
      isActive: true,
    });
    expect(await testDb.shippingRate.count({ where: { shopId: shop.id } })).toBe(1);
  });

  it('leaves an archived rate archived when the seller edits it', async () => {
    const shop = await createShopRow();
    const rate = await createShippingRate({ shopId: shop.id, isActive: false });

    const result = await upsertShippingRate(rateInput({ id: rate.id, name: 'Retired Courier' }), shop.id);

    expect(result).toEqual({ ok: true });
    const updated = await testDb.shippingRate.findUniqueOrThrow({ where: { id: rate.id } });
    expect(updated.name).toBe('Retired Courier');
    expect(updated.isActive).toBe(false);
    expect(updated.shopId).toBe(shop.id);
  });

  it('refuses an id another shop owns and writes nothing', async () => {
    const ownShop = await createShopRow();
    const otherShop = await createShopRow();
    const foreign = await createShippingRate({ shopId: otherShop.id, isActive: true });

    const result = await upsertShippingRate(
      rateInput({ id: foreign.id, name: 'Hijacked Courier', priceCents: 999 }),
      ownShop.id,
    );

    expect(result).toEqual({ ok: false, message: SHIPPING_RATE_NOT_FOUND_MESSAGE });
    const unchanged = await testDb.shippingRate.findUniqueOrThrow({ where: { id: foreign.id } });
    expect(unchanged).toEqual(foreign);
    expect(await testDb.shippingRate.count({ where: { shopId: ownShop.id } })).toBe(0);
  });

  it('refuses an unknown id and creates no rate', async () => {
    const shop = await createShopRow();

    const result = await upsertShippingRate(rateInput({ id: randomUUID() }), shop.id);

    expect(result).toEqual({ ok: false, message: SHIPPING_RATE_NOT_FOUND_MESSAGE });
    expect(await testDb.shippingRate.count({ where: { shopId: shop.id } })).toBe(0);
  });

  it('refuses to create a rate once the shop already holds its maximum', async () => {
    const shop = await createShopRow();
    for (let index = 0; index < MAX_SHIPPING_RATES_PER_SHOP; index += 1) {
      await createShippingRate({ shopId: shop.id, name: `Shipping Option ${index + 1}` });
    }

    const result = await upsertShippingRate(rateInput({ name: 'One Option Too Many' }), shop.id);

    expect(result).toEqual({ ok: false, message: SHIPPING_RATE_LIMIT_MESSAGE });
    expect(await testDb.shippingRate.count({ where: { shopId: shop.id } })).toBe(
      MAX_SHIPPING_RATES_PER_SHOP,
    );
  });
});

describe('archiveShippingRate', () => {
  it('refuses an unknown rate id', async () => {
    const shop = await createShopRow();

    const result = await archiveShippingRate(randomUUID(), shop.id);

    expect(result).toEqual({ ok: false, message: SHIPPING_RATE_NOT_FOUND_MESSAGE });
  });

  it('refuses a rate another shop owns and leaves it active', async () => {
    const otherShop = await createShopRow();
    const callerShop = await createShopRow();
    const foreign = await createShippingRate({ shopId: otherShop.id, isActive: true });

    const result = await archiveShippingRate(foreign.id, callerShop.id);

    expect(result).toEqual({ ok: false, message: SHIPPING_RATE_NOT_FOUND_MESSAGE });
    const unchanged = await testDb.shippingRate.findUniqueOrThrow({ where: { id: foreign.id } });
    expect(unchanged.isActive).toBe(true);
  });

  it('refuses while an active product still offers the rate', async () => {
    const shop = await createShopRow();
    const rate = await createShippingRate({ shopId: shop.id, isActive: true });
    const product = await createProduct({ shopId: shop.id, status: 'ACTIVE' });
    await createProductShippingRate({ productId: product.id, shippingRateId: rate.id });

    const result = await archiveShippingRate(rate.id, shop.id);

    expect(result).toEqual({ ok: false, message: SHIPPING_RATE_IN_USE_MESSAGE });
    const unchanged = await testDb.shippingRate.findUniqueOrThrow({ where: { id: rate.id } });
    expect(unchanged.isActive).toBe(true);
  });

  const nonActiveStatuses = ['DRAFT', 'ARCHIVED'] as const;

  it.each(nonActiveStatuses)(
    'archives the rate when only a %s product offers it',
    async (status) => {
      const shop = await createShopRow();
      const rate = await createShippingRate({ shopId: shop.id, isActive: true });
      const product = await createProduct({ shopId: shop.id, status });
      await createProductShippingRate({ productId: product.id, shippingRateId: rate.id });

      const result = await archiveShippingRate(rate.id, shop.id);

      expect(result).toEqual({ ok: true });
      const archived = await testDb.shippingRate.findUniqueOrThrow({ where: { id: rate.id } });
      expect(archived.isActive).toBe(false);
    },
  );

  it('sets isActive to false on success and keeps the row', async () => {
    const shop = await createShopRow();
    const rate = await createShippingRate({ shopId: shop.id, isActive: true });

    const result = await archiveShippingRate(rate.id, shop.id);

    expect(result).toEqual({ ok: true });
    const archived = await testDb.shippingRate.findUniqueOrThrow({ where: { id: rate.id } });
    expect(archived.isActive).toBe(false);
    expect(archived.name).toBe(rate.name);
    expect(archived.shopId).toBe(shop.id);
    expect(await testDb.shippingRate.count({ where: { shopId: shop.id } })).toBe(1);
  });

  it('returns ok when the rate is already archived', async () => {
    const shop = await createShopRow();
    const rate = await createShippingRate({ shopId: shop.id, isActive: false });

    const result = await archiveShippingRate(rate.id, shop.id);

    expect(result).toEqual({ ok: true });
    const archived = await testDb.shippingRate.findUniqueOrThrow({ where: { id: rate.id } });
    expect(archived.isActive).toBe(false);
  });
});
