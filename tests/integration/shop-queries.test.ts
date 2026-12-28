// Integration suite for the shop domain read module (src/server/shops/queries.ts).
//
// Every query is a PostgreSQL read scoped in its `where` clause — `slug` for the storefront,
// `ownerId` for the seller's own shop, `shopId` for a shipping rate, `id` for the capability
// flags — so the assertions run against the real database: the ACTIVE-only product filter, the
// `publishedAt` ordering and 24-row cap, the primary-image ordering by position, the count-weighted
// rating summary and the shop-scoped rate listing are behaviours of the queries themselves. Every
// row this suite writes carries its own unique token or slug, keeping the assertions scoped to the
// data it created while sibling suites share the database.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

import { randomUUID } from 'node:crypto';

import type { Category, Prisma, Product, Shop } from '@prisma/client';

import type { PublicShop } from '@/server/shops/queries';
import {
  getShopBySlug,
  getShopCapabilities,
  getShopForOwner,
  getShippingRate,
  listShippingRates,
} from '@/server/shops/queries';

import { testDb } from '../support/db';
import {
  createCategory,
  createProduct,
  createProductImage,
  createProductVariant,
  createShippingRate,
  createShop,
  createUser,
} from '../support/factories';

let category: Category;

/** A token unique to this process and call, usable inside any unique column. */
const uniqueToken = (prefix: string): string => `${prefix}-${randomUUID()}`;

beforeAll(async () => {
  category = await createCategory();
});

afterAll(async () => {
  await testDb.$disconnect();
});

/** Creates a seller with a shop of their own, returning the owner id beside the shop. */
async function createSellerShop(
  overrides: Partial<Prisma.ShopUncheckedCreateInput> = {},
): Promise<{ ownerId: string; shop: Shop }> {
  const owner = await createUser({ role: 'SELLER' });
  const shop = await createShop({ ownerId: owner.id, ...overrides });
  return { ownerId: owner.id, shop };
}

/** Creates a product in `shopId` under this suite's category, with a factory-unique slug. */
async function createShopProduct(
  shopId: string,
  overrides: Partial<Prisma.ProductUncheckedCreateInput> = {},
): Promise<Product> {
  return createProduct({ shopId, categoryId: category.id, ...overrides });
}

/** Reads a slug's storefront, failing with a clear message when the shop was not found. */
async function storefrontFor(slug: string): Promise<PublicShop> {
  const storefront = await getShopBySlug(slug);
  if (storefront === null) {
    throw new Error(`expected a storefront for slug ${slug}`);
  }
  return storefront;
}

/** Returns the array entry at `index`, failing with a clear message when it is missing. */
function itemAt<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`expected an entry at index ${index} of ${items.length}`);
  }
  return item;
}

