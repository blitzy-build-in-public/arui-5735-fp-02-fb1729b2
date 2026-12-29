// Integration suite for R7 — search with its five filters (category, price range, minimum
// rating, shipping speed, location) and the free-text term — against the real PostgreSQL
// database named by TEST_DATABASE_URL.
//
// Every claim the search module makes is a behaviour of the SQL Prisma compiles rather than of a
// JavaScript helper: the unconditional `status: ACTIVE` filter, the case-insensitive ILIKE each
// `contains` produces, the NULL-excluding rating comparison, the shipping-speed rank over
// related rates, the `nulls: 'last'` ordering and the 24-row page cap. A mock would only prove
// the predicate object the test itself wrote, so this suite reads real rows.
//
// The fixture is deterministic and rebuilt per test: `truncateAll()` empties the tables and
// `seedFixture()` writes the same 35 active listings plus one draft and one archived listing, so
// every assertion names its expected set exactly instead of scoping around leftover rows.

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

import type { Category, Product, ShippingRate, Shop } from '@prisma/client';

import { SEARCH_PAGE_SIZE, type ShippingSpeedValue } from '@/lib/constants';
import { parseSearchParams, type SearchParams } from '@/lib/validations/search';
import {
  searchProducts,
  type SearchProductItem,
  type SearchProductsResult,
} from '@/server/search/search-products';

import { testDb, truncateAll } from '../support/db';
import {
  createCategory,
  createProduct,
  createProductShippingRate,
  createShop,
  createShippingRate,
  createUser,
} from '../support/factories';

/** The 24-row page cap the `/search` page and this suite hold `searchProducts` to. */
const DOCUMENTED_PAGE_SIZE = 24;

/** Filler listings: one more than a page, so pagination always spans two pages. */
const BULK_COUNT = 25;

/**
 * Publish instants sit on a fixed minute grid, so the `newest` ordering is fully determined.
 * Every row the fixture writes carries its own instant and price; the pagination cases that need
 * a shared sort key create their tied pair themselves.
 */
const FIXTURE_EPOCH_MS = Date.UTC(2026, 0, 1, 0, 0, 0);
const MINUTE_MS = 60_000;

/** Bulk price is 3000 + 137·i, so no bulk price collides with a named listing's round price. */
const BULK_BASE_PRICE_CENTS = 3000;
const BULK_PRICE_STEP_CENTS = 137;

/** The migration that creates the extension and the five trigram indexes this suite pins. */
const INIT_MIGRATION = '20261228000000_init';

const MISSING_INDEX_MESSAGE = `migration ${INIT_MIGRATION} was not applied to TEST_DATABASE_URL (run npx prisma migrate deploy)`;

/** A publish instant on the fixture's minute grid. */
const atMinute = (minute: number): Date => new Date(FIXTURE_EPOCH_MS + minute * MINUTE_MS);

/** The price of the bulk listing at one-based `index`. */
const bulkPriceCents = (index: number): number =>
  BULK_BASE_PRICE_CENTS + index * BULK_PRICE_STEP_CENTS;

/** Two-digit bulk index used in titles and slugs. */
const pad = (index: number): string => String(index).padStart(2, '0');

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

/** The id list sorted, so a result and an expectation compare as sets. */
function sortIds(ids: readonly string[]): string[] {
  return [...ids].sort();
}

/** The ids of a set of fixture rows, sorted the same way a result's ids are. */
function sortedIds(products: readonly { id: string }[]): string[] {
  return sortIds(products.map((product) => product.id));
}

/** The leading row of a result, failing loudly when the page came back empty. */
function firstItem(result: SearchProductsResult): SearchProductItem {
  const item = result.items[0];
  if (item === undefined) {
    throw new Error('expected at least one search result');
  }
  return item;
}

/** The publish instant of a fixture row in epoch milliseconds, failing when it has none. */
function publishedAtMs(product: Product): number {
  if (product.publishedAt === null) {
    throw new Error(`expected ${product.id} to carry a publish instant`);
  }
  return product.publishedAt.getTime();
}

/**
 * Walks every page of one search and returns the ids it served beside the first page's figures.
 * A filter matches more than one page's worth of rows, so a whole-match assertion has to read
 * every page rather than assume the fixture landed inside the first 24.
 */
async function collectAll(
  params: Omit<SearchParams, 'page'>,
): Promise<{ ids: string[]; first: SearchProductsResult }> {
  const first = await searchProducts({ ...params, page: 1 });
  const ids = idsOf(first);
  for (let page = 2; page <= first.pageCount; page += 1) {
    ids.push(...idsOf(await searchProducts({ ...params, page })));
  }
  return { ids, first };
}

/** Opts a product into one of its shop's shipping rates. */
async function linkShippingRate(productId: string, shippingRateId: string): Promise<void> {
  await createProductShippingRate({ productId, shippingRateId });
}

/** The deterministic rows one test searches: 35 active listings, one draft and one archived. */
type Fixture = {
  portland: Shop;
  toronto: Shop;
  categories: {
    bulk: Category;
    ceramics: Category;
    jewelry: Category;
    willowWeavers: Category;
  };
  rates: {
    standard: ShippingRate;
    express: ShippingRate;
    priority: ShippingRate;
    archivedExpress: ShippingRate;
    torontoExpress: ShippingRate;
  };
  bulk: Product[];
  titleMatch: Product;
  descriptionMatch: Product;
  lowercaseTitleMatch: Product;
  shopNameDecoy: Product;
  categoryNameDecoy: Product;
  standardProduct: Product;
  expressProduct: Product;
  priorityProduct: Product;
  archivedRateProduct: Product;
  unlinkedRateProduct: Product;
  draft: Product;
  archived: Product;
};

/**
 * Writes the suite's whole search space: two shops in different countries, four categories,
 * 25 filler listings that never match a filter's term, ten named listings that each isolate one
 * predicate, and one draft plus one archived listing that no query may ever return.
 *
 * Every value is explicit: slots, titles, prices, ratings and publish instants are fixed, so the
 * expected set of every assertion below can be named rather than computed.
 */
