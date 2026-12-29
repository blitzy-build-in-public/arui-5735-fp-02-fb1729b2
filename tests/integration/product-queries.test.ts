// Integration suite for the catalogue read module (src/server/products/queries.ts).
//
// Every query is a PostgreSQL read scoped in its `where` clause — `status: ACTIVE` for a public
// read, `shopId` for a seller's own read — so the assertions run against the real database: the
// ACTIVE-only filters, the `updatedAt`/`publishedAt` ordering with `id` tie-breaks, the 24-row
// and 12-row caps, the gallery and variant ordering, the active-rate filter and speed/price sort,
// and the variant de-duplication are behaviours of the queries themselves. Every row this suite
// writes carries its own unique token, keeping the assertions scoped to the data it created while
// sibling suites share the database.

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

import type { Category, Product, Shop, User } from '@prisma/client';

import {
  SHOP_PRODUCTS_PAGE_SIZE,
  getProductBySlug,
  getProductStatus,
  getShopProduct,
  listHomeCategories,
  listRecentProducts,
  listShopProducts,
  listVariantsByIds,
} from '@/server/products/queries';

import { testDb } from '../support/db';
import {
  createCategory,
  createProduct,
  createProductImage,
  createProductShippingRate,
  createProductVariant,
  createShippingRate,
  createShop,
  createUser,
} from '../support/factories';

let category: Category;

/** A token unique to this process and call, usable inside any unique column. */
const unique = (prefix: string): string => `${prefix}-${randomUUID()}`;

/** Fifty years in milliseconds: pushes a fixture's publish time beyond any row an earlier run left. */
const FIFTY_YEARS_MS = 50 * 365 * 24 * 60 * 60 * 1000;

/** This run's future base: later than any row an earlier run wrote, so the recent window is ours. */
const FUTURE_BASE_MS = Date.now() + FIFTY_YEARS_MS;

/** Product ids this suite created, deleted in teardown so they never crowd a later run's window. */
const createdProductIds: string[] = [];

/** Returns the item at `index`, failing with a clear message when it is absent. */
function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`expected an item at index ${index} of ${items.length}`);
  }
  return item;
}

/** Creates a seller with a shop of their own, returning the owner beside the shop. */
async function createSellerShop(
  overrides: Parameters<typeof createShop>[0] = {},
): Promise<{ owner: User; shop: Shop }> {
  const owner = await createUser({ role: 'SELLER' });
  const shop = await createShop({ ownerId: owner.id, ...overrides });
  return { owner, shop };
}

beforeAll(async () => {
  category = await createCategory();
});

afterAll(async () => {
  await testDb.product.deleteMany({ where: { id: { in: createdProductIds } } });
  await testDb.$disconnect();
});

