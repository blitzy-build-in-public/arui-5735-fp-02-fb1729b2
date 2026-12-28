// Integration suite for the public review read module (src/server/reviews/queries.ts).
//
// Both queries are PostgreSQL queries over the Review table — ordering with an `id` tie-break,
// keyset-free skip/take pagination beside a matching count, and a filtered order-item lookup —
// so the assertions run against the real database. Reviews hang off purchased order items, so
// the fixtures build the order chain the schema requires. Every row this suite writes carries
// its own unique token, keeping the assertions scoped to the data it created while sibling
// suites share the database.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/prisma', async () => {
  const { testDb } = await import('../support/db');
  return { prisma: testDb };
});

import { randomUUID } from 'node:crypto';

import type { Category, Prisma, Product, Review, Shop, ShopOrder, User } from '@prisma/client';

import {
  REVIEWS_PAGE_SIZE,
  getReviewedOrderItemIds,
  listProductReviews,
} from '@/server/reviews/queries';

import { testDb } from '../support/db';
import {
  createCategory,
  createOrder,
  createOrderItem,
  createProduct,
  createShop,
  createShopOrder,
  createUser,
} from '../support/factories';

let shop: Shop;
let category: Category;
let buyer: User;
let shopOrder: ShopOrder;

/** A token unique to this process and call, usable inside any unique column. */
const uniqueToken = (prefix: string): string => `${prefix}-${randomUUID()}`;

/** Defaults for a review the suite writes directly, so a seed pins only what it exercises. */
const REVIEW_DEFAULTS = {
  rating: 5,
  title: 'Lovely craftsmanship',
  body: 'Well made and arrived quickly.',
};