async function seedFixture(): Promise<Fixture> {
  const portlandSeller = await createUser({
    email: 'portland-seller@example.com',
    name: 'Portland Seller',
    role: 'SELLER',
  });
  const portland = await createShop({
    ownerId: portlandSeller.id,
    name: 'Cedar & Clay Studio',
    slug: 'cedar-clay-studio',
    locationCity: 'Portland',
    locationRegion: 'Oregon',
    locationCountry: 'United States',
  });

  // The Toronto shop's name carries the term the free-text test searches, while its listing
  // does not: that is what proves the shop name is not part of the search.
  const torontoSeller = await createUser({
    email: 'toronto-seller@example.com',
    name: 'Toronto Seller',
    role: 'SELLER',
  });
  const toronto = await createShop({
    ownerId: torontoSeller.id,
    name: 'Willow & Maple Forge',
    slug: 'willow-maple-forge',
    locationCity: 'Toronto',
    locationRegion: 'Ontario',
    locationCountry: 'Canada',
  });

  const bulkCategory = await createCategory({ name: 'Home Goods', slug: 'home-goods' });
  const ceramics = await createCategory({ name: 'Ceramics', slug: 'ceramics' });
  const jewelry = await createCategory({ name: 'Jewelry', slug: 'jewelry' });
  // Likewise the category name carries the term that no product title or description does.
  const willowWeavers = await createCategory({ name: 'Willow Weavers', slug: 'willow-weavers' });

  const standard = await createShippingRate({
    shopId: portland.id,
    name: 'Standard Parcel',
    speed: 'STANDARD',
    priceCents: 500,
    minDays: 3,
    maxDays: 7,
    isActive: true,
  });
  const express = await createShippingRate({
    shopId: portland.id,
    name: 'Express Parcel',
    speed: 'EXPRESS',
    priceCents: 1200,
    minDays: 1,
    maxDays: 3,
    isActive: true,
  });
  const priority = await createShippingRate({
    shopId: portland.id,
    name: 'Priority Parcel',
    speed: 'PRIORITY',
    priceCents: 2400,
    minDays: 1,
    maxDays: 1,
    isActive: true,
  });
  // Archived: the row survives with isActive false, and no search may match it.
  const archivedExpress = await createShippingRate({
    shopId: portland.id,
    name: 'Retired Express Parcel',
    speed: 'EXPRESS',
    priceCents: 1500,
    minDays: 1,
    maxDays: 3,
    isActive: false,
  });
  // An active EXPRESS rate in the other shop that no product ever opts into.
  const torontoExpress = await createShippingRate({
    shopId: toronto.id,
    name: 'Metro Express',
    speed: 'EXPRESS',
    priceCents: 1300,
    minDays: 1,
    maxDays: 2,
    isActive: true,
  });

  const bulk: Product[] = [];
  for (let index = 1; index <= BULK_COUNT; index += 1) {
    bulk.push(
      await createProduct({
        shopId: portland.id,
        categoryId: bulkCategory.id,
        slug: `bulk-craft-${pad(index)}`,
        title: `Bulk Craft Piece ${pad(index)}`,
        description: 'Built by hand in small batches from local hardwood.',
        priceCents: bulkPriceCents(index),
        averageRating: null,
        ratingCount: 0,
        publishedAt: atMinute(index),
      }),
    );
  }

  // Free-text probes. Each of the three matches touches a different column and letter case.
  const titleMatch = await createProduct({
    shopId: portland.id,
    categoryId: ceramics.id,
    slug: 'willow-woven-basket',
    title: 'Willow Woven Basket',
    description: 'Woven by hand from soaked reeds.',
    priceCents: 4800,
    averageRating: 4.5,
    ratingCount: 12,
    publishedAt: atMinute(40),
  });
  const descriptionMatch = await createProduct({
    shopId: portland.id,
    categoryId: ceramics.id,
    slug: 'stoneware-carafe',
    title: 'Stoneware Carafe',
    description: 'Fired in a wood kiln beside the WILLOW grove.',
    priceCents: 3600,
    averageRating: null,
    ratingCount: 0,
    publishedAt: atMinute(44),
  });
  const lowercaseTitleMatch = await createProduct({
    shopId: portland.id,
    categoryId: jewelry.id,
    slug: 'hammered-willow-pendant',
    title: 'hammered willow pendant',
    description: 'A slim pendant on a waxed cord.',
    priceCents: 2200,
    averageRating: 4.0,
    ratingCount: 5,
    publishedAt: atMinute(42),
  });
  // Matches the term only through its shop's name.
  const shopNameDecoy = await createProduct({
    shopId: toronto.id,
    categoryId: jewelry.id,
    slug: 'hammered-copper-bangle',
    title: 'Hammered Copper Bangle',
    description: 'Forged from reclaimed copper.',
    priceCents: 3900,
    averageRating: null,
    ratingCount: 0,
    publishedAt: atMinute(43),
  });
  // Matches the term only through its category's name.
  const categoryNameDecoy = await createProduct({
    shopId: portland.id,
    categoryId: willowWeavers.id,
    slug: 'braided-coaster-set',
    title: 'Braided Coaster Set',
    description: 'Four coasters braided from cotton cord.',
    priceCents: 1900,
    averageRating: null,
    ratingCount: 0,
    publishedAt: atMinute(45),
  });

  // Shipping-speed probes. P1..P3 each opt into one active rate; P4 opts into an archived rate;
  // P5 opts into none, even though an active EXPRESS rate exists in the other shop.
  const standardProduct = await createProduct({
    shopId: portland.id,
    categoryId: ceramics.id,
    slug: 'ash-glaze-bowl',
    title: 'Ash Glaze Bowl',
    description: 'A deep bowl finished in ash glaze.',
    priceCents: 4100,
    averageRating: 4.2,
    ratingCount: 3,
    publishedAt: atMinute(46),
  });
  const expressProduct = await createProduct({
    shopId: portland.id,
    categoryId: ceramics.id,
    slug: 'oak-handle-serving-board',
    title: 'Oak Handle Serving Board',
    description: 'A serving board with a hand-carved oak handle.',
    priceCents: 4300,
    averageRating: 4.6,
    ratingCount: 8,
    publishedAt: atMinute(47),
  });
  const priorityProduct = await createProduct({
    shopId: portland.id,
    categoryId: ceramics.id,
    slug: 'walnut-spice-mortar',
    title: 'Walnut Spice Mortar',
    description: 'A turned mortar carved from black walnut.',
    priceCents: 4700,
    averageRating: 4.9,
    ratingCount: 15,
    publishedAt: atMinute(48),
  });
  const archivedRateProduct = await createProduct({
    shopId: portland.id,
    categoryId: ceramics.id,
    slug: 'slate-coaster-quartet',
    title: 'Slate Coaster Quartet',
    description: 'Four slate coasters cut by hand.',
    priceCents: 2600,
    averageRating: 4.4,
    ratingCount: 2,
    publishedAt: atMinute(49),
  });
  const unlinkedRateProduct = await createProduct({
    shopId: portland.id,
    categoryId: ceramics.id,
    slug: 'birch-photo-frame',
    title: 'Birch Photo Frame',
    description: 'A slim frame mitred from birch.',
    priceCents: 2900,
    averageRating: null,
    ratingCount: 0,
    publishedAt: atMinute(50),
  });

  await linkShippingRate(standardProduct.id, standard.id);
  await linkShippingRate(expressProduct.id, express.id);
  await linkShippingRate(priorityProduct.id, priority.id);
  await linkShippingRate(archivedRateProduct.id, archivedExpress.id);

  // One listing per non-active status, both carrying the bulk category so the unfiltered walk
  // has to exclude them by status rather than by a filter that happens to miss them.
  const draft = await createProduct({
    shopId: portland.id,
    categoryId: bulkCategory.id,
    slug: 'draft-studio-vessel',
    title: 'Draft Studio Vessel',
    description: 'A draft listing not yet published.',
    priceCents: 3300,
    averageRating: null,
    ratingCount: 0,
    status: 'DRAFT',
    publishedAt: null,
  });
  const archived = await createProduct({
    shopId: portland.id,
    categoryId: bulkCategory.id,
    slug: 'archived-studio-vessel',
    title: 'Archived Studio Vessel',
    description: 'An archived listing withdrawn from sale.',
    priceCents: 3400,
    averageRating: null,
    ratingCount: 0,
    status: 'ARCHIVED',
    publishedAt: atMinute(51),
  });

  return {
    portland,
    toronto,
    categories: { bulk: bulkCategory, ceramics, jewelry, willowWeavers },
    rates: {
      standard,
      express,
      priority,
      archivedExpress,
      torontoExpress,
    },
    bulk,
    titleMatch,
    descriptionMatch,
    lowercaseTitleMatch,
    shopNameDecoy,
    categoryNameDecoy,
    standardProduct,
    expressProduct,
    priorityProduct,
    archivedRateProduct,
    unlinkedRateProduct,
    draft,
    archived,
  };
}