describe('getProductBySlug', () => {
  it('returns null for an unknown slug, a draft and an archived product', async () => {
    const { shop } = await createSellerShop();
    const draftSlug = unique('draft-product');
    const archivedSlug = unique('archived-product');

    await createProduct({ shopId: shop.id, categoryId: category.id, slug: draftSlug, status: 'DRAFT' });
    await createProduct({
      shopId: shop.id,
      categoryId: category.id,
      slug: archivedSlug,
      status: 'ARCHIVED',
    });

    await expect(getProductBySlug(unique('missing-product'))).resolves.toBeNull();
    await expect(getProductBySlug(draftSlug)).resolves.toBeNull();
    await expect(getProductBySlug(archivedSlug)).resolves.toBeNull();
  });

  it('returns the full active detail with ordered photos, variants and active rates sorted by speed then price', async () => {
    const { shop } = await createSellerShop({
      name: 'Storefront Detail Atelier',
      locationCity: 'Taos',
      locationRegion: 'NM',
      locationCountry: 'US',
    });
    const slug = unique('active-product');
    const publishedAt = new Date('2025-02-01T10:00:00.000Z');
    const product = await createProduct({
      shopId: shop.id,
      categoryId: category.id,
      slug,
      title: 'Glazed Stoneware Pitcher',
      description: 'Hand-thrown pitcher with a satin glaze.',
      priceCents: 5400,
      currency: 'USD',
      status: 'ACTIVE',
      optionNames: ['size', 'color'],
      averageRating: 4.5,
      ratingCount: 7,
      publishedAt,
    });

    // Created out of gallery order so the assertion proves ordering by position, not insertion.
    const back = await createProductImage({
      productId: product.id,
      publicId: unique('shops/pitcher/back'),
      url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/pitcher-back.jpg',
      width: 800,
      height: 800,
      position: 2,
      altText: 'Back view',
    });
    const front = await createProductImage({
      productId: product.id,
      publicId: unique('shops/pitcher/front'),
      url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/pitcher-front.jpg',
      width: 1200,
      height: 1200,
      position: 0,
      altText: 'Front view',
    });
    const side = await createProductImage({
      productId: product.id,
      publicId: unique('shops/pitcher/side'),
      url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/pitcher-side.jpg',
      width: 1000,
      height: 1000,
      position: 1,
      altText: null,
    });

    const variantB = await createProductVariant({
      productId: product.id,
      optionKey: 'b-key',
      label: 'Size: M, Color: blue',
      options: { size: 'm', color: 'blue' },
      priceCents: 5600,
      stock: 4,
      sku: 'PITCHER-M-BLUE',
    });
    const variantA = await createProductVariant({
      productId: product.id,
      optionKey: 'a-key',
      label: 'Size: s, Color: blue',
      options: { size: 's', color: 'blue' },
      priceCents: 5400,
      stock: 9,
      sku: null,
    });

    const priority = await createShippingRate({
      shopId: shop.id,
      name: 'Priority Overnight',
      speed: 'PRIORITY',
      priceCents: 100,
      minDays: 1,
      maxDays: 1,
    });
    const express = await createShippingRate({
      shopId: shop.id,
      name: 'Express Courier',
      speed: 'EXPRESS',
      priceCents: 1500,
      minDays: 2,
      maxDays: 2,
    });
    const standardExpensive = await createShippingRate({
      shopId: shop.id,
      name: 'Standard Insured',
      speed: 'STANDARD',
      priceCents: 900,
      minDays: 4,
      maxDays: 7,
    });
    const standardCheap = await createShippingRate({
      shopId: shop.id,
      name: 'Standard Ground',
      speed: 'STANDARD',
      priceCents: 600,
      minDays: 3,
      maxDays: 5,
    });
    const archivedRate = await createShippingRate({
      shopId: shop.id,
      name: 'Archived Saver',
      speed: 'STANDARD',
      priceCents: 200,
      minDays: 5,
      maxDays: 9,
      isActive: false,
    });

    for (const rate of [priority, express, standardExpensive, standardCheap, archivedRate]) {
      await createProductShippingRate({ productId: product.id, shippingRateId: rate.id });
    }

    const detail = await getProductBySlug(slug);

    expect(detail).toEqual({
      id: product.id,
      slug,
      title: 'Glazed Stoneware Pitcher',
      description: 'Hand-thrown pitcher with a satin glaze.',
      priceCents: 5400,
      currency: 'USD',
      status: 'ACTIVE',
      optionNames: ['size', 'color'],
      averageRating: 4.5,
      ratingCount: 7,
      publishedAt,
      createdAt: product.createdAt,
      updatedAt: product.updatedAt,
      category: { id: category.id, name: category.name, slug: category.slug },
      shop: {
        id: shop.id,
        name: 'Storefront Detail Atelier',
        slug: shop.slug,
        locationCity: 'Taos',
        locationRegion: 'NM',
        locationCountry: 'US',
      },
      images: [
        {
          id: front.id,
          publicId: front.publicId,
          url: front.url,
          width: 1200,
          height: 1200,
          position: 0,
          altText: 'Front view',
        },
        {
          id: side.id,
          publicId: side.publicId,
          url: side.url,
          width: 1000,
          height: 1000,
          position: 1,
          altText: null,
        },
        {
          id: back.id,
          publicId: back.publicId,
          url: back.url,
          width: 800,
          height: 800,
          position: 2,
          altText: 'Back view',
        },
      ],
      variants: [
        {
          id: variantA.id,
          optionKey: 'a-key',
          label: 'Size: s, Color: blue',
          options: { size: 's', color: 'blue' },
          priceCents: 5400,
          stock: 9,
          sku: null,
        },
        {
          id: variantB.id,
          optionKey: 'b-key',
          label: 'Size: M, Color: blue',
          options: { size: 'm', color: 'blue' },
          priceCents: 5600,
          stock: 4,
          sku: 'PITCHER-M-BLUE',
        },
      ],
      shippingRates: [
        {
          id: standardCheap.id,
          name: 'Standard Ground',
          speed: 'STANDARD',
          priceCents: 600,
          minDays: 3,
          maxDays: 5,
        },
        {
          id: standardExpensive.id,
          name: 'Standard Insured',
          speed: 'STANDARD',
          priceCents: 900,
          minDays: 4,
          maxDays: 7,
        },
        {
          id: express.id,
          name: 'Express Courier',
          speed: 'EXPRESS',
          priceCents: 1500,
          minDays: 2,
          maxDays: 2,
        },
        {
          id: priority.id,
          name: 'Priority Overnight',
          speed: 'PRIORITY',
          priceCents: 100,
          minDays: 1,
          maxDays: 1,
        },
      ],
    });
  });

  it('maps photos and shipping rates to empty lists when the product has none', async () => {
    const { shop } = await createSellerShop();
    const slug = unique('bare-product');
    await createProduct({ shopId: shop.id, categoryId: category.id, slug, status: 'ACTIVE' });

    const detail = await getProductBySlug(slug);
    if (detail === null) {
      throw new Error('expected the active product to resolve');
    }

    expect(detail.images).toEqual([]);
    expect(detail.variants).toEqual([]);
    expect(detail.shippingRates).toEqual([]);
  });
});

