// Integration suite for the search read module (src/server/search/search-products.ts).
//
// The module composes one typed Prisma predicate, one ordering and one page window, and every
// claim it makes is a behaviour of the SQL Prisma emits rather than of a JavaScript helper: the
// unconditional `status: ACTIVE` filter, the case-insensitive `contains` predicates PostgreSQL
// compiles to ILIKE and the pg_trgm GIN indexes back, the price, rating, shipping-speed and
// location predicates, the four sorts with `nulls: 'last'` and the unique `id` tie-break that
// keeps a page boundary deterministic, and the 24-row page cap. Asserting those against a mock
// would only prove the predicate object the test itself wrote, so this suite runs against the
// real database.
//
// Sibling suites and earlier runs share this database, so every fixture carries a random token
// in its title, slug, category, price band or location: an assertion is scoped to the rows this
// suite created, or it states a global rule the module promises (no draft on a result page) and
// cross-checks the rows the query returned against the table itself.

import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

import type { Category, Prisma, Product, Shop } from '@prisma/client';

import { SEARCH_PAGE_SIZE } from '@/lib/constants';
import type { SearchParams, SearchSort } from '@/lib/validations/search';
import { searchProducts, type SearchProductsResult } from '@/server/search/search-products';

import { testDb } from '../support/db';
import {
  createCategory,
  createProduct,
  createProductImage,
  createProductShippingRate,
  createShippingRate,
  createShop,
  createUser,
} from '../support/factories';

/** The 24-results-per-page cap the search page and this suite hold the module to. */
const DOCUMENTED_PAGE_SIZE = 24;

/** Shops and categories this suite created, deleted in teardown so the search space stays clean. */
const createdShopIds: string[] = [];
const createdCategoryIds: string[] = [];

/** A token unique to this process and call, usable inside a title, slug, category or location. */
const unique = (prefix: string): string => `${prefix}-${randomUUID()}`;

/** Reads the entry at `index`, failing with a clear message when it is absent. */
function at<T>(items: readonly T[], index: number): T {
  const entry = items[index];
  if (entry === undefined) {
    throw new Error(`expected an entry at index ${index} of ${items.length}`);
  }
  return entry;
}

/** The ids of a result, in the order the query returned them. */
function idsOf(result: SearchProductsResult): string[] {
  return result.items.map((item) => item.id);
}

/** Creates a seller-owned `Shop` this suite tears down. */
async function createSearchShop(
  overrides: Partial<Prisma.ShopUncheckedCreateInput> = {},
): Promise<Shop> {
  const owner = await createUser({ role: 'SELLER' });
  const shop = await createShop({ ownerId: owner.id, ...overrides });
  createdShopIds.push(shop.id);
  return shop;
}

/** Creates a `Category` this suite tears down. */
async function createSearchCategory(
  overrides: Partial<Prisma.CategoryUncheckedCreateInput> = {},
): Promise<Category> {
  const category = await createCategory(overrides);
  createdCategoryIds.push(category.id);
  return category;
}

/**
 * Creates an `ACTIVE` product in `shopId`/`categoryId` whose default title carries a random
 * token no query uses, so a fixture is findable only by the term a test puts in it on purpose.
 */
async function createSearchProduct(
  shopId: string,
  categoryId: string,
  overrides: Partial<Prisma.ProductUncheckedCreateInput> = {},
): Promise<Product> {
  return createProduct({
    shopId,
    categoryId,
    slug: unique('search-product'),
    title: `Handmade piece ${unique('row')}`,
    ...overrides,
  });
}

/**
 * Ids among `ids` that satisfy `where`, read straight from the table. A filter tested on its own
 * is not scoped by this suite's token, so its match set can hold rows another suite created;
 * this turns "every returned row obeys the rule" into one query over the rows the module
 * actually returned, which no concurrent write can invalidate.
 */
async function idsMatching(
  ids: readonly string[],
  where: Prisma.ProductWhereInput,
): Promise<string[]> {
  const rows = await testDb.product.findMany({
    where: { AND: [{ id: { in: [...ids] } }, where] },
    select: { id: true },
  });
  return rows.map((row) => row.id);
}

/**
 * Walks every page of one search and returns the ids it matched beside the paging figures from
 * page one. A filter exercised on its own may match rows this suite did not create, so the walk
 * lets an assertion cover the whole match instead of assuming a fixture landed on page one;
 * `total === ids.length` then proves the page count agrees with the rows actually served.
 */