beforeEach(async () => {
  // The suite names exact result sets, so it starts from an empty database: a row another run
  // left behind would otherwise join a page and change a count.
  await truncateAll();
});

afterEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testDb.$disconnect();
});

describe('fixture', () => {
  it('seeds more than one page of active listings across two shops, four categories and every filter dimension', async () => {
    const fixture = await seedFixture();

    const [activeCount, draftCount, archivedCount] = await Promise.all([
      testDb.product.count({ where: { status: 'ACTIVE' } }),
      testDb.product.count({ where: { status: 'DRAFT' } }),
      testDb.product.count({ where: { status: 'ARCHIVED' } }),
    ]);

    // 25 filler listings plus the ten named probes, and strictly more than the page cap.
    expect(activeCount).toBe(fixture.bulk.length + 10);
    expect(activeCount).toBe(BULK_COUNT + 10);
    expect(activeCount).toBeGreaterThan(DOCUMENTED_PAGE_SIZE);
    expect(draftCount).toBe(1);
    expect(archivedCount).toBe(1);

    const activeRows = await testDb.product.findMany({
      where: { status: 'ACTIVE' },
      select: { shopId: true, categoryId: true, priceCents: true, averageRating: true },
    });

    // Two shops in two countries and four categories, so a filter cannot pass by covering
    // everything the fixture holds.
    expect(new Set(activeRows.map((row) => row.shopId))).toEqual(
      new Set([fixture.portland.id, fixture.toronto.id]),
    );
    expect(new Set(activeRows.map((row) => row.categoryId))).toEqual(
      new Set(Object.values(fixture.categories).map((category) => category.id)),
    );

    const cities = await testDb.shop.findMany({ select: { locationCity: true } });
    expect(new Set(cities.map((shop) => shop.locationCity))).toEqual(
      new Set(['Portland', 'Toronto']),
    );

    // Every active listing carries its own price, so a price assertion can name one row; the
    // ratings span reviewed and never-reviewed listings.
    expect(new Set(activeRows.map((row) => row.priceCents)).size).toBe(activeRows.length);
    expect(activeRows.filter((row) => row.averageRating === null).length).toBeGreaterThan(0);
    expect(activeRows.filter((row) => row.averageRating !== null).length).toBeGreaterThan(0);

    // All three speeds are represented among the rates products actually opt into, and the
    // fourth linked rate is archived.
    const linkedRates = await testDb.shippingRate.findMany({
      where: { products: { some: {} } },
      select: { speed: true, isActive: true },
    });
    expect(
      new Set(linkedRates.filter((rate) => rate.isActive).map((rate) => rate.speed)),
    ).toEqual(new Set<ShippingSpeedValue>(['STANDARD', 'EXPRESS', 'PRIORITY']));
    expect(linkedRates.filter((rate) => !rate.isActive)).toHaveLength(1);
  });
});

describe('active listings only', () => {
  it('never returns or counts a draft or archived listing that matches the term, the category and every filter', async () => {
    const fixture = await seedFixture();

    const category = await createCategory({
      name: 'Limited Editions',
      slug: 'limited-editions',
    });
    const shared = {
      shopId: fixture.portland.id,
      categoryId: category.id,
      title: 'Midnight Glaze Teapot',
      description: 'A midnight-blue teapot thrown by hand.',
      priceCents: 4200,
      averageRating: 4.8,
      ratingCount: 4,
    };
    const live = await createProduct({
      ...shared,
      slug: 'midnight-glaze-teapot',
      status: 'ACTIVE',
      publishedAt: atMinute(60),
    });
    const draft = await createProduct({
      ...shared,
      slug: 'midnight-glaze-teapot-draft',
      status: 'DRAFT',
      publishedAt: null,
    });
    const archived = await createProduct({
      ...shared,
      slug: 'midnight-glaze-teapot-archived',
      status: 'ARCHIVED',
      publishedAt: atMinute(62),
    });
    for (const product of [live, draft, archived]) {
      await linkShippingRate(product.id, fixture.rates.express.id);
    }

    const combined = await searchProducts({
      q: 'midnight',
      category: 'limited-editions',
      minPriceCents: 4000,
      maxPriceCents: 4400,
      minRating: 4,
      shippingSpeed: 'EXPRESS',
      location: 'portland',
      sort: 'newest',
      page: 1,
    });

    // The draft and the archived listing satisfy every predicate, and only the status filter
    // keeps them out of both the page and the count.
    expect(idsOf(combined)).toEqual([live.id]);
    expect(combined.total).toBe(1);
    expect(combined.pageCount).toBe(1);

    // The same holds for an unfiltered walk of every page: 35 fixture listings plus the one
    // active teapot, and neither non-active row anywhere in the served pages.
    const walked = await collectAll({ sort: 'newest' });
    expect(walked.first.total).toBe(BULK_COUNT + 11);
    expect(walked.ids).toContain(live.id);
    for (const hidden of [draft, archived, fixture.draft, fixture.archived]) {
      expect(walked.ids).not.toContain(hidden.id);
    }
    expect(new Set(walked.ids).size).toBe(walked.ids.length);
  });
});