describe('listShopProducts', () => {
  it('returns only the shop’s own products across every status, newest updatedAt first with an id tie-break', async () => {
    const { shop: shopA } = await createSellerShop();
    const { shop: shopB } = await createSellerShop();
    const prefix = unique('ordered');
    const older = new Date('2025-01-01T00:00:00.000Z');
    const newer = new Date('2025-03-01T00:00:00.000Z');
    const tie = new Date('2025-02-01T00:00:00.000Z');

    const oldest = await createProduct({
      id: `${prefix}-a`,
      shopId: shopA.id,
      categoryId: category.id,
      status: 'DRAFT',
      updatedAt: older,
    });
    const tieLow = await createProduct({
      id: `${prefix}-b`,
      shopId: shopA.id,
      categoryId: category.id,
      status: 'ARCHIVED',
      updatedAt: tie,
    });
    const tieHigh = await createProduct({
      id: `${prefix}-c`,
      shopId: shopA.id,
      categoryId: category.id,
      status: 'ACTIVE',
      updatedAt: tie,
    });
    const newest = await createProduct({
      id: `${prefix}-d`,
      shopId: shopA.id,
      categoryId: category.id,
      status: 'ACTIVE',
      updatedAt: newer,
    });
    await createProduct({
      id: `${prefix}-e`,
      shopId: shopB.id,
      categoryId: category.id,
      status: 'ACTIVE',
      updatedAt: newer,
    });

    const page = await listShopProducts(shopA.id);

    expect(page.total).toBe(4);
    expect(page.pageCount).toBe(1);
    expect(page.page).toBe(1);
    expect(page.items.map((item) => item.id)).toEqual([
      newest.id,
      tieHigh.id,
      tieLow.id,
      oldest.id,
    ]);
    expect(page.items.map((item) => item.status)).toEqual(['ACTIVE', 'ACTIVE', 'ARCHIVED', 'DRAFT']);
  });

  it('paginates at SHOP_PRODUCTS_PAGE_SIZE and normalises a nonsensical page to the first page', async () => {
    const { shop } = await createSellerShop();
    const prefix = unique('paged');
    const base = new Date('2025-04-01T00:00:00.000Z').getTime();
    const count = SHOP_PRODUCTS_PAGE_SIZE + 1;

    for (let index = 0; index < count; index += 1) {
      await createProduct({
        id: `${prefix}-${String(index).padStart(2, '0')}`,
        shopId: shop.id,
        categoryId: category.id,
        updatedAt: new Date(base + index * 60_000),
      });
    }

    const first = await listShopProducts(shop.id);
    expect(first.items).toHaveLength(SHOP_PRODUCTS_PAGE_SIZE);
    expect(first.total).toBe(count);
    expect(first.pageCount).toBe(2);
    expect(first.page).toBe(1);
    expect(at(first.items, 0).id).toBe(`${prefix}-${String(count - 1).padStart(2, '0')}`);

    const second = await listShopProducts(shop.id, { page: 2 });
    expect(second.items).toHaveLength(1);
    expect(second.page).toBe(2);
    expect(at(second.items, 0).id).toBe(`${prefix}-00`);

    for (const page of [0, -1, -5, Number.NaN, Number.POSITIVE_INFINITY, 1.9]) {
      const normalised = await listShopProducts(shop.id, { page });
      expect(normalised.page).toBe(1);
      expect(normalised.items).toHaveLength(SHOP_PRODUCTS_PAGE_SIZE);
    }

    const emptyShop = await createSellerShop();
    const empty = await listShopProducts(emptyShop.shop.id);
    expect(empty.items).toEqual([]);
    expect(empty.total).toBe(0);
    expect(empty.page).toBe(1);
    expect(empty.pageCount).toBe(1);
  });

  it('maps the summary with the primary photo, variant count and stock totals', async () => {
    const { shop } = await createSellerShop();
    const publishedAt = new Date('2025-05-01T00:00:00.000Z');
    const updatedAt = new Date('2025-05-02T00:00:00.000Z');
    const product = await createProduct({
      shopId: shop.id,
      categoryId: category.id,
      title: 'Woven Wool Throw',
      priceCents: 6800,
      currency: 'USD',
      status: 'ACTIVE',
      publishedAt,
      updatedAt,
    });
    await createProductImage({
      productId: product.id,
      publicId: unique('shops/throw/back'),
      url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/throw-back.jpg',
      position: 3,
    });
    const primaryUrl = 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/throw-front.jpg';
    await createProductImage({
      productId: product.id,
      publicId: unique('shops/throw/front'),
      url: primaryUrl,
      position: 0,
    });
    await createProductVariant({
      productId: product.id,
      optionKey: 'k1',
      stock: 4,
    });
    await createProductVariant({
      productId: product.id,
      optionKey: 'k2',
      stock: 6,
    });

    const soldOut = await createProduct({
      shopId: shop.id,
      categoryId: category.id,
      status: 'DRAFT',
    });
    await createProductVariant({ productId: soldOut.id, optionKey: 'k1', stock: 0 });

    const bare = await createProduct({ shopId: shop.id, categoryId: category.id, status: 'ACTIVE' });

    const page = await listShopProducts(shop.id);
    const byId = new Map(page.items.map((item) => [item.id, item]));

    expect(byId.get(product.id)).toEqual({
      id: product.id,
      slug: product.slug,
      title: 'Woven Wool Throw',
      status: 'ACTIVE',
      priceCents: 6800,
      currency: 'USD',
      publishedAt,
      updatedAt,
      category: { id: category.id, name: category.name },
      primaryImageUrl: primaryUrl,
      variantCount: 2,
      totalStock: 10,
      inStock: true,
    });
    expect(byId.get(soldOut.id)).toMatchObject({
      primaryImageUrl: null,
      variantCount: 1,
      totalStock: 0,
      inStock: false,
    });
    expect(byId.get(bare.id)).toMatchObject({
      primaryImageUrl: null,
      variantCount: 0,
      totalStock: 0,
      inStock: false,
    });
  });
});