describe('getShopBySlug', () => {
  it('returns null for a slug that matches no shop', async () => {
    await expect(getShopBySlug(uniqueToken('missing-shop'))).resolves.toBeNull();
  });

  it('returns the shop’s public fields and no Connect identifiers', async () => {
    const bannerUrl = 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/public-banner.jpg';
    const logoUrl = 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/public-logo.jpg';
    const { shop } = await createSellerShop({
      name: 'Public Storefront Atelier',
      about: 'Small-batch ceramics fired by hand.',
      bannerPublicId: uniqueToken('banner'),
      bannerUrl,
      logoPublicId: uniqueToken('logo'),
      logoUrl,
      locationCity: 'Asheville',
      locationRegion: 'NC',
      locationCountry: 'US',
      stripeAccountId: uniqueToken('acct'),
      stripeChargesEnabled: true,
      stripePayoutsEnabled: true,
    });

    const storefront = await getShopBySlug(shop.slug);

    // Whole-object equality proves the public read carries exactly these fields: the asset
    // identifiers, the Connect account and the capability flags are absent by construction.
    expect(storefront).toEqual({
      id: shop.id,
      name: 'Public Storefront Atelier',
      slug: shop.slug,
      about: 'Small-batch ceramics fired by hand.',
      bannerUrl,
      logoUrl,
      locationCity: 'Asheville',
      locationRegion: 'NC',
      locationCountry: 'US',
      createdAt: shop.createdAt,
      averageRating: null,
      ratingCount: 0,
      products: [],
    });
  });

  it('lists only the shop’s active products, newest first, capped at 24', async () => {
    const { shop } = await createSellerShop();
    const otherShop = await createSellerShop();

    const baseAt = new Date('2024-05-01T00:00:00.000Z');
    const minute = 60_000;

    const activeProducts: Product[] = [];
    for (let index = 0; index < 26; index += 1) {
      // Only the oldest and the newest listing carry ratings: both sit at opposite ends of the
      // 26-row set, so the oldest is outside the 24 listed yet inside the summary.
      let averageRating: number | null = null;
      let ratingCount = 0;
      if (index === 0) {
        averageRating = 5;
        ratingCount = 1;
      } else if (index === 25) {
        averageRating = 4;
        ratingCount = 1;
      }
      activeProducts.push(
        await createShopProduct(shop.id, {
          title: `Storefront Product ${index}`,
          status: 'ACTIVE',
          publishedAt: new Date(baseAt.getTime() + index * minute),
          averageRating,
          ratingCount,
        }),
      );
    }

    // Everything below is published later than any active listing, so its absence from the page
    // is caused by status or by shop ownership rather than by the ordering.
    const newestPublishedAt = new Date(baseAt.getTime() + 100 * minute);
    const draft = await createShopProduct(shop.id, {
      title: 'Draft Listing',
      status: 'DRAFT',
      publishedAt: newestPublishedAt,
    });
    const archived = await createShopProduct(shop.id, {
      title: 'Archived Listing',
      status: 'ARCHIVED',
      publishedAt: newestPublishedAt,
    });
    const otherShopProduct = await createShopProduct(otherShop.shop.id, {
      title: 'Other Shop Listing',
      status: 'ACTIVE',
      publishedAt: newestPublishedAt,
    });

    const storefront = await storefrontFor(shop.slug);

    expect(storefront.products).toHaveLength(24);
    const expectedNewestFirst = [...activeProducts].reverse().slice(0, 24);
    expect(storefront.products.map((product) => product.id)).toEqual(
      expectedNewestFirst.map((product) => product.id),
    );
    expect(itemAt(storefront.products, 0).title).toBe('Storefront Product 25');
    expect(itemAt(storefront.products, 23).title).toBe('Storefront Product 2');

    const listedIds = storefront.products.map((product) => product.id);
    expect(listedIds).not.toContain(itemAt(activeProducts, 0).id);
    expect(listedIds).not.toContain(itemAt(activeProducts, 1).id);
    expect(listedIds).not.toContain(draft.id);
    expect(listedIds).not.toContain(archived.id);
    expect(listedIds).not.toContain(otherShopProduct.id);

    // The summary spans every active product, including the two the 24-row page leaves out.
    expect(storefront.averageRating).toBe(4.5);
    expect(storefront.ratingCount).toBe(2);
  });

  it('carries each product’s card fields and its lowest-position photo, or nulls with no photo', async () => {
    const { shop } = await createSellerShop();

    const featured = await createShopProduct(shop.id, {
      title: 'Glazed Stoneware Pitcher',
      status: 'ACTIVE',
      priceCents: 5400,
      currency: 'USD',
      averageRating: 4.5,
      ratingCount: 7,
      publishedAt: new Date('2024-06-02T00:00:00.000Z'),
    });
    // The higher positions are created first so the assertion proves the ordering by position
    // rather than by insertion order.
    await createProductImage({
      productId: featured.id,
      position: 2,
      altText: 'Back view',
      url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/pitcher-back.jpg',
    });
    await createProductImage({
      productId: featured.id,
      position: 1,
      altText: 'Side view',
      url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/pitcher-side.jpg',
    });
    const primaryUrl =
      'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/pitcher-front.jpg';
    await createProductImage({
      productId: featured.id,
      position: 0,
      altText: 'Front view',
      url: primaryUrl,
    });

    const unlabelledPhoto = await createShopProduct(shop.id, {
      title: 'Wooden Spoon Set',
      status: 'ACTIVE',
      priceCents: 2600,
      currency: 'USD',
      averageRating: 3,
      ratingCount: 2,
      publishedAt: new Date('2024-06-01T00:00:00.000Z'),
    });
    const unlabelledUrl =
      'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/spoons.jpg';
    await createProductImage({
      productId: unlabelledPhoto.id,
      position: 0,
      altText: null,
      url: unlabelledUrl,
    });

    const photoLess = await createShopProduct(shop.id, {
      title: 'Unphotographed Woven Basket',
      status: 'ACTIVE',
      priceCents: 990,
      currency: 'USD',
      averageRating: null,
      ratingCount: 0,
      publishedAt: new Date('2024-05-31T00:00:00.000Z'),
    });

    const storefront = await storefrontFor(shop.slug);

    // The factory creates products without variants, so each row's stock badge reads sold out.
    expect(storefront.products).toEqual([
      {
        id: featured.id,
        slug: featured.slug,
        title: 'Glazed Stoneware Pitcher',
        priceCents: 5400,
        currency: 'USD',
        averageRating: 4.5,
        ratingCount: 7,
        publishedAt: new Date('2024-06-02T00:00:00.000Z'),
        imageUrl: primaryUrl,
        imageAlt: 'Front view',
        inStock: false,
      },
      {
        id: unlabelledPhoto.id,
        slug: unlabelledPhoto.slug,
        title: 'Wooden Spoon Set',
        priceCents: 2600,
        currency: 'USD',
        averageRating: 3,
        ratingCount: 2,
        publishedAt: new Date('2024-06-01T00:00:00.000Z'),
        imageUrl: unlabelledUrl,
        imageAlt: null,
        inStock: false,
      },
      {
        id: photoLess.id,
        slug: photoLess.slug,
        title: 'Unphotographed Woven Basket',
        priceCents: 990,
        currency: 'USD',
        averageRating: null,
        ratingCount: 0,
        publishedAt: new Date('2024-05-31T00:00:00.000Z'),
        imageUrl: null,
        imageAlt: null,
        inStock: false,
      },
    ]);
  });

  it('reports a product in stock only while one of its variants holds stock', async () => {
    const { shop } = await createSellerShop();

    const sellable = await createShopProduct(shop.id, {
      title: 'Sellable Stoneware Mug',
      status: 'ACTIVE',
      publishedAt: new Date('2024-06-03T00:00:00.000Z'),
    });
    await createProductVariant({
      productId: sellable.id,
      options: { size: 'Small', color: 'Clay' },
      stock: 3,
    });

    const soldOut = await createShopProduct(shop.id, {
      title: 'Sold-out Linen Apron',
      status: 'ACTIVE',
      publishedAt: new Date('2024-06-04T00:00:00.000Z'),
    });
    await createProductVariant({
      productId: soldOut.id,
      options: { size: 'Small', color: 'Clay' },
      stock: 0,
    });
    await createProductVariant({
      productId: soldOut.id,
      options: { size: 'Large', color: 'Clay' },
      stock: 0,
    });

    const storefront = await storefrontFor(shop.slug);

    // Inventory lives per variant: one variant with stock is enough to keep the card purchasable,
    // and a product whose every variant sits at zero reads sold out.
    expect(storefront.products.map((product) => [product.title, product.inStock])).toEqual([
      ['Sold-out Linen Apron', false],
      ['Sellable Stoneware Mug', true],
    ]);
  });

  it('rounds the count-weighted rating summary to two decimals', async () => {
    const { shop } = await createSellerShop();
    await createShopProduct(shop.id, {
      status: 'ACTIVE',
      averageRating: 5,
      ratingCount: 2,
      publishedAt: new Date('2024-07-01T00:00:00.000Z'),
    });
    await createShopProduct(shop.id, {
      status: 'ACTIVE',
      averageRating: 4,
      ratingCount: 1,
      publishedAt: new Date('2024-07-02T00:00:00.000Z'),
    });

    const storefront = await storefrontFor(shop.slug);

    // (5 * 2 + 4 * 1) / 3 = 4.6666..., which rounds half-up to 4.67.
    expect(storefront.averageRating).toBe(4.67);
    expect(storefront.ratingCount).toBe(3);
  });

  it('weights an unrated product at zero and excludes non-active and other-shop ratings', async () => {
    const { shop } = await createSellerShop();
    const otherShop = await createSellerShop();
    const publishedAt = new Date('2024-08-01T00:00:00.000Z');

    await createShopProduct(shop.id, {
      status: 'ACTIVE',
      averageRating: 4,
      ratingCount: 2,
      publishedAt,
    });
    await createShopProduct(shop.id, {
      status: 'ACTIVE',
      averageRating: null,
      ratingCount: 3,
      publishedAt,
    });
    await createShopProduct(shop.id, {
      status: 'DRAFT',
      averageRating: 1,
      ratingCount: 10,
      publishedAt: null,
    });
    await createShopProduct(shop.id, {
      status: 'ARCHIVED',
      averageRating: 2,
      ratingCount: 10,
      publishedAt,
    });
    await createShopProduct(otherShop.shop.id, {
      status: 'ACTIVE',
      averageRating: 1,
      ratingCount: 100,
      publishedAt,
    });

    const storefront = await storefrontFor(shop.slug);

    // (4 * 2 + 0 * 3) / (2 + 3) = 1.6: the unrated product adds rating count but no weight, and
    // the draft, archived and other-shop ratings never enter the sum.
    expect(storefront.averageRating).toBe(1.6);
    expect(storefront.ratingCount).toBe(5);
  });

  it('reports no rating summary while no active product has been reviewed', async () => {
    const { shop } = await createSellerShop();
    await createShopProduct(shop.id, {
      status: 'ACTIVE',
      averageRating: null,
      ratingCount: 0,
      publishedAt: new Date('2024-09-01T00:00:00.000Z'),
    });
    await createShopProduct(shop.id, {
      status: 'ACTIVE',
      averageRating: null,
      ratingCount: 0,
      publishedAt: new Date('2024-09-02T00:00:00.000Z'),
    });

    const storefront = await storefrontFor(shop.slug);

    expect(storefront.averageRating).toBeNull();
    expect(storefront.ratingCount).toBe(0);
    expect(storefront.products.map((product) => product.averageRating)).toEqual([null, null]);
  });
});