describe('filters applied alone', () => {
  it('q: matches the title and the description case-insensitively and never the shop or category name', async () => {
    const fixture = await seedFixture();

    // The decoys match only through their shop's or their category's name, which the term
    // deliberately does not search: the shop is reachable from its storefront and the category
    // is a discrete filter.
    expect(fixture.toronto.name).toContain('Willow');
    expect(fixture.categories.willowWeavers.name).toContain('Willow');
    expect(fixture.shopNameDecoy.title.toLowerCase()).not.toContain('willow');
    expect(fixture.shopNameDecoy.description.toLowerCase()).not.toContain('willow');
    expect(fixture.categoryNameDecoy.title.toLowerCase()).not.toContain('willow');
    expect(fixture.categoryNameDecoy.description.toLowerCase()).not.toContain('willow');

    // Lowercase term against mixed-case `Willow Woven Basket` and upper-case `WILLOW grove`,
    // plus a lowercase stored title — one result per matched column and letter case.
    const lower = await searchProducts({ q: 'willow', sort: 'newest', page: 1 });
    expect(sortIds(idsOf(lower))).toEqual(
      sortedIds([fixture.titleMatch, fixture.descriptionMatch, fixture.lowercaseTitleMatch]),
    );
    expect(lower.total).toBe(3);
    expect(lower.pageCount).toBe(1);

    // Upper-case term against the lowercase stored title, and against the other two as well.
    const upper = await searchProducts({ q: 'WILLOW', sort: 'newest', page: 1 });
    expect(sortIds(idsOf(upper))).toEqual(
      sortedIds([fixture.titleMatch, fixture.descriptionMatch, fixture.lowercaseTitleMatch]),
    );
    expect(idsOf(upper)).not.toContain(fixture.shopNameDecoy.id);
    expect(idsOf(upper)).not.toContain(fixture.categoryNameDecoy.id);

    // Each match comes from the column it was built for.
    expect(fixture.titleMatch.title).toContain('Willow');
    expect(fixture.descriptionMatch.title.toLowerCase()).not.toContain('willow');
    expect(fixture.descriptionMatch.description.toLowerCase()).toContain('willow');
    expect(fixture.lowercaseTitleMatch.title).toBe('hammered willow pendant');
  });

  it('category: returns only the active listings of the requested category slug', async () => {
    const fixture = await seedFixture();

    const result = await searchProducts({ category: 'ceramics', sort: 'newest', page: 1 });

    expect(sortIds(idsOf(result))).toEqual(
      sortedIds([
        fixture.titleMatch,
        fixture.descriptionMatch,
        fixture.standardProduct,
        fixture.expressProduct,
        fixture.priorityProduct,
        fixture.archivedRateProduct,
        fixture.unlinkedRateProduct,
      ]),
    );
    expect(result.total).toBe(7);
    expect(result.pageCount).toBe(1);
    // The filler listings live in another category and never appear.
    expect(idsOf(result)).not.toContain(at(fixture.bulk, 0).id);
    // A listing in another category, and one in the archive, never appear either.
    expect(idsOf(result)).not.toContain(fixture.categoryNameDecoy.id);
    expect(idsOf(result)).not.toContain(fixture.draft.id);
  });

  it('price: treats both bounds as inclusive and excludes a listing one cent outside either', async () => {
    const fixture = await seedFixture();

    const belowMin = await createProduct({
      shopId: fixture.portland.id,
      categoryId: fixture.categories.bulk.id,
      slug: 'bulk-craft-offcut-low',
      title: 'Bulk Craft Offcut Low',
      description: 'Built by hand in small batches from local hardwood.',
      priceCents: bulkPriceCents(1) - 1,
      averageRating: null,
      ratingCount: 0,
      publishedAt: atMinute(60),
    });
    const aboveMax = await createProduct({
      shopId: fixture.portland.id,
      categoryId: fixture.categories.bulk.id,
      slug: 'bulk-craft-offcut-high',
      title: 'Bulk Craft Offcut High',
      description: 'Built by hand in small batches from local hardwood.',
      priceCents: bulkPriceCents(4) + 1,
      averageRating: null,
      ratingCount: 0,
      publishedAt: atMinute(61),
    });

    const ranged = await searchProducts({
      minPriceCents: bulkPriceCents(1),
      maxPriceCents: bulkPriceCents(4),
      sort: 'price_asc',
      page: 1,
    });

    // The four bulk listings priced exactly 3137..3548: both bounds inclusive, and the listings
    // one cent outside each bound excluded.
    expect(idsOf(ranged)).toEqual([
      at(fixture.bulk, 0).id,
      at(fixture.bulk, 1).id,
      at(fixture.bulk, 2).id,
      at(fixture.bulk, 3).id,
    ]);
    expect(ranged.total).toBe(4);
    expect(idsOf(ranged)).not.toContain(belowMin.id);
    expect(idsOf(ranged)).not.toContain(aboveMax.id);

    // Each bound on its own still admits the listing sitting exactly on it.
    const fromMinOnly = await collectAll({ minPriceCents: bulkPriceCents(1), sort: 'newest' });
    expect(fromMinOnly.ids).toContain(at(fixture.bulk, 0).id);
    expect(fromMinOnly.ids).toContain(aboveMax.id);
    expect(fromMinOnly.ids).not.toContain(belowMin.id);

    const toMaxOnly = await collectAll({ maxPriceCents: bulkPriceCents(4), sort: 'newest' });
    expect(toMaxOnly.ids).toContain(at(fixture.bulk, 3).id);
    expect(toMaxOnly.ids).not.toContain(at(fixture.bulk, 4).id);
    expect(toMaxOnly.ids).not.toContain(aboveMax.id);

    // An inverted range is not rejected: it simply matches nothing. The bounds are drawn from
    // listings the fixture holds on both sides — `priorityProduct` at 4700 clears the minimum
    // and `archivedRateProduct` at 2600 sits under the maximum — so the empty page is the
    // consequence of both bounds applying at once rather than of an empty field above the floor.
    const inverted = await searchProducts({
      minPriceCents: 4000,
      maxPriceCents: 3000,
      sort: 'newest',
      page: 1,
    });
    expect(fixture.priorityProduct.priceCents).toBe(4700);
    expect(fixture.archivedRateProduct.priceCents).toBe(2600);
    expect(inverted).toEqual({ items: [], total: 0, page: 1, pageCount: 0 });

    // Each bound is load-bearing on its own: dropped to the minimum alone the listing above it
    // is admitted, and dropped to the maximum alone the listing below it is admitted.
    const aboveMin = await collectAll({ minPriceCents: 4000, sort: 'newest' });
    expect(aboveMin.first.total).toBeGreaterThanOrEqual(1);
    expect(aboveMin.ids).toContain(fixture.priorityProduct.id);

    const belowMax = await collectAll({ maxPriceCents: 3000, sort: 'newest' });
    expect(belowMax.first.total).toBeGreaterThanOrEqual(1);
    expect(belowMax.ids).toContain(fixture.archivedRateProduct.id);
  });

  it('rating: keeps listings at or above the threshold and drops a never-reviewed one', async () => {
    const fixture = await seedFixture();

    const atFourAndHalf = await searchProducts({ minRating: 4.5, sort: 'newest', page: 1 });

    // Exactly at the threshold is included; the never-reviewed listings are excluded rather
    // than treated as clearing it.
    expect(sortIds(idsOf(atFourAndHalf))).toEqual(
      sortedIds([fixture.titleMatch, fixture.expressProduct, fixture.priorityProduct]),
    );
    expect(atFourAndHalf.total).toBe(3);
    expect(fixture.descriptionMatch.averageRating).toBeNull();
    expect(idsOf(atFourAndHalf)).not.toContain(fixture.descriptionMatch.id);
    expect(idsOf(atFourAndHalf)).not.toContain(fixture.unlinkedRateProduct.id);
    expect(idsOf(atFourAndHalf)).not.toContain(at(fixture.bulk, 0).id);

    const atFour = await searchProducts({ minRating: 4, sort: 'newest', page: 1 });
    expect(sortIds(idsOf(atFour))).toEqual(
      sortedIds([
        fixture.titleMatch,
        fixture.lowercaseTitleMatch,
        fixture.standardProduct,
        fixture.expressProduct,
        fixture.priorityProduct,
        fixture.archivedRateProduct,
      ]),
    );
    expect(atFour.total).toBe(6);
    expect(fixture.lowercaseTitleMatch.averageRating).toBe(4.0);
  });

  it('shipping speed: matches a linked active rate at or faster than the requested speed', async () => {
    const fixture = await seedFixture();

    const standard = await searchProducts({ shippingSpeed: 'STANDARD', sort: 'newest', page: 1 });
    expect(sortIds(idsOf(standard))).toEqual(
      sortedIds([fixture.standardProduct, fixture.expressProduct, fixture.priorityProduct]),
    );

    const express = await searchProducts({ shippingSpeed: 'EXPRESS', sort: 'newest', page: 1 });
    expect(sortIds(idsOf(express))).toEqual(
      sortedIds([fixture.expressProduct, fixture.priorityProduct]),
    );

    const priority = await searchProducts({ shippingSpeed: 'PRIORITY', sort: 'newest', page: 1 });
    expect(idsOf(priority)).toEqual([fixture.priorityProduct.id]);
    expect(priority.total).toBe(1);

    // An archived rate satisfies no request, and a rate the product never opted into satisfies
    // none either — even though it exists, is active and is an EXPRESS rate.
    for (const result of [standard, express, priority]) {
      expect(idsOf(result)).not.toContain(fixture.archivedRateProduct.id);
      expect(idsOf(result)).not.toContain(fixture.unlinkedRateProduct.id);
    }
    const unusedRate = await testDb.shippingRate.findUniqueOrThrow({
      where: { id: fixture.rates.torontoExpress.id },
      select: { speed: true, isActive: true, products: { select: { productId: true } } },
    });
    expect(unusedRate.speed).toBe('EXPRESS');
    expect(unusedRate.isActive).toBe(true);
    expect(unusedRate.products).toEqual([]);
  });

  it('location: matches the shop city, region or country case-insensitively', async () => {
    const fixture = await seedFixture();
    const portlandListings = [
      ...fixture.bulk,
      fixture.titleMatch,
      fixture.descriptionMatch,
      fixture.lowercaseTitleMatch,
      fixture.categoryNameDecoy,
      fixture.standardProduct,
      fixture.expressProduct,
      fixture.priorityProduct,
      fixture.archivedRateProduct,
      fixture.unlinkedRateProduct,
    ];

    // One term per column, each in a different letter case from the stored value.
    for (const term of ['portland', 'OREGON', 'united states']) {
      const walked = await collectAll({ location: term, sort: 'newest' });
      expect(sortIds(walked.ids), `location ${term}`).toEqual(sortedIds(portlandListings));
      expect(walked.first.total, `location ${term}`).toBe(34);
    }

    const toronto = await searchProducts({ location: 'toronto', sort: 'newest', page: 1 });
    expect(sortIds(idsOf(toronto))).toEqual(sortedIds([fixture.shopNameDecoy]));
    expect(toronto.total).toBe(1);
    expect(toronto.pageCount).toBe(1);
  });
});


