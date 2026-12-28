// Integration suite for the wishlist read module (src/server/wishlist/queries.ts).
//
// The module joins each saved row to the live catalogue — price, status, rating, primary image,
// stock and shop — so the assertions run against PostgreSQL: the ordering (including the `id`
// tie-break), the image ordering and the variant stock sum are behaviours of the query, not of
// any code a mock could stand in for. Every row this suite writes carries its own unique token,
// so the assertions stay scoped to the data it created while sibling suites share the database.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

import { randomUUID } from 'node:crypto';

import type { Category, Prisma, Product, Shop } from '@prisma/client';

import { isProductSaved, listWishlist } from '@/server/wishlist/queries';

import { testDb } from '../support/db';
import {
  createCategory,
  createProduct,
  createProductImage,
  createShop,
  createProductVariant,
  createUser,
  createWishlistItem,
} from '../support/factories';

type WishlistEntry = Awaited<ReturnType<typeof listWishlist>>[number];

const SHOP_NAME = 'Wishlist Test Atelier';

/** A token unique to this process and call, usable inside any unique column. */
const uniqueToken = (prefix: string): string => `${prefix}-${randomUUID()}`;

let shop: Shop;
let category: Category;

beforeAll(async () => {
  const owner = await createUser({ role: 'SELLER' });
  shop = await createShop({ ownerId: owner.id, name: SHOP_NAME });
  category = await createCategory();
});

afterAll(async () => {
  await testDb.$disconnect();
});

/** Creates a catalogue product in this suite's shop, with a factory-unique slug unless overridden. */
async function createCatalogueProduct(
  overrides: Partial<Prisma.ProductUncheckedCreateInput> = {},
): Promise<Product> {
  return createProduct({ shopId: shop.id, categoryId: category.id, ...overrides });
}

/** Returns one entry of the list, failing with a clear message when the index is missing. */
function entryAt(entries: readonly WishlistEntry[], index: number): WishlistEntry {
  const entry = entries[index];
  if (entry === undefined) {
    throw new Error(`expected a wishlist entry at index ${index} of ${entries.length}`);
  }
  return entry;
}

/** Returns the entry for one product, failing with a clear message when it was not listed. */
function entryFor(
  entries: readonly WishlistEntry[],
  productId: string,
): WishlistEntry {
  const entry = entries.find((candidate) => candidate.productId === productId);
  if (entry === undefined) {
    throw new Error(`expected the wishlist to contain product ${productId}`);
  }
  return entry;
}