describe('getShopForOwner', () => {
  it('returns the owner’s shop with its private asset ids and Connect state', async () => {
    const owner = await createUser({ role: 'SELLER' });
    const bannerPublicId = uniqueToken('sellers-owner-banner');
    const bannerUrl = 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/owner-banner.jpg';
    const logoPublicId = uniqueToken('sellers-owner-logo');
    const logoUrl = 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/owner-logo.jpg';
    const stripeAccountId = uniqueToken('acct');
    const shop = await createShop({
      ownerId: owner.id,
      name: 'Owner Settings Atelier',
      about: 'Seller-authored about text.',
      bannerPublicId,
      bannerUrl,
      logoPublicId,
      logoUrl,
      locationCity: 'Taos',
      locationRegion: 'NM',
      locationCountry: 'US',
      stripeAccountId,
      stripeChargesEnabled: true,
      stripePayoutsEnabled: false,
    });

    const owned = await getShopForOwner(owner.id);

    expect(owned).toEqual({
      id: shop.id,
      name: 'Owner Settings Atelier',
      slug: shop.slug,
      about: 'Seller-authored about text.',
      bannerPublicId,
      bannerUrl,
      logoPublicId,
      logoUrl,
      locationCity: 'Taos',
      locationRegion: 'NM',
      locationCountry: 'US',
      stripeAccountId,
      stripeChargesEnabled: true,
      stripePayoutsEnabled: false,
      createdAt: shop.createdAt,
      updatedAt: shop.updatedAt,
    });
  });

  it('returns each owner’s own shop and never another owner’s', async () => {
    const first = await createSellerShop({ name: 'First Owner Atelier' });
    const second = await createSellerShop({ name: 'Second Owner Atelier' });

    const firstOwned = await getShopForOwner(first.ownerId);
    const secondOwned = await getShopForOwner(second.ownerId);

    expect(firstOwned?.id).toBe(first.shop.id);
    expect(firstOwned?.name).toBe('First Owner Atelier');
    expect(secondOwned?.id).toBe(second.shop.id);
    expect(secondOwned?.name).toBe('Second Owner Atelier');
  });

  it('returns null for a user with no shop', async () => {
    const user = await createUser();

    await expect(getShopForOwner(user.id)).resolves.toBeNull();
  });
});