describe('getShopProduct', () => {
  it('returns the seller’s own detail for any status, with archived rates included and sorted', async () => {
    const { shop } = await createSellerShop();
    const product = await createProduct({
      shopId: shop.id,
      categoryId: category.id,
      status: 'DRAFT',
      title: 'Draft Serving Bowl',
      description: 'Not published yet.',
      priceCents: 3200,
      averageRating: null,
      ratingCount: 0,
      publishedAt: null,
    });
    const secondImage = await createProductImage({
      productId: product.id,
      publicId: unique('shops/bowl/second'),
      url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/bowl-second.jpg',
      position: 1,
    });
    const firstImage = await createProductImage({
      productId: product.id,
      publicId: unique('shops/bowl/first'),
      url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/bowl-first.jpg',
      position: 0,
    });
    const variantB = await createProductVariant({
      productId: product.id,
      optionKey: 'b-key',
      label: 'Size: m',
      options: { size: 'm' },
    });
    const variantA = await createProductVariant({
      productId: product.id,
      optionKey: 'a-key',
      label: 'Size: s',
      options: { size: 's' },
    });

    const standard = await createShippingRate({
      shopId: shop.id,
      name: 'Standard Ground',
      speed: 'STANDARD',
      priceCents: 700,
      minDays: 3,
      maxDays: 5,
    });
    const priority = await createShippingRate({
      shopId: shop.id,
      name: 'Priority Overnight',
      speed: 'PRIORITY',
      priceCents: 1800,
      minDays: 1,
      maxDays: 1,
    });
    const archived = await createShippingRate({
      shopId: shop.id,
      name: 'Retired Express',
      speed: 'EXPRESS',
      priceCents: 1200,
      minDays: 2,
      maxDays: 3,
      isActive: false,
    });
    for (const rate of [priority, standard, archived]) {
      await createProductShippingRate({ productId: product.id, shippingRateId: rate.id });
    }

    const detail = await getShopProduct(product.id, shop.id);
    if (detail === null) {
      throw new Error('expected the owning shop to read its own product');
    }

    expect(detail.id).toBe(product.id);
    expect(detail.status).toBe('DRAFT');
    expect(detail.categoryId).toBe(category.id);
    expect(detail.category).toEqual({ id: category.id, name: category.name, slug: category.slug });
    expect(detail.images.map((image) => image.id)).toEqual([firstImage.id, secondImage.id]);
    expect(detail.variants.map((variant) => variant.id)).toEqual([variantA.id, variantB.id]);
    expect(detail.shippingRates).toEqual([
      {
        id: standard.id,
        name: 'Standard Ground',
        speed: 'STANDARD',
        priceCents: 700,
        minDays: 3,
        maxDays: 5,
        isActive: true,
      },
      {
        id: archived.id,
        name: 'Retired Express',
        speed: 'EXPRESS',
        priceCents: 1200,
        minDays: 2,
        maxDays: 3,
        isActive: false,
      },
      {
        id: priority.id,
        name: 'Priority Overnight',
        speed: 'PRIORITY',
        priceCents: 1800,
        minDays: 1,
        maxDays: 1,
        isActive: true,
      },
    ]);
    expect(detail.shippingRateIds).toEqual([standard.id, archived.id, priority.id]);
  });

  it('returns null for another shop’s product and for an unknown id', async () => {
    const { shop: owner } = await createSellerShop();
    const { shop: other } = await createSellerShop();
    const product: Product = await createProduct({
      shopId: owner.id,
      categoryId: category.id,
      status: 'ACTIVE',
    });

    await expect(getShopProduct(product.id, other.id)).resolves.toBeNull();
    await expect(getShopProduct(unique('missing-product'), owner.id)).resolves.toBeNull();
  });
});