describe('filters combined', () => {
  it('composes the term with all five filters so only the listing that passes all six is returned', async () => {
    const fixture = await seedFixture();

    const sharedListing = {
      shopId: fixture.portland.id,
      categoryId: fixture.categories.ceramics.id,
      description: 'A bowl finished in a saffron-hued glaze.',
      priceCents: 4500,
      averageRating: 4.5,
      ratingCount: 6,
    };
    // Passes all six predicates: the term, the category, the price range, the rating floor,
    // an EXPRESS-or-faster linked active rate and the Portland location.
    const full = await createProduct({
      ...sharedListing,
      slug: 'saffron-glazed-bowl',
      title: 'Saffron Glazed Bowl',
      publishedAt: atMinute(60),
    });
    await linkShippingRate(full.id, fixture.rates.express.id);

    // Each near-miss keeps five predicates and breaks exactly one.
    const failsQuery = await createProduct({
      ...sharedListing,
      slug: 'ash-glazed-serving-bowl',
      title: 'Ash Glazed Serving Bowl',
      description: 'A bowl finished in an ash glaze.',
      publishedAt: atMinute(61),
    });
    await linkShippingRate(failsQuery.id, fixture.rates.express.id);

    const failsCategory = await createProduct({
      ...sharedListing,
      categoryId: fixture.categories.jewelry.id,
      slug: 'saffron-gold-ring',
      title: 'Saffron Gold Ring',
      description: 'A gold ring set with a saffron stone.',
      publishedAt: atMinute(62),
    });
    await linkShippingRate(failsCategory.id, fixture.rates.express.id);

    const failsPrice = await createProduct({
      ...sharedListing,
      slug: 'saffron-glazed-platter',
      title: 'Saffron Glazed Platter',
      priceCents: 5200,
      publishedAt: atMinute(63),
    });
    await linkShippingRate(failsPrice.id, fixture.rates.express.id);

    const failsRating = await createProduct({
      ...sharedListing,
      slug: 'saffron-glazed-cup',
      title: 'Saffron Glazed Cup',
      priceCents: 4400,
      averageRating: 3.5,
      ratingCount: 3,
      publishedAt: atMinute(64),
    });
    await linkShippingRate(failsRating.id, fixture.rates.express.id);

    const failsSpeed = await createProduct({
      ...sharedListing,
      slug: 'saffron-glazed-jar',
      title: 'Saffron Glazed Jar',
      priceCents: 4600,
      publishedAt: atMinute(65),
    });
    await linkShippingRate(failsSpeed.id, fixture.rates.standard.id);

    const failsLocation = await createProduct({
      ...sharedListing,
      shopId: fixture.toronto.id,
      slug: 'saffron-glazed-vase',
      title: 'Saffron Glazed Vase',
      publishedAt: atMinute(66),
    });
    await linkShippingRate(failsLocation.id, fixture.rates.torontoExpress.id);

    const combined: SearchParams = {
      q: 'saffron',
      category: 'ceramics',
      minPriceCents: 4000,
      maxPriceCents: 5000,
      minRating: 4,
      shippingSpeed: 'EXPRESS',
      location: 'portland',
      sort: 'newest',
      page: 1,
    };

    const result = await searchProducts(combined);
    expect(idsOf(result)).toEqual([full.id]);
    expect(result.total).toBe(1);

    const nearMisses: { criterion: string; product: Product; withoutCriterion: SearchParams }[] = [
      {
        criterion: 'the term',
        product: failsQuery,
        withoutCriterion: {
          category: 'ceramics',
          minPriceCents: 4000,
          maxPriceCents: 5000,
          minRating: 4,
          shippingSpeed: 'EXPRESS',
          location: 'portland',
          sort: 'newest',
          page: 1,
        },
      },
      {
        criterion: 'the category',
        product: failsCategory,
        withoutCriterion: {
          q: 'saffron',
          minPriceCents: 4000,
          maxPriceCents: 5000,
          minRating: 4,
          shippingSpeed: 'EXPRESS',
          location: 'portland',
          sort: 'newest',
          page: 1,
        },
      },
      {
        criterion: 'the price range',
        product: failsPrice,
        withoutCriterion: {
          q: 'saffron',
          category: 'ceramics',
          minRating: 4,
          shippingSpeed: 'EXPRESS',
          location: 'portland',
          sort: 'newest',
          page: 1,
        },
      },
      {
        criterion: 'the rating floor',
        product: failsRating,
        withoutCriterion: {
          q: 'saffron',
          category: 'ceramics',
          minPriceCents: 4000,
          maxPriceCents: 5000,
          shippingSpeed: 'EXPRESS',
          location: 'portland',
          sort: 'newest',
          page: 1,
        },
      },
      {
        criterion: 'the shipping speed',
        product: failsSpeed,
        withoutCriterion: {
          q: 'saffron',
          category: 'ceramics',
          minPriceCents: 4000,
          maxPriceCents: 5000,
          minRating: 4,
          location: 'portland',
          sort: 'newest',
          page: 1,
        },
      },
      {
        criterion: 'the location',
        product: failsLocation,
        withoutCriterion: {
          q: 'saffron',
          category: 'ceramics',
          minPriceCents: 4000,
          maxPriceCents: 5000,
          minRating: 4,
          shippingSpeed: 'EXPRESS',
          sort: 'newest',
          page: 1,
        },
      },
    ];

    for (const { criterion, product, withoutCriterion } of nearMisses) {
      // The combined call excludes every near-miss, and dropping that one predicate admits it —
      // so each listing differs from the winner in exactly the predicate it was built to break.
      expect(idsOf(result), `${product.title} must not match the combined query`).not.toContain(
        product.id,
      );
      const opened = await searchProducts(withoutCriterion);
      expect(idsOf(opened), `dropping ${criterion} must admit ${product.title}`).toContain(
        product.id,
      );
    }
  });
});