async function collectAllMatches(
  params: Omit<SearchParams, 'page'>,
): Promise<{ ids: string[]; total: number; pageCount: number }> {
  const first = await searchProducts({ ...params, page: 1 });
  const ids = idsOf(first);
  for (let page = 2; page <= first.pageCount; page += 1) {
    const next = await searchProducts({ ...params, page });
    ids.push(...idsOf(next));
  }
  return { ids, total: first.total, pageCount: first.pageCount };
}

/**
 * The ids of `rows` in the order the `newest` sort must return them: latest `publishedAt`
 * first, a null `publishedAt` last, and the unique `id` descending on a tie. The module asks
 * PostgreSQL for `nulls: 'last'` because a descending default would float never-stamped rows to
 * the top, and its `id` tie-break is what makes an offset page boundary reproducible.
 */
function inNewestOrder(rows: readonly { id: string; publishedAt: Date | null }[]): string[] {
  return [...rows]
    .sort((left, right) => {
      const leftTime = left.publishedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
      const rightTime = right.publishedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
      if (leftTime !== rightTime) {
        return rightTime - leftTime;
      }
      return left.id < right.id ? 1 : -1;
    })
    .map((row) => row.id);
}

beforeAll(() => {
  // The page size is a published fact of the module and of the `/search` page: if the constant
  // moved away from 24, the cap assertions below would otherwise silently test the new value.
  expect(SEARCH_PAGE_SIZE).toBe(DOCUMENTED_PAGE_SIZE);
});

afterAll(async () => {
  // Deleting a shop cascades to its products, images, variants and shipping rates; a category is
  // RESTRICT-referenced by its products, so the shops go first.
  await testDb.shop.deleteMany({ where: { id: { in: createdShopIds } } });
  await testDb.category.deleteMany({ where: { id: { in: createdCategoryIds } } });
  await testDb.$disconnect();
});

describe('unfiltered browse', () => {
  it('returns one page of ACTIVE products in newest order with the page and count figures', async () => {
    const shop = await createSearchShop();
    const category = await createSearchCategory();
    // More than one page of this suite's own rows, so the 24-row cap is exercised even in a
    // database holding nothing another suite left behind.
    for (let index = 0; index < DOCUMENTED_PAGE_SIZE + 2; index += 1) {
      await createSearchProduct(shop.id, category.id);
    }

    const result = await searchProducts({ sort: 'newest', page: 1 });
    const returnedIds = idsOf(result);

    expect(result.page).toBe(1);
    expect(result.items).toHaveLength(DOCUMENTED_PAGE_SIZE);
    expect(result.total).toBeGreaterThanOrEqual(DOCUMENTED_PAGE_SIZE + 2);
    expect(result.pageCount).toBe(Math.ceil(result.total / DOCUMENTED_PAGE_SIZE));

    // Cross-check the rows the query returned against their stored status and publish instant:
    // the page carries no draft and no archived listing, and it is ordered exactly as the newest
    // sort specifies, including the tie-break and the null bucket.
    const rows = await testDb.product.findMany({
      where: { id: { in: returnedIds } },
      select: { id: true, status: true, publishedAt: true },
    });
    expect(rows).toHaveLength(DOCUMENTED_PAGE_SIZE);
    for (const row of rows) {
      expect(row.status).toBe('ACTIVE');
    }
    expect(returnedIds).toEqual(inNewestOrder(rows));
  });
});

describe('row shape', () => {
  it('flattens the leading photo and the shop link onto each row', async () => {
    const token = unique('shape');
    const shop = await createSearchShop();
    const category = await createSearchCategory();
    const withPhotos = await createSearchProduct(shop.id, category.id, {
      title: `Glazed Pitcher ${token}`,
      priceCents: 5400,
      currency: 'USD',
      averageRating: 4.5,
      ratingCount: 7,
    });
    // Written out of position order, so the assertion proves the leading photo is the lowest
    // position rather than the first row inserted.
    await createProductImage({
      productId: withPhotos.id,
      publicId: unique('shops/shape/second'),
      url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/shape-second.jpg',
      position: 1,
      altText: 'Second view',
    });
    await createProductImage({
      productId: withPhotos.id,
      publicId: unique('shops/shape/front'),
      url: 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/shape-front.jpg',
      position: 0,
      altText: 'Front view',
    });
    const withoutPhotos = await createSearchProduct(shop.id, category.id, {
      title: `Unglazed Vessel ${token}`,
      priceCents: 1200,
      averageRating: null,
      ratingCount: 0,
    });

    const result = await searchProducts({ q: token, sort: 'price_asc', page: 1 });

    expect(result.total).toBe(2);
    expect(result.pageCount).toBe(1);
    expect(at(result.items, 0)).toEqual({
      id: withoutPhotos.id,
      slug: withoutPhotos.slug,
      title: `Unglazed Vessel ${token}`,
      priceCents: 1200,
      currency: 'USD',
      averageRating: null,
      ratingCount: 0,
      imageUrl: null,
      imageAlt: null,
      inStock: false,
      shop: { name: shop.name, slug: shop.slug },
    });
    expect(at(result.items, 1)).toEqual({
      id: withPhotos.id,
      slug: withPhotos.slug,
      title: `Glazed Pitcher ${token}`,
      priceCents: 5400,
      currency: 'USD',
      averageRating: 4.5,
      ratingCount: 7,
      imageUrl: 'https://res.cloudinary.com/placeholder-cloud/image/upload/v1/shape-front.jpg',
      imageAlt: 'Front view',
      inStock: false,
      shop: { name: shop.name, slug: shop.slug },
    });
  });
});