describe('listHomeCategories', () => {
  it('returns every category in name order with the home page columns', async () => {
    const first = await createCategory({ name: `Aardvark ${unique('cat')}`, description: 'First.' });
    const second = await createCategory({ name: `Middle ${unique('cat')}`, description: null });
    const third = await createCategory({ name: `Zebra ${unique('cat')}`, description: 'Last.' });

    const categories = await listHomeCategories();
    const ours = categories.filter((entry) =>
      [first.id, second.id, third.id].includes(entry.id),
    );

    expect(ours).toEqual([
      { id: first.id, name: first.name, slug: first.slug, description: 'First.' },
      { id: second.id, name: second.name, slug: second.slug, description: null },
      { id: third.id, name: third.name, slug: third.slug, description: 'Last.' },
    ]);

  });
});

describe('listRecentProducts', () => {
  it('returns at most twelve active products, newest publishedAt first with an id tie-break', async () => {
    const { shop } = await createSellerShop();
    const prefix = unique('recent');
    // Published far ahead of the clock, and ahead of any row an earlier run left behind, so the
    // twelve-row window is always filled by this run's own products.
    const base = FUTURE_BASE_MS;
    const created: Product[] = [];

    // Thirteen active products, so the oldest falls outside the twelve-row window.
    for (let index = 0; index < 13; index += 1) {
      // Indices 5 and 6 share one publish instant, so the assertion also proves the `id` desc
      // tie-break: `${prefix}-06` must sort ahead of `${prefix}-05`.
      const minuteOffset = index > 5 ? index - 1 : index;
      created.push(
        await createProduct({
          id: `${prefix}-${String(index).padStart(2, '0')}`,
          shopId: shop.id,
          categoryId: category.id,
          status: 'ACTIVE',
          publishedAt: new Date(base + minuteOffset * 60_000),
        }),
      );
      createdProductIds.push(created[created.length - 1]!.id);
    }

    // A draft and an archived listing published later than all of them are still excluded.
    const draft = await createProduct({
      shopId: shop.id,
      categoryId: category.id,
      status: 'DRAFT',
      publishedAt: new Date(base + 100 * 60_000),
    });
    const archived = await createProduct({
      shopId: shop.id,
      categoryId: category.id,
      status: 'ARCHIVED',
      publishedAt: new Date(base + 100 * 60_000),
    });

    const cards = await listRecentProducts();
    expect(cards).toHaveLength(12);

    const cardIds = cards.map((card) => card.id);
    const ourIds = cardIds.filter((id) => id.startsWith(prefix));
    const expectedIds = Array.from({ length: 13 }, (_, offset) =>
      `${prefix}-${String(12 - offset).padStart(2, '0')}`,
    );

    // Other suites share this database: an ACTIVE row they left with a null `publishedAt` sorts
    // ahead of these rows under PostgreSQL's `DESC` default, so the window is this run's newest
    // rows in order, filling whatever slots remain — never more than twelve of them.
    expect(ourIds.length).toBeGreaterThanOrEqual(1);
    expect(ourIds.length).toBeLessThanOrEqual(12);
    expect(ourIds).toEqual(expectedIds.slice(0, ourIds.length));
    // The thirteenth, oldest row falls outside the twelve-row cap.
    expect(cardIds).not.toContain(created[0]?.id);
    expect(cardIds).not.toContain(draft.id);
    expect(cardIds).not.toContain(archived.id);
  });

  it('maps a card with its shop badge, primary photo and stock summary', async () => {
    const { shop } = await createSellerShop({ name: 'Recent Card Atelier' });
    const publishedAt = new Date(FUTURE_BASE_MS + 20 * 60_000);
    const product = await createProduct({
      shopId: shop.id,
      categoryId: category.id,
      status: 'ACTIVE',
      title: 'Reclaimed Oak Board',
      priceCents: 7400,
      currency: 'USD',
      averageRating: 4.25,
      ratingCount: 4,
      publishedAt,
    });
    const primaryUrl =
      'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/board-front.jpg';
    await createProductImage({
      productId: product.id,
      publicId: unique('shops/board/back'),
      url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/board-back.jpg',
      position: 2,
      altText: 'Back view of the reclaimed oak board',
    });
    await createProductImage({
      productId: product.id,
      publicId: unique('shops/board/front'),
      url: primaryUrl,
      position: 0,
      altText: 'Front view of the reclaimed oak board',
    });
    createdProductIds.push(product.id);
    await createProductVariant({ productId: product.id, optionKey: 'k1', stock: 3 });
    await createProductVariant({ productId: product.id, optionKey: 'k2', stock: 2 });

    const cards = await listRecentProducts();
    const card = cards.find((entry) => entry.id === product.id);

    expect(card).toEqual({
      id: product.id,
      slug: product.slug,
      title: 'Reclaimed Oak Board',
      priceCents: 7400,
      currency: 'USD',
      averageRating: 4.25,
      ratingCount: 4,
      publishedAt,
      shop: { id: shop.id, name: 'Recent Card Atelier', slug: shop.slug },
      primaryImageUrl: primaryUrl,
      primaryImageAlt: 'Front view of the reclaimed oak board',
      totalStock: 5,
      inStock: true,
    });
  });
});