describe('listShippingRates', () => {
  it('orders one shop’s rates by speed rank, then price, then name', async () => {
    const { shop } = await createSellerShop();
    const otherShop = await createSellerShop();

    // Created slowest-cheapest tie last so insertion order cannot produce the expected listing.
    const priority = await createShippingRate({
      shopId: shop.id,
      name: 'Priority Overnight',
      speed: 'PRIORITY',
      priceCents: 100,
      minDays: 1,
      maxDays: 1,
      isActive: true,
    });
    const express = await createShippingRate({
      shopId: shop.id,
      name: 'Express Courier',
      speed: 'EXPRESS',
      priceCents: 1500,
      minDays: 2,
      maxDays: 2,
      isActive: true,
    });
    const standardInsured = await createShippingRate({
      shopId: shop.id,
      name: 'Standard Insured',
      speed: 'STANDARD',
      priceCents: 900,
      minDays: 4,
      maxDays: 7,
      isActive: true,
    });
    const standardBeta = await createShippingRate({
      shopId: shop.id,
      name: 'Standard Beta Tracked',
      speed: 'STANDARD',
      priceCents: 600,
      minDays: 3,
      maxDays: 5,
      isActive: true,
    });
    const standardAlpha = await createShippingRate({
      shopId: shop.id,
      name: 'Standard Alpha Tracked',
      speed: 'STANDARD',
      priceCents: 600,
      minDays: 3,
      maxDays: 6,
      isActive: true,
    });
    const foreignRate = await createShippingRate({
      shopId: otherShop.shop.id,
      name: 'Foreign Standard',
      speed: 'STANDARD',
      priceCents: 100,
      minDays: 1,
      maxDays: 2,
      isActive: true,
    });

    const rates = await listShippingRates(shop.id);

    expect(rates.map((rate) => rate.name)).toEqual([
      'Standard Alpha Tracked',
      'Standard Beta Tracked',
      'Standard Insured',
      'Express Courier',
      'Priority Overnight',
    ]);
    expect(rates.map((rate) => rate.id)).toEqual([
      standardAlpha.id,
      standardBeta.id,
      standardInsured.id,
      express.id,
      priority.id,
    ]);
    expect(rates.map((rate) => rate.id)).not.toContain(foreignRate.id);

    // Whole-object equality proves the listing carries the row’s own delivery window and flag.
    expect(itemAt(rates, 0)).toEqual({
      id: standardAlpha.id,
      shopId: shop.id,
      name: 'Standard Alpha Tracked',
      speed: 'STANDARD',
      priceCents: 600,
      minDays: 3,
      maxDays: 6,
      isActive: true,
    });
  });

  it('includes archived rates unless activeOnly is true', async () => {
    const { shop } = await createSellerShop();

    const active = await createShippingRate({
      shopId: shop.id,
      name: 'Standard Live',
      speed: 'STANDARD',
      priceCents: 700,
      minDays: 3,
      maxDays: 5,
      isActive: true,
    });
    const archived = await createShippingRate({
      shopId: shop.id,
      name: 'Express Retired',
      speed: 'EXPRESS',
      priceCents: 1200,
      minDays: 2,
      maxDays: 2,
      isActive: false,
    });

    await expect(listShippingRates(shop.id)).resolves.toMatchObject([
      { id: active.id, isActive: true },
      { id: archived.id, isActive: false },
    ]);
    await expect(listShippingRates(shop.id, {})).resolves.toMatchObject([
      { id: active.id, isActive: true },
      { id: archived.id, isActive: false },
    ]);
    await expect(listShippingRates(shop.id, { activeOnly: false })).resolves.toMatchObject([
      { id: active.id, isActive: true },
      { id: archived.id, isActive: false },
    ]);
    expect(
      (await listShippingRates(shop.id, { activeOnly: true })).map((rate) => rate.id),
    ).toEqual([active.id]);
  });

  it('returns an empty list for a shop that offers no rate', async () => {
    const { shop } = await createSellerShop();

    await expect(listShippingRates(shop.id)).resolves.toEqual([]);
    await expect(listShippingRates(shop.id, { activeOnly: true })).resolves.toEqual([]);
  });
});