describe('active listings only', () => {
  it('never returns a draft or an archived listing whose title carries the term', async () => {
    const token = unique('statusterm');
    const shop = await createSearchShop();
    const category = await createSearchCategory();
    const active = await createSearchProduct(shop.id, category.id, {
      title: `${token} live listing`,
    });
    const draft = await createSearchProduct(shop.id, category.id, {
      title: `${token} draft listing`,
      status: 'DRAFT',
      publishedAt: null,
    });
    const archived = await createSearchProduct(shop.id, category.id, {
      title: `${token} archived listing`,
      status: 'ARCHIVED',
    });

    const result = await searchProducts({ q: token, sort: 'newest', page: 1 });

    // The term reaches all three titles, so the exclusion is the unconditional status filter's
    // doing: no parameter a visitor can send reaches a draft or an archived listing.
    expect(draft.title).toContain(token);
    expect(archived.title).toContain(token);
    expect(idsOf(result)).toEqual([active.id]);
    expect(result.total).toBe(1);
  });
});

describe('free-text match', () => {
  it('matches the term in the title or the description, case-insensitively', async () => {
    const token = unique('flax');
    const shop = await createSearchShop();
    const category = await createSearchCategory();
    const inTitle = await createSearchProduct(shop.id, category.id, {
      title: `Hand-thrown ${token} pitcher`,
      description: 'Thrown on the wheel and glazed by hand.',
    });
    const inDescription = await createSearchProduct(shop.id, category.id, {
      title: 'Hand-thrown stoneware pitcher',
      description: `Finished with a ${token} glaze.`,
    });
    const inNeither = await createSearchProduct(shop.id, category.id, {
      title: 'Hand-thrown stoneware pitcher',
      description: 'Finished with a satin glaze.',
    });

    // The term is supplied in upper case while both columns store it in lower case, so a match
    // proves the predicate is the case-insensitive `contains` the pg_trgm indexes back.
    const result = await searchProducts({ q: token.toUpperCase(), sort: 'newest', page: 1 });

    expect(new Set(idsOf(result))).toEqual(new Set([inTitle.id, inDescription.id]));
    expect(result.total).toBe(2);
    expect(idsOf(result)).not.toContain(inNeither.id);
  });

  it('does not search the shop name or the category name', async () => {
    const token = unique('nameonly');
    const shop = await createSearchShop({ name: `Atelier ${token}` });
    const category = await createSearchCategory({ name: `Pottery ${token}` });
    const product = await createSearchProduct(shop.id, category.id, {
      title: 'Slip-cast bowl',
      description: 'Made in small batches.',
    });

    const result = await searchProducts({ q: token, sort: 'newest', page: 1 });

    // The deciding fact of the module: the term reaches `Product.title` and
    // `Product.description` only, so a shop name and a category name carrying it match nothing.
    expect(shop.name).toContain(token);
    expect(category.name).toContain(token);
    expect(product.title).not.toContain(token);
    expect(result).toEqual({ items: [], total: 0, page: 1, pageCount: 0 });
  });

  it('is backed by the pg_trgm GIN indexes on Product.title and Product.description', async () => {
    const indexes = await testDb.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef
      FROM pg_indexes
      WHERE schemaname = current_schema() AND tablename = 'Product'
    `;

    // Without these two indexes the ILIKE each `contains` compiles to would scan the table; the
    // assertion pins the index definitions the migration creates, not merely that they exist.
    const definitions = indexes.map((index) => index.indexdef);
    expect(definitions).toContainEqual(
      expect.stringMatching(/USING gin \(title gin_trgm_ops\)/i),
    );
    expect(definitions).toContainEqual(
      expect.stringMatching(/USING gin \(description gin_trgm_ops\)/i),
    );
  });

  it('trims surrounding whitespace from the term, the category and the location', async () => {
    const nameToken = unique('trim');
    const categoryToken = unique('trim-cat');
    const locationToken = unique('trimloc');
    const shop = await createSearchShop({
      locationCity: `Alamosa ${locationToken}`,
      locationRegion: 'CO',
      locationCountry: 'US',
    });
    const category = await createSearchCategory({ slug: categoryToken });
    const product = await createSearchProduct(shop.id, category.id, {
      title: `Carved spoon ${nameToken}`,
    });

    const result = await searchProducts({
      q: `  ${nameToken}  `,
      category: `  ${categoryToken}  `,
      location: `  ${locationToken}  `,
      sort: 'newest',
      page: 1,
    });

    expect(idsOf(result)).toEqual([product.id]);
    expect(result.total).toBe(1);
  });

  it('ignores a filter supplied as whitespace rather than a value', async () => {
    // A blank term in the address bar narrows nothing: with every filter blank the query is the
    // unconditional ACTIVE browse, which is the branch that carries no `AND` condition at all.
    const result = await searchProducts({
      q: '   ',
      category: '   ',
      location: '   ',
      sort: 'newest',
      page: 1,
    });

    expect(result.items).toHaveLength(DOCUMENTED_PAGE_SIZE);
    expect(result.total).toBeGreaterThanOrEqual(DOCUMENTED_PAGE_SIZE);
    expect(await idsMatching(idsOf(result), { status: { not: 'ACTIVE' } })).toEqual([]);
  });
});

describe('filters applied alone', () => {
  it('category: matches the category slug through the relation', async () => {
    const token = unique('categoryterm');
    const category = await createSearchCategory({ slug: unique('search-cat') });
    const otherCategory = await createSearchCategory({ slug: unique('search-other-cat') });
    const shop = await createSearchShop();
    const budVase = await createSearchProduct(shop.id, category.id, {
      title: `${token} bud vase`,
    });
    const servingBowl = await createSearchProduct(shop.id, category.id, {
      title: `${token} serving bowl`,
    });
    // The same title term in a second category: the category filter alone must not reach it.
    const mugElsewhere = await createSearchProduct(shop.id, otherCategory.id, {
      title: `${token} mug`,
    });
    const draftCup = await createSearchProduct(shop.id, category.id, {
      title: `${token} draft cup`,
      status: 'DRAFT',
      publishedAt: null,
    });

    const result = await searchProducts({ category: category.slug, sort: 'newest', page: 1 });

    expect(new Set(idsOf(result))).toEqual(new Set([budVase.id, servingBowl.id]));
    expect(result.total).toBe(2);
    expect(idsOf(result)).not.toContain(mugElsewhere.id);
    expect(idsOf(result)).not.toContain(draftCup.id);
    // The term reaches all four titles, so the two exclusions above are the filter's doing.
    const byTerm = await searchProducts({ q: token, sort: 'newest', page: 1 });
    expect(new Set(idsOf(byTerm))).toEqual(
      new Set([budVase.id, servingBowl.id, mugElsewhere.id]),
    );
  });

  it('price: admits only products between the two bounds, inclusive', async () => {
    // A price band no other fixture in this repository uses, so the band isolates these rows
    // from anything a sibling suite or an earlier run left in the table.
    const band = 1_000_000 + randomInt(0, 8_000) * 100;
    const shop = await createSearchShop();
    const category = await createSearchCategory();
    const below = await createSearchProduct(shop.id, category.id, { priceCents: band - 100 });
    const atLowerBound = await createSearchProduct(shop.id, category.id, { priceCents: band });
    const atUpperBound = await createSearchProduct(shop.id, category.id, { priceCents: band + 4 });
    const above = await createSearchProduct(shop.id, category.id, { priceCents: band + 200 });

    const within = await searchProducts({
      minPriceCents: band,
      maxPriceCents: band + 4,
      sort: 'newest',
      page: 1,
    });

    // Both bounds are inclusive: the row priced exactly at each edge is in the result.
    expect(new Set(idsOf(within))).toEqual(new Set([atLowerBound.id, atUpperBound.id]));
    expect(within.total).toBe(2);

    // One bound at a time. The match set is not scoped to this suite, so each side asserts its
    // own rows and then checks every returned row against the bound it was served under.
    const atLeast = await collectAllMatches({ sort: 'newest', minPriceCents: band });
    expect(atLeast.ids).toContain(atLowerBound.id);
    expect(atLeast.ids).toContain(atUpperBound.id);
    expect(atLeast.ids).toContain(above.id);
    expect(atLeast.ids).not.toContain(below.id);
    expect(atLeast.total).toBe(atLeast.ids.length);
    expect(await idsMatching(atLeast.ids, { priceCents: { lt: band } })).toEqual([]);

    const atMost = await collectAllMatches({ sort: 'newest', maxPriceCents: band + 4 });
    expect(atMost.ids).toContain(below.id);
    expect(atMost.ids).toContain(atLowerBound.id);
    expect(atMost.ids).toContain(atUpperBound.id);
    expect(atMost.ids).not.toContain(above.id);
    expect(atMost.total).toBe(atMost.ids.length);
    expect(await idsMatching(atMost.ids, { priceCents: { gt: band + 4 } })).toEqual([]);

    // An inverted range is deliberately not rejected at this layer: both bounds pass through and
    // the predicate matches nothing.
    const inverted = await searchProducts({
      minPriceCents: band + 200,
      maxPriceCents: band,
      sort: 'newest',
      page: 1,
    });
    expect(inverted).toEqual({ items: [], total: 0, page: 1, pageCount: 0 });
  });

  it('rating: keeps products at or above the threshold and drops a never-reviewed one', async () => {
    const shop = await createSearchShop();
    const category = await createSearchCategory();
    const fiveStars = await createSearchProduct(shop.id, category.id, {
      averageRating: 5,
      ratingCount: 3,
    });
    const fourAndAHalf = await createSearchProduct(shop.id, category.id, {
      averageRating: 4.5,
      ratingCount: 9,
    });
    const unreviewed = await createSearchProduct(shop.id, category.id, {
      averageRating: null,
      ratingCount: 0,
    });

    const result = await collectAllMatches({ sort: 'newest', minRating: 5 });

    expect(result.ids).toContain(fiveStars.id);
    expect(result.ids).not.toContain(fourAndAHalf.id);
    expect(result.ids).not.toContain(unreviewed.id);
    expect(result.total).toBe(result.ids.length);
    // Soundness over the whole match: no returned product is unreviewed or rated below the
    // threshold. The exclusion of `averageRating: null` is specified, not incidental.
    expect(
      await idsMatching(result.ids, {
        OR: [{ averageRating: null }, { averageRating: { lt: 5 } }],
      }),
    ).toEqual([]);

    // The null exclusion holds at the lowest threshold too, where a naive `>= 1` in JavaScript
    // over a missing rating would have admitted the never-reviewed product.
    const oneAndUp = await collectAllMatches({ sort: 'newest', minRating: 1 });
    expect(oneAndUp.ids).not.toContain(unreviewed.id);
    expect(oneAndUp.ids).toContain(fourAndAHalf.id);
    expect(await idsMatching(oneAndUp.ids, { averageRating: null })).toEqual([]);
  });

  it('shipping speed: matches a rate at or faster than the requested speed', async () => {
    const shop = await createSearchShop();
    const category = await createSearchCategory();
    const standardRate = await createShippingRate({ shopId: shop.id, speed: 'STANDARD' });
    const expressRate = await createShippingRate({ shopId: shop.id, speed: 'EXPRESS' });
    const priorityRate = await createShippingRate({ shopId: shop.id, speed: 'PRIORITY' });
    const archivedPriorityRate = await createShippingRate({
      shopId: shop.id,
      speed: 'PRIORITY',
      isActive: false,
    });

    const standardOnly = await createSearchProduct(shop.id, category.id);
    const express = await createSearchProduct(shop.id, category.id);
    const priority = await createSearchProduct(shop.id, category.id);
    const archivedOnly = await createSearchProduct(shop.id, category.id);
    const noRate = await createSearchProduct(shop.id, category.id);
    await createProductShippingRate({ productId: standardOnly.id, shippingRateId: standardRate.id });
    await createProductShippingRate({ productId: express.id, shippingRateId: expressRate.id });
    await createProductShippingRate({ productId: priority.id, shippingRateId: priorityRate.id });
    await createProductShippingRate({
      productId: archivedOnly.id,
      shippingRateId: archivedPriorityRate.id,
    });

    // STANDARD is the slowest speed, so "at or faster" admits every active speed: all three
    // rated products match, while a product with no rate and one whose only rate is archived do
    // not — an archived rate is not an offer.
    const anySpeed = await collectAllMatches({ sort: 'newest', shippingSpeed: 'STANDARD' });
    expect(anySpeed.ids).toContain(standardOnly.id);
    expect(anySpeed.ids).toContain(express.id);
    expect(anySpeed.ids).toContain(priority.id);
    expect(anySpeed.ids).not.toContain(archivedOnly.id);
    expect(anySpeed.ids).not.toContain(noRate.id);
    expect(anySpeed.total).toBe(anySpeed.ids.length);

    // EXPRESS admits EXPRESS and PRIORITY only. The rank check is spelled out as literals here
    // rather than read from the module's ordering, and applied to every row the query returned,
    // so the assertion fails if a slower product slips in.
    const expressOrFaster = await collectAllMatches({ sort: 'newest', shippingSpeed: 'EXPRESS' });
    expect(expressOrFaster.total).toBe(expressOrFaster.ids.length);
    expect(expressOrFaster.ids).toContain(express.id);
    expect(expressOrFaster.ids).toContain(priority.id);
    expect(expressOrFaster.ids).not.toContain(standardOnly.id);
    expect(expressOrFaster.ids).not.toContain(archivedOnly.id);
    expect(
      await idsMatching(expressOrFaster.ids, {
        shippingRates: {
          none: { shippingRate: { isActive: true, speed: { in: ['EXPRESS', 'PRIORITY'] } } },
        },
      }),
    ).toEqual([]);

    // PRIORITY admits PRIORITY alone, so the express product drops out.
    const priorityOnly = await collectAllMatches({ sort: 'newest', shippingSpeed: 'PRIORITY' });
    expect(priorityOnly.total).toBe(priorityOnly.ids.length);
    expect(priorityOnly.ids).toContain(priority.id);
    expect(priorityOnly.ids).not.toContain(express.id);
    expect(priorityOnly.ids).not.toContain(standardOnly.id);
    expect(
      await idsMatching(priorityOnly.ids, {
        shippingRates: {
          none: { shippingRate: { isActive: true, speed: { in: ['PRIORITY'] } } },
        },
      }),
    ).toEqual([]);
  });

  it('location: matches the shop city, region or country, case-insensitively', async () => {
    const token = unique('loc');
    const cityShop = await createSearchShop({
      locationCity: `Alamosa ${token}`,
      locationRegion: 'CO',
      locationCountry: 'US',
    });
    const regionShop = await createSearchShop({
      locationCity: 'Bend',
      locationRegion: `Central ${token}`,
      locationCountry: 'US',
    });
    const countryShop = await createSearchShop({
      locationCity: 'Bend',
      locationRegion: 'OR',
      locationCountry: `${token}-land`,
    });
    const elsewhere = await createSearchShop({
      locationCity: 'Portland',
      locationRegion: 'OR',
      locationCountry: 'US',
    });
    const category = await createSearchCategory();
    const cityProduct = await createSearchProduct(cityShop.id, category.id);
    const regionProduct = await createSearchProduct(regionShop.id, category.id);
    const countryProduct = await createSearchProduct(countryShop.id, category.id);
    const elsewhereProduct = await createSearchProduct(elsewhere.id, category.id);

    const result = await searchProducts({ location: token.toUpperCase(), sort: 'newest', page: 1 });

    // One token sits in a city, a region and a country; the upper-cased query finds all three,
    // so each of the three columns is matched case-insensitively.
    expect(new Set(idsOf(result))).toEqual(
      new Set([cityProduct.id, regionProduct.id, countryProduct.id]),
    );
    expect(result.total).toBe(3);
    expect(idsOf(result)).not.toContain(elsewhereProduct.id);

    // A fragment inside the value matches too: the predicate is `contains`, not equality.
    const fragment = await searchProducts({
      location: token.slice(0, 8).toUpperCase(),
      sort: 'newest',
      page: 1,
    });
    expect(new Set(idsOf(fragment))).toEqual(
      new Set([cityProduct.id, regionProduct.id, countryProduct.id]),
    );
  });
});

describe('shipping-rate shop scope', () => {
  it('refuses a link to another shop’s rate and accepts the product’s own', async () => {
    const shop = await createSearchShop();
    const otherShop = await createSearchShop();
    const category = await createSearchCategory();
    const product = await createSearchProduct(shop.id, category.id);
    const ownRate = await createShippingRate({ shopId: shop.id, speed: 'STANDARD' });
    const foreignRate = await createShippingRate({ shopId: otherShop.id, speed: 'PRIORITY' });

    // The speed filter above reads a linked rate's `isActive` and `speed` without scoping the
    // rate to the product's shop, so the database is what has to refuse a link that would let a
    // product match a speed its own shop never offered: the link's `shopId` carries the
    // product's shop, and the composite foreign keys require the rate to belong to it.
    const thrown: unknown = await testDb.productShippingRate
      .create({
        data: { productId: product.id, shippingRateId: foreignRate.id, shopId: shop.id },
      })
      .then(
        () => null,
        (reason: unknown) => reason,
      );
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as { code?: unknown }).code).toBe('P2003');
    expect(await testDb.productShippingRate.count({ where: { productId: product.id } })).toBe(0);

    // The same link to a rate of the product's own shop is accepted and carries that shop.
    const link = await createProductShippingRate({
      productId: product.id,
      shippingRateId: ownRate.id,
    });
    expect(link.shopId).toBe(shop.id);
  });
});

describe('filters combined', () => {
  it('composes the term with every filter into one query', async () => {
    const termToken = unique('combo');
    const locationToken = unique('comboloc');
    const band = 1_500_000 + randomInt(0, 8_000) * 100;
    const shop = await createSearchShop({
      locationCity: `Craftville ${locationToken}`,
      locationRegion: 'OR',
      locationCountry: 'US',
    });
    const category = await createSearchCategory({ slug: unique('search-combo-cat') });
    const expressRate = await createShippingRate({ shopId: shop.id, speed: 'EXPRESS' });

    const matching = await createSearchProduct(shop.id, category.id, {
      title: `${termToken} carved bowl`,
      priceCents: band + 1,
      averageRating: 4.6,
      ratingCount: 4,
    });
    // Fails the rating threshold while clearing the term, the category, the band, the speed and
    // the location, so the composed query narrowing to one row is the rating filter's doing.
    const tooLowlyRated = await createSearchProduct(shop.id, category.id, {
      title: `${termToken} carved bowl`,
      priceCents: band + 1,
      averageRating: 3,
      ratingCount: 2,
    });
    await createProductShippingRate({ productId: matching.id, shippingRateId: expressRate.id });
    await createProductShippingRate({
      productId: tooLowlyRated.id,
      shippingRateId: expressRate.id,
    });

    const result = await searchProducts({
      q: termToken,
      category: category.slug,
      minPriceCents: band,
      maxPriceCents: band + 4,
      minRating: 4,
      shippingSpeed: 'EXPRESS',
      location: locationToken.toUpperCase(),
      sort: 'newest',
      page: 1,
    });

    expect(idsOf(result)).toEqual([matching.id]);
    expect(result.total).toBe(1);
    expect(result.pageCount).toBe(1);
  });
});

describe('sorts', () => {
  it('orders price_asc and price_desc by price with the id tie-break', async () => {
    const token = unique('pricesort');
    const shop = await createSearchShop();
    const category = await createSearchCategory();
    const cheap = await createSearchProduct(shop.id, category.id, {
      title: `${token} cheapest`,
      priceCents: 1000,
    });
    const middle = await createSearchProduct(shop.id, category.id, {
      title: `${token} middle`,
      priceCents: 2000,
    });
    const dearTied = await createSearchProduct(shop.id, category.id, {
      title: `${token} dearest one`,
      priceCents: 3000,
    });
    const dearOther = await createSearchProduct(shop.id, category.id, {
      title: `${token} dearest two`,
      priceCents: 3000,
    });
    // The two rows at 3000 tie on the sort key, so only the unique `id` decides their order —
    // ascending for price_asc and descending for price_desc.
    const dearestAscending = [dearTied.id, dearOther.id].sort();
    const dearestDescending = [...dearestAscending].reverse();

    const ascending = await searchProducts({ q: token, sort: 'price_asc', page: 1 });
    expect(idsOf(ascending)).toEqual([cheap.id, middle.id, ...dearestAscending]);

    const descending = await searchProducts({ q: token, sort: 'price_desc', page: 1 });
    expect(idsOf(descending)).toEqual([...dearestDescending, middle.id, cheap.id]);
  });

  it('orders rating_desc by average rating, then rating count, with never-reviewed last', async () => {
    const token = unique('ratingsort');
    const shop = await createSearchShop();
    const category = await createSearchCategory();
    const topRated = await createSearchProduct(shop.id, category.id, {
      title: `${token} top rated`,
      averageRating: 5,
      ratingCount: 1,
    });
    const wellReviewed = await createSearchProduct(shop.id, category.id, {
      title: `${token} well reviewed`,
      averageRating: 4.5,
      ratingCount: 8,
    });
    const sparselyReviewed = await createSearchProduct(shop.id, category.id, {
      title: `${token} sparsely reviewed`,
      averageRating: 4.5,
      ratingCount: 3,
    });
    const unreviewed = await createSearchProduct(shop.id, category.id, {
      title: `${token} unreviewed`,
      averageRating: null,
      ratingCount: 0,
    });

    const result = await searchProducts({ q: token, sort: 'rating_desc', page: 1 });

    // `nulls: 'last'` is what keeps the never-reviewed product at the bottom of a descending
    // rating sort; PostgreSQL would otherwise sort NULL first and float it to the top.
    expect(idsOf(result)).toEqual([
      topRated.id,
      wellReviewed.id,
      sparselyReviewed.id,
      unreviewed.id,
    ]);
  });

  it('falls back to the newest ordering for a sort value the type does not admit', async () => {
    const token = unique('oddsort');
    const shop = await createSearchShop();
    const category = await createSearchCategory();
    const newer = await createSearchProduct(shop.id, category.id, {
      title: `${token} newer`,
      publishedAt: new Date('2025-03-05T12:00:00.000Z'),
    });
    const older = await createSearchProduct(shop.id, category.id, {
      title: `${token} older`,
      publishedAt: new Date('2025-02-01T12:00:00.000Z'),
    });

    // The type admits four sorts, so this reaches the switch's default arm the way an untyped
    // caller would: it must behave as newest rather than return an unordered page.
    const result = await searchProducts({
      q: token,
      sort: 'trending' as unknown as SearchSort,
      page: 1,
    });

    expect(idsOf(result)).toEqual([newer.id, older.id]);
  });
});

describe('pagination', () => {
  it('caps a page at 24 rows and pages a tie-broken ordering without duplicates or gaps', async () => {
    const token = unique('paging');
    const shop = await createSearchShop();
    const category = await createSearchCategory();
    const pageCount = DOCUMENTED_PAGE_SIZE + 2;
    // Every row shares one publish instant, so the sort key is non-unique throughout and the
    // whole ordering rests on the module's `id` tie-break. Page 2 must resume exactly where
    // page 1 stopped.
    const publishedAt = new Date('2025-04-01T12:00:00.000Z');
    const created: Product[] = [];
    for (let index = 0; index < pageCount; index += 1) {
      created.push(
        await createSearchProduct(shop.id, category.id, {
          title: `${token} piece ${index}`,
          publishedAt,
        }),
      );
    }
    const expectedOrder = created.map((product) => product.id).sort().reverse();

    const firstPage = await searchProducts({ q: token, sort: 'newest', page: 1 });
    const secondPage = await searchProducts({ q: token, sort: 'newest', page: 2 });

    expect(firstPage.items).toHaveLength(DOCUMENTED_PAGE_SIZE);
    expect(firstPage.total).toBe(pageCount);
    expect(firstPage.pageCount).toBe(2);
    expect(firstPage.page).toBe(1);
    expect(secondPage.items).toHaveLength(2);
    expect(secondPage.total).toBe(pageCount);
    expect(secondPage.pageCount).toBe(2);
    expect(secondPage.page).toBe(2);
    expect([...idsOf(firstPage), ...idsOf(secondPage)]).toEqual(expectedOrder);
    expect(new Set([...idsOf(firstPage), ...idsOf(secondPage)]).size).toBe(pageCount);
  });

  it('returns an empty page past the end while still reporting the whole match', async () => {
    const token = unique('pastend');
    const shop = await createSearchShop();
    const category = await createSearchCategory();
    await createSearchProduct(shop.id, category.id, { title: `${token} one` });
    await createSearchProduct(shop.id, category.id, { title: `${token} two` });

    const result = await searchProducts({ q: token, sort: 'newest', page: 5 });

    expect(result).toEqual({ items: [], total: 2, page: 5, pageCount: 1 });
  });

  it.each([
    { page: 0, description: 'zero' },
    { page: -3, description: 'negative' },
    { page: 1.7, description: 'fractional' },
    { page: Number.NaN, description: 'NaN' },
  ])('coerces a $description page number to page one', async ({ page }) => {
    const token = unique('pagenorm');
    const shop = await createSearchShop();
    const category = await createSearchCategory();
    const product = await createSearchProduct(shop.id, category.id, { title: `${token} piece` });

    // `parseSearchParams` already resolves the page to >= 1, so this guard is what keeps a
    // direct caller from producing a negative skip.
    const result = await searchProducts({ q: token, sort: 'newest', page });

    expect(result.page).toBe(1);
    expect(idsOf(result)).toEqual([product.id]);
    expect(result.pageCount).toBe(1);
  });
});

describe('empty result', () => {
  it('reports no rows, a zero total and a zero page count for a term that matches nothing', async () => {
    const result = await searchProducts({ q: unique('no-such-term'), sort: 'newest', page: 1 });

    expect(result).toEqual({ items: [], total: 0, page: 1, pageCount: 0 });
  });
});