describe('pagination', () => {
  it('pages 24 rows at a time with a complete, duplicate-free and repeatable ordering', async () => {
    const fixture = await seedFixture();
    const activeListings = [
      ...fixture.bulk,
      fixture.titleMatch,
      fixture.descriptionMatch,
      fixture.lowercaseTitleMatch,
      fixture.shopNameDecoy,
      fixture.categoryNameDecoy,
      fixture.standardProduct,
      fixture.expressProduct,
      fixture.priorityProduct,
      fixture.archivedRateProduct,
      fixture.unlinkedRateProduct,
    ];

    const pageOne = await searchProducts({ sort: 'newest', page: 1 });
    const pageTwo = await searchProducts({ sort: 'newest', page: 2 });

    // The fixture has to span pages: fewer than 25 active listings would make this test pass
    // without exercising the page boundary at all.
    expect(SEARCH_PAGE_SIZE).toBe(DOCUMENTED_PAGE_SIZE);
    expect(pageOne.items).toHaveLength(DOCUMENTED_PAGE_SIZE);
    expect(pageOne.pageCount).toBeGreaterThanOrEqual(2);

    expect(pageOne.total).toBe(activeListings.length);
    expect(pageOne.total).toBe(BULK_COUNT + 10);
    expect(pageOne.pageCount).toBe(Math.ceil(pageOne.total / DOCUMENTED_PAGE_SIZE));
    expect(pageOne.page).toBe(1);

    expect(pageTwo.items).toHaveLength(activeListings.length - DOCUMENTED_PAGE_SIZE);
    expect(pageTwo.total).toBe(pageOne.total);
    expect(pageTwo.pageCount).toBe(pageOne.pageCount);
    expect(pageTwo.page).toBe(2);

    // Every active listing is served exactly once across the two pages.
    const served = [...idsOf(pageOne), ...idsOf(pageTwo)];
    expect(new Set(served).size).toBe(served.length);
    expect(served).toHaveLength(activeListings.length);
    expect(sortIds(served)).toEqual(sortedIds(activeListings));

    // A second identical pair of calls returns the same ids in the same order.
    const repeatOne = await searchProducts({ sort: 'newest', page: 1 });
    const repeatTwo = await searchProducts({ sort: 'newest', page: 2 });
    expect(idsOf(repeatOne)).toEqual(idsOf(pageOne));
    expect(idsOf(repeatTwo)).toEqual(idsOf(pageTwo));

    // The non-active listings are in neither page and in neither count.
    expect(served).not.toContain(fixture.draft.id);
    expect(served).not.toContain(fixture.archived.id);
  });

  it('reports one page and an empty second page for a filtered set smaller than a page', async () => {
    const fixture = await seedFixture();
    const ceramics = [
      fixture.titleMatch,
      fixture.descriptionMatch,
      fixture.standardProduct,
      fixture.expressProduct,
      fixture.priorityProduct,
      fixture.archivedRateProduct,
      fixture.unlinkedRateProduct,
    ];

    const first = await searchProducts({ category: 'ceramics', sort: 'newest', page: 1 });
    expect(first.total).toBe(ceramics.length);
    expect(first.pageCount).toBe(1);
    expect(first.items).toHaveLength(ceramics.length);
    expect(sortIds(idsOf(first))).toEqual(sortedIds(ceramics));

    const second = await searchProducts({ category: 'ceramics', sort: 'newest', page: 2 });
    expect(second.items).toEqual([]);
    expect(second.total).toBe(ceramics.length);
    expect(second.pageCount).toBe(1);
    expect(second.page).toBe(2);
  });

  it('defaults to page 1 and degrades a garbage page parameter to page 1', async () => {
    await seedFixture();

    expect(parseSearchParams({})).toEqual({ sort: 'newest', page: 1 });
    expect(parseSearchParams({ page: 'abc' }).page).toBe(1);
    expect(parseSearchParams({ page: '0' }).page).toBe(1);
    expect(parseSearchParams({ page: '-2' }).page).toBe(1);
    expect(parseSearchParams({ page: '3' }).page).toBe(3);

    // The default reaches the query: the parsed empty query string is page 1 of the newest sort.
    const result = await searchProducts(parseSearchParams({}));
    expect(result.page).toBe(1);
    expect(result.items).toHaveLength(DOCUMENTED_PAGE_SIZE);
    expect(result.pageCount).toBeGreaterThanOrEqual(2);
  });

  it('breaks a publishedAt tie across the page boundary on id descending, with disjoint and repeatable pages', async () => {
    const fixture = await seedFixture();

    // Two listings share one publish instant half a minute between bulk minutes 12 and 13, so
    // exactly 23 base listings are newer and the tied pair occupies positions 24 and 25: the
    // 24-row page boundary runs through the middle of the tie group. Their prices (9100 and
    // 9200) sit above the highest base price of 6425, so `publishedAt` is the only sort key the
    // two share. They are created here rather than in `seedFixture` because the fixture cases
    // assert an exact total and one distinct price per listing.
    const tieInstant = new Date(FIXTURE_EPOCH_MS + 12.5 * MINUTE_MS);
    const tieFields = {
      shopId: fixture.portland.id,
      categoryId: fixture.categories.bulk.id,
      description: 'One of two listings published on the same instant.',
      averageRating: null,
      ratingCount: 0,
      publishedAt: tieInstant,
    };
    const tieLowerId = await createProduct({
      ...tieFields,
      id: 'tie-newest-0001',
      slug: 'tie-newest-0001',
      title: 'Tie Newest Piece One',
      priceCents: 9100,
    });
    const tieHigherId = await createProduct({
      ...tieFields,
      id: 'tie-newest-0002',
      slug: 'tie-newest-0002',
      title: 'Tie Newest Piece Two',
      priceCents: 9200,
    });
    const activeListings = [
      ...fixture.bulk,
      fixture.titleMatch,
      fixture.descriptionMatch,
      fixture.lowercaseTitleMatch,
      fixture.shopNameDecoy,
      fixture.categoryNameDecoy,
      fixture.standardProduct,
      fixture.expressProduct,
      fixture.priorityProduct,
      fixture.archivedRateProduct,
      fixture.unlinkedRateProduct,
      tieLowerId,
      tieHigherId,
    ];

    const pageOne = await searchProducts({ sort: 'newest', page: 1 });
    const pageTwo = await searchProducts({ sort: 'newest', page: 2 });

    expect(pageOne.total).toBe(activeListings.length);
    expect(pageOne.total).toBe(BULK_COUNT + 10 + 2);
    expect(pageOne.pageCount).toBe(2);
    expect(pageOne.page).toBe(1);
    expect(pageOne.items).toHaveLength(DOCUMENTED_PAGE_SIZE);
    expect(pageTwo.total).toBe(pageOne.total);
    expect(pageTwo.pageCount).toBe(pageOne.pageCount);
    expect(pageTwo.page).toBe(2);
    expect(pageTwo.items).toHaveLength(activeListings.length - DOCUMENTED_PAGE_SIZE);

    // The two rows really are tied, and the page boundary really does fall inside the tie: the
    // row before the pair is bulk minute 13 and the row after it is bulk minute 12.
    expect(tieLowerId.id).toBe('tie-newest-0001');
    expect(tieHigherId.id).toBe('tie-newest-0002');
    expect(publishedAtMs(tieLowerId)).toBe(tieInstant.getTime());
    expect(publishedAtMs(tieHigherId)).toBe(publishedAtMs(tieLowerId));
    expect(publishedAtMs(at(fixture.bulk, 12))).toBeGreaterThan(publishedAtMs(tieLowerId));
    expect(publishedAtMs(at(fixture.bulk, 11))).toBeLessThan(publishedAtMs(tieLowerId));
    expect(at(pageOne.items, DOCUMENTED_PAGE_SIZE - 2).id).toBe(at(fixture.bulk, 12).id);
    expect(at(pageTwo.items, 1).id).toBe(at(fixture.bulk, 11).id);

    // `newest` breaks the tie on id descending, so the higher id closes page 1 and the lower id
    // opens page 2 — the two rows an ordering without the tie-breaker could serve twice or skip.
    expect(at(pageOne.items, DOCUMENTED_PAGE_SIZE - 1).id).toBe(tieHigherId.id);
    expect(at(pageTwo.items, 0).id).toBe(tieLowerId.id);

    // Every active listing is served exactly once across the two pages, the tied rows included.
    const served = [...idsOf(pageOne), ...idsOf(pageTwo)];
    expect(served).toHaveLength(activeListings.length);
    expect(new Set(served).size).toBe(served.length);
    expect(sortIds(served)).toEqual(sortedIds(activeListings));
    expect(served.filter((id) => id === tieLowerId.id)).toHaveLength(1);
    expect(served.filter((id) => id === tieHigherId.id)).toHaveLength(1);

    // A second identical pair of calls returns the same ids in the same order.
    const repeatOne = await searchProducts({ sort: 'newest', page: 1 });
    const repeatTwo = await searchProducts({ sort: 'newest', page: 2 });
    expect(idsOf(repeatOne)).toEqual(idsOf(pageOne));
    expect(idsOf(repeatTwo)).toEqual(idsOf(pageTwo));
  });

  it('breaks a price tie across the page boundary on id ascending, with disjoint and repeatable pages', async () => {
    const fixture = await seedFixture();

    // Two listings share priceCents 4850, which falls between the 23rd and 24th base prices
    // (4800 and 4918), so exactly 23 base listings are cheaper and the tied pair occupies
    // positions 24 and 25 under `price_asc`: the 24-row page boundary runs through the middle of
    // the tie group. Their publish instants (minutes 55 and 56) are their own, so `priceCents` is
    // the only sort key the two share. They are created here rather than in `seedFixture`
    // because the fixture cases assert an exact total and one distinct price per listing.
    const tiePriceCents = 4850;
    const tieFields = {
      shopId: fixture.portland.id,
      categoryId: fixture.categories.bulk.id,
      description: 'One of two listings priced at the same amount.',
      priceCents: tiePriceCents,
      averageRating: null,
      ratingCount: 0,
    };
    // The higher id is written first, so rows handed back in insertion order would put it ahead
    // of its sibling and fail the boundary assertion below; only the id tie-breaker orders them.
    const tieHigherId = await createProduct({
      ...tieFields,
      id: 'tie-price-0002',
      slug: 'tie-price-0002',
      title: 'Tie Price Piece Two',
      publishedAt: atMinute(56),
    });
    const tieLowerId = await createProduct({
      ...tieFields,
      id: 'tie-price-0001',
      slug: 'tie-price-0001',
      title: 'Tie Price Piece One',
      publishedAt: atMinute(55),
    });
    const activeListings = [
      ...fixture.bulk,
      fixture.titleMatch,
      fixture.descriptionMatch,
      fixture.lowercaseTitleMatch,
      fixture.shopNameDecoy,
      fixture.categoryNameDecoy,
      fixture.standardProduct,
      fixture.expressProduct,
      fixture.priorityProduct,
      fixture.archivedRateProduct,
      fixture.unlinkedRateProduct,
      tieLowerId,
      tieHigherId,
    ];

    const pageOne = await searchProducts({ sort: 'price_asc', page: 1 });
    const pageTwo = await searchProducts({ sort: 'price_asc', page: 2 });

    expect(pageOne.total).toBe(activeListings.length);
    expect(pageOne.total).toBe(BULK_COUNT + 10 + 2);
    expect(pageOne.pageCount).toBe(2);
    expect(pageOne.page).toBe(1);
    expect(pageOne.items).toHaveLength(DOCUMENTED_PAGE_SIZE);
    expect(pageTwo.total).toBe(pageOne.total);
    expect(pageTwo.pageCount).toBe(pageOne.pageCount);
    expect(pageTwo.page).toBe(2);
    expect(pageTwo.items).toHaveLength(activeListings.length - DOCUMENTED_PAGE_SIZE);

    // The two rows really are tied on price alone, and the page boundary really does fall inside
    // the tie: the row before the pair costs 4800 and the row after it costs 4918.
    expect(tieLowerId.id).toBe('tie-price-0001');
    expect(tieHigherId.id).toBe('tie-price-0002');
    expect(tieLowerId.priceCents).toBe(tiePriceCents);
    expect(tieHigherId.priceCents).toBe(tiePriceCents);
    expect(publishedAtMs(tieHigherId)).not.toBe(publishedAtMs(tieLowerId));
    expect(fixture.titleMatch.priceCents).toBe(4800);
    expect(at(pageOne.items, DOCUMENTED_PAGE_SIZE - 2).id).toBe(fixture.titleMatch.id);
    expect(at(pageOne.items, DOCUMENTED_PAGE_SIZE - 2).priceCents).toBeLessThan(tiePriceCents);
    expect(at(pageTwo.items, 1).id).toBe(at(fixture.bulk, 13).id);
    expect(at(pageTwo.items, 1).priceCents).toBeGreaterThan(tiePriceCents);

    // `price_asc` breaks the tie on id ascending, so the lower id closes page 1 and the higher
    // id opens page 2 — rows an ordering without the tie-breaker could serve twice or skip.
    expect(at(pageOne.items, DOCUMENTED_PAGE_SIZE - 1).id).toBe(tieLowerId.id);
    expect(at(pageTwo.items, 0).id).toBe(tieHigherId.id);

    // Every active listing is served exactly once across the two pages, the tied rows included.
    const served = [...idsOf(pageOne), ...idsOf(pageTwo)];
    expect(served).toHaveLength(activeListings.length);
    expect(new Set(served).size).toBe(served.length);
    expect(sortIds(served)).toEqual(sortedIds(activeListings));
    expect(served.filter((id) => id === tieLowerId.id)).toHaveLength(1);
    expect(served.filter((id) => id === tieHigherId.id)).toHaveLength(1);

    // A second identical pair of calls returns the same ids in the same order.
    const repeatOne = await searchProducts({ sort: 'price_asc', page: 1 });
    const repeatTwo = await searchProducts({ sort: 'price_asc', page: 2 });
    expect(idsOf(repeatOne)).toEqual(idsOf(pageOne));
    expect(idsOf(repeatTwo)).toEqual(idsOf(pageTwo));
  });
});