beforeAll(async () => {
  const owner = await createUser({ role: 'SELLER' });
  shop = await createShop({ ownerId: owner.id, name: 'Review Test Atelier' });
  category = await createCategory();
  buyer = await createUser({ name: '  Ada Buyer  ' });
  const order = await createOrder({ buyerId: buyer.id });
  shopOrder = await createShopOrder({ orderId: order.id, shopId: shop.id });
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

/** Values a review seed may pin; anything left out takes the factory default. */
type ReviewSeed = {
  id?: string;
  createdAt?: Date;
  authorId?: string;
  rating?: number;
  title?: string | null;
  body?: string;
};

/** Writes one verified review for `product`, on an order item of its own as the schema requires. */
async function buildReview(product: Product, seed: ReviewSeed = {}): Promise<Review> {
  const orderItem = await createOrderItem({
    shopOrderId: shopOrder.id,
    productId: product.id,
    titleSnapshot: product.title,
  });
  // Only the fields a seed pins are sent, so the defaults supply the rest and a `null` title
  // stays a deliberate override rather than an omission.
  return testDb.review.create({
    data: {
      productId: product.id,
      shopId: shop.id,
      orderItemId: orderItem.id,
      authorId: seed.authorId ?? buyer.id,
      ...REVIEW_DEFAULTS,
      ...(seed.id !== undefined ? { id: seed.id } : {}),
      ...(seed.createdAt !== undefined ? { createdAt: seed.createdAt } : {}),
      ...(seed.rating !== undefined ? { rating: seed.rating } : {}),
      ...(seed.title !== undefined ? { title: seed.title } : {}),
      ...(seed.body !== undefined ? { body: seed.body } : {}),
    },
  });
}

/** Writes `count` reviews for `product`, one minute apart, and returns them oldest first. */
async function buildReviewSeries(
  product: Product,
  count: number,
  startAt: Date,
): Promise<Review[]> {
  const reviews: Review[] = [];
  for (let index = 0; index < count; index += 1) {
    reviews.push(
      await buildReview(product, {
        createdAt: new Date(startAt.getTime() + index * 60_000),
        rating: (index % 5) + 1,
        title: `Review ${index}`,
        body: `Body of review ${index}`,
      }),
    );
  }
  return reviews;
}

describe('listProductReviews', () => {
  it('pages a product’s reviews newest first, ten at a time, with the total and page count', async () => {
    const product = await createCatalogueProduct();
    const reviews = await buildReviewSeries(product, 12, new Date('2024-06-01T00:00:00.000Z'));
    const newestFirst = [...reviews].reverse();

    expect(REVIEWS_PAGE_SIZE).toBe(10);

    const firstPage = await listProductReviews(product.id);
    expect(firstPage.page).toBe(1);
    expect(firstPage.total).toBe(12);
    expect(firstPage.pageCount).toBe(2);
    expect(firstPage.items).toHaveLength(10);
    expect(firstPage.items.map((review) => review.id)).toEqual(
      newestFirst.slice(0, 10).map((review) => review.id),
    );

    const secondPage = await listProductReviews(product.id, { page: 2 });
    expect(secondPage.page).toBe(2);
    expect(secondPage.total).toBe(12);
    expect(secondPage.pageCount).toBe(2);
    expect(secondPage.items).toHaveLength(2);
    expect(secondPage.items.map((review) => review.id)).toEqual(
      newestFirst.slice(10).map((review) => review.id),
    );
  });

  it('orders same-instant reviews by descending id', async () => {
    const product = await createCatalogueProduct();
    const idPrefix = uniqueToken('review');
    const sharedInstant = new Date('2024-06-05T12:00:00.000Z');

    const lowId = await buildReview(product, {
      id: `${idPrefix}-1`,
      createdAt: sharedInstant,
    });
    const highId = await buildReview(product, {
      id: `${idPrefix}-2`,
      createdAt: sharedInstant,
    });
    const earlier = await buildReview(product, {
      id: `${idPrefix}-0`,
      createdAt: new Date('2024-06-04T12:00:00.000Z'),
    });

    const page = await listProductReviews(product.id);
    expect(page.items.map((review) => review.id)).toEqual([highId.id, lowId.id, earlier.id]);
  });

  it('lists only the requested product’s reviews and floors an empty page count at one', async () => {
    const reviewed = await createCatalogueProduct();
    const unreviewed = await createCatalogueProduct();
    const otherProduct = await createCatalogueProduct();

    const first = await buildReview(reviewed, { createdAt: new Date('2024-07-01T00:00:00.000Z') });
    const second = await buildReview(reviewed, { createdAt: new Date('2024-07-02T00:00:00.000Z') });
    // A review of another product must never appear in, or be counted by, this product's page.
    const foreign = await buildReview(otherProduct, {
      createdAt: new Date('2024-07-03T00:00:00.000Z'),
    });

    const reviewedPage = await listProductReviews(reviewed.id);
    expect(reviewedPage.items.map((review) => review.id)).toEqual([second.id, first.id]);
    expect(reviewedPage.items.map((review) => review.id)).not.toContain(foreign.id);
    expect(reviewedPage.total).toBe(2);
    expect(reviewedPage.pageCount).toBe(1);

    const emptyPage = await listProductReviews(unreviewed.id);
    expect(emptyPage.items).toEqual([]);
    expect(emptyPage.total).toBe(0);
    expect(emptyPage.page).toBe(1);
    expect(emptyPage.pageCount).toBe(1);
  });

  const unusablePageRequests: Array<number | undefined> = [
    undefined,
    0,
    -3,
    Number.NaN,
    1.9,
  ];

  it.each(unusablePageRequests)(
    'normalizes the requested page %s to the first page',
    async (requestedPage) => {
      const product = await createCatalogueProduct();
      const reviews = await buildReviewSeries(product, 11, new Date('2024-08-01T00:00:00.000Z'));
      const newestFirst = [...reviews].reverse();

      const page = await listProductReviews(
        product.id,
        requestedPage === undefined ? {} : { page: requestedPage },
      );

      expect(page.page).toBe(1);
      expect(page.total).toBe(11);
      expect(page.pageCount).toBe(2);
      expect(page.items).toHaveLength(10);
      expect(page.items.map((review) => review.id)).toEqual(
        newestFirst.slice(0, 10).map((review) => review.id),
      );
    },
  );

  it('maps each review field and resolves the author name, falling back to Anonymous', async () => {
    const product = await createCatalogueProduct();
    const namedAuthor = await createUser({ name: '  Ada Lovelace  ' });
    const blankAuthor = await createUser({ name: '   ' });

    const namedCreatedAt = new Date('2024-09-01T08:30:00.000Z');
    const blankCreatedAt = new Date('2024-09-02T08:30:00.000Z');
    const namedReview = await buildReview(product, {
      authorId: namedAuthor.id,
      rating: 4,
      title: 'Beautiful glaze',
      body: 'Arrived safely and looks just like the photos.',
      createdAt: namedCreatedAt,
    });
    const blankReview = await buildReview(product, {
      authorId: blankAuthor.id,
      rating: 2,
      title: null,
      body: 'Smaller than I expected.',
      createdAt: blankCreatedAt,
    });

    const page = await listProductReviews(product.id);

    expect(page.items).toEqual([
      {
        id: blankReview.id,
        rating: 2,
        title: null,
        body: 'Smaller than I expected.',
        authorName: 'Anonymous',
        createdAt: blankCreatedAt,
      },
      {
        id: namedReview.id,
        rating: 4,
        title: 'Beautiful glaze',
        body: 'Arrived safely and looks just like the photos.',
        authorName: 'Ada Lovelace',
        createdAt: namedCreatedAt,
      },
    ]);
  });
});

describe('getReviewedOrderItemIds', () => {
  it('returns an empty set for an empty request without querying', async () => {
    const result = await getReviewedOrderItemIds([]);

    expect(result).toBeInstanceOf(Set);
    expect(result.size).toBe(0);
  });

  it('returns only the reviewed ids among the supplied order items', async () => {
    const product = await createCatalogueProduct();
    const reviewedFirst = await createOrderItem({
      shopOrderId: shopOrder.id,
      productId: product.id,
    });
    const unreviewed = await createOrderItem({
      shopOrderId: shopOrder.id,
      productId: product.id,
    });
    const reviewedSecond = await createOrderItem({
      shopOrderId: shopOrder.id,
      productId: product.id,
    });
    const reviewedButNotSupplied = await createOrderItem({
      shopOrderId: shopOrder.id,
      productId: product.id,
    });

    for (const orderItem of [reviewedFirst, reviewedSecond, reviewedButNotSupplied]) {
      await testDb.review.create({
        data: {
          productId: product.id,
          shopId: shop.id,
          orderItemId: orderItem.id,
          authorId: buyer.id,
          ...REVIEW_DEFAULTS,
        },
      });
    }

    const result = await getReviewedOrderItemIds([
      reviewedFirst.id,
      unreviewed.id,
      reviewedSecond.id,
      uniqueToken('missing-order-item'),
    ]);

    expect(result).toEqual(new Set([reviewedFirst.id, reviewedSecond.id]));
    expect(result.has(reviewedButNotSupplied.id)).toBe(false);
    expect(result.has(unreviewed.id)).toBe(false);
  });
});