describe('listWishlist', () => {
  it('lists only the caller’s saves, newest first, with descending id as the tie-break', async () => {
    const buyer = await createUser();
    const otherBuyer = await createUser();

    const oldestProduct = await createCatalogueProduct();
    const newestProduct = await createCatalogueProduct();
    const tiedProductA = await createCatalogueProduct();
    const tiedProductB = await createCatalogueProduct();
    const tiedProductC = await createCatalogueProduct();
    const otherBuyersProduct = await createCatalogueProduct();

    const idPrefix = uniqueToken('wishlist');
    const oldestAt = new Date('2024-03-01T00:00:00.000Z');
    const tiedAt = new Date('2024-03-02T00:00:00.000Z');
    const newestAt = new Date('2024-03-03T00:00:00.000Z');

    // The ids share a prefix and differ only in their last character, so `id desc` fixes the
    // order of the three saves that share one instant: ...-e, ...-d, ...-c.
    await createWishlistItem({
      id: `${idPrefix}-a`,
      userId: buyer.id,
      productId: oldestProduct.id,
      createdAt: oldestAt,
    });
    await createWishlistItem({
      id: `${idPrefix}-c`,
      userId: buyer.id,
      productId: tiedProductA.id,
      createdAt: tiedAt,
    });
    await createWishlistItem({
      id: `${idPrefix}-d`,
      userId: buyer.id,
      productId: tiedProductB.id,
      createdAt: tiedAt,
    });
    await createWishlistItem({
      id: `${idPrefix}-e`,
      userId: buyer.id,
      productId: tiedProductC.id,
      createdAt: tiedAt,
    });
    const newestSave = await createWishlistItem({
      id: `${idPrefix}-b`,
      userId: buyer.id,
      productId: newestProduct.id,
      createdAt: newestAt,
    });
    await createWishlistItem({
      userId: otherBuyer.id,
      productId: otherBuyersProduct.id,
      createdAt: newestAt,
    });

    const entries = await listWishlist(buyer.id);

    expect(entries).toHaveLength(5);
    expect(entries.map((entry) => entry.productId)).toEqual([
      newestProduct.id,
      tiedProductC.id,
      tiedProductB.id,
      tiedProductA.id,
      oldestProduct.id,
    ]);
    expect(entries.map((entry) => entry.savedAt.getTime())).toEqual([
      newestAt.getTime(),
      tiedAt.getTime(),
      tiedAt.getTime(),
      tiedAt.getTime(),
      oldestAt.getTime(),
    ]);
    // savedAt is the wishlist row's own createdAt, not the product's.
    expect(entryAt(entries, 0).savedAt.getTime()).toBe(newestSave.createdAt.getTime());

    const otherEntries = await listWishlist(otherBuyer.id);
    expect(otherEntries.map((entry) => entry.productId)).toEqual([otherBuyersProduct.id]);
  });

  it('returns an empty list for a user who has saved nothing', async () => {
    const buyer = await createUser();

    await expect(listWishlist(buyer.id)).resolves.toEqual([]);
  });

  it('maps live catalogue values, the lowest-position image, the stock sum and the shop', async () => {
    const buyer = await createUser();

    const detailed = await createCatalogueProduct({
      title: 'Glazed Stoneware Pitcher',
      priceCents: 5400,
      currency: 'USD',
      status: 'ACTIVE',
      averageRating: 4.5,
      ratingCount: 7,
    });
    // The higher position is created first so the assertion proves the ordering by position
    // rather than by insertion order.
    await createProductImage({
      productId: detailed.id,
      position: 2,
      altText: 'Back view',
      url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/pitcher-back.jpg',
    });
    const primaryUrl =
      'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/pitcher-front.jpg';
    await createProductImage({
      productId: detailed.id,
      position: 0,
      altText: 'Front view',
      url: primaryUrl,
    });
    await createProductVariant({
      productId: detailed.id,
      stock: 4,
      options: { size: 's', color: 'blue' },
    });
    await createProductVariant({
      productId: detailed.id,
      stock: 6,
      options: { size: 'm', color: 'blue' },
    });

    const bare = await createCatalogueProduct({
      title: 'Unfinished Woven Basket',
      priceCents: 990,
      status: 'ARCHIVED',
      averageRating: null,
      ratingCount: 0,
    });
    await createProductVariant({ productId: bare.id, stock: 0 });

    const noAltText = await createCatalogueProduct({
      title: 'Wooden Spoon Set',
      priceCents: 2600,
      status: 'DRAFT',
    });
    const noAltUrl =
      'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/spoons.jpg';
    await createProductImage({
      productId: noAltText.id,
      position: 0,
      altText: null,
      url: noAltUrl,
    });
    await createProductVariant({ productId: noAltText.id, stock: 3 });

    const detailedAt = new Date('2024-04-01T00:00:00.000Z');
    await createWishlistItem({ userId: buyer.id, productId: detailed.id, createdAt: detailedAt });
    await createWishlistItem({
      userId: buyer.id,
      productId: bare.id,
      createdAt: new Date('2024-04-02T00:00:00.000Z'),
    });
    await createWishlistItem({
      userId: buyer.id,
      productId: noAltText.id,
      createdAt: new Date('2024-04-03T00:00:00.000Z'),
    });

    const entries = await listWishlist(buyer.id);
    expect(entries).toHaveLength(3);

    // Whole-object equality proves the mapped shape carries exactly the catalogue's live values.
    expect(entryFor(entries, detailed.id)).toEqual({
      savedAt: detailedAt,
      productId: detailed.id,
      slug: detailed.slug,
      title: 'Glazed Stoneware Pitcher',
      status: 'ACTIVE',
      priceCents: 5400,
      currency: 'USD',
      averageRating: 4.5,
      ratingCount: 7,
      primaryImage: { url: primaryUrl, altText: 'Front view' },
      stock: { total: 10, inStock: true },
      shop: { id: shop.id, name: SHOP_NAME, slug: shop.slug },
    });

    const bareEntry = entryFor(entries, bare.id);
    expect(bareEntry.primaryImage).toBeNull();
    expect(bareEntry.stock).toEqual({ total: 0, inStock: false });
    expect(bareEntry.status).toBe('ARCHIVED');
    expect(bareEntry.averageRating).toBeNull();
    expect(bareEntry.ratingCount).toBe(0);
    expect(bareEntry.priceCents).toBe(990);

    const noAltEntry = entryFor(entries, noAltText.id);
    expect(noAltEntry.status).toBe('DRAFT');
    expect(noAltEntry.primaryImage).toEqual({ url: noAltUrl, altText: null });
    expect(noAltEntry.stock).toEqual({ total: 3, inStock: true });
  });

  it('reports the catalogue as it is now rather than a snapshot taken when the product was saved', async () => {
    const buyer = await createUser();
    const product = await createCatalogueProduct({
      title: 'Original Title',
      priceCents: 4200,
      status: 'DRAFT',
      ratingCount: 0,
    });
    await createWishlistItem({ userId: buyer.id, productId: product.id });

    await testDb.product.update({
      where: { id: product.id },
      data: {
        title: 'Renamed After Saving',
        priceCents: 7777,
        status: 'ACTIVE',
        averageRating: 3.5,
        ratingCount: 2,
      },
    });

    const entries = await listWishlist(buyer.id);
    expect(entries).toHaveLength(1);
    const entry = entryAt(entries, 0);
    expect(entry.title).toBe('Renamed After Saving');
    expect(entry.priceCents).toBe(7777);
    expect(entry.status).toBe('ACTIVE');
    expect(entry.averageRating).toBe(3.5);
    expect(entry.ratingCount).toBe(2);
  });
});

describe('isProductSaved', () => {
  it('answers true only for the caller’s own save and false for an unsaved or unknown product', async () => {
    const buyer = await createUser();
    const otherBuyer = await createUser();
    const savedByBuyer = await createCatalogueProduct();
    const savedByOther = await createCatalogueProduct();
    const unsaved = await createCatalogueProduct();

    await createWishlistItem({ userId: buyer.id, productId: savedByBuyer.id });
    await createWishlistItem({ userId: otherBuyer.id, productId: savedByOther.id });

    await expect(isProductSaved(buyer.id, savedByBuyer.id)).resolves.toBe(true);
    await expect(isProductSaved(otherBuyer.id, savedByOther.id)).resolves.toBe(true);
    await expect(isProductSaved(buyer.id, unsaved.id)).resolves.toBe(false);
    await expect(isProductSaved(buyer.id, savedByOther.id)).resolves.toBe(false);
    await expect(isProductSaved(otherBuyer.id, savedByBuyer.id)).resolves.toBe(false);
    await expect(isProductSaved(buyer.id, uniqueToken('missing-product'))).resolves.toBe(false);
  });
});