describe('sorts', () => {
  it('orders newest, price_asc, price_desc and rating_desc with a never-reviewed listing last', async () => {
    const fixture = await seedFixture();

    // The three listings whose own title or description carries the term: distinct prices
    // (2200, 3600, 4800), distinct publish instants and distinct ratings, one of them null.
    const newest = await searchProducts({ q: 'willow', sort: 'newest', page: 1 });
    expect(idsOf(newest)).toEqual([
      fixture.descriptionMatch.id,
      fixture.lowercaseTitleMatch.id,
      fixture.titleMatch.id,
    ]);
    expect(firstItem(newest).title).toBe('Stoneware Carafe');

    const priceAsc = await searchProducts({ q: 'willow', sort: 'price_asc', page: 1 });
    expect(idsOf(priceAsc)).toEqual([
      fixture.lowercaseTitleMatch.id,
      fixture.descriptionMatch.id,
      fixture.titleMatch.id,
    ]);
    expect(firstItem(priceAsc).priceCents).toBe(2200);

    const priceDesc = await searchProducts({ q: 'willow', sort: 'price_desc', page: 1 });
    expect(idsOf(priceDesc)).toEqual([
      fixture.titleMatch.id,
      fixture.descriptionMatch.id,
      fixture.lowercaseTitleMatch.id,
    ]);
    expect(firstItem(priceDesc).priceCents).toBe(4800);

    const ratingDesc = await searchProducts({ q: 'willow', sort: 'rating_desc', page: 1 });
    expect(idsOf(ratingDesc)).toEqual([
      fixture.titleMatch.id,
      fixture.lowercaseTitleMatch.id,
      fixture.descriptionMatch.id,
    ]);
    expect(firstItem(ratingDesc).averageRating).toBe(4.5);
    expect(at(ratingDesc.items, 1).averageRating).toBe(4.0);
    // The never-reviewed listing sorts last rather than floating to the top of a descending sort.
    expect(at(ratingDesc.items, 2).averageRating).toBeNull();
  });
});