describe('getShippingRate', () => {
  it('reads a rate within its own shop and returns null across shops or for an unknown id', async () => {
    const { shop } = await createSellerShop();
    const otherShop = await createSellerShop();

    // Archived on purpose: a shop order still snapshots the rate a buyer chose before it was
    // retired, so the read is not filtered by `isActive`.
    const rate = await createShippingRate({
      shopId: shop.id,
      name: 'Express Signed',
      speed: 'EXPRESS',
      priceCents: 1800,
      minDays: 2,
      maxDays: 3,
      isActive: false,
    });
    const foreignRate = await createShippingRate({
      shopId: otherShop.shop.id,
      name: 'Foreign Standard',
      speed: 'STANDARD',
      priceCents: 500,
      minDays: 3,
      maxDays: 5,
      isActive: true,
    });

    await expect(getShippingRate(shop.id, rate.id)).resolves.toEqual({
      id: rate.id,
      shopId: shop.id,
      name: 'Express Signed',
      speed: 'EXPRESS',
      priceCents: 1800,
      minDays: 2,
      maxDays: 3,
      isActive: false,
    });

    // The foreign rate reads back for the shop that owns it, and only for that shop.
    await expect(getShippingRate(otherShop.shop.id, foreignRate.id)).resolves.toMatchObject({
      id: foreignRate.id,
      shopId: otherShop.shop.id,
    });
    await expect(getShippingRate(shop.id, foreignRate.id)).resolves.toBeNull();
    await expect(getShippingRate(shop.id, uniqueToken('missing-rate'))).resolves.toBeNull();
  });
});

describe('getShopCapabilities', () => {
  it('returns a shop’s Connect account and both capability flags', async () => {
    const stripeAccountId = uniqueToken('acct');
    const { shop } = await createSellerShop({
      stripeAccountId,
      stripeChargesEnabled: true,
      stripePayoutsEnabled: false,
    });
    const unconnected = await createSellerShop({
      stripeAccountId: null,
      stripeChargesEnabled: false,
      stripePayoutsEnabled: false,
    });

    await expect(getShopCapabilities(shop.id)).resolves.toEqual({
      id: shop.id,
      stripeAccountId,
      stripeChargesEnabled: true,
      stripePayoutsEnabled: false,
    });
    await expect(getShopCapabilities(unconnected.shop.id)).resolves.toEqual({
      id: unconnected.shop.id,
      stripeAccountId: null,
      stripeChargesEnabled: false,
      stripePayoutsEnabled: false,
    });
  });

  it('returns null for an unknown shop id', async () => {
    await expect(getShopCapabilities(uniqueToken('missing-shop'))).resolves.toBeNull();
  });
});