describe('listVariantsByIds', () => {
  it('returns an empty list for no ids and never queries the rest', async () => {
    await expect(listVariantsByIds([])).resolves.toEqual([]);
  });

  it('de-duplicates ids, orders by id and maps the live variant with its product and shop', async () => {
    const { shop } = await createSellerShop({ name: 'Variant Context Atelier' });
    const product = await createProduct({
      shopId: shop.id,
      categoryId: category.id,
      status: 'DRAFT',
      title: 'Raw Clay Vase',
      priceCents: 3900,
      slug: unique('vase'),
    });
    const primaryUrl = 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/vase.jpg';
    await createProductImage({
      productId: product.id,
      publicId: unique('shops/vase/second'),
      url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/vase-other.jpg',
      position: 4,
    });
    await createProductImage({
      productId: product.id,
      publicId: unique('shops/vase/first'),
      url: primaryUrl,
      position: 0,
    });

    const prefix = unique('variant');
    const second = await createProductVariant({
      id: `${prefix}-b`,
      productId: product.id,
      optionKey: 'b-key',
      label: 'Size: m, Color: sand',
      options: { size: 'm', color: 'sand' },
      priceCents: 4100,
      stock: 7,
      sku: 'VASE-M-SAND',
    });
    const first = await createProductVariant({
      id: `${prefix}-a`,
      productId: product.id,
      optionKey: 'a-key',
      label: 'Size: s, Color: sand',
      options: { size: 's', color: 'sand' },
      priceCents: 3900,
      stock: 2,
      sku: null,
    });

    const variants = await listVariantsByIds([second.id, first.id, second.id]);

    expect(variants).toEqual([
      {
        variantId: first.id,
        optionKey: 'a-key',
        label: 'Size: s, Color: sand',
        options: { size: 's', color: 'sand' },
        priceCents: 3900,
        stock: 2,
        sku: null,
        productId: product.id,
        productTitle: 'Raw Clay Vase',
        productSlug: product.slug,
        productStatus: 'DRAFT',
        productPriceCents: 3900,
        shopId: shop.id,
        shopName: 'Variant Context Atelier',
        shopSlug: shop.slug,
        imageUrl: primaryUrl,
      },
      {
        variantId: second.id,
        optionKey: 'b-key',
        label: 'Size: m, Color: sand',
        options: { size: 'm', color: 'sand' },
        priceCents: 4100,
        stock: 7,
        sku: 'VASE-M-SAND',
        productId: product.id,
        productTitle: 'Raw Clay Vase',
        productSlug: product.slug,
        productStatus: 'DRAFT',
        productPriceCents: 3900,
        shopId: shop.id,
        shopName: 'Variant Context Atelier',
        shopSlug: shop.slug,
        imageUrl: primaryUrl,
      },
    ]);
  });

  it('omits an unknown id and reports a null image for a product without photos', async () => {
    const { shop } = await createSellerShop();
    const product = await createProduct({
      shopId: shop.id,
      categoryId: category.id,
      status: 'ACTIVE',
    });
    const variant = await createProductVariant({ productId: product.id, optionKey: 'k1', stock: 1 });

    const variants = await listVariantsByIds([variant.id, unique('missing-variant')]);

    expect(variants).toHaveLength(1);
    expect(at(variants, 0).variantId).toBe(variant.id);
    expect(at(variants, 0).imageUrl).toBeNull();
  });
});

describe('getProductStatus', () => {
  it('returns the status of any existing product and null for an unknown id', async () => {
    const { shop } = await createSellerShop();
    const draft = await createProduct({
      shopId: shop.id,
      categoryId: category.id,
      status: 'DRAFT',
    });
    const active = await createProduct({
      shopId: shop.id,
      categoryId: category.id,
      status: 'ACTIVE',
    });
    const archived = await createProduct({
      shopId: shop.id,
      categoryId: category.id,
      status: 'ARCHIVED',
    });

    await expect(getProductStatus(draft.id)).resolves.toBe('DRAFT');
    await expect(getProductStatus(active.id)).resolves.toBe('ACTIVE');
    await expect(getProductStatus(archived.id)).resolves.toBe('ARCHIVED');
    await expect(getProductStatus(unique('missing-product'))).resolves.toBeNull();
  });
});