describe('schema guarantees', () => {
  it('has the pg_trgm extension and all five trigram GIN indexes across Product and Shop', async () => {
    const indexes = await testDb.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef
      FROM pg_indexes
      WHERE schemaname = current_schema() AND tablename IN ('Product', 'Shop')
    `;
    const definitions = indexes.map((index) => index.indexdef);

    // Without the Product pair the ILIKE each free-text `contains` compiles to would scan the
    // table. Each definition is pinned by index name and operator class rather than merely
    // counted, so a btree on the same column fails.
    expect(definitions, MISSING_INDEX_MESSAGE).toContainEqual(
      expect.stringMatching(/"Product_title_idx" ON .+ USING gin \(title gin_trgm_ops\)/i),
    );
    expect(definitions, MISSING_INDEX_MESSAGE).toContainEqual(
      expect.stringMatching(
        /"Product_description_idx" ON .+ USING gin \(description gin_trgm_ops\)/i,
      ),
    );

    // The location filter's `contains` compiles to an ILIKE over Shop.locationCity,
    // locationRegion and locationCountry, so those three columns carry the same trigram index
    // the free-text match uses. The init migration and prisma/schema.prisma declare all five
    // indexes; a migration that dropped one of the Shop indexes would leave the location filter
    // unindexed, which the three assertions below refuse.
    expect(definitions, MISSING_INDEX_MESSAGE).toContainEqual(
      expect.stringMatching(
        /"Shop_locationCity_idx" ON .+ USING gin \("locationCity" gin_trgm_ops\)/i,
      ),
    );
    expect(definitions, MISSING_INDEX_MESSAGE).toContainEqual(
      expect.stringMatching(
        /"Shop_locationRegion_idx" ON .+ USING gin \("locationRegion" gin_trgm_ops\)/i,
      ),
    );
    expect(definitions, MISSING_INDEX_MESSAGE).toContainEqual(
      expect.stringMatching(
        /"Shop_locationCountry_idx" ON .+ USING gin \("locationCountry" gin_trgm_ops\)/i,
      ),
    );

    const extensions = await testDb.$queryRaw<{ extname: string }[]>`
      SELECT extname FROM pg_extension
    `;
    expect(
      extensions.map((row) => row.extname),
      MISSING_INDEX_MESSAGE,
    ).toContain('pg_trgm');
  });
});

describe('parsed query composition', () => {
  it('runs the parsed query string as the only search input, with the price bounds renamed to cents', async () => {
    const fixture = await seedFixture();

    // Three listings that carry the term in their title, ceramics, the rating floor, the
    // Portland location and an EXPRESS rate, but each breaches one of the other two bounds.
    const aboveMax = await createProduct({
      shopId: fixture.portland.id,
      categoryId: fixture.categories.ceramics.id,
      slug: 'oak-serving-tray',
      title: 'Oak Serving Tray',
      description: 'A wide tray with a carved oak rim.',
      priceCents: 5200,
      averageRating: 4.4,
      ratingCount: 7,
      publishedAt: atMinute(70),
    });
    await linkShippingRate(aboveMax.id, fixture.rates.express.id);

    const belowMin = await createProduct({
      shopId: fixture.portland.id,
      categoryId: fixture.categories.ceramics.id,
      slug: 'oak-tea-coaster',
      title: 'Oak Tea Coaster',
      description: 'A small coaster cut from oak.',
      priceCents: 900,
      averageRating: 4.1,
      ratingCount: 3,
      publishedAt: atMinute(71),
    });
    await linkShippingRate(belowMin.id, fixture.rates.express.id);

    const belowRating = await createProduct({
      shopId: fixture.portland.id,
      categoryId: fixture.categories.ceramics.id,
      slug: 'oak-serving-spoon',
      title: 'Oak Serving Spoon',
      description: 'A long spoon carved from a single piece of oak.',
      priceCents: 4400,
      averageRating: 3.0,
      ratingCount: 2,
      publishedAt: atMinute(72),
    });
    await linkShippingRate(belowRating.id, fixture.rates.express.id);

    const params = parseSearchParams({
      q: 'oak',
      category: 'ceramics',
      minPrice: '10',
      maxPrice: '50',
      minRating: '4',
      shippingSpeed: 'EXPRESS',
      location: 'portland',
      sort: 'price_asc',
      page: '1',
    });

    // The parsed shape is the only input `searchProducts` accepts: the decimal price bounds have
    // become integer cents, and every other filter arrives unchanged.
    expect(params).toEqual({
      q: 'oak',
      category: 'ceramics',
      minPriceCents: 1000,
      maxPriceCents: 5000,
      minRating: 4,
      shippingSpeed: 'EXPRESS',
      location: 'portland',
      sort: 'price_asc',
      page: 1,
    });

    const result = await searchProducts(params);
    expect(idsOf(result)).toEqual([fixture.expressProduct.id]);
    expect(result.total).toBe(1);
    expect(result.pageCount).toBe(1);
    expect(firstItem(result).title).toBe('Oak Handle Serving Board');
    expect(firstItem(result).priceCents).toBe(4300);

    // The three listings the parsed bounds exclude are the proof that 1000..5000 applied.
    for (const excluded of [aboveMax, belowMin, belowRating]) {
      expect(idsOf(result)).not.toContain(excluded.id);
    }
  });
});

